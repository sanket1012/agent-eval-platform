/**
 * Trajectory metrics for tasks graded by `tool_trace` (computed per trial by worker/evalworker/graders/tool_trace.py), aggregated here.
 * Pure functions, no I/O. See docs/tool-metrics.md for the definitions and every denominator.
 *
 * Levels:
 *   trial   {num, den} per metric, or null when the metric does not apply to the task.  Ratio = num/den, N/A when den = 0.
 *   task    num and den summed over the task's scored trials (pooled), so a trial with many calls weighs more than one with few.
 *   config  macro average over tasks of the task ratio (each task counts once; tasks where the ratio is N/A are left out and counted
 *           in n_tasks), next to the pooled totals and the mean count per trial.
 * Outcome correctness, trajectory quality and operational efficiency are reported side by side and never combined.
 */
import { bootstrapDelta, CI, mean } from './stats';

export const TOOL_METRICS = ['selection_precision', 'selection_recall', 'argument_accuracy', 'sequence_compliance', 'unnecessary_calls', 'forbidden_calls', 'invalid_calls'] as const;
export type ToolMetricKey = (typeof TOOL_METRICS)[number];
export interface Ratio { num: number; den: number }
export type TrialToolMetrics = { trajectory: string; n_calls: number } & Record<ToolMetricKey, Ratio | null>;

export const TOOL_METRIC_DEFS: Record<ToolMetricKey, { label: string; better: 'higher' | 'lower'; count: boolean; denominator: string }> = {
  selection_precision: { label: 'Tool selection precision', better: 'higher', count: false, denominator: 'distinct tools called' },
  selection_recall: { label: 'Tool selection recall', better: 'higher', count: false, denominator: 'distinct tools the matched trajectory expects' },
  argument_accuracy: { label: 'Argument accuracy', better: 'higher', count: false, denominator: 'argument-constrained expected steps whose tool was called' },
  sequence_compliance: { label: 'Sequence compliance', better: 'higher', count: false, denominator: 'expected steps (ordered trajectories with 2+ steps only)' },
  unnecessary_calls: { label: 'Unnecessary calls', better: 'lower', count: true, denominator: 'all tool calls' },
  forbidden_calls: { label: 'Forbidden calls', better: 'lower', count: true, denominator: 'all tool calls (tasks with a forbid list only)' },
  invalid_calls: { label: 'Invalid calls', better: 'lower', count: true, denominator: 'all tool calls' },
};

/** What analysis needs from a trial. All optional: trials graded before these metrics existed simply have none. */
export interface ToolTrial {
  tool?: TrialToolMetrics | null;
  outcome_passed?: boolean | null;       // every required grader other than tool_trace passed (null: the task has no other grader)
  trajectory_passed?: boolean | null;    // the tool_trace grader's own verdict (null: the task has no tool_trace grader)
}
/** A trial counts as a tool-use trial when its task has a tool_trace grader. */
export const isToolTrial = (t: ToolTrial): boolean => t.trajectory_passed != null;

export interface TaskMetric { num: number; den: number; n_trials: number; rate: number | null; mean_per_trial: number | null }
export interface TaskToolStats { n_trials: number; outcome_pass_rate: number | null; trajectory_pass_rate: number | null; metrics: Record<ToolMetricKey, TaskMetric | null> }

const rateOf = (xs: (boolean | null | undefined)[]): number | null => {
  const v = xs.filter((x): x is boolean => typeof x === 'boolean');
  return v.length ? v.filter(Boolean).length / v.length : null;
};

export function taskToolStats(trials: ToolTrial[]): TaskToolStats {
  const metrics = {} as Record<ToolMetricKey, TaskMetric | null>;
  for (const k of TOOL_METRICS) {
    const have = trials.map((t) => t.tool?.[k]).filter((r): r is Ratio => !!r);
    if (!have.length) { metrics[k] = null; continue; }          // not applicable (or no data) for this task
    const num = have.reduce((s, r) => s + r.num, 0), den = have.reduce((s, r) => s + r.den, 0);
    metrics[k] = { num, den, n_trials: have.length, rate: den > 0 ? num / den : null, mean_per_trial: num / have.length };
  }
  return { n_trials: trials.length, outcome_pass_rate: rateOf(trials.map((t) => t.outcome_passed)), trajectory_pass_rate: rateOf(trials.map((t) => t.trajectory_passed)), metrics };
}

