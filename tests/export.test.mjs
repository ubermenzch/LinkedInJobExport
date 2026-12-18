import assert from "node:assert/strict";
import {resolveObjectURL} from "node:buffer";
import {readFile} from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import {readBrowserJobs} from "../extension/browser-data.mjs";
import {jobKey, mergeJob, missingJobFields, parseCompanyProfile, parsePasted, readCard, reconcileJobs,
  toCsv, withBrowserData, withJobLinks} from "../extension/data.mjs";
import {inspectPage} from "../extension/page.mjs";
import {runExport, searchKey} from "../extension/runner.mjs";

const resultsUrl = "https://www.linkedin.com/jobs/search-results/?keywords=intern&currentJobId=101";
const job = (id, title, fields = {}) => ({id, title, ...fields});

test("saved job links use the record's own ID while retaining search filters and page context", () => {
  const saved = withJobLinks(job("102", "Quant Intern", {
    sourceUrl: resultsUrl + "&geoId=103291313&start=25&origin=PREFERENCES_LANDING&trackingId=private",
  }));
  assert.equal(saved.url, "https://www.linkedin.com/jobs/view/102/");
  const alternate = new URL(saved.resultsUrl);
  assert.equal(alternate.searchParams.get("currentJobId"), "102");
  assert.equal(alternate.searchParams.get("start"), "25");
  assert.equal(alternate.searchParams.get("origin"), "PREFERENCES_LANDING");
  assert.equal(alternate.searchParams.get("keywords"), "intern");
  assert.equal(alternate.searchParams.has("trackingId"), false);
  assert.equal(saved.searchUrl, "");
  const csv = toCsv([saved]);
  assert.match(csv, /原搜索中的职位链接/u);
  assert.match(csv, /currentJobId=102/u);
});

test("an ID-less card provides a title and company search and does not inherit an unrelated selected ID", () => {
  const record = withJobLinks(job("", "Quant Intern", {
    company: "Company & Partners", sourceUrl: resultsUrl + "&geoId=103291313",
  }));
  assert.equal(record.url, "");
  assert.equal(record.resultsUrl, "");
  const search = new URL(record.searchUrl);
  assert.equal(search.pathname, "/jobs/search/");
  assert.equal(search.searchParams.get("keywords"), "Quant Intern Company & Partners");
  assert.equal(search.searchParams.get("geoId"), "103291313");
  assert.equal(search.searchParams.has("currentJobId"), false);
  assert.equal(withJobLinks(job("", "Older record", {url: "https://www.linkedin.com/jobs/view/engineer-303/"})).id, "303");
});

test("the panel downloads job records and reopens saved diagnostic history as a separate file", async (t) => {
  const jobs = [
    job("4485480085", "LLM Engineer", {company: "TCL", location: "香港", sourceUrl: resultsUrl + "&start=50",
      detailStatus: "captured", companyDescription: "Research and development business.", companySize: "51-200 位员工"}),
    job("4495236570", "LLM Engineer", {company: "TCL", location: "新界", sourceUrl: resultsUrl + "&start=50", detailStatus: "captured"}),
    job("", "Imported job", {url: "javascript:alert(1)"}),
  ];
  const html = await readFile(new URL("../extension/panel.html", import.meta.url), "utf8");
  const controls = new Map([...html.matchAll(/\bid="([^"]+)"/gu)].map(([, id]) => [id, {
    addEventListener(type, callback) { this[type] = callback; },
    replaceChildren(...children) { this.children = children; },
  }]));
  const downloads = [];
  const diagnostics = [{extensionVersion: "1.4.2", events: [{event: "run-start"}, {event: "run-finish"}]}];
  const browser = {
    location: {href: "chrome-extension://test/panel.html?tab=1"},
    window: {addEventListener() {}},
    document: {
      getElementById: (id) => controls.get(id),
      createElement: () => ({click() { downloads.push({name: this.download, url: this.href}); }}),
    },
    chrome: {
      tabs: {get: async () => ({url: resultsUrl})},
      storage: {local: {get: async () => ({["search-v2:" + searchKey(resultsUrl)]: {sourceUrl: resultsUrl, jobs, diagnostics}})}},
    },
  };
  const previous = new Map(Object.keys(browser).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.assign(globalThis, browser);
  t.mock.timers.enable({apis: ["setTimeout"]});
  t.after(() => {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    for (const {url} of downloads) URL.revokeObjectURL(url);
  });

  await import("../extension/panel.js");
  assert.equal(controls.get("exports").hidden, false);
  assert.equal(controls.get("diagnostics").hidden, false);
  assert.equal(controls.get("repair").hidden, false);
  assert.match(controls.get("warning-items").children[1].textContent, /待补 .*公司简介、公司规模/u);
  controls.get("csv").click();
  controls.get("json").click();
  assert.deepEqual(downloads.map(({name}) => name.split(".").at(-1)), ["csv", "json"]);
  const csv = await resolveObjectURL(downloads[0].url).text();
  const json = JSON.parse(await resolveObjectURL(downloads[1].url).text());
  assert.match(csv, /"职位链接","原搜索中的职位链接","按标题和公司查找"/u);
  const lines = csv.split("\r\n");
  for (const [index, {id, url, resultsUrl}] of json.jobs.slice(0, 2).entries()) {
    assert.equal(new URL(url).pathname, "/jobs/view/" + id + "/");
    assert.equal(new URL(resultsUrl).searchParams.get("currentJobId"), id);
    assert.ok(lines[index + 1].includes(url) && lines[index + 1].includes(resultsUrl));
  }
  assert.equal(json.jobs[2].url, "");
  assert.equal(new URL(json.jobs[2].searchUrl).searchParams.get("keywords"), "Imported job");
  assert.doesNotMatch(csv, /javascript:/u);
  assert.equal(json.jobs[0].companySize, "51-200 位员工");
  assert.equal(json.jobs[0].companyDescription, "Research and development business.");
  assert.match(csv, /"公司简介","公司规模","所属行业"/u);
  assert.match(csv, /"Research and development business.","51-200 位员工"/u);
  assert.equal(json.diagnostics, undefined);
  controls.get("download-diagnostics").click();
  assert.match(downloads[2].name, /^LinkedIn-diagnostics-.*Z\.json$/u);
  const diagnosticFile = JSON.parse(await resolveObjectURL(downloads[2].url).text());
  assert.equal(diagnosticFile.schemaVersion, 1);
  assert.deepEqual(diagnosticFile.runs, diagnostics);
  assert.equal(diagnosticFile.jobs, undefined);
});

