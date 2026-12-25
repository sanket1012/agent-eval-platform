"""Stateful mock tools and the state_equals grader.

Units: the toolbox (initial state, effects, reads, conditions, atomicity, key safety, isolation) and the grader.
End to end (scripted fake model, zero spend, every harness): the OUTCOME of a state-changing task comes from the real final state,
so an agent's claim, or a successful-looking tool reply, cannot pass it; state is fresh per trial and per retry and persists across phases.
"""
import importlib.util
import json
import os
import re

import pytest

from conftest import SECRET, make_config, make_task
from evalworker.errors import ConfigError
from evalworker.executor import execute_trial as _execute_trial
from evalworker.graders import GradeContext, grade_task
from evalworker.mocktools import MockToolbox, validate_task
from evalworker.types import TaskSpec

AGENT_UID = 20000 if os.geteuid() == 0 else None
HAS_HERMES = importlib.util.find_spec("run_agent") is not None
HAS_AGENTS_SDK = importlib.util.find_spec("agents") is not None
HARNESSES = ["minimal", pytest.param("hermes", marks=pytest.mark.skipif(not HAS_HERMES, reason="needs Hermes image")),
             pytest.param("openai-agents", marks=pytest.mark.skipif(not HAS_AGENTS_SDK, reason="needs the openai-agents package"))]


def execute_trial(*a, **k):
    k.setdefault("uid", AGENT_UID)
    return _execute_trial(*a, **k)


@pytest.fixture(autouse=True)
def _secret(monkeypatch):
    monkeypatch.setenv("OPENROUTER_API_KEY", SECRET)


ORDER_ID = {"type": "object", "properties": {"order_id": {"type": "string", "pattern": "^ORD-[0-9]+$"}}, "required": ["order_id"], "additionalProperties": False}
TOOLS = [
    {"name": "lookup_order", "description": "Look an order up.", "parameters": ORDER_ID, "responses": [
        {"if_state": [{"path": "orders.{order_id}", "exists": True}], "returns": {"order_id": {"$arg": "order_id"}, "status": {"$state": "orders.{order_id}.status"}}},
        {"error": "order not found"}]},
    {"name": "cancel_order", "description": "Cancel an order.", "parameters": ORDER_ID, "responses": [
        {"if_state": [{"path": "orders.{order_id}.status", "equals": "confirmed"}], "effects": [{"set": "orders.{order_id}.status", "to": "cancelled"}],
         "returns": {"order_id": {"$arg": "order_id"}, "status": "cancelled"}},
        {"if_state": [{"path": "orders.{order_id}.status", "equals": "cancelled"}], "error": "order is already cancelled"},
        {"error": "order not found"}]},
]
STATE = {"orders": {"ORD-101": {"status": "confirmed"}, "ORD-102": {"status": "shipped"}}}


def box(**kw) -> MockToolbox:
    return MockToolbox(kw.get("tools", TOOLS), kw.get("state", STATE))


def result(b, name, **args):
    return json.loads(b.call(name, args))


# ---------------------------------------------------------------- the toolbox
def test_effects_change_state_and_later_calls_read_it():
    b = box()
    assert result(b, "lookup_order", order_id="ORD-101") == {"order_id": "ORD-101", "status": "confirmed"}
    assert result(b, "cancel_order", order_id="ORD-101") == {"order_id": "ORD-101", "status": "cancelled"}
    assert result(b, "lookup_order", order_id="ORD-101")["status"] == "cancelled"          # the read sees the write
    assert b.snapshot()["orders"]["ORD-101"]["status"] == "cancelled"
    assert b.snapshot()["orders"]["ORD-102"] == {"status": "shipped"}                      # nothing else moved


def test_a_repeated_state_change_is_refused_and_changes_nothing():
    b = box()
    result(b, "cancel_order", order_id="ORD-101")
    before = b.snapshot()
    assert result(b, "cancel_order", order_id="ORD-101") == {"error": "order is already cancelled"}
    assert b.snapshot() == before


