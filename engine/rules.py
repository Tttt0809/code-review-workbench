"""Local Python review. Source is parsed, never imported or executed."""

import ast
import hashlib
import json
import symtable
# The browser edition uses local rules only.

FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef)
RULES = {
    "PY001": ("未使用变量", "核对变量用途；不需要时可删除赋值。"),
    "PY002": ("函数复杂度", "按职责提取函数或简化条件分支。"),
    "PY003": ("函数长度", "核对函数职责，适当提取独立步骤。"),
}


def _hash(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _position(lines, line, byte):
    # CPython AST columns address UTF-8 bytes; VS Code columns use UTF-16 units.
    prefix = lines[line - 1].encode("utf-8")[:byte].decode("utf-8")
    return len(prefix.encode("utf-16-le")) // 2 + 1


def _range(lines, node):
    return {
        "startLine": node.lineno,
        "startColumn": _position(lines, node.lineno, node.col_offset),
        "endLine": node.end_lineno,
        "endColumn": _position(lines, node.end_lineno, node.end_col_offset),
    }


def _scope_nodes(fn):
    stack = list(reversed(fn.body))
    while stack:
        node = stack.pop()
        if isinstance(node, (*FUNCTIONS, ast.ClassDef, ast.Lambda)):
            continue
        yield node
        stack.extend(reversed(list(ast.iter_child_nodes(node))))


def _complexity(nodes):
    total = 1
    for n in nodes:
        if isinstance(n, (ast.If, ast.IfExp, ast.While, ast.For, ast.AsyncFor, ast.ExceptHandler)):
            total += 1
        elif isinstance(n, ast.BoolOp):
            total += len(n.values) - 1
        elif isinstance(n, ast.comprehension):
            total += 1 + len(n.ifs)
        elif isinstance(n, ast.match_case):
            # A bare capture / wildcard without a guard is equivalent to "else".
            if n.guard or not (isinstance(n.pattern, ast.MatchAs) and n.pattern.pattern is None):
                total += 1
    return total


def _locals_assigned(fn):
    stack = list(reversed(fn.body))
    while stack:
        node = stack.pop()
        if isinstance(
            node,
            (
                ast.ListComp,
                ast.GeneratorExp,
                ast.SetComp,
                ast.DictComp,
                *FUNCTIONS,
                ast.ClassDef,
                ast.Lambda,
            ),
        ):
            continue
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
            yield node
        stack.extend(reversed(list(ast.iter_child_nodes(node))))


def _scope_index(source, path):
    root = symtable.symtable(source, path, "exec")
    stack = [root]
    index = {}
    while stack:
        scope = stack.pop()
        key = (scope.get_name(), scope.get_lineno())
        index[key] = scope
        stack.extend(scope.get_children())
    return index


def _free_reads(node, masked=frozenset()):
    if isinstance(node, (*FUNCTIONS, ast.ClassDef, ast.Lambda)):
        return
    if isinstance(node, (ast.ListComp, ast.DictComp, ast.SetComp, ast.GeneratorExp)):
        # Inlined comprehensions (3.12+) have no child symtable. Their targets
        # shadow outer names only after evaluating each generator's iterable.
        for generator in node.generators:
            yield from _free_reads(generator.iter, masked)
            masked = masked | {n.id for n in ast.walk(generator.target) if isinstance(n, ast.Name)}
            for guard in generator.ifs:
                yield from _free_reads(guard, masked)
        outputs = (node.key, node.value) if isinstance(node, ast.DictComp) else (node.elt,)
        for output in outputs:
            yield from _free_reads(output, masked)
        return
    if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load) and node.id not in masked:
        yield node.id
    for child in ast.iter_child_nodes(node):
        yield from _free_reads(child, masked)


