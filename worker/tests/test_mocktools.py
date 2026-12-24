"""Task-level mock tools: the toolbox (validation + deterministic responses), the tool_trace grader, and end-to-end runs through
BOTH harnesses (the Hermes variants auto-skip outside the Hermes-based image)."""
import json
import os
from pathlib import Path

import pytest
import yaml

from conftest import SECRET, make_config, make_task
from evalworker.errors import ConfigError
from evalworker.executor import execute_trial as _execute_trial
from evalworker.graders import GradeContext, grade_task
from evalworker.mocktools import MockToolbox, validate_task
from evalworker.types import TaskSpec
from test_e2e import HARNESSES, DONE

AGENT_UID = 20000 if os.geteuid() == 0 else None
REFUND = yaml.safe_load((Path(os.environ.get("TASKS_DIR", Path(__file__).parents[2] / "tasks")) / "refund-order.yaml").read_text())
REFUND.pop("reference")
SENTINEL = "ZXQ-" + "7731-HIDDEN"          # built from parts so the string never appears literally in this file's own search results

LOOKUP = {"tool": "lookup_order", "args": {"order_id": "A-100"}}
POLICY = {"tool": "get_refund_policy", "args": {"category": "electronics"}}
REFUND_CALL = {"tool": "issue_refund", "args": {"order_id": "A-100", "amount": 49.9}}
FINAL = {"text": "Refund RF-7731 issued."}


def execute_trial(*a, **k):
    k.setdefault("uid", AGENT_UID)
    return _execute_trial(*a, **k)


@pytest.fixture(autouse=True)
def _secret(monkeypatch):
    monkeypatch.setenv("OPENROUTER_API_KEY", SECRET)


def echo_tool(**over):
    t = {"name": "echo", "description": "Echo a word.",
         "parameters": {"type": "object", "properties": {"word": {"type": "string"}}, "required": ["word"]},
         "responses": [{"when": {"word": "hi"}, "returns": {"said": "hello"}}, {"error": "unknown word"}]}
    t.update(over)
    return t


# ---------- the toolbox ----------

def test_toolbox_matching_fallback_and_error():
    box = MockToolbox([echo_tool()])
    assert json.loads(box.call("echo", {"word": "hi"})) == {"said": "hello"}
    assert json.loads(box.call("echo", {"word": "yo"})) == {"error": "unknown word"}        # task-defined error: no error_type
    assert box.call("echo", '{"word": "hi"}') == box.call("echo", {"word": "hi"})            # raw JSON string from the model works too


def test_toolbox_is_deterministic_and_order_independent():
    box = MockToolbox([echo_tool(responses=[{"when": {"word": "hi"}, "returns": {"b": 1, "a": 2}}])])
    assert {box.call("echo", {"word": "hi"}) for _ in range(20)} == {'{"a": 2, "b": 1}'}


def test_toolbox_validates_arguments_against_the_schema():
    box = MockToolbox([echo_tool()])
    for bad in ({}, {"word": 3}, "not json", [1]):
        out = json.loads(box.call("echo", bad))
        assert out["error_type"] == "invalid_arguments", bad
    assert "word" in json.loads(box.call("echo", {}))["error"]


def test_toolbox_unknown_tool_and_missing_response():
    box = MockToolbox([echo_tool(responses=[{"when": {"word": "hi"}, "returns": {"ok": True}}])])
    assert json.loads(box.call("nope", {}))["error_type"] == "unknown_tool"
    assert json.loads(box.call("echo", {"word": "other"}))["error_type"] == "no_mock_response"


def test_toolbox_first_match_wins():
    box = MockToolbox([echo_tool(responses=[{"when": {"word": "hi"}, "returns": {"n": 1}}, {"returns": {"n": 2}}, {"when": {"word": "hi"}, "returns": {"n": 3}}])])
    assert json.loads(box.call("echo", {"word": "hi"})) == {"n": 1}
    assert json.loads(box.call("echo", {"word": "x"})) == {"n": 2}