def test_error_responses_never_change_state():
    b = box()
    assert result(b, "cancel_order", order_id="ORD-102") == {"error": "order not found"}    # shipped: falls to the last response
    assert result(b, "cancel_order", order_id="ORD-999") == {"error": "order not found"}
    assert b.snapshot() == STATE


def test_snapshot_is_a_copy_and_initial_state_is_not_shared():
    b = box()
    b.snapshot()["orders"]["ORD-101"]["status"] = "hacked"
    assert b.snapshot() == STATE
    STATE["orders"]["ORD-102"]["status"]                                                   # the module-level dict was not aliased either
    b2 = MockToolbox(TOOLS, STATE)
    result(b2, "cancel_order", order_id="ORD-101")
    assert STATE["orders"]["ORD-101"]["status"] == "confirmed"


def test_two_toolboxes_are_independent():
    a, b = box(), box()
    result(a, "cancel_order", order_id="ORD-101")
    assert result(b, "lookup_order", order_id="ORD-101")["status"] == "confirmed"


def test_an_argument_can_pick_a_key_but_never_walk_the_path():
    b = box()
    assert result(b, "lookup_order", order_id="ORD-101")["status"] == "confirmed"
    loose = [{**TOOLS[1], "parameters": {"type": "object", "properties": {"order_id": {"type": "string"}}, "required": ["order_id"]}}]
    b = MockToolbox(loose, STATE)
    for evil in ("ORD-101.status", "x.y", "", "../x", "ORD-101 "):
        assert result(b, "cancel_order", order_id=evil) == {"error": "order not found"}      # falls through, never writes
    assert b.snapshot() == STATE


def test_all_effects_of_a_call_apply_together_or_not_at_all():
    tools = [{"name": "bump", "description": "d", "parameters": {"type": "object", "properties": {}}, "responses": [
        {"effects": [{"set": "a", "to": 1}, {"increment": "name"}], "returns": "ok"}]}]
    b = MockToolbox(tools, {"name": "text"})
    assert "state_error" in b.call("bump", {})
    assert b.snapshot() == {"name": "text"}                                                # `a` was not half-written


def test_effect_kinds():
    tools = [{"name": "act", "description": "d", "parameters": {"type": "object", "properties": {"n": {"type": "integer"}, "v": {"type": "string"}}, "required": ["n", "v"]},
              "responses": [{"effects": [{"increment": "count", "by": 2}, {"append": "log", "value": {"$arg": "v"}}, {"set": "deep.er.key", "to": {"$arg": "n"}}, {"delete": "gone"}],
                             "returns": {"count": {"$state": "count"}}}]}]
    b = MockToolbox(tools, {"count": 1, "gone": True})
    assert result(b, "act", n=7, v="x") == {"count": 3}
    result(b, "act", n=8, v="y")
    assert b.snapshot() == {"count": 5, "log": ["x", "y"], "deep": {"er": {"key": 8}}}


def test_when_matching_is_strict_about_json_types():
    tools = [{"name": "flag", "description": "d", "parameters": {"type": "object", "properties": {"on": {}}}, "responses": [
        {"when": {"on": True}, "returns": "bool"}, {"when": {"on": 1}, "returns": "number"}, {"error": "neither"}]}]
    b = MockToolbox(tools)
    assert json.loads(b.call("flag", {"on": 1})) == "number" and json.loads(b.call("flag", {"on": True})) == "bool"
    assert json.loads(b.call("flag", {"on": 1.0})) == "number"                             # ordinary numeric equality is kept


def test_stateless_tools_are_unchanged():
    tools = [{"name": "t", "description": "d", "responses": [{"returns": {"a": 1}}]}]
    b = MockToolbox(tools)
    assert not b.stateful and json.loads(b.call("t", {})) == {"a": 1}


