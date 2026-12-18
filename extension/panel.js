import {hasCapturedDescription, idFromUrl, isLinkedIn, missingJobFields, parsePasted, reconcileJobs, toCsv, upsertJob,
  withBrowserData, withJobLinks} from "./data.mjs";
import {readBrowserJobs} from "./browser-data.mjs";
import {inspectPage} from "./page.mjs";
import {runExport, searchKey} from "./runner.mjs";

const field = (id) => document.getElementById(id);
const tabId = Number(new URL(location.href).searchParams.get("tab"));
const tabAvailable = Number.isInteger(tabId) && tabId > 0;
let run;
let manualJobs = [];
let controller;
let source;
let manualKey = "manualJobs";
let browserReadOwner;

function cleanRun(value) {
  if (!value) return value;
  return {...value, jobs: reconcileJobs(value.jobs)};
}

function jobsForExport() {
  const jobs = [...(run?.jobs || [])];
  for (const job of manualJobs) upsertJob(jobs, job);
  return jobs;
}

function render() {
  const jobs = jobsForExport();
  const complete = jobs.filter(hasCapturedDescription).length;
  const pending = jobs.map((job) => ({job, missing: missingJobFields(job)})).filter(({missing}) => missing.length);
  const pasted = jobs.filter((job) => job.detailStatus === "pasted").length;
  const status = run?.status || (source ? "可以开始导出。" : "请先在已登录的职位搜索结果页打开扩展。");
  const totals = jobs.length ? " 已收录 " + jobs.length + " 个职位，已读取详情 " + complete + " 个"
    + (pasted ? "，已导入粘贴详情 " + pasted + " 个" : "") + "。" : "";
  const reported = run?.reportedTotal ? " 搜索页面显示 " + run.reportedTotal + "。" : "";
  field("status").textContent = status + totals + reported;
  const sources = run?.sources;
  field("sources").hidden = !sources;
  if (sources) field("sources").textContent = "本页识别 · 浏览器数据 " + sources.browser + " 条 · 职位卡片 " + sources.visible + " 条";
  field("exports").hidden = !jobs.length;
  field("diagnostics").hidden = !run?.diagnostics?.length;
  field("repair").hidden = !run?.jobs.some((job) => /^\d+$/u.test(job.id || "") && !hasCapturedDescription(job));
  field("warnings").hidden = !pending.length;
  field("warning-items").replaceChildren(...pending.map(({job, missing}) => {
    const item = document.createElement("li");
    item.textContent = [job.title, "待补 " + missing.join("、"), job.detailIssue].filter(Boolean).join(" · ");
    return item;
  }));
}

async function getSource() {
  if (!tabAvailable) return null;
  const tab = await chrome.tabs.get(tabId);
  if (!tab.url) return null;
  const url = new URL(tab.url);
  if (!isLinkedIn(url) || !/^\/jobs\/(?:search(?:-results)?|collections)(?:\/|$)/u.test(url.pathname)) return null;
  return tab.url;
}

async function send(command, argument) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const [injected] = await chrome.scripting.executeScript({
        target: {tabId},
        func: inspectPage,
        args: [command, argument || {}],
      });
      if (injected?.result) {
        const snapshot = injected.result;
        if (command !== "snapshot" || !snapshot.cards) return snapshot;
        const ids = [...new Set([snapshot.currentJobId, ...snapshot.cards.map((card) => card.id)].filter(Boolean))];
        const browser = await readFromBrowser("read", ids, injected.documentId);
        return {...withBrowserData(snapshot, browser), browserReadStatus: browser ? "available" : "unavailable", pageReadRetries: attempt};
      }
      throw Object.assign(new Error("没有得到页面读取结果。"), {diagnosticCode: "page-result-empty"});
    } catch (error) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (tab?.discarded && tab.url && isLinkedIn(new URL(tab.url))) {
        const url = new URL(tab.url);
        return {url: url.href, view: /^\/jobs\/view\//u.test(url.pathname), visibility: "hidden", currentJobId: idFromUrl(url.href)};
      }
      const navigating = /frame|document|loading|navigation|removed/iu.test(error.message);
      if ((command !== "snapshot" && command !== "visibility") || !navigating || attempt === 3) {
        const diagnosticCode = error.diagnosticCode || (/no tab|invalid tab|tab was closed/iu.test(error.message) ? "tab-not-found"
          : /permission|cannot access/iu.test(error.message) ? "tab-access-denied" : navigating ? "tab-navigation" : "script-execution-failed");
        throw Object.assign(new Error("无法继续读取原标签页。请检查页面是否仍打开，并确认领英可正常访问。"), {diagnosticCode});
      }
      await new Promise((resolve) => setTimeout(resolve, 550));
    }
  }
}

async function readFromBrowser(command, ids = [], documentId) {
  if (!browserReadOwner) return null;
  try {
    const [injected] = await chrome.scripting.executeScript({
      target: documentId ? {tabId, documentIds: [documentId]} : {tabId},
      world: "MAIN",
      func: readBrowserJobs,
      args: [command, browserReadOwner, ids],
    });
    return injected?.result || null;
  } catch {
    return null;
  }
}

