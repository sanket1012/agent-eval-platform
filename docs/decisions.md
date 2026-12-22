# Design decisions and findings log

Running log. Feeds the final design doc and "Known limits". Each entry says what was decided and why, and flags anything found by *running* the system rather than designing it.

## Architecture (as built, end of Day 2)

```
NestJS API ── Postgres (spec versions, trials, traces, queue) ◄── Python worker (Hermes image + our runtime)
  tasks/*.yaml sync, config versioning,        FOR UPDATE SKIP LOCKED claim, leases,        per trial: sandbox dirs -> child process (agent uid)
  experiment expansion, summaries, export      heartbeat, retry/backoff                     -> harness adapter -> trace -> graders -> DB
```

- **Queue = Postgres**, no Redis. `SELECT ... FOR UPDATE SKIP LOCKED` for claiming, leases + heartbeat for crash recovery, a `lease_lost` guard so a stale worker can never overwrite a reclaimed trial. One source of truth: queue state lives next to the results.
- **Immutable, content-hashed versions** for tasks and configs. A trial row points at hashes, so any past result can be reproduced exactly. Posting an identical config is idempotent; a changed config under the same name becomes version N+1.
- **Workers self-register harness names** in `worker_registry`; the API validates configs against it, so adding a harness never touches the API.
- **Extension points** (each is one file or one YAML entry, covered by tests):
  - new harness: a `@register_harness` class in `worker/evalworker/harnesses/` (the unit test defines one inline in ~6 lines)
  - new model: an entry in `config/models.yaml`; new provider: one `@register_provider` function
  - new grader: one `@register_grader` function
  - new task: one YAML file in `tasks/`

## Infrastructure vs agent failure (the rule everything else depends on)

| Situation | Treated as | Why |
|---|---|---|
| 429 / 5xx / connection errors | infra, retried with backoff, then trial `error`, **excluded from scoring** | not the agent's fault |
| 401 / 402 / 403 | infra, fatal, not retried | retrying cannot help; seen for real when the OpenRouter account ran out of credit |
| runner crash / unknown exception | infra, retried | platform bug, not a score |
| wrong answer, bad tool args, step limit, token budget | agent failure, scored 0 | the agent's behaviour |
| wall-clock timeout | agent failure, scored on whatever state exists | slowness is part of agent+config quality |

**The platform owns retry policy.** Hermes by default keeps retrying a dead provider for about 5 minutes (retries, then recovery cycles, then an offline wait of up to 6 h). That surfaced as a wall-clock timeout and was **mis-scored as an agent failure** (caught by a test with an always-503 server). The Hermes adapter now writes a config that makes it fail fast so the platform can classify the outage. Any new harness adapter must do the same.
Known gap: a provider that hangs without erroring is indistinguishable from a slow model. A harness-independent metering proxy would fix this (and give independent token accounting); not built.

## Findings from running it (each one changed the code)

