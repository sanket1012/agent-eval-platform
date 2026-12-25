# Agent Evals Platform

Answers one question with evidence: **when you change an agent's harness, model or settings, did it get better, worse, or stay the same, and how sure are we?**

It runs the same tasks under different *configs* (harness × model × settings), repeats every run because agents are not deterministic, grades each run (scripts, or an LLM judge whose trustworthiness was measured), and compares configs with confidence intervals and a paired test: per task, with noise, cost, latency and tokens shown next to quality. Every trial's full trajectory can be inspected.

**Headline result** (real experiment, [docs/EXPERIMENT.md](docs/EXPERIMENT.md)): with the model held fixed (Claude Haiku 5.5), turning on Hermes memory + skills raised the pass rate from 72% to 99% (**+26.9 pp, 95% CI +10 to +44, p = 0.008**), entirely on the 8 tasks that need cross-session information, at +43% tokens but no significant dollar cost. Hermes vs a plain tool-calling loop: identical on all 29 tasks, at 3× the tokens and about the same dollars. The first run of that experiment was found to be contaminated (an agent read a skill file its config had disabled); it was fixed and rerun. Both runs are kept and described.

## Quick start

Requirements: Docker (Compose v2) and an [OpenRouter](https://openrouter.ai) API key.

```bash
cp .env.example .env          # then put your OPENROUTER_API_KEY in .env  (Groq / Gemini keys are optional)
docker compose up --build     # first build takes a few minutes (it downloads Hermes)
```

Open **http://localhost:8080**. On first start the API loads the 40 tasks and 6 starter configs, so you can launch an experiment immediately. A fresh database also loads the 10 experiments from this project (`db/migrations/003_sample_results.sql.gz`, with full traces), so the Experiments page and every trajectory are browsable straight away; new experiments continue from EXP-011. The API is on `localhost:3000` (Postgres on `127.0.0.1:55432` for debugging).

A first experiment: **New experiment** → tick `hermes-haiku-base` and `hermes-haiku-ms` → All tasks, N = 5 → Launch. The plan shows the trial count and an estimated cost before anything runs (the full 3-config experiment in this repo cost $0.55). Results appear live; when it finishes open the **Compare** tab.

## What you see in the UI

| Page | What it is for |
|---|---|
| **Home** | How the platform works and how to read a result |
| **Dashboard** | What is running (live progress), what finished, spend, infra errors |
| **Experiments** | Every experiment, numbered `EXP-001…`, with its design `configs × tasks × trials` |
| **Experiment** (tabs) | **Results**: pass rates with intervals, trials passed (x / y, %), always/sometimes/never-passing tasks. **Compare**: every config side by side against a chosen reference: change, interval, p, verdict, and a per-task table with all configs in columns. **Cost & speed**: cost, latency, tokens and steps per config, plus paired changes vs the reference. **Tool use** (only for experiments with tool-trace tasks): trajectory metrics per config, per task and as paired changes. **Success metrics** (Results tab): agent success, end-to-end success and infrastructure failure rate with numerators, denominators and task counts. **Judge** (only for experiments with judge tasks): quality per dimension (factual correctness, completeness, relevance, groundedness, custom) with evaluated-task counts and coverage, kept apart from the task pass rate. **Diagnosis**: why trials failed, by config and by task, plus the contamination check. **Trials**: every run, 20 per page, filter by config, task, status or result. **Setup**: the design and the hypotheses |
| **Trial** | **Summary**: pass or fail in one sentence, what each grader checked, the agent's final reply. **Step by step**: every message and tool call, in order. **Details**: usage, retries, task and config as run |
| **Configs / Tasks** | The things being compared and the exam questions; create a config; search and browse tasks; add a task |

Export: every experiment page has CSV, JSON and analysis-JSON buttons (`GET /experiments/:id/export?format=csv|json`). The results of the experiments in this repo are in [docs/results/](docs/results/).

## How it works (one paragraph)

The **API** (NestJS) stores versioned tasks and configs, expands an experiment into one row per (task, config, trial) in **Postgres**, and computes the statistics. A **worker** (Python) claims rows from that table, runs each trial in an isolated sandbox through a **harness adapter** and a **model adapter**, grades it, and stores the result plus the full trace. The **UI** (Vue 3 + TypeScript) reads from the API. There is no broker: the queue is a SQL query. Full detail, with the reasons for each choice and the simpler alternatives that were rejected: **[docs/DESIGN.md](docs/DESIGN.md)**.

## Extending it

### Add a task
Either press **Add task** on the Tasks page and fill in the form (required fields are marked, and the YAML it produces is shown live on the right; it is stored in the database as a new version), or drop a YAML file in `tasks/` and restart the API (or press **Sync**). Use the file route when the task should live in git. Task names are short (`fizzbuzz`, `staging-db`); the category is its own field, so it is not repeated in the name. Minimal example:

```yaml
id: log-count
category: exact-match
description: Needs a tool to count over a 320-line log.
difficulty: easy                       # easy | medium | hard (optional)
prompt: |                              # or `phases:` (a list) for multi-session tasks, where only memory carries over
  How many requests came from exactly 10.0.3.14 and returned a 5xx? Reply with only the number.
files:                                 # seeded into the agent's workspace
  access.log: "..."
graders:                               # ALL required graders must pass
  - {type: exact_match, expected: "15"}
limits: {max_steps: 12, timeout_s: 180}
tags: [exact-match]
reference: {final: "15"}               # a solution that must pass; worker/tests/test_tasks.py checks it, and that a null attempt fails
```

Grader types: `exact_match`, `file_equals`, `file_contains` (`regex` or `text`, `negate`), `file_exists`, `json_equals`, `text_stats`, `pytest` (hidden tests injected after the agent finishes), `llm_judge` (rubric of binary criteria), `tool_trace` (which mock tools were called, with what arguments, in what order; see below), `state_equals` (the real final state of stateful mock tools; see *Stateful mock tools*). Tasks are immutable, content-hashed versions: edit a file and the next sync creates a new version; old experiments keep the one they ran.

**Memory-effect tasks** (`category: memory-effect`, 6 in `tasks/`). The `memory` and `skill` categories hold tasks that *cannot* be passed without the feature, so they show up as "missing capability" when it is off. `memory-effect` tasks can be passed either way; they measure what memory does to a run that does not strictly need it: *helpful* (`retry-limit-lookup`, `top-error-owner`: the answer can be re-derived, so memory should save steps and tokens), *stale* (`stale-oncall`, `one-off-timezone`: a remembered fact is out of date or overridden, so memory can hurt) and *distractor* (`similar-ports`, `irrelevant-notes`: look-alike or irrelevant memory). Run `hermes-haiku-base` against `hermes-haiku-ms` on them and read the pass-rate change on the Compare tab and the steps/tokens/cost change on the Cost & speed tab. Each is a two-session task, so only memory carries information from session 1 to session 2.

### Delete a task or config
On the Tasks or Configs page press **Delete**, tick what you want gone, press **Delete N**, and confirm in the dialog that lists it. A task or config version that an experiment ran shows "in use" and cannot be picked, because its results need it. Something that came from `tasks/` or `config/configs.yaml` is loaded again at the next API start or **Sync** unless you delete the file too.

### Mock tools for a task
A task can bring its own tools, with fixed answers, so that **tool use** is measured deterministically. In the UI: Tasks → **Add task** (or **Edit task** on an existing one) → **Mock tools**. In YAML:

```yaml
disable_builtin_tools: all            # optional: all | [terminal, patch, ...]; the agent keeps only the mock tools (and memory/skills if the config enables them)
tools:
  - name: lookup_order
    description: Look up an order by id.
    parameters:                        # JSON Schema; omitted = no arguments
      type: object
      properties: {order_id: {type: string}}
      required: [order_id]
    responses:                         # first match wins; no `when` = fallback; each has exactly one of returns / error
      - {when: {order_id: "A-100"}, returns: {status: delivered, total_usd: 49.9}}
      - {error: "order not found"}
graders:
  - type: tool_trace
    trajectories:                      # alternative valid trajectories: the best match is used
      - {name: a, steps: [{tool: lookup_order, args: {order_id: "A-100"}}, {tool: issue_refund}]}
      - {name: b, ordered: false, steps: [{tool: lookup_order}, {tool: get_refund_policy}]}
    forbid: [cancel_order]             # never allowed
    max_extra_calls: 1                 # calls that belong to no step (unnecessary calls)
    max_invalid_calls: 1               # calls rejected for schema-invalid arguments
```

- **Same on both harnesses.** Minimal sends the tools in its API request; Hermes registers them in its tool registry for that trial. Both show the model the same name, description and schema (a test compares the two requests). Because Hermes rewrites schemas, only a plain JSON Schema subset is accepted (single `type`, `properties`, `required`, `enum`, `items`, bounds, `pattern`; no `$ref` or unions); anything else is rejected when the task is saved.
- **Deterministic.** Arguments are validated against the schema; a bad call gets a fixed `invalid_arguments` error and is recorded like any other call. Equal arguments always return the same text.
- **Hidden.** The fixtures live only in the trial process's memory (never written to the agent's workspace or environment), so the agent sees an answer only by calling the tool. The `reference` of a task (including `tool_calls`) is stripped by the API as before.
- **In the trace.** Every call and result is an ordinary trace event with its arguments, response, `is_error` and sequence number, plus `mock: true` (a "mock" chip in the trial inspector).
- **Grading** (`tool_trace`): tool selection and argument correctness (`args` are subset-matched), required ordering, forbidden and unnecessary calls. Score = share of checks passed; the reasoning lists each one. `scope: all` also counts built-in tools.
- **Trajectory metrics** (per trial, task, config and comparison, and in the exports): tool selection precision and recall, argument accuracy, sequence compliance, and unnecessary, forbidden and invalid calls, each with a stated denominator and `N/A` where it does not apply. They are kept apart from outcome correctness and from cost, and never merged into one score. Definitions: [docs/tool-metrics.md](docs/tool-metrics.md). In the UI: the **Tool use** tab.
- **Compatibility.** `tools` and `disable_builtin_tools` are optional with no default, so existing tasks keep the same hash and old experiments keep the version they ran. Editing a task saves a new version.

