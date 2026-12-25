"""Static validation of grader specifications. Run when a task is saved (api/src/graderschema.ts mirrors these rules) and again before
every trial (mocktools.validate_task), so a mistyped grader is a configuration error the author sees, never an agent failure.

Rules: a supported `type`; that type's mandatory fields with the right data types; regular expressions that compile; paths that stay
inside the workspace; `weight` a positive finite number; `required` a real boolean; sane thresholds; at least one required grader per
task; at most one tool_trace grader (trajectory success is one fact per trial). Unknown keys are rejected: a typo such as `regx`
would otherwise silently turn a check into something else.
"""
from __future__ import annotations

import math
import re
from pathlib import PurePosixPath
from typing import Any

GRADER_TYPES = ("exact_match", "file_equals", "file_contains", "file_exists", "json_equals", "text_stats", "pytest", "llm_judge", "tool_trace", "state_equals")
COMMON = {"type", "weight", "required"}
KEYS: dict[str, set[str]] = {
    "exact_match": {"expected", "normalize", "contains"},
    "file_equals": {"path", "expected", "normalize"},
    "file_contains": {"path", "regex", "text", "negate"},
    "file_exists": {"path", "exists"},
    "json_equals": {"path", "expected", "subset"},
    "text_stats": {"path", "min_words", "max_words", "max_lines"},
    "pytest": {"files", "args", "timeout_s"},
    "llm_judge": {"source", "criteria", "material_files", "grounding", "pass_threshold", "model", "task_context"},
    "tool_trace": {"scope", "trajectories", "steps", "forbid", "max_extra_calls", "max_invalid_calls"},
    "state_equals": {"path", "expected", "subset", "exists"},
}


def is_number(x: Any) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def is_count(x: Any) -> bool:
    return isinstance(x, int) and not isinstance(x, bool) and x >= 0


def path_problem(p: Any) -> str | None:
    """None when `p` is a relative path that stays inside the workspace."""
    if not isinstance(p, str) or not p.strip():
        return "must be a non-empty string"
    if "\x00" in p or len(p) > 255:
        return "is not a valid path"
    pp = PurePosixPath(p)
    if pp.is_absolute() or p.startswith("~") or ".." in pp.parts:
        return f"{p!r} must be a relative path inside the workspace (no leading /, ~ or ..)"
    return None


def _need(spec: dict[str, Any], key: str, ok, what: str, where: str, out: list[str]) -> None:
    if key not in spec:
        out.append(f"{where}: `{key}` is required")
    elif not ok(spec[key]):
        out.append(f"{where}: `{key}` must be {what}")


def _opt(spec: dict[str, Any], key: str, ok, what: str, where: str, out: list[str]) -> None:
    if key in spec and not ok(spec[key]):
        out.append(f"{where}: `{key}` must be {what}")


def _path(spec: dict[str, Any], where: str, out: list[str], required: bool = True) -> None:
    if "path" not in spec:
        if required:
            out.append(f"{where}: `path` is required")
        return
    if (msg := path_problem(spec["path"])):
        out.append(f"{where}: `path` {msg}")


def _regex(rx: Any, where: str, out: list[str]) -> None:
    if not isinstance(rx, str):
        out.append(f"{where}: `regex` must be a string")
        return
    try:
        re.compile(rx, re.M)
    except re.error as exc:
        out.append(f"{where}: `regex` is not a valid regular expression ({exc})")


def _trace_problems(spec: dict[str, Any], where: str, out: list[str]) -> None:
    if "scope" in spec and spec["scope"] not in ("mock", "all"):
        out.append(f"{where}: `scope` must be 'mock' or 'all'")
    if ("trajectories" in spec) == ("steps" in spec):
        out.append(f"{where}: give exactly one of `steps` or `trajectories`")
    trajs = spec.get("trajectories") if "trajectories" in spec else [{"steps": spec.get("steps")}]
    if not isinstance(trajs, list) or not trajs:
        out.append(f"{where}: `trajectories` must be a non-empty list")
        trajs = []
    for ti, t in enumerate(trajs):
        w = f"{where}.trajectories[{ti}]" if "trajectories" in spec else where
        if not isinstance(t, dict) or not isinstance(t.get("steps"), list) or not t["steps"]:
            out.append(f"{w}: needs a non-empty `steps` list")
            continue
        if isinstance(t, dict) and set(t) - {"name", "ordered", "steps"}:
            out.append(f"{w}: unknown key(s) {sorted(set(t) - {'name', 'ordered', 'steps'})}")
        if "ordered" in t and not isinstance(t["ordered"], bool):
            out.append(f"{w}: `ordered` must be true or false")
        for si, st in enumerate(t["steps"]):
            sw = f"{w}.steps[{si}]"
            if not isinstance(st, dict) or not isinstance(st.get("tool"), str) or not st["tool"]:
                out.append(f"{sw}: needs a `tool` name")
                continue
            if set(st) - {"tool", "args", "allow_error"}:
                out.append(f"{sw}: unknown key(s) {sorted(set(st) - {'tool', 'args', 'allow_error'})}")
            if "args" in st and not isinstance(st["args"], dict):
                out.append(f"{sw}: `args` must be an object")
            if "allow_error" in st and not isinstance(st["allow_error"], bool):
                out.append(f"{sw}: `allow_error` must be true or false")
    if "forbid" in spec:
        if not isinstance(spec["forbid"], list):
            out.append(f"{where}: `forbid` must be a list")
        else:
            for f in spec["forbid"]:
                if not (isinstance(f, str) or (isinstance(f, dict) and isinstance(f.get("tool"), str) and set(f) <= {"tool", "args"} and isinstance(f.get("args", {}), dict))):
                    out.append(f"{where}: each `forbid` entry must be a tool name or {{tool, args}}")
    for k in ("max_extra_calls", "max_invalid_calls"):
        _opt(spec, k, is_count, "a non-negative integer", where, out)


