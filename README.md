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

Open **http://localhost:8080**. On first start the API loads the 29 tasks and 5 starter configs, so you can launch an experiment immediately. The API is on `localhost:3000` (Postgres on `127.0.0.1:55432` for debugging).

A first experiment: **New experiment** → tick `hermes-haiku-base` and `hermes-haiku-ms` → All tasks, N = 5 → Launch. The plan shows the trial count and an estimated cost before anything runs (the full 3-config experiment in this repo cost $0.55). Results appear live; when it finishes open the **Compare** tab.

## What you see in the UI

| Page | What it is for |
|---|---|
| **Home** | How the platform works and how to read a result |
| **Dashboard** | What is running (live progress), what finished, spend, infra errors |
| **Experiments** | Every experiment, numbered `EXP-001…`, with its design `configs × tasks × trials` |
| **Experiment** (tabs) | **Results**: pass rates with intervals. **Compare**: paired verdict, per-task changes, noise, cost. **Diagnosis**: why trials failed, by config and by task, plus the contamination check. **Trials**: every run, 20 per page, filter by config, task, status or result. **Setup**: the design and the hypotheses |
| **Trial** | **Summary**: pass or fail in one sentence, what each grader checked, the agent's final reply. **Step by step**: every message and tool call, in order. **Details**: usage, retries, task and config as run |
| **Configs / Tasks** | The things being compared and the exam questions; create a config; search and browse tasks; add a task |

Export: every experiment page has CSV, JSON and analysis-JSON buttons (`GET /experiments/:id/export?format=csv|json`). The results of the experiments in this repo are in [docs/results/](docs/results/).

## How it works (one paragraph)

The **API** (NestJS) stores versioned tasks and configs, expands an experiment into one row per (task, config, trial) in **Postgres**, and computes the statistics. A **worker** (Python) claims rows from that table, runs each trial in an isolated sandbox through a **harness adapter** and a **model adapter**, grades it, and stores the result plus the full trace. The **UI** (Vue 3 + TypeScript) reads from the API. There is no broker: the queue is a SQL query. Full detail, with the reasons for each choice and the simpler alternatives that were rejected: **[docs/DESIGN.md](docs/DESIGN.md)**.

## Extending it

### Add a task
Either press **Add task** on the Tasks page and paste the YAML (stored in the database as a new version), or drop a YAML file in `tasks/` and restart the API (or press **Sync**). Use the file route when the task should live in git. Task names are short (`fizzbuzz`, `staging-db`); the category is its own field, so it is not repeated in the name. Minimal example:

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

Grader types: `exact_match`, `file_equals`, `file_contains` (`regex` or `text`, `negate`), `file_exists`, `json_equals`, `text_stats`, `pytest` (hidden tests injected after the agent finishes), `llm_judge` (rubric of binary criteria). Tasks are immutable, content-hashed versions: edit a file and the next sync creates a new version; old experiments keep the one they ran.

### Add a harness
1. Write a class in `worker/evalworker/harnesses/` that subclasses `HarnessAdapter` and implements `run_phase(ctx) -> HarnessResult` (see `minimal.py`, about 170 lines, as the smallest example).
2. Add it to the `HARNESSES` dict in `worker/evalworker/harnesses/__init__.py`.

That is all: the core never names a concrete harness. Contract: normalise token usage so `input_tokens` is the *total* prompt size, raise `InfraError` for provider/platform failures (retried, never scored) and return `exit_reason="agent_error"` for the agent's own failures. [DESIGN.md §2](docs/DESIGN.md) has the interface.

### Add a model
Add an entry to `config/models.yaml` (id, provider, prices per 1M tokens). Any OpenAI-compatible endpoint works: use `provider: openai_compatible` with `base_url` and `api_key_env`, or `provider: openrouter`. Then create a config that names it (Configs page, or add it to `config/configs.yaml`). No code changes.

### Add a grader
Write `def my_grader(spec, ctx) -> GradeResult` in `worker/evalworker/graders/__init__.py` and add it to `_graders()`.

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
worker/         Python: queue worker, sandbox, harness adapters (Hermes, minimal), graders, model catalog
ui/             Vue 3 + TypeScript: dashboard, comparison, trajectory inspector (served by nginx on :8080)
tasks/          the 29 sample tasks (YAML)          config/    models.yaml (catalog), configs.yaml (starter configs)
skills/         skill library used by the skill tasks (mounted root-only, see DESIGN §4)
db/migrations/  schema                              scripts/   test runners, failure analysis, pilot/N analysis
judge_validation/  labelled cases and results for the LLM judge
docs/           DESIGN.md, EXPERIMENT.md, judge-validation.md, stats-validation.md, decisions.md (engineering log), results/
```

## Documents

- [docs/DESIGN.md](docs/DESIGN.md): architecture, adapter interfaces, data model, isolation and reproduction, graders, statistics and choice of N, **known limits**, **cost formula and actual spend**, assumptions
- [docs/EXPERIMENT.md](docs/EXPERIMENT.md): the real experiment: hypotheses, setup, results with intervals, inspected trajectories, conclusion
- [docs/judge-validation.md](docs/judge-validation.md) · [docs/stats-validation.md](docs/stats-validation.md): the evidence behind the judge and the statistics
- [docs/decisions.md](docs/decisions.md): chronological engineering log; each finding records what running the system revealed
