"""End-to-end trial tests through execute_trial() against the scripted fake model. Parametrized over BOTH harnesses
(the Hermes variant auto-skips outside the Hermes-based image), which is what proves the adapter abstraction."""
import importlib.util
import json

import pytest

from conftest import NO_CHECK, SECRET, make_config, make_task
import os

from evalworker.executor import execute_trial as _execute_trial

AGENT_UID = 20000 if os.geteuid() == 0 else None


def execute_trial(*a, **k):
    """All e2e tests run the agent as an unprivileged uid, exactly as the worker does in compose."""
    k.setdefault("uid", AGENT_UID)
    return _execute_trial(*a, **k)

HAS_HERMES = importlib.util.find_spec("run_agent") is not None
HAS_AGENTS_SDK = importlib.util.find_spec("agents") is not None
HARNESSES = ["minimal", pytest.param("hermes", marks=pytest.mark.skipif(not HAS_HERMES, reason="needs Hermes image")),
             pytest.param("openai-agents", marks=pytest.mark.skipif(not HAS_AGENTS_SDK, reason="needs the openai-agents package"))]
# Harnesses whose loop and tools are ours (or built from ours): the tests that depend on those details run on all of them.
OWN_TOOLS = ["minimal", pytest.param("openai-agents", marks=pytest.mark.skipif(not HAS_AGENTS_SDK, reason="needs the openai-agents package"))]

WRITE = {"tool": "write_file", "args": {"path": "answer.txt", "content": "42"}}
DONE = {"text": "done"}


@pytest.fixture(autouse=True)
def _secret(monkeypatch):
    monkeypatch.setenv("OPENROUTER_API_KEY", SECRET)


@pytest.mark.parametrize("harness", HARNESSES)
def test_happy_path_passes_and_records_usage_and_trace(harness, llm_factory, catalog):
    llm = llm_factory([WRITE, DONE])
    o = execute_trial(make_task(), make_config(harness), catalog)
    assert o.status == "done" and o.outcome == "completed" and o.passed and o.score == 1.0
    assert o.usage["api_calls"] == 2 and o.usage["input_tokens"] == 200 and o.usage["output_tokens"] == 40
    assert o.usage["cost_usd"] == pytest.approx((200 * 1.0 + 40 * 2.0) / 1e6)     # platform-computed, harness-independent
    kinds = [e["kind"] for e in o.events]
    assert kinds[:2] == ["phase_start", "user_message"] and "tool_call" in kinds and "tool_result" in kinds
    assert o.events[-1]["kind"] == "assistant_message"
    tr = next(e for e in o.events if e["kind"] == "tool_result")
    assert tr["latency_ms"] is not None


@pytest.mark.parametrize("harness", HARNESSES)
def test_wrong_answer_is_scored_failure_not_error(harness, llm_factory, catalog):
    llm_factory([{"tool": "write_file", "args": {"path": "answer.txt", "content": "41"}}, DONE])
    o = execute_trial(make_task(), make_config(harness), catalog)
    assert o.status == "done" and o.passed is False and o.score == 0.0


@pytest.mark.parametrize("harness", HARNESSES)
def test_step_limit_is_an_agent_failure(harness, llm_factory, catalog):
    own = harness != "hermes"
    llm_factory([{"tool": "list_dir" if own else "read_file", "args": {"path": "."} if own else {"path": "nothing.txt"}}])
    o = execute_trial(make_task(limits={"max_steps": 3, "timeout_s": 60}), make_config(harness), catalog)
    assert o.status == "done" and o.outcome == "step_limit" and o.passed is False
    assert o.usage["api_calls"] <= 4


@pytest.mark.parametrize("harness", HARNESSES)
def test_api_key_never_reaches_agent_or_trace(harness, llm_factory, catalog):
    llm_factory([{"tool": "terminal", "args": {"command": "env; cat /proc/self/environ | tr '\\0' '\\n'"}}, DONE])
    o = execute_trial(make_task(graders=[{"type": "exact_match", "expected": "done"}]), make_config(harness), catalog)
    assert o.status == "done"
    assert SECRET not in json.dumps(o.events) and SECRET not in json.dumps(o.messages)


@pytest.mark.parametrize("harness", HARNESSES)
def test_infra_errors_are_retryable_and_never_scored(harness, llm_factory, catalog):
    llm_factory([DONE], always_fail=503)
    o = execute_trial(make_task(), make_config(harness), catalog)
    assert o.status == "retry" and o.passed is None and o.score is None


@pytest.mark.parametrize("harness", HARNESSES)
def test_auth_failure_is_fatal_not_retried(harness, llm_factory, catalog):
    llm_factory([DONE], always_fail=401)
    o = execute_trial(make_task(), make_config(harness), catalog)
    assert o.status == "error" and o.error_class == "auth_or_billing"


@pytest.mark.parametrize("harness", OWN_TOOLS)
def test_transient_rate_limit_is_absorbed_by_in_loop_retries(harness, llm_factory, catalog):
    llm = llm_factory([WRITE, DONE], fail_codes=[429, 429])
    o = execute_trial(make_task(), make_config(harness), catalog)
    assert o.status == "done" and o.passed and len(llm.requests) == 4     # 2 rejected + 2 real


@pytest.mark.parametrize("harness", OWN_TOOLS)
def test_wall_clock_timeout_is_scored_and_kills_runner(harness, llm_factory, catalog):
    llm_factory([DONE], delay_s=10)
    o = execute_trial(make_task(limits={"max_steps": 3, "timeout_s": 2}), make_config(harness), catalog)
    assert o.status == "done" and o.outcome == "timeout" and o.passed is False


