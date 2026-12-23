import { simulate, VERY_SPARSE_WORLD } from './sim';

/** Reduced-size version of scripts/simulate-coverage.ts so a regression in the interval logic fails CI. */
describe('calibration against known ground truth (simulation)', () => {
  const null29 = simulate({ T: 29, N: 5, shift: 0, reps: 200, B: 300 });
  it('the default interval covers the true difference close to 95% (T=29, N=5)', () => {
    expect(null29.coverTasks).toBeGreaterThan(0.91);
    expect(null29.coverTasks).toBeLessThan(0.99);
  });
  it('the small-sample correction widens the interval and raises coverage vs the raw percentile bootstrap', () => {
    expect(null29.widthTasks).toBeGreaterThan(null29.widthRaw);
    expect(null29.coverTasks).toBeGreaterThanOrEqual(null29.coverRaw);
  });
  it('two-stage resampling is conservative: wider than the cluster bootstrap', () => {
    expect(null29.widthBoth).toBeGreaterThan(null29.widthTasks);
    expect(null29.coverBoth).toBeGreaterThan(null29.coverRaw);
  });
  it('calls a winner under a true null at most ~5% of the time', () => {
    expect(null29.falseCall).toBeLessThan(0.09);
  });
  it('has real power for a clearly large effect', () => {
    const big = simulate({ T: 29, N: 5, shift: 1.5, reps: 80, B: 300 });
    expect(big.truth).toBeGreaterThan(0.2);
    expect(big.power).toBeGreaterThan(0.8);
  });

  it('near-deterministic agents (90% saturated tasks): the verdict stays conservative even where the interval cannot be trusted', () => {
    const r = simulate({ T: 29, N: 5, shift: 0, reps: 200, B: 300, world: VERY_SPARSE_WORLD });
    expect(r.allZero).toBeGreaterThan(0.05);          // the degenerate case really does occur
    expect(r.falseCall).toBeLessThan(0.05);           // and the better/worse verdict almost never fires under a true null
  });
});
