export const tidy = (value = "") => value.replace(/\s+/gu, " ").trim();
export const token = (value = "") => tidy(value).normalize("NFKC").toLowerCase();
export const isJobTitle = (value) => {
  const name = token(value || "");
  return Boolean(name && !menuLabels.test(name));
};
const menuLabels = /^(?:[.…\s]+|(?:更多|更多选项|更多選項|显示更多|顯示更多|查看更多|展开|展開|关于|關於|需要咨询|选择语言|選擇語言|隐私政策和条款|隱私權政策與條款|dismiss|more|more options|show more|see more|read more|about|privacy & terms|select language)[.…\s]*|https?:\/\/.*)$/iu;
const verifiedLabel = /\s*[（(]\s*(?:已通过验证的职位|已通過驗證的職位|verified(?: job)?)\s*[）)]\s*/iu;
const selectedLabel = /^(?:已选中|已選中|selected)\s*[,，:：]\s*/iu;
const workplaces = /[（(]\s*(现场办公|現場辦公|混合办公|混合辦公|远程办公|遠端辦公|遠程辦公|On[- ]site|Hybrid|Remote)\s*[）)]\s*$/iu;
const relativeTime = /\d+\s*(?:个|個)?\s*(?:秒|分钟|分鐘|小时|小時|天|日|周|週|星期|月|年)前|\d+\s*(?:second|minute|hour|day|week|month|year)s?\s+ago|刚刚|剛剛|just now|today/iu;
const companyHeading = /^(?:公司简介|公司簡介|公司介绍|公司介紹|公司概况|公司概況|About the company)$/iu;
const afterCompany = /^(?:将来是否有意向与我们合作[?？]?|將來是否有意向與我們合作[?？]?|类似职位|類似職位|更多职位|更多職位|职位提醒|職位提醒|Interested in working with us in the future\??|Similar jobs|More jobs|Job alerts?)$/iu;
const employeeNumber = "\\d[\\d,.]*(?:\\s*[万萬亿億])?";
const employeeUnit = "(?:(?:位|名)?\\s*(?:员工|員工|僱員)|employees?)";
const companySizeLabel = /^(?:公司规模|公司規模|Company size)\s*[:：]?\s*/iu;
const companyIndustryLabel = /^(?:所属行业|所屬行業|行业|行業|Industry)\s*[:：]\s*(.+)$/iu;
const sizeValue = new RegExp("^(?:(?:超过|超過|over|more than)\\s*)?" + employeeNumber
  + "(?:\\s*[-–—~～至到]\\s*" + employeeNumber + ")?\\s*\\+?\\s*" + employeeUnit + "$", "iu");
const linkedInEmployees = new RegExp("^(?:(?:领英|領英|LinkedIn)\\s*上(?:的)?\\s*" + employeeNumber + "\\s*" + employeeUnit
  + "|" + employeeNumber + "\\s*(?:employees?|members?)\\s+on\\s+LinkedIn)$", "iu");
const companyControls = /^(?:(?:\d[\d,.]*\s*(?:[万萬]\s*)?(?:位|名)?\s*)?(?:关注者|關注者|followers?)|关注(?:公司)?|關注(?:公司)?|已关注|已關注|Follow(?:ing)?|Learn more|了解更多|展开公司简介|展開公司簡介|Show company details|查看更多|更多|显示更少|顯示更少|Show more|Show less|See more|See less|Read more|…|\.\.\.|[·•])$/iu;
const collapsedCompanyEnding = /\s*(?:…|\.{3})\s*(?:更多|查看更多|顯示更多|显示更多|See more|Show more|Read more)\s*$/iu;

function cardTitle(line) {
  const at = line.search(verifiedLabel);
  if (at > 0) return tidy(line.slice(0, at));
  for (let cut = line.length >> 1; cut <= (line.length >> 1) + 2; cut++) {
    const first = tidy(line.slice(0, cut));
    if (first.length > 2 && first === tidy(line.slice(cut))) return first;
  }
  return "";
}

