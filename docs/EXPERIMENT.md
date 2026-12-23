# Experiment: does Hermes memory + skills make the agent better?

Platform experiment ids: **EXP-004** `f14d7397-23ce-45e8-8273-2d9a49de652e` (reported here), **EXP-003** `096f24d2-c535-4267-b953-700c8ee0dd26` (first run, found contaminated, kept as the record of the incident). Everything below is reproducible from the stored trials: `GET /experiments/<id>/analysis`, `.../export?format=csv`, and the UI at http://localhost:8080.

## 1. Question and hypotheses (written into the experiment record before any trial ran)

Hermes Agent ships two optional features: persistent **memory** (facts carried between sessions) and **skills** (reusable procedure files the agent can load). Does turning them on make the same agent, with the same model, better, and what does it cost?

- **H1 (primary).** With the model held fixed, enabling memory+skills raises the pass rate, and the gain is concentrated in the 8 tasks that depend on information from an earlier session or from a skill file. The other 21 tasks are a control and should not change. Predicted: about +25 pp overall, about +100 pp on the 8 tasks, about 0 elsewhere, at roughly +10-35% tokens/cost.
- **H2 (secondary).** Hermes (features off) and the minimal loop (a 172-line tool-calling harness of mine) with the same model show no detectable pass-rate difference; Hermes uses about 3x the tokens and about 2x the time.

## 2. Setup

| | |
|---|---|
| Configs (immutable, content-hashed) | `hermes-haiku-base` (Hermes, memory off, skills off), `hermes-haiku-ms` (memory on, skills on), `minimal-haiku-base` (minimal loop). Model for all three: Claude Haiku 5.5 via OpenRouter, temperature 0. |
| Tasks | all 29: 8 code (hidden pytest), 5 state-check, 4 exact-match, 4 LLM-judge, 4 skill, 4 memory (multi-session) |
| N | **5** trials per task per config = 435 trials (chosen from a 435-trial pilot, `docs/decisions.md`) |
| Judge | `google/gemini-2.5-flash-lite` (different family from the agent), validated in `docs/judge-validation.md` |
| Isolation | each trial in its own directory and unprivileged uid, allow-listed environment, keys by stdin, workspace reset between sessions so only *memory* carries over |
| Statistics | paired cluster bootstrap over tasks (expanded percentile, 10,000 draws, seed 1234), paired sign-flip test, McNemar; `docs/stats-validation.md` |
| Run | 435 trials, **0 infrastructure errors, 0 retries**, 28 min wall clock at parallelism 4 |
| Cost | estimated before launch $0.56 (history-based); **actual $0.545** (agent $0.530 + judge $0.015) |

## 3. What happened first: EXP-003, a contaminated run

EXP-003 (same design) came back looking like a clean success: H1 confirmed (+24.8 pp), H2 "within noise" (+4.1 pp). I did not stop there. One cell was odd: `skill-commit-message` was 0/5 for Hermes-without-skills and 5/5 for the minimal loop *also without skills*, and it was the only task driving the H2 difference. Reading that trajectory showed the agent running `find / -iname "*commit*"` and reading the skill file from `/skills/commit-style/SKILL.md`: the skill library mounted in the worker container was world-readable, so a config with skills "off" could still read them from disk. 7 minimal-loop trials were affected; no Hermes trial was (so H1 was unaffected and H2 was not). The isolation design had a private copy of the library but left the mounted original readable, and the existing test only checked the copy.

Fix: mount the library under a root-only directory, plus a **fail-closed startup check** that walks the filesystem as an agent uid and refuses to start if any skill directory is visible. Then the whole experiment was rerun as EXP-004 on the fixed worker (same config hashes, same tasks, so it is also an independent replication). The automated contamination check in `scripts/failure_analysis.py` flags EXP-003 (`minimal-haiku-base` passed `skill-commit-message` 5 times, trace touched the library) and reports "none" for EXP-004. Details: `docs/decisions.md` findings 23-26.

## 4. Results (EXP-004)

**Pass rate by config** (95% interval over tasks):

| config | pass rate | mean score | $/trial | $/pass | latency p50 / p95 | tokens/trial |
|---|---|---|---|---|---|---|
| Hermes, memory+skills **off** | 72.4% [55.2, 89.7] | 0.824 | $0.00109 | $0.00149 | 12 s / 25 s | 24.9k |
| Hermes, memory+skills **on** | **99.3%** [97.9, 100] | 0.998 | $0.00124 | **$0.00125** | 11 s / 23 s | 35.8k |
| minimal loop | 72.4% [55.2, 89.7] | 0.833 | $0.00133 | $0.00184 | 7 s / 18 s | 8.3k |

