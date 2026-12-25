"""Grader correctness: strict JSON comparison, grader-spec validation, tool_trace and unanswered calls, and how grader problems are
classified (agent failure vs configuration error vs evaluation infrastructure error). Zero spend."""
import json
import os

import pytest

from conftest import SECRET, make_config, make_task
from evalworker.errors import ConfigError, InfraError
from evalworker.executor import execute_trial as _execute_trial
from evalworker.graders import GradeContext, grade_task
from evalworker.graders.tool_trace import tool_trace
from evalworker.graders.validation import graders_problems
from evalworker.jsoneq import json_eq, json_subset
from evalworker.mocktools import validate_task
from evalworker.types import TaskSpec

AGENT_UID = 20000 if os.geteuid() == 0 else None


def execute_trial(*a, **k):
    k.setdefault("uid", AGENT_UID)
    return _execute_trial(*a, **k)


@pytest.fixture(autouse=True)
def _secret(monkeypatch):
    monkeypatch.setenv("OPENROUTER_API_KEY", SECRET)


def ctx(tmp_path, graders, final="", events=None, **task):
    t = TaskSpec.from_dict({"id": "t", "prompt": "p", "graders": graders, **task})
    return GradeContext(task=t, workspace=tmp_path, final_response=final, events=events or [])


# ---------------------------------------------------------------- strict JSON
@pytest.mark.parametrize("a,b,eq", [
    (True, 1, False), (1, True, False), (False, 0, False), (0.0, False, False), (None, 0, False), ("1", 1, False), ([], {}, False),
    (1, 1.0, True), (2.5, 2.5, True), (True, True, True), ({"a": [1, {"b": 2}]}, {"a": [1.0, {"b": 2}]}, True),
    ({"ok": True}, {"ok": 1}, False), ([True], [1], False), ({"a": 1}, {"a": 1, "b": 2}, False), ("x", "x", True),
])
def test_json_eq_does_not_confuse_booleans_and_numbers(a, b, eq):
    assert json_eq(a, b) is eq and json_eq(b, a) is eq


def test_json_subset_is_partial_for_objects_and_strict_for_leaves():
    assert json_subset({"a": {"b": 1}}, {"a": {"b": 1.0, "c": 2}, "d": 3})
    assert not json_subset({"a": True}, {"a": 1}) and not json_subset({"a": [1]}, {"a": [1, 2]})


def test_json_equals_grader_is_strict(tmp_path):
    (tmp_path / "o.json").write_text('{"ok": true, "n": 2}')
    assert grade_task(ctx(tmp_path, [{"type": "json_equals", "path": "o.json", "expected": {"ok": True, "n": 2.0}}]))[1]
    assert not grade_task(ctx(tmp_path, [{"type": "json_equals", "path": "o.json", "expected": {"ok": 1, "n": 2}}]))[1]
    assert not grade_task(ctx(tmp_path, [{"type": "json_equals", "path": "o.json", "expected": {"ok": 1}, "subset": True}]))[1]
    assert grade_task(ctx(tmp_path, [{"type": "json_equals", "path": "o.json", "expected": {"ok": True}, "subset": True}]))[1]


# ---------------------------------------------------------------- tool_trace: unanswered calls
def call(i, tool, args=None, answer="ok", error=False):
    ev = [{"kind": "tool_call", "tool_name": tool, "tool_call_id": f"c{i}", "arguments": args or {}, "mock": True}]
    if answer is not None:
        ev.append({"kind": "tool_result", "tool_name": tool, "tool_call_id": f"c{i}", "result": json.dumps(answer), "is_error": error, "mock": True})
    return ev


SPEC = {"type": "tool_trace", "steps": [{"tool": "lookup", "args": {"id": "A"}}]}


def trace(events, spec=SPEC):
    r = tool_trace(spec, type("C", (), {"events": events})())
    return r


def test_answered_call_satisfies_the_step():
    assert trace(call(0, "lookup", {"id": "A"})).passed


def test_call_without_a_result_does_not_satisfy_the_step_and_the_failure_says_why():
    r = trace(call(0, "lookup", {"id": "A"}, answer=None))
    assert not r.passed and "no result was recorded" in r.reasoning
    assert r.details["calls"][0]["answered"] is False


def test_selection_metrics_stay_independent_of_execution_success():
    m = trace(call(0, "lookup", {"id": "A"}, answer=None)).details["metrics"]
    assert (m["selection_precision"], m["selection_recall"]) == ({"num": 1, "den": 1}, {"num": 1, "den": 1})     # right tool was chosen
    assert m["argument_accuracy"] == {"num": 1, "den": 1}                                                          # with the right arguments


