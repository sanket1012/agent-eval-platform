# EXP-015: primary experiment, exported evidence

Harness effect on document intelligence and customer workflow tasks (minimal vs Hermes, Haiku 5.5). Report: [`docs/EXPERIMENT_REPORT.md`](../../docs/EXPERIMENT_REPORT.md).

| File | Content |
|---|---|
| `manifest.json` | experiment record (hypothesis as stored), configs as run and the fields that differ, ten tasks with hashes, analysis method, judge model and prompt hashes, prices, git state, Hermes image pin, what is *not* recorded per trial |
| `summary.json` | the platform's analysis (`/experiments/<id>/analysis?baseline=<control hash>`): leaderboard, tool metrics with numerators and denominators, per-task table, paired comparison |
| `results.csv` | platform export, one row per trial (200), including usage, cost, latency, tool metrics and grader results |
| `per_task.csv` | pass rate and mean score per task per arm |
| `traces/<trial id>.json` | full redacted traces for the trials cited in the report (section 10) |

Regenerate the first four from a running platform that holds the experiment:

```
python3 scripts/make_results.py EXP-015 minimal-haiku-base results/EXP-015
```

The trace files are `GET /trials/<id>` responses. The reported statistics are recomputed by the platform from the stored trials, not by hand.
