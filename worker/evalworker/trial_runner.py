"""Subprocess entry point: runs ONE trial's phases inside an already-prepared sandbox.

Invoked as `python -m evalworker.trial_runner` with a JSON request on stdin; writes <out>/result.json.
Running in a child process gives us: a scrubbed environment, a hard kill on timeout, and no state shared
between trials (Hermes keeps process-global state, so it must never be reused across trials anyway).
"""
from __future__ import annotations

import json
import sys
import time
import traceback
from pathlib import Path

from .errors import InfraError
from .harness import PhaseContext, TrialDirs, get_harness
from .mocktools import MockToolbox
from .models import ModelCatalog, compute_cost
from .sandbox import reset_workspace, scrub_home
from .trace import normalize_messages
from .types import ConfigSpec, ResolvedModel, TaskSpec, Usage


def run(req: dict) -> dict:
    task, config = TaskSpec.from_dict(req["task"]), ConfigSpec.from_dict(req["config"])
    root = Path(req["root"])
    dirs = TrialDirs(root=root, workspace=root / "workspace", home=root / "home", out=root / "out")
    model = ResolvedModel(**req["model"])           # key arrives here, in memory only
    harness = get_harness(config.harness)
    t_begin = time.time()
    deadline = t_begin + float(req["timeout_s"])
    usage, events, raw_messages, meta = Usage(), [], [], {}
    box = MockToolbox(task.tools, task.initial_state)    # ONE toolbox per trial attempt: fresh state per trial and retry, kept across phases
    mock_names = frozenset(box.names)
    final, exit_reason, error = "", "completed", None

    for i, prompt in enumerate(task.phases):
        remaining = deadline - time.time()
        if remaining <= 1:
            exit_reason = "timeout"
            break
        if i > 0 and not task.persist_workspace:
            reset_workspace(dirs, task, req.get("uid"))
        if i > 0:
            scrub_home(dirs)      # session history must not carry over, whatever happens to the workspace
        # what the agent will see in memory at the start of this phase
        mem = dirs.memory_dir / "MEMORY.md"
        events.append({"seq": len(events), "phase": i, "kind": "phase_start", "prompt": prompt})
        if config.get("memory") and mem.exists() and mem.read_text().strip():
            events.append({"seq": len(events), "phase": i, "kind": "memory_read", "content": mem.read_text()})
        res = harness.run_phase(PhaseContext(task=task, config=config, model=model, dirs=dirs, prompt=prompt,
                                             phase_index=i, max_steps=config.effective_max_steps(task), deadline_s=remaining, box=box))
        events += normalize_messages(res.messages, phase=i, tool_kinds=harness.tool_kinds,
                                     timings=res.tool_timings, seq_start=len(events), mock_tools=mock_names)
        raw_messages.append({"phase": i, "messages": res.messages})
        usage.add(res.usage)
        meta[f"phase_{i}"] = res.meta
        final, exit_reason, error = res.final_response, res.exit_reason, res.error
        if res.exit_reason != "completed":
            break      # later phases depend on this one; stop rather than score a half-run

    usage.latency_s = time.time() - t_begin
    usage.cost_usd = compute_cost(model, usage)
    # The final state leaves this process only here, in result.json, written after the agent has stopped: the graders read it from the
    # executor, never from anything the agent can touch.
    return {"final_response": final, "exit_reason": exit_reason, "error": error, "usage": usage.__dict__,
            "events": events, "messages": raw_messages, "meta": meta, "mock_state": box.snapshot() if box.stateful else None}


def main() -> int:
    req = json.loads(sys.stdin.read())
    out = Path(req["root"]) / "out" / "result.json"
    try:
        result = {"ok": True, **run(req)}
    except InfraError as exc:
        result = {"ok": False, "infra": True, "kind": exc.kind, "retryable": exc.retryable, "error": str(exc), "retry_after_s": exc.retry_after_s}
    except Exception as exc:  # noqa: BLE001
        result = {"ok": False, "infra": False, "error": f"{type(exc).__name__}: {exc}", "traceback": traceback.format_exc()[-3000:]}
    out.write_text(json.dumps(result, default=str))
    return 0


if __name__ == "__main__":
    sys.exit(main())
