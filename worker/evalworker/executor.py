"""Runs one trial attempt end to end: sandbox -> runner subprocess -> grading -> a plain-dict outcome.

execute_trial() never raises for trial-level problems; it returns an Outcome telling the queue what to do:
  status='done'   agent ran and was scored (including agent failures and timeouts)
  status='retry'  infrastructure problem, try again with backoff
  status='error'  infrastructure problem that will not fix itself (auth, billing, bad config)
"""
from __future__ import annotations

import json
import os
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .errors import ConfigError, InfraError
from .graders import GradeContext, grade_task
from .harness import get_harness
from .mocktools import validate_task
from .models import ModelCatalog
from .sandbox import hand_over, install_skills, run_isolated, scrubbed_env, seed_workspace, skills_digest, trial_dirs
from .trace import redact
from .types import ConfigSpec, TaskSpec

SKILL_LIBRARY = Path(os.environ.get("SKILL_LIBRARY", "/opt/private/skills"))


@dataclass
class Outcome:
    status: str                       # done | retry | error
    outcome: str | None = None        # completed | step_limit | token_budget | timeout | agent_error
    error_class: str | None = None
    error_message: str | None = None
    score: float | None = None
    passed: bool | None = None
    grader_results: list[dict[str, Any]] = field(default_factory=list)
    usage: dict[str, Any] = field(default_factory=dict)
    events: list[dict[str, Any]] = field(default_factory=list)
    messages: list[Any] = field(default_factory=list)
    meta: dict[str, Any] = field(default_factory=dict)
    retry_after_s: float | None = None     # provider-requested minimum wait before the next attempt


def execute_trial(task_d: dict[str, Any], config_d: dict[str, Any], catalog: ModelCatalog, *,
                  skill_library: Path = SKILL_LIBRARY, keep_dirs: bool = False,
                  extra_env: dict[str, str] | None = None, uid: int | None = None) -> Outcome:
    try:
        task, config = TaskSpec.from_dict(task_d), ConfigSpec.from_dict(config_d)
        harness = get_harness(config.harness)
        problems = harness.validate_config(config)
        if problems:
            raise ConfigError("; ".join(problems))
        model = catalog.resolve(config.model)
        validate_task(task)
    except ConfigError as exc:
        return Outcome("error", error_class="config", error_message=str(exc))

    timeout_s = task.limits.timeout_s
    with trial_dirs(keep=keep_dirs) as dirs:
        try:
            seed_workspace(dirs, task)
            installed = install_skills(dirs, config, skill_library)
            skills_meta = {"installed": installed, "digest": skills_digest(dirs)}
            hand_over(dirs, uid)
        except (ValueError, OSError) as exc:
            return Outcome("error", error_class="config", error_message=f"sandbox setup failed: {exc}")

        req = {"task": task.to_dict(), "config": config.to_dict(), "root": str(dirs.root),
               "timeout_s": timeout_s, "uid": uid, "model": {**model.__dict__}}
        rc, stdout, stderr, timed_out = run_isolated(
            [sys.executable, "-m", "evalworker.trial_runner"], env=scrubbed_env(dirs, {"PYTHONPATH": os.environ.get("PYTHONPATH", ""), **(extra_env or {})}),
            cwd=dirs.root, timeout_s=timeout_s + 30, stdin_data=json.dumps(req), uid=uid)
        result_path = dirs.out / "result.json"

        if timed_out and not result_path.exists():
            # Wall-clock timeout: the agent was too slow. That is a property of the agent+config, so it is scored
            # (state-based graders still see whatever it managed to write) rather than retried.
            return _grade(task, dirs.workspace, uid=uid, final="", events=[], messages=[], usage={"latency_s": float(timeout_s)},
                          outcome="timeout", secrets=[model.api_key], meta={"note": "killed at wall-clock limit", "skills": skills_meta}, catalog=catalog)

        if not result_path.exists():
            return Outcome("retry", error_class="runner_crash", error_message=(stderr or stdout or f"exit {rc}")[-1500:])
        res = json.loads(result_path.read_text())
        if not res["ok"]:
            if res.get("infra"):
                return Outcome("retry" if res.get("retryable") else "error", error_class=res.get("kind", "infra"), error_message=res["error"],
                               retry_after_s=res.get("retry_after_s"))
            if res.get("config"):
                return Outcome("error", error_class="config", error_message=res["error"])
            return Outcome("retry", error_class="runner_exception", error_message=res["error"] + "\n" + res.get("traceback", ""))

        outcome = "agent_error" if res["exit_reason"] == "agent_error" else res["exit_reason"]
        return _grade(task, dirs.workspace, uid=uid, final=res["final_response"], events=res["events"], messages=res["messages"],
                      usage=res["usage"], outcome=outcome, secrets=[model.api_key], meta={**res["meta"], "skills": skills_meta}, error=res.get("error"), catalog=catalog,
                      mock_state=res.get("mock_state"))


def _grade(task: TaskSpec, workspace: Path, *, uid: int | None, final: str, events: list, messages: list, usage: dict, outcome: str,
           secrets: list[str], meta: dict, error: str | None = None, catalog: ModelCatalog | None = None,
           mock_state: dict[str, Any] | None = None) -> Outcome:
    try:
        score, passed, results = grade_task(GradeContext(task=task, workspace=workspace, final_response=final, events=events, uid=uid,
                                                         catalog=catalog, mock_state=mock_state))
    except InfraError as exc:
        # The JUDGE or a grader (not the agent) failed. Never score this as an agent failure: retry if it may pass, then exclude.
        return Outcome("retry" if exc.retryable else "error", error_class=exc.kind, error_message=f"grading failed: {exc}", retry_after_s=exc.retry_after_s)
    except ConfigError as exc:
        return Outcome("error", error_class="config", error_message=f"grading failed: {exc}")
    events = redact(events, secrets)
    # Judge spend is platform overhead, reported separately from the agent's cost (which is what configs are compared on).
    usage = {**usage, "judge_cost_usd": sum(r.details.get("judge_cost_usd", 0.0) for r in results),
             "judge_tokens": sum(r.details.get("judge_tokens", 0) for r in results)}
    if mock_state is not None:
        meta = {**meta, "mock_state": mock_state}       # the final state, for inspection next to the trace
    return Outcome("done", outcome=outcome, error_message=error, score=score, passed=passed,
                   grader_results=redact([r.__dict__ for r in results], secrets), usage=usage, events=events,
                   messages=redact(json.loads(json.dumps(messages, default=str)), secrets), meta=redact(meta, secrets))   # every stored trace part, not only events
