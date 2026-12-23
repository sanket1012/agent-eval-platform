/**
 * Statistics for comparing two agent configurations. Pure functions, no I/O, so every number is unit-testable.
 *
 * Data shape: a "cell" holds the N trial values of one task under one config. A paired comparison has one cell pair
 * per task, because both configs ran the *same* tasks. Pairing removes task difficulty from the comparison:
 * a hard task is hard for both configs, so it cancels in the per-task difference.
 *
 * Two sources of uncertainty, kept separate on purpose:
 *   - which tasks we happened to sample (task heterogeneity: more trials do NOT shrink it)
 *   - trial-to-trial randomness of the agent on one task (shrinks like 1/N)
 */
export type Rng = () => number;

/** Small seedable PRNG (mulberry32). Seeded so the same data always yields the same CI: results are reproducible. */
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const mean = (xs: number[]): number => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : NaN);
/** Unbiased sample variance; 0 for fewer than two values. */
export function variance(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1);
}
/** Linear-interpolated quantile of an ascending-sorted array. */
export function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
const sortedCopy = (xs: number[]) => [...xs].sort((a, b) => a - b);

/** degenerate: no task showed any difference, so the interval is the exact bound below rather than a bootstrap (which would be [0,0]). */
export interface CI { est: number; lo: number; hi: number; degenerate?: boolean }
export interface Cell { a: number[]; b: number[] }

export interface BootOpts { iters?: number; seed?: number; level?: number; mode?: 'tasks' | 'both'; expand?: boolean }
const DEF_ITERS = 10000;
const DEF_SEED = 1234;

/** Standard normal CDF (Abramowitz & Stegun 7.1.26, abs. error < 1.5e-7). */
export function normCdf(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}
/** Inverse standard normal CDF (Acklam's rational approximation, rel. error ~1e-9). */
export function normQuantile(p: number): number {
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425;
  if (p < lo) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  if (p > 1 - lo) return -normQuantile(1 - p);
  const q = p - 0.5, r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}
/** Student-t quantile via Cornish-Fisher expansion (accurate to ~1e-3 for df >= 5). */
export function tQuantile(p: number, df: number): number {
  const z = normQuantile(p);
  return z + (z ** 3 + z) / (4 * df) + (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * df * df);
}

/**
 * A plain percentile bootstrap undercovers with few clusters: resampling T tasks reproduces the sample variance
 * (divisor T), not the unbiased one (T-1), and ignores the extra width a t-distribution has. Hesterberg's
 * "expanded percentile" fix reads the tails from alpha' = Phi(-sqrt(T/(T-1)) * t_{alpha/2, T-1}) instead of alpha/2.
 * The simulation in test/sim.ts measures the coverage before and after.
 */
export function expandedTail(level: number, T: number): number {
  const alpha = (1 - level) / 2;
  if (T < 3) return alpha;
  return normCdf(-Math.sqrt(T / (T - 1)) * Math.abs(tQuantile(alpha, T - 1)));
}

function percentileCI(est: number, draws: number[], level: number, T: number, expand: boolean): CI {
  const s = sortedCopy(draws);
  const tail = expand ? expandedTail(level, T) : (1 - level) / 2;
  return { est, lo: quantile(s, tail), hi: quantile(s, 1 - tail) };
}

/**
 * When no task differs at all, a bootstrap has nothing to resample and returns [0, 0]: a claim of certainty the data cannot
 * support. The honest statement is an exact binomial bound: if 0 of T tasks differ, then with confidence `level` at most a
 * fraction 1 - (1-level)^(1/T) of tasks could (about 3/T: the "rule of three"). A differing task moves the paired
 * difference by at most 1/T, so |delta| <= that fraction.
 */
export function zeroDifferenceBound(T: number, level = 0.95): number {
  return 1 - Math.pow(1 - level, 1 / T);
}

/**
 * Paired bootstrap CI for the mean per-task difference (b - a).
 *   mode 'tasks' (cluster bootstrap): resample whole tasks. Each task's observed mean already carries its trial
 *      noise, so this captures both sources of uncertainty once.
 *   expand (default true): small-sample tail correction, see expandedTail().
 *   mode 'both' (two-stage): additionally resample trials inside each sampled task. Known to count within-task
 *      noise twice, so it is conservative; kept only so the simulation can show the difference.
 */
