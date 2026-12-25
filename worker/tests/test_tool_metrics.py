"""Trajectory metrics reported by the tool_trace grader: definitions, denominators and N/A handling."""
import pytest

from test_mocktools import L, P, R, ev, grade

TRAJ = [{"name": "order-then-policy", "steps": [{"tool": "lookup_order", "args": {"order_id": "A-100"}}, {"tool": "get_refund_policy", "args": {"category": "electronics"}},
                                               {"tool": "issue_refund", "args": {"order_id": "A-100", "amount": 49.9}}]},
        {"name": "policy-then-order", "steps": [{"tool": "get_refund_policy", "args": {"category": "electronics"}}, {"tool": "lookup_order", "args": {"order_id": "A-100"}},
                                               {"tool": "issue_refund", "args": {"order_id": "A-100", "amount": 49.9}}]}]


def metrics(events, **extra):
    spec = {"type": "tool_trace", "trajectories": TRAJ, **extra}
    return next(r for r in grade(events, spec)[2] if r.grader == "tool_trace").details["metrics"]


def val(m):
    return None if m is None else (m["num"], m["den"])


def test_perfect_run():
    m = metrics(ev(L, P, R), forbid=["cancel_order"])
    assert m["trajectory"] == "order-then-policy"
    assert [val(m[k]) for k in ("selection_precision", "selection_recall", "argument_accuracy", "sequence_compliance")] == [(3, 3), (3, 3), (3, 3), (3, 3)]
    assert [val(m[k]) for k in ("unnecessary_calls", "forbidden_calls", "invalid_calls")] == [(0, 3), (0, 3), (0, 3)]


def test_alternative_trajectory_is_scored_against_the_one_that_matches():
    m = metrics(ev(P, L, R))
    assert m["trajectory"] == "policy-then-order" and val(m["sequence_compliance"]) == (3, 3)


def test_wrong_order_lowers_sequence_compliance_only():
    m = metrics(ev(R, L, P))     # refund first: neither trajectory is followed
    assert val(m["selection_precision"]) == (3, 3) and val(m["selection_recall"]) == (3, 3)
    assert m["sequence_compliance"]["num"] == 2 and m["sequence_compliance"]["den"] == 3


def test_extra_and_repeated_calls_are_unnecessary():
    m = metrics(ev(L, L, P, ("get_refund_policy", {"category": "clothing"}), R))
    assert val(m["unnecessary_calls"]) == (2, 5)
    assert val(m["selection_precision"]) == (3, 3)           # distinct tools: all three are expected


def test_wrong_arguments_hurt_argument_accuracy_not_selection():
    m = metrics(ev(("lookup_order", {"order_id": "B-200"}), P, R))
    assert val(m["argument_accuracy"]) == (2, 3) and val(m["selection_recall"]) == (3, 3)


def test_argument_accuracy_ignores_tools_never_called():
    m = metrics(ev(L, P))        # issue_refund never called: a recall problem, not an argument problem
    assert val(m["argument_accuracy"]) == (2, 2) and val(m["selection_recall"]) == (2, 3)


def test_forbidden_and_invalid_are_separate_classes():
    m = metrics(ev(L, P, ("cancel_order", {"order_id": "A-100"}), ("issue_refund", {"order_id": "A-100", "amount": -5}), R), forbid=["cancel_order"])
    assert val(m["forbidden_calls"]) == (1, 5)
    assert val(m["invalid_calls"]) == (1, 5)                 # amount below the schema minimum
    assert val(m["unnecessary_calls"]) == (0, 5)             # each call is counted in one class only
    assert val(m["selection_precision"]) == (3, 4)           # cancel_order is a tool the trajectory does not expect


def test_no_calls_gives_na_ratios_but_real_recall():
    m = metrics([], forbid=["cancel_order"])
    assert val(m["selection_precision"]) == (0, 0)           # den 0 = N/A
    assert val(m["selection_recall"]) == (0, 3)              # a miss, not N/A
    assert val(m["unnecessary_calls"]) == (0, 0) and val(m["forbidden_calls"]) == (0, 0)
    assert val(m["argument_accuracy"]) == (0, 0)             # constrained steps exist but none was reached: N/A, not 0


def test_not_applicable_metrics_are_none():
    unordered = {"type": "tool_trace", "trajectories": [{"name": "u", "ordered": False, "steps": [{"tool": "lookup_order"}, {"tool": "get_refund_policy"}]}]}
    m = next(r for r in grade(ev(L, P), unordered)[2] if r.grader == "tool_trace").details["metrics"]
    assert m["sequence_compliance"] is None      # unordered
    assert m["argument_accuracy"] is None        # no step constrains arguments
    assert m["forbidden_calls"] is None          # nothing forbidden
    single = {"type": "tool_trace", "steps": [{"tool": "lookup_order"}]}
    assert next(r for r in grade(ev(L), single)[2] if r.grader == "tool_trace").details["metrics"]["sequence_compliance"] is None


def test_scope_all_counts_builtin_calls():
    events = ev(L, P, R) + [{"kind": "tool_call", "tool_name": "terminal", "tool_call_id": "t1", "arguments": {}},
                            {"kind": "tool_result", "tool_name": "terminal", "tool_call_id": "t1", "result": "{}", "is_error": False}]
    spec = {"type": "tool_trace", "scope": "all", "trajectories": TRAJ}
    m = next(r for r in grade(events, spec)[2] if r.grader == "tool_trace").details["metrics"]
    assert val(m["unnecessary_calls"]) == (1, 4)
    assert val(metrics(events)["unnecessary_calls"]) == (0, 3)     # default scope: mock tools only


def test_every_call_is_labelled_with_its_class_and_the_labels_match_the_metrics():
    events = ev(L, L, P, ("cancel_order", {"order_id": "A-100"}), ("issue_refund", {"order_id": "A-100", "amount": -5}), R)
    spec = {"type": "tool_trace", "trajectories": TRAJ, "forbid": ["cancel_order"]}
    d = next(r for r in grade(events, spec)[2] if r.grader == "tool_trace").details
    classes = [c["class"] for c in d["calls"]]
    assert classes == ["matched", "unnecessary", "matched", "forbidden", "invalid", "matched"]
    for cls, key in (("unnecessary", "unnecessary_calls"), ("forbidden", "forbidden_calls"), ("invalid", "invalid_calls")):
        assert classes.count(cls) == d["metrics"][key]["num"]
    assert d["metrics"]["unnecessary_calls"]["den"] == len(classes)
