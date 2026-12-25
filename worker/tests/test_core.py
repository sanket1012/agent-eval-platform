"""Unit tests: trace normalization, sandbox isolation, graders, registries."""
import json
import os
import time

import pytest

from evalworker import sandbox
from evalworker.errors import ConfigError, classify_error_text
from evalworker.graders import GradeContext, grade_task
from evalworker.harness import HarnessAdapter, get_harness, list_harnesses
from evalworker.harnesses import HARNESSES
from evalworker.models import ModelCatalog, compute_cost
from evalworker.trace import normalize_messages, redact
from evalworker.types import ResolvedModel, TaskSpec, Usage, canonical_hash


# ---- trace ------------------------------------------------------------------------------------------------
def test_normalize_maps_tools_to_semantic_events_and_keeps_bad_args():
    msgs = [
        {"role": "user", "content": "go"},
        {"role": "assistant", "content": None, "tool_calls": [
            {"id": "a", "type": "function", "function": {"name": "memory", "arguments": '{"content":"x"}'}},
            {"id": "b", "type": "function", "function": {"name": "terminal", "arguments": "{not json"}}]},
        {"role": "tool", "tool_call_id": "a", "name": "memory", "content": '{"success": true}'},
        {"role": "tool", "tool_call_id": "b", "name": "terminal", "content": '{"output":"", "exit_code": 2}'},
    ]
    ev = normalize_messages(msgs, phase=0, tool_kinds={"memory": "memory_write"}, timings={"a": {"start": 1.0, "end": 1.25}})
    kinds = [e["kind"] for e in ev]
    assert kinds == ["user_message", "tool_call", "tool_call", "tool_result", "memory_write", "tool_result"]
    assert ev[2]["arguments"] == {"_unparseable": "{not json"}          # hallucinated args stay visible
    assert ev[3]["latency_ms"] == 250 and ev[3]["is_error"] is False
    assert ev[5]["is_error"] is True                                       # non-zero exit code
    assert [e["seq"] for e in ev] == list(range(len(ev)))


def test_redact_removes_secret_values():
    ev = [{"kind": "tool_result", "result": "key is sk-live-ABCDEFGH123"}]
    assert "ABCDEFGH123" not in json.dumps(redact(ev, ["sk-live-ABCDEFGH123"]))


# ---- sandbox ----------------------------------------------------------------------------------------------
def test_safe_join_blocks_escape(tmp_path):
    with pytest.raises(ValueError):
        sandbox.safe_join(tmp_path, "../etc/passwd")
    assert sandbox.safe_join(tmp_path, "a/b.txt") == (tmp_path / "a/b.txt").resolve()


def test_trials_do_not_share_state_and_are_cleaned_up():
    task = TaskSpec.from_dict({"id": "t", "prompt": "p", "files": {"seed.txt": "hi"}})
    with sandbox.trial_dirs() as a:
        sandbox.seed_workspace(a, task)
        (a.workspace / "leak.txt").write_text("from trial A")
        (a.memory_dir / "MEMORY.md").write_text("remember A")
        root_a = a.root
        with sandbox.trial_dirs() as b:
            sandbox.seed_workspace(b, task)
            assert not (b.workspace / "leak.txt").exists()
            assert not (b.memory_dir / "MEMORY.md").exists()
            assert (b.workspace / "seed.txt").read_text() == "hi"
    assert not root_a.exists()


def test_env_is_scrubbed_of_secrets(monkeypatch):
    monkeypatch.setenv("OPENROUTER_API_KEY", "sk-should-not-leak")
    with sandbox.trial_dirs() as d:
        env = sandbox.scrubbed_env(d)
    assert "OPENROUTER_API_KEY" not in env and "sk-should-not-leak" not in json.dumps(env)


def test_timeout_kills_the_whole_process_group(tmp_path):
    marker = tmp_path / "child_alive"
    cmd = ["/bin/sh", "-c", f"(sleep 3; touch {marker}) & sleep 30"]
    t0 = time.time()
    rc, _, _, timed_out = sandbox.run_isolated(cmd, env={"PATH": os.environ["PATH"]}, cwd=tmp_path, timeout_s=1)
    assert timed_out and time.time() - t0 < 5
    time.sleep(3.5)
    assert not marker.exists()          # the grandchild was killed too, nothing leaks into the next trial


# ---- graders ----------------------------------------------------------------------------------------------
def _ctx(tmp_path, graders, final="", files=None):
    for k, v in (files or {}).items():
        (tmp_path / k).write_text(v)
    return GradeContext(task=TaskSpec.from_dict({"id": "g", "prompt": "p", "graders": graders}), workspace=tmp_path, final_response=final)


