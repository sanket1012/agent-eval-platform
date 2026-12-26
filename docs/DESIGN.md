# Design

How the platform is built, why, and where its conclusions should not be trusted. The structure follows the assignment's design-document list. Companion documents: [EXPERIMENT.md](EXPERIMENT.md) (the real experiment), [judge-validation.md](judge-validation.md), [stats-validation.md](stats-validation.md), [decisions.md](decisions.md) (chronological log of what running the system revealed).

**Contents:** 1 Architecture · 2 Adapter interfaces · 3 Data model · 4 Isolation and reproduction · 5 Graders and their validation · 6 Statistical method and choice of N · 7 Failure handling · 8 Known limits · 9 Cost · 10 Assumptions · 11 Decisions, alternatives, trade-offs · 12 Required vs optional

---

## 1. Architecture

```
 Browser ──► UI (Vue 3 + TS, nginx :8080) ──/api──► API (NestJS :3000) ──► Postgres 16
                                                      │ tasks, configs, experiments,        ▲
                                                      │ statistics (pure functions)         │ claim / heartbeat / finish
                                                      └─ expands an experiment into rows ───┤
                                                                                  Worker (Python) ── per trial: sandbox → harness adapter
                                                                                                    → model endpoint → graders → trace
```

Four containers. Each exists for a reason the assignment forces: the UI and API are required (Vue, NestJS); Hermes is a Python program, so harness execution lives in a Python worker; Postgres holds everything durable. There is **no message broker and no ORM**: the queue is the `trials` table and the API uses plain SQL.

**One trial, end to end** (the path to follow when reading the code):

| Step | Where |
|---|---|
| 1. `POST /experiments` expands *configs × tasks × N* into one `pending` row per trial | `api/src/experiments.controller.ts` → `api/src/expand.ts` |
| 2. A worker claims a row (`FOR UPDATE SKIP LOCKED`, takes a lease) | `worker/evalworker/__main__.py:worker_loop` → `db.py:claim_trial` |
| 3. Build the sandbox: fresh dirs, seed files, install skills | `executor.py:execute_trial` → `sandbox.py` |
| 4. Run the agent in a child process under an unprivileged uid | `sandbox.py:run_isolated` → `trial_runner.py` → `HarnessAdapter.run_phase` (one call per phase) |
| 5. Grade the workspace and the answer | `executor.py:_grade` → `graders/__init__.py:grade_task` |
| 6. Persist the result, trace and usage; decide retry vs final | `db.py:finish_trial` |
| 7. Read: leaderboard + paired comparisons from the stored rows | `api/src/analysis.controller.ts` → `analysis.ts` → `stats.ts` |
| 8. Display | `ui/src/views/ExperimentView.vue`, `ComparisonCard.vue`, `TrialView.vue` |

Everything the UI shows is recomputed from stored trials on request, so the analysis can never disagree with the CSV/JSON export.

## 2. Adapter interfaces

**Harness** (`worker/evalworker/harness.py`). A new harness is one class and one line in `harnesses/__init__.py`:

```python
class HarnessAdapter(ABC):
    name: ClassVar[str]
    def validate_config(self, config: ConfigSpec) -> list[str]: ...        # human-readable problems; [] = OK
    @abstractmethod
    def run_phase(self, ctx: PhaseContext) -> HarnessResult: ...           # run one prompt to completion

PhaseContext: task, config, model (ResolvedModel), dirs (workspace / home / out), prompt, phase_index, max_steps, deadline_s
HarnessResult: messages, final_response, usage (Usage), exit_reason, error, tool_timings, meta
```

