// Snapshots belong to this browser and this Pages project. Each saved version gets its own key.
const prefix = "group2-code-review:pages:v1:";
const documentTitles = { interface: "函数接口说明", report: "代码审查报告" };
const statuses = ["待确认", "已确认", "已驳回"];

function records(kind) {
  const keys = Object.keys(localStorage).filter(key => key.startsWith(prefix + kind + ":"));
  return keys.map(key => JSON.parse(localStorage.getItem(key)));
}

function get(kind, id) {
  const raw = localStorage.getItem(prefix + kind + ":" + id);
  return raw === null ? undefined : JSON.parse(raw);
}

function put(kind, id, value) {
  try {
    localStorage.setItem(prefix + kind + ":" + id, JSON.stringify(value));
  } catch (error) {
    if (error.name === "QuotaExceededError") {
      throw Error("浏览器存储空间不足，未保存本次操作。请先导出需要的文档，或换用其他浏览器。");
    }
    throw Error("当前浏览器禁止保存记录，请允许此网站使用本地存储。");
  }
  return value;
}

function newest(a, b) {
  return b.sequence - a.sequence || b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id);
}

function withStatuses(review) {
  if (!review) return undefined;
  for (const finding of review.findings) {
    finding.status = get("status", review.id + ":" + finding.id) || "待确认";
  }
  return review;
}

export function listReviews() {
  return records("review").sort(newest).map(withStatuses);
}

export function getReview(id) {
  return withStatuses(get("review", id));
}

export function saveReview(path, source, result) {
  const history = listReviews();
  const existing = history.find(item => item.path === path && item.source === source);
  if (existing) return existing;
  const sequence = (history[0]?.sequence || 0) + 1;
  const id = crypto.randomUUID();
  return put("review", id, {
    id, path, source, sequence, version: "S" + String(sequence).padStart(3, "0"),
    createdAt: new Date().toISOString(),
    findings: result.findings.map(finding => ({ ...finding, status: "待确认" })),
    sections: result.sections
  });
}

function requireReview(id) {
  const review = getReview(id);
  if (!review) throw Error("找不到这次审查记录。");
  return review;
}

export function setFindingStatus(reviewId, findingId, status) {
  const review = requireReview(reviewId);
  const finding = review.findings.find(item => item.id === findingId);
  if (!finding) throw Error("这次审查中没有该条发现。");
  if (!statuses.includes(status)) throw Error("未知的确认状态。");
  put("status", reviewId + ":" + findingId, status);
  finding.status = status;
  return review;
}

export function listDocuments(reviewId, type) {
  return records("doc").filter(doc => doc.reviewId === reviewId && (!type || doc.type === type)).sort(newest);
}

export function getDocument(id) {
  return get("doc", id);
}

function requireDocument(id) {
  const doc = getDocument(id);
  if (!doc) throw Error("找不到这份文档。");
  return doc;
}

function freshSection(section) {
  return { ...section, manual: false, candidate: null };
}

function reportSections(review) {
  const groups = new Map(review.sections.map(section => [section.key, []]));
  const moduleKey = review.path + "::<module>";
  const moduleSection = { key: moduleKey, title: review.path, signature: "", fingerprint: "module" };
  for (const finding of review.findings) {
    const owner = review.sections
      .filter(section => section.startLine <= finding.line && section.endLine >= (finding.endLine || finding.line))
      .sort((a, b) => (a.endLine - a.startLine) - (b.endLine - b.startLine))[0];
    const key = owner?.key || moduleKey;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(finding);
  }
  if (!groups.size) groups.set(moduleKey, []);
  const sections = [...review.sections];
  if (groups.has(moduleKey)) sections.unshift(moduleSection);
  return sections.map(section => {
    const findings = groups.get(section.key);
    const content = findings.length ? findings.map(finding => [
      "- " + finding.category + "（" + finding.ruleId + "），第 " + finding.line + " 行",
      "  - 状态：" + finding.status,
      "  - 证据：" + finding.evidence,
      "  - 建议：" + finding.suggestion
    ].join("\n")).join("\n\n") : "本节未发现已启用规则报告的问题。";
    return {
      key: section.key, title: section.title, signature: "", content,
      fingerprint: JSON.stringify([section.fingerprint, content])
    };
  });
}