export function bootstrapDelta(cells: Cell[], opts: BootOpts = {}): CI {
  const { iters = DEF_ITERS, seed = DEF_SEED, level = 0.95, mode = 'tasks', expand = true } = opts;
  const T = cells.length;
  if (!T) return { est: NaN, lo: NaN, hi: NaN };
  const d = cells.map((c) => mean(c.b) - mean(c.a));
  const est = mean(d);
  if (d.every((x) => Math.abs(x) < 1e-12)) { const u = zeroDifferenceBound(T, level); return { est: 0, lo: -u, hi: u, degenerate: true }; }
  const rng = mulberry32(seed);
  const draws = new Array<number>(iters);
  for (let i = 0; i < iters; i++) {
    let s = 0;
    for (let k = 0; k < T; k++) {
      const t = Math.floor(rng() * T);
      if (mode === 'tasks') { s += d[t]; continue; }
      const { a, b } = cells[t];
      let sa = 0, sb = 0;
      for (let j = 0; j < a.length; j++) sa += a[Math.floor(rng() * a.length)];
      for (let j = 0; j < b.length; j++) sb += b[Math.floor(rng() * b.length)];
      s += sb / b.length - sa / a.length;
    }
    draws[i] = s / T;
  }
  return percentileCI(est, draws, level, T, expand);
}

/** Cluster-bootstrap CI for one config's mean over tasks (each task's mean counts equally). */
export function bootstrapMean(taskMeans: number[], opts: BootOpts = {}): CI {
  const { iters = DEF_ITERS, seed = DEF_SEED, level = 0.95, expand = true } = opts;
  const T = taskMeans.length;
  if (!T) return { est: NaN, lo: NaN, hi: NaN };
  const rng = mulberry32(seed);
  const draws = new Array<number>(iters);
  for (let i = 0; i < iters; i++) {
    let s = 0;
    for (let k = 0; k < T; k++) s += taskMeans[Math.floor(rng() * T)];
    draws[i] = s / T;
  }
  return percentileCI(mean(taskMeans), draws, level, T, expand);
}

/** Cluster-bootstrap CI for a ratio of totals (e.g. total cost / total passes), resampling tasks. null if undefined. */
export function bootstrapRatio(num: number[], den: number[], opts: BootOpts = {}): CI | null {
  const { iters = DEF_ITERS, seed = DEF_SEED, level = 0.95, expand = true } = opts;
  const T = num.length;
  const total = den.reduce((s, x) => s + x, 0);
  if (!T || total <= 0) return null;
  const rng = mulberry32(seed);
  const draws: number[] = [];
  for (let i = 0; i < iters; i++) {
    let n = 0, dd = 0;
    for (let k = 0; k < T; k++) { const t = Math.floor(rng() * T); n += num[t]; dd += den[t]; }
    if (dd > 0) draws.push(n / dd);
  }
  if (draws.length < iters * 0.9) return null;   // too many degenerate resamples: report no interval rather than a misleading one
  return percentileCI(num.reduce((s, x) => s + x, 0) / total, draws, level, T, expand);
}

/**
 * Paired sign-flip (randomization) test on per-task differences: under H0 the config label is irrelevant,
 * so each task's difference is as likely to be +d as -d. Exact when few tasks differ, Monte Carlo otherwise.
 * Tasks with an exactly-zero difference carry no information and are dropped (as in the Wilcoxon/sign tests).
 */
export function signFlipP(deltas: number[], opts: { seed?: number; mc?: number; maxExactK?: number } = {}): number {
  const { seed = DEF_SEED, mc = 50000, maxExactK = 16 } = opts;
  const nz = deltas.filter((x) => Math.abs(x) > 1e-12);
  const k = nz.length;
  if (!k) return 1;
  const obs = Math.abs(nz.reduce((s, x) => s + x, 0));
  const tol = 1e-9;
  if (k <= maxExactK) {
    let hits = 0;
    const total = 2 ** k;
    for (let m = 0; m < total; m++) {
      let s = 0;
      for (let i = 0; i < k; i++) s += (m >> i) & 1 ? nz[i] : -nz[i];
      if (Math.abs(s) >= obs - tol) hits++;
    }
    return hits / total;
  }
  const rng = mulberry32(seed + 7);
  let hits = 0;
  for (let r = 0; r < mc; r++) {
    let s = 0;
    for (let i = 0; i < k; i++) s += rng() < 0.5 ? nz[i] : -nz[i];
    if (Math.abs(s) >= obs - tol) hits++;
  }
  return (hits + 1) / (mc + 1);
}

/** Exact two-sided McNemar test: among tasks where the configs disagree, is the split different from 50/50? */
export function mcnemarExact(bOnly: number, aOnly: number): number {
  const n = bOnly + aOnly;
  if (!n) return 1;
  const k = Math.min(bOnly, aOnly);
  let pmf = Math.pow(0.5, n), cdf = 0;
  for (let i = 0; i <= k; i++) { cdf += pmf; pmf = (pmf * (n - i)) / (i + 1); }
  return Math.min(1, 2 * cdf);
}