def test_error_result_fails_unless_errors_are_allowed():
    ev = call(0, "lookup", {"id": "A"}, answer={"error": "boom"}, error=True)
    assert not trace(ev).passed
    allow = {"type": "tool_trace", "steps": [{"tool": "lookup", "args": {"id": "A"}, "allow_error": True}]}
    assert trace(ev, allow).passed


def test_allow_error_never_accepts_a_missing_result():
    allow = {"type": "tool_trace", "steps": [{"tool": "lookup", "args": {"id": "A"}, "allow_error": True}]}
    r = trace(call(0, "lookup", {"id": "A"}, answer=None), allow)
    assert not r.passed and "no result was recorded" in r.reasoning


def test_a_later_answered_call_can_still_satisfy_the_step_after_an_unanswered_one():
    assert trace(call(0, "lookup", {"id": "A"}, answer=None) + call(1, "lookup", {"id": "A"})).passed


def test_allowed_error_handling_trajectory():
    spec = {"type": "tool_trace", "steps": [{"tool": "lookup", "args": {"id": "X"}, "allow_error": True}, {"tool": "lookup", "args": {"id": "A"}}]}
    ev = call(0, "lookup", {"id": "X"}, answer={"error": "nf"}, error=True) + call(1, "lookup", {"id": "A"})
    assert trace(ev, spec).passed


def test_trace_arguments_are_compared_strictly():
    spec = {"type": "tool_trace", "steps": [{"tool": "t", "args": {"flag": True}}]}
    assert trace(call(0, "t", {"flag": True}), spec).passed
    assert not trace(call(0, "t", {"flag": 1}), spec).passed


def test_forbid_is_strict_too():
    spec = {"type": "tool_trace", "steps": [{"tool": "t"}], "forbid": [{"tool": "t", "args": {"n": 0}}]}
    assert trace(call(0, "t", {"n": False}), spec).passed          # False is not 0: not the forbidden call
    assert not trace(call(0, "t", {"n": 0.0}), spec).passed


# ---------------------------------------------------------------- grader-spec validation
GOOD = [
    {"type": "exact_match", "expected": "42"}, {"type": "exact_match", "expected": 42, "weight": 2.5, "required": False},
    {"type": "file_equals", "path": "a.txt", "expected": "x"}, {"type": "file_contains", "path": "a.txt", "regex": r"^\d+$"},
    {"type": "file_contains", "path": "a.txt", "text": "x", "negate": True}, {"type": "file_exists", "path": "a/b.txt", "exists": False},
    {"type": "json_equals", "path": "o.json", "expected": {"a": 1}, "subset": True}, {"type": "text_stats", "max_words": 5},
    {"type": "text_stats", "path": "a.md", "min_words": 1, "max_words": 9, "max_lines": 3},
    {"type": "pytest", "files": {"tests/test_x.py": "def test_a():\n    assert 1\n"}, "args": ["-k", "a"], "timeout_s": 30}, {"type": "pytest", "files": {}},
    {"type": "tool_trace", "steps": [{"tool": "a", "args": {"x": 1}, "allow_error": True}], "forbid": ["b", {"tool": "c", "args": {"y": 2}}], "max_extra_calls": 0},
    {"type": "state_equals", "path": "a.b-1", "expected": [1, 2]}, {"type": "state_equals", "path": "a", "exists": False},
]


@pytest.mark.parametrize("g", GOOD, ids=lambda g: g["type"])
def test_valid_specs_pass_validation(g):
    assert graders_problems([g, {"type": "exact_match", "expected": "k"}]) == []