1. **Isolation leak found by reading a trace.** A memory-off agent ran `find /`, found the platform's skill library mounted in the worker container, and followed it. The workspace was a working directory, not a boundary. This would have silently broken every skill and memory ablation. Fix: each trial's tree is `0700` and owned by a per-slot unprivileged uid, the agent runs as that uid, the skill library is copied to a root-only directory, and agent-written code is also graded unprivileged. Tests try to break out (read root-only files, read another trial's directory, find an un-enabled skill).
2. **Workspace persistence is a hidden memory channel.** In a two-phase task, an agent can "remember" by leaving a notes file. Phases now start from a fresh workspace by default (`persist_workspace: false`), so only memory carries over. Tests cover both settings.
3. **Token accounting was not comparable across harnesses.** Hermes reports *uncached* input tokens and cache reads separately (8 vs 18,511 on one trial), so it looked about 100x cheaper than it was. `input_tokens` now always means total prompt tokens (uncached + cache read + cache write); cost is priced per bucket from the catalog. A test asserts both harnesses give identical totals for the same provider usage.
4. **"Memory off" must remove the tool, not just disable storage.** With Hermes `skip_memory=True` the `memory` tool stays visible but errors; the agent wastes steps on a broken tool. The Hermes adapter drops the `memory` toolset instead, and tests assert the tool is absent from the model request.
5. **Per-call output must be capped.** With no `max_tokens`, OpenRouter reserves the model's maximum output cost against the account balance and rejects the request when credit is low. `max_tokens` is now a config setting (default 2048), which also bounds worst-case cost per call.
6. **Aggregates leaked as strings.** Postgres `numeric` serialises to JSON strings; summary aggregates are cast to `float8` and a test asserts JSON numbers.
7. **Hermes quirks worth knowing:** it probes `POST /api/show` on custom endpoints; `AIAgent(cwd=...)` is ignored (use `TERMINAL_CWD` and `HERMES_WRITE_SAFE_ROOT`); its background self-review makes extra LLM calls (disabled by default here, exposed as `background_review`); `max_iterations` defaults to unlimited.

## Isolation model (stated honestly)

Prevents: state leaking between trials, an agent reading the worker's private files or another trial's files, API keys reaching the agent (keys arrive on stdin and the agent's environment is an allow-list), secrets appearing in persisted traces (redacted).
Does not prevent: kernel-level escapes, network access to anything reachable from the container, resource exhaustion by the agent beyond the wall-clock kill. It is an evaluation harness, not a hardened sandbox. Run untrusted tasks only inside the worker container.

## Smoke result (Day 2 acceptance), 3 configs x 3 sample tasks x 2 trials, claude-haiku-5.5

| config | pass rate | cost (18 trials share) | total tokens | mean latency |
|---|---|---|---|---|
| minimal, memory on | 1.00 | $0.0026 | 18.6k | 4.5 s |
| minimal, memory off | 0.67 | $0.0048 | 35.3k | 6.0 s |
| hermes, memory on | 1.00 | $0.0038 | 118.8k | 8.4 s |

Only `sample-memory-header` separates the configs (memory off: 0/2, both memory-on configs: 2/2); the other two tasks are smoke tests. **n=2 per cell: this is a plumbing check, not evidence.** Hermes uses ~6x the tokens of the minimal loop (large tool schema and system prompt, mostly cache reads), which is why per-harness cost must be reported.

## Day 3: graders, task set, judge

**Task set (29 tasks).** 8 code (hidden pytest), 5 state-check, 4 exact-match-with-tools, 4 LLM-judge, 4 skill-sensitive, 4 memory-sensitive. Every task carries a `reference` solution (kept out of the stored spec, so it never reaches the agent and does not change the task hash). `worker/tests/test_tasks.py` enforces, for every task, that the reference **passes** and a null attempt **fails**. That test caught a broken grader on day one (a "no eval()" regex that also matched `re.compile(`). Data-heavy tasks (logs, CSVs, inventory) are produced by `scripts/gen_tasks.py` from fixed seeds and their expected answers are computed, never typed. Traps are deliberate: substring IPs, unfiltered-vs-filtered top product, `TODOS`, uppercase extensions, a look-alike function name.

**Judge design.** Pointwise rubric grading (binary criteria with evidence-before-verdict JSON), temperature 0, a different model family (Gemini Flash-Lite) from the agents under test, blind to which config produced the answer, submission delimited and declared untrusted. Judge outages/malformed output are `InfraError`s: the trial is retried and, failing that, excluded. They are never scored as an agent failure. Judge spend is recorded separately (`judge_cost_usd`) from the agent's cost. Evidence for trusting it: `docs/judge-validation.md`.

**Findings from the Day 3 smoke run (29 tasks x 1 trial, minimal loop, Haiku, no memory/skills)**
8. **Two skill tasks did not need the skill.** `skill-changelog-entry` showed the exact format in neighbouring entries and `skill-release-procedure` leaked the procedure through a script comment and a previous release-notes entry. Haiku passed both without the skill. Fixed by making existing entries use a legacy format and removing the hints. Lesson: a task meant to discriminate a config must be unsolvable by inference from the seed files; the smoke run with the feature switched off is the test for that.
9. **OpenRouter's HTTP 402 is two different things.** A real "insufficient credits" is fatal, but `in_flight_budget_exhausted` (too many concurrent requests for the account's credit level, with a `Retry-After`) is a transient throttle. Treating both as fatal killed 3 of 29 trials. The classifier now retries the throttle and honours `Retry-After` in the queue. The account has $0 purchased credit, so concurrency is effectively capped until credit is added.
10. **The first smoke run failed all 29 trials** because the worker's `TaskSpec` did not know the new `difficulty` field, and my own task test had hidden it by stripping the field before loading. The test now loads tasks exactly as the API stores them.

## Day 3 pilot: 29 tasks x 5 configs x 3 trials (435 trials, $0.48 agent + $0.012 judge, 0 infrastructure errors after fixes)

| config | pass rate | cost / 1000 trials | tokens / trial | mean latency |
|---|---|---|---|---|
| hermes, Haiku, memory+skills **on** | 1.00 | $1.26 | 35.6k | 41 s |
| hermes, Haiku, memory+skills off | 0.72 | $1.15 | 25.9k | 29 s |
| minimal loop, Haiku | 0.77 | $1.36 | 8.8k | 9 s |
| minimal loop, gpt-oss-120b | 0.56 | $0.31 | 6.0k | 8 s |
| minimal loop, gpt-4o-mini | 0.36 | $1.36 | 10.4k | 29 s |

Pilot numbers, N=3 per cell: **a variance measurement for choosing N, not a result.** The first signal is large and the intended one: the 8 memory/skill tasks go from ~0/3 to 3/3 when memory+skills are on, and the 21 other tasks are equal (that is the control). Hermes uses ~3-4x the tokens of the minimal loop for the same model.

**Findings (continued)**
11. **A grader bug that looked like a hard task.** `code-csv-aggregate` passed only 4 of 15 trials, even for the strongest config. The grader output was pytest's own `OSError: /tmp/pytest-of-unknown is not owned by the current user`: slots run as different uids with no passwd entry, all named "unknown", so they share one pytest temp dir owned by whoever came first. That is an infrastructure failure being scored as an agent failure, exactly what the platform exists to prevent. Fix: private `--basetemp`/`TMPDIR` per grading run; regression test grades under three uids and fails without the fix. After the fix: 15/15. Detection method worth keeping: scan failing trials' grader output for infrastructure signatures (`OSError`, `PermissionError`, "grader crashed"), and treat any task that fails uniformly across all configs as a suspect grader until proven otherwise.
12. **A second over-strict grader.** `skill-report-header` was 0/3 for *every* config, including skills-on, although the traces showed the agent following the skill exactly. My content regexes rejected "Lint: 3 warnings". The format the skill defines (header, `Status:` line, bullets) is checked strictly; incidental wording no longer is. After the fix the task discriminates (3/3 with skills, 0/3 without).
13. **`skills: true` crashed 87 trials** because the sandbox expected a list of names and the harnesses a boolean. Now `true` (whole library), a list, or `false`, with a test.
14. **Providers.** Free tiers are not usable as the experiment backbone: Groq allows 100 requests/day and 8,000 tokens/minute (Hermes's system prompt alone exceeds that), Gemini's free tier returns intermittent 503s. They stay in the catalog (`groq/gpt-oss-120b`, `gemini/gemini-3.1-flash-lite`) to demonstrate and test the multi-provider path. The experiments run on OpenRouter ($10 credit). Cost of the whole Day 3, including three failed pilot attempts: about $0.80.

**Choice of N = 5 trials per task per config** (`scripts/pilot_n.py`). The paired-difference estimator has two variance components: task heterogeneity (does not shrink with N) and trial noise (shrinks as 1/N).
- For memory/skills on vs off (the primary comparison) the pilot shows almost no trial noise, because the discriminating tasks are 0/3 or 3/3. A 3/3 cell is not proof of p = 1 (p = 0.85 shows 3/3 about 61% of the time), so the script also reports a conservative Jeffreys-smoothed estimate. Raw: 95% CI half-width +/-0.166 at any N. Conservative: +/-0.166 at N=3, +/-0.153 at N=5, +/-0.144 at N=10.
- So going from N=5 to N=10 buys at most ~0.01 of CI half-width; **the dominant uncertainty is which 29 tasks we sampled.** The lever for tighter intervals is more tasks, not more trials; this is stated in the limits section.
- For the subtle comparison (same model, Hermes vs minimal loop, observed delta +0.05) trial noise is 41-100% of the variance at N=5 and the half-width is +/-0.05 to +/-0.08, so that comparison will most likely end "within noise" and we say so.
- Cost: ~$1 and ~1.3 h per 4 configs at N=5, so N=5 is cheap enough to be the default, not a compromise.
15. **A flaky queue test was a test-isolation bug, not a queue bug.** The DB tests ran against the same Postgres as the live worker, which also polls `trials` and occasionally claimed the test's rows (~50% failure rate). The tests now create and drop their own database per session (`scripts/test-db.sh`); 5 consecutive green runs, no leftover databases.

## Open items
- Statistics endpoints: paired hierarchical bootstrap, McNemar, per-task deltas (Day 4).
- A trial killed by the hard wall-clock limit loses its trace (the runner writes it at the end). Incremental trace flushing is the fix.
- Retry attempts that fail keep only an error string, not their partial trace.
- Cost estimate before launching an experiment.