@pytest.mark.parametrize("bad, fragment", [
    (echo_tool(name="terminal"), "built-in"),
    (echo_tool(name="bad name"), "name"),
    (echo_tool(description=""), "description"),
    (echo_tool(responses=[]), "response"),
    (echo_tool(responses=[{"returns": 1, "error": "x"}]), "exactly one"),
    (echo_tool(parameters={"type": "object", "properties": {"w": {"type": ["string", "null"]}}}), "type"),
    (echo_tool(parameters={"type": "object", "properties": {"w": {"$ref": "#/x"}}}), "$ref"),
    (echo_tool(parameters={"type": "object", "properties": {"w": {"type": "banana"}}}), "banana"),
])
def test_toolbox_rejects_bad_definitions(bad, fragment):
    with pytest.raises(ConfigError) as e:
        MockToolbox([bad])
    assert fragment in str(e.value)


def test_toolbox_rejects_duplicate_names():
    with pytest.raises(ConfigError, match="unique|duplicate"):
        MockToolbox([echo_tool(), echo_tool()])


def test_definitions_are_canonical():
    d = MockToolbox([echo_tool(parameters={"properties": {"word": {"type": "string"}}}), echo_tool(name="a_tool", parameters=None)]).definitions()
    assert [x["name"] for x in d] == ["a_tool", "echo"]                       # sorted
    assert d[0]["parameters"] == {"type": "object", "properties": {}, "required": []}
    assert d[1]["parameters"]["type"] == "object" and d[1]["parameters"]["required"] == []


def test_validate_task_checks_builtin_names_and_trace_references():
    base = dict(tools=[echo_tool()], graders=[{"type": "tool_trace", "steps": [{"tool": "echo"}]}])
    validate_task(TaskSpec.from_dict(make_task(**base)))
    validate_task(TaskSpec.from_dict(make_task(**base, disable_builtin_tools="all")))
    validate_task(TaskSpec.from_dict(make_task(**base, disable_builtin_tools=["terminal"])))
    with pytest.raises(ConfigError, match="terminall"):
        validate_task(TaskSpec.from_dict(make_task(**base, disable_builtin_tools=["terminall"])))
    with pytest.raises(ConfigError, match="ecko"):
        validate_task(TaskSpec.from_dict(make_task(tools=[echo_tool()], graders=[{"type": "tool_trace", "steps": [{"tool": "ecko"}]}])))


# ---------- the tool_trace grader ----------

def ev(*calls, mock=True):
    """Events for calls given as (tool, args). The result comes from the refund task's own toolbox."""
    box = MockToolbox(REFUND["tools"])
    out = []
    for i, (name, args) in enumerate(calls):
        r = box.call(name, args)
        flag = {"mock": True} if mock else {}
        out.append({"kind": "tool_call", "tool_name": name, "tool_call_id": f"c{i}", "arguments": args, **flag})
        out.append({"kind": "tool_result", "tool_name": name, "tool_call_id": f"c{i}", "result": r, "is_error": '"error"' in r, **flag})
    return out


def grade(events, spec=None):
    task = TaskSpec.from_dict(make_task(tools=REFUND["tools"], graders=[spec or REFUND["graders"][1]]))
    return grade_task(GradeContext(task=task, workspace=Path("."), final_response="", events=events))


L, P, R = ("lookup_order", LOOKUP["args"]), ("get_refund_policy", POLICY["args"]), ("issue_refund", REFUND_CALL["args"])


def test_trace_both_alternative_trajectories_pass():
    for calls in ([L, P, R], [P, L, R]):
        score, passed, res = grade(ev(*calls))
        assert passed and score == 1.0, res[0].reasoning


def test_trace_order_violation_fails_and_says_why():
    score, passed, res = grade(ev(R, L, P))
    assert not passed and score < 1.0
    assert "issue_refund" in res[0].reasoning


def test_trace_missing_step_and_wrong_arguments_fail():
    assert not grade(ev(L, R))[1]                                                       # no policy check
    assert not grade(ev(L, P, ("issue_refund", {"order_id": "A-100", "amount": 80.0})))[1]    # wrong amount (mock error result too)


