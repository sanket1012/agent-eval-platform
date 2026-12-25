"""Hermes Agent adapter. Drives Hermes through its Python library (see docs/spike-hermes.md for why).

Runs inside the worker image, which is built FROM the official Hermes image, so `run_agent` is importable there.
Settings handled: model, toolsets, memory on/off, skills, max steps, temperature (via request_overrides).
"""
from __future__ import annotations

import os
import time
from typing import Any

from ..errors import ConfigError, InfraError, classify_error_text, classify_exception
from ..harness import HarnessAdapter, PhaseContext
from ..mocktools import MockToolbox, make_handler
from ..types import ConfigSpec, HarnessResult, Usage

_DEFAULT_TOOLSETS = ["file", "terminal"]
MOCK_TOOLSET = "task_mock"      # where a task's mock tools are registered (one trial = one process, so the registry starts clean)

# The PLATFORM owns retry/backoff policy. Hermes's defaults keep retrying a dead provider for ~5 minutes
# (3 retries + 5 recovery cycles at 15-60s, then an "offline wait" of up to 6 h), which would surface as a
# wall-clock timeout and be mis-scored as an agent failure. Make it fail fast so outages are reported as infra.
_HERMES_CONFIG = "agent:\n  api_max_retries: 3\n  auto_recovery_cycles: 0\n  offline_wait_minutes: 0\n"
# Hermes hides plugin-style tools behind a tool_search bridge. Mock tools must be offered directly, as in the minimal harness.
_NO_TOOL_SEARCH = "tools:\n  tool_search:\n    enabled: \"off\"\n"


def this_phase(messages: list[dict[str, Any]], prompt: str) -> list[dict[str, Any]]:
    """Hermes returns the whole conversation (the history it was given, then this phase). The trace and the next phase's history must hold
    this phase's messages once: everything from the last user message carrying this phase's prompt. If none is found (a different Hermes
    version that returns only the new messages) everything is kept."""
    for i in range(len(messages) - 1, -1, -1):
        m = messages[i]
        if m.get("role") == "user" and str(m.get("content", "")).strip() == prompt.strip():
            return messages[i:]
    return messages