export function readCard(card) {
  const lines = (card.rawCard || "").split(/\r?\n/u).map(tidy).filter(Boolean);
  const titleLine = tidy(card.title || lines[0] || "").replace(selectedLabel, "");
  const title = cardTitle(titleLine) || titleLine.replace(verifiedLabel, "").trim();
  const afterTitle = lines.filter((line) => !selectedLabel.test(line)
    && token(cardTitle(line) || line) !== token(title) && isJobTitle(line)
    && !/^(?:推广|推廣|promoted|已通过验证的职位|已通過驗證的職位|(?:关闭|關閉).+(?:职位|職位)|Dismiss\s+.+)$/iu.test(line));
  const shifted = selectedLabel.test(tidy(card.company || ""));
  const company = tidy((shifted ? "" : card.company) || afterTitle[0] || "");
  const locationLine = tidy((shifted ? "" : card.location) || afterTitle[1] || "");
  const tails = afterTitle.slice(2);
  return {
    ...card,
    title,
    company,
    location: locationLine.replace(workplaces, "").trim(),
    workplace: locationLine.match(workplaces)?.[1] || card.workplace || "",
    posted: tails.join(" ").match(relativeTime)?.[0] || card.posted || "",
    salary: tails.find((line) => /(?:[$€£¥￥]|HKD\b|USD\b).+\d/iu.test(line)) || card.salary || "",
    easyApply: /(?:快速申请|快速申請|Easy Apply)/iu.test(tails.join(" ")) || Boolean(card.easyApply),
    verified: verifiedLabel.test(card.rawCard || "") || Boolean(card.verified),
  };
}

export function withBrowserData(snapshot, browser) {
  const recognized = new Map((browser?.jobs || []).filter((record) => /^\d+$/u.test(record.id)
    && typeof record.title === "string" && isJobTitle(record.title)).map((record) => [record.id, record]));
  const visible = snapshot.cards.filter((card) => isJobTitle(card.title));
  const visibleKeys = visible.map((card) => card.id).filter(Boolean);
  const list = new Set((browser?.list || []).filter((id) => recognized.has(id) || visibleKeys.includes(id)));
  const matchesPage = list.size > 0 && (!visible.length || visible.some((card) => list.has(card.id)
    || [...list].some((id) => token(recognized.get(id)?.title) === token(readCard(card).title))))
    && (!visibleKeys.length || visibleKeys.every((id) => list.has(id)));
  const cards = new Map();
  const cardFields = (record) => Object.fromEntries(Object.entries(record).filter(([key, value]) => value && key !== "description"));
  for (const card of visible) {
    const record = recognized.get(card.id);
    const merged = record ? {...card, ...cardFields(record), domTitle: card.title} : card;
    cards.set(jobKey(readCard(merged)), merged);
  }
  if (matchesPage) {
    const byTitle = new Map();
    for (const [key, card] of cards) {
      if (card.id) continue;
      const name = token(readCard(card).title);
      byTitle.set(name, byTitle.has(name) ? null : key);
    }
    for (const id of list) {
      const record = recognized.get(id);
      if (!record || cards.has("id:" + id)) continue;
      const match = byTitle.get(token(record.title));
      if (match) {
        const card = cards.get(match);
        if (card) {
          cards.delete(match);
          cards.set("id:" + id, {...card, ...cardFields(record), domTitle: card.title});
          continue;
        }
      }
      cards.set("id:" + id, cardFields(record));
    }
  }
  return {
    ...snapshot,
    cards: [...cards.values()],
    browserJobs: [...recognized.values()].filter((job) => job.description),
    sources: {browser: recognized.size, visible: visible.length, responses: browser?.responses || 0},
  };
}

export function jobKey(job) {
  if (job.id) return `id:${job.id}`;
  return `card:${[job.title, job.company, job.location].map(token).join("\u001f")}`;
}

export const hasText = (value) => typeof value === "string" && Boolean(value.trim());
export const hasCapturedDescription = (job) => job?.detailStatus === "captured" && hasText(job.description);
export const hasCompleteCompanyDescription = (job) =>
  job?.companyDescriptionTruncated === false && hasText(job.companyDescription);

export function missingJobFields(job) {
  const missing = [];
  if (!savedJobId(job)) missing.push("职位直达链接");
  if (!hasText(job.company)) missing.push("公司名称");
  if (!hasText(job.location)) missing.push("职位地点");
  if (!hasCapturedDescription(job)) missing.push(hasText(job.description) ? "完整职位说明" : "职位说明");
  if (!hasText(job.detailText)) missing.push("职位详情页文字");
  if (!hasCompleteCompanyDescription(job)) missing.push(hasText(job.companyDescription) ? "完整公司简介" : "公司简介");
  if (!hasText(job.companySize)) missing.push("公司规模");
  if (!hasText(job.companyIndustry)) missing.push("所属行业");
  if (!hasText(job.companyEmployeesOnLinkedIn)) missing.push("领英上的员工数");
  return missing;
}

