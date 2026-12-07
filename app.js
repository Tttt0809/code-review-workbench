import {analyzeSource} from "./engine/client.js";
import {
  listReviews, getReview, saveReview, setFindingStatus, listDocuments, generateDocument,
  editSection, resolveSection, exportMarkdown
} from "./store.js";

const byId = id => document.getElementById(id);
const source = byId("source");
const pathBox = byId("path");
let review = null;
let docType = "interface";
let docId = null;
let resultView = "findings";
let busy = false;
let runError = "";
let untouched = true;
let draftArea = null;
let draftOrigin = "";

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}
function button(text, cls, action) {
  const node = el("button", cls, text);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}
function say(text = "", error = false) {
  const node = byId("notice");
  node.classList.toggle("error", error);
  node.textContent = text;
}
function reportError(err) {
  say(err?.message || String(err), true);
}
function empty(title, text, symbol) {
  const box = el("div", "empty");
  const icon = el("div", "empty-symbol", symbol);
  icon.setAttribute("aria-hidden", "true");
  box.append(icon, el("strong", null, title), el("p", null, text));
  return box;
}
function abandonDraft() {
  if (draftArea?.isConnected && draftArea.value !== draftOrigin &&
      !window.confirm("当前文档说明尚未保存。放弃这次编辑吗？")) return false;
  draftArea = null;
  return true;
}
function dirty() {
  return review && (source.value !== review.source || pathBox.value !== review.path);
}
function refreshInput() {
  const lines = source.value ? source.value.split("\n").length : 0;
  byId("lineCount").textContent = lines + " 行";
  byId("gutter").textContent = Array.from({length: Math.min(Math.max(1, lines), 12000)}, (_, i) => i + 1).join("\n");
  byId("gutter").scrollTop = source.scrollTop;
  refreshResultVisibility();
  byId("run").disabled = busy || !source.value.trim() || !pathBox.value.trim();
}
function refreshResultVisibility() {
  const stale = dirty();
  const hideResult = Boolean(stale || runError);
  byId("dirtyHint").hidden = !stale || Boolean(runError);
  byId("runError").textContent = runError;
  byId("runError").hidden = !runError;
  byId("findingsArea").hidden = hideResult || resultView !== "findings";
  byId("docsArea").hidden = hideResult || resultView !== "docs";
  byId("findingCount").hidden = !review || hideResult;
  byId("resultVersion").hidden = !review || hideResult;
}
source.addEventListener("scroll", () => { byId("gutter").scrollTop = source.scrollTop; });
for (const field of [source, pathBox]) {
  field.addEventListener("input", () => {
    runError = "";
    untouched = false;
    say("");
    refreshInput();
  });
}
function setBusy(value) {
  busy = value;
  source.readOnly = pathBox.readOnly = value;
  for (const id of ["sample", "upload"]) byId(id).disabled = value;
  byId("run").textContent = value ? "审查中…" : "运行审查 →";
  refreshInput();
}
function replaceInput(path, code) {
  runError = "";
  pathBox.value = path;
  source.value = code;
  source.scrollTop = source.scrollLeft = 0;
  refreshInput();
}
function canReplaceInput() {
  return !source.value || untouched || (review && !dirty()) ||
    window.confirm("替换编辑器里尚未提交的源码吗？");
}
async function loadSample(initial = false) {
  if (!initial && !canReplaceInput()) return;
  try {
    const response = await fetch(new URL("./engine/order_demo.py", import.meta.url));
    if (!response.ok) throw new Error("样例载入失败，请重试或打开自己的 Python 文件。");
    const code = await response.text();
    if (initial && (!untouched || review || source.value || busy)) return;
    if (busy) return;
    replaceInput("order_demo.py", code);
    untouched = true;
    if (!initial) say("已载入订单计算样例。");
  } catch (error) { reportError(error); }
}
byId("sample").onclick = () => loadSample();
byId("upload").onclick = () => byId("fileInput").click();
byId("fileInput").onchange = async event => {
  const file = event.target.files[0];
  event.target.value = "";
  if (!file || !canReplaceInput()) return;
  if (!file.name.toLowerCase().endsWith(".py")) return say("请选择 .py 文件。", true);
  try {
    replaceInput(file.name, await file.text());
    untouched = false;
    say("已打开 " + file.name);
  } catch (error) { reportError(error); }
};

