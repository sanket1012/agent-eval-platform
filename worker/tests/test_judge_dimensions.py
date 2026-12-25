"""LLM judge: criterion dimensions, mandatory criteria, evidence validation, grounding, not-applicable handling and the
per-dimension numbers. Everything runs against the scripted fake server (zero spend)."""
import json
import os

import pytest

from conftest import make_config
from evalworker.errors import InfraError
from evalworker.executor import _grade, execute_trial as _execute_trial
from evalworker.graders import GradeContext, grade_task
from evalworker.graders import llm_judge as lj
from evalworker.types import TaskSpec

AGENT_UID = 20000 if os.geteuid() == 0 else None


def ev(cid, met):
    return f"the submission {'covers' if met else 'lacks'} what criterion {cid} asks for"


def reply(**met):
    return json.dumps({"criteria": [{"id": k, "evidence": ev(k, v), "met": v} for k, v in met.items()]})


def crit(cid, dim="custom", required=False):
    c = {"id": cid, "text": f"criterion {cid}", "dimension": dim}
    if required:
        c["required"] = True
    return c


def ctx_for(tmp_path, catalog, criteria, final="a submission", events=None, **grader):
    spec = {"type": "llm_judge", "model": "fake/scripted", "criteria": criteria, **grader}
    task = TaskSpec.from_dict({"id": "j", "prompt": "do it", "graders": [spec], "files": {"ref.md": "REFERENCE-TEXT"}})
    return GradeContext(task=task, workspace=tmp_path, final_response=final, catalog=catalog, events=events or [])


@pytest.fixture(autouse=True)
def cache(tmp_path, monkeypatch):
    monkeypatch.setenv("JUDGE_CACHE_DIR", str(tmp_path / "cache"))


def run(ctx):
    score, passed, rs = grade_task(ctx)
    return score, passed, rs[0]


TOOL_EVENTS = [
    {"kind": "tool_call", "tool_name": "lookup_order", "tool_call_id": "c1", "arguments": {"order_id": "A-100"}},
    {"kind": "tool_result", "tool_name": "lookup_order", "tool_call_id": "c1", "result": '{"status": "delivered", "total_usd": 49.9}', "is_error": False},
    {"kind": "tool_call", "tool_name": "terminal", "tool_call_id": "c2", "arguments": {"command": "echo hi"}},
    {"kind": "tool_result", "tool_name": "terminal", "tool_call_id": "c2", "result": "hi", "is_error": False},
]


# ---- defaults and backward compatibility ---------------------------------------------------------------------------
def test_plain_string_and_dimensionless_criteria_default_to_custom_and_optional():
    out = lj.normalize_criteria(["plain", {"id": "b", "text": "dict"}])
    assert [(c["dimension"], c["required"]) for c in out] == [("custom", False), ("custom", False)]


def test_legacy_criteria_send_the_validated_prompt_unchanged(tmp_path, catalog, llm_factory):
    llm = llm_factory([{"text": reply(a=True, b=True)}])
    run(ctx_for(tmp_path, catalog, [{"id": "a", "text": "criterion a"}, {"id": "b", "text": "criterion b"}]))
    msgs = llm.requests[0]["messages"]
    assert msgs[0]["content"] == lj.SYSTEM_PROMPT                                  # the prompt the validation evidence was gathered with
    assert "dimension" not in msgs[1]["content"] and "TOOL RESPONSES" not in msgs[1]["content"]


def test_dimensions_use_the_extended_prompt_and_appear_per_criterion(tmp_path, catalog, llm_factory):
    llm = llm_factory([{"text": reply(a=True, b=True)}])
    run(ctx_for(tmp_path, catalog, [crit("a", "factual_correctness"), crit("b")]))
    sys_p, user = (m["content"] for m in llm.requests[0]["messages"])
    assert sys_p == lj.SYSTEM_PROMPT_EXTENDED and "factual_correctness: the facts" in sys_p
    assert "- id: a\n  dimension: factual_correctness\n  criterion: criterion a" in user
    assert "- id: b\n  criterion: criterion b" in user                              # custom criteria carry no dimension line


def test_unknown_dimension_and_bad_required_are_rejected():
    with pytest.raises(ValueError, match="unknown dimension"):
        lj.normalize_criteria([{"id": "a", "text": "x", "dimension": "vibes"}])
    with pytest.raises(ValueError, match="'required' must be true or false"):
        lj.normalize_criteria([{"id": "a", "text": "x", "required": "yes"}])