test("the repair button uses the bound browser tab and saves a recovered historical description", async (t) => {
  const source = resultsUrl + "&start=25";
  const direct = "https://www.linkedin.com/jobs/view/202/";
  const key = "search-v2:" + searchKey(source);
  const old = job("202", "Historical job", {detailStatus: "card", company: "Example Company", location: "香港"});
  const html = await readFile(new URL("../extension/panel.html", import.meta.url), "utf8");
  const controls = new Map([...html.matchAll(/\bid="([^"]+)"/gu)].map(([, id]) => [id, {
    addEventListener(type, callback) { this[type] = callback; },
    replaceChildren() {},
  }]));
  let stored = {sourceUrl: source, jobs: [old], pagesVisited: 3};
  let currentUrl = source;
  const navigations = [];
  const browser = {
    location: {href: "chrome-extension://test/panel.html?tab=7"},
    window: {addEventListener() {}},
    navigator: {locks: {request: async (_name, _options, callback) => callback({})}},
    document: {getElementById: (id) => controls.get(id), createElement: () => ({})},
    chrome: {
      runtime: {getManifest: () => ({version: "1.4.3"})},
      tabs: {
        get: async (id) => {
          assert.equal(id, 7);
          return {id, url: currentUrl};
        },
        update: async (id, options) => {
          assert.equal(id, 7);
          assert.equal(options.active, undefined);
          currentUrl = options.url;
          navigations.push(options.url);
        },
      },
      scripting: {executeScript: async ({target, world, args}) => {
        assert.equal(target.tabId, 7);
        if (world === "MAIN") return [{result: {jobs: [], list: []}}];
        assert.equal(args[0], "snapshot");
        const atDetail = currentUrl === direct;
        const detail = {id: "202", title: old.title, topText: old.company, description: "The detail body recovered from the saved link."};
        return [{documentId: "qa-doc", result: {url: currentUrl, cards: [], view: atDetail, page: atDetail ? 0 : 2,
          currentJobId: atDetail ? "202" : "101", detail: atDetail ? detail : null, visibility: "visible"}}];
      }},
      storage: {local: {
        get: async () => ({[key]: structuredClone(stored)}),
        set: async (value) => { stored = structuredClone(value[key]); },
      }},
    },
  };
  const previous = new Map(Object.keys(browser).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(browser)) Object.defineProperty(globalThis, name, {value, writable: true, configurable: true});
  t.after(() => {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });

  await import("../extension/panel.js?repair-qa");
  assert.equal(controls.get("repair").hidden, false);
  await controls.get("repair").click();
  assert.deepEqual(navigations, [direct, source]);
  assert.equal(stored.jobs[0].description, "The detail body recovered from the saved link.");
  assert.equal(stored.diagnostics[0].scope, "repair-saved");
  assert.equal(controls.get("repair").hidden, true);
});

test("pasted job text separates the company bio and employee range from the job description", () => {
  const [record] = parsePasted([
    "公司图标: Evervale One。", "Evervale One", "Product Testing & Evaluation Contributor",
    "香港特别行政区 · 5 天前 · 34 位申请者",
    "关于职位", "About Evervale One", "Evaluate existing consumer products.",
    "公司简介", "Evervale One", "26 位关注者", "关注", "零售业", "•", "2-10 位员工",
    "•", "领英上的 1 位员工", "", "A sustainable commerce brand.", "Shop and learn more: evervaleone.com… 更多",
    "将来是否有意向与我们合作？", "关注公司动态",
  ].join("\n"), resultsUrl);
  assert.equal(record.description, "About Evervale One\nEvaluate existing consumer products.");
  assert.equal(record.companySize, "2-10 位员工");
  assert.equal(record.companyIndustry, "零售业");
  assert.equal(record.companyEmployeesOnLinkedIn, "领英上的 1 位员工");
  assert.equal(record.companyDescription, "A sustainable commerce brand.\nShop and learn more: evervaleone.com");
  assert.equal(record.companyDescriptionTruncated, true);
});

test("company ranges retain the displayed units and a clipped reread preserves the full profile", () => {
  const profile = parseCompanyProfile({
    text: "About the company\nAcme\n3,000 followers\nIndustry: Software • Company size: 10,001+ employees • 97 employees on LinkedIn\nBuilding enterprise software.",
  }, "Acme");
  assert.equal(profile.companySize, "10,001+ employees");
  assert.equal(profile.companyIndustry, "Software");
  assert.equal(profile.companyEmployeesOnLinkedIn, "97 employees on LinkedIn");
  assert.equal(profile.companyDescription, "Building enterprise software.");
  assert.equal(profile.companyDescriptionTruncated, false);
  const merged = mergeJob(profile, {companyDescription: "Building", companyDescriptionTruncated: true});
  assert.equal(merged.companyDescription, profile.companyDescription);
  assert.equal(merged.companyDescriptionTruncated, false);
  const withoutSize = parseCompanyProfile({
    text: "公司简介\nAcme\n零售业\n领英上的 1 位员工\nBuilding enterprise software.",
  }, "Acme");
  assert.equal(withoutSize.companyIndustry, "零售业");
  assert.equal(withoutSize.companySize, "");
  assert.equal(withoutSize.companyDescription, "Building enterprise software.");
});