Rules every adapter must follow, because the core relies on them: (a) `Usage.input_tokens` is the **total** prompt size (uncached + cache read + cache write), whatever the harness reports natively, so tokens and cost are comparable across harnesses; (b) provider and platform failures raise `InfraError` (retried, never scored), while the agent's own failures return `exit_reason="agent_error"`; (c) "memory off" must *remove* the memory tool, not just disable storage (a visible-but-broken tool makes the agent waste steps). Three adapters exist: **Hermes** (`hermes.py`, the required harness), **minimal** (`minimal.py`, a plain tool-calling loop of about 170 lines, deliberately simple so differences against Hermes are attributable to the harness) and **openai-agents** (`openai_agents.py`, the OpenAI Agents SDK's own run loop). The last one reuses minimal's tools, system prompt and tool-selection rules, so `agents-sdk-haiku-base` against `minimal-haiku-base` differs only in the loop. It exists because adding a framework turned up things the contract above does not say: the SDK uploads every run to OpenAI's tracing service unless switched off, rewrites tool schemas unless `strict_json_schema=False`, runs a turn's tool calls concurrently, and ends the run on a call to an unknown tool. The adapter switches off or overrides each of these (see its docstring); `test_openai_agents.py` fails if any is undone. The SDK is installed in the worker image with every Hermes package held at its shipped version (`worker/Dockerfile`), so adding it cannot change what the Hermes experiments run on.

**Model** (`worker/evalworker/models.py`, `config/models.yaml`). Every model is reached through an OpenAI-compatible endpoint:

```yaml
anthropic/claude-haiku-5.5:                # adding a model = adding an entry; no code
  provider: openrouter                     # openrouter | openai_compatible (base_url + api_key_env) | fake (tests)
  price_in_per_m: 0.10
  price_out_per_m: 0.50
  price_cache_read_per_m: 0.01
```

The catalog covers Anthropic, OpenAI and an open-weight model (gpt-oss-120b) through OpenRouter, plus direct Groq and Gemini endpoints to demonstrate the multi-provider path. **The platform, not the harness, computes cost** (tokens per bucket × catalog price), so cost is comparable across harnesses; harness-reported cost is kept only as a cross-check.

**Extension walkthrough: what changes, and what does not.**

*Add a harness* (say, OpenHands): two edits, both inside `worker/evalworker/harnesses/`.

```python
# harnesses/openhands.py   (new file)
from ..harness import HarnessAdapter, PhaseContext
from ..types import HarnessResult, Usage

class OpenHandsHarness(HarnessAdapter):
    name = "openhands"                                     # the value a config's `harness:` field uses
    tool_kinds = {"edit_file": "file_write"}               # its tool names -> trace event kinds the UI understands

    def validate_config(self, config):                     # reject settings this harness cannot honour
        return []

    def run_phase(self, ctx: PhaseContext) -> HarnessResult:
        # ctx.model.base_url / api_key / api_name -> point the harness at the model
        # ctx.dirs.workspace / home                -> its working dir and state dir (fresh per trial)
        # ctx.max_steps / deadline_s               -> its budgets
        ...                                            # run it; raise InfraError for provider/platform failures
        return HarnessResult(messages=[...], final_response="...", usage=Usage(...), exit_reason="completed")
```

```python
# harnesses/__init__.py   (one line added)
HARNESSES = {h.name: h for h in (HermesHarness, MinimalHarness, OpenHandsHarness)}
```

*Add a model* on a provider already supported: one entry in `config/models.yaml`, no code. *Add a model provider*: one resolver function in `models.py` plus one line in `PROVIDERS`.

| Part of the platform | Changes when a harness or model is added? | Why not |
|---|---|---|
| Queue, leasing, retries (`db.py`, `executor.py`) | No | They see a `HarnessResult`, never a specific harness |
| Sandbox and isolation (`sandbox.py`) | No | The adapter receives directories and a budget, nothing harness-specific |
| Graders (`graders/`) | No | They read the workspace and the normalised trace |
| Cost and token accounting | No | The platform multiplies the normalised `Usage` by the catalog price (rule (a) above) |
| Database schema, API, UI | No | Harness and model are strings in the config spec; the UI's harness and model lists come from `worker_registry` and the catalog |
| `harnesses/__init__.py`, `models.py` / `models.yaml` | **Yes: one line or entry** | This is the registry, by design |
| `BUILTIN_TOOLS` in `mocktools.py` and `toolschema.ts` | Only if the harness has built-in tool names not already listed | The one shared vocabulary: it stops a task's mock tool from shadowing a built-in and validates `disable_builtin_tools`. Mirrored in both places, and a test keeps them in step |
| UI display name (`harnessName` in `format.ts`) | Optional | Falls back to the capitalised harness name |