/** Wilson score interval for a proportion. Behaves at 0/n and n/n, unlike the normal approximation. */
export function wilson(x: number, n: number, z = 1.959964): { p: number; lo: number; hi: number } {
  if (!n) return { p: NaN, lo: NaN, hi: NaN };
  const p = x / n, z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { p, lo: Math.max(0, centre - half), hi: Math.min(1, centre + half) };
}

/** Newcombe (1998, method 10) CI for the difference of two independent proportions, pB - pA. */
export function newcombeDiff(xA: number, nA: number, xB: number, nB: number, z = 1.959964): CI {
  const a = wilson(xA, nA, z), b = wilson(xB, nB, z);
  const d = b.p - a.p;
  return { est: d, lo: d - Math.sqrt((b.p - b.lo) ** 2 + (a.hi - a.p) ** 2), hi: d + Math.sqrt((b.hi - b.p) ** 2 + (a.p - a.lo) ** 2) };
}

export interface NoiseReport {
  /** Std. error of the mean paired difference when trial noise is ignored-vs-included: total, and the trial-noise part. */
  se_total: number;
  se_trial_raw: number;
  se_trial_smoothed: number;
  /** Share of the variance of the estimate that is trial noise (rest = which tasks were sampled). */
  trial_share_raw: number;
  trial_share_smoothed: number;
  mean_trials_per_cell: number;
  /** Approx. 95% half-width of the delta if each cell had n trials instead (task part fixed, trial part ~ 1/n). */
  projected_halfwidth: { n: number; halfwidth: number }[];
  /** Smallest true difference detectable with ~80% power at alpha 0.05 given the current uncertainty (2.8 x SE). */
  mde_80: number;
  /** true when no task differed and se_total/mde_80 come from the exact bound instead of the sample spread */
  degenerate: boolean;
}

/**
 * Split the uncertainty of the paired delta into "which tasks" and "trial noise".
 * se_total comes from the spread of per-task differences (it contains both). se_trial comes from the within-cell
 * variances. For binary outcomes the raw variance is 0 on saturated cells (0/N or N/N), which understates noise,
 * so a Jeffreys-smoothed Bernoulli variance is reported next to it as an upper estimate.
 */
export function noiseReport(cells: Cell[], binary: boolean): NoiseReport {
  const T = cells.length;
  const d = cells.map((c) => mean(c.b) - mean(c.a));
  const degenerate = d.every((x) => Math.abs(x) < 1e-12);
  // With no observed difference the sample spread is 0, which would claim a zero standard error and a zero MDE.
  // Floor it with the exact zero-difference bound (see zeroDifferenceBound) so the reported precision is honest.
  const seTotal = degenerate ? zeroDifferenceBound(T) / 1.959964 : Math.sqrt(variance(d) / T);
  const smooth = (xs: number[]) => { const p = (xs.reduce((s, x) => s + x, 0) + 0.5) / (xs.length + 1); return p * (1 - p); };
  const trialVar = (v: (xs: number[]) => number) => cells.reduce((s, c) => s + v(c.a) / c.a.length + v(c.b) / c.b.length, 0) / (T * T);
  const raw = trialVar(variance);
  const sm = binary ? trialVar(smooth) : raw;
  const nbar = mean(cells.map((c) => (c.a.length + c.b.length) / 2));
  const total2 = seTotal ** 2;
  const task2 = Math.max(0, total2 - sm);
  return {
    se_total: seTotal,
    se_trial_raw: Math.sqrt(raw),
    se_trial_smoothed: Math.sqrt(sm),
    trial_share_raw: total2 > 0 ? Math.min(1, raw / total2) : 0,
    trial_share_smoothed: total2 > 0 ? Math.min(1, sm / total2) : 0,
    mean_trials_per_cell: nbar,
    projected_halfwidth: [3, 5, 10, 20].map((n) => ({ n, halfwidth: 1.959964 * Math.sqrt(task2 + sm * (nbar / n)) })),
    mde_80: 2.8 * seTotal,
    degenerate,
  };
}

export type Verdict = 'better' | 'worse' | 'borderline' | 'within_noise';

/**
 * 'better'/'worse' only when BOTH the bootstrap CI excludes zero AND the paired sign-flip test rejects at 5%.
 * If only one of them does, say 'borderline' rather than pick the flattering one.
 */
export function verdictFrom(ci: CI, p: number): Verdict {
  const ciExcl = ci.lo > 0 || ci.hi < 0;
  const pSig = p < 0.05;
  if (ciExcl && pSig) return ci.est > 0 ? 'better' : 'worse';
  if (ciExcl || pSig) return 'borderline';
  return 'within_noise';
}