test("repeated toolbar clicks focus the same panel, including after worker restart", async () => {
  const panels = new Map();
  const session = {};
  const actions = [];
  let lastId = 0;
  let listener;
  const chrome = {
    action: {onClicked: {addListener(callback) { listener = callback; }}},
    runtime: {
      getURL: (name) => "chrome-extension://test/" + name,
      getContexts: async () => Array.from(panels.values(), ({id, url}) => ({documentUrl: url, windowId: id})),
    },
    storage: {session: {get: async () => session, set: async (fields) => Object.assign(session, fields)}},
    windows: {
      get: async (id) => {
        if (!panels.has(id)) throw new Error("Window closed");
        return panels.get(id);
      },
      update: async (id, fields) => {
        actions.push({id, ...fields});
        Object.assign(panels.get(id), fields);
      },
      create: async ({url}) => {
        await new Promise((resolve) => setImmediate(resolve));
        const window = {id: ++lastId, url, state: "normal"};
        panels.set(window.id, window);
        return window;
      },
    },
  };
  const background = await readFile(new URL("../extension/open-panel.js", import.meta.url), "utf8");
  function startWorker() {
    return vm.createContext({chrome, URL, console});
  }
  let context = startWorker();
  vm.runInContext(background, context);
  for (let i = 0; i < 5; i++) listener({id: 24});
  await vm.runInContext("opening", context);
  assert.equal(panels.size, 1);
  assert.equal(lastId, 1);
  assert.equal(actions.length, 4);
  panels.get(1).state = "minimized";
  delete session.exportPanelWindow;
  context = startWorker();
  vm.runInContext(background, context);
  listener({id: 25});
  await vm.runInContext("opening", context);
  assert.deepEqual(actions.slice(-2), [{id: 1, state: "normal"}, {id: 1, focused: true}]);
  assert.match(panels.get(1).url, /\?tab=24$/u);
  panels.delete(1);
  listener({id: 25});
  await vm.runInContext("opening", context);
  assert.equal(panels.size, 1);
  assert.match(panels.get(2).url, /\?tab=25$/u);
});

test("browser reader extracts matching jobs from embedded and ordinary response data", async () => {
  const original = globalThis.fetch;
  const first = {$type: "com.linkedin.jobs.JobPosting", entityUrn: "urn:li:fsd_jobPosting:101", title: "Quant Intern",
    description: {text: "<p>Original internship introduction.</p>"}};
  const second = {...first, entityUrn: "urn:li:fsd_jobPosting:102", title: "Engineer", csrfToken: "exclude this field",
    description: {text: "<p>Structured introduction.</p><li>Write Python.</li>"}};
  const third = {...first, entityUrn: "urn:li:fsd_jobPosting:103", title: "Researcher"};
  const inline = [{textContent: JSON.stringify({data: {jobSearchResults: {elements: [first.entityUrn]}}, included: [first]})}];
  const page = new URL(resultsUrl);
  class Request extends EventTarget {
    responseType = "json";
    responseURL = new URL("/voyager/api/jobs/example", page).href;
    getResponseHeader() { return "application/json"; }
    send() {
      this.status = 200;
      this.response = {...third, entityUrn: "urn:li:fsd_jobPosting:104"};
      this.dispatchEvent(new Event("loadend"));
    }
  }
  const main = {
    XMLHttpRequest: Request,
    fetch: async (input) => {
      const url = new URL(input, page);
      const isStream = url.pathname.startsWith("/flagship-web/");
      const response = new Response(isStream ? "0:" + JSON.stringify(third) + "\n" : JSON.stringify(second),
        {headers: {"content-type": isStream ? "text/x-component" : "application/json"}});
      Object.defineProperty(response, "url", {value: url.href});
      return response;
    },
  };
  const fetch = main.fetch;
  const send = Request.prototype.send;
  Object.assign(globalThis, {window: main, location: page, document: {querySelectorAll: () => inline}});
  try {
    const boot = readBrowserJobs("read", "test", ["101"]);
    assert.deepEqual(boot.list, ["101"]);
    assert.equal(boot.jobs[0].source, "inline");
    assert.match(boot.jobs[0].description, /internship/u);
    const regular = await main.fetch("/voyager/api/jobs/example");
    assert.equal((await regular.json()).title, "Engineer");
    await main.fetch("/flagship-web/rsc-action/example");
    await main.fetch("/voyager/api/unrelated");
    new Request().send();
    let outcome;
    for (let i = 0; i < 10; i++) {
      await new Promise((resolve) => setImmediate(resolve));
      outcome = readBrowserJobs("read", "test", ["102", "103", "104"]);
      if (outcome.responses === 3) break;
    }
    assert.equal(outcome.responses, 3);
    assert.match(outcome.jobs.find((item) => item.id === "102").description, /• Write Python/u);
    assert.equal(outcome.jobs.find((item) => item.id === "103").source, "response");
    assert.equal(outcome.jobs.find((item) => item.id === "104").source, "response");
    assert.doesNotMatch(JSON.stringify(outcome), /csrfToken|exclude this field/u);
  } finally {
    readBrowserJobs("stop", "test");
    assert.equal(main.fetch, fetch);
    assert.equal(Request.prototype.send, send);
    assert.equal(globalThis.fetch, original);
    for (const key of ["window", "location", "document"]) delete globalThis[key];
  }
});

test("page reader rejects a footer shaped like a job card and will not click its More control", () => {
  let clicks = 0;
  const footerLink = {};
  const footer = {
    innerText: "更多\n关于\n无障碍模式\n选择语言",
    closest: () => null,
    matches: () => true,
    querySelector: (selector) => selector.includes("about.linkedin.com") ? footerLink : null,
    contains: () => false,
    getClientRects: () => [1],
    getAttribute: (name) => name === "data-job-id" ? "999" : null,
    click: () => clicks++,
  };
  const find = (selector) => selector.includes("[data-occludable-job-id]") ? [footer] : [];
  const main = {querySelectorAll: find, innerText: "99+ 条结果\n更多\n关于"};
  Object.assign(globalThis, {
    location: new URL(resultsUrl),
    document: {title: "LinkedIn Jobs", querySelectorAll: find, querySelector: (selector) => selector === "main,[role=main]" ? main : null},
    getComputedStyle: () => ({visibility: "visible"}),
  });
  try {
    assert.deepEqual(inspectPage("snapshot").cards, []);
    assert.equal(inspectPage("pick", {id: "999", title: "更多", rawCard: footer.innerText}).clicked, false);
    assert.equal(inspectPage("expand").clicked, false);
    assert.equal(clicks, 0);
  } finally {
    for (const key of ["location", "document", "getComputedStyle"]) delete globalThis[key];
  }
});