function download(extension) {
  const jobs = jobsForExport();
  const json = extension === "json";
  const localDate = new Intl.DateTimeFormat("sv-SE", {dateStyle: "short"}).format(new Date());
  const contents = json ? JSON.stringify({
    exportedAt: new Date().toISOString(),
    search: run ? {
      sourceUrl: run.sourceUrl, coverage: run.coverage, lastStatus: run.status,
      pagesVisited: run.pagesVisited, reportedTotal: run.reportedTotal, sources: run.sources,
    } : {coverage: "manual-import"},
    jobs: jobs.map(withJobLinks),
  }, null, 2) + "\n" : toCsv(jobs);
  downloadFile(contents, json ? "application/json" : "text/csv;charset=utf-8", "LinkedIn-jobs-" + localDate + "." + extension);
}

function downloadDiagnostics() {
  if (!run?.diagnostics?.length) return;
  const exportedAt = new Date().toISOString();
  const contents = JSON.stringify({schemaVersion: 1, exportedAt, runs: run.diagnostics}, null, 2) + "\n";
  downloadFile(contents, "application/json", "LinkedIn-diagnostics-" + exportedAt.slice(0, 19).replaceAll(":", "-") + "Z.json");
}

function downloadFile(contents, type, filename) {
  const blob = new Blob([contents], {type});
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function openJobInSource(id, url) {
  return chrome.tabs.update(tabId, {url: new URL("/jobs/view/" + id + "/", url).href});
}

async function restoreSearch(id, returnUrl) {
  const tab = await chrome.tabs.get(tabId);
  const origin = new URL(returnUrl).origin;
  const current = tab.pendingUrl || tab.url;
  if (!current) return false;
  const url = new URL(current);
  if (url.origin !== origin || !/^\/jobs\/view\//u.test(url.pathname) || idFromUrl(current) !== id) return false;
  await chrome.tabs.update(tabId, {url: returnUrl});
  return true;
}

async function start(repairOnly = false) {
  field("start").disabled = true;
  field("one-page").disabled = true;
  field("repair").disabled = true;
  try {
    source = await getSource();
    if (!source) throw new Error("找不到原搜索结果页。请回到职位列表并重新打开扩展。");
    const key = "search-v2:" + searchKey(source);
    await navigator.locks.request("LinkedIn-job-export", {ifAvailable: true}, async (lock) => {
      if (!lock) throw new Error("另一个窗口正在导出，请使用那个窗口。");
      run = cleanRun((await chrome.storage.local.get(key))[key]) || {sourceUrl: source, jobs: [], pagesVisited: 0};
      run.coverage = "in-progress";
      controller = new AbortController();
      browserReadOwner = crypto.randomUUID();
      field("stop").disabled = false;
      try {
        await runExport({
          run,
          page: send,
          openJob: /^\/jobs\/search-results(?:\/|$)/u.test(new URL(source).pathname) ? undefined : openJobInSource,
          openSavedJob: openJobInSource,
          restoreSearch,
          goBack: () => chrome.tabs.goBack(tabId),
          save: async (state) => {
            try {
              await chrome.storage.local.set({[key]: state});
            } finally {
              render();
            }
          },
          signal: controller.signal,
          onePage: field("one-page").checked,
          repairOnly,
          extensionVersion: chrome.runtime.getManifest().version,
        });
      } finally {
        await readFromBrowser("stop");
        browserReadOwner = null;
      }
    });
  } catch (error) {
    field("status").textContent = error.message || String(error);
  } finally {
    controller = null;
    field("start").disabled = false;
    field("one-page").disabled = false;
    field("repair").disabled = false;
    field("stop").disabled = true;
  }
}

field("start").addEventListener("click", () => start());
field("repair").addEventListener("click", () => start(true));
field("stop").addEventListener("click", () => controller?.abort());
window.addEventListener("pagehide", () => { void readFromBrowser("stop"); });
field("csv").addEventListener("click", () => download("csv"));
field("json").addEventListener("click", () => download("json"));
field("download-diagnostics").addEventListener("click", downloadDiagnostics);
field("import").addEventListener("click", async () => {
  const added = parsePasted(field("paste-text").value, field("paste-url").value.trim());
  if (!added.length) {
    field("import-status").textContent = "未找到可匹配的职位文字。请连同职位卡片标题、公司和地点一起复制。";
    return;
  }
  for (const job of added) upsertJob(manualJobs, job);
  try {
    await chrome.storage.local.set({[manualKey]: manualJobs});
    field("paste-text").value = "";
    field("paste-url").value = "";
    field("import-status").textContent = "本次识别 " + added.length + " 个职位。粘贴记录合计 " + manualJobs.length + " 个。";
  } catch {
    field("import-status").textContent = "浏览器未能保存粘贴记录，请先下载结果。";
  }
  render();
});

field("automatic").hidden = false;
field("start").disabled = true;
try {
  source = await getSource();
  const key = source ? "search-v2:" + searchKey(source) : "";
  if (key) manualKey += ":search:" + searchKey(source);
  const stored = await chrome.storage.local.get(key ? [key, manualKey] : [manualKey]);
  run = cleanRun(stored[key]);
  manualJobs = stored[manualKey] || [];
  if (run?.coverage === "in-progress") run.status = "上次保存的进度已载入，可重新开始补齐详情。";
  if (!source) field("manual").open = true;
  field("start").disabled = !source;
  render();
} catch (error) {
  field("status").textContent = error.message || String(error);
}