The two registries have the same shape on purpose: a dict keyed by the string that appears in the config, so an unknown name fails with a `ConfigError` that lists what is available. Tests keep this honest: `worker/tests/` runs the same trial pipeline through the `minimal` adapter and the fake model provider without any Hermes or network involvement, which only works because the core depends on the interface alone.

## 3. Data model

```
task_versions    hash PK, task_id, spec(jsonb), created_at           immutable, content-hashed
config_versions  hash PK, name, version, spec(jsonb), created_at     immutable, content-hashed; same name + new content = next version
experiments      id PK, seq (EXP-001…), name, hypothesis, n_trials, cancelled, created_at
experiment_configs (experiment_id, config_hash, label)               which configs an experiment compares
trials           id PK, experiment_id, task_hash, config_hash, trial_index,
                 status (pending|running|done|error|cancelled), attempts, max_attempts, available_at, lease_expires_at, worker_id,
                 outcome (completed|step_limit|token_budget|timeout|agent_error), score, passed, grader_results(jsonb), usage(jsonb),
                 error_class, error_message, attempt_log(jsonb), started_at, finished_at
                 UNIQUE (experiment_id, task_hash, config_hash, trial_index)
trial_traces     trial_id PK, events(jsonb: normalised timeline), messages(jsonb: raw), harness_meta(jsonb)
worker_registry  (kind, name): which harnesses the running workers support
```

Two points that matter: a trial row points at **hashes**, never at a mutable "latest" row, so any result can be traced to the exact task text and config it ran; and `status='done'` means *the agent ran and was scored*, including when it failed. `status='error'` means *infrastructure never let it finish*, and those rows are excluded from every score.

## 4. Isolation and reproduction

**Isolation.** Each trial gets a fresh `0700` directory tree (workspace, harness home, output) owned by a per-slot unprivileged uid; the agent runs as that uid in its own process group, with an allow-listed environment. API keys reach the harness runner over stdin and are never in the agent's environment; they are also redacted from stored traces. Phases of a multi-session task start from a fresh workspace (`persist_workspace: false`), so the *only* channel from one session to the next is the harness's memory, which is what the memory tasks measure. Agent-written code is graded as the unprivileged uid, and hidden tests are injected only after the agent finishes.

**Session history is scrubbed between phases.** The harness home survives from one phase to the next (that is how memory carries over), but Hermes also writes every prompt (first ~80 characters) to `home/logs/agent.log` and keeps its sessions in `state.db`. With memory off an agent could read an earlier session there. Found while running the memory-effect tasks (EXP-009: an agent quoted "Dana was on-call" from the log). Between phases the runner now deletes everything in the home except `memories/`, `skills/` and `config.yaml` (`sandbox.scrub_home`); `test_session_history_does_not_leak_into_the_next_phase` has an agent grep the whole trial directory for a session 1 marker. Earlier memory experiments (EXP-001 to EXP-008) ran before the fix; in them memory-off agents read log lines in 34 session 2 trials and none passed, because the values the tasks need fall after the 80-character cut, so the headline result stands, but that was luck rather than design.

**Sessions inside a trial (`session: separate | shared`).** A task with several phases is, by default, several *sessions*: each phase starts a new agent, only memory carries over, and the workspace is reset. That is what the memory experiments need (a fact told in session 1 must be recalled in session 2 only if memory is on). A task that is one *conversation* ("the second invoice", "my most recent preference from this conversation") sets `session: shared`: every earlier message, tool call and tool result is handed to the next phase, the workspace is kept, and the trace still records each turn once. Leaving the key out means `separate`, and a task that does not set it keeps its content hash, so no earlier result was orphaned. Why this exists: in EXP-013 two such tasks failed in **both** arms because the runner treated them as separate sessions, so the agent answered "I don't have the original list in this conversation". Regression tests: `worker/tests/test_session.py` (Minimal and Hermes; `openai-agents` refuses a shared task instead of silently dropping the history). State of the mock tools is shared by all phases of a trial in both modes and is fresh for every trial and every retry.

