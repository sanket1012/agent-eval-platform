"""Normalize harness-specific message histories into one harness-independent event timeline.

Event kinds: system, user_message, assistant_message, tool_call, tool_result,
             memory_read, memory_write, skill_invoked, skill_list, error, phase_start
Both bundled harnesses emit OpenAI-style messages, so one normalizer serves them; a harness with a different
native format only has to convert to that message shape in its adapter.
"""
from __future__ import annotations

import json
from typing import Any


def _text(content: Any) -> str:
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    return json.dumps(content, ensure_ascii=False)


def _is_error(result: str) -> bool:
    if isinstance(result, str) and result.startswith("Tool '") and " does not exist in this session" in result[:200]:
        return True                       # Hermes answers a call to a tool that is not offered (e.g. a disabled built-in) with plain text
    try:
        d = json.loads(result)
    except (ValueError, TypeError):
        return False
    if not isinstance(d, dict):
        return False
    if d.get("error"):
        return True
    if d.get("success") is False:
        return True
    code = d.get("exit_code")
    return isinstance(code, int) and code != 0


def normalize_messages(messages: list[dict[str, Any]], *, phase: int, tool_kinds: dict[str, str],
                       timings: dict[str, dict[str, float]] | None = None,
                       seq_start: int = 0, mock_tools: frozenset[str] | set[str] = frozenset()) -> list[dict[str, Any]]:
    """`mock_tools`: names of the task's own mock tools; their call/result events carry `mock: true` so the UI and graders can tell them apart."""
    timings = timings or {}
    events: list[dict[str, Any]] = []
    call_names: dict[str, str] = {}
    seq = seq_start

    def emit(kind: str, **kw: Any) -> None:
        nonlocal seq
        events.append({"seq": seq, "phase": phase, "kind": kind, **kw})
        seq += 1

    for m in messages:
        role = m.get("role")
        if role == "system":
            emit("system", content=_text(m.get("content")))
        elif role == "user":
            emit("user_message", content=_text(m.get("content")))
        elif role == "assistant":
            content = _text(m.get("content"))
            if content:
                emit("assistant_message", content=content)
            for tc in m.get("tool_calls") or []:
                fn = tc.get("function", {})
                name = fn.get("name", "")
                raw = fn.get("arguments", "{}")
                try:
                    args = json.loads(raw) if isinstance(raw, str) else raw
                except ValueError:
                    args = {"_unparseable": raw}     # hallucinated / malformed args stay visible
                call_names[tc.get("id", "")] = name
                emit("tool_call", tool_name=name, tool_call_id=tc.get("id"), arguments=args, **({"mock": True} if name in mock_tools else {}))
        elif role == "tool":
            cid = m.get("tool_call_id", "")
            name = m.get("name") or call_names.get(cid, "")
            result = _text(m.get("content"))
            t = timings.get(cid)
            latency = round((t["end"] - t["start"]) * 1000) if t and "end" in t and "start" in t else None
            err = _is_error(result)
            emit("tool_result", tool_name=name, tool_call_id=cid, result=result, is_error=err, latency_ms=latency, **({"mock": True} if name in mock_tools else {}))
            kind = tool_kinds.get(name)
            if kind:   # semantic event layered on top of the raw tool_result, so memory/skill use is first-class
                emit(kind, tool_name=name, tool_call_id=cid, result=result, is_error=err)
    return events


def redact(events: list[dict[str, Any]], secrets: list[str]) -> list[dict[str, Any]]:
    """Remove secret values from a trace before it is persisted."""
    secrets = [s for s in secrets if s and len(s) >= 8]
    if not secrets:
        return events
    blob = json.dumps(events, ensure_ascii=False)
    for s in secrets:
        blob = blob.replace(s, "[REDACTED]")
    return json.loads(blob)
