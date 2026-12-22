"""Grader registry. A grader inspects the finished trial (workspace + final answer + trace) and returns a GradeResult.

Deterministic graders live here; the LLM-as-judge grader is added in graders/llm_judge.py (Day 3).
Adding a grader = one @register_grader function.
"""
from __future__ import annotations

import importlib
import pkgutil
import os
import re
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

from ..errors import ConfigError, InfraError
from ..sandbox import popen_identity, safe_join
from ..types import GradeResult, TaskSpec


@dataclass
class GradeContext:
    task: TaskSpec
    workspace: Path
    final_response: str
    events: list[dict[str, Any]] = field(default_factory=list)
    uid: int | None = None      # unprivileged identity for running agent-written code
    catalog: Any = None         # ModelCatalog, for graders that call a model (llm_judge)


GraderFn = Callable[[dict[str, Any], GradeContext], GradeResult]
_GRADERS: dict[str, GraderFn] = {}


def register_grader(name: str):
    def deco(fn: GraderFn) -> GraderFn:
        _GRADERS[name] = fn
        return fn
    return deco


def _norm(s: str) -> str:
    return re.sub(r"\s+", " ", s.strip().lower())


def _contains_token(needle: str, haystack: str) -> bool:
    """needle appears in haystack as a whole token (so '17' does not match '117' or '17.5')."""
    pat = r"(?<![\w.\-])" + re.escape(_norm(needle)) + r"(?!\w)(?!\.\d)"
    return re.search(pat, _norm(haystack)) is not None


@register_grader("exact_match")
def exact_match(spec, ctx):
    exp, got = str(spec["expected"]), ctx.final_response
    ok = (_norm(exp) == _norm(got)) if spec.get("normalize", True) else exp == got
    if not ok and spec.get("contains"):
        ok = _contains_token(exp, got)
    return GradeResult("exact_match", 1.0 if ok else 0.0, ok, f"expected {exp!r}, got {got[:200]!r}")


@register_grader("file_equals")
def file_equals(spec, ctx):
    p = safe_join(ctx.workspace, spec["path"])
    if not p.exists():
        return GradeResult("file_equals", 0.0, False, f"{spec['path']} does not exist")
    got = p.read_text()
    ok = (_norm(got) == _norm(spec["expected"])) if spec.get("normalize", True) else got == spec["expected"]
    return GradeResult("file_equals", 1.0 if ok else 0.0, ok, f"{spec['path']}: {got[:200]!r}")


@register_grader("file_contains")
def file_contains(spec, ctx):
    p = safe_join(ctx.workspace, spec["path"])
    if not p.exists():
        return GradeResult("file_contains", 0.0, False, f"{spec['path']} does not exist")
    got = p.read_text()
    ok = bool(re.search(spec["regex"], got, re.M)) if "regex" in spec else spec["text"] in got
    if spec.get("negate"):          # "must NOT contain"
        ok = not ok
    return GradeResult("file_contains", 1.0 if ok else 0.0, ok, f"{spec['path']}: {got[:200]!r}")


@register_grader("file_exists")
def file_exists(spec, ctx):
    p = safe_join(ctx.workspace, spec["path"])
    want = spec.get("exists", True)
    ok = p.exists() == want
    return GradeResult("file_exists", 1.0 if ok else 0.0, ok, f"{spec['path']} {'exists' if p.exists() else 'does not exist'} (wanted: {'present' if want else 'absent'})")


@register_grader("json_equals")
def json_equals(spec, ctx):
    """Parse a JSON file and compare to `expected` (order of keys irrelevant). `subset: true` only checks the given keys."""
    import json as _json
    p = safe_join(ctx.workspace, spec["path"])
    if not p.exists():
        return GradeResult("json_equals", 0.0, False, f"{spec['path']} does not exist")
    try:
        got = _json.loads(p.read_text())
    except ValueError as exc:
        return GradeResult("json_equals", 0.0, False, f"{spec['path']} is not valid JSON: {exc}")

    def sub(exp, act):
        if isinstance(exp, dict):
            return isinstance(act, dict) and all(k in act and sub(v, act[k]) for k, v in exp.items())
        return exp == act
    ok = sub(spec["expected"], got) if spec.get("subset") else got == spec["expected"]
    return GradeResult("json_equals", 1.0 if ok else 0.0, ok, f"{spec['path']}: {_json.dumps(got)[:300]}")


