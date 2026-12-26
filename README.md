<h1 align="center">Agent Evals Platform</h1>

<p align="center">
  <b>Know whether a new harness, model or setting really made your agent better, worse, or no different, and how sure you can be.</b>
</p>

<p align="center">
  <img alt="Vue 3" src="https://img.shields.io/badge/Vue-3-4FC08D?style=flat-square&logo=vuedotjs&logoColor=white" />
  <img alt="TypeScript 5" src="https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript&logoColor=white" />
  <img alt="NestJS 10" src="https://img.shields.io/badge/NestJS-10-E0234E?style=flat-square&logo=nestjs&logoColor=white" />
  <img alt="Python" src="https://img.shields.io/badge/Python-workers-3776AB?style=flat-square&logo=python&logoColor=white" />
  <img alt="PostgreSQL 16" src="https://img.shields.io/badge/PostgreSQL-16-4169E1?style=flat-square&logo=postgresql&logoColor=white" />
  <img alt="Docker Compose" src="https://img.shields.io/badge/Docker_Compose-one_command-2496ED?style=flat-square&logo=docker&logoColor=white" />
  <img alt="750+ tests" src="https://img.shields.io/badge/tests-750%2B-2EA44F?style=flat-square" />
  <br />
  <img alt="Evaluates Hermes" src="https://img.shields.io/badge/Evaluates-Hermes_Agent-7C3AED?style=flat-square" />
  <img alt="Evaluates OpenAI Agents SDK" src="https://img.shields.io/badge/Evaluates-OpenAI_Agents_SDK-111827?style=flat-square&logo=openai&logoColor=white" />
  <img alt="Evaluates a minimal tool-calling loop" src="https://img.shields.io/badge/Evaluates-minimal_tool--calling_loop-6B7280?style=flat-square" />
  <img alt="Models via OpenRouter and OpenAI-compatible APIs" src="https://img.shields.io/badge/Models-OpenRouter_%C2%B7_OpenAI--compatible-0EA5E9?style=flat-square" />
</p>

<p align="center">
  <a href="#demo-video">Demo video</a> ·
  <a href="#tech-stack">Tech stack</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#what-it-evaluates">What it evaluates</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#the-ui">The UI</a> ·
  <a href="#statistics-in-brief">Statistics</a> ·
  <a href="#extending-it">Extending it</a> ·
  <a href="#tests">Tests</a> ·
  <a href="#documents">Documents</a>
</p>

This platform runs the same tasks under different *configs* (harness × model × settings), repeats every run because agents are not deterministic, grades each run with scripts, state checks, tool-trace checks or an LLM judge whose reliability was measured, and compares configs with confidence intervals and paired tests. Cost, latency and tokens are shown next to quality, never merged into it, and every trial's full trajectory can be opened and read.

> **Primary study** ([docs/EXPERIMENT_REPORT.md](docs/EXPERIMENT_REPORT.md), data in [results/EXP-015/](results/EXP-015/)): same model (Claude Haiku 5.5), memory and skills off, ten document and customer-workflow tasks, **minimal harness vs Hermes, 10 trials per task per arm = 200 trials**. Task success **94% vs 92%** (Hermes minus minimal **-2 pp**, 95% CI [-8, 0], p = 1.0): **no detectable harness effect**. Nine of ten tasks were solved 10/10 by both arms; the only difference is one task (`customer-preference-recall`, 40% vs 20%) and it is within noise. Hermes was about 22% cheaper per trial (prompt-cache reads) and about 56% slower; total spend $0.17 ([docs/COST_ANALYSIS.md](docs/COST_ANALYSIS.md)). A null result, reported as one. Two exploratory secondary studies under Hermes (200 trials each): **model**, Haiku vs Llama 3.1 8B, 90% vs 17% (-73 pp, p = 0.0078); **memory**, off vs on, 60% vs 96% (+36 pp, borderline: only 4 of 10 tasks can differ; the four needs-recall tasks are 0/40 without memory by construction). Details in [docs/EXPERIMENT_REPORT.md](docs/EXPERIMENT_REPORT.md) sections 13 to 17. The protocol and the rule for choosing trace cases were committed before any outcome was read.