The sample is `tasks/refund-order.yaml`: a refund workflow with two valid orders of the first two lookups, a decoy tool and a built-in-free setup. The mock-tools demo run (EXP-006, 3 trials on each harness, about $0.003) passed 6 of 6 with identical trajectories.

### Add a harness
1. Write a class in `worker/evalworker/harnesses/` that subclasses `HarnessAdapter` and implements `run_phase(ctx) -> HarnessResult` (see `minimal.py`, about 170 lines, as the smallest example).
2. Add it to the `HARNESSES` dict in `worker/evalworker/harnesses/__init__.py`.

That is all: the core never names a concrete harness. Contract: normalise token usage so `input_tokens` is the *total* prompt size, raise `InfraError` for provider/platform failures (retried, never scored) and return `exit_reason="agent_error"` for the agent's own failures. [DESIGN.md §2](docs/DESIGN.md) has the interface.

### Add a model
Add an entry to `config/models.yaml` (id, provider, prices per 1M tokens). Any OpenAI-compatible endpoint works: use `provider: openai_compatible` with `base_url` and `api_key_env`, or `provider: openrouter`. Then create a config that names it (Configs page, or add it to `config/configs.yaml`). No code changes.

### Add a grader
Write `def my_grader(spec, ctx) -> GradeResult` in `worker/evalworker/graders/__init__.py`, add it to `_graders()`, and add its fields to `graders/validation.py` (and `api/src/graderschema.ts`) so a mistyped spec is rejected when a task is saved. Failed results carry `details.failure_kind` (see *Failure classes*); a grader that raises is an evaluation error, never a wrong answer.

