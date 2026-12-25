# Tool-use (trajectory) metrics

Tasks graded with `tool_trace` report **how** the agent used its tools, not only whether the final answer was right. The metrics come from
the same normalised trace the grader already reads (`tool_call` + `tool_result` events), so they are identical on every harness. Code:
`worker/evalworker/graders/tool_trace.py` (`trajectory_metrics`, per trial) and `api/src/toolmetrics.ts` (aggregation).

## Three things that are kept apart

| Question | Where it lives | Notes |
|---|---|---|
| **Outcome correctness**: was the result right? | `outcome_passed` = every *required* grader other than `tool_trace` passed. `required` defaults to **true** (only an explicit `false` makes a grader optional); a required grader with no stored result counts as failed | N/A when the task has no required grader other than `tool_trace`, or the trial has no grader results (an infrastructure error) |
| **Trajectory quality**: were the tools used well? | `trajectory_passed` (the `tool_trace` verdict; a task may have only one `tool_trace` grader, alternatives go in `trajectories`) and the seven metrics below | N/A when the task has no `tool_trace` grader |
| **Operational efficiency**: what did it cost? | cost, latency, tokens, steps (Cost & speed tab) | unchanged |

There is **no combined score** over these. Be aware of one pre-existing rule, which is the task author's choice and not a platform composite:
a `tool_trace` grader is `required` by default, so the trial's `passed` (and the existing pass rate) includes it, and the trial `score` is the
weighted mean of the task's graders. To keep a task's pass rate purely about the outcome, set `required: false` on its `tool_trace` grader;
the trajectory metrics are reported either way.

## A call that never returned does not complete a step

A trajectory step is satisfied only by a call that has the right tool, matching arguments (compared strictly: `true` is not `1`) and a **recorded** result that is not an error. `allow_error: true` accepts a recorded error result (for tasks about handling failures) but never a missing one. A call with no result (the run was cut off, or the harness lost it) fails the step and the evidence says "called, but no result was recorded". The *selection* metrics (precision, recall, argument accuracy) only look at which tools were called with which arguments, so they stay independent of whether the calls succeeded; for the *unnecessary calls* metric a call that completed nothing is not "matched".

## The seven metrics

Per trial, each metric is a pair `{num, den}`; the value is `num / den`. Let *calls* be the tool calls in scope (`scope: mock`, the default, or
`all`), *expected* the tools of the **matched trajectory**, and *called* the distinct tools the agent called.

| Metric | num | den | Applies when | Better |
|---|---|---|---|---|
| `selection_precision` | called ∩ expected | called (distinct tools) | always; N/A if no call was made | higher |
| `selection_recall` | called ∩ expected | expected (distinct tools) | always; a run with no calls scores 0, not N/A | higher |
| `argument_accuracy` | argument-constrained steps whose tool was called with matching arguments | argument-constrained steps whose tool was called at all | some step has `args`; N/A if none of those tools was called | higher |
| `sequence_compliance` | longest common subsequence of expected and actual tool order | expected steps | ordered trajectory with 2 or more steps | higher |
| `unnecessary_calls` | calls that match no step, are not forbidden and are not invalid | all calls | always | lower |
| `forbidden_calls` | calls to a `forbid` entry (tool, and `args` if given) | all calls | the task has a `forbid` list | lower |
| `invalid_calls` | calls rejected for schema-invalid arguments | all calls | always | lower |

**Every call lands in exactly one class**, in this priority: forbidden, then invalid, then matched, otherwise unnecessary. So the three
call-count metrics never double count a call, and `forbidden + invalid + unnecessary + matched = all calls`. (The grader's existing
`max_extra_calls` check keeps its own, older meaning: every call outside the matched trajectory.) *Argument accuracy* judges arguments only:
a missing call is a *recall* problem, not an argument problem, and a wrong order is a *sequence* problem, not a selection problem.

**Alternative valid trajectories.** The grader evaluates every listed trajectory and keeps the best (all checks ok first, then highest check
score). All seven metrics are computed against that one trajectory and its name is recorded (`tool_trajectory`). A run is therefore never
penalised for choosing a different but valid route. If a run matches none well, it is measured against the closest one.

## N/A versus zero

* `null` (trial level) / empty `num` and `den` (export): the metric **does not apply** to this task (no forbid list, unordered trajectory, ...).
* `den = 0`: it applies but there is nothing to divide by (for example precision when no call was made). The rate is **N/A**, and it is
  left out of averages instead of being counted as 0 or 1. The count (`num`) is still valid.
* The UI and exports show both as `N/A` (UI) or an empty rate (CSV).

## Aggregation

| Level | How | Where |
|---|---|---|
| **Trial** | the pair above | `grader_results[].details.metrics`; trial page; export columns |
| **Task** | numerators and denominators **summed** over the task's scored trials (pooled), so a trial with more calls weighs more. Also the mean count per trial | analysis `tool_use.tasks[]` |
| **Config / experiment** | **macro average over tasks** of the task ratio (each task counts once; tasks with an N/A ratio are left out, `n_tasks` says how many were used), next to the pooled totals and mean count per trial | analysis `leaderboard[].tool_use` |
| **Comparison** | paired change (b − a) over the tasks where both configs have a defined ratio | analysis `comparisons[].tool_use` |

Only scored trials (`status = done`) count, as everywhere else; infrastructure errors are excluded. Trials graded before these metrics
existed have none and are simply left out (the trial's `tool_trace` verdict still counts for trajectory compliance).

**Comparisons are descriptive.** There are only a handful of tool tasks, so a paired change comes with the number of tasks it rests on, an
interval only from 5 paired tasks (cluster bootstrap, as for the pass rate) and a warning below 10, and **no p-value or verdict**.

## Where to get them

* `GET /experiments/:id/analysis` → `leaderboard[].tool_use`, `comparisons[].tool_use`, top-level `tool_use` (metric definitions and the per-task rows).
* `GET /experiments/:id/export?format=csv|json` → per trial: `outcome_passed`, `trajectory_passed`, `tool_trajectory`, `tool_calls` and, for
  each metric, `tool_<metric>_num`, `tool_<metric>_den`, `tool_<metric>_rate`.
* UI: experiment page → **Tool use** tab (shown only when the experiment has tool-trace tasks); trial page → Grading → trajectory metric table.

## Limits

* Matching is on tool name and argument **equality of the listed keys** (extra arguments are fine); there is no fuzzy or semantic matching.
* Precision and recall are over *distinct* tool names, not call counts, so calling the right tool five times still counts once; repetition
  shows up in `unnecessary_calls`.
* Sequence compliance uses tool names only (argument errors are measured separately).
* With one or two tool tasks the config-level numbers are anecdotes. The platform shows the task count next to each of them for that reason.
