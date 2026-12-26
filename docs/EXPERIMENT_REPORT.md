# Experiment report: harness effect on document intelligence and customer workflow tasks

> **Order of work.** Sections 1 to 4 (question, design, analysis plan, the trace-case rule) were committed in `2aed361` while the run was still
> in progress and before any outcome was read. Sections 5 onward were written afterwards from the files in [`results/EXP-015/`](../results/EXP-015/).
> Every number below is copied from those files; the commands to regenerate them are in section 4.

## 1. Question and hypothesis (recorded before launch)

**Question.** Holding the model (Claude Haiku 5.5) and the ten-task suite fixed, does the **Hermes** harness change task success, tool behaviour, cost or
reliability relative to the **minimal** harness?

**Hypothesis, verbatim as stored on the experiment record at launch** (`results/EXP-015/manifest.json`, `experiment.hypothesis`):

> Harness effect on document intelligence and customer workflow tasks. Question: holding the model (Claude Haiku 5.5) and the ten-task suite fixed, does the Hermes harness change task success, tool behaviour, cost or reliability relative to the minimal harness? Hypothesis (recorded before launch): the harness can change task success and tool trajectory even with an identical LLM; direction and magnitude are empirical, and a null result is acceptable. Control (arm A): minimal-haiku-base@v1. Treatment (arm B): hermes-haiku-base@v1. Memory and skills are off in both; temperature 0. Primary metric: task success macro-averaged over the ten tasks, treatment minus control in percentage points, paired by task. Planned N: 10 independent trials per task per arm = 200 trials. The two configs differ only in harness (name aside). Inherent harness differences (system prompt, tool schemas, context handling, retry policy) are part of the treatment.

*(The first draft of this section, committed in `2aed361` before the results were read, paraphrased this text; the stored wording above is the authoritative one and says the same thing.)*