test("page reader expands only the selected job's company profile and recognizes an unchanged expanded label", () => {
  const headings = "h1, h2, h3, h4, [role=heading]";
  const node = (innerText, properties = {}) => ({
    innerText,
    matches: () => false,
    closest: () => null,
    getClientRects: () => [1],
    getAttribute: () => null,
    hasAttribute: () => false,
    querySelector: () => null,
    querySelectorAll: () => [],
    contains: () => false,
    compareDocumentPosition: () => 4,
    ...properties,
  });
  const title = node("Research Intern");
  const top = node("Evervale One\nResearch Intern", {querySelector: () => title});
  const aboutHeading = node("关于职位");
  const jobDescription = node("关于职位\nReview local product research.");
  const companyHeading = node("公司简介");
  const metadata = "公司简介\nEvervale One\n零售业\n2-10 位员工\n领英上的 1 位员工";
  const bio = "We develop and evaluate products for households in Hong Kong and other markets.";
  let isExpanded = false;
  const more = node("更多", {
    getAttribute: (name) => name === "aria-expanded" ? String(isExpanded) : null,
    click: () => {
      isExpanded = true;
      companyBox.innerText = metadata + "\n" + bio + "\n更多";
    },
  });
  const otherMore = node("更多", {
    click: () => assert.fail("A control after the company section must never be clicked"),
  });
  const boundary = node("公司照片");
  otherMore.compareDocumentPosition = (child) => child === boundary ? 2 : 4;
  const companyBox = node(metadata + "\nWe develop and evaluate products for households in Hong Kong… 更多", {
    contains: (child) => child === companyHeading,
    querySelectorAll: (selector) => selector === "button, [role=button]" ? [more, otherMore]
      : selector === headings + ", p" ? [boundary] : [],
  });
  companyHeading.parentElement = companyBox;
  const workspace = node("LinkedIn Jobs", {
    querySelectorAll: (selector) => selector === headings + ", p" ? [aboutHeading, companyHeading] : [],
  });
  Object.assign(globalThis, {
    location: new URL("https://www.linkedin.com/jobs/view/202/"),
    document: {title: "LinkedIn Jobs", querySelector: () => workspace,
      querySelectorAll: (selector) => new Map([
        [headings, [aboutHeading]], ["#job-details", [jobDescription]], [".job-details-jobs-unified-top-card", [top]],
      ]).get(selector) || []},
    getComputedStyle: () => ({visibility: "visible"}),
    Node: {DOCUMENT_POSITION_FOLLOWING: 4},
  });
  try {
    const initial = inspectPage("snapshot").detail;
    assert.equal(initial.description, "Review local product research.");
    assert.equal(initial.companyProfile.hasMore, true);
    assert.equal(initial.companyProfileDetection, "heading-container");
    assert.deepEqual(inspectPage("expand-company", {id: "999"}), {clicked: false, reason: "job-id-unconfirmed"});
    assert.equal(inspectPage("expand-company", {id: "202"}).clicked, true);
    const result = inspectPage("snapshot").detail.companyProfile;
    assert.equal(result.hasMore, false);
    assert.equal(parseCompanyProfile(result, "Evervale One").companyDescription, bio);
  } finally {
    for (const key of ["location", "document", "getComputedStyle", "Node"]) delete globalThis[key];
  }
});

test("the page reader leaves a hidden tab untouched and still recognizes a login route", () => {
  Object.assign(globalThis, {
    location: new URL(resultsUrl),
    document: {visibilityState: "hidden", querySelectorAll: () => assert.fail("The hidden page should not be scanned")},
  });
  try {
    const hidden = {url: resultsUrl, view: false, currentJobId: "101", visibility: "hidden"};
    for (const command of ["snapshot", "visibility", "pick", "next", "scroll", "expand-company"]) {
      assert.deepEqual(inspectPage(command), hidden);
    }
    globalThis.location = new URL("https://www.linkedin.com/checkpoint/");
    assert.equal(inspectPage("visibility").blocked, true);
  } finally {
    for (const key of ["location", "document"]) delete globalThis[key];
  }
});

test("the observed LinkedIn card layout selects the outer card and never its dismiss button", () => {
  let selected = 0;
  let dismissed = 0;
  const card = {
    innerText: "Example Company\n香港 (现场办公)\n已查看",
    closest: () => null,
    matches: () => false,
    querySelector: () => null,
    querySelectorAll: () => [],
    contains: () => false,
    hasAttribute: () => false,
    getAttribute: () => null,
    getClientRects: () => [1],
    scrollIntoView() {},
    click: () => selected++,
  };
  const dismiss = {
    innerText: "",
    parentElement: {closest: () => card},
    closest: () => null,
    getClientRects: () => [1],
    getAttribute: (name) => name === "aria-label" ? "关闭Quant Intern职位" : null,
    click: () => dismissed++,
  };
  const query = (selector) => selector === "button[aria-label], [role=button][aria-label]" ? [dismiss] : [];
  const workspace = {querySelectorAll: query, contains: (node) => node === card, innerText: "99+ 条结果"};
  Object.assign(globalThis, {location: new URL(resultsUrl), document: {
    title: "LinkedIn Jobs", querySelectorAll: query, querySelector: () => workspace,
  }, getComputedStyle: () => ({visibility: "visible"})});
  try {
    const [entry] = inspectPage("snapshot").cards;
    assert.equal(entry.title, "Quant Intern");
    assert.match(entry.rawCard, /^Quant Intern\nExample Company/u);
    assert.equal(inspectPage("pick", entry).clicked, true);
    assert.equal(selected, 1);
    assert.equal(dismissed, 0);
  } finally {
    for (const key of ["location", "document", "getComputedStyle"]) delete globalThis[key];
  }
});

