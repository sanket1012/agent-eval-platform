# Cost analysis

All dollar figures are recorded by the platform from provider-reported token usage times the price table in `config/models.yaml` (OpenRouter list prices read on
2026-12-22, USD per million tokens). They are not read off an invoice. Source files: `results/EXP-015/summary.json`, `results.csv`, `manifest.json`.

## 1. Prices used

| Model | Input | Output | Cache read | Cache write | Role |
|---|---|---|---|---|---|
| anthropic/claude-haiku-5.5 | 0.10 | 0.50 | 0.01 | 0.125 | agent under test (both arms) |
| google/gemini-2.5-flash-lite | 0.10 | 0.40 | 0.01 | 0.0833 | LLM judge |
| meta-llama/llama-3.1-8b-instruct | 0.02 | 0.04 | | | agent in EXP-013 only |

## 2. Formula

```
cost = Σ over trials  ( uncached_input × p_in + cache_read × p_cache_read + cache_write × p_cache_write + output × p_out ) / 10⁶   (agent)
     + Σ over judged trials ( judge tokens × judge prices )                                                                       (judge)

planned cost = configs × tasks × trials_per_cell × mean_cost_per_trial(config)  + judge overhead
```

This is the assignment's *tasks × trials × configs × average tokens × price*, with tokens split by price bucket because cached tokens are billed at a tenth
of the input price. Judge spend is reported separately from agent spend everywhere. Failed attempts that were retried are part of the trial's recorded usage
only for the last attempt; see "Not captured" below.

## 3. Primary study (EXP-015): estimate against recorded

| | Planned | Recorded |
|---|---|---|
| Trials | 2 configs x 10 tasks x 10 = 200 | 200 (207 attempts) |
| Agent spend | | **$0.1621** (minimal $0.0912, Hermes $0.0709) |
| Judge spend (60 judged trials) | | **$0.0084** ($0.0042 per arm, about $0.00014 per judged trial) |
| Total | **$0.15 to $0.30** (planning range stated before launch from earlier per-trial costs: Haiku trials of about $0.0011 and $0.0014) | **$0.17** |

The launch-time estimate produced by the platform was not stored with the experiment; the range above is the one given to the owner before the run, based on
the earlier Hermes-Haiku (about $0.0011) and minimal-Haiku (about $0.00137) per-trial costs. The recorded total sits in the lower half of that range because
Hermes's cache reads made its trials cheaper than the earlier figure. Re-running the endpoint now would be circular (it would use EXP-015's own trials).

| Per arm | Minimal | Hermes |
|---|---|---|
| Cost per trial | $0.00091 | $0.00071 |
| Cost per **scored** trial | $0.00091 (100 scored) | $0.00071 (100 scored) |
| Cost per **passed** trial (agent) | $0.00097 (94 passed) | $0.00077 (92 passed) |
| Cost per pass, bootstrap 95% interval over tasks | $0.00057 to $0.00160 | $0.00043 to $0.00132 |
| Mean tokens per trial (input incl. cached + output) | 5,852 | 16,714 |
| Input / output / cache-read tokens, total | 503,523 / 81,677 / 0 | 1,602,000 / 69,378 / 1,426,437 |
| API calls per trial | 3.81 | 3.76 |
| Latency per trial mean / p50 / p95 | 6.2 / 6.1 / 12.1 s | 9.7 / 10.0 / 14.4 s |

Per task, mean agent cost per trial (minimal / Hermes), dollars: invoice-kv 0.00095 / 0.00091; multi-item-invoice 0.00118 / 0.00110; master-data 0.00029 /
0.00026; cross-document 0.00095 / 0.00098; policy-validation 0.00182 / 0.00121; intent-routing 0.00033 / 0.00031; conversation-references 0.00088 / 0.00048;
conditional-payment 0.00058 / 0.00034; uncertain-delivery 0.00040 / 0.00027; customer-preference-recall 0.00175 / 0.00123.

### What drives the gap

Hermes sends about three times the tokens (long system prompt and tool schemas) but 89% of its input is served from the provider's prompt cache, billed at
$0.01 per million instead of $0.10, so it ends up about 22% cheaper per trial. Minimal reports no cache tokens at all. It is **not established** whether
that is because the minimal harness sends no cache markers or because the provider cached and did not report it; unreported usage is stored as 0
(DESIGN §8, limit 14). So the cost comparison is real for the platform as measured, and the cause is an open question. The price of speed is latency:
Hermes was about 3.5 s (56%) slower per trial in this run, likely its larger prompt and its own loop overhead (not isolated).

