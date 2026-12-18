import {hasCapturedDescription, hasCompleteCompanyDescription, hasText, isJobTitle, isLinkedIn, jobKey, jobUrl,
  missingJobFields, parseCompanyProfile, readCard, reconcileJobs, token, upsertJob} from "./data.mjs";

export function searchKey(value) {
  const url = new URL(value);
  const filters = [...url.searchParams.entries()].filter(([name]) =>
    /^(?:keywords|geoId|location|distance|sortBy|company|f_.+)$/u.test(name)).sort();
  return JSON.stringify([url.origin, url.pathname.replace(/\/$/u, ""), filters]);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pageSignature = (cards) => JSON.stringify(cards.map((card) => jobKey({...readCard(card), id: ""})));
const savedTextFields = ["company", "location", "workplace", "posted", "salary", "capturedAt", "applicantInfo",
  "detailText", "companySize", "companyIndustry", "companyEmployeesOnLinkedIn"];
const maxDiagnosticRuns = 3;
const maxDiagnosticEvents = 4000;
const logJobId = (id) => /^\d+$/u.test(id || "") ? String(id) : undefined;
const runError = (diagnosticCode, message) => Object.assign(new Error(message), {diagnosticCode});

function pageObservation(snapshot) {
  if (!snapshot) return undefined;
  return {cards: snapshot.cards.length, visibleCards: snapshot.sources?.visible,
    browserRecords: snapshot.sources?.browser, browserResponses: snapshot.sources?.responses,
    browserRead: snapshot.browserReadStatus, pageReadRetries: snapshot.pageReadRetries, visibility: snapshot.visibility,
    selectedJobId: logJobId(snapshot.currentJobId), next: snapshot.hasNext, last: snapshot.last,
    reportedCount: snapshot.countText};
}

function sameListingName(left, right) {
  return token(left.title) === token(right.title)
    && (!left.company || !right.company || token(left.company) === token(right.company));
}

function matchingPageDetail(snapshot, job, selectedChanged) {
  const detail = snapshot?.detail;
  if (!detail) return null;
  if (snapshot.view && job.id && snapshot.currentJobId === job.id && detail.id === job.id) return detail;
  const title = token(detail.title);
  const expected = token(job.title);
  if (title && title !== expected) return null;
  if (job.id && (detail.id && detail.id !== job.id || snapshot.currentJobId && snapshot.currentJobId !== job.id)) return null;
  if (job.id && detail.id === job.id) return detail;
  const companyMatches = job.company && detail.topText.split("\n").some((line) => token(line) === token(job.company));
  const sameTitles = snapshot.cards?.filter((card) => token(readCard(card).title) === expected).length ?? 0;
  if (title && (snapshot.currentJobId && snapshot.currentJobId === job.id || companyMatches
    || !job.id && detail.id && (selectedChanged || sameTitles === 1))) return detail;
  if (detail.topText.split("\n").some((line) => token(line) === expected)
    && job.id && snapshot.currentJobId === job.id) return detail;
  return null;
}

function stableDetail(snapshot, job, selectedChanged = false) {
  const structured = job.id && snapshot?.browserJobs?.find((item) => item.id === job.id && item.description.length >= 12);
  if (structured) return {
    id: structured.id, title: structured.title, description: structured.description, source: structured.source,
    topText: [structured.title, structured.company, structured.location, structured.workplace].filter(Boolean).join("\n"),
  };
  const detail = matchingPageDetail(snapshot, job, selectedChanged);
  return detail?.description?.length >= 12 ? detail : null;
}

function confirmedJobId(snapshot, job, selectedChanged) {
  const header = matchingPageDetail(snapshot, job, selectedChanged);
  return /^\d+$/u.test(header?.id || "") && token(header.title) === token(job.title)
    && (!snapshot.currentJobId || snapshot.currentJobId === header.id) ? header.id : "";
}

function detailObservation(snapshot, job, selected, selectedChanged) {
  const detail = snapshot.detail;
  const titleMismatch = Boolean(detail?.title && token(detail.title) !== token(job.title));
  const idMismatch = Boolean(job.id && (detail?.id && detail.id !== job.id
    || snapshot.currentJobId && snapshot.currentJobId !== job.id));
  let reason;
  if (!detail) reason = "panel-not-detected";
  else if (!selected) reason = idMismatch ? "job-id-mismatch" : titleMismatch ? "title-mismatch" : "identity-unconfirmed";
  else if (!selected.description) reason = "description-not-detected";
  else if (selected.description.length < 12) reason = "description-too-short";
  return {reason, selectedChanged, titleMismatch, idMismatch, selectedJobId: logJobId(snapshot.currentJobId),
    panelJobId: logJobId(detail?.id), panelMatched: Boolean(selected), descriptionLength: detail?.description?.length,
    companySectionDetected: Boolean(detail?.companyProfile), companyDetection: detail?.companyProfileDetection,
    browserRead: snapshot.browserReadStatus, pageReadRetries: snapshot.pageReadRetries, visibility: snapshot.visibility};
}

export async function runExport({run, page, openJob, openSavedJob, restoreSearch, goBack, save, signal, onePage,
  repairOnly = false, extensionVersion, wait = sleep}) {
  const attempted = new Set();
  const pages = new Set();
  const seen = new Set();
  let pageNumber = 1;
  let ready;
  let finish = "";
  let latestPage;
  let jobAttempt = 0;
  let activeAttempt;
  let activeJobId;
  let pausedMs = 0;
  let recovery;
  const scope = repairOnly ? "repair-saved" : onePage ? "current-page" : "all-pages";
  const diagnostics = {startedAt: new Date().toISOString(), extensionVersion, scope,
    events: [], omittedEvents: 0};
  run.diagnostics = [...(run.diagnostics || []).slice(-(maxDiagnosticRuns - 1)), diagnostics];

  function record(event, fields = {}) {
    const entry = {at: new Date().toISOString(), event, page: pageNumber, jobAttempt: activeAttempt, jobId: activeJobId, ...fields};
    if (diagnostics.events.length === maxDiagnosticEvents) {
      diagnostics.events.shift();
      diagnostics.omittedEvents++;
    }
    diagnostics.events.push(entry);
  }

  function check() {
    if (signal.aborted) throw runError("user-stopped", "已停止，可重新开始以补齐剩余详情。");
  }

  async function invoke(command, argument) {
    check();
    try {
      const result = await page(command, argument);
      if (result.blocked) throw runError("page-blocked", "页面出现登录、安全验证或访问限制，导出已停止。");
      if (result.unsupported) throw runError("page-unsupported", "标签页已离开支持的职位页面，导出已停止。");
      return result;
    } catch (error) {
      record("page-command-failed", {command, reason: error.diagnosticCode || "page-command-error"});
      throw error;
    }
  }

  function checkPage(current, allowDetail) {
    if (current.view && allowDetail) {
      const url = new URL(current.url);
      if (isLinkedIn(url) && url.origin === new URL(run.sourceUrl).origin) return;
    }
    if (current.view || searchKey(current.url) !== searchKey(run.sourceUrl)) {
      throw runError("search-changed", "标签页已切换到另一个页面或搜索条件，导出已停止。");
    }
  }

  async function waitForVisible(current, allowDetail) {
    checkPage(current, allowDetail);
    const started = Date.now();
    const previousStatus = run.status;
    record("visibility-paused", {selectedJobId: logJobId(current.currentJobId)});
    await store("已暂停。切回原 LinkedIn 职位标签页后会自动继续。");
    let state = current;
    do {
      await wait(850);
      state = await invoke("visibility");
      checkPage(state, allowDetail);
    } while (state.visibility === "hidden");
    const elapsedMs = Date.now() - started;
    pausedMs += elapsedMs;
    record("visibility-resumed", {elapsedMs, selectedJobId: logJobId(state.currentJobId)});
    await store(previousStatus);
  }

  async function call(command, argument) {
    let result = await invoke(command, argument);
    while (result.visibility === "hidden") {
      await waitForVisible(result, command === "expand" || command === "expand-company");
      result = await invoke(command, argument);
    }
    return result;
  }

  async function snapshot(allowDetail = false) {
    let current = await invoke("snapshot");
    while (current.visibility === "hidden") {
      await waitForVisible(current, allowDetail);
      current = await invoke("snapshot");
    }
    checkPage(current, allowDetail);
    current.cards = current.cards.filter((card) => isJobTitle(card.title));
    latestPage = current;
    if (current.sources && !current.view) run.sources = current.sources;
    return current;
  }

  async function until(getValue, timeout = 14000) {
    const started = Date.now();
    const pausedBefore = pausedMs;
    do {
      const value = await getValue();
      if (value) return value;
      await wait(450);
      check();
    } while (Date.now() - started - (pausedMs - pausedBefore) < timeout);
    return null;
  }

  async function store(status) {
    run.status = status;
    run.updatedAt = new Date().toISOString();
    try {
      await save(run);
    } catch {
      throw runError("local-save-failed", "浏览器未能保存本次进度。");
    }
  }

  async function capture(raw, job, before, ambiguous, saved, direct) {
    const preserveDescription = hasCapturedDescription(saved);
    let current = before;
    if (ambiguous && (!before.detail?.title || token(before.detail.title) === token(job.title))) {
      const other = before.cards.find((card) => token(readCard(card).title) !== token(job.title));
      const reset = other ? await call("pick", other) : {clicked: false, reason: "other-card-not-found"};
      record("same-title-reset", {clicked: reset.clicked, reason: reset.reason});
      if (!reset.clicked) {
        return {detailIssue: "同名职位缺少独立链接，无法确认当前选中的是哪一条。"};
      }
      current = await until(async () => {
        const candidate = await snapshot();
        return candidate.currentJobId && candidate.currentJobId !== before.currentJobId
          && candidate.detail?.id === candidate.currentJobId
          && token(candidate.detail.title) !== token(job.title) ? candidate : null;
      });
      record("same-title-reset-wait", {outcome: current ? "confirmed" : "timeout", observation: pageObservation(latestPage)});
      if (!current) return {detailIssue: "同名职位缺少独立链接，无法确认切换结果。"};
    }
    const baseline = current;
    let detail = ambiguous || direct ? null : stableDetail(current, job);
    let id = job.id || (ambiguous ? "" : confirmedJobId(current, job));
    let previous;
    const initialSelection = ambiguous ? null : matchingPageDetail(current, job);
    const needsProfileView = Boolean(detail && (raw.rawCard || openJob && /^\d+$/u.test(job.id || ""))
      && !initialSelection?.description && !initialSelection?.companyProfile);
    if (direct || (!detail && !(preserveDescription && initialSelection?.companyProfile)) || needsProfileView) {
      const pick = direct ? {clicked: false} : await call("pick", raw);
      let opened = pick.clicked;
      if (!direct) record("job-card-click", {clicked: pick.clicked, reason: pick.reason, selectedBefore: logJobId(baseline.currentJobId)});
      const open = direct ? openSavedJob : openJob;
      if (!opened && open && /^\d+$/u.test(job.id || "")) {
        check();
        record("open-job-page", {jobId: logJobId(job.id), direct});
        try {
          await open(job.id, current.url);
        } catch {
          throw runError("open-job-page-failed", "无法在原标签页打开该职位。");
        }
        opened = true;
      }
      if (!opened && !detail && !initialSelection?.companyProfile) return {detailIssue: "未找到可确认的职位链接或入口。"};
      if (opened) {
        const started = Date.now();
        const pausedBefore = pausedMs;
        let polls = 0;
        let observation;
        const matched = await until(async () => {
          current = await snapshot(true);
          polls++;
          const selectedChanged = Boolean(current.currentJobId && current.currentJobId !== baseline.currentJobId);
          const selected = matchingPageDetail(current, job, selectedChanged);
          observation = detailObservation(current, job, selected, selectedChanged);
          if (direct && (!current.view || current.currentJobId !== job.id)) {
            observation.reason = "direct-page-not-confirmed";
            return null;
          }
          if (ambiguous && !selectedChanged) {
            observation.reason = "selected-job-unchanged";
            return null;
          }
          id ||= confirmedJobId(current, job, selectedChanged);
          if (needsProfileView && (!selected || (!selected.description && !selected.companyProfile))) return null;
          const match = stableDetail(current, job, selectedChanged) || (preserveDescription && selected?.companyProfile ? selected : null);
          const stale = match?.description === baseline.detail?.description && baseline.detail?.title
            && baseline.detail.title !== match?.title && !stableDetail(baseline, job);
          if (!match || stale) {
            if (stale) observation.reason = "previous-job-description";
            previous = undefined;
            return null;
          }
          if (previous === match.description) return match;
          previous = match.description;
          observation.reason = "waiting-for-stable-description";
          return null;
        });
        record("detail-wait", {outcome: matched ? "confirmed" : "timeout", source: matched && (matched.source || "page"),
          polls, elapsedMs: Date.now() - started, pausedMs: pausedMs - pausedBefore, observation});
        detail = matched || detail;
      }
    }
    let fields = {id, url: jobUrl(id), detailIssue: "未能确认该职位的详情已加载。"};
    if (detail && !preserveDescription) {
      if (detail.hasMore || detail.maybeClipped) {
        const expansion = detail.hasMore ? await call("expand") : {clicked: false, reason: "expand-control-not-detected"};
        const expanded = expansion.clicked ? await until(async () => {
          current = await snapshot(true);
          const match = stableDetail(current, {...job, id: job.id || detail.id});
          return match && !match.hasMore ? match : null;
        }, 6000) : null;
        record("job-description-expansion", {outcome: expanded ? "expanded" : expansion.clicked ? "timeout" : "not-clicked",
          reason: expansion.reason, stillClipped: Boolean(expanded?.maybeClipped)});
        if (expanded) detail = expanded;
      }
      id = job.id || detail.id || id || current.currentJobId;
      fields = {id, url: jobUrl(id), description: detail.description,
        detailSource: detail.source || "page", detailStatus: detail.hasMore || detail.maybeClipped ? "unexpanded" : "captured"};
    }
    const selectedChanged = Boolean(current.currentJobId && current.currentJobId !== baseline.currentJobId);
    const confirmedJob = {...job, id: id || job.id};
    const wrongSelection = (ambiguous && !selectedChanged) || (direct && (!current.view || current.currentJobId !== job.id));
    const selected = wrongSelection ? null : matchingPageDetail(current, confirmedJob, selectedChanged);
    const topText = selected?.topText || detail?.topText;
    if (topText) {
      const applicantInfo = topText.split(/[\n·•]/u).map((line) => line.trim()).find((line) =>
        /\d.*(?:applicant|clicked apply|位会员点击了申请|位會員點擊|人申请|人申請|位申请者|位申請者)/iu.test(line));
      const workplace = topText.split("\n").map((line) => line.trim()).find((line) =>
        /^(?:现场办公|現場辦公|混合办公|混合辦公|远程办公|遠程辦公|遠端辦公|On[- ]site|Hybrid|Remote)$/iu.test(line));
      fields = {...fields, detailText: topText, applicantInfo, workplace: workplace || job.workplace};
    }
    if (selected?.companyProfile) {
      let profile = selected.companyProfile;
      const selectedId = selected.id || (selected.title ? current.currentJobId : "");
      const savedBio = hasCompleteCompanyDescription(saved);
      if (!savedBio && profile.hasMore) {
        const expansion = selectedId ? await call("expand-company", {id: selectedId, title: selected.title})
          : {clicked: false, reason: "job-id-unconfirmed"};
        const expanded = expansion.clicked ? await until(async () => {
          current = await snapshot(true);
          const matching = matchingPageDetail(current, {...job, id: selectedId}, true);
          return matching?.companyProfile && !matching.companyProfile.hasMore ? matching.companyProfile : null;
        }, 6000) : null;
        record("company-description-expansion", {outcome: expanded ? "expanded" : expansion.clicked ? "timeout" : "not-clicked",
          reason: expansion.reason});
        if (expanded) profile = expanded;
      }
      const companyFields = parseCompanyProfile(profile, saved?.company || job.company);
      record("company-profile", {outcome: "section-detected", detection: selected.companyProfileDetection,
        description: hasText(companyFields.companyDescription), descriptionLength: companyFields.companyDescription?.length,
        truncated: companyFields.companyDescriptionTruncated, hasMore: profile.hasMore,
        size: hasText(companyFields.companySize), industry: hasText(companyFields.companyIndustry),
        linkedInEmployees: hasText(companyFields.companyEmployeesOnLinkedIn), keptSavedDescription: savedBio});
      if (savedBio) {
        delete companyFields.companyDescription;
        delete companyFields.companyDescriptionTruncated;
      }
      Object.assign(fields, companyFields);
    } else {
      record("company-profile", {outcome: selected ? "section-not-detected" : "selection-unconfirmed",
        observation: detailObservation(current, confirmedJob, selected, selectedChanged)});
    }
    return {fields, returnToList: current.view};
  }

  async function captureAndSave(raw, target, current, ambiguous, previous, direct = false) {
    activeAttempt = ++jobAttempt;
    activeJobId = logJobId(target.id);
    record("job-start", {title: target.title.slice(0, 240), ambiguous, direct,
      descriptionAlreadySaved: hasCapturedDescription(previous), missingBefore: missingJobFields(previous || target)});
    await store((direct ? "正在补采已收录职位" : "第 " + pageNumber + " 页") + " · " + target.title);
    const result = await capture(raw, target, current, ambiguous, previous, direct);
    const updated = {...target, ...(result.fields || result)};
    for (const key of savedTextFields) if (hasText(previous?.[key])) updated[key] = previous[key];
    attempted.add(jobKey(updated));
    const savedJob = upsertJob(run.jobs, updated);
    activeJobId = logJobId(savedJob.id);
    record("job-finish", {detailStatus: savedJob.detailStatus,
      detailSource: savedJob.detailSource, missingAfter: missingJobFields(savedJob)});
    await store(direct ? "已保存补采进度。" : "第 " + pageNumber + " 页已保存最新进度。");
    return result;
  }

  async function repairSavedJobs() {
    const pendingJobs = run.jobs.filter((job) => !hasCapturedDescription(job) && logJobId(job.id));
    if (!openSavedJob || !pendingJobs.length) return;
    let current = await snapshot();
    const searchUrl = current.url;
    pageNumber = current.page || pageNumber;
    record("saved-repair-start", {pendingJobs: pendingJobs.length});
    for (const job of pendingJobs) {
      if (recovery) current = await snapshot(true);
      if (current.view && current.currentJobId !== recovery?.id) {
        throw runError("search-changed", "原标签页已切换到另一个职位，已停止补采。");
      }
      recovery = {id: job.id, searchUrl};
      await captureAndSave(job, job, current, false, job, true);
      activeAttempt = undefined;
      activeJobId = undefined;
    }
    record("saved-repair-finish", {remaining: run.jobs.filter((job) => !hasCapturedDescription(job)).length});
  }

  try {
    run.jobs = reconcileJobs(run.jobs);
    record("run-start", {savedJobs: run.jobs.length});
    await store("正在读取职位列表…");
    if (repairOnly) {
      run.coverage = "repair-saved";
      finish = "已处理可直达的待补职位说明。";
    } else {
      ready = await until(async () => {
        const current = await snapshot();
        return current.cards.length ? current : null;
      });
      if (!ready) throw runError("results-not-detected", "浏览器数据和网页都未识别到可确认的职位。请确认列表已加载，或使用手动文字导入。");
      if (!onePage && (ready.page > 1 || ready.previous || Number(new URL(ready.url).searchParams.get("start")) > 0)) {
        throw runError("not-on-first-page", "请先回到搜索结果第 1 页，再导出全部。");
      }
      pageNumber = ready.page || 1;
      await call("top");
    }
    while (!finish) {
      const first = await until(async () => {
        const current = await snapshot();
        return current.cards.length ? current : null;
      });
      if (!first) throw runError("results-load-timeout", "这一页的职位列表没有加载完成。");
      const firstKeys = pageSignature(first.cards);
      if (pages.has(firstKeys)) throw runError("repeated-results-page", "翻页后出现相同职位列表，已停止重复读取。");
      pages.add(firstKeys);
      record("page-start", {observation: pageObservation(first)});
      if (first.countText) run.reportedTotal = first.countText;
      run.pagesVisited = Math.max(run.pagesVisited, pages.size);
      let still = 0;
      let scrolled = 0;
      let end;
      const attemptsAtStart = jobAttempt;
      while (true) {
        const current = await snapshot();
        const items = current.cards.map((raw) => {
          const {domTitle, ...fields} = raw;
          return {raw, job: readCard({...fields, url: jobUrl(raw.id), page: pageNumber, sourceUrl: current.url,
            capturedAt: new Date().toISOString(), detailStatus: "card"})};
        });
        for (const {job} of items) {
          seen.add(jobKey(job));
          if (!run.jobs.some((saved) => jobKey(saved) === jobKey(job))) upsertJob(run.jobs, job);
        }
        const pending = items.map(({raw, job}) => {
          const ambiguous = !job.id && items.some((other) => other.job !== job && sameListingName(other.job, job));
          const saved = run.jobs.find((entry) => jobKey(entry) === jobKey(job)
            || !job.id && jobKey({...entry, id: ""}) === jobKey(job));
          return {raw, job, ambiguous, saved};
        }).find(({job, ambiguous, saved}) => !attempted.has(jobKey(job))
          && (ambiguous || !saved || missingJobFields(saved).length > 0));
        if (pending) {
          const {raw, job, ambiguous, saved} = pending;
          const previous = ambiguous ? null : saved;
          const target = previous?.id ? {...job, id: previous.id} : job;
          attempted.add(jobKey(job));
          const result = await captureAndSave(raw, target, current, ambiguous, previous);
          if (result.returnToList) {
            check();
            record("return-to-results");
            try {
              await goBack();
            } catch {
              throw runError("return-to-results-failed", "暂未回到搜索结果页。已保存刚读取的职位。");
            }
            const cameBack = await until(async () => {
              const current = await snapshot(true);
              return !current.view && current.cards.length;
            });
            if (!cameBack) throw runError("return-to-results-timeout", "暂未回到搜索结果页。已保存刚读取的职位。");
            await call("top");
            scrolled = 0;
          }
          activeAttempt = undefined;
          activeJobId = undefined;
          still = 0;
          continue;
        }
        end = current;
        const {moved} = await call("scroll");
        await wait(moved ? 320 : 650);
        if (moved) {
          still = 0;
          if (++scrolled > 100) throw runError("scroll-limit", "这一页仍有滚动内容，未能确认已读到底部。");
        } else if (++still >= 2) {
          break;
        }
      }
      record("page-finish", {jobsAttempted: jobAttempt - attemptsAtStart, observation: pageObservation(end)});
      await store("第 " + pageNumber + " 页已处理。");
      if (onePage) {
        finish = "已处理当前页。";
        run.coverage = "current-page";
        continue;
      }
      const advance = await call("next", {page: pageNumber});
      record("pagination", {clicked: advance.clicked, reason: advance.reason, expectedPage: pageNumber + 1});
      if (!advance.clicked) {
        if (end.hasNext) throw runError("next-page-click-failed", "无法打开第 " + (pageNumber + 1) + " 页，已保存当前进度。");
        const countSupportsEnd = end.count && seen.size >= end.count && !end.countText.includes("+");
        const unresolvedCount = end.count && seen.size < end.count;
        record("pagination-end-check", {last: end.last, countSupportsEnd: Boolean(countSupportsEnd),
          unresolvedCount: Boolean(unresolvedCount), distinctCardsSeen: seen.size});
        if (!unresolvedCount && (end.last || countSupportsEnd)) {
          run.coverage = "reached-end";
          finish = "已到达可识别的最后一页。";
        } else {
          run.coverage = "unconfirmed";
          finish = "未识别到下一页，无法确认全部结果已读完。";
        }
        continue;
      }
      const previousKeys = pageSignature(end.cards);
      const next = await until(async () => {
        const current = await snapshot();
        const keys = pageSignature(current.cards);
        return current.cards.length && keys !== previousKeys && !pages.has(keys) && (!current.page || current.page > pageNumber)
          ? current : null;
      });
      if (!next) throw runError("next-page-timeout", "翻页后未确认新列表已加载，已保存当前进度。");
      pageNumber = next.page || pageNumber + 1;
      await call("top");
    }
    if (repairOnly || run.coverage === "reached-end") await repairSavedJobs();
  } catch (error) {
    run.coverage = "partial";
    finish = error.message || String(error);
    record("run-interrupted", {reason: error.diagnosticCode || "unexpected-error", observation: pageObservation(latestPage)});
  }
  if (recovery && restoreSearch) {
    try {
      const restored = await restoreSearch(recovery.id, recovery.searchUrl);
      record("restore-search", {outcome: restored ? "requested" : "not-needed"});
    } catch {
      record("restore-search", {outcome: "failed"});
      finish += " 已保留补采结果，可手动回到原搜索页。";
    }
  }
  run.jobs = reconcileJobs(run.jobs);
  activeAttempt = undefined;
  activeJobId = undefined;
  diagnostics.finishedAt = new Date().toISOString();
  record("run-finish", {coverage: run.coverage, pagesSeen: pages.size, distinctCardsSeen: seen.size,
    pausedMs, jobsAttempted: jobAttempt, savedJobs: run.jobs.length, capturedDescriptions: run.jobs.filter(hasCapturedDescription).length,
    jobsWithMissingFields: run.jobs.filter((job) => missingJobFields(job).length > 0).length});
  try {
    await store(finish);
  } catch (error) {
    record("final-save-failed", {reason: error.diagnosticCode});
    throw error;
  }
}