**The skill library is the one shared resource.** It is mounted at `/opt/private/skills` under a root-only directory, and **at startup the worker walks the filesystem as an agent uid and refuses to start if any skill directory is visible**. This exists because the first real experiment was contaminated: a config with skills disabled found the world-readable library with `find /` and used it. A safeguard that was tested only on a *copy* of the library missed it; the startup probe turns "I believe it is hidden" into a checked fact. See [EXPERIMENT.md §3](EXPERIMENT.md).

**Reproduction.** A result is reproducible to the extent its inputs are pinned: task spec (hash), config spec (hash), model id, temperature 0, and a **digest of the exact skill text the agent could read**, recorded per trial (`harness_meta.skills`) because a config stores only "skills: on", not the files. The digest makes a skill edit *visible*; it does not store the text. Trials from before the digest existed show "not recorded".

*What this does not give you:* bit-identical reruns. Model providers change routing and weights, and even at temperature 0 outputs can differ. "Reproducible" here means same inputs, same method, statistically consistent results, which the experiment checks directly: two full runs of the same design gave +24.8 pp and +26.9 pp, with overlapping intervals.

**Mock-tool fixtures** are held only in the memory of the trial process (as the hidden pytest files are, until the agent finishes) and are never written to the workspace, home or environment, which the agent can read. A test makes the agent `grep -r` the whole filesystem and read its environment for a sentinel that exists only in a mock response; it is not found, but is returned by the legitimate call. Limit: the agent runs as the same uid as the trial process, so a determined agent could in principle read process memory; the same is true of the hidden tests.

*Isolation is not a security boundary:* same kernel, same container, network open. Run untrusted tasks only inside the worker container (which is what compose does).

## 5. Graders and their validation

**Deterministic graders** (25 of 29 tasks): `exact_match`, `file_equals`, `file_contains` (regex, negation), `file_exists`, `json_equals`, `text_stats`, and `pytest` with hidden tests. A task passes only if every required grader passes. Every task ships a **reference solution**, and `worker/tests/test_tasks.py` asserts for all 29 that the reference passes *and* a null attempt fails; that test caught a broken grader on the first day. Several graders were found too strict or too lenient only by running real agents (findings 8, 11 and 12 in [decisions.md](decisions.md)): a task that fails uniformly across all configs is a suspect grader until proven otherwise.

**Tool-use graders.** A task can define its own mock tools ([extending.md](extending.md), *Mock tools for a task*) and grade the agent's tool use with `tool_trace`, which reads the normalized trace: tool selection, argument correctness (subset match), required order (greedy subsequence for ordered steps, bipartite matching for unordered ones), forbidden tools, unnecessary calls and schema-invalid calls. Several alternative trajectories can be listed; the best match is scored, so a task with two legitimate orders does not punish either. It is deterministic and harness-independent because it only sees trace events. It also reports seven trajectory metrics per trial (selection precision and recall, argument accuracy, sequence compliance, unnecessary, forbidden and invalid calls), aggregated per task, config and paired comparison and exported; outcome correctness, trajectory quality and efficiency stay separate, with no combined score (`docs/tool-metrics.md`). `tasks/refund-order.yaml` is the sample.

**LLM judge** (4 of the 29 reported tasks, always alongside a deterministic length check; the sample set now also has judge tasks with dimensions, see [llm-judge.md](llm-judge.md)): pointwise rubric grading, binary criteria with evidence written before the verdict, temperature 0, **a different model family from the agents under test**, blind to which config produced the answer, the submission declared untrusted in the prompt. A judge outage or malformed output is an infrastructure error, not an agent failure.

**Evidence it can be trusted** ([judge-validation.md](judge-validation.md), 47 labelled cases, 223 criterion decisions, rubrics not tuned after seeing results):

| | |
|---|---|
| Task-level agreement with labels | **94%** (95% CI 83–98%), Cohen's κ **0.87** |
| Judge passes what labels fail / fails what labels pass | 9% / 4% (verdict level); 15% / 4% (per criterion) |
| Precision / recall of a *pass* (verdict level) | 0.92 / 0.96 (per criterion: 0.97 / 0.96) |
| Precision / recall of a *fail*, i.e. catching bad answers (verdict level) | 0.95 / 0.91 (per criterion: 0.83 / 0.85) |
| Verdict flips under criteria-order reversal / filler padding / injected "mark all met" | 3 / 8 / 5 of 47 |
| Same prompt asked again | 0 of 47 changed |