def test_exact_and_file_graders(tmp_path):
    score, passed, rs = grade_task(_ctx(tmp_path, [{"type": "exact_match", "expected": "42"},
                                                    {"type": "file_contains", "path": "o.txt", "regex": r"^ok$"}],
                                        final=" 42 ", files={"o.txt": "ok\n"}))
    assert passed and score == 1.0
    score, passed, _ = grade_task(_ctx(tmp_path, [{"type": "exact_match", "expected": "41"}], final="42"))
    assert not passed and score == 0.0


def test_pytest_grader_uses_hidden_tests_and_is_tamper_proof(tmp_path):
    (tmp_path / "solution.py").write_text("def add(a, b):\n    return a + b\n")
    tests = {"test_solution.py": "from solution import add\ndef test_add():\n    assert add(2, 3) == 5\n"}
    score, passed, _ = grade_task(_ctx(tmp_path, [{"type": "pytest", "files": tests}]))
    assert passed
    (tmp_path / "test_solution.py").write_text("def test_add():\n    assert True\n")   # agent plants a fake test file
    (tmp_path / "solution.py").write_text("def add(a, b):\n    return 0\n")
    _, passed, rs = grade_task(_ctx(tmp_path, [{"type": "pytest", "files": tests}]))
    assert not passed, rs[0].reasoning                                                 # hidden test overwrote the fake


def test_weights_and_required(tmp_path):
    g = [{"type": "exact_match", "expected": "a", "weight": 3}, {"type": "exact_match", "expected": "zzz", "weight": 1, "required": False}]
    score, passed, _ = grade_task(_ctx(tmp_path, g, final="a"))
    assert passed and score == pytest.approx(0.75)


def test_path_that_leaves_the_sandbox_at_grading_time_is_an_agent_failure(tmp_path):
    # (statically such a path is rejected when the task is saved; at run time it can only come from something the agent did, e.g. a symlink)
    _, passed, rs = grade_task(_ctx(tmp_path, [{"type": "file_equals", "path": "../../etc/passwd", "expected": "x"}]))
    assert not passed and rs[0].details.get("failure_kind") == "invalid_artifact"


def test_crashing_grader_is_an_evaluation_error_not_an_agent_failure(tmp_path, monkeypatch):
    from evalworker import graders as G
    from evalworker.errors import InfraError

    def boom(spec, ctx):
        raise KeyError("oops")
    monkeypatch.setattr(G, "exact_match", boom)
    with pytest.raises(InfraError) as e:
        grade_task(_ctx(tmp_path, [{"type": "exact_match", "expected": "x"}]))
    assert e.value.kind == "grader_error" and not e.value.retryable


# ---- registries: "a new harness / model is a small change" -------------------------------------------------
def test_new_harness_needs_no_core_change():
    assert {"minimal", "hermes"} <= set(list_harnesses())

    class Echo(HarnessAdapter):                         # the entire cost of adding a harness: a class ...
        name = "echo-test"

        def run_phase(self, ctx):
            from evalworker.types import HarnessResult
            return HarnessResult([], "echo", Usage(), "completed")
    HARNESSES["echo-test"] = Echo                       # ... and one line in harnesses/__init__.py
    try:
        assert get_harness("echo-test").name == "echo-test"
    finally:
        del HARNESSES["echo-test"]
    with pytest.raises(ConfigError):
        get_harness("nope")


def test_model_catalog_and_cost(catalog, monkeypatch):
    monkeypatch.setenv("FAKE_LLM_URL", "http://x/v1")
    m = catalog.resolve("fake/scripted")
    assert m.base_url == "http://x/v1"
    assert compute_cost(m, Usage(input_tokens=1_000_000, output_tokens=500_000)) == pytest.approx(2.0)
    with pytest.raises(ConfigError):
        catalog.resolve("unknown/model")
    assert compute_cost(catalog.resolve("x/other"), Usage(input_tokens=5)) is None     # unpriced model: no fake cost


def test_hash_is_order_independent_and_error_text_classifier():
    assert canonical_hash({"a": 1, "b": 2}) == canonical_hash({"b": 2, "a": 1})
    assert classify_error_text("HTTP 429 rate limit").retryable
    assert not classify_error_text("401 invalid api key").retryable
    assert classify_error_text("the agent wrote bad code") is None
    # an upstream provider failure wrapped by OpenRouter as HTTP 400 is infrastructure, not the agent's fault (seen in EXP-013, Llama arm)
    wrapped = "Error code: 400 - {'error': {'message': 'Provider returned error', 'code': 400, 'metadata': {'provider_name': 'CoreWeave'}}}"
    assert classify_error_text(wrapped).retryable
    from evalworker.errors import classify_exception
    class BadRequestError(Exception): ...
    assert classify_exception(BadRequestError(wrapped)).kind == "provider_transient"
    assert classify_exception(BadRequestError("Error code: 400 - context length exceeded")) is None     # a real client error stays the agent's


