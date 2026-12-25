"""Baseline harness: a plain tool-calling loop over the OpenAI-compatible chat API (about 170 lines).

Deliberately simple so differences against Hermes are attributable to the harness, not to this one's cleverness.
Supports the same user-visible settings as Hermes (tools, skills, memory, step/token budgets).
"""
from __future__ import annotations

import json
import subprocess
import time
from pathlib import Path
from typing import Any

from ..errors import InfraError, classify_exception
from ..harness import HarnessAdapter, PhaseContext
from ..mocktools import MockToolbox
from ..sandbox import safe_join, scrubbed_env
from ..types import ConfigSpec, HarnessResult, Usage

MEMORY_CHAR_LIMIT = 2200   # same budget Hermes uses by default, so memory is comparable across harnesses
_MAX_OUT = 8000

_TOOL_DEFS: dict[str, dict[str, Any]] = {
    "terminal": {"description": "Run a shell command in the workspace.",
                 "parameters": {"type": "object", "properties": {"command": {"type": "string"}, "timeout": {"type": "integer"}}, "required": ["command"]}},
    "read_file": {"description": "Read a text file in the workspace.",
                  "parameters": {"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"]}},
    "write_file": {"description": "Write (overwrite) a text file in the workspace.",
                   "parameters": {"type": "object", "properties": {"path": {"type": "string"}, "content": {"type": "string"}}, "required": ["path", "content"]}},
    "list_dir": {"description": "List files in a workspace directory.",
                 "parameters": {"type": "object", "properties": {"path": {"type": "string"}}}},
    "skills_list": {"description": "List available skills.", "parameters": {"type": "object", "properties": {}}},
    "skill_view": {"description": "Read a skill's SKILL.md.",
                   "parameters": {"type": "object", "properties": {"name": {"type": "string"}}, "required": ["name"]}},
    "memory": {"description": "Save a durable note to persistent memory (kept across sessions).",
               "parameters": {"type": "object", "properties": {"content": {"type": "string"}}, "required": ["content"]}},
}