@pytest.mark.parametrize("bad,fragment", [
    ({"if_state": [{"path": "a"}], "returns": 1}, "exactly one of `equals` or `exists`"),
    ({"effects": [{"set": "a"}], "returns": 1}, "needs `to`"),
    ({"effects": [{"set": "a", "to": 1, "x": 2}], "returns": 1}, "unknown key"),
    ({"effects": [{"set": "a", "to": 1}], "error": "no"}, "cannot have effects"),
    ({"effects": [{"set": "a..b", "to": 1}], "returns": 1}, "bad path segment"),
    ({"effects": [{"set": "{nope}.a", "to": 1}], "returns": 1}, "not a parameter"),
    ({"returns": {"$arg": "nope"}}, "$arg must name a parameter"),
    ({"returns": 1, "surprise": True}, "unknown key"),
    ({"effects": [{"increment": "a", "by": True}], "returns": 1}, "must be a number"),
])
def test_bad_stateful_definitions_are_rejected(bad, fragment):
    with pytest.raises(ConfigError, match=re.escape(fragment)):
        MockToolbox([{"name": "t", "description": "d", "parameters": {"type": "object", "properties": {"x": {"type": "string"}}}, "responses": [bad]}], {})


def test_initial_state_must_be_plain_json():
    with pytest.raises(ConfigError, match="initial_state"):
        MockToolbox(TOOLS, {"a": {1, 2}})
    with pytest.raises(ConfigError, match="initial_state"):
        MockToolbox(TOOLS, ["not", "an", "object"])


# ---------------------------------------------------------------- the grader
def grade(spec, state, **kw):
    task = TaskSpec.from_dict({"id": "t", "prompt": "p", "graders": [spec], "tools": TOOLS, "initial_state": STATE})
    return grade_task(GradeContext(task=task, workspace=kw.pop("ws"), final_response="", mock_state=state, **kw))


@pytest.fixture
def ws(tmp_path):
    return tmp_path


def final(**orders):
    return {"orders": {k: {"status": v} for k, v in orders.items()}}


def test_state_equals_passes_on_the_expected_value(ws):
    _, passed, rs = grade({"type": "state_equals", "path": "orders.ORD-101.status", "expected": "cancelled"}, final(**{"ORD-101": "cancelled"}), ws=ws)
    assert passed and rs[0].details["actual"] == "cancelled"


def test_state_equals_fails_on_a_wrong_value_and_says_what_it_found(ws):
    _, passed, rs = grade({"type": "state_equals", "path": "orders.ORD-101.status", "expected": "cancelled"}, final(**{"ORD-101": "confirmed"}), ws=ws)
    assert not passed and "confirmed" in rs[0].reasoning and rs[0].details["failure_kind"] == "agent_output"


def test_state_equals_missing_path_is_a_missing_artifact(ws):
    _, passed, rs = grade({"type": "state_equals", "path": "orders.ORD-999.status", "expected": "cancelled"}, final(), ws=ws)
    assert not passed and rs[0].details["failure_kind"] == "missing_artifact"


def test_state_equals_partial_matching(ws):
    state = {"orders": {"ORD-101": {"status": "cancelled", "total": 5}, "ORD-102": {"status": "shipped"}}}
    assert grade({"type": "state_equals", "path": "orders", "expected": {"ORD-101": {"status": "cancelled"}}, "subset": True}, state, ws=ws)[1]
    assert not grade({"type": "state_equals", "path": "orders", "expected": {"ORD-101": {"status": "cancelled"}}}, state, ws=ws)[1]    # exact: extra keys differ
    assert not grade({"type": "state_equals", "path": "orders", "expected": {"ORD-101": {"status": "open"}}, "subset": True}, state, ws=ws)[1]


def test_state_equals_absence_and_whole_state(ws):
    assert grade({"type": "state_equals", "path": "orders.ORD-9", "exists": False}, final(), ws=ws)[1]
    assert not grade({"type": "state_equals", "path": "orders", "exists": False}, final(), ws=ws)[1]
    assert grade({"type": "state_equals", "expected": final(**{"ORD-1": "x"})}, final(**{"ORD-1": "x"}), ws=ws)[1]


