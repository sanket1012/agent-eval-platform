"""OpenAI Agents SDK adapter (`openai-agents`). The SDK's own run loop (`Runner.run`) drives the model; everything else is shared with the minimal harness.

What is shared on purpose (so a difference against `minimal` is the SDK's loop, not the tools): the workspace/memory/skill tools and their
schemas, the system prompt, the tool-selection rules (`_tools_for`) and the mock toolbox. This class subclasses MinimalHarness for exactly that.

Adapter decisions, each of which a different choice would have turned into a silent bias:
  * Chat Completions model (`OpenAIChatCompletionsModel`), not the Responses API: OpenRouter and the other catalog providers speak Chat Completions.
  * `strict_json_schema=False`: the default (True) makes the SDK rewrite every tool schema, so the model would see a different schema than in the other harnesses.
  * Tracing is switched off. By default the SDK uploads every run's prompts and tool results to OpenAI's tracing service.
  * Tool calls run one at a time, in the order the model made them (`max_function_tool_concurrency=1`; the SDK default runs them concurrently).
    Mock-tool trajectories are order-sensitive.
  * A call to a tool that was not offered (a disabled built-in, a hallucinated name) gets `{"error": "unknown tool 'x'"}` back and the run goes on,
    the same text and behaviour as the minimal loop. The SDK's default is to end the run with `ModelBehaviorError`.
  * The trace is recorded by our own hooks as the run goes, not read from the result at the end, so a timeout, a step limit or a crash keeps the partial trace.
  * Not reported by the SDK: cache-write tokens (always 0 here).
"""
from __future__ import annotations

import asyncio
import json
import os
import time
from typing import Any

from ..errors import ConfigError, InfraError, classify_exception
from ..harness import PhaseContext
from ..mocktools import MockToolbox
from ..sandbox import scrubbed_env
from ..types import HarnessResult, Usage
from .minimal import _TOOL_DEFS, MinimalHarness

# Must be set before `agents` is imported: the SDK installs its OpenAI trace exporter at import time.
os.environ.setdefault("OPENAI_AGENTS_DISABLE_TRACING", "1")


class _TokenBudget(Exception):
    """Raised from a hook when the config's `max_total_tokens` is used up (the SDK has no such limit of its own)."""


def _get(obj: Any, key: str, default: Any = None) -> Any:
    return obj.get(key, default) if isinstance(obj, dict) else getattr(obj, key, default)


def assistant_message(output_items: list[Any]) -> dict[str, Any]:
    """One model response (a list of Responses-style output items) -> one OpenAI chat message.
    Text parts are joined; each function call becomes a `tool_calls` entry; reasoning items are dropped."""
    text, calls = [], []
    for item in output_items:
        kind = _get(item, "type")
        if kind == "message":
            for part in _get(item, "content") or []:
                piece = _get(part, "text") or _get(part, "refusal")
                if piece:
                    text.append(piece)
        elif kind == "function_call":
            calls.append({"id": _get(item, "call_id"), "type": "function",
                          "function": {"name": _get(item, "name"), "arguments": _get(item, "arguments") or "{}"}})
    msg: dict[str, Any] = {"role": "assistant", "content": "".join(text) or None}
    if calls:
        msg["tool_calls"] = calls
    return msg