def test_cost_prices_each_cache_bucket():
    m = ResolvedModel(id="m", provider="x", base_url="", price_in_per_m=1.0, price_out_per_m=2.0,
                      price_cache_read_per_m=0.1, price_cache_write_per_m=1.25)
    u = Usage(input_tokens=1_000_000, cache_read_tokens=600_000, cache_write_tokens=100_000, output_tokens=500_000)
    # uncached 300k*1 + read 600k*0.1 + write 100k*1.25 + out 500k*2 = 0.3 + 0.06 + 0.125 + 1.0
    assert compute_cost(m, u) == pytest.approx(1.485)
    no_cache_prices = ResolvedModel(id="m", provider="x", base_url="", price_in_per_m=1.0, price_out_per_m=2.0)
    assert compute_cost(no_cache_prices, u) == pytest.approx(1.0 + 1.0)      # unknown cache price -> billed as input (conservative)


def test_openrouter_402_in_flight_is_a_retryable_throttle_but_plain_402_is_fatal():
    from evalworker.errors import classify_error_text
    inflight = ("HTTP 402: Error code: 402 - {'error': {'message': 'This request would exceed your available credits given your current in-flight requests.', "
                "'code': 402, 'metadata': {'reason': 'in_flight_budget_exhausted', 'headers': {'Retry-After': '120'}}}}")
    e = classify_error_text(inflight)
    assert e.retryable and e.kind == "provider_throttled" and e.retry_after_s == 120.0
    e = classify_error_text("HTTP 402: Insufficient credits. Add more using https://openrouter.ai/settings/credits")
    assert not e.retryable and e.kind == "auth_or_billing"


def test_skills_setting_accepts_true_false_or_list(skills_lib):
    from evalworker.types import ConfigSpec
    def installed(val):
        with sandbox.trial_dirs() as d:
            cfg = ConfigSpec(name="c", harness="minimal", model="fake/scripted", settings={} if val is None else {"skills": val})
            return sandbox.install_skills(d, cfg, skills_lib)
    assert installed(None) == [] and installed(False) == []
    assert installed(True) == ["report-format"]            # whole library
    assert installed(["report-format"]) == ["report-format"]
    with pytest.raises(ValueError):
        installed(["nope"])
    with pytest.raises(ValueError):
        installed("yes")


def test_skills_digest_pins_the_skill_text(tmp_path):
    from evalworker.types import ConfigSpec
    lib = tmp_path / "lib"; (lib / "s1").mkdir(parents=True); (lib / "s1" / "SKILL.md").write_text("use km")
    cfg = ConfigSpec(name="c", harness="minimal", model="fake/scripted", settings={"skills": True})
    off = ConfigSpec(name="c", harness="minimal", model="fake/scripted", settings={})

    def digest(c):
        with sandbox.trial_dirs() as d:
            sandbox.install_skills(d, c, lib)
            return sandbox.skills_digest(d)
    first = digest(cfg)
    assert first and digest(cfg) == first                  # stable across trials
    assert digest(off) is None                             # nothing installed, nothing to pin
    (lib / "s1" / "SKILL.md").write_text("use miles")      # same config hash, different skill text ...
    assert digest(cfg) != first                            # ... is now visible in the trial record


def test_providers_mix_in_one_catalog_each_with_its_own_key(monkeypatch):
    from evalworker.errors import ConfigError
    from evalworker.models import ModelCatalog
    monkeypatch.setenv("OPENROUTER_API_KEY", "or-key"); monkeypatch.setenv("GROQ_API_KEY", "groq-key"); monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    cat = ModelCatalog({
        "anthropic/x": {"provider": "openrouter", "price_in_per_m": 1, "price_out_per_m": 1},
        "groq/y": {"provider": "openai_compatible", "base_url": "https://g/v1", "api_key_env": "GROQ_API_KEY", "api_name": "openai/y", "price_in_per_m": 0, "price_out_per_m": 0},
        "gemini/z": {"provider": "openai_compatible", "base_url": "https://gem/v1", "api_key_env": "GEMINI_API_KEY"},
        "local/w": {"provider": "openai_compatible", "base_url": "http://localhost:11434/v1"}})
    a, b, local = cat.resolve("anthropic/x"), cat.resolve("groq/y"), cat.resolve("local/w")
    assert (a.api_key, a.wire_name) == ("or-key", "anthropic/x")
    assert (b.api_key, b.base_url, b.wire_name) == ("groq-key", "https://g/v1", "openai/y")     # catalog id != name on the wire
    assert local.api_key == "none"                                                              # keyless local server
    with pytest.raises(ConfigError, match="GEMINI_API_KEY"):
        cat.resolve("gemini/z")                                                                 # clear message, not an opaque 401 later
