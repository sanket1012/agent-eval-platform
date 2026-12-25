# Extending the platform: tasks, mock tools, harnesses, models, graders

## Add a task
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

## Delete a task or config
On the Tasks or Configs page press **Delete**, tick what you want gone, press **Delete N**, and confirm in the dialog that lists it. A task or config version that an experiment ran shows "in use" and cannot be picked, because its results need it. Something that came from `tasks/` or `config/configs.yaml` is loaded again at the next API start or **Sync** unless you delete the file too.

## Mock tools for a task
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

## Add a harness
1. Write a class in `worker/evalworker/harnesses/` that subclasses `HarnessAdapter` and implements `run_phase(ctx) -> HarnessResult` (see `minimal.py`, about 170 lines, as the smallest example).
2. Add it to the `HARNESSES` dict in `worker/evalworker/harnesses/__init__.py`.

That is all: the core never names a concrete harness. Contract: normalise token usage so `input_tokens` is the *total* prompt size, raise `InfraError` for provider/platform failures (retried, never scored) and return `exit_reason="agent_error"` for the agent's own failures. [DESIGN.md §2](docs/DESIGN.md) has the interface.

## Add a model
Add an entry to `config/models.yaml` (id, provider, prices per 1M tokens). Any OpenAI-compatible endpoint works: use `provider: openai_compatible` with `base_url` and `api_key_env`, or `provider: openrouter`. Then create a config that names it (Configs page, or add it to `config/configs.yaml`). No code changes.

## Add a grader
Write `def my_grader(spec, ctx) -> GradeResult` in `worker/evalworker/graders/__init__.py`, add it to `_graders()`, and add its fields to `graders/validation.py` (and `api/src/graderschema.ts`) so a mistyped spec is rejected when a task is saved. Failed results carry `details.failure_kind` (see *Failure classes*); a grader that raises is an evaluation error, never a wrong answer.