def grader_problems(spec: Any, i: int = 0) -> list[str]:
    """Problems with ONE grader spec (empty = valid)."""
    if not isinstance(spec, dict):
        return [f"graders[{i}]: must be an object"]
    t = spec.get("type")
    if not isinstance(t, str) or t not in GRADER_TYPES:
        return [f"graders[{i}]: unknown grader type {t!r} (supported: {', '.join(GRADER_TYPES)})"]
    where = f"graders[{i}] ({t})"
    out: list[str] = []
    _opt(spec, "weight", lambda x: is_number(x) and x > 0, "a positive, finite number", where, out)
    _opt(spec, "required", lambda x: isinstance(x, bool), "true or false", where, out)
    extra = set(spec) - COMMON - KEYS[t]
    if extra:
        out.append(f"{where}: unknown key(s) {sorted(extra)} (allowed: {', '.join(sorted(COMMON | KEYS[t]))})")
    if t == "exact_match":
        _need(spec, "expected", lambda x: isinstance(x, (str, int, float)) and not isinstance(x, bool), "a string or number", where, out)
        for k in ("normalize", "contains"):
            _opt(spec, k, lambda x: isinstance(x, bool), "true or false", where, out)
    elif t == "file_equals":
        _path(spec, where, out)
        _need(spec, "expected", lambda x: isinstance(x, str), "a string", where, out)
        _opt(spec, "normalize", lambda x: isinstance(x, bool), "true or false", where, out)
    elif t == "file_contains":
        _path(spec, where, out)
        if ("regex" in spec) == ("text" in spec):
            out.append(f"{where}: give exactly one of `regex` or `text`")
        if "regex" in spec:
            _regex(spec["regex"], where, out)
        _opt(spec, "text", lambda x: isinstance(x, str) and x != "", "a non-empty string", where, out)
        _opt(spec, "negate", lambda x: isinstance(x, bool), "true or false", where, out)
    elif t == "file_exists":
        _path(spec, where, out)
        _opt(spec, "exists", lambda x: isinstance(x, bool), "true or false", where, out)
    elif t == "json_equals":
        _path(spec, where, out)
        if "expected" not in spec:
            out.append(f"{where}: `expected` is required")
        _opt(spec, "subset", lambda x: isinstance(x, bool), "true or false", where, out)
        if spec.get("subset") and not isinstance(spec.get("expected"), dict):
            out.append(f"{where}: `subset: true` needs an object as `expected`")
    elif t == "text_stats":
        _path(spec, where, out, required=False)
        for k in ("min_words", "max_words", "max_lines"):
            _opt(spec, k, is_count, "a non-negative integer", where, out)
        if not ({"min_words", "max_words", "max_lines"} & set(spec)):
            out.append(f"{where}: needs at least one of min_words, max_words, max_lines (otherwise it can never fail)")
        if is_count(spec.get("min_words")) and is_count(spec.get("max_words")) and spec["min_words"] > spec["max_words"]:
            out.append(f"{where}: min_words is larger than max_words")
    elif t == "pytest":
        files = spec.get("files", {})          # empty / absent: run the tests the agent's own workspace contains
        if not isinstance(files, dict):
            out.append(f"{where}: `files` must be an object of test file path -> content")
        elif files:
            for n, c in files.items():
                if (msg := path_problem(n)):
                    out.append(f"{where}: test file name {msg}")
                if not isinstance(c, str):
                    out.append(f"{where}: content of {n!r} must be a string")
            if not any(isinstance(c, str) and re.search(r"^\s*(?:async\s+)?def\s+test", c, re.M) for c in files.values()):
                out.append(f"{where}: none of the files defines a test function (def test_...)")
        _opt(spec, "args", lambda x: isinstance(x, list) and all(isinstance(a, str) for a in x), "a list of strings", where, out)
        _opt(spec, "timeout_s", lambda x: is_number(x) and x > 0, "a positive number", where, out)
    elif t == "tool_trace":
        _trace_problems(spec, where, out)
    elif t == "state_equals":
        _opt(spec, "path", lambda x: isinstance(x, str) and path_problems_state(x) is None, "a dotted state path such as orders.ORD-1.status", where, out)
        _opt(spec, "subset", lambda x: isinstance(x, bool), "true or false", where, out)
        _opt(spec, "exists", lambda x: isinstance(x, bool), "true or false", where, out)
        if spec.get("exists") is False:
            if "expected" in spec:
                out.append(f"{where}: `exists: false` takes no `expected`")
            if "path" not in spec:
                out.append(f"{where}: `exists: false` needs a `path`")
        elif "expected" not in spec:
            out.append(f"{where}: `expected` is required (or `exists: false`)")
        if spec.get("subset") and not isinstance(spec.get("expected"), dict):
            out.append(f"{where}: `subset: true` needs an object as `expected`")
    return out


def path_problems_state(p: str) -> str | None:
    from ..mocktools import path_problems
    probs = path_problems(p, "path", None)
    return probs[0] if probs else None


def graders_problems(graders: Any) -> list[str]:
    """Problems with a task's whole grader list."""
    if not isinstance(graders, list) or not graders:
        return ["graders: a task needs at least one grader"]
    out: list[str] = []
    for i, g in enumerate(graders):
        out += grader_problems(g, i)
    if not any(isinstance(g, dict) and g.get("required", True) is True for g in graders):
        out.append("graders: at least one grader must be required (otherwise every run passes)")
    if sum(1 for g in graders if isinstance(g, dict) and g.get("type") == "tool_trace") > 1:
        out.append("graders: at most one tool_trace grader per task (list alternative trajectories inside it with `trajectories`)")
    return out