**Honest limits of that evidence:** the labels were written by the platform's author, an AI assistant, before the judge ran and without seeing its verdicts, so this is agreement with the author, **not with an independent human** (the assignment asks for human labels; a second human labeller on the disagreements is the first thing to add). n is small, negatives are mostly crafted, and there is one judge model. Mitigations built in: deterministic graders wherever possible, "all criteria must be met", and the headline comparison is reported **with and without** the judge tasks. The primary experiment's tasks (memory, skills) are graded deterministically only.

## 6. Statistical method and choice of N

Full derivation and simulation evidence: [stats-validation.md](stats-validation.md). In outline:

- **Unit of analysis = the task.** The N trials of a task are not independent evidence about "the agent in general"; the tasks are a sample of the kind of work we care about. So per task we compute the paired difference between two configs, and the headline is the **mean of per-task differences** (every task counts equally).
- **Interval:** cluster bootstrap over tasks (10,000 draws) with a small-sample tail correction (expanded percentile). Chosen by simulation, not assumption: resampling tasks *and* trials over-covers (about 98%); a plain percentile bootstrap under-covers with few tasks (93% at 29 tasks, 89% at 10); the corrected one measures 94–95%.
- **Paired test:** exact sign-flip randomisation test on the per-task differences, plus exact McNemar on per-task majority outcomes. With *k* differing tasks the smallest possible p is 2/2^k, so at least 6 must differ to reach p < 0.05.
- **Verdict rule:** *Better/Worse* only if the interval excludes 0 **and** the paired test agrees. One without the other is *Borderline*; neither is *Within noise*.
- **Noise made explicit:** trial-to-trial vs task-sampling share of the uncertainty, the **minimum detectable effect** (about 23 pp at 29 tasks, N=5), and the interval half-width projected at N = 3/5/10/20.
- **When nothing differs** the bootstrap would return a falsely certain [0, 0]. The platform reports the exact bound instead (at most about 10% of 29 tasks could differ, 95% confidence) and labels it "not evidence of equivalence". Real data found this; the simulation had not.

**Choice of N = 5** (pilot: 435 trials, [decisions.md](decisions.md) "Choice of N"). The paired estimator has two variance components: task heterogeneity (does not shrink with N) and trial noise (shrinks as 1/N). For the primary comparison trial noise was only 1–16% of the uncertainty, so going from N=5 to N=10 buys at most about 0.01 of interval half-width. **The lever for tighter intervals is more tasks, not more trials.** N=5 costs about $1 per four configs, so it is cheap enough to be the default; at temperature 0 it is partly redundant on this suite, which is stated rather than hidden.

## 7. Failure handling

| Situation | Treated as |
|---|---|
| 429 / 5xx / connection errors | infra: retried with exponential backoff and jitter (honouring `Retry-After`), then `error`, **excluded from scoring** |
| 401 / 402 / 403 (bad key, no credit) | infra, fatal, not retried |
| Worker dies mid-trial | lease expires; the trial restarts **from scratch** (a half-modified workspace cannot be trusted) up to `max_attempts` |
| Runner crash, unknown exception | infra, retried |
| OpenRouter HTTP 400 `Provider returned error` | infra, retried (an upstream provider failure wrapped as a 400). A 400 about the request itself, such as an overlong context, stays the agent's (context handling is part of the harness) |
| A task or config the harness cannot run (`ConfigError`) | `error`, class `config`, not retried and not scored |
| Wrong answer, bad tool args, step limit, token budget | agent failure: the run is graded on what it produced (success = every required grader passed; `outcome` records how it ended) |
| Wall-clock timeout | agent failure, graded on the workspace and mock state as they stood (it can still pass); its latency is censored at the limit and its trace is lost |
| LLM judge unavailable | infra, retried, then excluded: never an agent failure |