export function mergeJob(existing, incoming) {
  if (!existing) return incoming;
  const merged = {...existing};
  for (const [key, value] of Object.entries(incoming)) {
    if (value !== undefined && value !== null && value !== false && (typeof value !== "string" || hasText(value))) merged[key] = value;
  }
  const quality = {card: 0, pasted: 1, unexpanded: 2, captured: 3};
  if ((quality[incoming.detailStatus] ?? -1) < (quality[existing.detailStatus] ?? -1)) {
    if (hasText(existing.description)) {
      for (const key of ["description", "detailStatus", "detailSource"]) {
        if (key in existing) merged[key] = existing[key];
      }
    }
    for (const key of ["detailText", "detailIssue", "applicantInfo"]) {
      if (hasText(existing[key])) merged[key] = existing[key];
    }
  }
  if (incoming.companyDescription) {
    if (existing.companyDescription && existing.companyDescriptionTruncated === false && incoming.companyDescriptionTruncated) {
      merged.companyDescription = existing.companyDescription;
      merged.companyDescriptionTruncated = false;
    } else if (typeof incoming.companyDescriptionTruncated === "boolean") {
      merged.companyDescriptionTruncated = incoming.companyDescriptionTruncated;
    }
  }
  if (merged.description) delete merged.detailIssue;
  return merged;
}

export function upsertJob(jobs, incoming) {
  const key = jobKey(incoming);
  const identity = jobKey({...incoming, id: ""});
  let index = jobs.findIndex((job) => jobKey(job) === key);
  if (index < 0) {
    const candidates = jobs.map((job, position) => ({job, position})).filter(({job}) =>
      (!job.id || !incoming.id) && jobKey({...job, id: ""}) === identity);
    if (candidates.length === 1) index = candidates[0].position;
  }
  if (index < 0) {
    jobs.push(incoming);
    return incoming;
  }
  jobs[index] = mergeJob(jobs[index], incoming);
  return jobs[index];
}

export function reconcileJobs(jobs) {
  const normalized = jobs.filter((job) => isJobTitle(job.title)).map((job) => {
    const card = job.rawCard && (!hasText(job.company) || !hasText(job.location) || selectedLabel.test(tidy(job.company)))
      ? readCard(job) : job;
    const id = savedJobId(card);
    return id && id !== card.id ? {...card, id} : card;
  });
  const records = [];
  for (const job of normalized) if (job.id) upsertJob(records, job);
  for (const job of normalized) if (!job.id) upsertJob(records, job);
  return records;
}

export function parseCompanyProfile(profile, company = "") {
  if (!profile?.text && !profile?.description) return {};
  const lines = (profile.text || "").split(/\r?\n/u).map((line) => line.trim());
  const stop = lines.findIndex((line) => afterCompany.test(tidy(line)));
  const section = stop < 0 ? lines : lines.slice(0, stop);
  let companySize = "";
  let companyIndustry = "";
  let companyEmployeesOnLinkedIn = "";
  let metadataEnd = -1;
  let previousFact = "";
  const skip = (line) => !line || companyHeading.test(line) || companyControls.test(line) || token(line) === token(company)
    || /^(?:公司规模|公司規模|所属行业|所屬行業|行业|行業|Industry|Company size)\s*[:：]?$/iu.test(line)
    || Boolean(company && token(line).startsWith(token(company)) && /^\s*\d[\d,.]*\s*(?:[万萬]\s*)?(?:位|名)?\s*(?:关注者|關注者|followers?)$/iu.test(line.slice(company.length)));
  const metadata = section.map((line, index) => ({line, index})).filter(({line}) => !skip(tidy(line))).slice(0, 5);
  for (const {line, index} of metadata) {
    for (const fact of line.split(/\s*[·•]\s*/u).map(tidy).filter(Boolean)) {
      const size = fact.replace(companySizeLabel, "");
      const industry = fact.match(companyIndustryLabel)?.[1];
      const isLinkedInCount = linkedInEmployees.test(fact);
      if (industry) {
        companyIndustry ||= industry;
        metadataEnd = index;
      } else if (isLinkedInCount || sizeValue.test(size) || /^(?:self-employed|个体经营|個體經營)$/iu.test(size)) {
        if (isLinkedInCount) companyEmployeesOnLinkedIn ||= fact;
        else companySize ||= size;
        if (previousFact && previousFact.length <= 60 && !/[。.!?：:]/u.test(previousFact)) companyIndustry ||= previousFact;
        previousFact = "";
        metadataEnd = index;
      } else if (!skip(fact)) {
        previousFact = fact;
      }
    }
  }
  const body = section.slice(metadataEnd + 1).filter((line) => !line || !skip(tidy(line))).join("\n");
  const description = (profile.description || body).trim();
  const truncated = Boolean(profile.hasMore || collapsedCompanyEnding.test(description));
  const companyDescription = description.replace(collapsedCompanyEnding, "").trim();
  return {companyDescription, companySize, companyIndustry, companyEmployeesOnLinkedIn,
    ...(companyDescription ? {companyDescriptionTruncated: truncated} : {})};
}