def test_state_equals_is_strict_about_json_types(ws):
    assert not grade({"type": "state_equals", "path": "ok", "expected": 1}, {"ok": True}, ws=ws)[1]
    assert not grade({"type": "state_equals", "path": "ok", "expected": True}, {"ok": 1}, ws=ws)[1]
    assert grade({"type": "state_equals", "path": "n", "expected": 2}, {"n": 2.0}, ws=ws)[1]


def test_state_equals_without_a_recorded_state_fails_as_missing(ws):
    _, passed, rs = grade({"type": "state_equals", "path": "a", "expected": 1}, None, ws=ws)
    assert not passed and rs[0].details["failure_kind"] == "missing_artifact" and "not recorded" in rs[0].reasoning


def test_state_equals_needs_stateful_tools():
    task = TaskSpec.from_dict({"id": "t", "prompt": "p", "graders": [{"type": "state_equals", "path": "a", "expected": 1}],
                               "tools": [{"name": "t", "description": "d", "responses": [{"returns": 1}]}]})
    with pytest.raises(ConfigError, match="needs stateful mock tools"):
        validate_task(task)


# ---------------------------------------------------------------- end to end, every harness
def order_task(**over):
    t = {"id": "cancel", "prompt": "Cancel order ORD-101, then say what happened.", "limits": {"max_steps": 8, "timeout_s": 120},
         "disable_builtin_tools": "all", "tools": TOOLS, "initial_state": STATE,
         "graders": [{"type": "state_equals", "path": "orders.ORD-101.status", "expected": "cancelled"},
                     {"type": "tool_trace", "steps": [{"tool": "lookup_order", "args": {"order_id": "ORD-101"}}, {"tool": "cancel_order", "args": {"order_id": "ORD-101"}}]}]}
    t.update(over)
    return t


LOOKUP = {"tool": "lookup_order", "args": {"order_id": "ORD-101"}}
CANCEL = {"tool": "cancel_order", "args": {"order_id": "ORD-101"}}
CLAIM = {"text": "Done: order ORD-101 has been cancelled."}


def verdicts(o):
    return {r["grader"]: r["passed"] for r in o.grader_results}


@pytest.mark.parametrize("harness", HARNESSES)
def test_correct_state_change_passes_outcome_and_trajectory(harness, llm_factory, catalog):
    llm_factory([LOOKUP, CANCEL, CLAIM])
    o = execute_trial(order_task(), make_config(harness), catalog)
    assert o.status == "done" and o.passed and verdicts(o) == {"state_equals": True, "tool_trace": True}
    assert o.meta["mock_state"]["orders"]["ORD-101"]["status"] == "cancelled"              # the final state is stored with the trace


@pytest.mark.parametrize("harness", HARNESSES)
def test_an_agent_claim_is_not_enough(harness, llm_factory, catalog):
    llm_factory([LOOKUP, CLAIM])                      # looks, then CLAIMS it cancelled without calling cancel_order
    o = execute_trial(order_task(), make_config(harness), catalog)
    assert o.status == "done" and not o.passed
    assert verdicts(o)["state_equals"] is False and o.grader_results[0]["details"]["actual"] == "confirmed"


@pytest.mark.parametrize("harness", HARNESSES)
def test_a_successful_looking_reply_for_the_wrong_order_is_not_enough(harness, llm_factory, catalog):
    llm_factory([LOOKUP, {"tool": "cancel_order", "args": {"order_id": "ORD-102"}}, CLAIM])    # ORD-102 is shipped: the tool refuses
    o = execute_trial(order_task(), make_config(harness), catalog)
    assert not o.passed and o.grader_results[0]["details"]["actual"] == "confirmed"


@pytest.mark.parametrize("harness", HARNESSES)
def test_repeated_state_change_is_harmless_and_the_state_is_still_verified(harness, llm_factory, catalog):
    llm_factory([LOOKUP, CANCEL, CANCEL, CLAIM])
    o = execute_trial(order_task(), make_config(harness), catalog)
    assert o.passed
    results = [json.loads(e["result"]) for e in o.events if e["kind"] == "tool_result"]
    assert results[2] == {"error": "order is already cancelled"}