@register_grader("text_stats")
def text_stats(spec, ctx):
    """Deterministic length constraints on a file or the final response: min_words / max_words / max_lines."""
    if "path" in spec:
        p = safe_join(ctx.workspace, spec["path"])
        if not p.exists():
            return GradeResult("text_stats", 0.0, False, f"{spec['path']} does not exist")
        text = p.read_text()
    else:
        text = ctx.final_response
    words, lines = len(text.split()), len([l for l in text.splitlines() if l.strip()])
    ok = spec.get("min_words", 0) <= words <= spec.get("max_words", 10**9) and lines <= spec.get("max_lines", 10**9)
    return GradeResult("text_stats", 1.0 if ok else 0.0, ok, f"{words} words, {lines} non-empty lines", {"words": words, "lines": lines})


@register_grader("pytest")
def pytest_grader(spec, ctx):
    """Run hidden tests against a COPY of the workspace. Test files are injected after the agent finishes,
    so the agent can neither see nor edit them.
    pytest's tmp_path defaults to /tmp/pytest-of-<username>. Slots run as different uids with no passwd entry (all named
    'unknown'), so the first slot to use it owns the directory and every other slot's tests crash. That was scored as an agent
    failure in the pilot. Each grading run therefore gets its own --basetemp and TMPDIR inside its private copy."""
    with tempfile.TemporaryDirectory(prefix="grade_") as tmp:
        work = Path(tmp) / "ws"
        shutil.copytree(ctx.workspace, work)
        for rel, content in spec["files"].items():
            t = safe_join(work, rel); t.parent.mkdir(parents=True, exist_ok=True); t.write_text(content)
        ident = popen_identity(ctx.uid)
        if ident:       # the code under test was written by the agent: never execute it as root
            for dp, dn, fn in os.walk(tmp):
                for n in [dp, *[os.path.join(dp, x) for x in dn + fn]]:
                    os.chown(n, ctx.uid, ctx.uid, follow_symlinks=False)
        try:
            p = subprocess.run([sys.executable, "-m", "pytest", "-q", "-x", "--no-header", "-p", "no:cacheprovider",
                                f"--basetemp={work}/.pytest_tmp", *spec.get("args", [])],
                               cwd=work, capture_output=True, text=True, timeout=spec.get("timeout_s", 60),
                               env={"PATH": "/usr/bin:/bin:/usr/local/bin", "PYTHONDONTWRITEBYTECODE": "1", "HOME": str(work), "TMPDIR": str(work)}, **ident)
        except subprocess.TimeoutExpired:
            return GradeResult("pytest", 0.0, False, "tests timed out")
        ok = p.returncode == 0
        return GradeResult("pytest", 1.0 if ok else 0.0, ok, (p.stdout + p.stderr)[-1500:], {"returncode": p.returncode})


def _discover() -> None:
    from . import __name__ as pkg  # noqa: F401
    import evalworker.graders as g
    for m in pkgutil.iter_modules(g.__path__):
        importlib.import_module(f"evalworker.graders.{m.name}")


def grade_task(ctx: GradeContext) -> tuple[float, bool, list[GradeResult]]:
    """Run all graders for the task. score = weighted mean; passed = every `required` grader passed."""
    _discover()
    results: list[GradeResult] = []
    total_w = score = 0.0
    passed = True
    for spec in ctx.task.graders:
        fn = _GRADERS.get(spec["type"])
        if fn is None:
            raise ConfigError(f"unknown grader {spec['type']!r}; available: {sorted(_GRADERS)}")
        try:
            r = fn(spec, ctx)
        except InfraError:
            raise           # a provider/judge outage is not an agent failure; the executor handles it
        except Exception as exc:  # a crashing grader must not look like an agent pass or an agent fail silently
            r = GradeResult(spec["type"], 0.0, False, f"grader crashed: {type(exc).__name__}: {exc}", {"grader_error": True})
        results.append(r)
        w = float(spec.get("weight", 1.0))
        total_w += w
        score += w * r.score
        if spec.get("required", True) and not r.passed:
            passed = False
    return (score / total_w if total_w else 0.0), passed, results
