# Day-1 Spike: Hermes Agent

Status: **complete. Hermes is integrable through its Python library, and the checks below were run, not just read.**
Image: `nousresearch/hermes-agent:latest` (digest `sha256:9e2becbb…58be90a0`, 5.48 GB, Python 3.14.9). Pin the digest in the real build.
Probe code: `spike/` (`fake_llm.py`, `probe_recon.py`, `probe_tools.py`, `probe_real.py`). Raw outputs: `spike/out/`.

## Verified by running

| Question | Result |
|---|---|
| Programmatic use | `AIAgent(...).run_conversation(prompt, task_id=...)` works inside the image (`/opt/hermes/.venv/bin/python`). |
| Custom model endpoint | `base_url` + `api_key` works. A scripted fake OpenAI-compatible server drove 6-step tool runs with no spend. |
| Real model via OpenRouter | `provider="openrouter"`, `model="openai/gpt-4o-mini"`: wrote a file, state check passed, 4.4 s, 2 API calls, $0.00028. |
| Result dict | Has `final_response`, `messages`, `api_calls`, `completed`, `failed`, `partial`, `interrupted`, `turn_exit_reason`, `input_tokens`, `output_tokens`, `cache_read/write_tokens`, `reasoning_tokens`, `estimated_cost_usd`, `cost_status`, `session_id`. Gives us tokens and an exit reason for free. |
| Cost | Custom endpoints report `cost_status: unknown`. OpenRouter reports a cost (`cost_source: provider_models_api`). The platform should compute cost itself from tokens × its own price table and use Hermes's figure only as a cross-check. |
| Tool offering | 19 tools by default: `terminal`, `read_file`, `write_file`, `patch`, `search_files`, `memory`, `skills_list`, `skill_view`, `skill_manage`, `web_search`, `execute_code`, `delegate_task`, and others. |
| Skills | A skill placed in `$HERMES_HOME/skills/<name>/SKILL.md` is listed by `skills_list` and loaded by `skill_view`. **A skill invocation in a trace is a `skill_view` tool call.** |
| Memory write | The `memory` tool (`target`, `operations[add/patch/remove]`) writes `$HERMES_HOME/memories/MEMORY.md`. |
| Memory carry-over | A second `AIAgent` on the **same** `HERMES_HOME` has the fact in its system prompt. A fresh `HERMES_HOME` does not. Memory is injected at session start. |
| Memory off | `skip_memory=True`: the `memory` tool is **still offered** but returns "Memory is not available", and nothing is written. See the confound below. |
| Trace hooks | `tool_start_callback(call_id, name, args)`, `tool_complete_callback(call_id, name, args, result)`, `step_callback(n, prev_tool_results)` all fire. We add timestamps for per-tool latency. `messages` has the full conversation. |
| Workspace and state checks | A file written by the agent lands in the per-trial workspace, and the grader can read it from the host side. |

## Gotchas that change the design

1. **Workspace is set by environment variables, not the `cwd=` argument.** `AIAgent(cwd=...)` did not change where tools ran. Set `TERMINAL_CWD=<workspace>` and `HERMES_WRITE_SAFE_ROOT=<workspace>` before constructing the agent. Without the second one, writes outside `/opt/data` are denied.
2. **`skip_memory=True` is a confounded ablation.** The agent still sees a broken `memory` tool and may waste steps on it. For the cleanest experiment, compare `disabled_toolsets` including memory against memory enabled, and report the `skip_memory` variant separately. Record which one was used in the config.
3. **Always set `max_iterations`.** Default is effectively unlimited. Also available: `run_budget_seconds`.
4. **`skip_background_review=True`.** Hermes can run background self-review that makes extra LLM calls and edits skills and memory. For clean trials, turn it off. It could be its own config axis later ("self-improvement on/off"), but then its token cost must be counted.
5. **Fixed overhead per call is large.** The 19-tool schema plus system prompt costs roughly 1.9k input tokens per API call. A 2-call trial used 3.8k input tokens for a 21-token answer. This must go into the cost model, and a minimal toolset (`enabled_toolsets=[...]`) is a cost lever and a config axis.
6. **Endpoint probing.** Hermes calls `POST /api/show` on a custom `base_url` before chatting. The fake server must handle or 404 it and must not count it as a model turn.
7. **SQLite WAL on macOS bind mounts.** Hermes stores sessions in `state.db` (WAL). On virtiofs bind mounts (Docker Desktop on macOS) this can corrupt silently. Keep `HERMES_HOME` on the container's own filesystem or a named volume, and copy out only the trace and workspace.
8. **Cold start.** One `docker run` including Python import is about 12 s here (first runs, Docker Desktop file sharing). A trial itself is under 1 s with a fake model. So start one container per **batch** of trials, and create a fresh `HERMES_HOME` and workspace per trial inside it, instead of one container per trial. Isolation still holds because state is per-process env plus per-trial directories. The strict option (one container per trial) stays available for runs that need it.
9. **Callbacks are not enough for a trace.** Use `messages` as the source of truth, and use callbacks only for timing.
10. `hermes chat -q --format stream-json` exists, but truncates tool output at 5,000 characters. Not suitable as the trace source.

## Adapter shape that falls out of this

```
HermesAdapter.run(task, config, workspace) ->
    env: HERMES_HOME=<fresh or scoped dir>, TERMINAL_CWD=workspace, HERMES_WRITE_SAFE_ROOT=workspace
    seed: copy config.skills into $HERMES_HOME/skills/, copy seed memory if the task needs it
    agent = AIAgent(model, provider/base_url, max_iterations=config.max_steps, enabled/disabled_toolsets,
                    skip_memory=…, skip_background_review=True, skip_context_files=True, callbacks→timing)
    res = agent.run_conversation(task.prompt)
    normalize res["messages"] -> events; tool name map:
        memory -> memory_read/memory_write, skill_view -> skill_invoked, others -> tool_call/tool_result
    usage from res (tokens), latency from wall clock, exit status from res flags
```

Multi-phase memory tasks: phase 1 and phase 2 are two `run_conversation` calls on fresh `AIAgent`s sharing one `HERMES_HOME` (verified in case C).

## Open items for Day 2
- Pick the "memory off" definition for the experiment (toolset disabled vs `skip_memory`).
- Check how rate-limit errors and timeouts surface in the result (`failed`, `error`) so infra errors can be separated from agent failures.
- Decide batch size per container and measure memory use.
- Check whether Hermes is deterministic enough at temperature 0 on OpenRouter (it will not be fully; this is why N trials).
- Pin the image by digest in `docker-compose.yml`.