class MinimalHarness(HarnessAdapter):
    name = "minimal"
    tool_kinds = {"memory": "memory_write", "skill_view": "skill_invoked", "skills_list": "skill_list"}

    def validate_config(self, config: ConfigSpec) -> list[str]:
        bad = [t for t in config.get("tools", []) if t not in _TOOL_DEFS]
        return [f"unknown tool {t!r}" for t in bad]

    def _tools_for(self, config: ConfigSpec, task: Any = None) -> list[str]:
        tools = list(config.get("tools") or ["terminal", "read_file", "write_file", "list_dir"])
        if config.get("skills") and "skill_view" not in tools:
            tools += ["skills_list", "skill_view"]
        if config.get("memory") and "memory" not in tools:
            tools.append("memory")
        if not config.get("memory"):
            tools = [t for t in tools if t != "memory"]
        off = getattr(task, "disable_builtin_tools", None)
        if off == "all":      # every workspace tool; memory and skills stay governed by the config
            tools = [t for t in tools if t in ("memory", "skills_list", "skill_view")]
        elif off:
            tools = [t for t in tools if t not in off]
        return tools

    def run_phase(self, ctx: PhaseContext) -> HarnessResult:
        from openai import OpenAI

        cfg, dirs = ctx.config, ctx.dirs
        tools = self._tools_for(cfg, ctx.task)
        box = ctx.toolbox()     # task-level mock tools (and their state), shared by every phase of the trial
        client = OpenAI(base_url=ctx.model.base_url, api_key=ctx.model.api_key or "none", max_retries=2, timeout=120)
        system = self._system_prompt(ctx, tools)
        messages: list[dict[str, Any]] = [{"role": "system", "content": system}, *ctx.history, {"role": "user", "content": ctx.prompt}]
        n_before = 1 + len(ctx.history)       # system message + the earlier phases of a shared session: not part of THIS phase's trace
        usage, timings = Usage(), {}
        token_budget = cfg.get("max_total_tokens")
        t_start, final, exit_reason = time.time(), "", "step_limit"
        env = scrubbed_env(dirs)

        for _ in range(ctx.max_steps):
            if token_budget and usage.total_tokens >= token_budget:
                exit_reason = "token_budget"
                break
            remaining = ctx.deadline_s - (time.time() - t_start)
            if remaining <= 1:
                exit_reason = "timeout"
                break
            try:
                t0 = time.time()
                resp = client.chat.completions.create(
                    model=ctx.model.wire_name, messages=messages, temperature=cfg.get("temperature", 0), max_tokens=int(cfg.get("max_tokens", 2048)),
                    tools=[{"type": "function", "function": {"name": t, **_TOOL_DEFS[t]}} for t in tools] + [{"type": "function", "function": d} for d in box.definitions()],
                    timeout=max(1.0, min(120.0, remaining)))
            except Exception as exc:  # noqa: BLE001 - classified below
                if time.time() - t_start >= ctx.deadline_s - 2:
                    # The call ran into the wall-clock budget. Slowness counts against the agent+config
                    # (documented trade-off: a hung provider is indistinguishable from a slow model here).
                    return HarnessResult(messages[n_before:], final, usage, "timeout", tool_timings=timings,
                                         meta={"system_prompt": system, "tools": tools, "mock_tools": box.names})
                infra = classify_exception(exc)
                if infra:
                    raise infra from exc
                return HarnessResult(messages[n_before:], final, usage, "agent_error", error=f"{type(exc).__name__}: {exc}", tool_timings=timings)
            usage.api_calls += 1
            usage.latency_s += time.time() - t0
            if resp.usage:
                usage.input_tokens += resp.usage.prompt_tokens or 0
                usage.output_tokens += resp.usage.completion_tokens or 0
                det = getattr(resp.usage, "prompt_tokens_details", None)
                usage.cache_read_tokens += (getattr(det, "cached_tokens", 0) or 0) if det else 0
                usage.cache_write_tokens += (getattr(det, "cache_write_tokens", 0) or 0) if det else 0
            msg = resp.choices[0].message
            entry: dict[str, Any] = {"role": "assistant", "content": msg.content}
            if msg.tool_calls:
                entry["tool_calls"] = [{"id": tc.id, "type": "function",
                                        "function": {"name": tc.function.name, "arguments": tc.function.arguments}} for tc in msg.tool_calls]
            messages.append(entry)
            if not msg.tool_calls:
                final, exit_reason = msg.content or "", "completed"
                break
            usage.steps += 1
            for tc in msg.tool_calls:
                timings[tc.id] = {"start": time.time()}
                result = box.call(tc.function.name, tc.function.arguments) if tc.function.name in box.names else self._exec(tc.function.name, tc.function.arguments, tools, ctx, env)
                timings[tc.id]["end"] = time.time()
                messages.append({"role": "tool", "tool_call_id": tc.id, "name": tc.function.name, "content": result})

        return HarnessResult(messages[n_before:], final, usage, exit_reason, tool_timings=timings,
                             meta={"system_prompt": system, "tools": tools, "mock_tools": box.names})

    # ---- helpers -------------------------------------------------------------------------------------------

    def _system_prompt(self, ctx: PhaseContext, tools: list[str]) -> str:
        parts = ["You are an autonomous agent working inside a sandboxed workspace. Complete the task using the "
                 "tools provided. When finished, reply with a short final answer and no tool call."]
        if "memory" in tools:
            mem = ctx.dirs.memory_dir / "MEMORY.md"
            body = mem.read_text() if mem.exists() else ""
            parts.append("## Persistent memory\n" + (body.strip() or "(empty)"))
        if "skill_view" in tools:
            parts.append("Skills are available: call skills_list, then skill_view when a skill is relevant.")
        return "\n\n".join(parts)

    def _exec(self, name: str, raw_args: str, tools: list[str], ctx: PhaseContext, env: dict[str, str]) -> str:
        if name not in tools:
            return json.dumps({"error": f"unknown tool {name!r}"})
        try:
            args = json.loads(raw_args or "{}")
        except ValueError:
            return json.dumps({"error": "invalid JSON arguments"})
        ws, d = ctx.dirs.workspace, ctx.dirs
        try:
            if name == "terminal":
                p = subprocess.run(["/bin/sh", "-c", args["command"]], cwd=ws, env=env, capture_output=True, text=True,
                                   timeout=min(int(args.get("timeout", 60)), 120))
                return json.dumps({"output": (p.stdout + p.stderr)[-_MAX_OUT:], "exit_code": p.returncode})
            if name == "read_file":
                return json.dumps({"content": safe_join(ws, args["path"]).read_text()[:_MAX_OUT]})
            if name == "write_file":
                p = safe_join(ws, args["path"]); p.parent.mkdir(parents=True, exist_ok=True); p.write_text(args["content"])
                return json.dumps({"success": True, "bytes": len(args["content"])})
            if name == "list_dir":
                base = safe_join(ws, args.get("path", "."))
                return json.dumps({"entries": sorted(str(x.relative_to(ws)) for x in base.iterdir())})
            if name == "skills_list":
                return json.dumps({"skills": sorted(p.name for p in d.skills_dir.iterdir() if (p / "SKILL.md").exists())})
            if name == "skill_view":
                return json.dumps({"content": (d.skills_dir / Path(args["name"]).name / "SKILL.md").read_text()})
            if name == "memory":
                mem = d.memory_dir / "MEMORY.md"
                old = mem.read_text() if mem.exists() else ""
                new = (old + "\n" if old else "") + args["content"].strip()
                if len(new) > MEMORY_CHAR_LIMIT:
                    return json.dumps({"success": False, "error": f"over the {MEMORY_CHAR_LIMIT}-char limit; shorten or remove entries"})
                mem.write_text(new)
                return json.dumps({"success": True, "usage": f"{len(new)}/{MEMORY_CHAR_LIMIT} chars"})
        except subprocess.TimeoutExpired:
            return json.dumps({"error": "command timed out", "exit_code": 124})
        except (KeyError, ValueError, OSError) as exc:   # bad args, path escapes, missing files: the agent's problem
            return json.dumps({"error": f"{type(exc).__name__}: {exc}"})
        return json.dumps({"error": "unhandled"})