test("numbered pager advances from offset 25 using 3 when Next or a current-page marker is missing", () => {
  for (const useLabels of [true, false]) {
    const clicked = [];
    const group = {querySelector: () => null};
    const buttons = ["上一页", "1", "2", "3"].map((name) => ({
      innerText: name,
      parentElement: group,
      closest: (selector) => selector.includes("ul, ol") ? group : null,
      getClientRects: () => [1],
      matches: () => false,
      hasAttribute: () => false,
      getAttribute: (attribute) => attribute === "aria-label" && useLabels && /^\d+$/u.test(name) ? "第 " + name + " 页" : null,
      classList: {contains: () => false},
      scrollIntoView() {},
      click: () => clicked.push(name),
    }));
    const workspace = {querySelectorAll: (selector) => selector.startsWith("button,") ? buttons : []};
    Object.assign(globalThis, {location: new URL(resultsUrl + "&start=25"), document: {
      title: "LinkedIn Jobs", querySelectorAll: () => [], querySelector: () => workspace,
    }, getComputedStyle: () => ({visibility: "visible"})});
    try {
      const state = inspectPage("snapshot");
      assert.equal(state.page, 2);
      assert.equal(state.hasNext, true);
      assert.equal(state.last, false);
      assert.equal(inspectPage("next", {page: 2}).clicked, true);
      assert.deepEqual(clicked, ["3"]);
    } finally {
      for (const key of ["location", "document", "getComputedStyle"]) delete globalThis[key];
    }
  }
});

test("selected card text leaves the same job identity and cached duplicate rows are merged into the captured record", () => {
  const title = "Quant Intern";
  const base = {title, company: "", location: "", rawCard: title + "\nExample Company\n香港 (混合办公)"};
  const selected = {title, company: "已选中，Quant Intern (已通过验证的职位)", location: "Example Company",
    rawCard: "已选中，Quant Intern (已通过验证的职位)\n" + base.rawCard};
  assert.equal(jobKey(readCard(base)), jobKey(readCard(selected)));
  const description = "A complete internship description.";
  const repaired = reconcileJobs([
    {...base, detailStatus: "card"},
    {...selected, detailStatus: "card"},
    {...selected, id: "101", description, detailStatus: "captured"},
  ]);
  assert.equal(repaired.length, 1);
  assert.equal(repaired[0].company, "Example Company");
  assert.equal(repaired[0].location, "香港");
  assert.equal(repaired[0].description, description);
  assert.equal(reconcileJobs([{...repaired[0], id: "111"}, {...repaired[0], id: "112"}]).length, 2);
});

test("structured search records supplement the current page without bringing in an old or unrelated result list", () => {
  const loaded = {jobs: [job("101", "Quant", {description: "Full text here."}), job("102", "Analyst"), job("103", "Unrelated")], list: ["101", "102"]};
  let snapshot = withBrowserData({cards: [job("101", "Quant"), job("", "更多")]}, loaded);
  assert.deepEqual(snapshot.cards.map(({id}) => id), ["101", "102"]);
  assert.deepEqual(snapshot.browserJobs.map(({id}) => id), ["101"]);
  assert.equal(snapshot.cards[0].description, undefined);
  snapshot = withBrowserData({cards: [job("103", "Next page")]}, loaded);
  assert.deepEqual(snapshot.cards.map(({id}) => id), ["103"]);
  snapshot = withBrowserData({cards: []}, {...loaded, list: []});
  assert.deepEqual(snapshot.cards, []);
});

test("export uses confirmed browser details before attempting a click and drops old menu records", async () => {
  const run = {sourceUrl: resultsUrl, pagesVisited: 0, jobs: [job("999", "更多", {detailStatus: "card"})]};
  const commands = [];
  const pageState = withBrowserData({url: resultsUrl, currentJobId: "101", cards: [], page: 1,
    count: 1, countText: "1 条结果", last: true},
  {jobs: [job("101", "Quant", {description: "A long internship description.", source: "inline"})], list: ["101"]});
  await runExport({
    run,
    page: async (command) => {
      commands.push(command);
      if (command === "snapshot") return pageState;
      if (command === "top" || command === "scroll") return {moved: false};
      if (command === "next") return {clicked: false};
      assert.fail("Unexpected command " + command);
    },
    save: async () => {},
    signal: new AbortController().signal,
    wait: async () => {},
  });
  assert.deepEqual(run.jobs.map(({id, detailStatus, detailSource}) => [id, detailStatus, detailSource]), [["101", "captured", "inline"]]);
  assert.ok(!commands.includes("pick"));
  assert.equal(run.coverage, "reached-end");
});

test("a confirmed job without a safe click target uses its normal detail page and returns to results", async () => {
  const run = {sourceUrl: resultsUrl, pagesVisited: 0, jobs: []};
  const card = job("101", "Quant Intern", {company: "Company", location: "香港"});
  let view = false;
  let opened = 0;
  let returned = 0;
  await runExport({
    run,
    page: async (command) => {
      if (command === "top" || command === "scroll") return {moved: false};
      if (command === "pick") return {clicked: false};
      if (command === "next") return {clicked: false};
      assert.equal(command, "snapshot");
      if (!view) return {url: resultsUrl, currentJobId: "101", cards: [card], page: 1, count: 1, countText: "1 条结果", last: true};
      return {url: "https://www.linkedin.com/jobs/view/101/", view, currentJobId: "101", cards: [],
        detail: {id: "101", title: "Quant Intern", description: "A distinct internship description.", topText: "Quant Intern\nCompany"}};
    },
    openJob: async (id, url) => {
      assert.equal(id, "101");
      assert.equal(url, resultsUrl);
      opened++;
      view = true;
    },
    goBack: async () => { returned++; view = false; },
    save: async () => {},
    signal: new AbortController().signal,
    wait: async () => {},
  });
  assert.equal(opened, 1);
  assert.equal(returned, 1);
  assert.equal(run.jobs[0].detailSource, "page");
  assert.equal(run.coverage, "reached-end");
});