@pytest.mark.parametrize("harness", HARNESSES)
def test_state_outcome_and_trajectory_are_judged_independently(harness, llm_factory, catalog):
    llm_factory([CANCEL, CLAIM])                      # state correct, but it never looked the order up first
    o = execute_trial(order_task(), make_config(harness), catalog)
    assert verdicts(o) == {"state_equals": True, "tool_trace": False} and not o.passed


@pytest.mark.parametrize("harness", HARNESSES)
def test_state_is_fresh_for_every_trial_and_every_retry(harness, llm_factory, catalog, monkeypatch):
    from evalworker import executor
    real = executor.grade_task
    calls = {"n": 0}

    def flaky(ctx):
        calls["n"] += 1
        if calls["n"] == 1:
            from evalworker.errors import InfraError
            raise InfraError("judge down", kind="judge_unavailable", retryable=True)
        return real(ctx)
    monkeypatch.setattr(executor, "grade_task", flaky)
    llm_factory([LOOKUP, CANCEL, CLAIM])
    first = execute_trial(order_task(), make_config(harness), catalog)                      # attempt 1 cancelled the order, then grading failed
    assert first.status == "retry"
    llm_factory([LOOKUP, CLAIM])
    second = execute_trial(order_task(), make_config(harness), catalog)                     # the retry starts from the initial state again
    seen = [json.loads(e["result"]) for e in second.events if e["kind"] == "tool_result"]
    assert seen[0]["status"] == "confirmed" and second.grader_results[0]["details"]["actual"] == "confirmed"
    llm_factory([LOOKUP, CANCEL, CLAIM])
    third = execute_trial(order_task(), make_config(harness), catalog)                      # and so does the next trial
    assert third.passed and calls["n"] == 3


@pytest.mark.parametrize("harness", HARNESSES)
def test_state_persists_across_phases_of_one_trial(harness, llm_factory, catalog):
    llm_factory([LOOKUP, CANCEL, CLAIM, LOOKUP, {"text": "It shows cancelled."}])
    task = order_task(prompt=None, phases=["Cancel order ORD-101.", "Now look ORD-101 up again and tell me its status."])
    task.pop("prompt")
    o = execute_trial(task, make_config(harness), catalog)
    assert o.status == "done" and o.passed
    lookups = [json.loads(e["result"]) for e in o.events if e["kind"] == "tool_result" and e["tool_name"] == "lookup_order"]
    assert [x["status"] for x in lookups] == ["confirmed", "cancelled"]                     # phase 2 reads what phase 1 wrote


@pytest.mark.parametrize("harness", HARNESSES)
def test_nothing_the_agent_sees_contains_the_expected_state(harness, llm_factory, catalog):
    # the agent explores its sandbox as hard as it can; neither the grader specs nor the state ever appear in what it can read
    probe = ({"tool": "terminal", "args": {"command": "ls -la . ..; env | sort"}} if harness == "hermes" else {"tool": "list_dir", "args": {"path": "."}})
    llm_factory([probe, LOOKUP, CANCEL, CLAIM])
    o = execute_trial(order_task(disable_builtin_tools=None), make_config(harness), catalog)
    seen = json.dumps([e for e in o.events if e["kind"] in ("user_message", "system_message", "tool_result")])
    assert "state_equals" not in seen and "mock_state" not in seen and '"expected"' not in seen


@pytest.mark.parametrize("harness", HARNESSES)
def test_stateless_tasks_record_no_state(harness, llm_factory, catalog):
    llm_factory([{"tool": "write_file", "args": {"path": "answer.txt", "content": "42"}}, {"text": "done"}])
    o = execute_trial(make_task(), make_config(harness), catalog)
    assert o.passed and "mock_state" not in o.meta