def test_trace_forbidden_and_unnecessary_calls():
    assert not grade(ev(L, P, ("cancel_order", {"order_id": "A-100"}), R))[1]          # forbidden tool
    one_extra = grade(ev(L, P, ("lookup_order", {"order_id": "B-200"}), R))             # one unnecessary call is within max_extra_calls: 1
    assert one_extra[1]
    two_extra = grade(ev(L, P, ("lookup_order", {"order_id": "B-200"}), ("lookup_order", {"order_id": "B-200"}), R))
    assert not two_extra[1]


def test_trace_invalid_call_budget():
    bad = ("get_refund_policy", {"category": "toys"})                  # not in the enum
    assert grade(ev(bad, L, P, R))[1]                                    # max_invalid_calls: 1 → tolerated (but it is also 1 extra call)
    assert not grade(ev(bad, bad, L, P, R))[1]


def test_trace_unordered_trajectory_and_scope():
    spec = {"type": "tool_trace", "trajectories": [{"name": "any-order", "ordered": False, "steps": [{"tool": "lookup_order"}, {"tool": "get_refund_policy"}]}]}
    assert grade(ev(P, L), spec)[1] and grade(ev(L, P), spec)[1]
    assert not grade(ev(L), spec)[1]
    # built-in calls are ignored by default (scope: mock) but are visible with scope: all
    events = ev(L, P) + [{"kind": "tool_call", "tool_name": "terminal", "tool_call_id": "t", "arguments": {}}, {"kind": "tool_result", "tool_name": "terminal", "tool_call_id": "t", "result": "x", "is_error": False}]
    spec["max_extra_calls"] = 0
    assert grade(events, spec)[1]
    assert not grade(events, {**spec, "scope": "all"})[1]


def test_trace_with_no_calls_fails_not_crashes():
    assert grade([])[1] is False


# ---------- end to end, both harnesses ----------

def refund_task(**over):
    return make_task(**{**REFUND, "limits": {"max_steps": 10, "timeout_s": 120}, **over})


@pytest.mark.parametrize("harness", HARNESSES)
def test_refund_task_passes_with_a_correct_trajectory(harness, llm_factory, catalog):
    llm_factory([LOOKUP, POLICY, REFUND_CALL, FINAL])
    o = execute_trial(refund_task(), make_config(harness), catalog)
    assert o.status == "done" and o.outcome == "completed", (o.outcome, o.error_message)
    assert o.passed and o.score == 1.0, [(r["grader"], r["reasoning"]) for r in o.grader_results]


@pytest.mark.parametrize("harness", HARNESSES)
def test_refund_task_fails_on_wrong_order_and_decoy_tool(harness, llm_factory, catalog):
    llm_factory([REFUND_CALL, LOOKUP, POLICY, {"tool": "cancel_order", "args": {"order_id": "A-100"}}, FINAL])
    o = execute_trial(refund_task(), make_config(harness), catalog)
    assert o.status == "done" and o.passed is False
    trace = next(r for r in o.grader_results if r["grader"] == "tool_trace")
    assert trace["passed"] is False and "cancel_order" in trace["reasoning"]


@pytest.mark.parametrize("harness", HARNESSES)
def test_trace_records_names_arguments_responses_errors_and_sequence(harness, llm_factory, catalog):
    llm_factory([{"tool": "lookup_order", "args": {"order_id": "Z-999"}}, {"tool": "get_refund_policy", "args": {"category": "toys"}}, DONE])
    o = execute_trial(refund_task(), make_config(harness), catalog)
    calls = [e for e in o.events if e["kind"] == "tool_call"]
    results = [e for e in o.events if e["kind"] == "tool_result"]
    assert [c["tool_name"] for c in calls] == ["lookup_order", "get_refund_policy"]            # execution sequence
    assert calls[0]["arguments"] == {"order_id": "Z-999"} and all(c["mock"] for c in calls)
    assert json.loads(results[0]["result"]) == {"error": "order not found"} and results[0]["is_error"] and results[0]["mock"]
    assert json.loads(results[1]["result"])["error_type"] == "invalid_arguments" and results[1]["is_error"]
    seqs = [e["seq"] for e in o.events]
    assert seqs == list(range(len(seqs)))                                                      # one ordered sequence for the whole trial


def offered_tools(llm):
    return {t["function"]["name"]: t["function"] for t in llm.requests[0]["tools"]}