## LLM judge: dimensions

An `llm_judge` grader scores a rubric of binary criteria. Each criterion can now say **what kind of quality it measures** and **whether it is mandatory**. Everything below is optional: a task written before this existed runs unchanged (see *Backward compatibility*).

### Config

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

### How a judge grader decides

1. Per criterion the judge returns **evidence** (a short quote or reference to the submission or the source) and then a **verdict**. It is never asked for hidden reasoning.
2. The platform validates the evidence structurally: non-empty, at least 10 characters, not just a repeat of the verdict, and any verbatim quoted span must actually occur in what the judge was shown. Missing or malformed evidence uses the existing one-retry path; if it is still bad the trial is an **infrastructure error** (kind `judge_evidence`, or `judge_parse` for broken JSON), never an agent failure.
3. **Groundedness with nothing to ground against is not scored.** If a groundedness criterion has no reference file, no matching tool response and no reference data, the platform does not ask the judge: the criterion is `not_applicable` (N/A), not an arbitrary score.
4. The grader **passes** when no required criterion failed or was unevaluable **and** `passed / applicable ≥ pass_threshold`. A required criterion that cannot be evaluated fails closed. A grader with no applicable criterion at all never passes. Grader-level `required` / `weight` and the task verdict (every required grader must pass) are unchanged; deterministic graders stay authoritative for objective outcomes.
5. The result stores each criterion (`id`, `dimension`, `required`, `verdict` = `pass | fail | not_applicable`, `evidence`), per-dimension counts, and a `failure` block saying which required criteria failed, which were unevaluable, and whether the threshold was missed. The Trial page shows these.