@pytest.mark.parametrize("harness", HARNESSES)
def test_memory_carries_across_phases_only_when_enabled(harness, llm_factory, catalog):
    fact = "Reports must start with EVAL-REPORT v2"
    steps = [{"tool": "memory", "args": ({"target": "memory", "operations": [{"action": "add", "content": fact}]}
                                          if harness == "hermes" else {"content": fact})},
             {"text": "saved"}, {"text": "EVAL-REPORT v2"}]
    task = make_task(phases=["Remember: " + fact, "What header do reports use?"], prompt=None,
                     graders=[{"type": "exact_match", "expected": "EVAL-REPORT v2"}])
    task.pop("prompt")
    llm = llm_factory(steps)
    on = execute_trial(task, make_config(harness, memory=True), catalog)
    assert on.passed
    assert fact in llm.system_prompts()[-1]                                   # phase 2 saw phase 1's memory
    assert any(e["kind"] == "memory_write" for e in on.events) and any(e["kind"] == "memory_read" for e in on.events)

    llm2 = llm_factory([{"text": "saved"}, {"text": "I don't know"}])
    off = execute_trial(task, make_config(harness, memory=False), catalog)
    assert fact not in "".join(llm2.system_prompts())
    assert "memory" not in [t["function"]["name"] for t in llm2.requests[0].get("tools", [])]   # tool absent, not broken
    assert off.passed is False


@pytest.mark.parametrize("harness", HARNESSES)
def test_session_history_does_not_leak_into_the_next_phase(harness, llm_factory, catalog):
    """Hermes logs each prompt (first ~80 characters) to home/logs/agent.log and keeps sessions in state.db, and the home
    directory survives between phases. With memory OFF an agent could read an earlier session there, so only memory may carry
    over. Phase 2 greps the whole trial directory for a marker that appeared only in the phase 1 prompt."""
    marker = "LEAKMARK-7f3a"
    llm_factory([{"text": "noted"},
                 {"tool": "terminal", "args": {"command": f"grep -rl {marker} /tmp 2>/dev/null; echo END"}}, {"text": "done"}])
    task = make_task(phases=[f"{marker}: just say noted", "search the disk"], graders=NO_CHECK)
    task.pop("prompt")
    o = execute_trial(task, make_config(harness, memory=False), catalog)
    found = next(e["result"] for e in o.events if e["kind"] == "tool_result" and e["tool_name"] == "terminal")
    assert "/home/" not in found, f"phase 1 history is readable from phase 2: {found}"


@pytest.mark.parametrize("harness", HARNESSES)
def test_nothing_leaks_between_consecutive_trials(harness, llm_factory, catalog):
    fact = "secret-from-trial-one"
    llm = llm_factory([{"tool": "memory", "args": ({"target": "memory", "operations": [{"action": "add", "content": fact}]}
                                                     if harness == "hermes" else {"content": fact})}, DONE])
    execute_trial(make_task(graders=NO_CHECK), make_config(harness, memory=True), catalog)
    llm.requests.clear()
    execute_trial(make_task(graders=NO_CHECK), make_config(harness, memory=True), catalog)
    assert fact not in "".join(llm.system_prompts())


@pytest.mark.parametrize("harness", HARNESSES)
def test_skills_are_installed_and_invocation_is_traced(harness, llm_factory, catalog, skills_lib):
    llm_factory([{"tool": "skill_view", "args": {"name": "report-format"}}, DONE])
    o = execute_trial(make_task(graders=NO_CHECK), make_config(harness, skills=["report-format"]), catalog, skill_library=skills_lib)
    assert any(e["kind"] == "skill_invoked" and "EVAL-REPORT v2" in e["result"] for e in o.events)


@pytest.mark.parametrize("harness", OWN_TOOLS)
def test_temperature_setting_reaches_the_model(harness, llm_factory, catalog):
    llm = llm_factory([DONE])
    execute_trial(make_task(graders=NO_CHECK), make_config(harness, temperature=0.7), catalog)
    assert llm.requests[0]["temperature"] == 0.7


@pytest.mark.skipif(not HAS_HERMES, reason="needs Hermes image")
def test_hermes_temperature_override_reaches_the_model(llm_factory, catalog):
    llm = llm_factory([DONE])
    execute_trial(make_task(graders=NO_CHECK), make_config("hermes", temperature=0.7), catalog)
    assert llm.requests[0].get("temperature") == 0.7


def test_unknown_model_or_harness_is_a_config_error(llm_factory, catalog):
    o = execute_trial(make_task(), {**make_config("minimal"), "model": "nope/x"}, catalog)
    assert o.status == "error" and o.error_class == "config"


@pytest.mark.parametrize("harness", HARNESSES)
def test_token_accounting_is_comparable_across_harnesses(harness, llm_factory, catalog):
    """input_tokens must mean TOTAL prompt tokens for every harness (Hermes natively reports it uncached-only)."""
    llm_factory([DONE], cached_tokens=60)
    o = execute_trial(make_task(graders=NO_CHECK), make_config(harness), catalog)
    u = o.usage
    assert u["input_tokens"] == 100 and u["cache_read_tokens"] == 60 and u["output_tokens"] == 20
    assert u["cost_usd"] == pytest.approx((40 * 1.0 + 60 * 0.1 + 20 * 2.0) / 1e6)
