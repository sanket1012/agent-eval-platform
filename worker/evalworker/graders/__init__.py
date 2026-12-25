"""Grader registry. A grader inspects the finished trial (workspace + final answer + trace) and returns a GradeResult.

Deterministic graders live here; the LLM-as-judge grader is in graders/llm_judge.py.
Adding a grader = write the function, then add it to _graders() below (and its rules to graders/validation.py).

WHAT A GRADER RESULT MEANS (one definition, used by the executor, API, diagnosis and UI):
  * passed=False with details.failure_kind "agent_output"      the agent's output or final state is wrong            -> agent failure
  * passed=False with details.failure_kind "missing_artifact"  a required file / value / state is absent             -> agent failure
  * passed=False with details.failure_kind "invalid_artifact"  the agent left a path that points outside the sandbox   -> agent failure
  * an invalid grader specification                                  ConfigError (checked before the trial runs)         -> configuration error
  * a grader that crashes unexpectedly                               InfraError kind "grader_error"                      -> evaluation infrastructure error,
    never an incorrect agent output: the trial is not scored (it counts in end-to-end success, not in agent success).
TASK SUCCESS (`passed`) = every `required` grader (default true) passed. How the run ended (completed, step_limit, timeout, agent_error)
is reported separately as the trial's `outcome`; a run that was stopped is graded on what it had produced, and normally fails because
that is incomplete.
"""
from __future__ import annotations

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
from ..jsoneq import json_eq, json_subset
from ..sandbox import UnsafePath, popen_identity, safe_join
from ..types import GradeResult, TaskSpec


@dataclass
class GradeContext:
    task: TaskSpec
    workspace: Path
    final_response: str
    events: list[dict[str, Any]] = field(default_factory=list)
    uid: int | None = None      # unprivileged identity for running agent-written code
    catalog: Any = None         # ModelCatalog, for graders that call a model (llm_judge)
    mock_state: dict[str, Any] | None = None   # final state of the task's stateful mock tools (state_equals); None = none was recorded


GraderFn = Callable[[dict[str, Any], GradeContext], GradeResult]


def _norm(s: str) -> str:
    return re.sub(r"\s+", " ", s.strip().lower())


def _contains_token(needle: str, haystack: str) -> bool:
    """needle appears in haystack as a whole token (so '17' does not match '117' or '17.5')."""
    pat = r"(?<![\w.\-])" + re.escape(_norm(needle)) + r"(?!\w)(?!\.\d)"
    return re.search(pat, _norm(haystack)) is not None


def _missing(grader: str, path: str) -> GradeResult:
    return GradeResult(grader, 0.0, False, f"{path} does not exist", {"failure_kind": "missing_artifact"})


def exact_match(spec, ctx):
    exp, got = str(spec["expected"]), ctx.final_response
    ok = (_norm(exp) == _norm(got)) if spec.get("normalize", True) else exp == got
    if not ok and spec.get("contains"):
        ok = _contains_token(exp, got)
    return GradeResult("exact_match", 1.0 if ok else 0.0, ok, f"expected {exp!r}, got {got[:200]!r}")


def file_equals(spec, ctx):
    p = safe_join(ctx.workspace, spec["path"])
    if not p.exists():
        return _missing("file_equals", spec["path"])
    got = p.read_text()
    ok = (_norm(got) == _norm(spec["expected"])) if spec.get("normalize", True) else got == spec["expected"]
    return GradeResult("file_equals", 1.0 if ok else 0.0, ok, f"{spec['path']}: {got[:200]!r}")


def file_contains(spec, ctx):
    p = safe_join(ctx.workspace, spec["path"])
    if not p.exists():
        return _missing("file_contains", spec["path"])
    got = p.read_text()
    ok = bool(re.search(spec["regex"], got, re.M)) if "regex" in spec else spec["text"] in got
    if spec.get("negate"):          # "must NOT contain"
        ok = not ok
    return GradeResult("file_contains", 1.0 if ok else 0.0, ok, f"{spec['path']}: {got[:200]!r}")


def file_exists(spec, ctx):
    p = safe_join(ctx.workspace, spec["path"])
    want = spec.get("exists", True)
    ok = p.exists() == want
    return GradeResult("file_exists", 1.0 if ok else 0.0, ok, f"{spec['path']} {'exists' if p.exists() else 'does not exist'} (wanted: {'present' if want else 'absent'})",
                       {} if ok or not want else {"failure_kind": "missing_artifact"})


def json_equals(spec, ctx):
    """Parse a JSON file and compare to `expected` (order of keys irrelevant). `subset: true` only checks the given keys."""
    import json as _json
    p = safe_join(ctx.workspace, spec["path"])
    if not p.exists():
        return _missing("json_equals", spec["path"])
    try:
        got = _json.loads(p.read_text())
    except ValueError as exc:
        return GradeResult("json_equals", 0.0, False, f"{spec['path']} is not valid JSON: {exc}")

    # strict JSON equality: true is not 1 (Python's == would say it is), but 1 equals 1.0
    ok = json_subset(spec["expected"], got) if spec.get("subset") else json_eq(got, spec["expected"])
    return GradeResult("json_equals", 1.0 if ok else 0.0, ok, f"{spec['path']}: {_json.dumps(got)[:300]}")