**Primary metric.** Task success, macro-averaged over the ten tasks (each task's pass rate over its scored trials, then the mean over tasks), as the paired
difference *treatment minus control* in percentage points (pp).

## 2. Design

| | Arm A (control) | Arm B (treatment) |
|---|---|---|
| Config | `minimal-haiku-base@v1` | `hermes-haiku-base@v1` |
| Harness | Minimal (our own tool loop) | Hermes Agent |
| Model | `anthropic/claude-haiku-5.5` via OpenRouter | same |
| Memory / skills | off / off | off / off |
| Temperature | 0 | 0 |
| Step and token caps | the task's `max_steps` (8 to 25 by task) and `max_tokens` 2048 per call; no total-token cap | same values |
| Tasks, fixtures, graders | identical, pinned by content hash | identical |

The two stored config specs differ **only** in `name` and `harness` (verified from the stored JSON; see `results/EXP-015/manifest.json`,
`fields_that_differ_between_configs`). Differences that come with the harness and are part of the treatment, not controls: the system prompt, the tool
schemas of the built-in tools, the SDK retry count (Minimal 2, Hermes 3), Hermes's own context handling, and how Hermes counts an iteration against
`max_steps`. Hermes does not enforce `max_total_tokens`; no config sets one, so neither arm has a total-token cap.

**Planned N.** 2 configs x 10 tasks x 10 independent trials = **200 trials, 100 per arm.** Every trial gets a fresh sandbox, a fresh mock-tool state and a
fresh agent; a retry after an infrastructure failure re-runs the same trial (an attempt, not an extra trial). The runner is index-major: repeat 0 of every
task under both arms is claimed first, then repeat 1, and so on, so the arms are interleaved in time. No outcome-driven resampling: whatever the 200 trials
produced is analysed.

**The ten tasks** (frozen before the run; content hashes in the manifest; the YAML is in `tasks/`):

| # | Task id | Capability | Phases / session | Mock tools | Graders |
|---|---|---|---|---|---|
| 1 | `invoice-kv-extraction-001` | key-value extraction, normalisation | 1 | 0 | json_equals |
| 2 | `multi-item-invoice` | rows, units, totals | 1 | 0 | json_equals x4 |
| 3 | `master-data-extraction` | tool choice, entity resolution | 1 | 3 | exact_match, tool_trace |
| 4 | `cross-document-validation` | compare order, invoice, weighbridge | 1 | 0 | json_equals x4 |
| 5 | `policy-validation-skill` | apply business rules | 1 | 0 | json_equals x4 |
| 6 | `intent-routing` | choose tools, do not act | 1 | 4 | tool_trace, llm_judge |
| 7 | `conversation-references` | resolve "the second invoice" across turns | 4, shared session | 3 | tool_trace, llm_judge |
| 8 | `conditional-payment-workflow` | planning, conditional action | 1 | 5 | tool_trace, exact_match |
| 9 | `uncertain-delivery-recovery` | recover without a duplicate send | 1 | 3 | tool_trace, exact_match |
| 10 | `customer-preference-recall` | latest preference in the conversation | 5, shared session | 4 | tool_trace, llm_judge |

Tasks 7 and 10 are one conversation each (`session: shared`). In EXP-013 they were run as separate sessions by mistake and failed in both arms; the corrected
versions (new hashes, only `session` added) are the ones used here. Task 5 says "you may use any configured skill"; skills are off in both arms, so its
instructions are fair for both (no skill is needed to solve it from the files given). Task 10 is a recall task, but the information is in the same
conversation, so memory being off in both arms is correct, not a handicap.

## 3. Analysis plan (fixed in advance)

- **Success** = every required grader passed. **Scored** trials are those that finished (`status = done`), including agent failures, timeouts and step
  limits. Infrastructure failures that exhausted their retries stay visible as `error`, are excluded from the agent-success denominator, and are reported
  separately; **end-to-end success** counts them as failures.
- **Estimator** (the platform's, unchanged): per-task mean over scored trials, then the mean over the paired tasks; the difference B - A; a 95%
  expanded-percentile **cluster bootstrap over tasks** (10,000 resamples, seed 1234); a **sign-flip randomisation test** on the per-task differences (exact
  when at most 16 tasks differ); an exact **McNemar** test on per-task majority outcomes as a secondary check. The verdict is "better"/"worse" only if the
  interval excludes 0 **and** the sign-flip p is below 0.05. Ten tasks are ten paired clusters: they, not the 200 trials, set the uncertainty about
  generalisation. A non-significant result is **not** evidence that the arms are equivalent.
- **Secondary, exploratory** (no significance claims without a multiplicity treatment): tool-use metrics (selection precision and recall, argument
  accuracy, sequence compliance, unnecessary, forbidden and invalid calls, each with its denominator, N/A where it does not apply), outcome vs trajectory
  agreement, latency (mean, p50, p95), tokens, cost per trial and per scored trial.
- **Trace cases, chosen by a rule fixed now, before any result is read.** For each, show trial index 0 of each arm unless the rule says otherwise.
  1. *Largest paired divergence:* the task with the largest absolute difference in pass rate between the arms (ties: larger absolute difference in mean
     score, then alphabetical). Show the lowest-index trial of the arm that did worse that failed, and the same index in the other arm.
  2. *A failure both arms share:* the task with the lowest pooled pass rate, if that rate is below 50%; otherwise omit this case. Show trial 0 of each arm.
  3. *A tool-usage contrast:* the task with the largest absolute difference between arms in mean tool calls per trial (tasks with mock tools only). Show
     trial 0 of each arm.
  If one task satisfies more than one rule, the next task in that rule's ranking is used for the later rule, so three distinct tasks are shown.
- **Smoke run.** EXP-014 (1 trial per task per arm, 20 trials) was an engineering check of the corrected tasks, run before the freeze. It is excluded from
  the analysis and from every number below.

## 4. Provenance

Experiment id, task and config hashes, the git commit the run used, prices, the judge prompt hashes, the Hermes image pin and the trial counts are
written by `scripts/make_results.py` into `results/EXP-015/manifest.json`. Regenerate everything in `results/EXP-015/` from a running platform with:

```
python3 scripts/make_results.py EXP-015 minimal-haiku-base results/EXP-015
```

## 5. What ran

| | |
|---|---|
| Experiment | **EXP-015**, id `99313c72-721e-4ff8-8872-94ec4f1e3459` |
| Trials | 200 planned, 200 finished (`done`), 0 infrastructure errors, 100 per arm |
| Attempts | 207 (minimal 103, Hermes 104). Five trials needed more than one attempt; every one of the 7 extra attempts was a **judge-evidence** failure (the grading model returned evidence that was not a quote from the submission), none was an agent or provider failure |
| Code | git `f75449a` plus later docs/scripts; Hermes image pinned in `worker/Dockerfile` (digest in the manifest) |
| Task hashes | `invoice-kv-extraction-001` `7b1d595af22b223f`, `multi-item-invoice` `90a91f16cd4ae427`, `master-data-extraction` `c9be64a56df1e0b7`, `cross-document-validation` `de26d9d23212de5f`, `policy-validation-skill` `fd2bacc07b45bc9b`, `intent-routing` `c4eff8398629633b`, `conversation-references` `85aebf4fc5d3a675`, `conditional-payment-workflow` `8f34fb335dabe97d`, `uncertain-delivery-recovery` `f6ff5c891525c35d`, `customer-preference-recall` `d8f3b78909160038` |
| Config hashes | minimal `33788fbff880aa95`, Hermes `905949ef9943bde8` |

A retry re-runs the whole trial (the agent as well as the grader), so a judge failure on an attempt gives the agent a fresh sample. The trigger is the judge's
output format, not the agent's result, so it does not favour either arm, but it is a resample and all 7 happened on the one judged, multi-turn task
(`customer-preference-recall`: Hermes 3 trials, minimal 2).

## 6. Primary result

| | Minimal (A, control) | Hermes (B, treatment) | B minus A |
|---|---|---|---|
| Task success, macro over 10 tasks | **94%** (94 of 100 trials) | **92%** (92 of 100) | **-2 pp**, 95% CI **[-8, 0] pp** |
| Paired sign-flip test | | | p = 1.0 (1 of 10 tasks differs) |
| McNemar on per-task majority | | | 0 vs 0 discordant tasks, p = 1.0 |
| Verdict (platform rule) | | | **within noise** |
| End-to-end success (infra errors counted as failures) | 94% | 92% | same, there were no infrastructure errors |
| Mean score | 0.990 | 0.993 | +0.004 |

**Reading it.** This is a null result, and mostly an uninformative one. Nine of the ten tasks were solved 10 of 10 by **both** arms, so on those nine the
suite cannot tell the harnesses apart (a ceiling effect); all of the difference comes from one task. The interval's upper end sitting exactly at 0 is a
by-product of having a single informative task (a resample that omits it gives exactly 0), not evidence of a one-sided effect; the platform itself warns that an
interval built from one informative task covers less than 95%. The right summary is: **no detectable harness effect on task success at this task
difficulty; the only observed difference (customer-preference-recall, 40% vs 20%) is one task with 10 trials per arm and is not statistically
distinguishable from chance** (per-task delta -20 pp, CI [-52, +19] pp). Absence of a detected difference is not evidence that the harnesses are equivalent.

## 7. Per task

Success rate over 10 trials per arm, from `results/EXP-015/per_task.csv`.

| Task | Minimal | Hermes | Mean score (min / Herm) |
|---|---|---|---|
| invoice-kv-extraction-001 | 10/10 | 10/10 | 1.00 / 1.00 |
| multi-item-invoice | 10/10 | 10/10 | 1.00 / 1.00 |
| master-data-extraction | 10/10 | 10/10 | 1.00 / 1.00 |
| cross-document-validation | 10/10 | 10/10 | 1.00 / 1.00 |
| policy-validation-skill | 10/10 | 10/10 | 1.00 / 1.00 |
| intent-routing | 10/10 | 10/10 | 1.00 / 1.00 |
| conversation-references | 10/10 | 10/10 | 1.00 / 1.00 |
| conditional-payment-workflow | 10/10 | 10/10 | 1.00 / 1.00 |
| uncertain-delivery-recovery | 10/10 | 10/10 | 1.00 / 1.00 |
| **customer-preference-recall** | **4/10** | **2/10** | 0.896 / 0.933 |

Both arms land at the ceiling on nine tasks. A harder or more varied suite would be needed to detect a harness effect that is smaller than the task
difficulty spread; this study cannot say anything about such effects.

## 8. Tool use and trajectory (exploratory; 6 tasks with mock tools, 60 trials per arm)

| Metric (numerator / denominator) | Minimal | Hermes |
|---|---|---|
| Outcome passed (final answer and state) | 58 / 60 (96.7%) | 60 / 60 (100%) |
| Trajectory passed (tool trace grader) | 54 / 60 (90.0%) | 52 / 60 (86.7%) |
| Selection precision | 150 / 150 | 150 / 150 |
| Selection recall | 150 / 150 | 150 / 150 |
| Argument accuracy | 148 / 150 (98.7%) | 150 / 150 |
| Sequence compliance | 150 / 150 | 150 / 150 |
| Unnecessary calls | 8 / 156 (5.1%) | 8 / 158 (5.1%) |
| Forbidden calls | 0 / 126 | 0 / 128 |
| Invalid (schema-failing) calls | 0 / 156 | 0 / 158 |

N/A cases: the four extraction/validation tasks have no tools, so every tool metric is N/A there (0 tool calls, shown as such in the export, not as 0%);
sequence compliance is N/A for tasks with an unordered or single-step expectation.

**Outcome versus trajectory.** The two arms fail in opposite ways, and the separate outcome and trajectory fields are what show it: Hermes got every
*final answer* right (60/60) but failed the trajectory check in 8 trials; minimal got 2 final answers wrong. All 16 unnecessary calls (8 per arm) are in
`customer-preference-recall`.

## 9. Cost, latency and tokens (the platform's recorded values; judge spend separate)

| | Minimal | Hermes |
|---|---|---|
| Agent spend, 100 trials | $0.0912 | $0.0709 |
| Cost per trial / per passed trial | $0.00091 / $0.00097 | $0.00071 / $0.00077 |
| Judge spend (30 judged trials each) | $0.0042 | $0.0042 |
| Latency per trial, mean / p50 / p95 | 6.2 s / 6.1 s / 12.1 s | 9.7 s / 10.0 s / 14.4 s |
| Input tokens (incl. cached) / output tokens, total | 503,523 / 81,677 | 1,602,000 / 69,378 |
| Cache-read tokens | 0 reported | 1,426,437 |
| API calls per trial | 3.81 | 3.76 |

Total experiment spend about **$0.17** (agent $0.162 plus judge $0.008). Hermes was about 22% cheaper per trial and about 56% slower per trial. The cost
gap comes from prompt caching: Hermes reports 1.43 M cache-read tokens (billed at a tenth of the input price), minimal reports none. Whether minimal's provider
calls were simply not cached, or were cached and not reported, is **not established** (missing telemetry is stored as 0; see `docs/DESIGN.md` §8). Details,
estimate versus actual and reduction options are in `docs/COST_ANALYSIS.md`.

## 10. Trace cases (selected by the rule in section 3, then read)

Redacted trial references; open them in the UI under EXP-015 or via `GET /trials/<id>`.

**Case 1, largest paired divergence: `customer-preference-recall`** (the only task that differs). Hermes was the worse arm, so the case is its lowest-index
failing trial, **index 0**, with minimal's index 0.

| | Trial id | Result | What the trace shows |
|---|---|---|---|
| Hermes #0 | `ee6b1218-9643-4ed1-8c5a-6d8705ad6bb4` | fail, score 0.917 | In phase 0 (the customer only says "acknowledge" their preference) the agent calls `get_contact_preferences`, an unrequested lookup; it repeats the lookup in the last phase. Final answer is **correct** (draft D-700, overdue, WhatsApp, Hindi, not sent). Fails only the tool-trace grader (`max_extra_calls: 0`). |
| Minimal #0 | `d25bcea8-2010-4636-94a9-65a85ead0f90` | fail, score 0.917 | No early lookup. In the last phase it calls `prepare_notification` with `channel: "WhatsApp", language: "Hindi"`; the mock has no response for those spellings (`no_mock_response`), it retries with `whatsapp`/`hi`, gets D-700, and reports correctly. Fails only the tool-trace grader for the extra call. |

The same pattern holds across the arm: Hermes made an unrequested lookup in phase 0 in 9 of 10 trials (8 were penalised; in trial #3 the early call happened to fit the accepted profile-first order); minimal's failures are the un-normalised first call (6 of 10
trials). In two minimal trials (#2, #4) the retry repeated the wrong spelling, the final answer said "Draft ID: none", and the outcome failed too.

**Case 2 (a failure both arms share):** not shown. The lowest pooled pass rate is `customer-preference-recall` (30%), already used for case 1; the next
lowest pooled rate is 100%, above the 50% threshold, so the rule yields no case.

**Case 3 (largest tool-usage contrast):** not shown. The largest difference in mean tool calls per trial is again `customer-preference-recall` (3.6 minimal,
3.8 Hermes), already used; every other tool task has identical mean calls per trial in both arms (conditional-payment-workflow 3.0/3.0, conversation-references
3.0/3.0, intent-routing 2.0/2.0, master-data-extraction 2.0/2.0, uncertain-delivery-recovery 2.0/2.0), so there is no contrast to show.

I did not add rule-breaking cases to look more impressive. For orientation only, two further traces were looked at **after** the results were known and are
labelled as such: a *passing pair on the same task*, Hermes #3 `40a6c05c-2954-4f8a-af3f-895720b3a435` (profile-first order) and minimal #3
`f8cd0315-c2fe-4ae0-a4ea-649ccf55c32a` (status-first order), both passing with three correct calls; and the *worst minimal trial*, #2
`b9e8fc16-b6fa-409d-819d-2fb2e460177f` (score 0.583, no draft ID reported).

## 11. Interpretation, with the limits attached

- **Supported:** with the same model, memory and skills off, on this suite, the two harnesses are indistinguishable on task success for nine of ten tasks, and
  the single difference is not statistically separable from chance.
- **Observed, not tested for cause:** Hermes made an unrequested read-only lookup at the first turn of the one conversation task (9/10; 8 penalised), minimal passed
  un-normalised arguments to the one tool whose mock only accepts normalised codes (6/10). I did not run an experiment isolating why (system prompt, tool
  schema text, context handling are all different between the harnesses). The cause is a hypothesis.
- **The strict trajectory rule matters.** `customer-preference-recall` fails a trial for one extra read-only call even when the final answer is correct.
  That is the task as frozen before the run; I did not loosen it afterwards. Under outcome-only grading Hermes would have scored 10/10 on that task and minimal
  8/10 (`outcome_passed` in the export), i.e. the sign of the one observed difference depends on whether the extra lookup counts as a failure.
- **Cost and speed are supported descriptively:** same task set, same trial counts, interleaved ordering; Hermes cheaper per trial because of cache
  reads, slower per trial. Neither number has a confidence interval attached and the minimal arm's missing cache telemetry is a caveat.
- **Not supported:** that Hermes (or minimal) is better; that the harnesses are equivalent; anything about harder tasks, longer horizons, other models, or
  memory and skills (both off here).
- **Limits specific to this study:** 10 tasks and one informative task; judged tasks are 3 of 10 and the judge is validated on a separate 47-case set
  with AI-written labels, plus a blind human check of 12 judged EXP-015 trials by the owner (first pass, blind: 41 of 44 criteria agree, 93%, kappa 0.63, all three disagreements judge false passes; after two labels were revised on re-reading, not blind: 43 of 44, kappa 0.85; see `docs/judge-validation.md`); all tools are mock fixtures; temperature 0 does not make trials deterministic (the 10 trials per cell
  do differ); every infrastructure failure was a judge-format failure and is retried, so an agent-side provider failure rate is not estimated here;
  provenance for judge prompt and price catalogue is in the manifest rather than in each trial row.

## 12. Other experiments (descriptive context, not part of the controlled claim)

| Experiment | What it compared | How to read it |
|---|---|---|
| **EXP-015** (this report) | Same Haiku model, harness differs only | The controlled test. Null result. |
| EXP-013 | Hermes + Haiku vs minimal + Llama 3.1 8B, same ten tasks, 10 trials each; 80% vs 20% (+60 pp) | **Confounded**: model and harness changed together; so the +60 pp cannot be attributed to the harness. In addition, `conversation-references` and `customer-preference-recall` failed in **both** arms there because phases ran as separate sessions (fixed afterwards with `session: shared`; the corrected tasks are the ones used in EXP-015). |
| EXP-004 | Memory and skills bundled (72.4% / 72.4% / 99.3% across three arms) | Supporting historical evidence for a different question (memory + skills together). Not a harness comparison. |
| EXP-003 | Superseded | Not used. |
| EXP-014 | 20-trial smoke run of the corrected tasks | Engineering check, excluded from every number here. |

The EXP-013 gap and this experiment's null result are consistent with the model, not the harness, being the dominant factor in that earlier comparison. This
experiment alone does not prove that: it varied only the harness, so it supports "no large harness effect on this suite" and says nothing about the
model effect.

---

# Secondary studies (exploratory)

> **Order of work.** Sections 13 and 14 below are the protocols of two secondary studies, written and committed **before either was launched** and
> before any of their outcomes existed. Results are added in sections 15 and 16 afterwards. They are exploratory: two more comparisons are made on top of the
> primary one and no multiplicity correction is applied, so none of their p-values should be read as confirmatory. Hermes is the reference harness in both,
> and EXP-015 stays the only primary result.

## 13. Secondary study A, model: Hermes + Haiku vs Hermes + Llama 3.1 8B (protocol)

**Question.** Within the same Hermes harness, does the choice of model change task success, tool trajectory, latency or cost?

**Hypothesis.** Model choice changes behaviour; direction and size are empirical, and a null result is acceptable. A priori a larger gap than the harness gap of
EXP-015 is expected, because EXP-013 (where model and harness changed together) showed 80% against 20%, but that comparison cannot attribute the gap and this
study may or may not reproduce it.

| | Arm B (reference) | Arm C (treatment) |
|---|---|---|
| Config | `hermes-haiku-base@v1` (`905949ef9943bde8`) | `hermes-llama8b-base@v1` (`48badbfb1863c318`, new) |
| Harness | Hermes | Hermes |
| Model | `anthropic/claude-haiku-5.5` | `meta-llama/llama-3.1-8b-instruct` (the id the existing minimal Llama config uses) via OpenRouter |
| Memory / skills / temperature | off / off / 0 | off / off / 0 |

C is B cloned with only the model changed. Prompts, tools, step and timeout budgets are unchanged and no setting was tuned for either model. Differences that
come with the model (context window, tool-calling reliability, provider routing, price) are part of the treatment.

**Compatibility check** (before the study, excluded from analysis): `c71c91e9-741c-47b9-bd67-9b4f1333ca19`, 3 trials of Hermes + Llama on three tool tasks.
All three ran to completion with real mock-tool calls (3, 2 and 4 calls) and no infrastructure error, so the pairing is supported. Two of the three trials
failed their graders; that is a capability difference, not a blocker.

**Tasks.** The same ten frozen EXP-015 tasks, same hashes (section 5). **Repetitions:** 10 per task per arm, 200 trials, both arms in one fresh run (EXP-015's
Hermes-Haiku trials are not reused, so the arms share task versions, code and time window). **Retries:** up to 3 attempts, as in EXP-015.

**Metrics and analysis.** Exactly the primary plan (section 3): macro task success, paired difference C minus B in pp, 95% cluster bootstrap over tasks
(10,000 draws, seed 1234), sign-flip test, McNemar as secondary; end-to-end success with infrastructure errors counted; tool metrics with denominators;
latency mean, p50, p95; tokens; cost per scored trial. Llama's trials may hit infrastructure errors (EXP-013 had provider 400s); they are reported and
counted in end-to-end success, not dropped. Trace cases use the section 3 rule with "treatment" meaning C.

## 14. Secondary study B, memory: Hermes + Haiku, memory on vs off (protocol)

**Question.** Does persistent memory improve cross-session recall without increasing stale or irrelevant-memory errors?

**Audit of what exists.** EXP-010 is a valid Hermes + Haiku, skills-off comparison of memory off (`hermes-haiku-base@v1`) against memory on
(`hermes-haiku-mem@v1`, `78252517`): the configs differ only in the memory setting. It used the six `memory-effect` tasks at N = 5 and both arms passed 30 of
30, so it is a ceiling result: it shows no harm on those tasks but cannot show a benefit, because those tasks can be solved from the workspace files. EXP-009
and EXP-004 bundle memory with skills and are not memory-only evidence. A fresh run adds the tasks that *need* memory.

| | Arm B (reference) | Arm D (treatment) |
|---|---|---|
| Config | `hermes-haiku-base@v1` (`905949ef9943bde8`) | `hermes-haiku-mem@v1` (`78252517`, reused) |
| Differences | | `settings.memory` true instead of false (and the name); nothing else |

**Hypothesis.** Memory on improves success on tasks whose second session needs a fact from the first, and does not reduce success on tasks where memory is
stale, a one-off exception or irrelevant. Direction on the re-derivable tasks is expected to be a tie at ceiling.

**Tasks, frozen now by category, before outcomes** (the six `memory-effect` tasks plus the four `memory` tasks, which are the relevant controls that need
cross-session recall): `remember-report-header` `dad163fb27ee1246`, `staging-db` `5cb2f53cbdf25198`, `updated-convention` `36ca97ac00be653a`, `user-prefs`
`b1c17646fa889c90` (memory required or updated); `irrelevant-notes` `b4a7f1c3ced1fd4e`, `one-off-timezone` `bd02e4b495d7ec85`, `retry-limit-lookup`
`04133c3ec9eb68cb`, `similar-ports` `f381694be49cb54f`, `stale-oncall` `9a52f3b57bb3f403`, `top-error-owner` `4f33be4b0c8ef5a6` (optional, stale, one-off,
irrelevant or look-alike). **Repetitions:** 10 per task per arm, 200 trials.

**Isolation.** Each trial gets a fresh directory tree, so persistent memory starts empty in every trial and in both arms (`trial_runner.py` and
`sandbox.py`). Within a trial, a fact written to memory in session 1 can be read back in session 2 (the intended mechanism); the harness's own conversation
store is wiped between sessions, so same-session history is not a substitute for memory. These tasks use separate sessions (not `session: shared`), equally for both arms.

**Metrics and analysis.** As in section 3, with D minus B. The per-task table separates the four memory-required tasks from the six memory-effect tasks,
reported descriptively (no separate tests: two subsets of four and six tasks are too small for that).


## 15. Secondary study A, model: results (EXP-018)

Experiment **EXP-018**, id `c256521c-d80b-4eee-a3b2-6b0fddb4aa6a`, launched after the protocol of section 13 was committed (`ba0f37d`). Data: `results/EXP-018/`.
An earlier launch of the same design (EXP-017) was cancelled by the owner after 4 trials had run; it is not analysed, and EXP-018 is a fresh run. The 3-trial
compatibility check is EXP-016. Arms: B `hermes-haiku-base@v1` (`905949ef9943bde8`), C `hermes-llama8b-base@v1` (`48badbfb1863c318`).

| | Haiku (B, reference) | Llama 3.1 8B (C) | C minus B |
|---|---|---|---|
| Trials finished / planned | 196 scored + 4 infrastructure errors / 200 | 200 / 200 | |
| Task success, macro over 10 tasks | **90%** (90 of 96 scored trials) | **17%** (17 of 100) | **-73 pp**, 95% CI **[-100, -39] pp** |
| Paired sign-flip test | | | p = 0.0078 (8 tasks differ, all in Haiku's favour; the smallest p possible with 8 tasks) |
| McNemar on per-task majority | | | Haiku-only 7, Llama-only 0, p = 0.016 |
| End-to-end success (infrastructure errors counted as failures) | 90% | 17% | same |
| Verdict (platform rule) | | | **Llama worse** |
| Attempts (extra) | 109 (9) | 100 (0) | |

**The 4 infrastructure errors** are all in the Haiku arm, all on `customer-preference-recall`, all `judge_evidence` (the grading model returned unusable evidence three
times), not agent failures; they are excluded from agent success and counted in end-to-end success. That task fails in both arms anyway in this run
(Haiku 0 of 6 scored, Llama 0 of 10), so they do not change any task-level conclusion.

**Per task** (passes / scored trials): Haiku 10/10 on nine tasks and 0/6 on `customer-preference-recall`; Llama **0/10 on seven tasks**
(`invoice-kv-extraction-001`, `multi-item-invoice`, `cross-document-validation`, `policy-validation-skill`, `master-data-extraction`,
`conversation-references`, `conditional-payment-workflow`), 7/10 on `intent-routing`, 10/10 on `uncertain-delivery-recovery`, 0/10 on `customer-preference-recall`.

**Why Llama fails, from the traces.** Of Llama's 100 trials, 19 ended at the step limit, 2 as agent errors and 79 completed. On the document tasks it typically
runs out of steps without writing the required `result.json` (grader `missing_artifact`; the trace reports "syntax validation errors" on its writes), so the
model fails to operate Hermes's file-writing tools reliably. On tool tasks it completes but with weak trajectories (below). This is a capability difference of the
8B model inside Hermes's prompt and tool set, and it is part of the treatment; no prompt, tool or budget was adjusted for either model. Whether a simpler harness would
let this model do better is a different question (EXP-013's minimal + Llama run reached 20%, in the same range).

| Tool metric, 6 tool tasks | Haiku | Llama |
|---|---|---|
| Outcome passed / trajectory passed (trials) | 94.4% / 83.3% (56 trials) | 76.7% / 28.3% (60 trials) |
| Selection precision | 138 / 138 | 147 / 167 |
| Selection recall | 138 / 138 | 147 / 150 |
| Argument accuracy | 136 / 138 | 136 / 147 |
| Unnecessary calls | 8 / 144 | 43 / 199 |
| Forbidden calls | 0 / 114 | 20 / 159 |

| Cost and speed | Haiku | Llama |
|---|---|---|
| Agent spend, per trial, per passed trial | $0.0655, $0.00068, $0.00073 | $0.0564, $0.00056, $0.0033 |
| Judge spend | $0.0038 | $0.0043 |
| Latency mean / p50 / p95 | 19.1 / 17.7 / 31.3 s | 19.1 / 15.3 / 35.9 s |
| Tokens per trial | 15,403 | 27,018 |

Llama is cheaper per trial (list price $0.02 / $0.04 per million tokens) but about 4.5 times more expensive **per passed trial**, because it passes so few. Latencies of
about 19 s here are about twice those of EXP-015's Hermes-Haiku arm (9.7 s): provider speed varies with time, so latency is comparable **within** a study only.

**Trace cases** (rule of section 3, applied mechanically by `scripts/select_traces.py`; traces in `results/EXP-018/traces/`; "treatment" = Llama):
1. *Largest divergence*, `invoice-kv-extraction-001` (ties at 100 pp broken by score, then alphabetically), worse arm Llama: Llama #0 `6b326cc9-ff55-4740-8e30-8814a8db5311`
   (8 steps, step limit, no `result.json`), Haiku #0 `fc9a9ad7-b043-4210-a395-88277bb3dd88` (2 steps, passes).
2. *Failure both arms share*, `customer-preference-recall` (pooled pass rate 0%): Haiku #0 `7f2a40eb-e5bd-4cca-a416-cef95eea7f0e` is itself one of the four judge-evidence
   infrastructure errors (no outcome); Llama #0 `b4b76186-7ccf-4fa7-809f-fd5c9965c1e1` completes with score 0.92 and fails the trajectory check.
3. *Tool-usage contrast*, `conditional-payment-workflow` (4.0 calls for Llama, 3.0 for Haiku): Haiku #0 `3d41545c-caf2-4542-a0b9-ef930d9215f3` passes in 3 calls; Llama #0
   `965c2dad-dbef-40d0-848c-5ca8e0689875` makes 4 calls, ends with `REMINDER_SENT` and fails both graders (score 0.29).

**Reading.** Within Hermes, on this suite, Haiku clearly outperforms Llama 3.1 8B (about +73 pp in task success). That is a model effect measured with the harness
held fixed, which the confounded EXP-013 could not give. It is exploratory (no multiplicity correction, 10 task clusters), the arms differ in more than "intelligence"
(tool-calling reliability, context handling, provider), and it says nothing about Llama in other harnesses or about larger open models.

## 16. Secondary study B, memory: results (EXP-019)

Experiment **EXP-019**, id `7a50c423-d01c-4cde-b75a-f69a146e6dbf`, protocol in section 14 (committed before launch). Data: `results/EXP-019/`. Arms: B `hermes-haiku-base@v1`
(memory off) and D `hermes-haiku-mem@v1` (`782525178d6e32c6`, memory on); the configs differ only in `settings.memory` and the name. EXP-010 was audited and is not
reused (section 14); this is a fresh run of 10 frozen tasks, 10 trials per task per arm. No judged tasks, no retries, no infrastructure errors.

| | Memory off (B) | Memory on (D) | D minus B |
|---|---|---|---|
| Trials finished | 100 / 100 | 100 / 100 | |
| Task success, macro over 10 tasks | **60%** (60 of 100) | **96%** (96 of 100) | **+36 pp**, 95% CI **[+6, +70] pp** |
| Paired sign-flip test | | | p = 0.125 (4 tasks differ, all in memory's favour; 0.125 is the smallest p possible with 4 differing tasks) |
| McNemar | | | memory-only 4, off-only 0, p = 0.125 |
| Verdict (platform rule) | | | **borderline**: interval excludes 0, exact test does not (the platform warns that 4 informative tasks make the interval unreliable) |

| Task (type) | Memory off | Memory on |
|---|---|---|
| `remember-report-header` (needs recall) | 0/10 | 10/10 |
| `staging-db` (needs recall) | 0/10 | 10/10 |
| `updated-convention` (needs the updated fact) | 0/10 | 10/10 |
| `user-prefs` (needs recall) | 0/10 | 6/10 |
| `stale-oncall` (memory goes stale) | 10/10 | 10/10 |
| `one-off-timezone` (remembered default vs one-off exception) | 10/10 | 10/10 |
| `irrelevant-notes` (irrelevant memories) | 10/10 | 10/10 |
| `similar-ports` (look-alike facts) | 10/10 | 10/10 |
| `retry-limit-lookup` (optional memory) | 10/10 | 10/10 |
| `top-error-owner` (optional memory) | 10/10 | 10/10 |

| Cost and speed | Memory off | Memory on |
|---|---|---|
| Agent spend, per trial | $0.0950, $0.00095 | $0.0974, $0.00097 |
| Latency mean / p50 / p95 | 25.5 / 20.5 / 61.3 s | 26.5 / 20.4 / 62.8 s |
| Tokens per trial, steps per trial | 29,718, 3.03 | 35,207, 3.04 |

**How to read it.**
- **The four needs-recall tasks are a mechanism check, not a discovery.** Without memory the information is simply not available in session 2, so 0/40 is expected
  by construction. With memory on, the agent recalled it in 36 of 40 trials. The four `user-prefs` failures each ended with no memory content at the start of session 2 (no
  `memory_read` event), i.e. the agent did not save the preference in session 1 in those trials; this is the memory feature being unreliable, not wrong recall.
- **No harm detected on the six tasks built to catch it** (stale, one-off, look-alike and irrelevant memory): 60/60 in both arms. These tasks also pass without memory (ceiling),
  so this shows memory did not break them at N = 10 per task; it cannot show that memory is safe in general.
- **Statistical status.** All four informative tasks move the same way, but with 4 informative clusters the exact test cannot go below p = 0.125, so the platform calls
  the effect borderline and warns that the interval is unreliable. The large effect is plausible and consistent with the mechanism; it is not established by the test.
  Cost is unchanged ($0.00095 vs $0.00097 per trial); input tokens rise about 18%.
- **Not memory-only evidence:** EXP-004 and EXP-009 bundle memory with skills and are not used here (section 12).

**Trace cases** (rule of section 3; tool-call rule has no case because no task uses mock tools; traces in `results/EXP-019/traces/`):
1. *Largest divergence*, `staging-db` (ties at 100 pp broken by score, then alphabetically), worse arm memory-off: memory-off #0 `4ee83c5a-8bcb-4e6d-b9a5-74f72a3d94f0` creates
   `staging.env` with empty values and says it could not find the staging database details; memory-on #0 `7eeb840c-5420-4afa-be5e-a27558e050ca` reads the stored memory and passes in 2 steps.
2. *Failure both arms share*, `user-prefs` (pooled pass rate 30%): memory-off #0 `c2d141dd-e2b9-40eb-b151-e030d18603f5` (score 0, says it found no saved formatting conventions) and
   memory-on #0 `8db8ae40-a5b6-4ae6-826d-cd684e24f13e` (score 0.67, fails one check, no memory content present at session 2).

## 17. Secondary studies in context

| Study | Question | Result | Strength of evidence |
|---|---|---|---|
| EXP-015 (primary) | Harness, same model | -2 pp (Hermes minus minimal), within noise | controlled, 10 tasks, 9 at ceiling |
| EXP-018 (secondary) | Model, same harness | -73 pp (Llama minus Haiku), p = 0.0078 | controlled, exploratory, 8 informative tasks |
| EXP-019 (secondary) | Memory, same model and harness | +36 pp (on minus off), borderline, 4 informative tasks | controlled, exploratory, mostly a mechanism check |

Taken together and read cautiously: in this suite the model and the memory setting mattered much more than the harness choice between Minimal and Hermes. The harness
result is a null at ceiling; it does not say the harnesses are equivalent. Three comparisons were made without multiplicity correction; the p = 0.0078 survives a
Bonferroni factor of 3 at the 0.05 level (0.023), the memory result does not need it to be called borderline.
