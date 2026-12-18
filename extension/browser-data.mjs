// Executed in the selected page's main world. The site's own requests supply all input.
export function readBrowserJobs(command, owner, visibleIds = []) {
  const slot = Symbol.for("linkedin-job-export.browser-data");
  const existing = window[slot];
  if (command === "stop") {
    if (existing?.owner === owner) existing.stop();
    return null;
  }
  if (location.protocol !== "https:" || !/(^|\.)linkedin\.com$/iu.test(location.hostname)
    || !/^\/jobs\/(?:search(?:-results)?|collections|view)(?:\/|$)/u.test(location.pathname)) {
    if (existing?.owner === owner) existing.stop();
    return null;
  }
  if (existing?.owner === owner) return existing.read(visibleIds);
  existing?.stop();

  const maxBody = 2_000_000;
  const originalFetch = window.fetch;
  const xhrPrototype = window.XMLHttpRequest?.prototype;
  const originalSend = xhrPrototype?.send;
  const seenInline = new WeakSet();
  const jobs = new Map();
  const lists = new Map();
  let responses = 0;
  let timer;
  let active = true;
  let fetchWrapper;
  let sendWrapper;

  function route() {
    const url = new URL(location.href);
    for (const key of [...url.searchParams.keys()]) {
      if (!/^(?:keywords|geoId|location|distance|sortBy|company|f_.+|page|start|origin)$/u.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    return url.href;
  }

  function jobId(value, plain = false) {
    if (typeof value !== "string" && typeof value !== "number") return "";
    const string = String(value);
    if (plain && /^\d+$/u.test(string)) return string;
    const urn = string.match(/(?:^|:)jobPosting(?:Card)?[:(]+(\d+)(?:$|[),])/iu)
      || string.match(/(?:^|:)(?:fsd_|fs_|fs_normalized_)?jobPosting(?:Card)?[:(]+(\d+)(?:$|[),])/iu);
    if (urn) return urn[1];
    const match = string.match(/^(?:https:\/\/(?:[a-z0-9-]+\.)*linkedin\.com)?\/jobs\/view\/(?:[^/?#]+-)?(\d+)(?:[/?#]|$)/iu);
    return match?.[1] || "";
  }

  function text(value, depth = 0) {
    if (typeof value === "string" && !/^(?:urn:li:|\$[A-Za-z0-9]+$)/u.test(value)) return value.trim();
    if (!value || typeof value !== "object" || depth >= 3) return "";
    for (const key of ["text", "name", "displayName", "localizedName", "value", "localizedText"]) {
      const result = text(value[key], depth + 1);
      if (result) return result;
    }
    return "";
  }

  function description(value) {
    return text(value)
      .replace(/<\s*li(?:\s[^>]*)?>/giu, "• ")
      .replace(/<\s*(?:br\b[^>]*|\/(?:p|li|div|h[1-6]))\s*>/giu, "\n")
      .replace(/<\/?[A-Za-z][^>]*>/gu, "")
      .replace(/&(?:nbsp|amp|quot|lt|gt|#39|#x27);/giu, (entity) => ({
        "&nbsp;": " ", "&amp;": "&", "&quot;": '"', "&lt;": "<", "&gt;": ">",
        "&#39;": "'", "&#x27;": "'",
      })[entity.toLowerCase()])
      .trim().slice(0, 100_000);
  }

  function objectId(value) {
    return jobId(value.jobPostingId, true) || jobId(value.jobId, true) || jobId(value.jobPostingUrn)
      || jobId(value["*jobPosting"]) || jobId(value.entityUrn) || jobId(value["@id"]) || jobId(value.url);
  }

  function groupIds(value) {
    const ids = new Set();
    function add(entry, depth = 0) {
      if (!entry || depth > 7 || ids.size >= 200) return;
      if (Array.isArray(entry)) {
        for (const item of entry.slice(0, 200)) add(item, depth + 1);
      } else if (typeof entry === "object") {
        const id = objectId(entry);
        if (id) ids.add(id);
        for (const [key, item] of Object.entries(entry)) {
          if (/^\*?(?:elements|items|results|nodes?|edges?|job|jobs|jobPosting|jobPostingCard|jobCards|jobPostings|jobCardUnion)$/iu.test(key)) {
            add(item, depth + 1);
          }
        }
      } else {
        const id = jobId(entry, true);
        if (id) ids.add(id);
      }
    }
    add(value);
    return [...ids];
  }

  function collect(payload, path, source) {
    const stack = [payload];
    const found = [];
    const groups = [];
    let visited = 0;
    while (stack.length && visited++ < 30_000) {
      const value = stack.pop();
      if (!value || typeof value !== "object") continue;
      if (Array.isArray(value)) {
        for (let i = value.length - 1; i >= 0; i--) stack.push(value[i]);
        continue;
      }
      const type = String(value.$type || value["@type"] || value.__typename || "");
      const id = objectId(value) || (/JobPosting(?:Card)?$/iu.test(type) ? jobId(value.identifier?.value || value.id, true) : "");
      const title = text(value.jobPostingTitle || value.jobTitle || value.title || value.titleText);
      if (id && title && title.length <= 250) {
        const job = {
          id, title, source,
          company: text(value.companyName || value.hiringOrganization || value.company || value.primaryDescription),
          location: text(value.formattedLocation || value.locationName || value.jobLocation?.address?.addressLocality
            || value.location || value.secondaryDescription),
          workplace: text(value.workplaceType || value.workplaceTypes?.[0]),
          posted: text(value.datePosted || value.postedDate || value.listedDate)
            || (Number.isSafeInteger(value.listedAt) && value.listedAt > 0 && value.listedAt < 8.64e15
              ? new Date(value.listedAt).toISOString() : ""),
          description: description(value.jobDescription || (/JobPosting$/iu.test(type) ? value.description : "")),
        };
        const prior = jobs.get(id) || {};
        if (prior.description?.length > job.description.length) job.description = prior.description;
        jobs.set(id, {...prior, ...Object.fromEntries(Object.entries(job).filter(([, item]) => item))});
        found.push(id);
      }
      if (/(?:JobSearch|JobsSearch)(?:Dash)?(?:Results?|Cards|JobCards|JobPostings)(?:[A-Za-z]+)?$/iu.test(type)) groups.push(groupIds(value));
      for (const [key, child] of Object.entries(value)) {
        if (/^(?:jobs?Search(?:Dash)?(?:Results|JobCards|Cards|JobPostings)|jobsDashJobCardsBy)(?:[A-Za-z]+)?$/iu.test(key)) groups.push(groupIds(child));
        if (child && typeof child === "object") stack.push(child);
      }
    }
    const list = groups.sort((left, right) => right.length - left.length).find((group) => group.length);
    if (list) {
      const prior = lists.get(path);
      if (source === "response" || !prior || prior.source !== "response" && list.length > prior.ids.length) {
        lists.set(path, {ids: list, source});
      }
    }
    return found.length > 0 || Boolean(list);
  }

  function parse(raw, path, source) {
    if (typeof raw === "object" && raw !== null) return collect(raw, path, source);
    if (typeof raw !== "string" || raw.length > maxBody
      || !/jobPosting|jobSearch(?:Results|Cards|Job)|\/jobs\/view\//iu.test(raw)) return false;
    if (raw.startsWith("self.__next_f.push(")) {
      const args = raw.match(/^self\.__next_f\.push\((\[[\s\S]*\])\)\s*;?\s*$/u)?.[1];
      if (!args) return false;
      try { return parse(JSON.parse(args)[1], path, source); } catch { return false; }
    }
    let recognized = false;
    for (const line of [raw, ...raw.split("\n")]) {
      const value = line.trim().replace(/^[0-9a-f]+:/iu, "").replace(/^\)\]\}',?\s*/u, "");
      if (!/^(?:\[|\{)/u.test(value)) continue;
      try {
        recognized = collect(JSON.parse(value), path, source) || recognized;
        if (line === raw) return recognized;
      } catch {
        // A streamed response may contain separately framed JSON rows.
      }
    }
    return recognized;
  }

  function acceptable(value) {
    try {
      const url = new URL(value, location.href);
      return url.origin === location.origin
        && (/^\/voyager\/api\/(?:jobs?)(?:\/|$)/iu.test(url.pathname)
          || /^\/voyager\/api\/graphql\/?$/iu.test(url.pathname)
            && /(?:jobs?|jobPosting|jobSearch)/iu.test(url.searchParams.get("queryId") || "")
          || /^\/flagship-web\/(?:rsc-action|rsc)(?:\/|$)/iu.test(url.pathname)
          || /^\/jobs\/(?:search(?:-results)?|collections|view)(?:\/|$)/iu.test(url.pathname));
    } catch { return false; }
  }

  async function observe(response, path) {
    if (!active || !response.ok || !acceptable(response.url)
      || !/(?:json|x-component)/iu.test(response.headers.get("content-type") || "")) return;
    const reader = response.clone().body?.getReader();
    if (!reader) return;
    const decoder = new TextDecoder();
    let raw = "";
    try {
      while (active && raw.length <= maxBody) {
        const {done, value} = await reader.read();
        if (done) {
          if (active && parse(raw + decoder.decode(), path, "response")) responses++;
          return;
        }
        raw += decoder.decode(value, {stream: true});
      }
    } finally {
      void reader.cancel().catch(() => {});
    }
  }

  if (originalFetch) {
    fetchWrapper = function (...args) {
      const result = originalFetch.apply(this, args);
      const request = args[0];
      const url = typeof request === "string" || request instanceof URL ? request : request?.url;
      if (active && url && acceptable(url)) {
        const path = route();
        void result.then((response) => observe(response, path)).catch(() => {});
      }
      return result;
    };
    try { window.fetch = fetchWrapper; } catch { fetchWrapper = null; }
  }
  if (originalSend) {
    sendWrapper = function (...args) {
      if (active) {
        const path = route();
        this.addEventListener("loadend", () => {
          try {
            if (!active || this.status < 200 || this.status >= 300 || !acceptable(this.responseURL)
              || !/(?:json|x-component)/iu.test(this.getResponseHeader("content-type") || "")) return;
            if (this.responseType && !["text", "json"].includes(this.responseType)) return;
            const value = this.responseType === "json" ? this.response : this.responseText;
            if (parse(value, path, "response")) responses++;
          } catch {
            // Reading a response has no effect on the site's own event handlers.
          }
        }, {once: true});
      }
      return originalSend.apply(this, args);
    };
    try { xhrPrototype.send = sendWrapper; } catch { sendWrapper = null; }
  }

  const state = {
    owner,
    stop() {
      active = false;
      clearTimeout(timer);
      if (fetchWrapper && window.fetch === fetchWrapper) window.fetch = originalFetch;
      if (sendWrapper && xhrPrototype.send === sendWrapper) xhrPrototype.send = originalSend;
      if (window[slot] === state) delete window[slot];
    },
    read(ids) {
      clearTimeout(timer);
      timer = setTimeout(() => state.stop(), 30_000);
      const path = route();
      for (const element of document.querySelectorAll("script[type='application/json'],script[type='application/ld+json'],code[id^='bpr-guid'],script:not([src])")) {
        if (seenInline.has(element)) continue;
        seenInline.add(element);
        const raw = element.textContent.trimStart();
        if (/^(?:\[|\{|self\.__next_f\.push\()/u.test(raw)) parse(raw, path, "inline");
      }
      const list = lists.get(path)?.ids || [];
      const relevant = new Set([...list, ...ids]);
      return {jobs: [...relevant].map((id) => jobs.get(id)).filter(Boolean), list, responses};
    },
  };
  window[slot] = state;
  return state.read(visibleIds);
}