class OpenAIAgentsHarness(MinimalHarness):
    name = "openai-agents"          # tool_kinds, validate_config and the tool set are inherited from MinimalHarness

    def run_phase(self, ctx: PhaseContext) -> HarnessResult:
        from agents import Agent, FunctionTool, ModelSettings, RunConfig, Runner, RunHooks, ToolExecutionConfig, set_tracing_disabled
        from agents.exceptions import MaxTurnsExceeded, ModelBehaviorError
        from agents.models.openai_chatcompletions import OpenAIChatCompletionsModel
        from openai import AsyncOpenAI

        set_tracing_disabled(True)
        if ctx.history:     # the SDK takes Responses-style input items; converting chat-completions history was not built or tested
            raise ConfigError("openai-agents does not support tasks with session: shared yet (use the minimal or hermes harness)")
        cfg, dirs = ctx.config, ctx.dirs
        tools = self._tools_for(cfg, ctx.task)
        box = ctx.toolbox()
        system = self._system_prompt(ctx, tools)
        env = scrubbed_env(dirs)
        token_budget = cfg.get("max_total_tokens")

        messages: list[dict[str, Any]] = [{"role": "user", "content": ctx.prompt}]
        usage, timings = Usage(), {}
        t_start = time.time()
        meta = {"system_prompt": system, "tools": tools, "mock_tools": box.names, "sdk": "openai-agents"}

        # ---- recording: everything the trace needs is captured here, as it happens ---------------------------------------
        def backfill(items: list[Any]) -> None:
            """Tool results the SDK produced itself (the answer to a call to an unknown tool) never pass through our tool wrappers. They
            are in the SDK's item list, so add any that are missing."""
            have = {m.get("tool_call_id") for m in messages if m["role"] == "tool"}
            for it in items:
                if _get(it, "type") == "function_call_output" and _get(it, "call_id") not in have:
                    out = _get(it, "output")
                    messages.append({"role": "tool", "tool_call_id": _get(it, "call_id"), "content": out if isinstance(out, str) else json.dumps(out)})

        class Recorder(RunHooks):
            async def on_llm_start(self, context, agent, system_prompt, input_items):
                backfill(input_items)
                if token_budget and usage.total_tokens >= token_budget:
                    raise _TokenBudget()

            async def on_llm_end(self, context, agent, response):
                usage.api_calls += 1
                u = response.usage
                usage.input_tokens += u.input_tokens or 0           # OpenAI-style: already includes cached tokens
                usage.output_tokens += u.output_tokens or 0
                usage.cache_read_tokens += getattr(u.input_tokens_details, "cached_tokens", 0) or 0
                usage.reasoning_tokens += getattr(u.output_tokens_details, "reasoning_tokens", 0) or 0
                msg = assistant_message(response.output)
                messages.append(msg)
                if msg.get("tool_calls"):
                    usage.steps += 1

        def unknown_tool(args: Any) -> str | None:
            if args.kind != "tool_not_found":
                return None
            return json.dumps({"error": f"unknown tool {args.tool_name!r}"})     # what the minimal loop answers, so the model sees the same text

        def make_tool(name: str, description: str, parameters: dict[str, Any], run) -> Any:
            async def invoke(tool_ctx, raw_args: str) -> str:
                call_id = tool_ctx.tool_call_id
                timings[call_id] = {"start": time.time()}
                result = await asyncio.to_thread(run, raw_args)
                timings[call_id]["end"] = time.time()
                messages.append({"role": "tool", "tool_call_id": call_id, "name": name, "content": result})
                return result
            return FunctionTool(name=name, description=description, params_json_schema=parameters,
                                on_invoke_tool=invoke, strict_json_schema=False)

        sdk_tools = [make_tool(t, _TOOL_DEFS[t]["description"], _TOOL_DEFS[t]["parameters"],
                               lambda raw, t=t: self._exec(t, raw, tools, ctx, env)) for t in tools]
        sdk_tools += [make_tool(d["name"], d["description"], d["parameters"], lambda raw, n=d["name"]: box.call(n, raw))
                      for d in box.definitions()]

        client = AsyncOpenAI(base_url=ctx.model.base_url, api_key=ctx.model.api_key or "none", max_retries=2, timeout=120)
        agent = Agent(name="agent", instructions=system, tools=sdk_tools,
                      model=OpenAIChatCompletionsModel(model=ctx.model.wire_name, openai_client=client),
                      model_settings=ModelSettings(temperature=cfg.get("temperature", 0), max_tokens=int(cfg.get("max_tokens", 2048))))

        run_config = RunConfig(tracing_disabled=True, tool_not_found_behavior="return_error_to_model", tool_error_formatter=unknown_tool,
                               tool_execution=ToolExecutionConfig(max_function_tool_concurrency=1))

        async def go() -> Any:
            try:
                return await asyncio.wait_for(
                    Runner.run(agent, ctx.prompt, max_turns=ctx.max_steps, hooks=Recorder(), run_config=run_config),
                    timeout=max(1.0, ctx.deadline_s))
            finally:
                await client.close()

        def result(reason: str, final: str = "", error: str | None = None) -> HarnessResult:
            usage.latency_s = time.time() - t_start
            return HarnessResult(messages, final, usage, reason, error=error, tool_timings=timings, meta=meta)

        def last_text() -> str:
            return next((m["content"] for m in reversed(messages) if m["role"] == "assistant" and m.get("content")), "")

        try:
            run = asyncio.run(go())
        except _TokenBudget:
            return result("token_budget", last_text())
        except MaxTurnsExceeded as exc:
            backfill([_get(i, "raw_item") for i in getattr(getattr(exc, "run_data", None), "new_items", [])])   # results of the last turn's calls
            return result("step_limit", last_text())
        except (asyncio.TimeoutError, TimeoutError):
            return result("timeout", last_text())      # the wall clock ran out: counts against the agent+config, as in the minimal loop
        except ModelBehaviorError as exc:              # output the SDK cannot act on (an unknown tool name is handled above, via RunConfig): the agent's own failure
            return result("agent_error", last_text(), f"{type(exc).__name__}: {exc}")
        except Exception as exc:  # noqa: BLE001 - classified below
            if time.time() - t_start >= ctx.deadline_s - 2:
                return result("timeout", last_text())
            infra = classify_exception(exc)
            if infra:
                raise infra from exc
            if isinstance(exc, InfraError):
                raise
            return result("agent_error", last_text(), f"{type(exc).__name__}: {exc}")
        final = run.final_output if isinstance(run.final_output, str) else last_text()
        return result("completed", final)
