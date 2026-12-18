// Chrome copies this function into the selected tab's isolated world.
export function inspectPage(command, argument = {}) {
  const pageUrl = new URL(location.href);
  const linkedIn = (url) => url.protocol === "https:" && (url.hostname === "linkedin.com" || url.hostname.endsWith(".linkedin.com"));
  const view = /^\/jobs\/view\//u.test(pageUrl.pathname);
  const currentJobId = view ? pageUrl.pathname.match(/\/jobs\/view\/(?:[^/]+-)?(\d+)(?:\/|$)/u)?.[1] || ""
    : pageUrl.searchParams.get("currentJobId") || "";
  const pageState = {url: pageUrl.href, view, currentJobId, visibility: document.visibilityState};
  if (!linkedIn(pageUrl) || /\/(?:checkpoint|challenge|authwall|login|uas|security-verification)(?:\/|$)/iu.test(pageUrl.pathname)) {
    return {...pageState, blocked: true};
  }
  if (!view && !/^\/jobs\/(?:search(?:-results)?|collections)(?:\/|$)/u.test(pageUrl.pathname)) {
    return {...pageState, unsupported: true};
  }
  if (command === "visibility" || pageState.visibility === "hidden") return pageState;

  const clean = (value = "") => value.replace(/\s+/gu, " ").trim();
  const equal = (left, right) => clean(left).normalize("NFKC").toLowerCase() === clean(right).normalize("NFKC").toLowerCase();
  const exists = (element) => Boolean(element?.getClientRects().length && getComputedStyle(element).visibility !== "hidden"
    && !element.closest("[inert], [hidden]"));
  const all = (query, root = document) => Array.from(root.querySelectorAll(query)).filter(exists);
  function first(selectors, root = document) {
    for (const selector of selectors) {
      const match = Array.from(root.querySelectorAll(selector)).find(exists);
      if (match) return match;
    }
  }
  const text = (element) => element?.innerText?.trim() || "";
  const label = (element) => clean(element?.getAttribute("aria-label") || text(element));
  const headings = "h1, h2, h3, h4, [role=heading]";
  const controls = "button, [role=button], a[href], [role=link]";
  const nonResults = "footer, [role=contentinfo], [role=menu], [role=menubar], [role=dialog], dialog, .global-footer, [data-view-name*='footer'], [data-testid*='footer']";
  const cardTitleSelectors = [
    ".job-card-list__title--link", ".job-card-container__link", "[data-testid='job-card-title']",
    "[data-view-name='job-card-title']", "[data-testid='job-search-result-title']", "h2 a", "h3 a", "h2", "h3",
  ];
  const aboutName = /^(?:关于职位|關於職位|職位詳情|About the job|About this job)$/iu;
  const companyName = /^(?:公司简介|公司簡介|公司介绍|公司介紹|公司概况|公司概況|About the company)$/iu;
  const moreName = /^(?:…\s*)?(?:更多|展开|展開|显示更多|顯示更多|查看更多|See more|Show more|Read more)$/iu;
  const menuName = /^(?:[.…\s]+|(?:更多|更多选项|更多選項|显示更多|顯示更多|查看更多|展开|展開|关于|關於|需要咨询|选择语言|選擇語言|隐私政策和条款|隱私權政策與條款|dismiss|more|more options|show more|see more|read more|about|privacy & terms|select language)[.…\s]*|https?:\/\/.*)$/iu;
  const nextName = /^(?:下一步|下一页|下一頁|下一個|下一个|Next(?: page)?|Go to next page|Navigate to next page)$/iu;
  const previousName = /^(?:上一步|上一页|上一頁|上一個|上一个|Previous(?: page)?|Go to previous page|Navigate to previous page)$/iu;
  const cardSelector = [
    "[data-occludable-job-id]", "[data-job-id]", "[data-entity-urn*='jobPosting:']",
    ".job-card-container", "[data-view-name='job-search-job-card']", "[data-view-name='job-card']",
    "[data-view-name='job-search-result']", "[data-view-name='job-search-result-card']",
    "[data-testid='job-card']", "[data-testid='job-search-result']", "[data-testid='job-search-result-card']",
  ].join(",");
  const resultRoot = first([
    ".scaffold-layout__list", ".jobs-search-results-list", ".jobs-search-results-list__list",
    "[data-testid='job-search-results-list']", "[data-view-name='job-search-results-list']",
  ]);
  const topSelector = [
    ".job-details-jobs-unified-top-card", ".jobs-unified-top-card", ".job-view-layout .top-card-layout",
    "[data-view-name='job-details-top-card']", "[data-testid='job-details-top-card']",
  ];
  const detailSelector = [
    "#job-details", ".jobs-description__content", ".jobs-box__html-content",
    "[data-view-name='job-description']", "[data-view-name='job-details-description']",
    "[data-testid='job-description']",
  ];
  const pageHeader = (document.querySelector("main,[role=main]") || document.body)?.innerText?.slice(0, 1600) || "";
  if (all("iframe[src*='captcha'], #captcha-internal, #challenge-page").length
    || /(?:security verification|verify (?:your identity|you are human)|automated activity detected|account temporarily restricted|安全验证|安全驗證|帐户受到限制|存取遭拒|access denied|too many requests)/iu.test(document.title + "\n" + pageHeader.slice(0, 230))) {
    return {blocked: true, url: pageUrl.href};
  }
  function idOf(element) {
    for (const name of ["data-occludable-job-id", "data-job-id", "data-job-posting-id", "data-entity-urn"]) {
      const value = element?.getAttribute(name)?.match(/(?:^|jobPosting(?:Card)?[:(]+)(\d+)(?:$|[),])/iu)?.[1];
      if (value) return value;
    }
    try {
      const href = element?.getAttribute("href");
      if (!href) return "";
      const url = new URL(href, pageUrl);
      if (!linkedIn(url) || url.origin !== pageUrl.origin) return "";
      const id = url.pathname.match(/\/jobs\/view\/(?:[^/]+-)?(\d+)(?:\/|$)/u)?.[1]
        || (/[?&]currentJobId=/u.test(href) ? url.searchParams.get("currentJobId") : "") || "";
      return /^\d+$/u.test(id) ? id : "";
    } catch {
      return "";
    }
  }

  const detailTop = first(topSelector);
  const detailRegion = first([".scaffold-layout__detail", ".jobs-search__job-details", "[data-testid='job-details-panel']"]);
  const descriptionElement = first(detailSelector);
  const aboutHeading = all(headings).find((node) => aboutName.test(clean(text(node)))) || all("main p, [role=main] p")
    .find((node) => aboutName.test(clean(text(node))));
  const outsideDetails = (node) => !detailRegion?.contains(node) && !detailTop?.contains(node)
    && !descriptionElement?.contains(node);
  const workspace = document.querySelector("#workspace, main, [role=main]") || document;
  const cardScope = resultRoot || workspace;
  const footerLinks = "a[href*='about.linkedin.com'], a[href*='/accessibility'], a[href*='/legal/professional-community-policies'], a[href*='/help/linkedin'], a[href*='safety.linkedin.com']";

  function allowed(node) {
    return outsideDetails(node) && !node.closest(nonResults);
  }

  function validTitle(value) {
    return value && !menuName.test(value.normalize("NFKC"));
  }

  function jobLink(node) {
    return Boolean(node?.matches("a[href]") && idOf(node) && validTitle(clean(text(node)))
      && !node.hasAttribute("aria-haspopup") && !node.closest(nonResults));
  }

  const titleOf = (node) => text(node).split("\n").map(clean).find(validTitle) || "";

  function getCards() {
    const links = all("a[href*='/jobs/view/'],a[href*='currentJobId=']", cardScope).filter((node) => allowed(node) && jobLink(node));
    const modernCards = new Map();
    for (const dismiss of all("button[aria-label], [role=button][aria-label]", cardScope)) {
      const title = label(dismiss).match(/^(?:关闭|關閉)\s*(.+?)\s*(?:职位|職位)$/u)?.[1]
        || label(dismiss).match(/^Dismiss\s+(?:job\s+)?(.+?)(?:\s+job)?$/iu)?.[1];
      if (!validTitle(title)) continue;
      const card = dismiss.parentElement?.closest("button, [role=button]");
      if (card && allowed(card) && cardScope.contains(card) && !card.hasAttribute("aria-haspopup")) modernCards.set(card, title);
    }
    const associated = links.map((link) => {
      const card = link.closest(cardSelector + ", li, [role=listitem], article");
      if (card && cardScope.contains(card)) return card;
      let parent = link;
      for (let depth = 0; depth < 4; depth++) {
        if (!parent.parentElement || parent.parentElement === cardScope) break;
        parent = parent.parentElement;
        if (!allowed(parent) || parent.querySelector(footerLinks)
          || links.filter((item) => parent.contains(item)).length !== 1) break;
        if (text(parent).split("\n").filter((line) => clean(line)).length >= 3) return parent;
      }
      return link;
    });
    const candidates = [...new Set([...modernCards.keys(), ...all(cardSelector, cardScope).filter(allowed), ...associated])];
    const cards = [];
    for (const card of candidates) {
      if (card === cardScope || card.contains(aboutHeading) || !allowed(card) || card.querySelector(footerLinks)
        || card.closest("nav, [role=navigation]")) continue;
      const modernTitle = modernCards.get(card);
      if (modernCards.size && !modernTitle) continue;
      const cardLinks = links.filter((link) => card === link || card.contains(link));
      const ids = new Set(cardLinks.map(idOf).filter(Boolean));
      if (ids.size > 1) continue;
      const namedTitle = first(cardTitleSelectors, card);
      const titleNode = [namedTitle, ...cardLinks, first(["strong"], card)].find((item) =>
        item && titleOf(item) && !item.closest(nonResults));
      const rawCard = text(card);
      const lines = rawCard.split("\n").map(clean).filter(validTitle);
      const title = (modernTitle || titleOf(titleNode) || lines[0] || "").replace(/\s*[（(](?:已通过验证的职位|已通過驗證的職位|Verified(?: job)?)[）)]\s*/iu, "");
      const id = idOf(card) || ids.values().next().value || "";
      const company = text(first([".job-card-container__primary-description", ".artdeco-entity-lockup__subtitle", "[data-testid='job-card-company']"], card));
      const jobLocation = text(first([".job-card-container__metadata-item", ".artdeco-entity-lockup__caption", "[data-testid='job-card-location']"], card));
      if (!validTitle(title) || (!modernTitle && (!rawCard || (lines.length < 3 && !(id && (company || jobLocation)))))) continue;
      if (!modernTitle && !id && !card.matches(cardSelector)) continue;
      const titleControl = titleNode?.closest(controls);
      const clickableCard = card.matches(".job-card-container--clickable, .job-card-container[tabindex], [role=link], [role=button]")
        && (id || resultRoot?.contains(card)) && !card.hasAttribute("aria-haspopup") ? card : null;
      const titleButton = titleControl && card.contains(titleControl) && titleControl.matches("button, [role=button], [role=link]")
        && !titleControl.hasAttribute("aria-haspopup") && equal(label(titleControl), title);
      const node = (modernTitle ? card : null) || cardLinks.find((link) => !id || idOf(link) === id)
        || (titleButton ? titleControl : clickableCard);
      const data = {
        id, title, company,
        location: jobLocation,
        verified: Boolean(card.querySelector("[aria-label*='已通过验证的职位'], [aria-label*='Verified job' i]")),
        rawCard: modernTitle && !lines.some((line) => equal(line, title)) ? [title, rawCard].filter(Boolean).join("\n") : rawCard,
      };
      cards.push({card, node, clickableCard, data});
    }
    const filtered = cards.filter(({card, data}) => !cards.some((other) => other.card !== card
      && other.card.contains(card) && other.node && (!data.id || other.data.id === data.id)));
    filtered.sort((a, b) => a.card.compareDocumentPosition(b.card) & Node.DOCUMENT_POSITION_PRECEDING ? 1 : -1);
    const unique = new Map();
    for (const item of filtered) {
      const key = item.data.id || clean(item.data.rawCard);
      if (!unique.has(key)) unique.set(key, item);
    }
    return [...unique.values()];
  }

  const cards = view ? [] : getCards();
  function scrollTarget() {
    for (let node = cards[0]?.card?.parentElement || resultRoot; node && node !== document.body; node = node.parentElement) {
      if (/(?:auto|scroll|overlay)/u.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight + 3) return node;
    }
    return document.scrollingElement;
  }
  function pagination() {
    const pagerSelector = ".jobs-search-pagination, .artdeco-pagination, [data-testid*='pagination'], [data-view-name*='pagination']";
    const explicitPage = /^(?:第\s*(\d+)\s*[页頁]|(?:Go to page|Page)\s+(\d+))$/iu;
    const explicitNumber = (node) => Number(label(node).match(explicitPage)?.slice(1).find(Boolean)) || 0;
    const pageNumber = (node) => {
      const bare = clean(text(node));
      return explicitNumber(node) || (/^\d+$/u.test(bare) ? Number(bare) : 0);
    };
    const roots = all(pagerSelector + ", nav, [role=navigation]").filter(allowed);
    const pagedRoots = roots.filter((root) => root.matches(pagerSelector)
      || all(controls, root).some((node) => pageNumber(node)
        && (node.hasAttribute("aria-current") || node.closest("[aria-current]"))));
    const resultControls = (root) => all(controls, root).filter((node) => allowed(node)
      && !cards.some(({card}) => card.contains(node)) && !node.hasAttribute("aria-haspopup"));

    function numericControls(nodes) {
      const named = nodes.filter(explicitNumber);
      if (new Set(named.map(pageNumber)).size >= 2) return named;
      const groups = new Map();
      for (const node of nodes) {
        if (!pageNumber(node)) continue;
        const list = node.closest(pagerSelector + ", ul, ol, [role=list]") || node.parentElement;
        if (!list || list.querySelector(footerLinks) || cards.some(({card}) => list.contains(card))) continue;
        if (!groups.has(list)) groups.set(list, []);
        groups.get(list).push(node);
      }
      return [...groups.values()].find((group) => new Set(group.map(pageNumber)).size >= 2) || [];
    }
    const list = scrollTarget();
    const scoped = pagedRoots.find((root) => resultRoot?.contains(root) || list?.contains(root)) || pagedRoots[0];
    const listScope = resultRoot || (list !== document.scrollingElement ? list : null);
    const nearby = listScope ? resultControls(listScope) : [];
    const formal = scoped ? resultControls(scoped) : [];
    const workspaceControls = resultControls(workspace);
    const numbers = [formal, nearby, workspaceControls].map(numericControls).find((group) => group.length) || [];
    const searchControls = [...new Set([...formal, ...nearby, ...(numbers.length ? workspaceControls : [])])];
    const enabled = (node) => !node.matches(":disabled, [aria-disabled=true], .artdeco-button--disabled")
      && node.getAttribute("target") !== "_blank";
    const current = numbers.find((node) => /^(?:page|true)$/u.test(node.getAttribute("aria-current")
      || node.closest("[aria-current]")?.getAttribute("aria-current") || "")
      || node.matches("[aria-selected=true], .active"));
    const next = searchControls.find((node) => nextName.test(label(node)) || node.rel === "next"
      || node.classList.contains("jobs-search-pagination__button--next"));
    const previous = searchControls.find((node) => previousName.test(label(node)) || node.rel === "prev"
      || node.classList.contains("jobs-search-pagination__button--previous"));
    const offset = Number(pageUrl.searchParams.get("start") || 0);
    const jobsPerPage = 25;
    const offsetPage = /^\/jobs\/search-results\/?$/u.test(pageUrl.pathname) && offset >= 0 && offset % jobsPerPage === 0
      ? offset / jobsPerPage + 1 : 0;
    const currentNumber = pageNumber(current) || Number(argument.page) || offsetPage;
    const numberedNext = numbers.find((node) => pageNumber(node) === currentNumber + 1 && enabled(node));
    const hasHigherNumber = currentNumber > 0 && numbers.some((node) => pageNumber(node) > currentNumber);
    return {
      number: currentNumber,
      next: numberedNext || (next && enabled(next) ? next : null),
      previous: Boolean(previous && enabled(previous)),
      last: Boolean(!hasHigherNumber && !numberedNext && (next && !enabled(next)
        || currentNumber > 1 && previous && !next && numbers.some((node) => pageNumber(node) === currentNumber))),
    };
  }
  const paginationState = pagination();
  let companyProfileDetection;

  function companyProfile(about, id, title) {
    const scope = detailRegion || workspace;
    const separate = (node) => !node.closest(nonResults) && !node.contains(aboutHeading || about)
      && !cards.some(({card}) => card.contains(node) || node.contains(card));
    const heading = all(headings + ", p", scope).find((node) => companyName.test(clean(text(node))) && separate(node)
      && (!aboutHeading || Boolean(aboutHeading.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)));
    const known = first([".jobs-company__box", ".jobs-company",
      "[data-view-name='job-details-company-info']", "[data-testid='job-details-company-info']"], scope);
    let box = known && separate(known) && (!heading || known.contains(heading)) ? known : null;
    if (!box && heading) {
      const hasStats = /(?:关注者|關注者|followers?|员工|員工|僱員|employees?)/iu;
      for (let node = heading.parentElement, depth = 0; node && node !== workspace && node !== document.body && depth < 7;
        node = node.parentElement, depth++) {
        if (!separate(node)) break;
        const value = text(node);
        if (value.length <= text(heading).length + 12) continue;
        box = node;
        if (value.split("\n").some((line) => line.trim().length >= 65 && !hasStats.test(line))) break;
      }
    }
    companyProfileDetection = box ? (box === known ? "known-container" : "heading-container")
      : heading ? "heading-without-safe-container" : known ? "known-container-rejected" : "heading-not-detected";
    if (!box) return command === "expand-company" ? {clicked: false, reason: companyProfileDetection} : null;
    const summary = first([".jobs-company__company-description",
      "[data-testid='company-description']", "[data-view-name='company-description']"], box);
    const boundary = all(headings + ", p", box).find((node) =>
      /^(?:将来是否有意向与我们合作[？?]?|將來是否有意向與我們合作[？?]?|Interested in working with us in the future\??|Similar jobs|类似职位|類似職位|公司照片|Company photos)$/iu.test(clean(text(node))));
    const companyMore = /^(?:查看更多公司简介|顯示更多公司簡介|Show more about the company)$/iu;
    const candidates = all("button, [role=button]", box).filter((node) =>
      (moreName.test(label(node)) || companyMore.test(label(node)))
      && node.getAttribute("aria-expanded") !== "true" && node.getAttribute("aria-disabled") !== "true"
      && !node.closest(nonResults) && !node.hasAttribute("aria-haspopup") && !node.hasAttribute("href")
      && (!heading || Boolean(heading.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING))
      && (!boundary || Boolean(node.compareDocumentPosition(boundary) & Node.DOCUMENT_POSITION_FOLLOWING)));
    const more = candidates.find((node) => summary?.contains(node) || companyMore.test(label(node))) || candidates[0];
    if (command === "expand-company") {
      const confirmedId = id || (title && equal(title, argument.title) ? currentJobId : "");
      if (!confirmedId || confirmedId !== argument.id || (currentJobId && confirmedId !== currentJobId)) {
        return {clicked: false, reason: "job-id-unconfirmed"};
      }
      if (!more) return {clicked: false, reason: "expand-control-not-detected"};
      more.click();
      return {clicked: true};
    }
    return {text: text(box), description: text(summary), hasMore: Boolean(more)};
  }

  function detail() {
    let about = descriptionElement;
    if (!about && aboutHeading) {
      for (let container = aboutHeading.parentElement; container && container !== document.body; container = container.parentElement) {
        if (container.matches("main, [role=main]") || cards.some(({card}) => container.contains(card))) break;
        if (text(container).length >= text(aboutHeading).length + 30) {
          about = container;
          break;
        }
      }
    }
    const titleLink = currentJobId && all("a[href*='/jobs/view/']", workspace).find((node) =>
      idOf(node) === currentJobId && validTitle(titleOf(node)) && !node.closest(nonResults)
      && !cards.some(({card}) => card.contains(node))
      && (!aboutHeading || Boolean(node.compareDocumentPosition(aboutHeading) & Node.DOCUMENT_POSITION_FOLLOWING)));
    if (!about) {
      if (command === "expand") return {clicked: false, reason: "description-not-detected"};
      if (!titleLink) return null;
      const id = idOf(titleLink);
      const profile = companyProfile(null, id);
      if (command === "expand-company") return profile;
      return {description: "", title: titleOf(titleLink), id, topText: "", companyProfile: profile, companyProfileDetection};
    }
    const more = all("button, [role=button]", about).find((node) => moreName.test(label(node))
      && !node.closest(nonResults) && !node.hasAttribute("aria-haspopup") && !node.matches("a[href]"));
    if (command === "expand") {
      if (about.querySelector(footerLinks)) return {clicked: false, reason: "description-container-rejected"};
      if (!more) return {clicked: false, reason: "expand-control-not-detected"};
      more.click();
      return {clicked: true};
    }
    let description = text(about).split("\n");
    const companyIndex = description.findIndex((line) => companyName.test(clean(line)));
    if (companyIndex >= 0) description = description.slice(0, companyIndex);
    description = description.filter((line) => !aboutName.test(clean(line)) && !moreName.test(clean(line))).join("\n").trim();
    let top = detailTop;
    let inferredTitle = "";
    if (!top && titleLink) {
      top = titleLink.parentElement;
      inferredTitle = titleOf(titleLink);
      for (let depth = 0; depth < 4 && top?.parentElement; depth++) {
        const parent = top.parentElement;
        if (parent === cardScope || parent.contains(about) || cards.some(({card}) => parent.contains(card)) || parent.querySelector(footerLinks)) break;
        top = parent;
      }
    }
    if (!top && detailRegion) top = first(["header", "h1", "h2"], detailRegion)?.parentElement;
    if (!top && aboutHeading) {
      const cardTitles = cards.map(({data}) => data.title);
      const title = all(headings + ", main p, [role=main] p").findLast((node) =>
        Boolean(node.compareDocumentPosition(aboutHeading) & Node.DOCUMENT_POSITION_FOLLOWING)
        && !cards.some(({card}) => card.contains(node)) && cardTitles.some((name) => equal(name, text(node))));
      if (title) {
        top = title.parentElement;
        inferredTitle = clean(text(title));
      }
    }
    if (!top && view) top = first(["main h1", "h1"])?.parentElement;
    const topText = text(top);
    const title = (inferredTitle || clean(text(top?.matches(headings) ? top : top?.querySelector(headings)) || ""))
      .replace(/\s*[（(](?:已通过验证的职位|已通過驗證的職位|Verified(?: job)?)[）)]\s*/iu, "");
    const id = idOf(titleLink) || all("a[href*='/jobs/view/'], a[href*='currentJobId=']", top || about).map(idOf).find(Boolean)
      || (view ? currentJobId : "");
    const profile = companyProfile(about, id, title);
    if (command === "expand-company") return profile;
    return {description, title, id, topText, hasMore: Boolean(more), companyProfile: profile, companyProfileDetection,
      maybeClipped: /(?:…|\.\.\.)\s*(?:更多|See more|Show more)\s*$/iu.test(description)};
  }

  if (command === "pick") {
    let entry = cards.find(({data}) => argument.id && data.id ? data.id === argument.id
      : equal(data.title, argument.domTitle || argument.title) && data.rawCard === argument.rawCard);
    if (!entry && argument.title) {
      const matching = cards.filter(({data}) => (!argument.id || !data.id || data.id === argument.id)
        && equal(data.title, argument.domTitle || argument.title));
      if (matching.length === 1) entry = matching[0];
    }
    const node = entry?.node?.getAttribute("target") === "_blank" ? entry.clickableCard : entry?.node;
    const href = node?.getAttribute("href");
    if (!entry) return {clicked: false, reason: "card-not-matched"};
    if (!node) return {clicked: false, reason: "card-has-no-click-target"};
    if (!allowed(node) || menuName.test(label(node)) || node.hasAttribute("aria-haspopup")
      || node.matches(":disabled, [aria-disabled=true]") || node.getAttribute("target") === "_blank") {
      return {clicked: false, reason: "card-click-target-rejected"};
    }
    if (href) {
      let target;
      try { target = new URL(href, pageUrl); } catch { return {clicked: false, reason: "card-link-invalid"}; }
      if (!linkedIn(target) || target.origin !== pageUrl.origin || !/^\/jobs\/(?:search(?:-results)?|collections|view)(?:\/|$)/u.test(target.pathname)) {
        return {clicked: false, reason: "card-link-rejected"};
      }
    }
    node.scrollIntoView({block: "nearest"});
    node.click();
    return {clicked: true};
  }
  if (command === "next") {
    const node = paginationState.next;
    if (!node) return {clicked: false, reason: "next-control-not-detected"};
    const href = node.getAttribute("href");
    if (href) {
      let target;
      try { target = new URL(href, pageUrl); } catch { return {clicked: false, reason: "next-link-invalid"}; }
      if (target.origin !== pageUrl.origin || !/^\/jobs\/(?:search(?:-results)?|collections)(?:\/|$)/u.test(target.pathname)) {
        return {clicked: false, reason: "next-link-rejected"};
      }
    }
    node.scrollIntoView({block: "nearest"});
    node.click();
    return {clicked: true};
  }
  if (command === "expand" || command === "expand-company") return detail() || {clicked: false, reason: "panel-not-detected"};
  if (command === "scroll" || command === "top") {
    const scroller = scrollTarget();
    const before = scroller.scrollTop;
    const distance = Math.max(50, Math.floor(scroller.clientHeight * 0.65));
    scroller.scrollTo({top: command === "top" ? 0 : before + distance, behavior: "instant"});
    return {moved: scroller.scrollTop !== before};
  }

  const countText = pageHeader.match(/(?:\d[\d,.]*\s*\+?\s*(?:条结果|條結果|項結果|個結果|results|jobs found))/iu)?.[0] || "";
  const count = Number(countText.match(/\d[\d,.]*/u)?.[0].replace(/[,.]/gu, "")) || 0;
  return {
    ...pageState, countText, count,
    cards: cards.map(({data}) => data), detail: detail(),
    page: paginationState.number, previous: paginationState.previous,
    hasNext: Boolean(paginationState.next), last: paginationState.last,
  };
}