test("rerunning a saved search checks missing company fields even after a legacy profile check", async () => {
  const card = job("202", "Research Intern", {company: "Evervale One", location: "香港"});
  const description = "The original complete job description.";
  const bio = "We develop and evaluate products for households in Hong Kong and other markets.";
  const run = {sourceUrl: resultsUrl, pagesVisited: 0, jobs: [{
    ...card, description, detailStatus: "captured", companyProfileChecked: true, companyDescription: "  ",
  }]};
  let selected = false;
  let expanded = false;
  const commands = [];
  const options = {
    run,
    onePage: true,
    save: async () => {},
    wait: async () => {},
    signal: new AbortController().signal,
    page: async (command, argument) => {
      if (command === "top" || command === "scroll") return {moved: false};
      if (command === "pick") {
        commands.push(command);
        assert.deepEqual(argument, card);
        selected = true;
        return {clicked: true};
      }
      if (command === "expand-company") {
        commands.push(command);
        assert.deepEqual(argument, {id: card.id, title: card.title});
        expanded = true;
        return {clicked: true};
      }
      assert.equal(command, "snapshot");
      return {url: resultsUrl, cards: [card], page: 1, currentJobId: selected ? card.id : "101",
        detail: selected ? {id: card.id, title: card.title, topText: card.company + "\n" + card.title,
          description: "The listing displays a revised job description.",
          companyProfile: {hasMore: !expanded,
            text: "公司简介\nEvervale One\n零售业\n2-10 位员工\n领英上的 1 位员工\n"
              + (expanded ? bio : "We develop and evaluate products… 更多")}} : null};
    },
  };
  await runExport(options);
  assert.deepEqual(commands, ["pick", "expand-company"]);
  assert.equal(run.jobs.length, 1);
  assert.equal(run.jobs[0].description, description);
  assert.equal(run.jobs[0].companyDescription, bio);
  assert.equal(run.jobs[0].companySize, "2-10 位员工");
  assert.equal(run.jobs[0].companyEmployeesOnLinkedIn, "领英上的 1 位员工");
  assert.equal(run.jobs[0].companyDescriptionTruncated, false);
  assert.deepEqual(missingJobFields(run.jobs[0]), []);
  const events = run.diagnostics.at(-1).events.filter((event) => event.jobAttempt === 1);
  assert.deepEqual(events.map(({event}) => event), ["job-start", "job-card-click", "detail-wait",
    "company-description-expansion", "company-profile", "job-finish"]);
  assert.equal(events[3].outcome, "expanded");
  assert.equal(events[4].size, true);
  assert.deepEqual(events[5].missingAfter, []);
  assert.doesNotMatch(JSON.stringify(events), /We develop and evaluate|The original complete job description/u);
  commands.length = 0;
  selected = false;
  await runExport(options);
  assert.deepEqual(commands, []);

  Object.assign(run.jobs[0], {companyDescription: "We develop and evaluate products", companyDescriptionTruncated: true});
  expanded = false;
  await runExport(options);
  assert.deepEqual(commands, ["pick", "expand-company"]);
  assert.equal(run.jobs[0].companyDescription, bio);
  assert.deepEqual(missingJobFields(run.jobs[0]), []);
});

test("a missing company size remains pending until available and does not replace the saved bio", async () => {
  const card = job("202", "Research Intern", {company: "Evervale One", location: "香港"});
  const originalBio = "A complete company profile, saved earlier.";
  const run = {sourceUrl: resultsUrl, pagesVisited: 0, jobs: [{
    ...card, description: "The original job description.", detailStatus: "captured", companyDescription: originalBio,
    companyDescriptionTruncated: false, companyIndustry: "零售业", companyEmployeesOnLinkedIn: "领英上的 1 位员工",
  }]};
  let selected = false;
  let size = "";
  let picks = 0;
  const options = {
    run,
    onePage: true,
    save: async () => {},
    wait: async () => {},
    signal: new AbortController().signal,
    page: async (command) => {
      if (command === "top" || command === "scroll") return {moved: false};
      if (command === "pick") {
        picks++;
        selected = true;
        return {clicked: true};
      }
      assert.equal(command, "snapshot");
      return {url: resultsUrl, cards: [card], page: 1, currentJobId: selected ? card.id : "101",
        detail: selected ? {id: card.id, title: card.title, topText: "Evervale One\nResearch Intern\n34 位申请者",
          description: "A different job description.",
          companyProfile: {text: ["公司简介", card.company, "零售业", size, "领英上的 1 位员工", "A revised company profile."].join("\n")}} : null};
    },
  };
  await runExport(options);
  assert.equal(picks, 1);
  assert.equal(run.jobs[0].companyDescription, originalBio);
  assert.equal(run.jobs[0].applicantInfo, "34 位申请者");
  assert.deepEqual(missingJobFields(run.jobs[0]), ["公司规模"]);

  selected = false;
  size = "2-10 位员工";
  await runExport(options);
  assert.equal(picks, 2);
  assert.equal(run.jobs.length, 1);
  assert.equal(run.jobs[0].companySize, size);
  assert.equal(run.jobs[0].companyDescription, originalBio);
  assert.deepEqual(missingJobFields(run.jobs[0]), []);
});

test("an empty job description is repaired despite its captured status, using a legacy direct link as its ID", async () => {
  const card = job("202", "Research Intern", {company: "Evervale One", location: "香港"});
  const description = "Review and evaluate local products.";
  const run = {sourceUrl: resultsUrl, pagesVisited: 0, jobs: [{
    ...card, id: "", url: "https://www.linkedin.com/jobs/view/research-intern-202/", detailStatus: "captured", description: " ",
  }]};
  await runExport({
    run,
    onePage: true,
    save: async () => {},
    wait: async () => {},
    signal: new AbortController().signal,
    page: async (command) => {
      if (command === "top" || command === "scroll") return {moved: false};
      assert.equal(command, "snapshot");
      return {url: resultsUrl, cards: [card], page: 1, currentJobId: card.id,
        detail: {id: card.id, title: card.title, topText: "Evervale One\nResearch Intern", description}};
    },
  });
  assert.equal(run.jobs.length, 1);
  assert.equal(run.jobs[0].id, card.id);
  assert.equal(run.jobs[0].description, description);
  assert.equal(run.jobs[0].detailStatus, "captured");
});