## 4. Other recorded spend

| Experiment | Trials | Agent | Judge | Note |
|---|---|---|---|---|
| EXP-015 primary | 200 | $0.1621 | $0.0084 | this study |
| EXP-014 smoke | 20 | $0.0172 | $0.0009 | engineering check, excluded from analysis |
| EXP-013 | 200 | $0.0838 | $0.0077 | Hermes + Haiku vs minimal + Llama 3.1 8B; confounded and superseded for conclusions |
| EXP-018 model study (Hermes + Haiku vs Hermes + Llama 3.1 8B) | 200 | $0.1219 (Haiku $0.0655, Llama $0.0564) | $0.0081 | secondary, exploratory |
| EXP-019 memory study (Hermes + Haiku, memory off vs on) | 200 | $0.1923 (off $0.0950, on $0.0974) | $0 | secondary, exploratory; no judged tasks |
| EXP-016 / EXP-017 | 3 / 200 (4 run, cancelled) | $0.0003 / $0.0015 | $0.0001 / $0.0002 | Llama compatibility check; cancelled first launch of the model study, not analysed |
| EXP-004 (earlier) | 435 | $0.530 | $0.015 | memory and skills comparison, see DESIGN §9 |

Whole-project OpenRouter spend before this study was about $2.04 of a $10 credit (DESIGN §9); the experiments above add about $0.28 (before the secondary studies) and the secondary studies and their checks about $0.33 more.

## 5. Not captured, and what would change the numbers

- **Failed attempts.** The 7 extra attempts in EXP-015 were all judge-evidence failures; a trial stores usage for its final attempt, so the agent tokens of
  discarded attempts are not in the totals above. At most about 3.5% more agent trials were run than counted (7 on 200), so the totals are a slight underestimate.
- **Provider price drift and discounts.** Prices are a snapshot; the bill may differ (for example BYOK or cache-write rounding).
- **Reasoning tokens** are zero for the minimal harness by omission, not because there were none.
- **Judge calls that failed validation** and were retried inside one attempt are not separately metered.

## 6. How to reduce cost (not applied in this study)

1. Only 3 of 10 tasks use the judge; keep deterministic graders where they suffice (already the case), and use the cheaper judge for screening.
2. Nine of ten tasks were at ceiling in both arms. Running fewer repeats on tasks that are 10/10 after 3 trials would have saved most of the spend, at the
   price of the repeat detail. A staged design (3 trials per cell, then top up only mixed tasks) is the obvious next step.
3. Make caching explicit in the minimal harness (cache markers on the static prefix) if it is not already used.
4. Smaller N with a pre-computed minimum detectable effect: the platform reports the projected interval half-width by N (`noise.projected_halfwidth`).

## 7. Scale check

At the recorded $0.00081 per trial (mean of the arms), 1,000 trials of this suite cost about $0.81 plus judge $0.02. The platform's cost is therefore dominated by
engineering and review time, not by model spend, at this model price and task size. A larger model at 10 to 50 times the price would change that, which is why
cost per trial and per passed trial are shown next to success in every comparison.

## 8. Secondary studies

- **Model study (EXP-018).** Haiku cost $0.00068 per trial and $0.00073 per passed trial; Llama 3.1 8B cost $0.00056 per trial but **$0.0033 per passed trial** (17 passes of 100), about 4.5 times more per pass,
  because the cheaper model fails most tasks. Tokens per trial were 15,403 against 27,018. Mean latency was equal (19.1 s); p95 was higher for Llama (35.9 s against 31.3 s).
- **Memory study (EXP-019).** Memory on cost $0.00097 per trial against $0.00095 off (+2%), with about 18% more tokens per trial, and passed 96 trials against 60; cost per passed
  trial fell from $0.00158 to $0.00101.
- **Latency is comparable within a study only.** Hermes + Haiku showed 9.7 s mean in EXP-015, 19.1 s in EXP-018 and 25.5 s in EXP-019 (a different task mix in EXP-019), so absolute latencies across experiments
  reflect provider speed at the time and task content.
