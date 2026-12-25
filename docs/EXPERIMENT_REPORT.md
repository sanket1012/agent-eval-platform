# Experiment report: harness effect on document intelligence and customer workflow tasks

> **Status: protocol written and committed before any result of this experiment was read.** The results sections below are filled in afterwards
> from the exported data in [`results/`](../results/). Anything under "Results" that is not backed by a file there is a bug in this report.

## 1. Question and hypothesis (recorded before launch)

**Question.** Holding the model (Claude Haiku 5.5) and the ten-task suite fixed, does the **Hermes** harness change task success, tool behaviour, cost or
reliability relative to the **minimal** harness?

**Hypothesis.** The harness can change task success and tool trajectory even with an identical LLM. Direction and magnitude are empirical, and a null
result is an acceptable outcome. (The same text is stored in the experiment record, `hypothesis` field.)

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

*(Sections 5 onwards, results, per-task table, tool metrics, cost, trace cases, historical evidence, conclusion and limits, are added after the run.)*