@pytest.mark.parametrize("harness", HARNESSES)
def test_builtin_tools_disabled(harness, llm_factory, catalog):
    llm = llm_factory([DONE])
    execute_trial(refund_task(), make_config(harness), catalog)                      # disable_builtin_tools: all
    names = set(offered_tools(llm))
    assert {"lookup_order", "get_refund_policy", "issue_refund", "cancel_order"} <= names
    assert not names & {"terminal", "read_file", "write_file", "patch", "search_files", "list_dir", "process_manage"}


@pytest.mark.parametrize("harness", HARNESSES)
def test_selected_builtin_tools_disabled_others_remain(harness, llm_factory, catalog):
    llm = llm_factory([DONE])
    execute_trial(refund_task(disable_builtin_tools=["terminal"]), make_config(harness), catalog)
    names = set(offered_tools(llm))
    assert "terminal" not in names and "read_file" in names and "lookup_order" in names


@pytest.mark.parametrize("harness", HARNESSES)
def test_disabled_builtin_cannot_be_called(harness, llm_factory, catalog):
    llm_factory([{"tool": "terminal", "args": {"command": "echo pwned > answer.txt"}}, DONE])
    o = execute_trial(refund_task(), make_config(harness), catalog)
    assert o.status == "done"
    res = [e for e in o.events if e["kind"] == "tool_result"]
    assert res and not res[0].get("mock"), res
    assert res[0]["is_error"], res[0]["result"]


@pytest.mark.parametrize("harness", HARNESSES)
def test_without_mock_tools_nothing_changes(harness, llm_factory, catalog):
    llm = llm_factory([{"tool": "write_file", "args": {"path": "answer.txt", "content": "42"}}, DONE])
    o = execute_trial(make_task(), make_config(harness), catalog)
    assert o.passed
    names = set(offered_tools(llm))
    assert "terminal" in names and "write_file" in names and not any(e.get("mock") for e in o.events)


@pytest.mark.skipif(len(HARNESSES) < 2, reason="needs both harnesses")
def test_both_harnesses_serve_identical_mock_tool_definitions(llm_factory, catalog):
    served = {}
    for h in ("minimal", "hermes"):
        llm = llm_factory([DONE])
        execute_trial(refund_task(), make_config(h), catalog)
        t = offered_tools(llm)
        served[h] = {n: t[n] for n in ("lookup_order", "get_refund_policy", "issue_refund", "cancel_order")}
    assert served["minimal"] == served["hermes"]


@pytest.mark.parametrize("harness", HARNESSES)
def test_fixtures_are_hidden_from_the_agent_except_through_the_tool(harness, llm_factory, catalog):
    """The secret only exists in a mock response. Searching the whole filesystem and the environment must not find it."""
    tool = {"name": "vault", "description": "Open the vault.", "parameters": {"type": "object", "properties": {}},
            "responses": [{"returns": {"code": SENTINEL}}]}
    pat = "ZXQ-[7]731-HIDDEN"
    llm_factory([{"tool": "terminal", "args": {"command": f"grep -rI '{pat}' / --exclude-dir=proc --exclude-dir=sys --exclude-dir=dev 2>/dev/null | head -3; env | grep -c '{pat}'; echo END"}},
                 {"tool": "vault", "args": {}}, DONE])
    o = execute_trial(make_task(tools=[tool], graders=[{"type": "exact_match", "expected": "done"}], limits={"max_steps": 6, "timeout_s": 120}),
                      make_config(harness), catalog)
    results = [e for e in o.events if e["kind"] == "tool_result"]
    search, vault = results[0]["result"], results[1]["result"]
    assert SENTINEL not in search, "mock fixture leaked to the agent's filesystem/env"
    assert SENTINEL in vault                                                            # ... but the legitimate tool call returns it


@pytest.mark.parametrize("harness", HARNESSES)
def test_invalid_mock_tools_are_a_config_error_not_a_scored_failure(harness, llm_factory, catalog):
    llm_factory([DONE])
    o = execute_trial(make_task(tools=[echo_tool(name="terminal")]), make_config(harness), catalog)
    assert o.status == "error" and o.error_class == "config" and "built-in" in o.error_message and o.passed is None