export interface ConfigMetric { n_tasks: number; rate: number | null; num: number; den: number; mean_per_trial: number | null }
export interface ConfigToolUse { n_tasks: number; n_trials: number; outcome_pass_rate: number | null; trajectory_pass_rate: number | null; metrics: Record<ToolMetricKey, ConfigMetric | null> }

const macro = (xs: (number | null)[]): number | null => { const v = xs.filter((x): x is number => x != null); return v.length ? mean(v) : null; };

/** `byTask`: this config's scored trials per task. Returns null when no task has a tool_trace grader. */
export function configToolUse(byTask: Map<string, ToolTrial[]>): ConfigToolUse | null {
  const tasks = [...byTask.entries()].map(([id, ts]) => [id, ts.filter(isToolTrial)] as const).filter(([, ts]) => ts.length);
  if (!tasks.length) return null;
  const stats = tasks.map(([, ts]) => taskToolStats(ts));
  const metrics = {} as Record<ToolMetricKey, ConfigMetric | null>;
  for (const k of TOOL_METRICS) {
    const ms = stats.map((s) => s.metrics[k]).filter((m): m is TaskMetric => !!m);
    if (!ms.length) { metrics[k] = null; continue; }
    const rates = ms.map((m) => m.rate).filter((r): r is number => r != null);
    metrics[k] = { n_tasks: rates.length, rate: rates.length ? mean(rates) : null, num: ms.reduce((s, m) => s + m.num, 0), den: ms.reduce((s, m) => s + m.den, 0),
      mean_per_trial: ms.reduce((s, m) => s + m.num, 0) / ms.reduce((s, m) => s + m.n_trials, 0) };
  }
  return { n_tasks: tasks.length, n_trials: stats.reduce((s, x) => s + x.n_trials, 0), outcome_pass_rate: macro(stats.map((s) => s.outcome_pass_rate)),
    trajectory_pass_rate: macro(stats.map((s) => s.trajectory_pass_rate)), metrics };
}

export interface MetricDelta { n_tasks: number; a: number; b: number; delta: number; ci: CI | null; warning?: string }

/**
 * Paired change (b - a) of one metric over the tasks where BOTH configs have a defined ratio. Descriptive: no p-value or verdict,
 * because a handful of tool tasks cannot carry one. The interval is shown only from 5 paired tasks and only when some task differs.
 */
export function metricDelta(a: Map<string, ToolTrial[]>, b: Map<string, ToolTrial[]>, key: ToolMetricKey | 'outcome_pass_rate' | 'trajectory_pass_rate', opts: { iters?: number; seed?: number } = {}): MetricDelta | null {
  const val = (ts: ToolTrial[]): number | null => {
    const s = taskToolStats(ts.filter(isToolTrial));
    return key === 'outcome_pass_rate' || key === 'trajectory_pass_rate' ? s[key] : (s.metrics[key]?.rate ?? null);
  };
  const cells: { a: number[]; b: number[] }[] = [];
  for (const [t, ta] of a) {
    const tb = b.get(t);
    if (!tb || !ta.some(isToolTrial) || !tb.some(isToolTrial)) continue;
    const x = val(ta), y = val(tb);
    if (x != null && y != null) cells.push({ a: [x], b: [y] });
  }
  if (!cells.length) return null;
  const ma = mean(cells.map((c) => c.a[0])), mb = mean(cells.map((c) => c.b[0]));
  const differs = cells.some((c) => Math.abs(c.b[0] - c.a[0]) > 1e-12);
  const ci = cells.length >= 5 && differs ? bootstrapDelta(cells, { ...opts, iters: Math.min(opts.iters ?? 10000, 4000) }) : null;
  return { n_tasks: cells.length, a: ma, b: mb, delta: mb - ma, ci,
    ...(cells.length < 10 ? { warning: `only ${cells.length} tool task(s) are paired: read this as a description, not as evidence` } : {}) };
}
