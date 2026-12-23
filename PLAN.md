# Agent Evals Platform: Plan

Take-home: evaluate **any harness (X) running with any model (Y)** and answer "did the agent get better, worse, or stay the same, and how sure are we?" with evidence.
Stack: NestJS (control plane) · Vue 3 + TS (UI) · Python workers for harness execution. Time box: ~5 days.

## 1. What the assignment is testing

The brief says it cares more about sound evaluation design than feature count.

| Area | What I need to show |
|---|---|
| Eval methodology | Validated judges, paired statistics, honest handling of noise |
| Abstraction | A new harness or model is one adapter file, with no core changes |
| Observability | One normalized trace per trial that explains *why* it passed or failed |
| Engineering | One-command run, tests, isolated trials, reproducible configs |
| Judgment | Scope cuts, assumptions and limits stated clearly |

## 2. Architecture

```
Vue 3 UI ──► NestJS API (control plane) ──► Postgres (tasks, configs, experiments, trials, traces)
                    │
                    └─► Queue (Redis/BullMQ) ──► Python worker(s)
                                                   ├─ HarnessAdapter: hermes | minimal-loop (| claude-agent-sdk)
                                                   ├─ ModelAdapter: LiteLLM / OpenRouter
                                                   ├─ Sandbox: fresh Docker container + workspace per trial
                                                   └─ Graders: exact | pytest | state-check | llm-judge
```

- **Boundary:** NestJS owns data, scheduling, stats endpoints and export. Python owns anything that runs an agent.
- **Adapter contract:** `run(task, config, workspace) -> NormalizedTrace`. A trace is an ordered list of events (message, tool_call, tool_result, memory_read, memory_write, skill_invoked, error) plus token, latency and cost totals.
- **Adding a harness or model:** one file, registered by name. The README and design doc show this with a real diff.
- **Config:** harness × model × settings (skills, memory, tools, temperature, step and token budgets). Configs are immutable and content-hashed. An edit creates a new version, so any past result can be reproduced.
- **Isolation:** one container per trial with a fresh workspace and a fresh memory directory. Memory carries over only when the config says so, and then only within an explicit scope.
- **Failure handling:** timeouts, retry with backoff on rate limits, and a clear split between infrastructure errors and agent failures. Infra errors are retried and excluded from scoring, never counted as agent failures.

## 3. Eval methodology

### Tasks (24 or more)
- 8 code tasks graded by unit tests (pytest in the sandbox)
- 5 file or state-check tasks
- 4 exact-match tasks that need tools
- 4 LLM-judge tasks (summaries, writing against a rubric)
- 4 or more config-discriminating tasks:
  - skill-sensitive: a provided skill carries a convention or procedure that is hard to guess
  - memory-sensitive: two phases, where session 1 states a fact or preference and session 2 depends on it

### Judge validation
- Hand-label about 40 trial outputs.
- Report agreement and Cohen's κ against the judge.
- Use a judge from a different model family than the agents under test, temperature 0, with explicit rubric criteria.
- Run a swap test for position and length bias.
- Document results and the cases where the judge is unreliable.

### Statistics
- N trials per task per config. N is chosen with a pilot that measures within-task variance (default guess N=5).
- Primary comparison: **hierarchical paired bootstrap** (resample tasks, then trials within a task) giving a CI on the mean difference.
- Secondary: McNemar on per-task majority outcomes.
- Report per-task deltas, not only the aggregate.
- Show a "within noise" badge when the CI includes 0.
- Report cost, latency and tokens beside quality.
- Trials within a task are correlated, so they are not treated as independent samples. This is stated in the design doc.

## 4. The real experiment

**Hypothesis:** Hermes with memory and skills on beats Hermes with them off on the memory- and skill-sensitive tasks, and is about equal on generic tasks (the control).
Same model in both arms, so one axis changes.
Secondary and fallback: same model in Hermes vs the minimal loop.

## 5. Five-day schedule

| Day | Work | Done when |
|---|---|---|
| 1 | **Spike Hermes**: install, headless run, find where trace, memory and skills live. Repo scaffold, compose file, DB schema, adapter interfaces. | Hermes completes one task and emits a trace |
| 2 | Minimal-loop harness, model adapter, sandbox, trace normalizer, queue, trial runner with retries and timeouts | A trial runs end to end with a stored trace |
| 3 | Graders, 24-task set, judge validation set, pilot run to pick N | All tasks run and are scored |
| 4 | Stats engine, comparison API, export, Vue UI (configs, launcher, comparison, trial inspector). Launch the real experiment by midday. | Experiment running |
| 5 | Analysis, 2–3 inspected trajectories, failure categories (stretch), design doc, limits, cost, README, video (≤10 min) | All six deliverables done |

**Status:** Day 1 done (`docs/spike-hermes.md`). Day 2 done (`docs/decisions.md`): both harnesses run through one pipeline via `docker compose up`; trials are isolated, retried and traced; the API creates and summarises experiments; 47 worker tests, 8 queue tests, 9 API tests pass. Day 3 done (`docs/judge-validation.md`, pilot in `docs/decisions.md`): 29 tasks, LLM judge validated (94% verdict agreement, kappa 0.87, n=47), multi-provider catalog, N=5 chosen from a 435-trial pilot. Day 4 done (`docs/stats-validation.md`): stats engine validated by simulation, analysis + estimate endpoints, Vue UI on :8080, real experiment run twice (real-1 found contaminated by a skill-library leak and rerun as real-2; report in `docs/experiment-real-2.md`), failure analysis built. Next: Day 5 (results and trajectories, failure analysis, design doc, README, video).

## 6. Cost estimate
`cost = tasks × trials × configs × avg tokens × price`
First guess: 24 × 5 × 4 × ~30k tokens ≈ 14M tokens. To be replaced with actual spend.
Savings to document: caching judge calls, early stopping when a CI is already decisive, and task sampling.

## 7. Scope cuts
- No auth, multi-tenancy or distributed scaling.
- Functional UI, not a polished one.
- Failure analysis is last (rules plus an LLM classifier over traces).
- Known limits to state: small task set, judge bias, contamination, harness-specific quirks.

## 8. Deliverables checklist
- [ ] Git repo with README (setup, add a task, add a harness, add a model) and tests
- [ ] Design doc (architecture, adapter interfaces, data model, isolation and reproducibility, grader design and validation, stats method and choice of N)
- [ ] Known limits
- [ ] Cost estimate (formula plus actual spend)
- [ ] One real experiment (hypothesis, setup and N, results with CIs, 2–3 trajectories, conclusion)
- [ ] Video (≤10 min): define a config, run it, compare, drill into a failed trial

## 9. Assumptions and open risks
0. **Day-1 spike done** (see `docs/spike-hermes.md`). Hermes runs through its `AIAgent` Python library in the official image, with OpenRouter, memory, skills and per-trial workspaces all confirmed. Design changes from the spike: one container per *batch* of trials with a fresh `HERMES_HOME` and workspace per trial (cold start is ~12 s); define "memory off" carefully (the `memory` tool stays visible under `skip_memory`); workspace is set with `TERMINAL_CWD` and `HERMES_WRITE_SAFE_ROOT`; a scripted fake model server is used for adapter tests.
1. ~~Hermes headless operation, memory and skill hooks, and OpenRouter support are unverified.~~ Verified. Remaining Hermes unknowns are listed at the end of the spike doc.
2. Two models from different providers via OpenRouter. API keys and a budget cap are needed.
3. Docker is available for sandboxing.