# ---- mandatory criteria and the threshold --------------------------------------------------------------------------
def test_a_failed_required_criterion_fails_the_grader_whatever_the_score(tmp_path, catalog, llm_factory):
    llm_factory([{"text": reply(pay=False, d1=True, d2=True, d3=True, d4=True)}])
    score, passed, r = run(ctx_for(tmp_path, catalog, [crit("pay", "factual_correctness", True), crit("d1"), crit("d2"), crit("d3"), crit("d4")], pass_threshold=0.8))
    assert score == pytest.approx(0.8) and not passed                              # 0.8 would pass the threshold on its own
    assert r.details["failure"]["required_failed"] == ["pay"] and not r.details["failure"]["below_threshold"]
    assert "required criteria not met: pay" in r.reasoning


def test_optional_criterion_may_fail_if_the_threshold_still_holds(tmp_path, catalog, llm_factory):
    llm_factory([{"text": reply(pay=True, d1=True, d2=True, d3=True, opt=False)}])
    _, passed, r = run(ctx_for(tmp_path, catalog, [crit("pay", "factual_correctness", True), crit("d1"), crit("d2"), crit("d3"), crit("opt", "completeness")], pass_threshold=0.8))
    assert passed and r.details["failure"] == {"required_failed": [], "required_unevaluable": [], "below_threshold": False, "score": 0.8}


def test_all_required_met_but_score_below_threshold_still_fails(tmp_path, catalog, llm_factory):
    llm_factory([{"text": reply(pay=True, a=False, b=False, c=True)}])
    score, passed, r = run(ctx_for(tmp_path, catalog, [crit("pay", required=True), crit("a"), crit("b"), crit("c")], pass_threshold=0.8))
    assert score == 0.5 and not passed and r.details["failure"]["below_threshold"] and "below pass_threshold" in r.reasoning


def test_default_threshold_is_unchanged_all_applicable_criteria_must_pass(tmp_path, catalog, llm_factory):
    llm_factory([{"text": reply(a=True, b=False)}])
    assert not run(ctx_for(tmp_path, catalog, [crit("a"), crit("b")]))[1]


def test_grader_level_required_flag_still_decides_the_task_verdict(tmp_path, catalog, llm_factory):
    """Criterion-level `required` is new; the grader-level `required` (must this grader pass for the task to pass) is untouched."""
    llm_factory([{"text": reply(a=False)}])
    ctx = ctx_for(tmp_path, catalog, [crit("a")])
    ctx.task.graders[0]["required"] = False
    score, passed, results = grade_task(ctx)
    assert passed and not results[0].passed


# ---- evidence validation -------------------------------------------------------------------------------------------
@pytest.mark.parametrize("evidence", ["", "   ", None, "met", "Not met.", "yes", "the criterion is met", "ok"])
def test_evidence_that_is_missing_or_just_restates_the_verdict_is_invalid(evidence):
    assert lj.evidence_problem(evidence, "anything") is not None


def test_fabricated_quote_is_invalid_but_real_quotes_and_paraphrase_pass():
    hay = "The invoice total is $1,240.00 and it is due on 2026-02-01."
    assert lj.evidence_problem('The submission says "the invoice total is $1,240.00".', hay) is None
    assert lj.evidence_problem("The submission states the total and the due date correctly.", hay) is None      # paraphrase is fine
    assert "not in the submission" in lj.evidence_problem('It says "the total is $9,999.00 exactly".', hay)
    assert lj.evidence_problem('It says "the invoice total ... due on 2026-02-01".', hay) is None               # ellipsis splits the quote


def test_missing_evidence_triggers_the_retry_then_passes(tmp_path, catalog, llm_factory):
    bad = json.dumps({"criteria": [{"id": "a", "evidence": "", "met": True}]})
    llm = llm_factory([{"text": bad}, {"text": reply(a=True)}])
    _, passed, _ = run(ctx_for(tmp_path, catalog, [crit("a")]))
    assert passed and len(llm.requests) == 2
    assert "evidence is missing or empty" in llm.requests[1]["messages"][1]["content"]       # the judge is told what was wrong


def test_fabricated_quote_triggers_the_retry(tmp_path, catalog, llm_factory):
    bad = json.dumps({"criteria": [{"id": "a", "evidence": 'It says "payable amount is 12,000 euros".', "met": True}]})
    llm = llm_factory([{"text": bad}, {"text": reply(a=True)}])
    assert run(ctx_for(tmp_path, catalog, [crit("a")]))[1] and len(llm.requests) == 2


