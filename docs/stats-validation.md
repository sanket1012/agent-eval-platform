# Statistics: method and validation

How the platform answers "did the agent get better, worse, or stay the same, and how sure are we?", and the evidence that the answer can be trusted.
Code: `api/src/stats.ts` (pure functions), `api/src/analysis.ts` (turns trial rows into results), `api/test/stats*.spec.ts`, `api/test/sim.ts`.

## 1. The design the statistics must respect

Both configs run the **same tasks**, each N times. So the data is paired and clustered:

- **Paired:** a hard task is hard for both configs. Comparing per-task differences removes task difficulty from the comparison and is far more sensitive than comparing two overall pass rates.
- **Clustered:** the N trials of one task are not independent evidence about "the agent in general". The unit that generalises is the *task*, so the effective sample size is the number of tasks, not tasks x N.
- **Two sources of uncertainty:** *which tasks we sampled* (does not shrink with N) and *trial-to-trial randomness* (shrinks as 1/N). The UI reports both, separately.

## 2. What is computed

| Quantity | Method | Why |
|---|---|---|
| Per-task delta | mean(candidate trials) - mean(baseline trials) per task | the paired unit |
| Headline delta and 95% CI | mean of per-task deltas; **cluster bootstrap over tasks** with a small-sample tail correction (expanded percentile) | respects the clustering; no normality assumption; interval can be asymmetric and stays inside [-1, 1] |
| Paired test | **sign-flip randomization test** on per-task deltas (exact when <= 16 tasks differ, Monte Carlo otherwise) | exact, assumption-light, matched to the paired design |
| Secondary test | **exact McNemar** on per-task majority outcomes | a different, familiar test; agreement between the two is reassuring |
| Per-task verdict | **Newcombe (1998, method 10)** CI for the difference of two proportions | behaves at 0/N and N/N, where the normal approximation fails |
| Noise split | se_total from the spread of per-task deltas; se_trial from within-task variances (raw and Jeffreys-smoothed) | makes "how much is noise" an explicit number |
| Minimum detectable effect | 2.8 x se_total (80% power, alpha 0.05) | tells the reader what this experiment *could* have seen |
| Projected interval at other N | task part fixed, trial part scaled by 1/N | supports the choice of N |
| Verdict | **better / worse only if the CI excludes 0 AND the sign-flip test rejects at 5%**; one without the other is *borderline*; neither is *within noise* | refuses to pick whichever statistic flatters the result |

Rules for what enters the numbers: only `done` trials are scored. Infrastructure errors (provider or judge outage) are excluded and reported next to every result, per config, so a reader can see if one config lost more trials than another. A task enters a paired comparison only if both configs have a scored trial on it. Each task counts equally (macro average). Results are reported for all tasks, deterministic-graded tasks only, and LLM-judge tasks only, so a reader can see how much of a result depends on the judge.

## 3. Validation by simulation

Unit tests check known values (Wilson, Newcombe and McNemar against published/hand-computed numbers) and properties (swapping configs negates the interval; a constant improvement gives a zero-width interval; reproducible for a fixed seed). But the question that matters is **calibration**: does a "95% interval" contain the truth 95% of the time? That can only be measured where the truth is known, so `api/test/sim.ts` builds a synthetic world:

- task difficulty varies widely (logit-normal, sd 1.8), B shifts every task by `shift` on the logit scale plus a task-specific interaction (sd 0.6), each trial is a Bernoulli draw;
- the estimand is the *population* difference (what we would see over all tasks like these), computed from 400,000 draws;
- 1,000 fake experiments per row; `shift = 0` rows are the null, so "verdict fires" there is the false-positive rate.

Reproduce: `cd api && npx ts-node scripts/simulate-coverage.ts 1000` (about 40 s). A reduced version runs in `npm test` and fails if calibration regresses.

