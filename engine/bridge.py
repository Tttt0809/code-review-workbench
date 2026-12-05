"""Translate a rules result into the static workbench's view of a review."""
def review_source(path, source):
    result = analyze([{"path": path, "content": source}], {})
    if result["errors"]:
        error = result["errors"][0]
        return json.dumps({"error": f"{path} 第 {error['line'] or '?'} 行：{error['message']}"}, ensure_ascii=False)
    findings = []
    for finding in result["findings"]:
        span = finding["range"]
        findings.append({
            "id": finding["mergeKey"], "ruleId": finding["ruleId"],
            "category": finding["title"], "line": span["startLine"], "endLine": span["endLine"],
            "startCol": span["startColumn"], "endCol": span["endColumn"],
            "severity": finding["severity"], "evidence": finding["evidence"],
            "suggestion": finding["suggestion"],
        })
    sections = []
    for symbol in result["symbols"]:
        signature = symbol["signature"]
        description = symbol["docstring"] or "源码中未提供函数说明。"
        sections.append({
            "key": symbol["sectionKey"], "title": symbol["qualifiedName"], "signature": signature,
            "content": f"```python\n{signature}\n```\n\n{description}",
            "fingerprint": symbol["sourceHash"], "startLine": symbol["startLine"],
            "endLine": symbol["endLine"],
        })
    return json.dumps({"findings": findings, "sections": sections}, ensure_ascii=False)
