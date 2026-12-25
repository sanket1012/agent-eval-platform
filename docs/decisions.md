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
- **Workers announce their harness names** in `worker_registry`; the API validates configs against it, so adding a harness never touches the API.
- **Extension points** (each is one file or one YAML entry, covered by tests):
  - new harness: a `HarnessAdapter` subclass in `worker/evalworker/harnesses/` plus one line in that folder's `HARNESSES` dict (the unit test does exactly that in ~8 lines)
  - new model: an entry in `config/models.yaml`; new provider: one more branch in `ModelCatalog.resolve`
  - new grader: one function, plus one line in `_graders()`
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
8. **Two skill tasks did not need the skill.** `changelog-entry` showed the exact format in neighbouring entries and `release-procedure` leaked the procedure through a script comment and a previous release-notes entry. Haiku passed both without the skill. Fixed by making existing entries use a legacy format and removing the hints. Lesson: a task meant to discriminate a config must be unsolvable by inference from the seed files; the smoke run with the feature switched off is the test for that.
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
11. **A grader bug that looked like a hard task.** `csv-aggregate` passed only 4 of 15 trials, even for the strongest config. The grader output was pytest's own `OSError: /tmp/pytest-of-unknown is not owned by the current user`: slots run as different uids with no passwd entry, all named "unknown", so they share one pytest temp dir owned by whoever came first. That is an infrastructure failure being scored as an agent failure, exactly what the platform exists to prevent. Fix: private `--basetemp`/`TMPDIR` per grading run; regression test grades under three uids and fails without the fix. After the fix: 15/15. Detection method worth keeping: scan failing trials' grader output for infrastructure signatures (`OSError`, `PermissionError`, "grader crashed"), and treat any task that fails uniformly across all configs as a suspect grader until proven otherwise.
12. **A second over-strict grader.** `report-header` was 0/3 for *every* config, including skills-on, although the traces showed the agent following the skill exactly. My content regexes rejected "Lint: 3 warnings". The format the skill defines (header, `Status:` line, bullets) is checked strictly; incidental wording no longer is. After the fix the task discriminates (3/3 with skills, 0/3 without).
13. **`skills: true` crashed 87 trials** because the sandbox expected a list of names and the harnesses a boolean. Now `true` (whole library), a list, or `false`, with a test.
14. **Providers.** Free tiers are not usable as the experiment backbone: Groq allows 100 requests/day and 8,000 tokens/minute (Hermes's system prompt alone exceeds that), Gemini's free tier returns intermittent 503s. They stay in the catalog (`groq/gpt-oss-120b`, `gemini/gemini-3.1-flash-lite`) to demonstrate and test the multi-provider path. The experiments run on OpenRouter ($10 credit). Cost of the whole Day 3, including three failed pilot attempts: about $0.80.

**Choice of N = 5 trials per task per config** (`scripts/pilot_n.py`). The paired-difference estimator has two variance components: task heterogeneity (does not shrink with N) and trial noise (shrinks as 1/N).
- For memory/skills on vs off (the primary comparison) the pilot shows almost no trial noise, because the discriminating tasks are 0/3 or 3/3. A 3/3 cell is not proof of p = 1 (p = 0.85 shows 3/3 about 61% of the time), so the script also reports a conservative Jeffreys-smoothed estimate. Raw: 95% CI half-width +/-0.166 at any N. Conservative: +/-0.166 at N=3, +/-0.153 at N=5, +/-0.144 at N=10.
- So going from N=5 to N=10 buys at most ~0.01 of CI half-width; **the dominant uncertainty is which 29 tasks we sampled.** The lever for tighter intervals is more tasks, not more trials; this is stated in the limits section.
- For the subtle comparison (same model, Hermes vs minimal loop, observed delta +0.05) trial noise is 41-100% of the variance at N=5 and the half-width is +/-0.05 to +/-0.08, so that comparison will most likely end "within noise" and we say so.
- Cost: ~$1 and ~1.3 h per 4 configs at N=5, so N=5 is cheap enough to be the default, not a compromise.
15. **A flaky queue test was a test-isolation bug, not a queue bug.** The DB tests ran against the same Postgres as the live worker, which also polls `trials` and occasionally claimed the test's rows (~50% failure rate). The tests now create and drop their own database per session (`scripts/test-db.sh`); 5 consecutive green runs, no leftover databases.

## Day 4: statistics, comparison API, UI

**What was built.** `api/src/stats.ts` + `api/src/analysis.ts` (statistics), `GET /experiments/:id/analysis` (leaderboard + paired comparisons), `POST /experiments/estimate` (cost/time before launching), and a Vue 3 + TypeScript UI (`ui/`, served by nginx on :8080, which also proxies `/api` so the browser sees one origin): experiments list with live progress, launcher with cost estimate, configs, tasks, results, comparison, trial inspector with the full trajectory. Method and validation: `docs/stats-validation.md`.

**Findings**
16. **The bootstrap variant was chosen by simulation, not assumption.** Resampling tasks then trials (my Day 3 plan) double-counts trial noise: coverage 98%, intervals 30% wider. Cluster bootstrap over tasks only is the right unit. See `docs/stats-validation.md`.
17. **A percentile bootstrap under-covers with few tasks** (93% at 29 tasks, 89% at 10). Fixed with the expanded-percentile correction; measured 94-95% afterwards.
18. **The exact paired test cannot reject below 6 differing tasks** (min p = 2/2^k). With 4 differing tasks the CI excluded 0 but p = 0.125, so the engine said *borderline*, which is correct, and my first test expected the opposite. The test now documents it.
19. **Power is the honest headline limitation:** ~34% to detect +8.6 pp with 29 tasks at N=5. More tasks help more than more trials (the task-sampling part of the variance does not shrink with N).
20. **Test debris had accumulated in the dev database** (25 junk experiments and configs, and 25 versions of a stray task `t` that `tasks: "all"` experiments would have swept in; one was visible as "30 tasks" in the launcher). Cause: API e2e tests ran against the dev DB. They now create and drop a throwaway database per run, like the worker DB tests. Lesson: a UI that lists "everything in the DB" is a good smoke test for isolation.
21. **Postgres `count(*)` returns bigint, which `pg` serialises as a string.** The experiment list returned `"435"`; fixed with explicit casts, and the e2e test asserts numeric types.
22. **No chart library.** Interval plots are a 60-line SVG component: what is drawn is exactly what was computed, and there is nothing to configure wrongly.

## Real experiment 1 (launched Day 4): finished, then found contaminated, then rerun as EXP-004 (report: docs/experiment-EXP-004.md)
Pre-registered in the experiment record before any trial ran. Configs: Hermes + Haiku 5.5 with memory+skills off / on, and the minimal loop + Haiku 5.5; all 29 tasks; N=5 (435 trials). Estimate from the launcher: $0.56 and ~46 min (actual: $0.56, 33 min, 0 infrastructure errors, 0 retries). H1 (primary): memory+skills raises pass rate, concentrated in the 8 memory/skill tasks, ~0 change on the other 21. H2 (secondary): Hermes vs minimal loop, same model, no detectable pass-rate difference but ~3x tokens/time.

**What EXP-003 showed.** H1: 72.4% -> 97.2%, +24.8 pp [+9.7, +42.1], sign-flip p = 0.0078, McNemar p = 0.016, "better"; 7 of the 8 memory/skill tasks went 0/5 -> 5/5. H2: +4.1 pp [0.0, +12.4], p = 0.5, "within noise". On its face this confirmed both hypotheses.

**Why I did not stop there: I read the trajectories of the surprising cell.** One task, `commit-message`, was 0/5 for Hermes-without-skills and 5/5 for the minimal loop *also without skills*. That is the only task that moved in H2, so it deserved a look. In the minimal-loop trace the agent ran `find / -iname "*commit*"` and read `/skills/commit-style/SKILL.md`: the skill library, which the config had disabled.

23. **Contamination: the skills ablation leaked through the filesystem.** The compose bind mount at `/skills` was world-readable inside the worker container. The agent (uid 20000+) could list and read it. Counting trials whose trace touched the library: 7, all in the minimal-loop config (`commit-message` 5/5 trials, `report-header` 1, `updated-convention` 1); zero Hermes trials. Consequences: **H1 was unaffected** (no Hermes trial touched it), **H2 was contaminated** (the whole +4 pp came from this one task).
24. **Why my safeguard missed it, and what that teaches.** Day 2's isolation work had `private_library()` copy the library to a root-only directory, and its docstring even named this exact risk. But it protected the *copy*; the *source mount* stayed readable, and the isolation test asserted only on the copy (one line literally asserted "the mounted original IS readable by agents" as a control, without treating that as a defect). A safeguard that is tested in isolation can be green while the system is still open. What found it was reading one trajectory, not a test.
25. **Fix, in two layers.** (1) The library is mounted under `/opt/private` (mode 0700, created in the worker Dockerfile), so agent uids cannot even traverse to it. (2) A fail-closed startup check: the worker walks the whole filesystem *as an unprivileged agent uid* looking for any directory named like one of our skills; if it sees one, it refuses to start. This turns "I believe it is hidden" into a checked fact and catches future mistakes of the same kind (a stray backup, a new mount). Tests: a control showing the probe detects a world-readable copy and misses a hidden one, and a check of the real mount. Probe result in the running container: 0 visible skill directories for uids 20000 and 20007. The test script itself had a world-readable skills mount, and the probe flagged it, which is the probe working as intended.
26. **Decision: rerun everything as EXP-004, report EXP-004.** Rerunning is cheap ($0.56, 33 min) and gives one internally consistent experiment on fixed infrastructure. Same config hashes and tasks, so it is also an independent replication of H1. EXP-003 stays in the database as the record of the incident and is cited in the write-up as such, not hidden.

27. **A zero-width interval is a lie, and real data found it.** On EXP-004 the two harnesses were identical on all 29 tasks, so every per-task delta was 0 and the bootstrap returned [0, 0] with a "minimum detectable effect" of 0. Simulating a zero-inflated world confirmed the method was over-confident in that regime (coverage as low as 64-82%). Fix: an exact zero-difference bound for the all-zero case, a visible warning when fewer than 6 tasks differ, and an honest note that the verdict (exact test + CI must agree) remains calibrated where the interval is not. `docs/stats-validation.md` section 4. A simulation is only as good as the world it generates; the real experiment was the test the simulation could not be.
28. **Billing reconciliation.** Platform-computed cost vs OpenRouter's own usage counter over a controlled interval (EXP-004): $0.460 computed vs $0.478 billed (+4%). The account-wide figure is higher still ($2.04 billed vs $1.62 computed for all 1,335 scored trials) because the account also paid for judge validation, a failed pilot attempt, retries and killed calls, which the trials table does not record.
29. **Timeouts are graded on the workspace as it stood.** A killed trial is not an automatic failure: in EXP-004 a Hermes trial hit the 300 s wall clock after it had written a correct `calc.py` and passed. Consequence: its latency is censored at 300 s and its trace is lost (the runner writes traces at the end). Both are on the open list.
30. **Failure analysis (stretch) built**: `scripts/failure_analysis.py`, rule-based (resource limit, missing capability, context misapplied, capability unused, judge criteria unmet, wrong code, wrong output) with a `[disclosed]` tag for agents that admitted a gap, plus a contamination check. Ran on both experiments: EXP-003 flags the leak, EXP-004 reports none; 96% of EXP-004's failures are the mechanism under test.
31. **Cost is not tokens.** Hermes sends 3.0x the tokens of the minimal loop but costs 18% less per trial, because 88-90% of its input is cache reads (the minimal loop has no prompt caching). Any "efficiency" comparison reported in tokens alone would have the ranking backwards.

## Open items
- A trial killed by the hard wall-clock limit loses its trace (the runner writes it at the end). Incremental trace flushing is the fix.
- Retry attempts that fail keep only an error string, not their partial trace.
- A hanging provider call looks like a slow model; a metering proxy would separate them.
- A second human labeller for the judge validation.
- More tasks: the set saturates on strong models and the interval is dominated by task sampling (see power, finding 19).
- Failure analysis (stretch) is not built yet.

## Day 5 simplification review (what changed and why)
32. **Explicit registries replace auto-discovery.** Harnesses, graders and providers were found by scanning packages and decorators (`pkgutil`, `@register_*`). Nothing demanded that, and it made "where is X registered?" a search problem. Now each is a plain dict or function you can read top to bottom. Cost: adding a harness is "new file + one line" instead of "new file". The adapter boundary is unchanged: the core never names a concrete harness.
33. **Reproducibility gap found and closed: `skills: true` pinned no skill text.** A config stores only the setting, not the files, so editing a skill would silently change results under the same config hash. Each trial now records the list of installed skills and a digest of their exact text (`harness_meta.skills`, shown on the trial page). Trials from before this change show "not recorded". Limit: the digest makes a mismatch *visible*; it does not store the skill text itself.
34. **Experiments are numbered (EXP-001…) and titled** instead of named like `real-2`. The UUID stays the key; migration `002_experiment_serial.sql` backfills in creation order. The old `real-1`/`real-2` appear in older notes as EXP-003/EXP-004.
35. **Smoke test of the refactor with real model calls** (12 trials, about a cent): memory+skills config passed 6/6 on the memory and skill tasks, the minimal loop 0/6, as in EXP-004; skill digests identical across trials; no infra errors. The smoke experiment was deleted afterwards so numbering stays contiguous.
36. **UI restyled from one token file, still no UI library.** Sidebar shell, a flat page header, summary cards, filter cards, 44px controls, status chips, Inter font self-hosted via `@fontsource/inter` (the only new dependency; works offline). All colours, sizes and radii are CSS variables in `ui/src/style.css`, so the look changes in one place. The alternatives (a component library such as Vuetify or PrimeVue) would add a large dependency and rework every view for no change in function. The spacing, colour and component rules came from an internal design-system brief; no company name or branding is used.
37. **Task ids lose their category prefix.** `code-fizzbuzz` became `fizzbuzz` because the category is its own column; the one clash (`memory-report-header` vs `skill-report-header`) became `remember-report-header` and `report-header`. The id is part of a task's content hash, so each renamed task is a new version. The dev database was migrated in place (new hash = hash of the spec with the new id, trials re-pointed, the old version row removed; backup taken first) so that old experiments show the same names as new ones; the exports in `docs/results/` were regenerated. A fresh install needs none of this. Alternative: keep old ids on old experiments. Rejected: the same task would appear under two names across tabs.
38. **Failure analysis moved from a script into the product.** `scripts/failure_analysis.py` produced a markdown file nobody opens while exploring results. The same first-match-wins rules now run in `api/src/diagnosis.ts` and feed a Diagnosis tab (failures by config, tasks with failures with their trials, and the contamination check). The script stays for the written reports. Both are heuristics, not ground truth.
39. **Paging is client-side, 20 rows by default.** An experiment has at most a few thousand trials, which the browser handles; server paging would add a query contract for no gain at this size.
40. **A task can be added from the UI** (`POST /tasks` with YAML text, validated by the same schema as the files). It lands in the database only; saving the YAML under `tasks/` as well keeps it in git. Alternative: write the file from the API. Rejected: the compose mount is read-only for safety.
41. **Mock tools are one task field, not a service.** `tools` (name, description, JSON Schema, responses) and `disable_builtin_tools` are optional fields of the task spec, stored in the same content-hashed version. No server, no MCP, no new table. Alternative: a tool registry with its own versions. Rejected: a tool only makes sense inside one task, and a separate registry would add a second thing to version and keep consistent.
42. **No defaults on the new fields, so old hashes stay.** The task hash is a hash of the parsed spec. Giving `tools` a default `[]` would have changed every existing task's hash and orphaned every past experiment. The seed after the change reports "30 loaded (1 new)": the 29 old tasks are untouched.
43. **One toolbox, two thin adapters.** `mocktools.py` does the validation, schema checking and responses; Minimal passes its definitions to the API request and Hermes registers one handler per tool. Both see the same canonical schema (always `type: object`, `properties`, `required`, sorted by name). Found by probing Hermes: it rewrites union types and always adds `required`/`properties`, so only a plain subset is allowed; non-core tools are hidden behind `tool_search` unless that is switched off for the trial, which is done in the trial's own config; Hermes skips argument checks for non-built-in handlers, so the toolbox validates itself.
44. **Disabling built-ins is checked by name.** `disable_builtin_tools: [terminall]` would silently disable nothing and spoil the experiment, so unknown names are rejected when the task is saved and again before a trial. Disabling `terminal` also removes `process_manage` in Hermes. Hermes answers a call to a removed tool with plain text; the trace now marks that as an error.
45. **`tool_trace` scores the trajectory, not just the answer.** Alternatives are explicit (`trajectories`), so two valid orders both pass and the reason for a failure is in the grader text. Unnecessary calls are calls matching no step of the chosen trajectory, capped by `max_extra_calls`. Alternative: compare against one reference sequence. Rejected: it fails legitimate variation.
46. **Found while testing: going back to older task content did not make it current.** "Latest version" is the newest row, and saving content that already existed inserted nothing, so removing a task's mock tools (identical to its earlier version) left the tools version current. A deliberate save now moves the matching version back to current. The start-up seed does not do this, otherwise every restart would undo edits made in the UI (a test covers it).

47. **Trajectory metrics reuse the grader; nothing new runs.** `tool_trace` already had the matched trajectory and the classified calls, so seven metrics (selection precision and recall, argument accuracy, sequence compliance, unnecessary, forbidden and invalid calls) are computed from the same data into `details.metrics`, and the API aggregates them from stored `grader_results`. Each is a `{num, den}` pair so any level can sum numerators and denominators exactly.
48. **Every call is in one class.** Forbidden, then invalid, then matched, else unnecessary, so the call-count metrics never double count and add up to all calls. The old `max_extra_calls` check keeps its older, broader meaning.
49. **N/A is not zero.** A metric that does not apply is `null`; one with nothing to divide by has `den = 0`. Both display as N/A and are left out of averages. Precision with no calls is N/A, recall with no calls is 0 (a miss).
50. **Outcome, trajectory and efficiency are separate columns, never a composite.** `outcome_passed` (required graders other than `tool_trace`) and `trajectory_passed` are derived on read from `grader_results` and the task's `required` flags; efficiency stays on its own tab. The pre-existing rule that a required `tool_trace` also feeds `passed` is documented, and `required: false` opts out.
51. **Tool-metric comparisons are descriptive.** With a handful of tool tasks a verdict would overclaim, so a paired change shows the number of tasks, an interval from 5 paired tasks and a warning under 10, but no p-value.
52. **The task form and its YAML are two views of one task.** Add/Edit task is a structured form (required fields marked, fields per grader type, sections that fold away) beside a YAML pane that can be previewed or edited. Form edits rewrite the YAML; valid YAML edits rewrite the form; invalid YAML keeps the form at its last valid state and blocks saving, and the saved text is always the YAML shown. Why: a bare text box let people save tasks that failed validation and never said which keys a grader needs, but experienced users still want to paste or tweak YAML. Guards: a test loads every file in `tasks/`, runs it through the form and back, and requires the same content, so editing an untouched task cannot create a new version; keys the form has no field for (such as `reference`) and unknown grader keys are kept, not dropped.
53. **Lists are newest first.** Configs (with Version and Created columns) and tasks are ordered by creation time, newest first, so what you just made is at the top.
