# Task success, success metrics and failure classes

## What "success" means (one definition everywhere)

* **Task success** (`passed`) = every grader marked `required` passed. `required` defaults to **true**; only an explicit `required: false` makes a grader optional. A task needs at least one required grader.
* **How the run ended** (`outcome`: `completed`, `step_limit`, `token_budget`, `timeout`, `agent_error`) is a separate fact, shown next to the result. A run that was stopped is graded on what it had produced (its files, its final mock state, its reply), so it normally fails because the work is unfinished, but it passes if the work is correct. The executor, API, Diagnosis tab and Trial page all use this definition.
* Three independent facts are kept apart and never merged: **outcome correctness** (`outcome_passed`: every required grader except `tool_trace`; N/A when there is none), **trajectory success** (`trajectory_passed`: the `tool_trace` verdict; a task may have at most one `tool_trace` grader, list alternatives inside it with `trajectories`) and **response quality** (the judge's dimension scores, see above). Details and denominators: [docs/tool-metrics.md](docs/tool-metrics.md).

## Success rates

A trial is **finalized** when it is `done` (scored) or `error` (an infrastructure failure that survived every retry). Pending, running and cancelled trials are in no rate. A retry is another *attempt* of the same trial: one trial is one row however many attempts it took, and attempts are reported separately.

| Metric | Definition |
|---|---|
| **Agent success** (conditional) | passed ÷ **scored** trials. Infrastructure failures are not in the denominator. |
| **End-to-end system success** | passed ÷ all **finalized** trials. An exhausted infrastructure or provider failure counts as not successful. |
| **Infrastructure failure rate** | finalized infrastructure failures ÷ finalized trials. |

Each is computed **per task first, then averaged over tasks** (every task counts once, however many trials it has); a task with no denominator is left out and the evaluated-task count is shown. The pooled numerator/denominator is shown next to every rate. Example, one task: 80 passed, 10 agent failures, 10 exhausted infrastructure failures give agent success 80/90 = 88.89%, system success 80/100 = 80%, infrastructure failure rate 10/100 = 10%. Category-level reporting (Compare tab, per-task tables) is unchanged.

Both success rates are shown on the Experiment page (Results tab: the results table; Compare tab: each against the reference) with the same paired statistics (bootstrap interval, sign-flip test, McNemar, verdict) applied to each. The paired end-to-end comparison uses the tasks where both configs have at least one finalized trial, and counts an infrastructure failure as a 0, so a config that loses trials to outages is charged for it there and not in agent success. The analysis JSON has `leaderboard[].success` (all counts) and `comparisons[].system`.

## Failure classes (who failed)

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

## Grader specifications are validated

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