BAD = [
    ({"type": "nonsense"}, "unknown grader type"), ({"expected": "x"}, "unknown grader type"), ("exact_match", "must be an object"),
    ({"type": "exact_match"}, "`expected` is required"), ({"type": "exact_match", "expected": ["a"]}, "string or number"),
    ({"type": "exact_match", "expected": True}, "string or number"), ({"type": "exact_match", "expected": "x", "expectd": 1}, "unknown key"),
    ({"type": "file_equals", "expected": "x"}, "`path` is required"), ({"type": "file_equals", "path": "/etc/passwd", "expected": "x"}, "relative path"),
    ({"type": "file_equals", "path": "../x", "expected": "x"}, "relative path"), ({"type": "file_equals", "path": "~/x", "expected": "x"}, "relative path"),
    ({"type": "file_equals", "path": "", "expected": "x"}, "non-empty"), ({"type": "file_equals", "path": 5, "expected": "x"}, "non-empty"),
    ({"type": "file_contains", "path": "a"}, "exactly one of `regex` or `text`"), ({"type": "file_contains", "path": "a", "regex": "(", "text": "x"}, "exactly one"),
    ({"type": "file_contains", "path": "a", "regex": "("}, "valid regular expression"), ({"type": "file_contains", "path": "a", "regex": 3}, "must be a string"),
    ({"type": "file_contains", "path": "a", "regex": "x", "negate": "yes"}, "true or false"), ({"type": "file_exists", "path": "a", "exists": 1}, "true or false"),
    ({"type": "json_equals", "path": "a"}, "`expected` is required"), ({"type": "json_equals", "path": "a", "expected": 1, "subset": True}, "needs an object"),
    ({"type": "text_stats"}, "at least one of"), ({"type": "text_stats", "max_words": -1}, "non-negative integer"),
    ({"type": "text_stats", "min_words": 9, "max_words": 2}, "larger than"), ({"type": "text_stats", "max_words": True}, "non-negative integer"),
    ({"type": "pytest", "files": []}, "must be an object"), ({"type": "pytest", "files": {"t.py": "x = 1"}}, "defines a test function"),
    ({"type": "pytest", "files": {"../t.py": "def test_a(): pass"}}, "relative path"), ({"type": "pytest", "files": {"t.py": "def test_a(): pass"}, "timeout_s": 0}, "positive"),
    ({"type": "pytest", "files": {"t.py": "def test_a(): pass"}, "args": "-x"}, "list of strings"),
    ({"type": "exact_match", "expected": "x", "weight": 0}, "positive, finite"), ({"type": "exact_match", "expected": "x", "weight": -1}, "positive, finite"),
    ({"type": "exact_match", "expected": "x", "weight": float("inf")}, "positive, finite"), ({"type": "exact_match", "expected": "x", "weight": float("nan")}, "positive, finite"),
    ({"type": "exact_match", "expected": "x", "weight": True}, "positive, finite"), ({"type": "exact_match", "expected": "x", "weight": "2"}, "positive, finite"),
    ({"type": "exact_match", "expected": "x", "required": "true"}, "true or false"), ({"type": "exact_match", "expected": "x", "required": 1}, "true or false"),
    ({"type": "tool_trace"}, "exactly one of `steps` or `trajectories`"), ({"type": "tool_trace", "steps": []}, "non-empty"),
    ({"type": "tool_trace", "steps": [{"args": {}}]}, "needs a `tool` name"), ({"type": "tool_trace", "steps": [{"tool": "a", "allow_error": "x"}]}, "true or false"),
    ({"type": "tool_trace", "steps": [{"tool": "a"}], "scope": "some"}, "scope"), ({"type": "tool_trace", "steps": [{"tool": "a"}], "max_extra_calls": -1}, "non-negative"),
    ({"type": "tool_trace", "steps": [{"tool": "a"}], "forbid": [3]}, "forbid"), ({"type": "tool_trace", "steps": [{"tool": "a"}], "trajectories": [{"steps": [{"tool": "a"}]}]}, "exactly one"),
    ({"type": "state_equals", "path": "a"}, "`expected` is required"), ({"type": "state_equals", "path": "a..b", "expected": 1}, "dotted state path"),
    ({"type": "state_equals", "exists": False}, "needs a `path`"), ({"type": "state_equals", "path": "a", "exists": False, "expected": 1}, "takes no `expected`"),
    ({"type": "state_equals", "path": "a", "expected": 1, "subset": True}, "needs an object"),
]


@pytest.mark.parametrize("g,fragment", BAD, ids=[f"{i}" for i in range(len(BAD))])
def test_invalid_specs_are_rejected_with_a_reason(g, fragment):
    problems = graders_problems([g, {"type": "exact_match", "expected": "k"}])
    assert any(fragment in p for p in problems), problems


def test_a_task_needs_a_required_grader_and_at_most_one_tool_trace():
    opt = {"type": "exact_match", "expected": "x", "required": False}
    assert any("at least one grader must be required" in p for p in graders_problems([opt]))
    assert graders_problems([opt, {"type": "exact_match", "expected": "x"}]) == []
    tt = {"type": "tool_trace", "steps": [{"tool": "a"}]}
    assert any("at most one tool_trace" in p for p in graders_problems([tt, tt, {"type": "exact_match", "expected": "x"}]))
    assert graders_problems([]) and graders_problems("x")