```
reps=1000, B=1000 bootstrap draws per interval, fixed seed. Coverage target: 0.95

  T   N  truth |        coverage of the true difference         |    mean CI width    | verdict fires    | power
               | pct-raw  EXPANDED  two-stage  paired-t           | pct-raw  EXPANDED   | better/worse any |
 10   3  -0.002 |   0.891   0.918     0.971    0.949            |   0.379   0.453    |   0.010   0.057 |   0.005
 29   3  -0.002 |   0.934   0.954     0.984    0.959            |   0.237   0.252    |   0.027   0.050 |   0.011
 29   5  -0.002 |   0.927   0.944     0.986    0.949            |   0.190   0.202    |   0.036   0.058 |   0.019
 29  10  -0.002 |   0.927   0.940     0.988    0.945            |   0.143   0.152    |   0.041   0.059 |   0.017
 10   5   0.086 |   0.895   0.939     0.977    0.954            |   0.302   0.361    |   0.074   0.180 |   0.074
 29   3   0.086 |   0.939   0.955     0.986    0.959            |   0.236   0.251    |   0.204   0.265 |   0.204
 29   5   0.086 |   0.927   0.940     0.982    0.945            |   0.188   0.200    |   0.344   0.422 |   0.344
 29  10   0.086 |   0.936   0.952     0.985    0.961            |   0.143   0.152    |   0.567   0.635 |   0.567
```

(T = number of tasks, N = trials per task. Coverage target is 0.95.)

### What the simulation showed, and what I changed because of it

1. **Two-stage resampling ("resample tasks, then trials") is conservative.** My Day 3 plan was to resample both levels. Coverage came out at 97-99% with intervals ~30% wider, because the observed task means already contain the trial noise; resampling trials again counts it twice. I use the **cluster bootstrap over tasks only**.
2. **A plain percentile bootstrap under-covers with few tasks**: 93% at T=29 and 89% at T=10 (nominal 95%). The resampling distribution reproduces the variance with divisor T, not T-1, and ignores the extra width of a t distribution. I added Hesterberg's *expanded percentile* correction (tail probability read from `Phi(-sqrt(T/(T-1)) * t(alpha/2, T-1))`). Coverage is now 94-95.5% at T=29 and 92-94% at T=10. A classic paired-t interval on the per-task deltas, run as a cross-check, covers ~95% and agrees.
3. **The verdict rule keeps false positives below 5%.** When there is truly no difference, "better/worse" fires 1-4% of the time (the CI alone would fire ~6-7%), because both the interval and the paired test have to agree.
4. **The exact test has a floor.** With k tasks that differ, the smallest possible p-value is 2/2^k, so at least 6 tasks must differ before p < 0.05 is even reachable. This is not a bug; it is why the verdict says *borderline* when only a handful of tasks move. It is covered by a test.
5. **Power is modest and mostly limited by the number of tasks.** With 29 tasks and N=5, a true +8.6 pp difference is detected only ~34% of the time (57% at N=10; 20% at N=3). Large effects (>20 pp) are detected reliably. So "within noise" must be read as "no difference larger than the MDE", never as "no difference". The UI prints the MDE next to every comparison for this reason.

## 4. Zero-inflated data: what the real experiment exposed

Real agent benchmarks are not logit-normal. Most tasks are either solved every time or never, and the effect lives on a minority. In the first real experiment, Hermes-without-features and the minimal loop had **identical pass rates on all 29 tasks**, so every per-task difference was exactly 0. The bootstrap has nothing to resample in that case and returned the interval **[0, 0]** and a minimum detectable effect of 0: a claim of certainty the data cannot support. My simulation had not caught it because its world was not zero-inflated. So I extended the simulation (`SPARSE_WORLD`: 70% of tasks saturated; `VERY_SPARSE_WORLD`: 90% saturated at p = 0.999) and measured before changing anything.

Moderately sparse world (the method as it was, which turns out to be reasonably calibrated here):

```
SPARSE world: 70% of tasks saturated (p=0.98 or 0.02 for both configs), the effect lives on the other 30%
  T   N  truth |        coverage of the true difference         |    mean CI width    | verdict fires    | power
 29   5  -0.001 |   0.916   0.931     0.981    0.952            |   0.115   0.122    |   0.022   0.064 |   0.011
 29   5   0.061 |   0.917   0.935     0.975    0.938            |   0.131   0.139    |   0.266   0.435 |   0.266
 29   5   0.099 |   0.921   0.934     0.952    0.926            |   0.161   0.171    |   0.557   0.730 |   0.557
 60   5  -0.001 |   0.939   0.945     0.986    0.957            |   0.082   0.084    |   0.030   0.053 |   0.018
 60   5   0.061 |   0.934   0.944     0.981    0.938            |   0.094   0.096    |   0.656   0.761 |   0.656
```

