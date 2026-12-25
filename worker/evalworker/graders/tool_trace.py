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

A step is satisfied by a call that has the right tool, matching args and a RECORDED, non-error result (`allow_error: true` accepts a
recorded error result, for tasks about handling failures; it never accepts a missing result). A call that was made but never answered
(the run was cut off, or the harness lost the result) did not complete anything, so it cannot satisfy a step; the failure says so.
Tool SELECTION metrics (precision, recall, argument accuracy) look only at which tools were called with which arguments, so they stay
independent of whether the calls succeeded. Score = share of checks passed (each step and each constraint is one check); the grader
passes only when every check does. The reasoning lists each check, so a failure says exactly what was missing.

Besides pass/fail, every run reports TRAJECTORY METRICS in `details["metrics"]` (see `trajectory_metrics`, and docs/tool-metrics.md for the
denominators). They describe how the agent used tools; they are kept apart from outcome correctness (the other graders) and from
operational efficiency (cost, latency, tokens) and are never combined into one score.
"""
from __future__ import annotations

import json
from typing import Any

from ..errors import ConfigError
from ..jsoneq import json_eq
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
    return all(k in got and json_eq(got[k], v) for k, v in (want or {}).items())     # strict JSON equality: true is not 1


def _step_ok(step: dict[str, Any], call: dict[str, Any]) -> bool:
    """right tool, matching arguments, and a recorded result that is not an error (unless the step allows errors)."""
    return (call["answered"] and call["tool"] == step["tool"] and _args_match(step.get("args", {}), call["args"])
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
            pending = [c for c in near if not c["answered"] and _args_match(st.get("args", {}), c["args"])]
            if pending:
                note = f" (the tool was called {len(pending)}x with these arguments but no result was recorded, so the step did not complete)"
            else:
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


def _lcs(a: list[str], b: list[str]) -> int:
    """Length of the longest common subsequence."""
    prev = [0] * (len(b) + 1)
    for x in a:
        cur = [0]
        for j, y in enumerate(b):
            cur.append(prev[j] + 1 if x == y else max(prev[j + 1], cur[j]))
        prev = cur
    return prev[-1]


def _ratio(num: int, den: int) -> dict[str, int]:
    return {"num": num, "den": den}


def classify_calls(calls: list[dict], matched: set[int], spec: dict[str, Any]) -> list[str]:
    """The class of every call, for display: forbidden, invalid, matched or unnecessary (same priority and meaning as the metrics)."""
    forbid = [{"tool": f} if isinstance(f, str) else f for f in spec.get("forbid", [])]
    out = []
    for i, c in enumerate(calls):
        if any(c["tool"] == f["tool"] and _args_match(f.get("args", {}), c["args"]) for f in forbid):
            out.append("forbidden")
        elif c["invalid"]:
            out.append("invalid")
        else:
            out.append("matched" if i in matched else "unnecessary")
    return out


def trajectory_metrics(traj: dict[str, Any], calls: list[dict], matched: set[int], spec: dict[str, Any]) -> dict[str, Any]:
    """Trajectory-quality metrics of one run against the trajectory that matched best.

    Each metric is {"num": n, "den": d} (a ratio num/den; N/A when den == 0) or None when the metric does not apply to this task.
    "calls" are the in-scope tool calls (scope mock|all). Every call falls into exactly ONE class, in this priority:
    forbidden, then invalid (rejected by the schema), then matched (satisfies a step of the chosen trajectory), else unnecessary.

      selection_precision  distinct tools called that the trajectory expects / distinct tools called          (N/A if nothing was called)
      selection_recall     distinct expected tools that were called / distinct expected tools
      argument_accuracy    argument-constrained steps whose tool was called with matching arguments / such steps whose tool was called
                           (None if no step constrains arguments; N/A if none of those tools was called)
      sequence_compliance  longest common subsequence of expected and actual tool order / expected steps
                           (None for unordered trajectories and for single-step ones: there is no order to follow)
      unnecessary_calls    calls matching no step, not forbidden, not invalid / all calls
      forbidden_calls      calls to a `forbid` entry / all calls                                           (None if the task forbids nothing)
      invalid_calls        calls rejected for schema-invalid arguments / all calls
    """
    steps = traj["steps"]
    expected = {s["tool"] for s in steps}
    called = {c["tool"] for c in calls}
    forbid = [{"tool": f} if isinstance(f, str) else f for f in spec.get("forbid", [])]
    forbidden = {i for i, c in enumerate(calls) if any(c["tool"] == f["tool"] and _args_match(f.get("args", {}), c["args"]) for f in forbid)}
    invalid = {i for i, c in enumerate(calls) if c["invalid"] and i not in forbidden}
    unnecessary = [i for i in range(len(calls)) if i not in forbidden and i not in invalid and i not in matched]

    constrained = [s for s in steps if s.get("args")]
    reached = [s for s in constrained if s["tool"] in called]
    arg_ok = sum(1 for s in reached if any(c["tool"] == s["tool"] and _args_match(s["args"], c["args"]) for c in calls))
    seq_applicable = traj.get("ordered", True) and len(steps) >= 2
    n = len(calls)
    return {
        "trajectory": traj.get("name", "expected"),
        "n_calls": n,
        "selection_precision": _ratio(len(called & expected), len(called)),
        "selection_recall": _ratio(len(called & expected), len(expected)),
        "argument_accuracy": _ratio(arg_ok, len(reached)) if constrained else None,
        "sequence_compliance": _ratio(_lcs([s["tool"] for s in steps], [c["tool"] for c in calls]), len(steps)) if seq_applicable else None,
        "unnecessary_calls": _ratio(len(unnecessary), n),
        "forbidden_calls": _ratio(len(forbidden), n) if forbid else None,
        "invalid_calls": _ratio(len(invalid), n),
    }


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
                       {"trajectory": traj.get("name", "expected"), "checks": checks, "calls": [{**{k: c[k] for k in ("tool", "args", "error", "answered")}, "class": cls} for c, cls in zip(calls, classify_calls(calls, matched, spec))],
                        "metrics": trajectory_metrics(traj, calls, matched, spec)})