def test_unusable_evidence_twice_is_an_infrastructure_error_not_an_agent_failure(tmp_path, catalog, llm_factory):
    llm_factory([{"text": json.dumps({"criteria": [{"id": "a", "evidence": "met", "met": True}]})}])
    ctx = ctx_for(tmp_path, catalog, [crit("a")])
    with pytest.raises(InfraError) as e:
        grade_task(ctx)
    assert e.value.kind == "judge_evidence" and e.value.retryable
    out = _grade(ctx.task, tmp_path, uid=None, final="x", events=[], messages=[], usage={}, outcome="completed", secrets=[], meta={}, catalog=catalog)
    assert out.status == "retry" and out.score is None and out.error_class == "judge_evidence"    # handed back to the queue; never scored as a fail


# ---- grounding ------------------------------------------------------------------------------------------------------
def test_tool_response_text_uses_the_trace_filters_by_tool_and_truncates():
    text, n = lj.tool_response_text(TOOL_EVENTS, True)
    assert n == 2 and 'lookup_order({"order_id": "A-100"})' in text and "total_usd" in text and "hi" in text
    text, n = lj.tool_response_text(TOOL_EVENTS, ["lookup_order"])
    assert n == 1 and "echo hi" not in text and "returned: hi" not in text
    assert lj.tool_response_text(TOOL_EVENTS, ["all"])[1] == 2
    assert lj.tool_response_text(TOOL_EVENTS, None) == ("", 0) and lj.tool_response_text(TOOL_EVENTS, ["never_called"]) == ("", 0)
    big = [{"kind": "tool_result", "tool_name": "t", "tool_call_id": str(i), "result": "x" * 5000} for i in range(5)]
    assert len(lj.tool_response_text(big, True)[0]) < lj.MAX_TOOL_TEXT_CHARS + 40


def test_groundedness_is_judged_against_actual_tool_responses(tmp_path, catalog, llm_factory):
    llm = llm_factory([{"text": reply(grounded=True, total=True)}])
    ctx = ctx_for(tmp_path, catalog, [crit("grounded", "groundedness"), crit("total", "factual_correctness")], final="Your order A-100 was delivered; total 49.9.",
                  events=TOOL_EVENTS, grounding={"tool_responses": ["lookup_order"]})
    _, passed, r = run(ctx)
    user = llm.requests[0]["messages"][1]["content"]
    assert passed and "## TOOL RESPONSES\n<<<TOOLS" in user and '"total_usd": 49.9' in user
    assert "echo hi" not in user                                                  # the filter kept the unrelated terminal call out
    assert r.details["grounding"] == {"reference_files": False, "tool_responses": 1, "reference_data": False}
    assert r.details["dimensions"]["groundedness"] == {"passed": 1, "applicable": 1, "not_applicable": 0, "score": 1.0}


def test_groundedness_against_reference_files_and_reference_data(tmp_path, catalog, llm_factory):
    llm = llm_factory([{"text": reply(g=True)}])
    run(ctx_for(tmp_path, catalog, [crit("g", "groundedness")], material_files=["ref.md"], grounding={"reference_data": "TRUSTED-FACT-42"}))
    user = llm.requests[0]["messages"][1]["content"]
    assert "REFERENCE-TEXT" in user and "## REFERENCE DATA\n<<<REFERENCE\nTRUSTED-FACT-42" in user


def test_groundedness_without_grounding_evidence_is_not_applicable_and_not_scored(tmp_path, catalog, llm_factory):
    """The tool was configured as a source but never called: nothing to ground against. N/A, not an arbitrary score, and not sent to the judge."""
    llm = llm_factory([{"text": reply(total=True)}])
    ctx = ctx_for(tmp_path, catalog, [crit("grounded", "groundedness"), crit("total", "factual_correctness")], events=[], grounding={"tool_responses": True})
    score, passed, r = run(ctx)
    assert passed and score == 1.0                                                 # score is over the ONE applicable criterion
    by = {c["id"]: c for c in r.details["criteria"]}
    assert by["grounded"]["verdict"] == "not_applicable" and by["grounded"]["met"] is None and "could not be evaluated" in by["grounded"]["evidence"]
    assert "criterion grounded" not in llm.requests[0]["messages"][1]["content"]
    assert r.details["dimensions"]["groundedness"] == {"passed": 0, "applicable": 0, "not_applicable": 1, "score": None}
    assert "not applicable: grounded" in r.reasoning


