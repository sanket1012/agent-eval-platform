/**
 * Simulation harness for the stats engine. Ground truth is known by construction, so we can *measure* whether a
 * 95% interval covers the truth 95% of the time and how often the verdict fires when there is no real difference.
 *
 * World: task difficulty varies a lot (logit-normal), config B shifts every task's logit by `shift` plus a
 * task-specific interaction (some tasks benefit more than others), and each trial is a Bernoulli draw.
 * The estimand is the *population* difference: what we would see averaging over all tasks like these.
 */
import { bootstrapDelta, Cell, mean, mulberry32, signFlipP, tQuantile, variance, verdictFrom } from '../src/stats';



const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
function gauss(rng: () => number): number {
  const u = Math.max(rng(), 1e-12), v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** satFrac: share of tasks that are saturated (both configs pass, or both fail, almost every time). Real agent benchmarks
 *  look like this: most tasks are trivially solved or hopeless, and the effect lives on a minority of tasks. */
export interface World { mu: number; sdTask: number; sdInteraction: number; satFrac?: number; satP?: number }
export const DEFAULT_WORLD: World = { mu: 0.5, sdTask: 1.8, sdInteraction: 0.6 };
/** Nearly deterministic agents (temperature 0): 90% of tasks saturated with p=0.999, so many experiments see NO difference at all. */
export const VERY_SPARSE_WORLD: World = { mu: 0.5, sdTask: 1.8, sdInteraction: 0.6, satFrac: 0.9, satP: 0.999 };
export const SPARSE_WORLD: World = { mu: 0.5, sdTask: 1.8, sdInteraction: 0.6, satFrac: 0.7, satP: 0.98 };

const truthCache = new Map<string, number>();
export function truth(w: World, shift: number): number {
  const key = JSON.stringify([w, shift]);
  const hit = truthCache.get(key);
  if (hit !== undefined) return hit;
  const rng = mulberry32(99);
  let s = 0; const M = 400000;
  for (let i = 0; i < M; i++) { const x = w.mu + w.sdTask * gauss(rng); s += sigmoid(x + shift + w.sdInteraction * gauss(rng)) - sigmoid(x); }
  const v = (s / M) * (1 - (w.satFrac ?? 0));
  truthCache.set(key, v);
  return v;
}

export function drawExperiment(rng: () => number, w: World, T: number, N: number, shift: number): Cell[] {
  return Array.from({ length: T }, () => {
    if (w.satFrac && rng() < w.satFrac) {
      const p = rng() < 0.5 ? w.satP! : 1 - w.satP!;
      return { a: Array.from({ length: N }, () => +(rng() < p)), b: Array.from({ length: N }, () => +(rng() < p)) };
    }
    const x = w.mu + w.sdTask * gauss(rng);
    const pa = sigmoid(x), pb = sigmoid(x + shift + w.sdInteraction * gauss(rng));
    return { a: Array.from({ length: N }, () => +(rng() < pa)), b: Array.from({ length: N }, () => +(rng() < pb)) };
  });
}

export interface SimResult { allZero: number; coverRaw: number; widthRaw: number; coverT: number; widthT: number; T: number; N: number; shift: number; truth: number; coverTasks: number; coverBoth: number; widthTasks: number; widthBoth: number; falseCall: number; falseCallAny: number; power: number }

export function simulate(o: { T: number; N: number; shift: number; reps: number; B: number; seed?: number; world?: World }): SimResult {
  const w = o.world ?? DEFAULT_WORLD;
  const tr = truth(w, o.shift);
  const rng = mulberry32(o.seed ?? 2024);
  let az = 0, cr = 0, wr = 0, ctt = 0, wtt = 0, ct = 0, cb = 0, wt = 0, wb = 0, fc = 0, fca = 0, pw = 0;
  for (let r = 0; r < o.reps; r++) {
    const cells = drawExperiment(rng, w, o.T, o.N, o.shift);
    const a = bootstrapDelta(cells, { iters: o.B, seed: r + 1, mode: 'tasks' });
    const raw = bootstrapDelta(cells, { iters: o.B, seed: r + 1, mode: 'tasks', expand: false });
    if (raw.lo <= tr && tr <= raw.hi) cr++;
    wr += raw.hi - raw.lo;
    const b = bootstrapDelta(cells, { iters: o.B, seed: r + 1, mode: 'both', expand: false });
    const d = cells.map((c) => mean(c.b) - mean(c.a));
    if (d.every((x) => Math.abs(x) < 1e-12)) az++;
    const half = tQuantile(0.975, o.T - 1) * Math.sqrt(variance(d) / o.T);
    if (Math.abs(mean(d) - tr) <= half) ctt++;
    wtt += 2 * half;
    if (a.lo <= tr && tr <= a.hi) ct++;
    if (b.lo <= tr && tr <= b.hi) cb++;
    wt += a.hi - a.lo; wb += b.hi - b.lo;
    const p = signFlipP(cells.map((c) => c.b.reduce((s, x) => s + x, 0) / c.b.length - c.a.reduce((s, x) => s + x, 0) / c.a.length), { seed: r + 1, mc: 4000 });
    const v = verdictFrom(a, p);
    if (v === 'better' || v === 'worse') fc++;
    if (v !== 'within_noise') fca++;
    if (v === 'better') pw++;
  }
  const n = o.reps;
  return { allZero: az / n, coverRaw: cr / n, widthRaw: wr / n, coverT: ctt / n, widthT: wtt / n, T: o.T, N: o.N, shift: o.shift, truth: tr, coverTasks: ct / n, coverBoth: cb / n, widthTasks: wt / n, widthBoth: wb / n, falseCall: fc / n, falseCallAny: fca / n, power: pw / n };
}