function showView(view, prompt = true) {
  if (prompt && !abandonDraft()) return false;
  resultView = view;
  for (const name of ["findings", "docs"]) {
    const active = name === view;
    byId(name + "Tab").classList.toggle("selected", active);
    byId(name + "Tab").setAttribute("aria-pressed", String(active));
  }
  refreshResultVisibility();
  return true;
}
byId("findingsTab").onclick = () => showView("findings");
byId("docsTab").onclick = () => showView("docs");
function rangeLabel(finding) {
  return finding.endLine > finding.line
    ? "L" + finding.line + "–L" + finding.endLine
    : "L" + finding.line + ":" + finding.startCol;
}
function locate(finding) {
  if (dirty()) return say("编辑器中有尚未审查的修改，请先运行审查，再定位问题。", true);
  const lines = source.value.split("\n");
  function offset(line, col) {
    return lines.slice(0, line - 1).reduce((sum, s) => sum + s.length + 1, 0) + col - 1;
  }
  source.focus();
  source.setSelectionRange(offset(finding.line, finding.startCol), offset(finding.endLine, finding.endCol));
  source.scrollTop = Math.max(0, 16 + (finding.line - 2) * 24 - source.clientHeight / 3);
}
function identityHeader(title, right) {
  const head = el("div", "card-head");
  head.append(title);
  if (right) head.append(right);
  return head;
}
function renderFindings() {
  const box = byId("findingsArea");
  const items = review?.findings || [];
  byId("findingCount").textContent = String(items.length);
  byId("resultVersion").textContent = review ? review.version : "";
  byId("resultVersion").hidden = !review;
  box.replaceChildren();
  if (!review) { box.append(empty("等待首次审查", "运行左侧代码审查，查看规则命中的位置与修改建议。", "{ }")); return; }
  if (!items.length) { box.append(empty("未发现规则问题", "本次已检查未使用变量、函数复杂度和函数长度。可以继续生成文档。", "✓")); return; }
  const checked = items.filter(f => f.status !== "待确认").length;
  box.append(el("p", "summary", review.path + " · 已处理 " + checked + " / " + items.length + " 项"));
  items.forEach(finding => {
    const card = el("article", "finding");
    const title = el("h3", null, finding.category);
    title.append(el("span", "rule", finding.ruleId));
    const medium = finding.severity === "medium";
    card.append(identityHeader(title, el("span", "tag " + (medium ? "medium" : "low"), medium ? "中风险" : "低风险")));
    card.append(el("pre", "evidence", finding.evidence), el("p", null, finding.suggestion));
    const actions = el("div", "finding-actions");
    const locator = button("定位 " + rangeLabel(finding), "loc", () => locate(finding));
    const label = el("label", null, "处理状态");
    const status = el("select");
    status.setAttribute("aria-label", finding.ruleId + " 处理状态");
    ["待确认", "已确认", "已驳回"].forEach(s => status.add(new Option(s, s)));
    status.value = finding.status;
    status.onchange = () => {
      try {
        review = setFindingStatus(review.id, finding.id, status.value);
        renderFindings();
        say("已保存 " + finding.ruleId + " 的处理状态。");
      } catch (error) { status.value = finding.status; reportError(error); }
    };
    label.append(status);
    actions.append(locator, label);
    card.append(actions);
    box.append(card);
  });
}
function typeName(type) { return type === "report" ? "审查报告" : "函数接口说明"; }
function docAction(action, message) {
  if (!abandonDraft()) return;
  try { const doc = action(); docId = doc.id; renderDocs(); say(message + " · V" + doc.version); }
  catch (error) { reportError(error); }
}
function exportDoc(doc) {
  try {
    const text = exportMarkdown(doc.id);
    const url = URL.createObjectURL(new Blob([text], {type: "text/markdown;charset=utf-8"}));
    const a = el("a");
    a.href = url;
    a.download = review.path.split(/[\\/]/).pop().replace(/\.py$/i, "") + "-" + typeName(doc.type) + "-V" + doc.version + ".md";
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    say("已导出 " + typeName(doc.type) + " V" + doc.version + "。");
  } catch (error) { reportError(error); }
}
function beginEdit(doc, section) {
  if (!abandonDraft()) return;
  renderDocs();
  const target = [...byId("docsArea").querySelectorAll(".section-card")].find(n => n.dataset.key === section.key);
  if (!target) return;
  const input = el("textarea", "edit-text");
  input.setAttribute("aria-label", "编辑 " + section.title);
  input.value = section.content;
  draftOrigin = input.value;
  draftArea = input;
  const row = el("div", "button-row");
  row.append(button("保存新版本", "primary", () => {
    try {
      const next = editSection(doc.id, section.key, input.value);
      draftArea = null; docId = next.id; renderDocs(); say("手工编辑已保存为 V" + next.version + "。");
    } catch (error) { reportError(error); }
  }), button("取消", "", () => { draftArea = null; renderDocs(); }));
  target.replaceChildren(el("h3", null, section.title), input, row);
  input.focus();
}
function renderDocs() {
  const box = byId("docsArea");
  box.replaceChildren();
  if (!review) { box.append(empty("还没有可生成的文档", "完成一次审查后，可生成函数接口说明或审查报告。", "¶")); return; }
  const versions = listDocuments(review.id, docType);
  const doc = versions.find(d => d.id === docId) || versions[0];
  docId = doc?.id || null;
  const tools = el("div", "doc-controls");
  const label = el("label", null, "类型");
  const type = el("select");
  type.setAttribute("aria-label", "类型");
  for (const t of ["interface", "report"]) type.add(new Option(typeName(t), t));
  type.value = docType;
  type.onchange = () => {
    if (!abandonDraft()) { type.value = docType; return; }
    docType = type.value; docId = null; renderDocs();
  };
  label.append(type); tools.append(label);
  tools.append(button(doc ? "重新生成" : "生成文档", "primary", () =>
    docAction(() => generateDocument(review.id, docType), "已生成" + typeName(docType))));
  if (doc) {
    const versionLabel = el("label", null, "版本");
    const version = el("select");
    version.setAttribute("aria-label", "版本");
    versions.forEach(d => version.add(new Option("V" + d.version, d.id)));
    version.value = doc.id;
    version.onchange = () => {
      if (!abandonDraft()) { version.value = doc.id; return; }
      docId = version.value; renderDocs();
    };
    versionLabel.append(version);
    tools.append(versionLabel, button("导出 Markdown", "", () => exportDoc(doc)));
  }
  box.append(tools);
  if (!doc) { box.append(empty("还未生成" + typeName(docType), "生成后可修改说明、保存版本和导出 Markdown。", "¶")); return; }
  const editable = doc.id === versions[0].id;
  box.append(el("p", "summary", review.path + " · " + review.version + " · 文档 V" + doc.version + (editable ? "" : " · 历史快照")));
  if (!doc.sections.length) box.append(el("p", "summary", "当前版本没有对应的章节。"));
  for (const section of doc.sections) {
    const card = el("article", "section-card");
    card.dataset.key = section.key;
    const title = el("h3", null, section.title);
    card.append(identityHeader(title, el("small", null, section.manual ? "人工编辑" : "自动生成")), el("pre", "doc-text", section.content));
    if (section.candidate) {
      const choice = el("div", "candidate");
      choice.append(el("h4", null, "代码已更改 · 候选说明"), el("pre", "candidate-text", section.candidate.content));
      if (editable) {
        const row = el("div", "button-row");
        row.append(button("保留人工版", "", () => docAction(() => resolveSection(doc.id, section.key, false), "已保留人工版")),
          button("采用候选版", "primary", () => docAction(() => resolveSection(doc.id, section.key, true), "已采用候选版")));
        choice.append(row);
      }
      card.append(choice);
    } else if (editable) {
      card.append(button("编辑说明", "", () => beginEdit(doc, section)));
    }
    box.append(card);
  }
}
function renderHistory() {
  const box = byId("historyList");
  box.replaceChildren();
  try {
    const list = listReviews();
    if (!list.length) { box.append(empty("尚无审查记录", "返回工作台运行一次审查，历史记录会出现在这里。", "↺")); return; }
    for (const item of list) {
      const row = button("", "history-row", () => {
        if (busy) return;
        if (!canReplaceInput() || !abandonDraft()) return;
        review = getReview(item.id);
        if (!review) { renderHistory(); return; }
        replaceInput(review.path, review.source); untouched = false; docId = null;
        showView("findings", false); renderFindings(); renderDocs();
        location.hash = "workspace"; say("已打开 " + review.version + " 的审查记录。");
      });
      row.disabled = busy;
      row.append(el("span", null, item.version), el("strong", null, item.path), el("span", null, item.findings.length + " 项发现"), el("time", null, new Date(item.createdAt).toLocaleString("zh-CN", {hour12: false})));
      box.append(row);
    }
  } catch (error) { box.append(empty("无法读取历史记录", error.message, "!")); }
}
function route() {
  const history = location.hash === "#history";
  byId("workspace").hidden = history;
  byId("history").hidden = !history;
  for (const [id, active] of [["navHistory", history], ["navWorkspace", !history]]) {
    if (active) byId(id).setAttribute("aria-current", "page");
    else byId(id).removeAttribute("aria-current");
  }
  if (history) renderHistory();
}
byId("run").onclick = async () => {
  if (busy || !abandonDraft()) return;
  const code = source.value;
  const path = pathBox.value.trim();
  if (!path.toLowerCase().endsWith(".py")) return say("请填写以 .py 结尾的文件路径。", true);
  runError = "";
  setBusy(true);
  say("正在准备 Python 规则引擎并解析源码，首次使用可能需要稍候。");
  try {
    const result = await analyzeSource(path, code);
    review = saveReview(path, code, result);
    pathBox.value = path;
    untouched = false; docId = null;
    showView("findings", false); renderFindings(); renderDocs();
    say("审查完成，" + review.version + " 共 " + review.findings.length + " 项发现。");
  } catch (error) {
    runError = "审查未完成：" + (error.message || String(error));
    say("");
  }
  finally { setBusy(false); if (location.hash === "#history") renderHistory(); }
};
window.addEventListener("hashchange", route);
route(); renderFindings(); renderDocs(); refreshInput(); loadSample(true);