test("the runner rechecks the pager and continues through page 3 when the page 2 snapshot missed Next", async () => {
  const run = {sourceUrl: resultsUrl, pagesVisited: 0, jobs: []};
  let number = 1;
  let lastPageConsulted;
  await runExport({
    run,
    page: async (command, argument) => {
      if (command === "top" || command === "scroll") return {moved: false};
      if (command === "next") {
        assert.equal(argument.page, number);
        lastPageConsulted = number;
        if (number === 3) return {clicked: false};
        number++;
        return {clicked: true};
      }
      assert.equal(command, "snapshot");
      const id = String(100 + number);
      const title = "Internship " + number;
      const card = job(id, title);
      return {url: resultsUrl + "&start=" + (number - 1) * 25, currentJobId: id, page: number,
        cards: [card], hasNext: number === 1, last: number === 3, count: 3, countText: "3 条结果",
        browserJobs: [job(id, title, {source: "inline", description: "Job description for " + title})]};
    },
    save: async () => {},
    signal: new AbortController().signal,
    wait: async () => {},
  });
  assert.equal(lastPageConsulted, 3);
  assert.equal(run.pagesVisited, 3);
  assert.deepEqual(run.jobs.map(({id, detailStatus}) => [id, detailStatus]), [
    ["101", "captured"], ["102", "captured"], ["103", "captured"],
  ]);
  assert.equal(run.coverage, "reached-end");
});

test("two cards with identical employer and title are matched to their own selected job IDs", async () => {
  const hongKong = job("", "LLM Engineer", {company: "TCL", location: "香港"});
  const newTerritories = {...hongKong, location: "新界"};
  const other = job("303", "Quantitative Researcher", {company: "Another company", location: "香港"});
  const cards = [other, hongKong, newTerritories];
  const detailFor = (card) => ({title: card.title, topText: [card.title, card.company, card.location].join("\n"),
    id: card.id || (card.location === "香港" ? "101" : "202"),
    description: "Full position description for " + card.title + " in " + card.location});
  const run = {sourceUrl: resultsUrl, pagesVisited: 18, jobs: [
    {...hongKong, detailStatus: "card"},
    {...newTerritories, id: "101", description: detailFor(hongKong).description, detailStatus: "captured"},
    {...other, description: detailFor(other).description, detailStatus: "captured"},
  ]};
  let current = newTerritories;
  const clicked = [];
  await runExport({
    run,
    page: async (command, raw) => {
      if (command === "top" || command === "scroll") return {moved: false};
      if (command === "pick") {
        clicked.push(raw);
        current = raw;
        return {clicked: true};
      }
      assert.equal(command, "snapshot");
      const detail = detailFor(current);
      return {url: resultsUrl + "&start=50", cards, page: 3, currentJobId: detail.id, detail};
    },
    save: async () => {},
    wait: async () => {},
    signal: new AbortController().signal,
    onePage: true,
  });
  assert.deepEqual(clicked, [other, hongKong, other, newTerritories]);
  assert.deepEqual(run.jobs.filter((row) => row.title === "LLM Engineer").map((row) =>
    [row.id, row.location, row.description, row.detailStatus]), [
    ["101", "香港", detailFor(hongKong).description, "captured"],
    ["202", "新界", detailFor(newTerritories).description, "captured"],
  ]);
});

test("a confirmed detail title and ID are saved even when the description times out", async (t) => {
  t.mock.timers.enable({apis: ["Date"], now: 1000});
  const card = job("", "Quant Intern", {company: "Example Company"});
  const run = {sourceUrl: resultsUrl, pagesVisited: 0, jobs: []};
  let selected = false;
  await runExport({
    run,
    page: async (command) => {
      if (command === "top" || command === "scroll") return {moved: false};
      if (command === "pick") {
        selected = true;
        return {clicked: true};
      }
      assert.equal(command, "snapshot");
      return {url: resultsUrl, page: 1, cards: [card], currentJobId: selected ? "202" : "101",
        detail: selected ? {id: "202", title: card.title, topText: "", description: ""} : null};
    },
    save: async () => {},
    wait: async (time) => t.mock.timers.tick(Math.max(time, 5000)),
    signal: new AbortController().signal,
    onePage: true,
  });
  assert.equal(run.jobs.length, 1);
  assert.equal(run.jobs[0].id, "202");
  assert.equal(run.jobs[0].url, "https://www.linkedin.com/jobs/view/202/");
  assert.equal(run.jobs[0].detailStatus, "card");
  assert.match(run.jobs[0].detailIssue, /详情已加载/u);
  const events = run.diagnostics[0].events.filter((entry) => entry.jobAttempt === 1);
  const wait = events.find((entry) => entry.event === "detail-wait");
  assert.equal(wait.outcome, "timeout");
  assert.equal(wait.observation.reason, "description-not-detected");
  assert.equal(wait.observation.selectedJobId, "202");
  assert.ok(wait.elapsedMs >= 14000);
  assert.equal(events.at(-1).jobId, "202");
  assert.ok(events.at(-1).missingAfter.includes("职位说明"));
});

test("the runner pauses before a hidden click and excludes a long background wait from the description timeout", async (t) => {
  t.mock.timers.enable({apis: ["Date"], now: 1000});
  const card = job("202", "Quant Intern", {company: "Example Company", location: "香港"});
  const run = {sourceUrl: resultsUrl, pagesVisited: 0, jobs: []};
  const descriptions = "A complete description loads after the tab becomes visible again.";
  const statuses = [];
  let clicked = false;
  let clickPauseDone = false;
  let detailPauseDone = false;
  let visibilityPolls = 0;
  const state = (visibility) => ({url: resultsUrl, page: 1, visibility, currentJobId: clicked ? card.id : "101"});
  await runExport({
    run,
    onePage: true,
    signal: new AbortController().signal,
    save: async (value) => statuses.push(value.status),
    wait: async (ms) => t.mock.timers.tick(ms),
    page: async (command) => {
      if (command === "top" || command === "scroll") return {moved: false};
      if (command === "visibility") {
        if (++visibilityPolls < 25) return state("hidden");
        visibilityPolls = 0;
        if (clicked) detailPauseDone = true;
        else clickPauseDone = true;
        return state("visible");
      }
      if (command === "pick") {
        assert.equal(clicked, false);
        if (!clickPauseDone) return state("hidden");
        clicked = true;
        return {clicked: true};
      }
      assert.equal(command, "snapshot");
      if (clicked && !detailPauseDone) return state("hidden");
      return {...state("visible"), cards: [card],
        detail: clicked ? {id: card.id, title: card.title, topText: card.company, description: descriptions} : null};
    },
  });
  assert.equal(run.jobs[0].description, descriptions);
  assert.equal(statuses.filter((status) => status.includes("已暂停")).length, 2);
  const events = run.diagnostics[0].events;
  const wait = events.find((entry) => entry.event === "detail-wait");
  assert.equal(wait.outcome, "confirmed");
  assert.equal(wait.polls, 2);
  assert.ok(wait.pausedMs > 14000);
  assert.ok(wait.elapsedMs - wait.pausedMs < 14000);
  assert.equal(events.filter((entry) => entry.event === "visibility-resumed").length, 2);
});

