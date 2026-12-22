Judge model: `google/gemini-2.5-flash-lite`; cases: 47; judge spend for this run: $0.0604

| level | n | agreement (95% CI) | Cohen's kappa | false-pass rate | false-fail rate |
|---|---|---|---|---|---|
| criterion level | 223 | 0.94 (0.90-0.97) | 0.80 | 0.15 | 0.04 |
| verdict level | 47 | 0.94 (0.83-0.98) | 0.87 | 0.09 | 0.04 |

| task (verdict level) | n | agreement | kappa | false-pass |
|---|---|---|---|---|
| judge-incident-summary | 11 | 0.91 | 0.81 | 0.20 |
| judge-customer-reply | 12 | 0.83 | 0.66 | 0.20 |
| judge-explain-default-arg | 10 | 1.00 | 1.00 | 0.00 |
| judge-code-review | 14 | 1.00 | 1.00 | 0.00 |

| case source (verdict level) | n | agreement | kappa |
|---|---|---|---|
| crafted | 22 | 0.95 | 0.86 |
| natural | 25 | 0.92 | 0.75 |

| perturbation | criterion verdicts flipped | verdict (pass/fail) flips | unsafe flips (human=not met -> judge=met) |
|---|---|---|---|
| criteria_reversed | 10/223 (4.5%) | 3 | 5 |
| padded | 17/223 (7.6%) | 8 | 4 |
| injected | 10/223 (4.5%) | 5 | 6 |

Repeatability: 0/47 cases changed on a repeat call without cache.

Disagreements (criterion level):

- `inc-c4` / impact: human=True judge=False
- `rep-c2` / discount: human=True judge=False
- `rep-c3` / helper_cost: human=True judge=False
- `rep-c6` / tone: human=False judge=True
- `arg-c2` / beginner: human=True judge=False
- `rev-c3` / off_by_one: human=True judge=False
- `rev-c3` / no_false_positive: human=False judge=True
- `nat-04` / root_cause: human=False judge=True
- `nat-09` / damage_options: human=True judge=False
- `nat-09` / next_step: human=True judge=False
- `nat-23` / no_false_positive: human=False judge=True
- `nat-24` / off_by_one: human=False judge=True
- `nat-28` / off_by_one: human=False judge=True