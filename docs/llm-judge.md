# LLM judge: dimensions

An `llm_judge` grader scores a rubric of binary criteria. Each criterion can now say **what kind of quality it measures** and **whether it is mandatory**. Everything below is optional: a task written before this existed runs unchanged (see *Backward compatibility*).

## Config

```yaml
graders:
  - type: llm_judge
    source: "file:summary.md"          # or final_response (default): what the judge reads
    material_files: [invoice.txt]      # reference files: ground truth for facts and groundedness
    pass_threshold: 0.8                # applicable-criteria score needed to pass (default 1.0 = all)
    grounding:                         # optional extra sources for groundedness
      tool_responses: [lookup_order]   # actual results of these mock tools in this trial; true / "all" = every tool
      reference_data: "Order 7 ships Friday."   # trusted text defined in the task
    criteria:
      - {id: payable_amount, dimension: factual_correctness, required: true, text: "States the amount payable as 1,821.60 EUR."}
      - {id: vendor, dimension: completeness, text: "Names the vendor, Northwind Paper Co."}
      - {id: no_invented, dimension: groundedness, required: true, text: "Contains nothing that is not in the invoice."}
      - "Is concise"                   # a plain string still works: custom, optional
```

| Field | Meaning |
|---|---|
| `dimension` | `factual_correctness`, `completeness`, `relevance`, `groundedness` or `custom` (default). A task need not use them all. |
| `required` | default `false`. A required criterion that fails (or cannot be evaluated) fails the grader whatever the score. |
| `pass_threshold` | the grader also fails if `passed / applicable` is below it. |
| `grounding` | extra evidence for groundedness. Reference files (`material_files`) are always grounding. No RAG, embeddings or vector store: the evidence is pasted into the judge's prompt. |

The Task editor has a dimension dropdown, a "required" checkbox and the evidence sources per criterion; the form and the YAML editor stay in sync.

## How a judge grader decides

1. Per criterion the judge returns **evidence** (a short quote or reference to the submission or the source) and then a **verdict**. It is never asked for hidden reasoning.
2. The platform validates the evidence structurally: non-empty, at least 10 characters, not just a repeat of the verdict, and any verbatim quoted span must actually occur in what the judge was shown. Missing or malformed evidence uses the existing one-retry path; if it is still bad the trial is an **infrastructure error** (kind `judge_evidence`, or `judge_parse` for broken JSON), never an agent failure.
3. **Groundedness with nothing to ground against is not scored.** If a groundedness criterion has no reference file, no matching tool response and no reference data, the platform does not ask the judge: the criterion is `not_applicable` (N/A), not an arbitrary score.
4. The grader **passes** when no required criterion failed or was unevaluable **and** `passed / applicable ≥ pass_threshold`. A required criterion that cannot be evaluated fails closed. A grader with no applicable criterion at all never passes. Grader-level `required` / `weight` and the task verdict (every required grader must pass) are unchanged; deterministic graders stay authoritative for objective outcomes.
5. The result stores each criterion (`id`, `dimension`, `required`, `verdict` = `pass | fail | not_applicable`, `evidence`), per-dimension counts, and a `failure` block saying which required criteria failed, which were unevaluable, and whether the threshold was missed. The Trial page shows these.

## Metrics

Computed from the stored criteria, one set per dimension, separately from the task success rate and the tool-use metrics (both are unchanged). There is **no combined quality score**.

| Level | Definition |
|---|---|
| Trial, dimension | `passed applicable criteria / applicable criteria` (N/A criteria are in neither number) |
| Task, dimension | the same ratio pooled over the task's scored trials (only trials where the dimension applied) |
| Config, dimension | **macro average** over the tasks where the dimension was evaluated: every task counts once, whatever its number of criteria or trials |
| Evaluated tasks / coverage | `n_tasks` = tasks with at least one applicable criterion of that dimension; coverage = `n_tasks / all tasks the config has scored trials for` |
| N/A | nothing was evaluated: shown as `N/A`, excluded from averages, never counted as 0 |
| Change vs baseline | candidate minus baseline of the task scores, over tasks evaluated in **both**; descriptive (no interval, no verdict) |

Example: task A has 2 applicable completeness criteria, 1 passed (0.50); task B has 4, 4 passed (1.00); task C has none. Completeness = (0.50 + 1.00) / 2 = 75% on 2 tasks; if the config scored 3 tasks, coverage is 67%. (A micro average would give 5/6 = 83%, letting B dominate: that is why it is not used.)

The Experiment page has a **Judge** tab with this per config, the change vs a chosen baseline, and a per-task table. The analysis JSON has the same data (`leaderboard[].judge`, `comparisons[].judge`, `judge`).

## Backward compatibility

Existing tasks keep their content hash and run with the **byte-identical prompt that the 47-case judge validation measured** (a criterion without a dimension is `custom`, `required: false`). The longer prompt is only used when a task uses a dimension other than `custom` or supplies tool/reference-data grounding. Historical results are read as `custom` with the verdict taken from `met`; no data was migrated.

## Limitations

- The extended prompt (dimensions, tool responses) is **not** covered by the 47-case validation in [docs/judge-validation.md](docs/judge-validation.md); only the legacy prompt is. Treat dimension scores as informative, not validated.
- Evidence is validated structurally (present, quoted text exists), not for whether it truly justifies the verdict. That is what the judge-validation agreement figures are for.
- `tool_responses: true` can include output influenced by the agent; name specific mock tools where it matters.
- Dimension scores are descriptive: few tasks carry each dimension, so no confidence interval or verdict is given.
- Historical judge trials with an empty criteria list (skipped submissions before this change) are not counted. New ones record a failed criterion each.
- Export files (CSV/JSON) have no per-dimension columns; the analysis JSON does.
- Sample tasks: `invoice-summary` (all dimensions, reference file) and `order-status-reply` (groundedness against a mock tool's response).