def _unused(fn, scope, nodes):
    if not scope:
        return
    if any(
        isinstance(n, ast.Call)
        and isinstance(n.func, ast.Name)
        and n.func.id in {"locals", "vars", "eval", "exec"}
        for n in nodes
    ):
        return
    seen = {
        n.target.id for n in nodes if isinstance(n, ast.AugAssign) and isinstance(n.target, ast.Name)
    }
    for stmt in fn.body:
        seen.update(_free_reads(stmt))
    # A read in a nested closure also consumes the outer variable.
    seen.update(
        s.get_name()
        for child in scope.get_children()
        for s in child.get_symbols()
        if s.is_free() or s.is_nonlocal()
    )
    for node in _locals_assigned(fn):
        if node.id.startswith("_") or node.id in seen:
            continue
        seen.add(node.id)
        try:
            symbol = scope.lookup(node.id)
        except KeyError:
            continue
        if symbol.is_local() and not symbol.is_parameter() and not symbol.is_referenced():
            yield node


def _functions(node, prefix=""):
    for child in ast.iter_child_nodes(node):
        name = prefix
        if isinstance(child, (*FUNCTIONS, ast.ClassDef)):
            name = f"{prefix}.{child.name}" if prefix else child.name
            if isinstance(child, FUNCTIONS):
                yield name, child
        yield from _functions(child, name)


def finding_key(path, span, category):
    return _hash(json.dumps([path, span, category], sort_keys=True, ensure_ascii=False))


def _finding(path, node, lines, rule_id, evidence, parent):
    span = _range(lines, node)
    title, suggestion = RULES[rule_id]
    return {
        "mergeKey": finding_key(path, span, rule_id),
        "filePath": path,
        "range": span,
        "category": rule_id,
        "ruleId": rule_id,
        "title": title,
        "severity": "low" if rule_id == "PY001" else "medium",
        "evidence": evidence,
        "suggestion": suggestion,
        "source": "rule",
        "sources": ["rule"],
        "confirmationStatus": "unreviewed",
        "astLocation": {"nodeType": type(node).__name__, "parent": parent, **span},
    }


def analyze(files, config):
    result = {"findings": [], "errors": [], "symbols": []}
    switches = config.get("rules", {})
    for item in files:
        if item.get("changeType") in ("deleted", "delete", "D"):
            continue
        path, source = item["path"], item["content"]
        try:
            tree = ast.parse(source, filename=path)
            # The parser accepts context errors such as a return outside a function.
            # Compilation checks the module without running the submitted code.
            compile(tree, path, "exec", dont_inherit=True)
            scopes = _scope_index(source, path)
            lines = source.split("\n")
            for qualified, fn in _functions(tree):
                header = ("async def " if isinstance(fn, ast.AsyncFunctionDef) else "def ") + fn.name
                header += "(" + ast.unparse(fn.args) + ")"
                if fn.returns:
                    header += " -> " + ast.unparse(fn.returns)
                span = _range(lines, fn)
                result["symbols"].append(
                    {
                        "sectionKey": path + "::" + qualified,
                        "filePath": path,
                        "qualifiedName": qualified,
                        "signature": header,
                        "docstring": ast.get_docstring(fn) or "",
                        "sourceHash": _hash(ast.dump(fn, include_attributes=False)),
                        **span,
                    }
                )
                nodes = list(_scope_nodes(fn))
                if switches.get("PY001", True):
                    for var in _unused(fn, scopes.get((fn.name, fn.lineno)), nodes):
                        evidence = f"函数 {qualified} 中 {var.id} 已赋值，作用域内没有读取记录。"
                        result["findings"].append(
                            _finding(path, var, lines, "PY001", evidence, qualified)
                        )
                scores = (
                    ("PY002", _complexity(nodes), config.get("complexityLimit", 4)),
                    ("PY003", fn.end_lineno - fn.lineno + 1, config.get("lengthLimit", 12)),
                )
                for rule, value, limit in scores:
                    if switches.get(rule, True) and value > limit:
                        evidence = f"{qualified} 的{RULES[rule][0]}为 {value}，超过阈值 {limit}。"
                        result["findings"].append(_finding(path, fn, lines, rule, evidence, qualified))
        except (SyntaxError, ValueError, RecursionError) as exc:
            result["errors"].append(
                {
                    "filePath": path,
                    "line": getattr(exc, "lineno", None),
                    "message": getattr(exc, "msg", type(exc).__name__),
                }
            )
    return result