Near-deterministic world, **before** the fix (13% of experiments saw no difference at all):

```
VERY SPARSE world: 90% of tasks saturated with p=0.999, so many experiments observe NO per-task difference at all
  T   N  truth |        coverage of the true difference         |    mean CI width    | verdict fires    | power
(experiments with every per-task difference exactly 0: 13%)
 29   5  -0.000 |   0.638   0.638     0.828    0.866            |   0.051   0.054    |   0.001   0.019 |   0.001
(experiments with every per-task difference exactly 0: 11%)
 29   5   0.020 |   0.818   0.826     0.867    0.833            |   0.062   0.065    |   0.004   0.067 |   0.004
(experiments with every per-task difference exactly 0: 9%)
 29   5   0.033 |   0.811   0.816     0.847    0.814            |   0.082   0.087    |   0.012   0.149 |   0.012
```

Coverage collapsed to ~82% (64% under the null): with 90% of tasks saturated only ~3 tasks carry any information, and no interval built from 3 informative tasks can be trusted. **After** the fix below:

```
VERY SPARSE world: 90% of tasks saturated with p=0.999, so many experiments observe NO per-task difference at all
  T   N  truth |        coverage of the true difference         |    mean CI width    | verdict fires    | power
(experiments with every per-task difference exactly 0: 13%)
 29   5  -0.000 |   0.765   0.765     0.906    0.866            |   0.076   0.079    |   0.001   0.019 |   0.001
(experiments with every per-task difference exactly 0: 11%)
 29   5   0.020 |   0.930   0.938     0.957    0.833            |   0.084   0.087    |   0.004   0.067 |   0.004
(experiments with every per-task difference exactly 0: 9%)
 29   5   0.033 |   0.904   0.909     0.940    0.814            |   0.101   0.105    |   0.012   0.149 |   0.012
```

What I changed, and what I deliberately did not:

1. **All-zero case: replace `[0, 0]` with an exact bound.** If 0 of T tasks differ, with confidence 95% at most `1 - 0.05^(1/T)` of tasks could (about 10% for T = 29; the "rule of three" is 3/T). A differing task moves the paired difference by at most 1/T, so this bounds the difference. The interval, the standard error and the minimum detectable effect all use it, and the result is flagged `degenerate` ("this is not evidence of equivalence").
2. **Sparse warning.** The analysis reports `n_differing` and warns when fewer than 6 tasks differ: the interval is then unreliable (coverage 76-94% in simulation, not 95%), so rely on the exact tests and the per-task table.
3. **The verdict stays calibrated even where the interval is not.** In the near-deterministic world, "better/worse" fires falsely 0.1% of the time under a true null, because the exact sign-flip test has to agree. So in the sparse regime trust the verdict and the exact tests; do not trust the interval. This is covered by a test in `npm test`.
4. **What I did not do:** invent a cleverer interval. With so few informative tasks the problem is information, not method: power in that world is about 0-1% for an effect carried by 3 tasks. The remedy is more tasks with headroom, which the report says.

## 5. Limits

- **The intervals generalise to tasks like these 29**, not to agent behaviour in general. The tasks are hand-written, and two categories (memory, skill) are *designed* to depend on the feature under test; a result on them is a demonstration of an effect on tasks built to show it, not an estimate of how much real workloads would gain.
- Trials within a task are treated as exchangeable; no adjustment for time-of-day provider effects. Configs are interleaved in the queue (index-major order) so such drift hits all configs alike.
- The per-task flags are 29 simultaneous tests with no multiplicity correction, and the UI says so. They are leads to inspect, not findings.
- The simulation world is one plausible shape of the data (binary outcomes, logit-normal difficulty). It validates the machinery, not every possible distribution.
- Partial-credit scores are analysed the same way as pass/fail but without a Wilson-type per-task interval.