### Metrics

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

### Backward compatibility

Existing tasks keep their content hash and run with the **byte-identical prompt that the 47-case judge validation measured** (a criterion without a dimension is `custom`, `required: false`). The longer prompt is only used when a task uses a dimension other than `custom` or supplies tool/reference-data grounding. Historical results are read as `custom` with the verdict taken from `met`; no data was migrated.

### Limitations

- The extended prompt (dimensions, tool responses) is **not** covered by the 47-case validation in [docs/judge-validation.md](docs/judge-validation.md); only the legacy prompt is. Treat dimension scores as informative, not validated.
- Evidence is validated structurally (present, quoted text exists), not for whether it truly justifies the verdict. That is what the judge-validation agreement figures are for.
- `tool_responses: true` can include output influenced by the agent; name specific mock tools where it matters.
- Dimension scores are descriptive: few tasks carry each dimension, so no confidence interval or verdict is given.
- Historical judge trials with an empty criteria list (skipped submissions before this change) are not counted. New ones record a failed criterion each.
- Export files (CSV/JSON) have no per-dimension columns; the analysis JSON does.
- Sample tasks: `invoice-summary` (all dimensions, reference file) and `order-status-reply` (groundedness against a mock tool's response).

## Task success, success metrics and failure classes

### What "success" means (one definition everywhere)

* **Task success** (`passed`) = every grader marked `required` passed. `required` defaults to **true**; only an explicit `required: false` makes a grader optional. A task needs at least one required grader.
* **How the run ended** (`outcome`: `completed`, `step_limit`, `token_budget`, `timeout`, `agent_error`) is a separate fact, shown next to the result. A run that was stopped is graded on what it had produced (its files, its final mock state, its reply), so it normally fails because the work is unfinished, but it passes if the work is correct. The executor, API, Diagnosis tab and Trial page all use this definition.
* Three independent facts are kept apart and never merged: **outcome correctness** (`outcome_passed`: every required grader except `tool_trace`; N/A when there is none), **trajectory success** (`trajectory_passed`: the `tool_trace` verdict; a task may have at most one `tool_trace` grader, list alternatives inside it with `trajectories`) and **response quality** (the judge's dimension scores, see above). Details and denominators: [docs/tool-metrics.md](docs/tool-metrics.md).

### Success rates

A trial is **finalized** when it is `done` (scored) or `error` (an infrastructure failure that survived every retry). Pending, running and cancelled trials are in no rate. A retry is another *attempt* of the same trial: one trial is one row however many attempts it took, and attempts are reported separately.

| Metric | Definition |
|---|---|
| **Agent success** (conditional) | passed ÷ **scored** trials. Infrastructure failures are not in the denominator. |
| **End-to-end system success** | passed ÷ all **finalized** trials. An exhausted infrastructure or provider failure counts as not successful. |
| **Infrastructure failure rate** | finalized infrastructure failures ÷ finalized trials. |

Each is computed **per task first, then averaged over tasks** (every task counts once, however many trials it has); a task with no denominator is left out and the evaluated-task count is shown. The pooled numerator/denominator is shown next to every rate. Example, one task: 80 passed, 10 agent failures, 10 exhausted infrastructure failures give agent success 80/90 = 88.89%, system success 80/100 = 80%, infrastructure failure rate 10/100 = 10%. Category-level reporting (Compare tab, per-task tables) is unchanged.

Both success rates are shown on the Experiment page (Results tab: table and the *Success metrics* card; Compare tab: each against the reference) with the same paired statistics (bootstrap interval, sign-flip test, McNemar, verdict) applied to each. The paired end-to-end comparison uses the tasks where both configs have at least one finalized trial, and counts an infrastructure failure as a 0, so a config that loses trials to outages is charged for it there and not in agent success. The analysis JSON has `leaderboard[].success` (all counts) and `comparisons[].system`.

### Failure classes (who failed)

| What happened | Class | Counts as |
|---|---|---|
| Wrong output, wrong final state | grader result `failure_kind: agent_output` | agent failure (scored) |
| A required file / value / state is absent | `failure_kind: missing_artifact` | agent failure (scored) |
| The agent left a path that points outside its workspace | `failure_kind: invalid_artifact` | agent failure (scored) |
| Step limit, token budget, timeout, the agent's own error | trial `outcome` | agent failure unless the graded output passes |
| An invalid grader or task specification | error class `config` | configuration error: rejected on save, and before a trial runs; nothing is scored |
| A grader that crashes unexpectedly | error class `grader_error` | **evaluation infrastructure error** (platform): never an incorrect agent output |
| Model provider rate limit, outage, auth, billing | `provider_transient`, `provider_throttled`, `auth_or_billing` | infrastructure failure (provider), retried if it may pass |
| Judge unavailable or unusable output | `judge_unavailable`, `judge_parse`, `judge_evidence` | infrastructure failure (judge) |
| Crashed runner, lost worker | `runner_crash`, `runner_exception`, `lease_expired` | infrastructure failure (platform) |

Infrastructure failures are retried up to `max_attempts`, then finalized as `error`. The Diagnosis tab lists them per config by provider / judge / platform and by class.

### Grader specifications are validated

When a task is saved (API) and again before every trial (worker), each grader is checked: a supported `type`; that type's mandatory fields with the right data types; regular expressions that compile; paths that are relative and stay inside the workspace (no `/`, `~` or `..`); `weight` a positive, finite number; `required` a real boolean; sane thresholds and counts; unknown keys rejected (a typo such as `regx` would otherwise silently change a check); at least one required grader; at most one `tool_trace`. The rules are in `worker/evalworker/graders/validation.py` and `api/src/graderschema.ts` (tests keep them in step). Regex note: patterns run under Python's `re` in the worker; the API checks them with JavaScript after translating the common Python-only spellings (`(?i)`, `(?P<name>...)`), so an exotic pattern is caught by the worker's own pre-trial check instead.

JSON comparisons are **strict about types**: `true` is not `1` and `"1"` is not `1`, but `1` equals `1.0`. This applies to `json_equals`, `state_equals`, mock-tool `when` matching, `if_state` conditions and `tool_trace` argument matching.

## Stateful mock tools and `state_equals`

A mock tool can read and change a small in-memory **state**, so the *outcome* of a state-changing task is verified from the real final state, not from what the agent says or what a tool replied.

```yaml
initial_state:
  orders: {ORD-101: {status: confirmed}, ORD-102: {status: shipped}}
tools:
  - name: cancel_order
    description: Cancel an order. Only confirmed orders can be cancelled.
    parameters: {type: object, properties: {order_id: {type: string, pattern: "^ORD-[0-9]+$"}}, required: [order_id], additionalProperties: false}
    responses:
      - if_state: [{path: "orders.{order_id}.status", equals: confirmed}]      # extra condition on the current state
        effects: [{set: "orders.{order_id}.status", to: cancelled}]            # applied only when this response is chosen
        returns: {order_id: {$arg: order_id}, status: cancelled}
      - if_state: [{path: "orders.{order_id}.status", equals: cancelled}]
        error: "order is already cancelled"
      - error: "order not found, or it cannot be cancelled"
graders:
  - {type: state_equals, path: orders.ORD-101.status, expected: cancelled}          # the real final state
  - {type: state_equals, path: orders, expected: {ORD-102: {status: shipped}}, subset: true}   # partial match: nothing else was touched
```

* **Effects**: `set` (path, to), `delete` (path), `append` (path, value), `increment` (path, by, default 1). Values may be `{$arg: name}` or `{$state: path}`, resolved when the call runs; `returns` sees the state after the effects. All effects of one call apply together or not at all. Only a successful (`returns`) response can have effects: an error response never changes state.
* **Paths** are dotted keys. `{arg}` inside a path is replaced by that argument, which must be a string or integer of letters, digits, `_`, `-`, `:` (no dots): an argument can pick a key but cannot walk out of the path the task author wrote. An unusable value matches nothing and the call falls through to the next response.
* **`state_equals`**: `path` (omit for the whole state), `expected` (strict JSON equality), `subset: true` (every expected key must match, extra keys are fine; objects only), `exists: false` (the path must be absent). A missing path is a missing-artifact failure.
* **Lifetime**: one toolbox per trial *attempt*, created in the trial's process, so every trial and every retry starts from `initial_state`; it is shared by all phases of the attempt, so phase 2 sees what phase 1 changed. All harnesses obtain it through `PhaseContext.toolbox()`, so Hermes, Minimal and OpenAI Agents have identical semantics and a new harness gets them for free.
* **What the agent cannot do**: the only way to touch the state is a declared tool. The expected values live in the grader specs, which are never sent to the model or written anywhere the agent can read; the final state leaves the trial process only in `result.json`, written after the agent stopped, and is stored with the trace (`harness_meta.mock_state`) for inspection.
* Tasks without `initial_state`, `if_state` or `effects` behave exactly as before. A task whose graders use `state_equals` must have stateful tools (checked on save).

Representative task: [`tasks/cancel-order-state.yaml`](tasks/cancel-order-state.yaml) grades one trial on three independent axes: **outcome** (`state_equals`: ORD-101 is `cancelled`, the other orders untouched), **trajectory** (`tool_trace`: look up, then cancel the right order, never the others) and **response quality** (`llm_judge` with dimensions, grounded on the tool responses). The tests show each can fail while the others pass: an agent that only *claims* the cancellation fails the state check, one that cancels without looking the order up fails only the trajectory.

### Known limitations

* The agent's processes and the trial runner share one OS user inside the sandbox, as before; the state is protected by never being written anywhere readable and by the expected values never being in the agent's context, not by a separate privilege boundary. A run killed at the hard wall-clock limit loses the in-memory state, so `state_equals` fails with "not recorded" (it was a timeout anyway; the normal timeout path records the state).
* State is a JSON object, edited by declarative operations only: no arithmetic beyond `increment`, no loops, no cross-tool transactions beyond one call's effects. Parallel tool calls in one turn run one at a time in an unspecified order.
* Outcome success of historical trials is read from the stored grader results; trials from before `required` validation existed are accepted as stored.
* An end-to-end rate treats every infrastructure failure alike, so a provider outage that hits one config more than another lowers its end-to-end success without saying anything about the agent; read it next to agent success and the failure table.
* Whether a run that hit a limit should count as a success is a policy choice: here the graded output decides (documented above).

## Tests

```bash
scripts/test-worker.sh tests -q --ignore=tests/test_db.py --ignore=tests/test_judge_real.py   # worker: sandbox, isolation, graders, harnesses (fake LLM server, zero spend)
scripts/test-db.sh                                                                            # queue: claiming, leases, retries (own throwaway database)
cd api && DATABASE_URL=postgresql://evals:evals@localhost:55432/evals npx jest                # API + statistics + simulations (own throwaway database)
cd ui && npx vitest run && npm run build
```
`worker/tests/test_judge_real.py` and the judge-validation run call real models (about $0.06) and are not part of the default run.

## Repository map

```
api/            NestJS: tasks/configs/experiments, queue rows, statistics (src/stats.ts), analysis API
worker/         Python: queue worker, sandbox, harness adapters (Hermes, minimal, OpenAI Agents SDK), graders, model catalog
ui/             Vue 3 + TypeScript: dashboard, comparison, trajectory inspector (served by nginx on :8080)
tasks/          the 40 sample tasks (YAML; the reported experiments used the original 29)          config/    models.yaml (catalog), configs.yaml (starter configs)
skills/         skill library used by the skill tasks (mounted root-only, see DESIGN §4)
db/migrations/  schema + sample results (gz)         scripts/   test runners, export-results.sh, failure analysis, pilot/N analysis
judge_validation/  labelled cases and results for the LLM judge
docs/           SYSTEM_DESIGN.html (walkthrough), DESIGN.md, EXPERIMENT.md, judge-validation.md, stats-validation.md, decisions.md (engineering log), results/
```

## Documents

- [docs/SYSTEM_DESIGN.html](docs/SYSTEM_DESIGN.html): **step-by-step walkthrough** (open in a browser): one page per topic with a plain-language summary, diagrams, and the real code with file and line numbers. Start here to understand what does what
- [docs/DESIGN.md](docs/DESIGN.md): architecture, adapter interfaces, data model, isolation and reproduction, graders, statistics and choice of N, **known limits**, **cost formula and actual spend**, assumptions
- [docs/EXPERIMENT.md](docs/EXPERIMENT.md): the real experiment: hypotheses, setup, results with intervals, inspected trajectories, conclusion
- [docs/tool-metrics.md](docs/tool-metrics.md): tool-use (trajectory) metrics: definitions, denominators, N/A rules, aggregation
- [docs/judge-validation.md](docs/judge-validation.md) · [docs/stats-validation.md](docs/stats-validation.md): the evidence behind the judge and the statistics
- [docs/decisions.md](docs/decisions.md): chronological engineering log; each finding records what running the system revealed
