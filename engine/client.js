let worker;
let nextId = 0;
const pending = new Map();

function stopWorker(message) {
  worker?.terminate();
  worker = undefined;
  for (const item of pending.values()) {
    clearTimeout(item.timer);
    item.reject(new Error(message));
  }
  pending.clear();
}

function currentWorker() {
  if (worker) return worker;
  worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  worker.onerror = () => stopWorker("无法加载 Python 审查引擎。请检查网络后再试一次。");
  worker.onmessageerror = () => stopWorker("浏览器未能读取审查结果，请重试。");
  worker.onmessage = ({ data }) => {
    const item = pending.get(data.id);
    if (!item) return;
    pending.delete(data.id);
    clearTimeout(item.timer);
    if (data.error) item.reject(new Error(data.error));
    else item.resolve(data.result);
  };
  return worker;
}

// Lines and columns are one-based. Columns use UTF-16 code units, with an exclusive end.
export async function analyzeSource(path, source) {
  if (typeof path !== "string" || !path.trim() || !path.toLowerCase().endsWith(".py"))
    throw new Error("请填写 Python 文件路径（.py）。");
  if (typeof source !== "string" || !source.trim()) throw new Error("请先输入 Python 源码。");
  if (source.length > 500000) throw new Error("单个文件最多支持 500000 个字符。");
  const engine = currentWorker();
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => stopWorker("加载或审查超时，请检查网络后重新审查。"), 180000);
    pending.set(id, { resolve, reject, timer });
    engine.postMessage({ id, path, source });
  });
}
