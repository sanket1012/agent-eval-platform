"""OpenAI Agents SDK adapter: what is specific to it. The shared behaviour (budgets, infra errors, memory, skills, tokens, mock tools) is
covered for every harness in test_e2e.py and test_mocktools.py; this file covers the decisions the adapter makes around the SDK."""
import json

import pytest

from conftest import make_config, make_task
from test_e2e import DONE, HAS_AGENTS_SDK, WRITE, execute_trial

pytestmark = pytest.mark.skipif(not HAS_AGENTS_SDK, reason="needs the openai-agents package")

from evalworker.harnesses.openai_agents import assistant_message  # noqa: E402  (importable without the SDK; it is only used by the tests below)


def test_requests_match_the_minimal_harness(llm_factory, catalog):
    """Same system prompt, same user prompt, same tool schemas: a difference in results is then the SDK's loop, not what the model was shown."""
    seen = {}
    for harness in ("minimal", "openai-agents"):
        llm = llm_factory([WRITE, DONE])
        execute_trial(make_task(), make_config(harness, memory=True, skills=False), catalog)
        seen[harness] = llm.requests
    a, b = seen["minimal"][0], seen["openai-agents"][0]
    assert set(a) == set(b)                                            # no extra request fields (temperature, max_tokens, ... are all the same)
    assert a["messages"] == b["messages"] and a["temperature"] == b["temperature"] and a["max_tokens"] == b["max_tokens"]
    ta = {t["function"]["name"]: t["function"] for t in a["tools"]}
    tb = {t["function"]["name"]: t["function"] for t in b["tools"]}
    assert ta.keys() == tb.keys()
    for name, fn in tb.items():                                        # `strict: false` is the only addition; True would mean the SDK rewrote the schema
        assert fn.pop("strict") is False
        assert fn == ta[name], name
    shape = lambda req: [(m["role"], [c["function"] for c in m.get("tool_calls", [])]) for m in req["messages"]]   # ids are random in the fake server
    assert shape(seen["minimal"][1]) == shape(seen["openai-agents"][1])                       # the history sent back has the same shape


def test_assistant_message_conversion():
    text = {"type": "message", "content": [{"type": "output_text", "text": "Hello "}, {"type": "output_text", "text": "there"}]}
    call = {"type": "function_call", "call_id": "c1", "name": "read_file", "arguments": '{"path": "a"}'}
    reasoning = {"type": "reasoning", "summary": []}
    assert assistant_message([text]) == {"role": "assistant", "content": "Hello there"}
    assert assistant_message([reasoning, call]) == {"role": "assistant", "content": None, "tool_calls": [
        {"id": "c1", "type": "function", "function": {"name": "read_file", "arguments": '{"path": "a"}'}}]}
    two = assistant_message([text, call, {**call, "call_id": "c2"}])
    assert two["content"] == "Hello there" and [c["id"] for c in two["tool_calls"]] == ["c1", "c2"]


def test_tracing_is_off_so_nothing_is_uploaded(llm_factory, catalog):
    """By default the SDK ships every run's prompts and tool results to OpenAI's tracing service. A processor registered here sees every trace
    the SDK creates; there must be none. (Runs in this process: the executor's child process does the same thing with the same code.)"""
    from agents import tracing
    from evalworker.harness import PhaseContext, TrialDirs
    from evalworker.harnesses.openai_agents import OpenAIAgentsHarness
    from evalworker.models import ModelCatalog
    from evalworker.types import ConfigSpec, TaskSpec
    import tempfile
    from pathlib import Path

    seen = []

    class Spy(tracing.TracingProcessor):
        def on_trace_start(self, trace): seen.append(("trace", trace))
        def on_trace_end(self, trace): pass
        def on_span_start(self, span): seen.append(("span", span))
        def on_span_end(self, span): pass
        def shutdown(self): pass
        def force_flush(self): pass

    llm = llm_factory([DONE])
    root = Path(tempfile.mkdtemp())
    dirs = TrialDirs(root=root, workspace=root / "w", home=root / "h", out=root / "o")
    for d in (dirs.workspace, dirs.home, dirs.out, dirs.memory_dir, dirs.skills_dir):
        d.mkdir(parents=True, exist_ok=True)
    task = TaskSpec.from_dict(make_task())
    cfg = ConfigSpec.from_dict(make_config("openai-agents"))
    model = catalog.resolve("fake/scripted")
    tracing.add_trace_processor(Spy())
    res = OpenAIAgentsHarness().run_phase(PhaseContext(task=task, config=cfg, model=model, dirs=dirs, prompt="hi", phase_index=0, max_steps=3, deadline_s=30))
    assert res.exit_reason == "completed" and len(llm.requests) == 1
    assert seen == []


def test_call_to_a_tool_that_was_not_offered_gets_the_same_error_as_in_the_minimal_loop_and_the_run_goes_on(llm_factory, catalog):
    """The SDK's default is to end the run with ModelBehaviorError; the platform's contract (and the minimal loop) answers with an error result."""
    results = {}
    for harness in ("minimal", "openai-agents"):
        llm_factory([WRITE, {"tool": "no_such_tool", "args": {}}, DONE])
        o = execute_trial(make_task(), make_config(harness), catalog)
        assert o.status == "done" and o.outcome == "completed" and o.passed is True, (harness, o.outcome, o.error_message)
        res = [e for e in o.events if e["kind"] == "tool_result" and e["tool_name"] == "no_such_tool"]
        assert len(res) == 1 and res[0]["is_error"], harness                          # in the trace, flagged as an error
        results[harness] = res[0]["result"]
    assert results["openai-agents"] == results["minimal"] == json.dumps({"error": "unknown tool 'no_such_tool'"})


def test_total_token_budget_stops_the_run(llm_factory, catalog):
    llm = llm_factory([{"tool": "list_dir", "args": {"path": "."}}])
    o = execute_trial(make_task(), make_config("openai-agents", max_total_tokens=250), catalog)       # 120 tokens per call
    assert o.outcome == "token_budget" and o.passed is False
    assert len(llm.requests) == 3                                                              # checked before each call, as in the minimal loop
    assert o.usage["api_calls"] == 3 and o.usage["steps"] == 3


def test_a_timeout_in_the_middle_of_a_tool_keeps_the_trace_so_far(llm_factory, catalog):
    llm_factory([{"tool": "terminal", "args": {"command": "sleep 20"}}, DONE])
    o = execute_trial(make_task(limits={"max_steps": 5, "timeout_s": 3}), make_config("openai-agents"), catalog)
    assert o.status == "done" and o.outcome == "timeout"
    assert [e["tool_name"] for e in o.events if e["kind"] == "tool_call"] == ["terminal"]      # the call is in the trace, though its result never came


def test_several_tool_calls_in_one_turn_run_one_at_a_time_in_call_order(llm_factory, catalog):
    """The SDK would run them concurrently. The first command is slower, so concurrency would put B's line first."""
    llm_factory([{"calls": [{"tool": "terminal", "args": {"command": "sleep 1; echo A >> log.txt"}},
                            {"tool": "terminal", "args": {"command": "echo B >> log.txt; cat log.txt"}}]}, DONE])
    o = execute_trial(make_task(), make_config("openai-agents"), catalog)
    assert o.status == "done" and o.outcome == "completed", (o.outcome, o.error_message)
    results = [e for e in o.events if e["kind"] == "tool_result"]
    assert len(results) == 2 and [e["tool_call_id"] for e in results] == [e["tool_call_id"] for e in o.events if e["kind"] == "tool_call"]
    assert json.loads(results[1]["result"])["output"] == "A\nB\n"