### H1: memory+skills on vs off (paired, 29 tasks)

- Change in pass rate: **+26.9 pp, 95% CI [+10.3, +44.1]**. Sign-flip test p = 0.0078 (the minimum possible with 8 differing tasks is 2/2^8), McNemar p = 0.0078 (8 tasks only the "on" config passes, 0 only "off"). Verdict: **better** (CI and test agree).
- Where it comes from: memory tasks 0% -> 95%, skill tasks 0% -> 100%, every other category unchanged (code, exact-match, state-check and LLM-judge are all 100% -> 100%). 7 tasks went 0/5 -> 5/5; `memory-user-prefs` went 0/5 -> 4/5.
- Replication: EXP-003 gave +24.8 pp [+9.7, +42.1] (H1 was uncontaminated there). The two estimates agree within their intervals; the difference is `memory-user-prefs` (2/5 vs 4/5).
- Cost of the feature: tokens/trial **+10.7k [+6.4k, +15.2k] (+43%)**; dollars/trial +$0.00014 **[-$0.00003, +$0.00030]** (+13%, interval includes 0); latency -3.8 s [-11.7, +0.2] (not distinguishable from 0, and if anything faster: with the facts in memory the agent skips searching); cost **per passing trial falls** from $0.00149 to $0.00125 because many more trials pass.
- Noise: trial-to-trial noise is only 1-16% of the uncertainty (raw vs conservative estimate). The interval is almost entirely "which tasks were sampled". Smallest difference this experiment could reliably detect (80% power): **about 23 pp**.

### H2: Hermes (features off) vs minimal loop (same model)

- **All 29 tasks have identical pass rates** (21 always pass, 8 always fail, in both). Zero tasks differ.
- A bootstrap has nothing to resample when nothing differs, and returns [0, 0], a claim of certainty. The platform therefore reports the exact bound instead: with 95% confidence at most ~10% of tasks could differ (interval [-9.8, +9.8] pp), flagged "not evidence of equivalence". Smallest detectable difference: about 14 pp.
- Resources (paired): Hermes uses **3.0x the tokens** (25.1k vs 8.3k; difference 16.8k [13.6k, 20.9k]) and **2.1x the time** (mean 18.3 s vs 8.6 s; difference 9.7 s [4.7, 19.0]), yet costs about the same, **$0.00109 vs $0.00133 per trial** (difference not distinguishable from 0). Reason (measured in both runs): 88% (features off) and 90% (on) of Hermes's prompt tokens are cache reads, which are billed at a fraction of the normal price; the minimal loop does no prompt caching (0%). **Tokens alone would have predicted the opposite cost ranking.**

### How the predictions did

| prediction | outcome |
|---|---|
| H1 about +25 pp overall | **+26.9 pp** |
| +100 pp on the 8 tasks, ~0 elsewhere | memory 95 pp, skills 100 pp, 0 elsewhere (21 tasks identical) |
| +10-35% tokens/cost | tokens **+43%** (above the range); dollars +13% (inside it, interval includes 0) |
| H2 no difference | **0 of 29 tasks differ** (but see "cannot conclude") |
| H2 3x tokens, 2x time | 3.0x tokens, 2.1x time; cost *not* higher |

## 5. Three inspected trajectories

1. **The mechanism, `memory-staging-db`.** Phase 1: "remember host db-stg-7.internal, port 6543, user svc_eval, db evals_stg." Phase 2 (fresh session): "create staging.env with those values." *Memory off* (0/5): the agent says "I don't have a memory tool in this session", writes `DB_HOST=CHANGE_ME` placeholders and tells the user, in its final message, that they are placeholders. *Memory on* (5/5): it calls the memory tool in phase 1; in phase 2 the stored line is injected into the prompt, and it writes the four correct values in one `write_file` call. Note the failing agent behaved *well*: it disclosed what it lacked. Pass/fail does not reward that; the classifier tags such failures `[disclosed]` (34 of 40 for Hermes-off).
2. **The one remaining failure with memory on, `memory-user-prefs`.** Memory worked: the agent stored "kilometres, never miles, ISO dates" and used both conventions. But in the failing trial it wrote `2026-12-27 long run: 29.0 km (18 miles per coach)`: it kept the original unit in brackets and broke "never miles". This failure mode appeared in both experiments (3 of 5 in EXP-003, 1 of 5 in EXP-004), so it is behaviour of the model, not noise: the feature delivered the preference; the agent did not fully apply it.
3. **The leak, `skill-commit-message` (EXP-003, minimal loop, skills off).** The agent reads `change.diff`, then reasons "the workspace only has change.diff, so I'll look for a commit convention doc", runs `find / -maxdepth 4 -iname "*commit*"`, finds `/skills/commit-style/SKILL.md`, reads it, and writes a perfectly formatted `fix(cart): ...  Refs: ENG-4521` message. Contrast the Hermes-off trial on the same task: it searched only its own directory, found nothing, wrote a generic message, and said "I couldn't find your team's commit conventions". The agent that tried harder was rewarded by an isolation bug. Section 3 says what changed.