class HermesHarness(HarnessAdapter):
    name = "hermes"
    tool_kinds = {"memory": "memory_write", "skill_view": "skill_invoked", "skills_list": "skill_list"}

    def validate_config(self, config: ConfigSpec) -> list[str]:
        return []

    def toolsets_for(self, config: ConfigSpec, task: Any = None) -> list[str]:
        ts = list(config.get("toolsets") or _DEFAULT_TOOLSETS)
        if config.get("skills") and "skills" not in ts:
            ts.append("skills")
        # "memory off" removes the toolset instead of using skip_memory alone: with skip_memory the tool stays
        # visible but errors, which would confound the ablation (the agent wastes steps on a broken tool).
        if config.get("memory"):
            if "memory" not in ts:
                ts.append("memory")
        else:
            ts = [t for t in ts if t != "memory"]
        if getattr(task, "disable_builtin_tools", None) == "all":     # every workspace tool; memory and skills stay governed by the config
            ts = [t for t in ts if t in ("memory", "skills")]
        if getattr(task, "tools", None):
            ts.append(MOCK_TOOLSET)
        return ts

    @staticmethod
    def _apply_task_tools(box: MockToolbox, task: Any) -> None:
        """Register the task's mock tools and drop the built-in tools it disables. Safe because every trial runs in its own process."""
        from tools.registry import registry

        for d in box.definitions():
            existing = registry.get_entry(d["name"])
            if existing and existing.toolset != MOCK_TOOLSET:     # (phase 2 of the same trial re-registers its own tools: fine)
                raise ConfigError(f"mock tool {d['name']!r} clashes with a Hermes tool")
            # What the model is served comes from the override (the exact schema). The registered copy is left open so Hermes's own
            # argument checks stay out of the way: validation and error text come from MockToolbox, identical in every harness.
            registry.register(name=d["name"], toolset=MOCK_TOOLSET, emoji="🧪", handler=make_handler(box, d["name"]),
                              schema={"name": d["name"], "description": d["description"], "parameters": {**d["parameters"], "additionalProperties": True}},
                              dynamic_schema_overrides=lambda p=d["parameters"]: {"parameters": p})
        off = task.disable_builtin_tools
        if isinstance(off, list):
            for name in off:
                registry.deregister(name)
                if name == "terminal":
                    registry.deregister("process_manage")     # its companion; useless without a terminal

    def run_phase(self, ctx: PhaseContext) -> HarnessResult:
        from run_agent import AIAgent   # only importable inside the Hermes-based image

        cfg = ctx.config
        timings: dict[str, dict[str, float]] = {}
        box = ctx.toolbox()
        (ctx.dirs.home / "config.yaml").write_text(_HERMES_CONFIG + (_NO_TOOL_SEARCH if box else ""))
        self._apply_task_tools(box, ctx.task)

        def on_start(call_id, name, args, *a, **k):
            timings.setdefault(call_id, {})["start"] = time.time()

        def on_complete(call_id, name, args, result, *a, **k):
            timings.setdefault(call_id, {})["end"] = time.time()

        agent = AIAgent(
            model=ctx.model.wire_name, base_url=ctx.model.base_url, api_key=ctx.model.api_key or "none",
            provider="openrouter" if ctx.model.provider == "openrouter" else None,
            max_iterations=ctx.max_steps, quiet_mode=True, max_tokens=int(cfg.get("max_tokens", 2048)),
            enabled_toolsets=self.toolsets_for(cfg, ctx.task),
            skip_memory=not cfg.get("memory", False),
            skip_context_files=True,
            skip_background_review=not cfg.get("background_review", False),
            run_budget_seconds=ctx.deadline_s,
            request_overrides={"temperature": cfg.get("temperature", 0)},
            tool_start_callback=on_start, tool_complete_callback=on_complete,
        )
        t0 = time.time()
        try:
            # task.session == 'shared': the earlier phases of this one conversation are handed over as history (otherwise a new session)
            res: dict[str, Any] = agent.run_conversation(ctx.prompt, conversation_history=ctx.history or None, task_id=f"{ctx.task.id}-p{ctx.phase_index}")
        except Exception as exc:  # noqa: BLE001
            infra = classify_exception(exc) or classify_error_text(f"{type(exc).__name__}: {exc}")
            if infra:
                raise infra from exc
            return HarnessResult([], "", Usage(latency_s=time.time() - t0), "agent_error", error=f"{type(exc).__name__}: {exc}")

        # Hermes reports UNCACHED input in input_tokens and cache traffic separately (observed: 8 uncached + 18,511
        # cache-read on a 3-call trial). Normalize to total prompt tokens so cost/token comparisons are fair.
        msgs = this_phase(res["messages"], ctx.prompt) if ctx.history else res["messages"]
        cr, cw = res.get("cache_read_tokens", 0) or 0, res.get("cache_write_tokens", 0) or 0
        usage = Usage(input_tokens=(res.get("input_tokens", 0) or 0) + cr + cw, output_tokens=res.get("output_tokens", 0),
                      cache_read_tokens=cr, cache_write_tokens=cw, reasoning_tokens=res.get("reasoning_tokens", 0),
                      api_calls=res.get("api_calls", 0), latency_s=time.time() - t0,
                      steps=sum(1 for m in msgs if m.get("role") == "assistant" and m.get("tool_calls")))
        meta = {"hermes_exit": res.get("turn_exit_reason"), "hermes_reported_cost_usd": res.get("estimated_cost_usd"),
                "session_id": res.get("session_id"), "toolsets": self.toolsets_for(cfg, ctx.task), "mock_tools": box.names}
        if res.get("failed") or (not res.get("completed") and res.get("error")):
            err = str(res.get("error") or "hermes reported failure")
            infra = classify_error_text(err)
            if infra:
                raise infra
            return HarnessResult(msgs, res.get("final_response") or "", usage, "agent_error", error=err, tool_timings=timings, meta=meta)
        if res.get("completed"):
            exit_reason = "completed"
        elif time.time() - t0 >= ctx.deadline_s - 2:
            exit_reason = "timeout"
        else:
            exit_reason = "step_limit"
        return HarnessResult(msgs, res.get("final_response") or "", usage, exit_reason, tool_timings=timings, meta=meta)