test("stopping a hidden search preserves cached jobs without making any changes to the page", async () => {
  const controller = new AbortController();
  const card = job("202", "Quant Intern", {detailStatus: "card"});
  const run = {sourceUrl: resultsUrl, pagesVisited: 0, jobs: [card]};
  const commands = [];
  await runExport({
    run,
    signal: controller.signal,
    save: async () => {},
    wait: async () => controller.abort(),
    page: async (command) => {
      commands.push(command);
      assert.equal(command, "snapshot");
      return {url: resultsUrl, visibility: "hidden"};
    },
  });
  assert.deepEqual(commands, ["snapshot"]);
  assert.deepEqual(run.jobs, [card]);
  assert.equal(run.diagnostics[0].events.find((entry) => entry.event === "run-interrupted").reason, "user-stopped");
});

for (const repairOnly of [false, true]) {
  test("finds saved jobs absent from the search via direct links " + (repairOnly ? "from the repair button" : "after the last page"), async () => {
    const old = job("202", "Historical job title", {company: "Example Company", location: "香港", detailStatus: "card"});
    const current = job("101", "Current job", {company: "Example Company", location: "香港", detailStatus: "captured",
      description: "Already saved", detailText: "Current job", companyDescription: "Company profile",
      companyDescriptionTruncated: false, companySize: "2-10 位员工", companyIndustry: "零售业",
      companyEmployeesOnLinkedIn: "领英上的 1 位员工"});
    const run = {sourceUrl: resultsUrl, pagesVisited: 0, jobs: [old, current]};
    const actions = [];
    let opened = false;
    await runExport({
      run,
      repairOnly,
      signal: new AbortController().signal,
      save: async () => {},
      wait: async () => {},
      openSavedJob: async (id, url) => {
        assert.equal(id, old.id);
        assert.equal(url, resultsUrl);
        actions.push("open");
        opened = true;
      },
      restoreSearch: async (id, url) => {
        assert.equal(id, old.id);
        assert.equal(url, resultsUrl);
        actions.push("restore");
        return true;
      },
      page: async (command) => {
        if (command === "top" || command === "scroll" || command === "next") {
          assert.equal(repairOnly, false);
          return {moved: false, clicked: false};
        }
        assert.equal(command, "snapshot");
        return opened
          ? {url: "https://www.linkedin.com/jobs/view/202/", view: true, currentJobId: "202", cards: [],
            detail: {id: "202", title: "Updated job title on the original posting", topText: "Example Company",
              description: "The full historical position description.", companyProfile: {text: "About the company\nExample Company\nSoftware • 2-10 employees\nA company profile."}}}
          : {url: resultsUrl, currentJobId: "101", cards: [current], page: 1, last: true, count: 1, countText: "1 result"};
      },
    });
    assert.equal(run.coverage, repairOnly ? "repair-saved" : "reached-end");
    assert.deepEqual(actions, ["open", "restore"]);
    assert.equal(run.jobs.length, 2);
    assert.equal(run.jobs.find(({id}) => id === old.id).description, "The full historical position description.");
    assert.equal(run.jobs.find(({id}) => id === old.id).companySize, "2-10 employees");
    assert.equal(run.jobs.find(({id}) => id === current.id).description, "Already saved");
  });
}

test("stopping a historical repair while hidden restores the original search", async () => {
  const controller = new AbortController();
  const old = job("202", "Historical job", {detailStatus: "card"});
  const run = {sourceUrl: resultsUrl, pagesVisited: 0, jobs: [old]};
  const restored = [];
  let opened = false;
  await runExport({
    run,
    repairOnly: true,
    signal: controller.signal,
    save: async () => {},
    wait: async () => controller.abort(),
    openSavedJob: async () => { opened = true; },
    restoreSearch: async (id, url) => { restored.push(id, url); return true; },
    page: async (command) => {
      assert.equal(command, "snapshot");
      return opened
        ? {url: "https://www.linkedin.com/jobs/view/202/", view: true, visibility: "hidden"}
        : {url: resultsUrl, page: 1, cards: []};
    },
  });
  assert.deepEqual(restored, [old.id, resultsUrl]);
  assert.equal(run.coverage, "partial");
  assert.ok(run.diagnostics[0].events.some((entry) => entry.event === "restore-search"));
});

test("interrupted runs keep the last three diagnostic histories and omit raw errors and search URLs", async () => {
  const run = {sourceUrl: resultsUrl + "&trackingId=private-value", pagesVisited: 0, jobs: []};
  let lastSaved;
  for (let index = 0; index < 4; index++) {
    const controller = new AbortController();
    if (index === 3) controller.abort();
    await runExport({
      run,
      extensionVersion: "1.4." + index,
      page: async () => { throw new Error("raw error mentioning private-value"); },
      save: async (value) => { lastSaved = JSON.parse(JSON.stringify(value.diagnostics)); },
      signal: controller.signal,
    });
  }
  assert.deepEqual(lastSaved.map((item) => item.extensionVersion), ["1.4.1", "1.4.2", "1.4.3"]);
  assert.equal(lastSaved[0].events.find((entry) => entry.event === "page-command-failed").command, "snapshot");
  assert.equal(lastSaved[2].events.find((entry) => entry.event === "run-interrupted").reason, "user-stopped");
  assert.equal(lastSaved[2].events.at(-1).coverage, "partial");
  assert.ok(lastSaved.every((item) => item.finishedAt));
  assert.doesNotMatch(JSON.stringify(lastSaved), /private-value|raw error|trackingId/u);
});
