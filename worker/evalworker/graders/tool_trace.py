"""Deterministic grading of HOW the agent used tools: selection, arguments, ordering, unnecessary calls.

Works on the normalized trace (tool_call + tool_result events), so it is harness-independent. Spec:

  - type: tool_trace
    scope: mock                 # mock (default): only the task's mock tools count. all: built-in tools count too.
    trajectories:               # alternative valid trajectories: the best-matching one is used
      - name: lookup-first
        ordered: true           # default: steps must occur in this order (other calls may sit in between)
        steps:
          - {tool: lookup_order, args: {order_id: "A-100"}}      # args: every listed key must be equal (extra args are fine)
          - {tool: issue_refund, args: {order_id: "A-100"}, allow_error: false}
      - name: policy-first
        steps: [...]
    steps: [...]                # shorthand for a single trajectory
    forbid: [cancel_order, {tool: issue_refund, args: {amount: 0}}]   # never allowed
    max_extra_calls: 0          # calls that belong to no step of the matched trajectory (unnecessary calls)
    max_invalid_calls: 1        # calls rejected for schema-invalid arguments

A step is satisfied by a call that has the right tool, matching args and a non-error result (`allow_error: true` accepts an error
result, for tasks about handling failures). Score = share of checks passed (each step and each constraint is one check); the grader
passes only when every check does. The reasoning lists each check, so a failure says exactly what was missing.
"""
from __future__ import annotations

import json
from typing import Any

from ..errors import ConfigError
from ..types import GradeResult


def _calls(events: list[dict[str, Any]], scope: str) -> list[dict[str, Any]]:
    """One record per tool call, in execution order, with its result attached."""
    results = {e.get("tool_call_id"): e for e in events if e.get("kind") == "tool_result"}
    out = []
    for e in events:
        if e.get("kind") != "tool_call":
            continue
        if scope == "mock" and not e.get("mock"):
            continue
        r = results.get(e.get("tool_call_id"))
        try:
            body = json.loads(r["result"]) if r and isinstance(r.get("result"), str) else None
        except ValueError:
            body = None
        out.append({"tool": e.get("tool_name"), "args": e.get("arguments") if isinstance(e.get("arguments"), dict) else {},
                    "error": bool(r and r.get("is_error")), "invalid": isinstance(body, dict) and body.get("error_type") == "invalid_arguments",
                    "answered": r is not None})
    return out


def _args_match(want: dict[str, Any], got: dict[str, Any]) -> bool:
    return all(k in got and got[k] == v for k, v in (want or {}).items())


def _step_ok(step: dict[str, Any], call: dict[str, Any]) -> bool:
    return (call["tool"] == step["tool"] and _args_match(step.get("args", {}), call["args"])
            and (step.get("allow_error", False) or not call["error"]))


def _match_ordered(steps: list[dict], calls: list[dict]) -> list[int | None]:
    """Greedy earliest match of the steps as a subsequence of the calls (optimal for subsequence matching)."""
    used: list[int | None] = []
    pos = 0
    for st in steps:
        hit = next((i for i in range(pos, len(calls)) if _step_ok(st, calls[i])), None)
        used.append(hit)
        if hit is not None:
            pos = hit + 1
    return used


def _match_unordered(steps: list[dict], calls: list[dict]) -> list[int | None]:
    """Each step to a distinct call (bipartite matching, so overlapping argument constraints cannot starve each other)."""
    owner: dict[int, int] = {}

    def try_step(si: int, seen: set[int]) -> bool:
        for ci, c in enumerate(calls):
            if ci in seen or not _step_ok(steps[si], c):
                continue
            seen.add(ci)
            if ci not in owner or try_step(owner[ci], seen):
                owner[ci] = si
                return True
        return False

    for si in range(len(steps)):
        try_step(si, set())
    by_step = {si: ci for ci, si in owner.items()}
    return [by_step.get(si) for si in range(len(steps))]


def _label(step: dict[str, Any]) -> str:
    a = step.get("args")
    return f"{step['tool']}({json.dumps(a, sort_keys=True) if a else ''})"