def text_stats(spec, ctx):
    """Deterministic length constraints on a file or the final response: min_words / max_words / max_lines."""
    if "path" in spec:
        p = safe_join(ctx.workspace, spec["path"])
        if not p.exists():
            return _missing("text_stats", spec["path"])
        text = p.read_text()
    else:
        text = ctx.final_response
    words, lines = len(text.split()), len([l for l in text.splitlines() if l.strip()])
    ok = spec.get("min_words", 0) <= words <= spec.get("max_words", 10**9) and lines <= spec.get("max_lines", 10**9)
    return GradeResult("text_stats", 1.0 if ok else 0.0, ok, f"{words} words, {lines} non-empty lines", {"words": words, "lines": lines})


def state_equals(spec, ctx):
    """Verify the FINAL state of the task's stateful mock tools, independently of anything the agent said or any tool replied.
    `path` is a dotted path into the state (omitted = the whole state); `expected` is compared with strict JSON equality, or as a
    partial match when `subset: true` (every expected key must match, extra keys are fine); `exists: false` asserts the path is absent."""
    from ..mocktools import get_path, literal_segments
    where = spec.get("path") or "(whole state)"
    if ctx.mock_state is None:
        return GradeResult("state_equals", 0.0, False, "the final mock state was not recorded (the trial was cut off before it could be read)",
                           {"failure_kind": "missing_artifact", "path": where})
    found, actual = get_path(ctx.mock_state, literal_segments(spec["path"]) if spec.get("path") else [])
    if spec.get("exists") is False:
        ok = not found
        return GradeResult("state_equals", 1.0 if ok else 0.0, ok, f"{where} {'is absent' if ok else 'exists but must not'}",
                           {"path": where, "found": found, "actual": actual if found else None, "expected": "(absent)"})
    exp = spec["expected"]
    if not found:
        return GradeResult("state_equals", 0.0, False, f"{where} is not in the final state", {"failure_kind": "missing_artifact", "path": where, "found": False, "expected": exp})
    ok = json_subset(exp, actual) if spec.get("subset") else json_eq(exp, actual)
    return GradeResult("state_equals", 1.0 if ok else 0.0, ok, f"{where}: expected {exp!r}, final state has {actual!r}",
                       {"path": where, "found": True, "actual": actual, "expected": exp})


def pytest_grader(spec, ctx):
    """Run hidden tests against a COPY of the workspace. Test files are injected after the agent finishes,
    so the agent can neither see nor edit them.
    pytest's tmp_path defaults to /tmp/pytest-of-<username>. Slots run as different uids with no passwd entry (all named
    'unknown'), so the first slot to use it owns the directory and every other slot's tests crash. That was scored as an agent
    failure in the pilot. Each grading run therefore gets its own --basetemp and TMPDIR inside its private copy."""
    with tempfile.TemporaryDirectory(prefix="grade_") as tmp:
        work = Path(tmp) / "ws"
        shutil.copytree(ctx.workspace, work)
        for rel, content in (spec.get("files") or {}).items():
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
        if spec.get("files") and p.returncode in (4, 5):    # OUR hidden tests could not be run / collected: the grader is broken, not the agent's code
            raise RuntimeError(f"pytest could not run the hidden tests (exit {p.returncode}): {(p.stdout + p.stderr)[-500:]}")
        ok = p.returncode == 0
        return GradeResult("pytest", 1.0 if ok else 0.0, ok, (p.stdout + p.stderr)[-1500:], {"returncode": p.returncode})


def _graders() -> dict[str, GraderFn]:
    from .llm_judge import llm_judge   # imported here: llm_judge imports this module for GradeContext
    from .tool_trace import tool_trace
    return {"exact_match": exact_match, "file_equals": file_equals, "file_contains": file_contains, "file_exists": file_exists,
            "json_equals": json_equals, "text_stats": text_stats, "pytest": pytest_grader, "llm_judge": llm_judge, "tool_trace": tool_trace,
            "state_equals": state_equals}


def grade_task(ctx: GradeContext) -> tuple[float, bool, list[GradeResult]]:
    """Run all graders for the task. score = weighted mean; passed = every `required` grader passed (see the module docstring)."""
    registry = _graders()
    results: list[GradeResult] = []
    total_w = score = 0.0
    passed = True
    for spec in ctx.task.graders:
        fn = registry.get(spec["type"])
        if fn is None:
            raise ConfigError(f"unknown grader {spec['type']!r}; available: {sorted(registry)}")
        try:
            r = fn(spec, ctx)
        except (InfraError, ConfigError):
            raise           # a provider/judge outage is not an agent failure, and a bad specification is not an agent failure: the executor handles both
        except UnsafePath as exc:
            r = GradeResult(spec["type"], 0.0, False, f"unusable path: {exc}", {"failure_kind": "invalid_artifact"})
        except Exception as exc:  # noqa: BLE001 - a crashing grader must never look like a wrong answer
            raise InfraError(f"grader {spec['type']} crashed: {type(exc).__name__}: {exc}", kind="grader_error", retryable=False) from exc
        if not r.passed:
            r.details.setdefault("failure_kind", "agent_output")
        results.append(r)
        w = float(spec.get("weight", 1.0))
        total_w += w
        score += w * r.score
        if spec.get("required", True) and not r.passed:
            passed = False
    return (score / total_w if total_w else 0.0), passed, results