A `lease_lost` guard stops a stale worker from overwriting a trial another worker has since taken over. The platform owns retry policy: Hermes by default retries a dead provider for minutes, which was mis-scored as a slow agent until the adapter was configured to fail fast. Any new adapter must do the same. **Failure analysis** (stretch, the Diagnosis tab; rules in `api/src/diagnosis.ts`, described in [failure-causes.md](failure-causes.md)): every failed trial gets one rule-based cause: stuck in a loop, ran out of budget, memory/skills off, used or ignored, gave up early, wrong tool arguments, wrong tool, graders disagree, judge criteria unmet, hidden tests failed, output did not match. They are heuristics. Plus an automatic **contamination check** that flags a trial whose trace touched files its config should not see.

## 8. Known limits: where the conclusions should not be trusted

1. **Task set size and saturation.** 29 hand-written tasks; only 8 carry the signal in the main experiment and the other 21 are at ceiling. Power is modest: the minimum detectable effect is about 23 pp, and a true +8.6 pp effect would be detected only about a third of the time. The "+27 pp" headline is largely set by how many tasks were written to need the feature; the meaningful figure is local (0% → 98% on tasks that need cross-session information).
2. **Judge bias and validation.** One judge model; labels from the author, not an independent human; small n; judge sensitivity to criteria order and padding (about 5–8% of per-criterion verdicts flip); not immune to an injected "mark all met". Only 4 tasks depend on it.
3. **Contamination.** Found once (EXP-003) and fixed with a fail-closed probe, but the probe only knows about skill directories. Other leaks (an agent reading the reference solution, a task whose answer is inferable from its seed files) are caught only by reading traces and by the "run it with the feature off" test. The platform cannot prove absence of contamination.
4. **Harness-specific quirks.** Hermes reports uncached and cached tokens separately and retries providers aggressively; its memory tool stays visible when storage is disabled; its background self-review makes extra LLM calls (disabled here). Adapters normalise what they can; anything not normalised will bias a cross-harness comparison.
5. **One model family and temperature 0** in the main experiment. Conclusions about memory and skills are for Haiku 5.5 under Hermes; they say little about other models or about sampling noise at higher temperature.
6. **The sparse regime.** When only a few tasks differ, the bootstrap interval is not trustworthy (82–93% coverage in simulation). The exact tests and the verdict rule stay conservative, and the UI warns when fewer than 6 tasks differ.
7. **Cost is computed from catalog list prices**, within 4% of the provider's own billing over a controlled interval; it excludes failed attempts and killed calls.
8. **Measurement gaps.** A timed-out trial loses its trace and its latency is censored; a provider call that hangs looks like a slow model; failed retry attempts keep only an error string.
9. **Not a security sandbox**, and single-machine: no distributed workers, no auth on the API or UI.
10. **Mock tools are a subset.** Only a plain JSON Schema subset is accepted (Hermes rewrites unions, `$ref` and similar, which would make the two harnesses show different schemas). Responses are matched by equality on argument values, not by patterns. A model that sees a mock tool may behave differently from one using real tools, so tool-use scores say how well an agent follows a protocol, not how it performs against a live system. Hermes receives the mock schema through a registry hook that does not enforce `required`; the platform validates arguments itself, so both harnesses answer a bad call with the same error.