export function parsePasted(text, sourceUrl = "") {
  const lines = text.replace(/\r\n?/gu, "\n").split("\n").map((line) => line.trim());
  const stop = lines.findIndex((line) => /^(?:这些结果有帮助吗？|這些結果有幫助嗎？|(?:Are these results helpful|Were these results helpful)\??|下一步|Next|(?:公司图标|公司圖示|Company logo)\s*[:：]|关于职位|關於職位|About the job)/iu.test(line));
  const list = lines.slice(0, stop < 0 ? lines.length : stop);
  const starts = list.flatMap((line, index) => cardTitle(line) ? [index] : []);
  const jobs = [];
  for (const [index, start] of starts.entries()) {
    const cardLines = list.slice(start, starts[index + 1] ?? list.length);
    const footer = cardLines.findIndex((line) => /^(?:\d+|关于|關於|About)$/iu.test(line));
    const rawCard = cardLines.slice(0, footer < 0 ? cardLines.length : footer).join("\n").trim();
    const card = readCard({title: cardTitle(list[start]), rawCard, detailStatus: "card", sourceUrl});
    if (card.company && card.location) upsertJob(jobs, card);
  }
  const about = lines.findIndex((line) => /^(?:关于职位|關於職位|About the job|About this job)$/iu.test(line));
  if (about < 0) return jobs;
  const logo = lines.findLastIndex((line, index) => index < about
    && /^(?:公司图标|公司圖示|Company logo)\s*[:：]/iu.test(line));
  const top = lines.slice(logo >= 0 ? logo + 1 : Math.max(0, about - 18), about).filter(Boolean);
  const matching = jobs.filter((job) => top.some((line) => token(line) === token(job.title))
    && top.some((line) => token(line) === token(job.company)));
  const topJob = matching.length === 1 ? matching[0] : null;
  const companySection = lines.findIndex((line, index) => index > about && companyHeading.test(line));
  const description = lines.slice(about + 1, companySection < 0 ? lines.length : companySection).join("\n").trim();
  if (!description) return jobs;
  const id = idFromUrl(sourceUrl);
  const metadata = top.find((line) => line.includes(" · ")) || "";
  const detail = {
    id, url: jobUrl(id), sourceUrl,
    description, detailText: top.join("\n"), detailStatus: "pasted",
    posted: metadata.match(relativeTime)?.[0] || "",
    applicantInfo: metadata.split(" · ").find((line) => /申请|申請|applicant|applied|apply/iu.test(line)) || "",
    ...(companySection < 0 ? {} : parseCompanyProfile({text: lines.slice(companySection + 1).join("\n")}, topJob?.company || top[0])),
  };
  if (topJob) {
    upsertJob(jobs, {...topJob, ...detail, posted: detail.posted || topJob.posted,
      workplace: top.find((line) => /^(?:现场办公|現場辦公|混合办公|混合辦公|远程办公|遠程辦公|On[- ]site|Hybrid|Remote)$/iu.test(line)) || topJob.workplace});
  } else if (logo >= 0 && top.length >= 3) {
    upsertJob(jobs, {company: top[0], title: top[1], location: metadata.split(" · ")[0],
      workplace: top.find((line) => /^(?:现场办公|現場辦公|混合办公|混合辦公|远程办公|遠程辦公|On[- ]site|Hybrid|Remote)$/iu.test(line)) || "",
      ...detail});
  }
  return jobs;
}

