import { loadPyodide } from "./runtime/pyodide.mjs";

async function readAsset(path) {
  const response = await fetch(new URL(path, import.meta.url));
  if (!response.ok) throw new Error(`下载审查程序失败（${response.status}）`);
  return response.text();
}

async function initialize() {
  const [runtime, rules, bridge] = await Promise.all([
    loadPyodide({ indexURL: new URL("./runtime/", import.meta.url).href }),
    readAsset("./rules.py"),
    readAsset("./bridge.py"),
  ]);
  runtime.runPython(rules);
  runtime.runPython(bridge);
  return runtime.globals.get("review_source");
}

let ready;
self.onmessage = async ({ data }) => {
  const { id, path, source } = data;
  try {
    ready ??= initialize().catch((error) => {
      ready = undefined;
      throw error;
    });
    const review = await ready;
    // Source and path are Python function arguments. The analyzer only parses source.
    const result = JSON.parse(review(path, source));
    if (result.error) throw new Error(result.error);
    self.postMessage({ id, result });
  } catch (error) {
    self.postMessage({ id, error: error.message || "Python 审查引擎加载失败" });
  }
};