def test_required_criterion_that_cannot_be_evaluated_fails_closed_and_says_why(tmp_path, catalog, llm_factory):
    llm_factory([{"text": reply(total=True)}])
    ctx = ctx_for(tmp_path, catalog, [crit("grounded", "groundedness", True), crit("total")], events=[], grounding={"tool_responses": True})
    score, passed, r = run(ctx)
    assert not passed and score == 1.0                                             # everything evaluable was met; the mandatory one is unverifiable
    assert r.details["failure"]["required_unevaluable"] == ["grounded"]
    assert "could not be evaluated" in r.reasoning and "grounded" in r.reasoning


def test_nothing_evaluable_never_passes_and_costs_nothing(tmp_path, catalog, llm_factory):
    llm = llm_factory([{"text": reply(a=True)}])
    _, passed, r = run(ctx_for(tmp_path, catalog, [crit("g", "groundedness")], events=[], grounding={"tool_responses": True}))
    assert not passed and llm.requests == [] and "no criterion could be evaluated" in r.reasoning


def test_missing_submission_fails_applicable_criteria_so_dimension_metrics_do_not_drop_the_trial(tmp_path, catalog, llm_factory):
    llm = llm_factory([{"text": reply(a=True)}])
    _, passed, r = run(ctx_for(tmp_path, catalog, [crit("a", "completeness")], source="file:nope.md"))
    assert not passed and llm.requests == [] and "does not exist" in r.reasoning and r.details["skipped"]
    assert r.details["dimensions"]["completeness"] == {"passed": 0, "applicable": 1, "not_applicable": 0, "score": 0.0}


# ---- per-dimension numbers ------------------------------------------------------------------------------------------
def test_each_dimension_is_scored_separately_as_passed_over_applicable(tmp_path, catalog, llm_factory):
    llm_factory([{"text": reply(f1=True, f2=False, c1=True, r1=False, x=True)}])
    ctx = ctx_for(tmp_path, catalog, [crit("f1", "factual_correctness"), crit("f2", "factual_correctness"), crit("c1", "completeness"),
                                      crit("r1", "relevance"), crit("x"), crit("g", "groundedness")], grounding={"tool_responses": True}, events=[])
    d = run(ctx)[2].details["dimensions"]
    assert d["factual_correctness"]["score"] == 0.5 and (d["factual_correctness"]["passed"], d["factual_correctness"]["applicable"]) == (1, 2)
    assert d["completeness"]["score"] == 1.0 and d["relevance"]["score"] == 0.0 and d["custom"]["score"] == 1.0
    assert d["groundedness"]["score"] is None                                      # not applicable: no score at all
    assert "completeness" in d and "composite" not in json.dumps(d)                # no combined quality number


# ---- saving-time validation -----------------------------------------------------------------------------------------
def problems(**over):
    spec = {"type": "llm_judge", "criteria": [crit("a")], **over}
    return lj.judge_problems(spec, {"ref.md": "x"}, {"lookup_order", "terminal"})


def test_judge_spec_problems():
    assert problems() == []
    assert any("unknown dimension" in p for p in problems(criteria=[{"id": "a", "text": "x", "dimension": "tone"}]))
    assert any("pass_threshold" in p for p in problems(pass_threshold=0)) and any("pass_threshold" in p for p in problems(pass_threshold=1.5))
    assert any("not a file of the task" in p for p in problems(material_files=["missing.md"]))
    assert any("unknown key" in p for p in problems(grounding={"rag": True}))
    assert any("unknown tool" in p for p in problems(grounding={"tool_responses": ["nope"]}))
    assert any("source" in p for p in problems(source="stdout"))
    assert any("needs a grounding source" in p for p in problems(criteria=[crit("g", "groundedness")]))
    assert problems(criteria=[crit("g", "groundedness")], material_files=["ref.md"]) == []
    assert problems(criteria=[crit("g", "groundedness")], grounding={"tool_responses": ["lookup_order"]}) == []
    assert problems(criteria=[crit("g", "groundedness")], grounding={"reference_data": "fact"}) == []


def test_validate_task_runs_the_judge_checks(catalog):
    from evalworker.errors import ConfigError
    from evalworker.mocktools import validate_task
    bad = TaskSpec.from_dict({"id": "j", "prompt": "p", "graders": [{"type": "llm_judge", "criteria": [crit("g", "groundedness")]}]})
    with pytest.raises(ConfigError, match="groundedness criterion needs a grounding source"):
        validate_task(bad)