export function idFromUrl(value) {
  try {
    const url = new URL(value);
    if (!isLinkedIn(url)) return "";
    const id = url.pathname.match(/\/jobs\/view\/(?:[^/]+-)?(\d+)(?:\/|$)/u)?.[1]
      || url.searchParams.get("currentJobId") || "";
    return /^\d+$/u.test(id) ? id : "";
  } catch {
    return "";
  }
}

export function isLinkedIn(url) {
  return url.protocol === "https:" && (url.hostname === "linkedin.com" || url.hostname.endsWith(".linkedin.com"));
}

export function jobUrl(id) {
  return /^\d+$/u.test(id || "") ? `https://www.linkedin.com/jobs/view/${id}/` : "";
}

function linkedinUrl(value) {
  try {
    const url = new URL(value);
    return isLinkedIn(url) ? url : null;
  } catch {
    return null;
  }
}

function savedJobId(job) {
  if (/^\d+$/u.test(job.id || "")) return String(job.id);
  const savedLink = linkedinUrl(job.url);
  return savedLink?.pathname.match(/^\/jobs\/view\/(?:[^/]+-)?(\d+)\/?$/u)?.[1] || "";
}

export function withJobLinks(job) {
  const id = savedJobId(job);
  const source = linkedinUrl(job.sourceUrl);
  let resultsUrl = "";
  let searchUrl = "";

  if (id && source && /^\/jobs\/(?:search(?:-results)?|collections)(?:\/|$)/u.test(source.pathname)) {
    const results = new URL("https://www.linkedin.com");
    results.pathname = source.pathname;
    for (const [name, value] of source.searchParams) {
      if (/^(?:keywords|geoId|location|distance|sortBy|company|f_\w+|start|page|origin)$/u.test(name)) {
        results.searchParams.append(name, value);
      }
    }
    results.searchParams.set("currentJobId", id);
    resultsUrl = results.href;
  } else if (!id && isJobTitle(job.title)) {
    const search = new URL("https://www.linkedin.com/jobs/search/");
    search.searchParams.set("keywords", [job.title, job.company].filter(Boolean).map(tidy).join(" "));
    const geoId = source?.searchParams.get("geoId");
    if (/^\d+$/u.test(geoId || "")) search.searchParams.set("geoId", geoId);
    searchUrl = search.href;
  }

  return {...job, id, url: jobUrl(id), resultsUrl, searchUrl};
}

const columns = [
  ["职位 ID", "id"], ["职位", "title"], ["公司", "company"], ["地点", "location"],
  ["办公方式", "workplace"], ["发布时间（页面显示）", "posted"], ["薪资（页面显示）", "salary"],
  ["支持快速申请", "easyApply"], ["职位已验证", "verified"], ["职位链接", "url"],
  ["原搜索中的职位链接", "resultsUrl"], ["按标题和公司查找", "searchUrl"],
  ["搜索页", "page"], ["收录时间", "capturedAt"], ["搜索结果地址", "sourceUrl"],
  ["申请活动（页面显示）", "applicantInfo"], ["详情状态", "detailStatus"], ["待补原因", "detailIssue"],
  ["详情来源", "detailSource"],
  ["职位说明", "description"], ["详情页文字", "detailText"], ["职位卡片原文", "rawCard"],
  ["公司简介", "companyDescription"], ["公司规模", "companySize"], ["所属行业", "companyIndustry"],
  ["领英上的员工数（页面显示）", "companyEmployeesOnLinkedIn"], ["公司简介可能截断", "companyDescriptionTruncated"],
];
const statusLabel = {card: "待补详情", pasted: "已导入粘贴文本", unexpanded: "详情可能未展开", captured: "已读取详情"};
const sourceLabel = {inline: "网页内嵌数据", response: "浏览器响应", page: "网页详情"};

export function toCsv(jobs) {
  function cell(value) {
    let string = String(value ?? "");
    if (/^\s*[=+\-@]|^[\r\n\t]/u.test(string)) string = "'" + string;
    return `"${string.replaceAll('"', '""')}"`;
  }
  return "\uFEFF" + [
    columns.map(([name]) => cell(name)).join(","),
    ...jobs.map(withJobLinks).map((job) => columns.map(([, key]) => cell(key === "detailStatus"
      ? statusLabel[job[key]] || job[key] : key === "detailSource" ? sourceLabel[job[key]] || job[key]
        : typeof job[key] === "boolean" ? job[key] ? "是" : "否" : job[key])).join(",")),
  ].join("\r\n") + "\r\n";
}