def _evaluate(traj: dict[str, Any], calls: list[dict], spec: dict[str, Any]) -> tuple[list[dict[str, Any]], set[int]]:
    steps = traj["steps"]
    ordered = traj.get("ordered", True)
    used = (_match_ordered if ordered else _match_unordered)(steps, calls)
    checks: list[dict[str, Any]] = []
    for st, u in zip(steps, used):
        note = ""
        if u is None and ordered and _match_unordered([st], calls)[0] is not None:
            note = " (called, but out of the required order)"
        elif u is None:
            near = [c for c in calls if c["tool"] == st["tool"]]
            note = f" (the tool was called {len(near)}x, but never with these arguments / a successful result)" if near else " (the tool was never called)"
        checks.append({"check": f"step {_label(st)}", "ok": u is not None, "detail": "" if u is not None else "missing" + note})
    matched = {u for u in used if u is not None}
    for f in spec.get("forbid", []):
        f = {"tool": f} if isinstance(f, str) else f
        hits = [c for c in calls if c["tool"] == f["tool"] and _args_match(f.get("args", {}), c["args"])]
        checks.append({"check": f"never {_label(f)}", "ok": not hits, "detail": f"called {len(hits)}x" if hits else ""})
    if "max_extra_calls" in spec:
        extra = len(calls) - len(matched)
        checks.append({"check": f"at most {spec['max_extra_calls']} unnecessary call(s)", "ok": extra <= spec["max_extra_calls"], "detail": f"{extra} outside the matched trajectory"})
    if "max_invalid_calls" in spec:
        bad = sum(1 for c in calls if c["invalid"])
        checks.append({"check": f"at most {spec['max_invalid_calls']} call(s) with invalid arguments", "ok": bad <= spec["max_invalid_calls"], "detail": f"{bad} rejected by the schema"})
    return checks, matched


def trajectories_of(spec: dict[str, Any]) -> list[dict[str, Any]]:
    if "trajectories" in spec and "steps" in spec:
        raise ConfigError("tool_trace: give `trajectories` or `steps`, not both")
    trajs = spec.get("trajectories") or ([{"name": "expected", "steps": spec["steps"]}] if "steps" in spec else [])
    if not trajs:
        raise ConfigError("tool_trace: needs `steps` or `trajectories`")
    for t in trajs:
        if not t.get("steps") or not all(isinstance(s, dict) and isinstance(s.get("tool"), str) for s in t["steps"]):
            raise ConfigError("tool_trace: every trajectory needs `steps`, each with a `tool` name")
    return trajs


def referenced_tools(spec: dict[str, Any]) -> set[str]:
    names = {s["tool"] for t in trajectories_of(spec) for s in t["steps"]}
    names |= {(f if isinstance(f, str) else f["tool"]) for f in spec.get("forbid", [])}
    return names


def tool_trace(spec: dict[str, Any], ctx) -> GradeResult:
    scope = spec.get("scope", "mock")
    if scope not in ("mock", "all"):
        raise ConfigError("tool_trace: scope must be mock or all")
    calls = _calls(ctx.events, scope)
    best = None
    for traj in trajectories_of(spec):
        checks, matched = _evaluate(traj, calls, spec)
        score = sum(c["ok"] for c in checks) / len(checks)
        key = (all(c["ok"] for c in checks), score)
        if best is None or key > best[0]:
            best = (key, traj, checks, matched)
    (ok, score), traj, checks, matched = best
    lines = [f"{'ok  ' if c['ok'] else 'FAIL'} {c['check']}" + (f": {c['detail']}" if c["detail"] else "") for c in checks]
    head = f"trajectory '{traj.get('name', 'expected')}'; {len(calls)} call(s): " + (", ".join(c["tool"] for c in calls) or "none")
    return GradeResult("tool_trace", score, ok, head + "\n" + "\n".join(lines),
                       {"trajectory": traj.get("name", "expected"), "checks": checks, "calls": [{k: c[k] for k in ("tool", "args", "error")} for c in calls]})