> **Earlier real experiment** ([docs/EXPERIMENT.md](docs/EXPERIMENT.md)): with the model held fixed (Claude Haiku 5.5), turning on Hermes memory + skills raised the pass rate from 72% to 99% (**+26.9 pp, 95% CI +10 to +44, p = 0.008**), entirely on the 8 tasks that need cross-session information, at +43% tokens and no significant dollar cost. Hermes against a plain tool-calling loop: identical on all 29 tasks, at 3× the tokens and about the same dollars. The first run was found to be contaminated (an agent read a skill file its config had disabled); it was fixed and rerun, and both runs are kept and described. EXP-013 (Hermes + Haiku vs minimal + Llama 8B, 80% vs 20%) changed model and harness together and is descriptive only.

## Demo video

The demo video is submitted separately and is not stored in this repository.

## Tech stack

| Layer | Technology | Role |
|---|---|---|
| **UI** | Vue 3, TypeScript, Vite, served by nginx | Dashboard, experiment builder, comparison, trajectory inspector. Plots are plain SVG, no chart library |
| **API** | NestJS 10, TypeScript, `pg` | Versioned tasks and configs, experiment expansion, the statistics (pure functions in `api/src/stats.ts`), analysis endpoints |
| **Worker** | Python 3.14, `psycopg`, `pytest` | Claims trials from the database, runs each in a sandbox, grades it, stores the trace |
| **Agent harnesses** | [Hermes Agent](https://github.com/NousResearch/hermes-agent) (Nous Research), a minimal tool-calling loop, [OpenAI Agents SDK](https://github.com/openai/openai-agents-python) | The thing being evaluated. Each is an adapter behind one interface |
| **Models** | [OpenRouter](https://openrouter.ai), any OpenAI-compatible endpoint (Groq, Gemini, …) | Chosen per config from a catalog with prices; a scripted fake model server is used in tests |
| **Storage** | PostgreSQL 16 | Experiments, one row per trial, results, full traces. The queue is a SQL query (`FOR UPDATE SKIP LOCKED`): there is no broker |
| **Packaging** | Docker Compose (4 containers) | One command starts everything |
| **Tests** | Jest, pytest, Vitest | About 750 tests; the agent-facing ones use a scripted fake LLM and cost nothing |

## Architecture

```mermaid
flowchart LR
    user([Browser]) --> ui["UI<br/>Vue 3 + TypeScript<br/>nginx :8080"]
    ui -- "/api" --> api["API<br/>NestJS :3000<br/>tasks, configs, experiments,<br/>statistics"]
    api <--> db[("PostgreSQL 16<br/>one row per trial,<br/>results, traces")]
    worker["Worker<br/>Python<br/>claims rows, runs, grades"] <--> db
    worker --> sandbox["Sandbox, one per trial<br/>unprivileged user, own directories<br/>Harness adapter: Hermes, Minimal loop, OpenAI Agents SDK<br/>optional stateful mock tools"]
    sandbox --> model["Model adapter"] --> llm["OpenRouter and<br/>OpenAI-compatible APIs"]
    worker --> graders["Graders<br/>scripts, state, tool trace, LLM judge"]
```

Four containers: `ui`, `api`, `worker`, `postgres`. The API never runs an agent and the worker never computes statistics, so either can be restarted or scaled on its own. Adding a harness or a model means writing an adapter, not changing the core ([docs/extending.md](docs/extending.md)).

**One trial, end to end**

```mermaid
sequenceDiagram
    autonumber
    participant API
    participant DB as Postgres
    participant W as Worker
    participant S as Sandbox
    participant LLM as Model
    API->>DB: expand configs × tasks × N into pending rows
    W->>DB: claim one row (SKIP LOCKED, lease)
    W->>S: fresh directories, seed files, skills, mock-tool state
    loop each phase of the task
        S->>LLM: harness adapter runs the agent
        LLM-->>S: messages and tool calls (mock tools answer, state changes)
    end
    S-->>W: workspace, final answer, trace, final mock state
    W->>W: grade: scripts, state_equals, tool_trace, llm_judge
    W->>DB: result, grader evidence, full trace, usage
    API->>DB: read finished rows, compute statistics
```

**From a trial to a verdict**

```mermaid
flowchart LR
    t["Trial result"] --> g["Grader results<br/>each with evidence"]
    g --> p{"Every required<br/>grader passed?"}
    p -- yes --> pass["Task success"]
    p -- no --> fail["Agent failure"]
    t -. "agent never finished:<br/>provider, judge or platform error" .-> infra["Infrastructure failure<br/>(separate class)"]
    pass --> m["Per task, then averaged over tasks"]
    fail --> m
    infra --> m
    m --> r1["Agent success<br/>passed ÷ scored"]
    m --> r2["End-to-end success<br/>passed ÷ finalized"]
    m --> r3["Infrastructure failure rate"]
    r1 --> st["Paired comparison<br/>interval · sign-flip · McNemar · verdict"]
    r2 --> st
```

Full detail, with the reasons for each choice and the simpler alternatives that were rejected: **[docs/DESIGN.md](docs/DESIGN.md)**. A step-by-step walkthrough with the real code is in [docs/SYSTEM_DESIGN.html](docs/SYSTEM_DESIGN.html) (open it in a browser).

## What it evaluates

An agent is judged on more than "did it get the answer". Each level below has its own metrics and its own place in the UI, and they are kept apart on purpose: nothing is averaged into one score.

| Level | Question | How it is measured | Where |
|---|---|---|---|
| **Task outcome** | Did it solve the task? | Deterministic graders (exact match, file checks, JSON equality, hidden `pytest` tests) and an LLM judge. State-changing tasks are checked against the **final state** of a mock system (`state_equals`), so an agent's claim or a tool's reply is not enough to pass | Results and Compare tabs |
| **Trajectory** | Did it use its tools the right way? | `tool_trace`: right tool, right arguments, right order, no forbidden or unnecessary calls, and a recorded result for every step. Seven metrics per trial, descriptive, with no pass/fail verdict | Tool use tab |
| **Response quality** | Is the reply good, correct and grounded? | LLM judge with binary criteria grouped into dimensions (factual correctness, completeness, relevance, groundedness), checked against reference data or tool responses | Judge tab |
| **Component effect** | Which part of the agent matters? | Change one thing (memory, skills, harness, model), keep the rest, and compare per task. Each failure is classified by cause | Compare and Diagnosis tabs |
| **Efficiency** | At what cost? | Dollars, latency, tokens and steps per trial, with paired changes against a reference | Cost & speed tab |
| **Reliability** | Is it stable? | N trials of every task: how much is run-to-run noise, and which tasks always, sometimes or never pass | Results tab |
| **The evaluator** | Can the grader be trusted? | The judge was run on 47 labelled cases: agreement, Cohen's κ, precision and recall ([docs/judge-validation.md](docs/judge-validation.md)). The labels were written by AI, not people, and this is stated wherever the numbers appear | docs |

**Failures are told apart.** A wrong answer or a missing file is an **agent failure**. A broken grader configuration is a **configuration error**. A provider outage, an unusable judge reply or a crashed runner is an **infrastructure failure**. Agent success leaves infrastructure failures out; end-to-end success counts them as failures; both are shown ([docs/success-and-state.md](docs/success-and-state.md)).

**The task suite** (50 tasks in [tasks/](tasks/), plain YAML; a clean checkout seeds all of them):

| Category | Tasks | What they probe |
|---|---|---|
| `code` | 8 | Write or fix code; hidden unit tests decide (parsers, caches, interval merging, Roman numerals, …) |
| `llm-judge` | 6 | Free-text answers graded against a rubric: summaries, replies, reviews, commit messages |
| `memory-effect` | 6 | The same task with and without memory, to measure what memory is worth |
| `state-check` | 5 | Edit files precisely and leave everything else untouched (JSON edit, log extraction, rename, organise files) |
| `memory` | 4 | Use information from an earlier session |
| `exact-match` | 4 | One correct answer behind a trap (log counting, filtered group-by, recursive search) |
| `skill` | 4 | Need a skill file to be installed and invoked |
| `tool-use` | 3 | Mock tools: look up, refund, cancel. `cancel-order-state` is graded on outcome, trajectory and reply independently |
| business workflow | 10 | The primary study's suite: invoice and master-data extraction, cross-document validation, policy rules, intent routing, multi-turn reference and preference tasks, conditional and recovery workflows. Each has a reference solution that passes its graders |

The memory/skills experiments ran the original 29 tasks; the primary study ran the ten business-workflow tasks.

**Sessions.** The phases of a multi-phase task are separate sessions by default (only memory carries over, the workspace is reset), which is what the memory tasks need. A task that is one conversation sets `session: shared`: earlier messages, tool calls and results are passed on to each phase and the workspace is kept ([DESIGN §4](docs/DESIGN.md)).

## Quick start

Requirements: Docker (Compose v2) and an [OpenRouter](https://openrouter.ai) API key.

```bash
cp .env.example .env          # then put your OPENROUTER_API_KEY in .env  (Groq / Gemini keys are optional)
docker compose up --build     # first build takes a few minutes (it downloads Hermes)
```

Open **http://localhost:8080**. On first start the API loads the 40 tasks and 7 starter configs, so you can launch an experiment immediately. A fresh database also loads the 10 experiments from this project (`db/migrations/003_sample_results.sql.gz`, with full traces), so the Experiments page and every trajectory are browsable straight away; new experiments continue from EXP-011. The API is on `localhost:3000` (Postgres on `127.0.0.1:55432` for debugging).

A first experiment: **New experiment** → tick `hermes-haiku-base` and `hermes-haiku-ms` → All tasks, N = 5 → Launch. The plan shows the trial count and an estimated cost before anything runs (the full 3-config experiment in this repo cost $0.55). Results appear live; when it finishes open the **Compare** tab.

## The UI

| Page | What it is for |
|---|---|
| **Home** | How the platform works, the evaluation levels with a sample of each, and how to read a result |
| **Dashboard** | What is running (live progress), what finished, spend, infrastructure errors |
| **Experiments** | Every experiment, numbered `EXP-001…`, with its design `configs × tasks × trials` |
| **New experiment** | Pick configs and tasks from searchable tables (tasks filter by category and grader, with counts); the plan shows the trial count and estimated cost before launch |
| **Experiment** | **Results**: agent and end-to-end success with intervals, trials passed, always/sometimes/never-passing tasks. **Compare**: every config against a chosen reference, with change, interval, p and verdict, then per task. **Cost & speed**. **Tool use** (trajectory metrics). **Judge** (quality per dimension). **Diagnosis** (why trials failed, infrastructure failures by cause, the contamination check). **Trials** (every run, filterable). **Setup** (design and hypothesis) |
| **Trial** | Pass or fail in one sentence, what each grader checked and its evidence, the agent's final reply, and the full step-by-step trajectory |
| **Configs / Tasks** | The things being compared and the exam questions. Create and version them from a form with the YAML beside it |

Every experiment page has CSV, JSON and analysis-JSON export buttons (`GET /experiments/:id/export?format=csv|json`). The results of the experiments in this repo are in [docs/results/](docs/results/).

## Statistics in brief

* **The task is the unit.** The N trials of a task are not independent evidence about the agent in general, so each task gets one paired difference between two configs, and the headline is the mean of those differences (every task counts once).
* **Interval:** bootstrap over tasks with a small-sample correction, chosen by simulation (it measures 94–95% coverage where a plain bootstrap measures 89% with 10 tasks).
* **Paired tests:** an exact sign-flip test on the per-task differences and an exact McNemar test on per-task majority outcomes.
* **Verdict:** *Better* or *Worse* only if the interval excludes 0 and the paired test agrees; otherwise *Borderline* or *Within noise*. When nothing differs the platform reports the exact bound on how many tasks could differ, and says this is not evidence of equivalence.
* **N = 5 by default.** In the pilot, trial noise was 1–16% of the uncertainty; the lever for tighter intervals is more tasks, not more trials.

Details and the simulations behind them: [docs/DESIGN.md §6](docs/DESIGN.md), [docs/stats-validation.md](docs/stats-validation.md).

## Extending it

| To add | Do this |
|---|---|
| A task | A YAML file in `tasks/` or the **Add task** form: prompt, seed files, graders, optional mock tools |
| Mock tools (stateful or not) | A `tools:` list in the task; optional `initial_state`, `if_state` and `effects` make them stateful |
| A harness | One adapter class implementing `run_phase`, registered by name |
| A model | One entry in `config/models.yaml` (provider, endpoint, price) |
| A grader | One function in `worker/evalworker/graders/` plus its field schema, so a mistyped spec is rejected when a task is saved |

How-to with examples: **[docs/extending.md](docs/extending.md)**. The LLM judge's dimensions, criteria and grounding: **[docs/llm-judge.md](docs/llm-judge.md)**. Task success, the success rates, failure classes, grader validation and stateful mock tools with their limitations: **[docs/success-and-state.md](docs/success-and-state.md)**.

## Tests

```bash
scripts/test-worker.sh tests -q --ignore=tests/test_db.py --ignore=tests/test_judge_real.py   # worker: sandbox, isolation, graders, harnesses (fake LLM server, zero spend)
scripts/test-db.sh                                                                            # queue: claiming, leases, retries (own throwaway database)
cd api && DATABASE_URL=postgresql://evals:evals@localhost:55432/evals npx jest                # API + statistics + simulations (own throwaway database)
cd ui && npx vitest run && npm run build
```
`worker/tests/test_judge_real.py` and the judge-validation run call real models (about $0.06) and are not part of the default run.

### Reproduce the primary study's exports

```bash
python3 scripts/make_results.py EXP-015 minimal-haiku-base results/EXP-015      # manifest, summary, per-trial CSV, per-task CSV
python3 scripts/review_packet.py make EXP-015                                   # blind human-label packet for the judge (already labelled; see judge_validation/human_review/)
python3 scripts/review_packet.py score judge_validation/human_review/labels.csv  # agreement after the labels are filled in
```

## Repository map

```
api/            NestJS: tasks/configs/experiments, queue rows, statistics (src/stats.ts), analysis API
worker/         Python: queue worker, sandbox, harness adapters (Hermes, minimal, OpenAI Agents SDK), graders, model catalog
ui/             Vue 3 + TypeScript: dashboard, comparison, trajectory inspector (served by nginx on :8080)
tasks/          the 50 tasks (YAML)          config/    models.yaml (catalog), configs.yaml (starter configs)
skills/         skill library used by the skill tasks (mounted root-only, see DESIGN §4)
db/migrations/  schema + sample results (gz)         scripts/   test runners, export-results.sh, failure analysis, pilot/N analysis
judge_validation/  labelled cases and results for the LLM judge; human_review/ = blind packet drawn from EXP-015 with the owner's labels and score
results/        exported evidence of the primary study (manifest, summary, per-trial CSV, traces); scripts/make_results.py regenerates it
docs/           SYSTEM_DESIGN.html (walkthrough), DESIGN.md, EXPERIMENT.md, judge-validation.md, stats-validation.md, decisions.md (engineering log), results/
```

## Documents

- [docs/SYSTEM_DESIGN.html](docs/SYSTEM_DESIGN.html): **step-by-step walkthrough** (open in a browser): one page per topic with a plain-language summary, diagrams, and the real code with file and line numbers. Start here to understand what does what
- [docs/DESIGN.md](docs/DESIGN.md): architecture, adapter interfaces, data model, isolation and reproduction, graders, statistics and choice of N, **known limits**, **cost formula and actual spend**, assumptions
- [docs/EXPERIMENT_REPORT.md](docs/EXPERIMENT_REPORT.md): **the primary study** (minimal vs Hermes, same model, 200 trials): protocol, results, tool metrics, traces, limits
- [docs/COST_ANALYSIS.md](docs/COST_ANALYSIS.md): cost formula, estimate against recorded spend, cost per trial and per pass
- [docs/EXPERIMENT.md](docs/EXPERIMENT.md): the earlier memory/skills experiment: hypotheses, setup, results with intervals, inspected trajectories, conclusion
- [docs/success-and-state.md](docs/success-and-state.md): what "success" means, success rates, failure classes, grader validation, stateful mock tools
- [docs/llm-judge.md](docs/llm-judge.md): judge dimensions, criteria, grounding and how a judge grader decides
- [docs/extending.md](docs/extending.md): adding tasks, mock tools, harnesses, models and graders
- [docs/failure-causes.md](docs/failure-causes.md): the Diagnosis tab's failure causes (wrong tool, wrong arguments, gave up, loop or budget, grader disagreement, …), their rules, order and limits
- [docs/tool-metrics.md](docs/tool-metrics.md): tool-use (trajectory) metrics: definitions, denominators, N/A rules, aggregation
- [docs/judge-validation.md](docs/judge-validation.md) · [docs/stats-validation.md](docs/stats-validation.md): the evidence behind the judge and the statistics
- [docs/decisions.md](docs/decisions.md): chronological engineering log; each finding records what running the system revealed