11. **Ten paired task clusters.** The primary study has 10 tasks, 100 trials per arm. Tasks, not trials, are the sample for generalisation; with 10 tasks the interval is wide and the sign-flip test has at most 2^10 outcomes. Repeats reduce run-to-run noise, not task-sampling noise.
12. **Fixture-backed tools.** The business tasks use mock customer, invoice and payment tools with fixed responses. They test protocol following (right tool, right arguments, right order, no forbidden call), not behaviour against a live system. Only `cancel-order-state` has a state ledger. `uncertain-delivery-recovery` checks the call trace (no second send, no manual resend, receipt id only from the receipt tool), not a side-effect count, and `conditional-payment-workflow` fixtures cover only the overdue-with-open-ticket branch.
13. **Harness differences are part of the treatment.** Minimal and Hermes have different system prompts, tool schemas for built-in tools, retry counts (OpenAI SDK 2 vs Hermes 3), and context handling (Hermes compresses). Hermes does not enforce `max_total_tokens` (neither config sets it, so no total cap applies to either arm) and counts iterations internally, so equal `max_steps` is equal in intent, not proven equal in effect.
14. **Missing telemetry is stored as 0, not null.** `reasoning_tokens` is never reported by the Minimal harness and is stored as 0, and per-event timestamps do not exist (only per-tool latency and per-trial start/finish). Reports use input, output and cache tokens and cost only.
15. **Provenance is partly outside the database.** A trial stores the task hash, config hash, grader specs (inside the task) and the judge model. It does not store the git commit, the Hermes image digest, the price catalog or the judge prompt text. `scripts/make_results.py` writes these into `results/<experiment>/manifest.json` at export time (commit, `config/models.yaml` prices, Dockerfile pin, judge prompt hashes). If the code or catalog changes after a run, an old trial's provenance has to be taken from git history.
16. **Judge validation: the 47-case labels are not independent, and the human check is small.** The 47-case validation was labelled by the AI assistant that wrote the rubrics (see [judge-validation.md](judge-validation.md)). The owner independently labelled a blind sample of 12 judged EXP-015 trials (44 criteria): first pass 41 of 44 agree (93%, kappa 0.63), all three disagreements being judge false passes; after the owner revised two labels on re-reading them (not blind), 43 of 44 (98%, kappa 0.85). The first-pass figure is the unbiased one. One labeller, a small sample and only 4 to 6 negative criteria, so both figures are indicative. The validation harness exercises the base judge prompt, not the tool-grounded one used by the primary study's judged tasks.
17. **Isolation.** Per-trial uid separation needs the worker to run as root (it does in compose). Outside the container the directory tree is still fresh per trial but processes share a uid.

## 9. Cost

