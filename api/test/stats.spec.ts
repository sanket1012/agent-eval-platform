import { zeroDifferenceBound, bootstrapDelta, bootstrapMean, bootstrapRatio, Cell, mcnemarExact, mean, mulberry32, newcombeDiff, noiseReport, quantile, signFlipP, variance, verdictFrom, wilson } from '../src/stats';

describe('textbook values', () => {
  it('Wilson interval matches Newcombe (1998) for 81/263', () => {
    const w = wilson(81, 263);
    expect(w.lo).toBeCloseTo(0.2553, 3);
    expect(w.hi).toBeCloseTo(0.3662, 3);
  });
  it('Wilson interval stays inside [0,1] at the extremes', () => {
    expect(wilson(0, 10).lo).toBe(0);
    expect(wilson(0, 10).hi).toBeCloseTo(0.2775, 3);
    expect(wilson(10, 10).hi).toBeCloseTo(1, 12);
  });
  it('Newcombe method 10 matches the published example 56/70 vs 48/80', () => {
    // paper: difference 0.2, 95% CI 0.0524 to 0.3339 (here candidate=56/70, baseline=48/80 gives +0.2)
    const ci = newcombeDiff(48, 80, 56, 70);
    expect(ci.est).toBeCloseTo(0.2, 6);
    expect(ci.lo).toBeCloseTo(0.0524, 3);
    expect(ci.hi).toBeCloseTo(0.3339, 3);
  });
  it('exact McNemar equals the doubled binomial tail', () => {
    // 3 vs 10 discordant: 2 * (1+13+78+286)/2^13 = 0.0923
    expect(mcnemarExact(3, 10)).toBeCloseTo(756 / 8192, 6);
    expect(mcnemarExact(0, 0)).toBe(1);
    expect(mcnemarExact(5, 5)).toBe(1);
  });
  it('sign-flip test is exact: 5 equal positive deltas give 2/32', () => {
    expect(signFlipP([1, 1, 1, 1, 1])).toBeCloseTo(2 / 32, 10);
    expect(signFlipP([0, 0, 0])).toBe(1);
    expect(signFlipP([1, -1])).toBe(1);
  });
  it('quantile and variance', () => {
    expect(quantile([1, 2, 3, 4, 5], 0.5)).toBe(3);
    expect(quantile([0, 10], 0.25)).toBe(2.5);
    expect(variance([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(32 / 7, 10);
  });
});

describe('bootstrap properties', () => {
  const cells: Cell[] = [
    { a: [0, 0, 0], b: [1, 1, 1] }, { a: [1, 0, 1], b: [1, 1, 1] }, { a: [0, 0, 1], b: [0, 1, 1] },
    { a: [1, 1, 1], b: [1, 1, 1] }, { a: [0, 0, 0], b: [0, 0, 0] }, { a: [0, 1, 0], b: [1, 1, 0] },
  ];
  it('is reproducible for a fixed seed and differs across seeds', () => {
    expect(bootstrapDelta(cells, { iters: 2000, seed: 5 })).toEqual(bootstrapDelta(cells, { iters: 2000, seed: 5 }));
    const r = mulberry32(3);   // continuous data, so different resamples give different percentiles
    const cont: Cell[] = Array.from({ length: 12 }, () => ({ a: [r(), r(), r()], b: [r(), r(), r()] }));
    expect(bootstrapDelta(cont, { iters: 2000, seed: 5 }).lo).not.toBe(bootstrapDelta(cont, { iters: 2000, seed: 6 }).lo);
  });
  it('point estimate is the mean of per-task deltas and lies inside its CI', () => {
    const ci = bootstrapDelta(cells);
    expect(ci.est).toBeCloseTo(mean(cells.map((c) => mean(c.b) - mean(c.a))), 12);
    expect(ci.lo).toBeLessThanOrEqual(ci.est);
    expect(ci.hi).toBeGreaterThanOrEqual(ci.est);
  });
  it('a constant improvement on every task has a zero-width CI strictly above 0', () => {
    const c = Array.from({ length: 10 }, () => ({ a: [0, 0], b: [1, 1] }));
    const ci = bootstrapDelta(c, { iters: 500 });
    expect(ci).toEqual({ est: 1, lo: 1, hi: 1 });
  });
  it('swapping the configs negates the interval', () => {
    const f = bootstrapDelta(cells, { seed: 9 });
    const r = bootstrapDelta(cells.map((c) => ({ a: c.b, b: c.a })), { seed: 9 });
    expect(r.est).toBeCloseTo(-f.est, 12);
    expect(r.lo).toBeCloseTo(-f.hi, 12);
    expect(r.hi).toBeCloseTo(-f.lo, 12);
  });
  it('more tasks narrow the interval (task sampling is the dominant uncertainty)', () => {
    const rng = mulberry32(1);
    const mk = (T: number): Cell[] => Array.from({ length: T }, () => { const p = rng(); return { a: [0, 1, 1].map(() => +(rng() < p)), b: [0, 1, 1].map(() => +(rng() < Math.min(1, p + 0.1))) }; });
    const w = (c: Cell[]) => { const ci = bootstrapDelta(c); return ci.hi - ci.lo; };
    expect(w(mk(120))).toBeLessThan(w(mk(15)));
  });
  it('bootstrapMean and bootstrapRatio behave on trivial data', () => {
    expect(bootstrapMean([0.5, 0.5, 0.5])).toEqual({ est: 0.5, lo: 0.5, hi: 0.5 });
    const r = bootstrapRatio([2, 4, 6], [1, 2, 3])!;
    expect(r.est).toBeCloseTo(2, 12);
    expect(r.lo).toBeCloseTo(2, 12);
    expect(bootstrapRatio([1, 1], [0, 0])).toBeNull();
  });
});

describe('noise report and verdict', () => {
  it('separates trial noise from task sampling and projects shrinking trial noise', () => {
    const noisy: Cell[] = Array.from({ length: 20 }, (_, i) => ({ a: [i % 2, 1 - (i % 2), i % 2, 0, 1], b: [1, 0, 1, i % 2, 1] }));
    const n = noiseReport(noisy, true);
    expect(n.se_total).toBeGreaterThan(0);
    expect(n.trial_share_raw).toBeGreaterThan(0);
    expect(n.trial_share_raw).toBeLessThanOrEqual(1);
    const hw = n.projected_halfwidth.map((p) => p.halfwidth);
    for (let i = 1; i < hw.length; i++) expect(hw[i]).toBeLessThanOrEqual(hw[i - 1] + 1e-12);   // more trials never widens it
    expect(n.mde_80).toBeCloseTo(2.8 * n.se_total, 12);
  });
  it('flags saturated cells: raw trial noise is 0 but the smoothed estimate is not', () => {
    const sat: Cell[] = [{ a: [0, 0, 0, 0, 0], b: [1, 1, 1, 1, 1] }, { a: [1, 1, 1, 1, 1], b: [1, 1, 1, 1, 1] }, { a: [0, 0, 0, 0, 0], b: [0, 0, 0, 0, 0] }];
    const n = noiseReport(sat, true);
    expect(n.se_trial_raw).toBe(0);
    expect(n.se_trial_smoothed).toBeGreaterThan(0);
  });
  it('verdict requires CI and p to agree', () => {
    expect(verdictFrom({ est: 0.1, lo: 0.05, hi: 0.2 }, 0.01)).toBe('better');
    expect(verdictFrom({ est: -0.1, lo: -0.2, hi: -0.05 }, 0.01)).toBe('worse');
    expect(verdictFrom({ est: 0.1, lo: 0.01, hi: 0.2 }, 0.2)).toBe('borderline');
    expect(verdictFrom({ est: 0.1, lo: -0.01, hi: 0.2 }, 0.2)).toBe('within_noise');
  });
});

describe('no observed difference (degenerate case found in the first real experiment)', () => {
  const same: Cell[] = Array.from({ length: 29 }, (_, i) => ({ a: i % 3 ? [1, 1, 1, 1, 1] : [0, 0, 0, 0, 0], b: i % 3 ? [1, 1, 1, 1, 1] : [0, 0, 0, 0, 0] }));
  it('the exact bound for 0 of 29 is about 10% (rule of three is 3/T)', () => {
    expect(zeroDifferenceBound(29)).toBeCloseTo(1 - Math.pow(0.05, 1 / 29), 12);
    expect(zeroDifferenceBound(29)).toBeGreaterThan(0.09);
    expect(zeroDifferenceBound(29)).toBeLessThan(0.11);
    expect(Math.abs(zeroDifferenceBound(29) - 3 / 29)).toBeLessThan(0.01);   // the rule of three is its approximation
  });
  it('does not claim certainty: the interval is the bound, not [0, 0], and is flagged', () => {
    const ci = bootstrapDelta(same);
    expect(ci.est).toBe(0);
    expect(ci.degenerate).toBe(true);
    expect(ci.lo).toBeCloseTo(-zeroDifferenceBound(29), 12);
    expect(ci.hi).toBeCloseTo(zeroDifferenceBound(29), 12);
  });
  it('the minimum detectable effect is no longer 0', () => {
    const n = noiseReport(same, true);
    expect(n.degenerate).toBe(true);
    expect(n.mde_80).toBeGreaterThan(0.1);
  });
  it('a constant non-zero improvement is still a legitimate zero-width interval', () => {
    const c = Array.from({ length: 10 }, () => ({ a: [0, 0], b: [1, 1] }));
    expect(bootstrapDelta(c, { iters: 200 }).degenerate).toBeUndefined();
  });
});

describe('edge inputs, and the Monte-Carlo branch of the sign-flip test', () => {
  const cell = (a: number[], b: number[]): Cell => ({ a, b } as Cell);
  it('no paired tasks gives NaN, not a fake interval', () => {
    const ci = bootstrapDelta([]);
    expect([ci.est, ci.lo, ci.hi].every(Number.isNaN)).toBe(true);
  });
  it('identical arms give a zero estimate with the exact bound, flagged as degenerate', () => {
    const ci = bootstrapDelta([cell([1, 0, 1], [1, 0, 1]), cell([1, 1, 1], [1, 1, 1])]);
    expect(ci.est).toBe(0);
    expect(ci.degenerate).toBe(true);
    expect(ci.lo).toBeLessThan(0);
    expect(ci.hi).toBeGreaterThan(0);
  });
  it('the estimate is the mean over tasks of the per-task difference, whatever the number of trials per task', () => {
    // task 1: 3 trials each, difference +1/3; task 2: 1 trial each, difference 0. A pooled-trial mean would weight task 1 three times.
    const ci = bootstrapDelta([cell([0, 0, 1], [1, 0, 1]), cell([1], [1])]);
    expect(ci.est).toBeCloseTo((1 / 3 + 0) / 2, 12);
  });
  it('above 16 differing tasks the sign-flip test is Monte-Carlo: deterministic for a seed, in (0, 1], and small for a one-sided effect', () => {
    const d = Array.from({ length: 20 }, () => 0.1);
    const p1 = signFlipP(d), p2 = signFlipP(d);
    expect(p1).toBe(p2);
    expect(p1).toBeGreaterThan(0);
    expect(p1).toBeLessThan(0.001);
    const mixed = [...Array(10).fill(0.1), ...Array(10).fill(-0.1)];
    expect(signFlipP(mixed)).toBeGreaterThan(0.9);
  });
  it('exactly 16 differing tasks still uses the exact enumeration (p is a multiple of 1/2^15)', () => {
    const p = signFlipP(Array(16).fill(0.1));
    expect(p).toBeCloseTo(2 / 2 ** 16, 12);
  });
  it('McNemar with no disagreeing tasks is 1, and is symmetric', () => {
    expect(mcnemarExact(0, 0)).toBe(1);
    expect(mcnemarExact(7, 1)).toBeCloseTo(mcnemarExact(1, 7), 12);
  });
});