function mergeSections(current, baseline) {
  const previous = new Map((baseline?.sections || []).map(section => [section.key, section]));
  const result = [];
  for (const next of current) {
    const old = previous.get(next.key);
    previous.delete(next.key);
    if (!old?.manual) result.push(freshSection(next));
    else if (old.fingerprint === next.fingerprint) result.push({ ...old, candidate: null });
    else result.push({ ...old, candidate: freshSection(next) });
  }
  for (const old of previous.values()) {
    if (!old.manual) continue;
    const deletion = {
      deleted: true, key: old.key, title: old.title, signature: "",
      content: "此章节已从当前版本中移除。", fingerprint: "__removed__"
    };
    result.push({ ...old, candidate: old.fingerprint === deletion.fingerprint ? null : deletion });
  }
  return result;
}

function addDocument(review, type, sections) {
  const history = records("doc").filter(doc => doc.path === review.path && doc.type === type).sort(newest);
  const version = (history[0]?.version || 0) + 1;
  const id = crypto.randomUUID();
  return put("doc", id, {
    id, reviewId: review.id, path: review.path, codeVersion: review.version,
    reviewSequence: review.sequence, type, version, sequence: version, createdAt: new Date().toISOString(), sections
  });
}

export function generateDocument(reviewId, type) {
  if (!Object.hasOwn(documentTitles, type)) throw Error("请选择审查报告或函数接口说明。");
  const review = requireReview(reviewId);
  // The newest eligible code snapshot wins, even if an older one was edited more recently.
  const available = records("doc")
    .filter(doc => doc.type === type && doc.path === review.path && doc.reviewSequence <= review.sequence)
    .sort((a, b) => b.reviewSequence - a.reviewSequence || newest(a, b));
  const baseline = available[0];
  const automatic = type === "report" ? reportSections(review) : review.sections;
  const sections = mergeSections(automatic, baseline);
  if (baseline?.reviewId === reviewId && JSON.stringify(baseline.sections) === JSON.stringify(sections)) {
    return baseline;
  }
  return addDocument(review, type, sections);
}

function editable(id, key) {
  const doc = requireDocument(id);
  if (listDocuments(doc.reviewId, doc.type)[0]?.id !== doc.id) {
    throw Error("这是一份历史快照，请打开本次审查的最新文档后修改。");
  }
  const index = doc.sections.findIndex(section => section.key === key);
  if (index < 0) throw Error("指定章节不存在。");
  return { doc, index, section: doc.sections[index] };
}

export function editSection(docId, key, content) {
  const { doc, section } = editable(docId, key);
  if (section.candidate) throw Error("请先处理此章节的候选差异。");
  if (typeof content !== "string" || !content.trim() || content.length > 200000) {
    throw Error("章节内容应为 1 至 200000 个字符。");
  }
  if (section.content === content) return doc;
  section.content = content;
  section.manual = true;
  return addDocument(requireReview(doc.reviewId), doc.type, doc.sections);
}

export function resolveSection(docId, key, accept) {
  const { doc, index, section } = editable(docId, key);
  const next = section.candidate;
  if (!next || typeof accept !== "boolean") throw Error("请选择待处理章节的保留或采用操作。");
  if (accept && next.deleted) doc.sections.splice(index, 1);
  else if (accept) doc.sections[index] = freshSection(next);
  else doc.sections[index] = { ...section, fingerprint: next.fingerprint, candidate: null };
  return addDocument(requireReview(doc.reviewId), doc.type, doc.sections);
}

export function exportMarkdown(docId) {
  const doc = requireDocument(docId);
  const output = [
    "# " + documentTitles[doc.type], "文件：" + doc.path,
    "代码快照：" + doc.codeVersion + "  \n文档版本：V" + doc.version + "  \n审查任务：" + doc.reviewId
  ];
  if (!doc.sections.length) output.push("本次没有可生成的章节。");
  for (const section of doc.sections) {
    output.push("## " + section.title, section.content);
    if (section.candidate) output.push("> 本节有待确认的候选变更，以上为当前保留的正文。");
  }
  return output.join("\n\n") + "\n";
}

