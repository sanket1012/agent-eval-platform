/**
 * Judge quality by dimension. Pure (no DB), like toolmetrics.ts. Definitions are in the README ("LLM judge: dimensions").
 *
 *   trial, dimension:   score = passed applicable criteria / applicable criteria      (N/A criteria are not in either number)
 *   task, dimension:    the same ratio pooled over the task's trials (only trials where the dimension applied)
 *   config, dimension:  macro average over the tasks the dimension was evaluated on: every task counts once
 *
 * A dimension nobody evaluated is null ("N/A"), never 0. Dimensions are kept apart from each other and from the task pass rate;
 * there is deliberately no combined response-quality score.
 */
import { JUDGE_DIMENSIONS, JudgeDimension } from './judgeschema';
import { mean } from './stats';

export interface JudgeCrit { d: string; v: string }
export interface JudgeTrial { status?: string; judge_crit?: JudgeCrit[] | null }

export const DIMENSION_DEFS: Record<JudgeDimension, { label: string; means: string }> = {
  factual_correctness: { label: 'Factual correctness', means: 'facts, numbers and conclusions are right according to the reference material' },
  completeness: { label: 'Completeness', means: 'everything the task required is present' },
  relevance: { label: 'Relevance', means: 'the answer addresses the task without off-topic material' },
  groundedness: { label: 'Groundedness', means: 'claims are supported by reference files, tool responses or reference data' },
  custom: { label: 'Custom', means: 'task-specific criteria, and every criterion written before dimensions existed' },
};

export interface Counts { passed: number; applicable: number; not_applicable: number }
const blank = (): Counts => ({ passed: 0, applicable: 0, not_applicable: 0 });
const dimOf = (d: string): JudgeDimension => ((JUDGE_DIMENSIONS as readonly string[]).includes(d) ? (d as JudgeDimension) : 'custom');

/** One trial's counts per dimension; {} when the trial had no judge criteria. */
export function trialCounts(crit: JudgeCrit[] | null | undefined): Partial<Record<JudgeDimension, Counts>> {
  const out: Partial<Record<JudgeDimension, Counts>> = {};
  for (const c of crit ?? []) {
    const k = dimOf(c.d);
    const x = (out[k] ??= blank());
    if (c.v === 'not_applicable') x.not_applicable++;
    else { x.applicable++; if (c.v === 'pass') x.passed++; }
  }
  return out;
}

/** A task's pooled counts for each dimension over its (scored) trials. */
export function taskCounts(trials: JudgeTrial[]): Partial<Record<JudgeDimension, Counts & { n_trials: number }>> {
  const out: Partial<Record<JudgeDimension, Counts & { n_trials: number }>> = {};
  for (const t of trials) {
    for (const [k, c] of Object.entries(trialCounts(t.judge_crit)) as [JudgeDimension, Counts][]) {
      const x = (out[k] ??= { ...blank(), n_trials: 0 });
      x.passed += c.passed; x.applicable += c.applicable; x.not_applicable += c.not_applicable;
      if (c.applicable > 0) x.n_trials++;
    }
  }
  return out;
}
const score = (c?: Counts) => (c && c.applicable > 0 ? c.passed / c.applicable : null);

export interface DimensionAgg {
  /** tasks this dimension was evaluated on (at least one applicable criterion) */
  n_tasks: number;
  /** all tasks the config has scored trials for: the denominator of coverage */
  n_tasks_total: number;
  coverage: number | null;
  /** macro average of the task scores; null = not applicable (nothing evaluated) */
  score: number | null;
  n_trials: number;
  n_criteria: number;
  n_not_applicable: number;
}
export interface ConfigJudge { n_judge_tasks: number; dimensions: Record<JudgeDimension, DimensionAgg> }

/** cells: task id -> that config's scored trials. null when no trial had any judge criterion (the experiment has no judge tasks). */
export function configJudge(cells: Map<string, JudgeTrial[]>): ConfigJudge | null {
  const perTask = [...cells.entries()].map(([task, ts]) => ({ task, c: taskCounts(ts) }));
  const judged = perTask.filter((t) => Object.keys(t.c).length > 0);
  if (!judged.length) return null;
  const dimensions = {} as Record<JudgeDimension, DimensionAgg>;
  for (const k of JUDGE_DIMENSIONS) {
    const evaluated = judged.filter((t) => (t.c[k]?.applicable ?? 0) > 0);
    dimensions[k] = {
      n_tasks: evaluated.length, n_tasks_total: cells.size, coverage: cells.size ? evaluated.length / cells.size : null,
      score: evaluated.length ? mean(evaluated.map((t) => score(t.c[k])!)) : null,
      n_trials: evaluated.reduce((s, t) => s + t.c[k]!.n_trials, 0),
      n_criteria: evaluated.reduce((s, t) => s + t.c[k]!.applicable, 0),
      n_not_applicable: judged.reduce((s, t) => s + (t.c[k]?.not_applicable ?? 0), 0),
    };
  }
  return { n_judge_tasks: judged.length, dimensions };
}

/** Task level: one row per task that has judge criteria, every config side by side. */
export function judgeTaskRows(grid: Map<string, Map<string, JudgeTrial[]>>, configHashes: string[]) {
  const ids = new Set<string>();
  for (const m of grid.values()) for (const [t, ts] of m) if (ts.some((x) => (x.judge_crit ?? []).length)) ids.add(t);
  return [...ids].sort().map((task_id) => ({
    task_id,
    per_config: configHashes.map((config_hash) => {
      const ts = grid.get(config_hash)?.get(task_id) ?? [];
      const c = taskCounts(ts);
      return {
        config_hash, n_trials: ts.length,
        dimensions: Object.fromEntries(JUDGE_DIMENSIONS.map((k) => [k, c[k] ? { passed: c[k]!.passed, applicable: c[k]!.applicable, not_applicable: c[k]!.not_applicable, score: score(c[k]) } : null])),
      };
    }),
  }));
}

export interface DimensionDelta { a: number; b: number; delta: number; n_tasks: number }
/** Candidate minus baseline on the tasks where BOTH had the dimension evaluated. Descriptive: no interval, since few tasks carry a dimension. */
export function judgeDelta(gA: Map<string, JudgeTrial[]>, gB: Map<string, JudgeTrial[]>): Record<JudgeDimension, DimensionDelta | null> | null {
  const out = {} as Record<JudgeDimension, DimensionDelta | null>;
  let any = false;
  for (const k of JUDGE_DIMENSIONS) {
    const pairs: [number, number][] = [];
    for (const [task, ta] of gA) {
      const tb = gB.get(task);
      if (!tb) continue;
      const a = score(taskCounts(ta)[k]), b = score(taskCounts(tb)[k]);
      if (a !== null && b !== null) pairs.push([a, b]);
    }
    if (pairs.length) { any = true; const a = mean(pairs.map((p) => p[0])), b = mean(pairs.map((p) => p[1])); out[k] = { a, b, delta: b - a, n_tasks: pairs.length }; } else out[k] = null;
  }
  return any ? out : null;
}