def test_validate_task_rejects_a_bad_grader_before_anything_runs():
    with pytest.raises(ConfigError, match="regular expression"):
        validate_task(TaskSpec.from_dict({"id": "t", "prompt": "p", "graders": [{"type": "file_contains", "path": "a", "regex": "("}]}))


# ---------------------------------------------------------------- classification of grader problems
def test_wrong_output_and_missing_artifact_are_agent_failures(tmp_path):
    (tmp_path / "a.txt").write_text("nope")
    _, passed, rs = grade_task(ctx(tmp_path, [{"type": "file_equals", "path": "a.txt", "expected": "yes"}, {"type": "file_equals", "path": "b.txt", "expected": "yes"},
                                             {"type": "exact_match", "expected": "z"}, {"type": "file_exists", "path": "c.txt"}]))
    assert not passed and [r.details["failure_kind"] for r in rs] == ["agent_output", "missing_artifact", "agent_output", "missing_artifact"]


def test_a_passing_grader_has_no_failure_kind(tmp_path):
    (tmp_path / "a.txt").write_text("yes")
    assert "failure_kind" not in grade_task(ctx(tmp_path, [{"type": "file_equals", "path": "a.txt", "expected": "yes"}]))[2][0].details


def test_an_invalid_grader_is_a_config_error_and_never_runs_the_agent(llm_factory, catalog):
    llm = llm_factory([{"text": "hi"}])
    o = execute_trial(make_task(graders=[{"type": "file_contains", "path": "a.txt", "regex": "("}]), make_config("minimal"), catalog)
    assert o.status == "error" and o.error_class == "config" and "regular expression" in o.error_message
    assert llm.requests == []                                       # nothing was spent on the agent


def test_a_grader_that_crashes_is_an_evaluation_error_not_a_wrong_answer(llm_factory, catalog, monkeypatch):
    from evalworker import graders as G

    def boom(spec, c):
        raise KeyError("grader bug")
    monkeypatch.setattr(G, "file_equals", boom)
    llm_factory([{"tool": "write_file", "args": {"path": "answer.txt", "content": "42"}}, {"text": "done"}])
    o = execute_trial(make_task(), make_config("minimal"), catalog)
    assert o.status == "error" and o.error_class == "grader_error" and o.passed is None and o.score is None
    assert "KeyError" in o.error_message


def test_a_missing_file_is_a_scored_agent_failure_with_its_evidence(llm_factory, catalog):
    llm_factory([{"text": "done"}])
    o = execute_trial(make_task(), make_config("minimal"), catalog)
    assert o.status == "done" and o.passed is False
    assert o.grader_results[0]["details"]["failure_kind"] == "missing_artifact" and "answer.txt does not exist" in o.grader_results[0]["reasoning"]


def test_unsafe_path_made_by_the_agent_is_an_agent_failure(tmp_path):
    (tmp_path / "link").symlink_to("/etc")
    _, passed, rs = grade_task(ctx(tmp_path, [{"type": "file_equals", "path": "link/hostname", "expected": "x"}]))
    assert not passed and rs[0].details["failure_kind"] == "invalid_artifact"


# ---------------------------------------------------------------- what "success" means
def test_success_is_the_required_graders_and_how_the_run_ended_is_reported_separately(llm_factory, catalog):
    """A run stopped by the step limit is graded on what it produced: here the file was written before the limit hit, so it passes,
    and `outcome` still says step_limit. (Normally a stopped run fails because its work is unfinished.)"""
    llm_factory([{"tool": "write_file", "args": {"path": "answer.txt", "content": "42"}}])        # never stops calling tools
    o = execute_trial(make_task(limits={"max_steps": 2, "timeout_s": 60}), make_config("minimal"), catalog)
    assert o.status == "done" and o.outcome == "step_limit" and o.passed is True


def test_optional_graders_do_not_decide_success(tmp_path):
    g = [{"type": "exact_match", "expected": "a"}, {"type": "exact_match", "expected": "zzz", "required": False}]
    score, passed, _ = grade_task(ctx(tmp_path, g, final="a"))
    assert passed and score == pytest.approx(0.5)
    assert not grade_task(ctx(tmp_path, [{"type": "exact_match", "expected": "zzz"}, {"type": "exact_match", "expected": "a", "required": False}], final="a"))[1]
