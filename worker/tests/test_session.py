"""Phases of one task are SEPARATE sessions by default (only memory carries over) and ONE conversation with `session: shared`.

Regression for EXP-013: `conversation-references` and `customer-preference-recall` are written as one conversation ("the second invoice",
"my most recent preference from this conversation") but the runner started every phase as a new session, so in both arms the agent never
saw the earlier turns and answered "I don't have the original list in this conversation"."""
import importlib.util
import os

import pytest

from conftest import NO_CHECK, make_config, make_task
from evalworker.executor import execute_trial as _execute_trial
from evalworker.types import TaskSpec

AGENT_UID = 20000 if os.geteuid() == 0 else None
HAS_HERMES = importlib.util.find_spec("run_agent") is not None
HAS_AGENTS_SDK = importlib.util.find_spec("agents") is not None
HARNESSES = ["minimal", pytest.param("hermes", marks=pytest.mark.skipif(not HAS_HERMES, reason="needs Hermes image"))]


def execute_trial(*a, **k):
    k.setdefault("uid", AGENT_UID)
    return _execute_trial(*a, **k)


def _seen(request) -> str:
    """Everything the model was sent in one request (all message contents and tool calls), as one string."""
    return "\n".join(str(m.get("content") or "") + str(m.get("tool_calls") or "") for m in request["messages"])


def two_phase(session=None, **over):
    t = make_task(phases=["My access code is ZX-9. Just say noted.", "What is my access code?"],
                  graders=[{"type": "exact_match", "expected": "ZX-9"}], **over)
    t.pop("prompt")
    if session:
        t["session"] = session
    return t


@pytest.mark.parametrize("harness", HARNESSES)
def test_shared_session_sends_the_earlier_turns_to_the_model(harness, llm_factory, catalog):
    llm = llm_factory([{"text": "noted"}, {"text": "ZX-9"}])
    o = execute_trial(two_phase("shared"), make_config(harness), catalog)
    assert o.passed, o.error_message
    assert "ZX-9" in _seen(llm.requests[-1]) and "noted" in _seen(llm.requests[-1])      # phase 2 saw phase 1's user turn and the answer to it
    # the trace holds each turn once: the history is not replayed into phase 2's events
    assert [e["content"] for e in o.events if e["kind"] == "user_message"] == ["My access code is ZX-9. Just say noted.", "What is my access code?"]
    assert [e["phase"] for e in o.events if e["kind"] == "assistant_message"] == [0, 1]


@pytest.mark.parametrize("harness", HARNESSES)
def test_default_phases_are_still_separate_sessions(harness, llm_factory, catalog):
    llm = llm_factory([{"text": "noted"}, {"text": "I do not know"}])
    o = execute_trial(two_phase(), make_config(harness), catalog)
    assert "ZX-9" not in _seen(llm.requests[-1])                                          # nothing of phase 1 reaches phase 2
    assert o.passed is False


@pytest.mark.parametrize("harness", HARNESSES)
def test_shared_session_keeps_tool_calls_results_and_the_workspace(harness, llm_factory, catalog):
    write = {"tool": "write_file", "args": {"path": "answer.txt", "content": "42"}}
    task = make_task(phases=["write 42 to answer.txt", "say done"], graders=[{"type": "file_equals", "path": "answer.txt", "expected": "42"}])
    task.pop("prompt")
    llm = llm_factory([write, {"text": "written"}, {"text": "done"}])
    shared = execute_trial({**task, "session": "shared"}, make_config(harness), catalog)
    assert shared.passed, shared.error_message                                           # the file from phase 1 is still there at the end
    last = llm.requests[-1]["messages"]
    assert any(m.get("role") == "tool" for m in last) and any(m.get("tool_calls") for m in last)   # phase 2 saw phase 1's tool call AND its result
    llm_factory([write, {"text": "written"}, {"text": "done"}])
    assert execute_trial(task, make_config(harness), catalog).passed is False             # separate sessions start from a clean workspace


@pytest.mark.parametrize("harness", HARNESSES)
def test_shared_session_trials_do_not_share_anything_with_each_other(harness, llm_factory, catalog):
    llm = llm_factory([{"text": "noted"}, {"text": "ZX-9"}])
    for _ in range(2):
        execute_trial(two_phase("shared"), make_config(harness), catalog)
    first_phase_requests = [r for r in llm.requests if "What is my access code?" not in _seen(r)]
    assert len(first_phase_requests) == 2                                                # one per trial
    assert all(not any(m["role"] == "assistant" for m in r["messages"]) for r in first_phase_requests)   # a new trial starts with an empty history


def test_session_value_is_validated():
    with pytest.raises(ValueError, match="session must be"):
        TaskSpec.from_dict({"id": "x", "prompt": "p", "graders": [], "session": "sticky"})
    assert TaskSpec.from_dict({"id": "x", "prompt": "p", "graders": []}).session == "separate"


@pytest.mark.skipif(not HAS_AGENTS_SDK, reason="needs the openai-agents package")
def test_openai_agents_refuses_a_shared_session_instead_of_silently_dropping_history(llm_factory, catalog):
    llm_factory([{"text": "noted"}, {"text": "ZX-9"}])
    o = execute_trial(two_phase("shared"), make_config("openai-agents"), catalog)
    assert o.status == "error" and "session: shared" in (o.error_message or "")