# ---- the whole flow -------------------------------------------------------------------------------------------------
def test_full_flow_agent_uses_a_tool_writes_a_reply_and_the_judge_grades_it_against_the_tool_response(llm_factory, catalog, monkeypatch):
    from conftest import SECRET
    monkeypatch.setenv("OPENROUTER_API_KEY", SECRET)
    task = {"id": "order-reply", "prompt": "Look up order A-100 and write reply.md telling the customer its status and total.",
            "limits": {"max_steps": 8, "timeout_s": 60}, "disable_builtin_tools": ["terminal", "read_file", "list_dir", "patch", "search_files", "process_manage"],
            "tools": [{"name": "lookup_order", "description": "Look up an order.", "parameters": {"type": "object", "properties": {"order_id": {"type": "string"}}, "required": ["order_id"]},
                       "responses": [{"when": {"order_id": "A-100"}, "returns": {"status": "delivered", "total_usd": 49.9}}, {"error": "order not found"}]}],
            "graders": [{"type": "file_exists", "path": "reply.md"},
                        {"type": "llm_judge", "model": "fake/scripted", "source": "file:reply.md", "pass_threshold": 0.75,
                         "grounding": {"tool_responses": ["lookup_order"]},
                         "criteria": [{"id": "status", "dimension": "factual_correctness", "required": True, "text": "States that the order was delivered."},
                                      {"id": "total", "dimension": "factual_correctness", "text": "States the total of 49.9 USD."},
                                      {"id": "invented", "dimension": "groundedness", "required": True, "text": "Contains no order detail that the order lookup did not return."},
                                      {"id": "on_topic", "dimension": "relevance", "text": "Stays on the order status."}]}]}
    judge_reply = json.dumps({"criteria": [
        {"id": "status", "evidence": 'The reply says "your order was delivered".', "met": True},
        {"id": "total", "evidence": 'The reply says "total 49.9 USD".', "met": True},
        {"id": "invented", "evidence": "Every detail matches the lookup result: delivered and 49.9.", "met": True},
        {"id": "on_topic", "evidence": "The reply only talks about this order.", "met": True}]})
    llm = llm_factory([{"tool": "lookup_order", "args": {"order_id": "A-100"}},
                       {"tool": "write_file", "args": {"path": "reply.md", "content": "Hello, your order was delivered. total 49.9 USD."}},
                       {"text": "done"}, {"text": judge_reply}])
    o = _execute_trial(task, make_config("minimal"), catalog, uid=AGENT_UID)
    assert o.status == "done" and o.passed
    j = next(g for g in o.grader_results if g["grader"] == "llm_judge")
    assert j["details"]["grounding"]["tool_responses"] == 1
    assert j["details"]["dimensions"]["factual_correctness"]["score"] == 1.0 and j["details"]["dimensions"]["groundedness"]["score"] == 1.0
    judge_user = llm.requests[-1]["messages"][1]["content"]
    assert '"total_usd": 49.9' in judge_user and "Hello, your order was delivered" in judge_user
    assert [c["verdict"] for c in j["details"]["criteria"]] == ["pass"] * 4
    assert o.usage["judge_cost_usd"] > 0

    # same task, but the agent never looks the order up: groundedness has no evidence, so the required criterion cannot be evaluated -> fail
    llm2 = llm_factory([{"tool": "write_file", "args": {"path": "reply.md", "content": "Your order is on its way."}}, {"text": "done"},
                        {"text": json.dumps({"criteria": [{"id": "status", "evidence": "The reply says the order is on its way, not delivered.", "met": False},
                                                          {"id": "total", "evidence": "No total is given anywhere in the reply.", "met": False},
                                                          {"id": "on_topic", "evidence": "The reply only talks about the order.", "met": True}]})}])
    o2 = _execute_trial(task, make_config("minimal"), catalog, uid=AGENT_UID)
    j2 = next(g for g in o2.grader_results if g["grader"] == "llm_judge")
    assert o2.status == "done" and not o2.passed
    assert j2["details"]["failure"]["required_failed"] == ["status"] and j2["details"]["failure"]["required_unevaluable"] == ["invented"]
    assert "invented" not in llm2.requests[-1]["messages"][1]["content"].split("## CRITERIA")[1]