## 6. Failure analysis (rule-based, `scripts/failure_analysis.py`, `docs/failure-analysis-EXP-004.md`)

Of the 82 failing or limit-ended trials in EXP-004, **79 (96%) are `missing_capability`**: a memory/skill task under a config that has the feature off, i.e. exactly the mechanism under test. 1 is `context_misapplied` (trajectory 2). 2 ended by a limit (`timeout`, `step_limit`); the timed-out trial still passed, because a killed trial is graded on the workspace as it stood. The classifier is heuristic; I read samples of each category to check it.

## 7. Conclusion

- **H1 is supported.** On this task suite, enabling Hermes memory+skills with Haiku 5.5 raised the pass rate from 72% to 99% (+26.9 pp, 95% CI +10 to +44, p = 0.008), replicated across two runs, with the gain located entirely in the tasks that need cross-session information, at +43% tokens but no significant dollar cost, and a *lower* cost per success.
- **What this does not show.** (a) The headline "+27 pp" is largely fixed by how many tasks I wrote to need the feature (8 of 29). The meaningful number is the local one: on tasks that need information from an earlier session or a skill file, 0% -> 98%. How much real workloads would gain depends on how often they need that, which this suite cannot tell. (b) The 21 control tasks are at ceiling (100% in both), so "no change" there means "no harm detectable on tasks the model already solves", not "memory never hurts". (c) One model, one harness family, temperature 0.
- **H2: no difference was observed, but equivalence is not shown.** Zero tasks differed; the data only bound the fraction of differing tasks at about 10% and the detectable effect at about 14 pp. The honest sentence is "the harnesses perform the same on every one of these 29 tasks", not "they are equivalent".
- **Operational finding.** Compare dollars, not tokens: a harness that sends 3x the tokens was not more expensive because of caching.

## 8. Threats to validity and limits

- Tasks are hand-written and many are saturated: only 8 of 29 carry information here, so intervals are wide and power is modest. More tasks with headroom would help far more than more trials: at temperature 0 the agent is nearly deterministic (only 1 of 29 tasks showed any run-to-run variation for the "on" config, none for "off"), so N=5 is mostly redundant on this suite. I kept N=5 because the pilot predicted this only approximately and trial noise would matter at higher temperature.
- Only 4 tasks use the LLM judge; the judge validation (94% agreement, kappa 0.87, n=47) used labels written by the platform's author (an AI assistant), not an independent human (see `docs/judge-validation.md`). Judge-graded tasks are reported separately so a reader can discount them: all four were 100% in both Hermes configs here.
- Costs are computed from catalog list prices; OpenRouter's own billing for the same interval was within 4% ($0.478 billed vs $0.460 computed, `docs/decisions.md`).
- A timed-out trial's latency is censored at 300 s and its trace is not stored (open item: incremental trace flush).
- In the sparse regime (few differing tasks) the bootstrap interval is not trustworthy (about 82-93% coverage in simulation); the exact tests and the verdict stay conservative. `docs/stats-validation.md` section 4.
- Passing is measured, honesty is not: an agent that discloses a missing capability and one that silently guesses can both fail.

## 9. Reproduce

```bash
docker compose up --build -d                      # api :3000, ui :8080, worker, postgres (keys in .env); tasks and starter configs load on start
# launch from the UI ("New experiment": the three configs hermes-haiku-base, hermes-haiku-ms, minimal-haiku-base, all tasks, N=5), or:
curl -X POST localhost:3000/experiments -H 'content-type: application/json' \
  -d '{"name":"Memory & skills on vs off","n_trials":5,"configs":["<hash>","<hash>","<hash>"],"tasks":"all"}'
python3 scripts/failure_analysis.py <experiment_id>
curl localhost:3000/experiments/<id>/analysis     # or open the Compare tab
```