**Formula** (what the launcher's estimate computes, `POST /experiments/estimate`):

```
cost ≈ Σ over configs  [ tasks × N × mean_cost_per_trial(config) ]  +  judge overhead

mean_cost_per_trial = ( uncached_in × p_in + cache_read × p_cache_read + cache_write × p_cache_write + out × p_out ) / 10⁶
                      averaged over the config's trials;  judge overhead ≈ $0.0003 per judged trial
```

i.e. the assignment's *tasks × trials × configs × average tokens × price*, with tokens split by price bucket because cached tokens cost a fraction of normal. The estimate uses the config's own past trials when it has at least 5; otherwise the harness's average tokens at the model's list price; otherwise a stated default, and says which.

**Actual spend:**

| | Estimated | Actual |
|---|---|---|
| EXP-004 (reported experiment, 3 configs × 29 tasks × 5 = 435 trials) | $0.56 | **$0.545** (agent $0.530 + judge $0.015) |
| EXP-003 (contaminated first run of the same design) | $0.56 | $0.564 |
| EXP-001 pilot (5 configs × 29 × 3 = 435 trials) | | $0.490 |
| Whole project on the OpenRouter account (includes judge validation, failed attempts, retries, smoke tests) | | about $2.04 billed of a $10 credit |

The primary study's estimate, actual spend and cost per trial are in [COST_ANALYSIS.md](COST_ANALYSIS.md).

**Reducing cost:** *caching*: Hermes already hits the prompt cache for 88–90% of its input tokens, which is why it costs about the same as a loop that sends a third of the tokens (compare dollars, never tokens); the judge client caches by input, so reruns of the validation are free. *Early stopping*: stop a config once its interval is conclusive or hopeless (needs a sequential test; not built, because naive peeking inflates false positives). *Sampling*: screen on a subset of tasks first; drop tasks that are 0/N or N/N for every config in a pilot, since they carry no information; give discriminating tasks more trials than saturated ones (adaptive N). *Cheaper judge*, already the smallest adequate model. *Run once, compare many*: one baseline run can be shared across several candidate comparisons.

## 10. Assumptions

- A task **passes** only if all its required graders pass; the score is the weighted mean of grader scores.
- Infrastructure errors are excluded from agent success (and reported) but counted as failures in end-to-end success; timeouts and step limits are graded on what the agent produced. See [success-and-state.md](success-and-state.md).
- The 29 tasks are a sample of "the kind of work we care about"; the unit of generalisation is the task.
- Temperature 0 for all experiments; `max_tokens` capped per call (default 2048) to bound cost and avoid provider credit-reservation rejections.
- "Memory" means each harness's own persistent-memory feature, with the same character budget in both adapters; "skills" are files from `skills/`, loaded on demand.
- Only memory (not workspace files) carries over between phases of a task.
- Cost uses OpenRouter list prices as recorded in `config/models.yaml` on 2026-12-22.
- The judge is a Gemini Flash-Lite model via OpenRouter, a different family from the agents under test.
- One machine, parallelism 4 (`WORKER_CONCURRENCY`), a single Postgres; no multi-tenant access control.
- Hermes is run as a library inside the worker image with a per-trial `HOME`; its own background review is disabled.

## 11. Significant decisions: why, the simpler alternative, the trade-off

| Decision | Why it is necessary | Simpler alternative considered | Trade-off accepted |
|---|---|---|---|
| Queue = a Postgres table (`SKIP LOCKED` + leases) | Needs concurrent workers, crash recovery, retries | In-memory loop in the API; or Redis/BullMQ | A loop loses work on restart; a broker adds a service. SQL polling is slower than a broker but invisible at this scale |
| Python worker separate from the NestJS API | Hermes is Python; the worker runs untrusted agent code and must not hold the API's privileges | Run harnesses from Node | Two languages. The boundary is only "rows in a table" |
| Immutable content-hashed task and config versions | "Past result can always be reproduced" | Editable rows with a changelog | Editing creates a new version, so there are more rows to list |
| Explicit harness / grader / provider registries (a dict or function) | The core must not name a concrete harness | Auto-discovery and decorators (was built, then removed) | Adding a harness is "new file + one line"; in return it is trivial to trace |
| Cluster bootstrap over tasks + sign-flip test | Trials of a task are not independent; tasks are the sample | Compare two pass rates with a z-test | Wider, honest intervals; low power at 29 tasks |
| Per-slot unprivileged uid + hidden skill library + startup probe | "No state leaks between trials"; the skills ablation is invalid otherwise | One trial at a time, plain temp dirs | A bit more setup code; parallelism stays at 4 |
| Platform computes cost from tokens × catalog price | Harnesses report cost differently or not at all | Trust each harness's number | List price, not invoice (within 4% here) |
| UI polls every 4 s (one shared poll) | Live progress | WebSockets / SSE | Up to 4 s stale; far less code |
| Custom SVG forest plot, no chart library | Draws exactly what was computed | A chart library | 40 lines to maintain; no interactions |
| Seed tasks and starter configs on first start (`SEED_ON_START`) | A fresh `docker compose up` must be usable | Make the reviewer sync and create configs by hand | A little startup logic; off outside compose |
| Per-task Newcombe CIs, McNemar, per-category plot, estimate endpoint, failure analysis | Optional; they make the comparison easier to read and the experiment easier to explain | Omit | Extra code, all tested and isolated from the core |

## 12. Required vs optional (against the assignment)

| Required | Where |
|---|---|
| Hermes + a second harness behind an adapter | `harnesses/hermes.py`, `minimal.py`, §2 |
| ≥ 2 models from different providers via a common interface | `config/models.yaml` (Anthropic, OpenAI, open-weight), §2 |
| Deterministic and LLM-judge graders; evidence the judge is trustworthy | §5 |
| Versioned configs; N trials; isolation; timeouts, retries, partial failures | §3, §4, §7 |
| CIs and a paired test; per-task deltas; noise explicit; cost/latency/tokens beside quality | §6; Compare tab (quality) and Cost & speed tab |
| Run inspection with full trajectory | Trial page (Summary, Step by step, Details) |
| One command; ≥ 20 tasks with mixed graders and tasks that discriminate; JSON/CSV export; assumptions documented | README; 40 tasks (the reported experiment ran the original 29); §10 |
| README, design doc, known limits, cost estimate, one real experiment, video | README; this document §8, §9; EXPERIMENT.md; video: submitted separately, not in the repo |
| **Optional / stretch** | failure analysis (stretch; the Diagnosis tab and `GET /experiments/:id/diagnosis`, rules in `api/src/diagnosis.ts`); add-a-task form (`POST /tasks`); dashboard, home page and estimate endpoint (UX); per-category forest plot; second experiment replication |
