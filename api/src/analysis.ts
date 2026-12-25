/**
 * Turns raw trial rows into the numbers the UI shows. Pure (no DB): the controller loads rows, this computes.
 *
 * Rules that matter for validity:
 *   - Only status='done' trials are scored. 'error' trials (provider outage, grader outage, ...) are infrastructure
 *     failures, not agent failures: they are excluded from the AGENT success rate (and every other score) and reported next to every
 *     result so a reader can see if one config lost more trials than another (informative missingness would bias the comparison).
 *   - The END-TO-END success rate keeps them: passed / all finalized (done + error) trials. Pending, running and cancelled trials are in
 *     neither. Retries are attempts of one trial, never extra trials (successmetrics.ts).
 *   - A task enters a paired comparison only if BOTH configs have at least one scored trial on it.
 *   - Each task counts equally (macro average), regardless of how many trials survived.
 */
import { configSuccess, finalizedCells, SuccessMetrics } from './successmetrics';
import { configJudge, judgeDelta, judgeTaskRows, DIMENSION_DEFS, JudgeTrial } from './judgemetrics';
import { configToolUse, metricDelta, TOOL_METRICS, TOOL_METRIC_DEFS, ToolTrial, taskToolStats, isToolTrial } from './toolmetrics';
import { bootstrapDelta, bootstrapMean, bootstrapRatio, Cell, CI, mcnemarExact, mean, newcombeDiff, noiseReport, NoiseReport, quantile, signFlipP, Verdict, verdictFrom, zeroDifferenceBound } from './stats';

export interface TrialIn extends ToolTrial, JudgeTrial {
  task_id: string; config_hash: string; trial_index: number; status: string; outcome: string | null;
  passed: boolean | null; score: number | null; cost: number | null; judge_cost: number | null;
  latency: number | null; tokens: number | null; steps: number | null;
  attempts?: number | null; error_class?: string | null;
}
export interface TaskMeta { id: string; category: string; judge: boolean; difficulty?: string | null }
export interface ConfigMeta { hash: string; label: string; harness?: string; model?: string; settings?: unknown }
export interface AnalyzeOpts { iters?: number; seed?: number }

const nums = (xs: (number | null | undefined)[]): number[] => xs.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
const bin = (b: boolean | null): number => (b ? 1 : 0);

type Grid = Map<string, Map<string, TrialIn[]>>;   // config -> task -> done trials
function buildGrid(rows: TrialIn[]): Grid {
  const g: Grid = new Map();
  for (const r of rows) {
    if (r.status !== 'done') continue;
    if (!g.has(r.config_hash)) g.set(r.config_hash, new Map());
    const m = g.get(r.config_hash)!;
    if (!m.has(r.task_id)) m.set(r.task_id, []);
    m.get(r.task_id)!.push(r);
  }
  return g;
}

export function leaderboardEntry(cfg: ConfigMeta, rows: TrialIn[], grid: Grid, opts: AnalyzeOpts) {
  const mine = rows.filter((r) => r.config_hash === cfg.hash);
  const done = mine.filter((r) => r.status === 'done');
  const err = mine.filter((r) => r.status === 'error').length;
  const open = mine.filter((r) => r.status === 'pending' || r.status === 'running').length;
  const cells = grid.get(cfg.hash) ?? new Map<string, TrialIn[]>();
  const taskIds = [...cells.keys()];
  const passMeans = taskIds.map((t) => mean(cells.get(t)!.map((r) => bin(r.passed))));
  const scoreMeans = taskIds.map((t) => mean(nums(cells.get(t)!.map((r) => r.score))));
  const lat = nums(done.map((r) => r.latency)).sort((a, b) => a - b);
  const costTask = taskIds.map((t) => nums(cells.get(t)!.map((r) => r.cost)).reduce((s, x) => s + x, 0));
  const passTask = taskIds.map((t) => cells.get(t)!.reduce((s, r) => s + bin(r.passed), 0));
  const outcomes: Record<string, number> = {};
  for (const r of done) outcomes[r.outcome ?? 'unknown'] = (outcomes[r.outcome ?? 'unknown'] ?? 0) + 1;
  const mix = { always_pass: 0, always_fail: 0, mixed: 0 };
  for (const m of passMeans) { if (m === 1) mix.always_pass++; else if (m === 0) mix.always_fail++; else mix.mixed++; }
  const ci = (xs: number[]) => (xs.length ? bootstrapMean(xs, opts) : null);
  const success: SuccessMetrics = configSuccess(mine, opts);
  return {
    config_hash: cfg.hash, label: cfg.label, harness: cfg.harness, model: cfg.model, settings: cfg.settings,
    n_tasks: taskIds.length, n_done: done.length, n_passed: done.filter((r) => r.passed).length, n_error: err, n_open: open,
    // macro over tasks of (infrastructure failures / finalized trials); the pooled counts are in `success`
    infra_error_rate: success.infra.rate ?? 0,
    // conditional agent success: passed / scored trials per task, macro-averaged (infrastructure failures are not in the denominator)
    pass_rate: ci(passMeans), mean_score: ci(scoreMeans),
    // end-to-end system success: passed / finalized trials (exhausted infrastructure failures count as non-successes), macro-averaged
    system_pass_rate: success.system.ci,
    success,
    task_mix: mix, flaky_fraction: taskIds.length ? mix.mixed / taskIds.length : 0,
    outcomes,
    cost_per_trial: done.length ? mean(nums(done.map((r) => r.cost))) : null,
    cost_total: nums(done.map((r) => r.cost)).reduce((s, x) => s + x, 0),
    judge_cost_total: nums(done.map((r) => r.judge_cost)).reduce((s, x) => s + x, 0),
    cost_per_pass: taskIds.length ? bootstrapRatio(costTask, passTask, opts) : null,
    latency_s: lat.length ? { mean: mean(lat), p50: quantile(lat, 0.5), p95: quantile(lat, 0.95) } : null,
    tokens_per_trial: done.length ? mean(nums(done.map((r) => r.tokens))) : null,
    steps_per_trial: done.length ? mean(nums(done.map((r) => r.steps))) : null,
    tool_use: configToolUse(cells),     // trajectory quality of tool-use tasks; null when the experiment has none
    judge: configJudge(cells),          // per-dimension judge scores (macro over tasks); null when no task has an llm_judge grader
  };
}

interface PairSubset {
  n_tasks: number;
  /** tasks whose pass rate differs between the two configs: the only tasks that carry information about the difference */
  n_differing: number;
  warning?: string;
  pass: { a: number; b: number; delta: CI; p_signflip: number; mcnemar: { b_only: number; a_only: number; both_pass: number; both_fail: number; tied_excluded: number; p: number }; verdict: Verdict; noise: NoiseReport };
  score: { a: number; b: number; delta: CI; p_signflip: number };
}

function pairSubset(cells: { task: string; pa: number[]; pb: number[]; sa: number[]; sb: number[] }[], opts: AnalyzeOpts): PairSubset | null {
  if (!cells.length) return null;
  const passCells: Cell[] = cells.map((c) => ({ a: c.pa, b: c.pb }));
  const scoreCells: Cell[] = cells.map((c) => ({ a: c.sa.length ? c.sa : c.pa, b: c.sb.length ? c.sb : c.pb }));
  const dPass = passCells.map((c) => mean(c.b) - mean(c.a));
  const dScore = scoreCells.map((c) => mean(c.b) - mean(c.a));
  const ci = bootstrapDelta(passCells, opts);
  const p = signFlipP(dPass, opts);
  let bOnly = 0, aOnly = 0, bothPass = 0, bothFail = 0, tied = 0;
  for (const c of passCells) {
    const ra = mean(c.a), rb = mean(c.b);
    if (ra === 0.5 || rb === 0.5) { tied++; continue; }
    const pa = ra > 0.5, pb = rb > 0.5;
    if (pa && pb) bothPass++; else if (!pa && !pb) bothFail++; else if (pb) bOnly++; else aOnly++;
  }
  const nDiff = dPass.filter((x) => Math.abs(x) > 1e-12).length;
  const warnings: string[] = [];
  if (cells.length < 10) warnings.push(`only ${cells.length} tasks: intervals are unreliable below ~10 tasks`);
  if (nDiff === 0) warnings.push(`no task differs between these configs, so there is nothing to estimate an effect from. The interval shown is the exact bound: with 95% confidence at most ~${Math.round(zeroDifferenceBound(cells.length) * 100)}% of tasks could differ. This is not evidence of equivalence.`);
  else if (nDiff < 6) warnings.push(`only ${nDiff} of ${cells.length} tasks differ. An interval built from so few informative tasks is unreliable (simulation: ~82% coverage instead of 95%); rely on the exact tests and the per-task table.`);
  return {
    n_tasks: cells.length,
    n_differing: nDiff,
    ...(warnings.length ? { warning: warnings.join(' ') } : {}),
    pass: {
      a: mean(passCells.map((c) => mean(c.a))), b: mean(passCells.map((c) => mean(c.b))), delta: ci, p_signflip: p,
      mcnemar: { b_only: bOnly, a_only: aOnly, both_pass: bothPass, both_fail: bothFail, tied_excluded: tied, p: mcnemarExact(bOnly, aOnly) },
      verdict: verdictFrom(ci, p), noise: noiseReport(passCells, true),
    },
    score: { a: mean(scoreCells.map((c) => mean(c.a))), b: mean(scoreCells.map((c) => mean(c.b))), delta: bootstrapDelta(scoreCells, opts), p_signflip: signFlipP(dScore, opts) },
  };
}

function resourceDelta(tasksIds: string[], gA: Map<string, TrialIn[]>, gB: Map<string, TrialIn[]>, pick: (r: TrialIn) => number | null, opts: AnalyzeOpts) {
  const cells: Cell[] = [];
  for (const t of tasksIds) {
    const a = nums(gA.get(t)!.map(pick)), b = nums(gB.get(t)!.map(pick));
    if (a.length && b.length) cells.push({ a, b });
  }
  if (!cells.length) return null;
  return { a: mean(cells.map((c) => mean(c.a))), b: mean(cells.map((c) => mean(c.b))), delta: bootstrapDelta(cells, opts), n_tasks: cells.length };
}

export function compare(baseline: ConfigMeta, candidate: ConfigMeta, grid: Grid, tasks: Map<string, TaskMeta>, opts: AnalyzeOpts, finals: Map<string, Map<string, number[]>> = new Map()) {
  const gA = grid.get(baseline.hash) ?? new Map<string, TrialIn[]>();
  const gB = grid.get(candidate.hash) ?? new Map<string, TrialIn[]>();
  const paired = [...gA.keys()].filter((t) => gB.has(t)).sort();
  const excluded = [...new Set([...gA.keys(), ...gB.keys()])].filter((t) => !(gA.has(t) && gB.has(t))).sort();
  const meta = (t: string): TaskMeta => tasks.get(t) ?? { id: t, category: 'unknown', judge: false };
  const mk = (t: string) => {
    const A = gA.get(t)!, B = gB.get(t)!;
    return { task: t, pa: A.map((r) => bin(r.passed)), pb: B.map((r) => bin(r.passed)), sa: nums(A.map((r) => r.score)), sb: nums(B.map((r) => r.score)) };
  };
  const all = paired.map(mk);
  const subsets = {
    all: pairSubset(all, opts),
    deterministic: pairSubset(all.filter((c) => !meta(c.task).judge), opts),
    judge: pairSubset(all.filter((c) => meta(c.task).judge), opts),
  };
  const perTask = all.map((c) => {
    const xa = c.pa.reduce((s, x) => s + x, 0), xb = c.pb.reduce((s, x) => s + x, 0);
    const d = newcombeDiff(xa, c.pa.length, xb, c.pb.length);
    const verdict = d.lo > 0 ? 'better' : d.hi < 0 ? 'worse' : xa / c.pa.length === xb / c.pb.length ? 'same' : 'unclear';
    const m = meta(c.task);
    return {
      task_id: c.task, category: m.category, judge: m.judge, difficulty: m.difficulty ?? null,
      a: { n: c.pa.length, passes: xa, rate: xa / c.pa.length }, b: { n: c.pb.length, passes: xb, rate: xb / c.pb.length },
      delta: d.est, ci: [d.lo, d.hi] as [number, number], verdict,
      score_delta: c.sa.length && c.sb.length ? mean(c.sb) - mean(c.sa) : null,
      cost_a: mean(nums(gA.get(c.task)!.map((r) => r.cost))), cost_b: mean(nums(gB.get(c.task)!.map((r) => r.cost))),
    };
  }).sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta) || x.task_id.localeCompare(y.task_id));
  const cats = [...new Set(all.map((c) => meta(c.task).category))].sort();
  const byCategory = cats.map((cat) => {
    const cs = all.filter((c) => meta(c.task).category === cat);
    const cells: Cell[] = cs.map((c) => ({ a: c.pa, b: c.pb }));
    return { category: cat, n_tasks: cs.length, a: mean(cells.map((c) => mean(c.a))), b: mean(cells.map((c) => mean(c.b))), delta: bootstrapDelta(cells, { ...opts, iters: Math.min(opts.iters ?? 10000, 4000) }) };
  });
  const cheap = { ...opts, iters: Math.min(opts.iters ?? 10000, 4000) };
  // End-to-end success, paired the same way as agent success (same CI, sign-flip and McNemar), on the tasks where both configs have at
  // least one FINALIZED trial. An exhausted infrastructure failure is a 0 here, so losing trials to outages costs the config.
  const fA = finals.get(baseline.hash) ?? new Map<string, number[]>(), fB = finals.get(candidate.hash) ?? new Map<string, number[]>();
  const sysTasks = [...fA.keys()].filter((t) => fB.has(t)).sort();
  const sys = pairSubset(sysTasks.map((t) => ({ task: t, pa: fA.get(t)!, pb: fB.get(t)!, sa: [], sb: [] })), opts);
  const toolDelta = (k: Parameters<typeof metricDelta>[2]) => metricDelta(gA, gB, k, opts);
  const hasTools = [...gA.values(), ...gB.values()].some((ts) => ts.some(isToolTrial));
  return {
    baseline: { hash: baseline.hash, label: baseline.label }, candidate: { hash: candidate.hash, label: candidate.label },
    n_tasks_paired: paired.length, tasks_excluded: excluded,
    subsets, per_task: perTask, by_category: byCategory,
    system: sys ? { n_tasks: sys.n_tasks, n_differing: sys.n_differing, ...(sys.warning ? { warning: sys.warning } : {}), ...sys.pass } : null,
    tool_use: hasTools ? Object.fromEntries([...TOOL_METRICS, 'outcome_pass_rate', 'trajectory_pass_rate'].map((k) => [k, toolDelta(k as never)])) : null,
    judge: judgeDelta(gA, gB),
    resources: {
      cost_usd: resourceDelta(paired, gA, gB, (r) => r.cost, cheap),
      latency_s: resourceDelta(paired, gA, gB, (r) => r.latency, cheap),
      tokens: resourceDelta(paired, gA, gB, (r) => r.tokens, cheap),
      steps: resourceDelta(paired, gA, gB, (r) => r.steps, cheap),
    },
  };
}

export function analyze(rows: TrialIn[], tasks: TaskMeta[], configs: ConfigMeta[], baselineHash: string | undefined, opts: AnalyzeOpts = {}) {
  const o = { iters: 10000, seed: 1234, ...opts };
  const grid = buildGrid(rows);
  const finals = new Map(configs.map((c) => [c.hash, finalizedCells(rows.filter((r) => r.config_hash === c.hash))]));
  const tmap = new Map(tasks.map((t) => [t.id, t]));
  const base = configs.find((c) => c.hash === baselineHash) ?? configs.find((c) => /base/i.test(c.label)) ?? configs[0];
  const toolTasks = toolTaskRows(grid, configs);
  const judgeTasks = judgeTaskRows(grid, configs.map((c) => c.hash));
  return {
    method: {
      ci: '95% expanded-percentile cluster bootstrap over tasks (paired)', bootstrap_iters: o.iters, seed: o.seed,
      paired_test: 'sign-flip randomization test on per-task deltas (exact when <=16 tasks differ)',
      secondary_test: 'exact McNemar on per-task majority outcomes',
      verdict_rule: "'better'/'worse' only if the CI excludes 0 AND the paired test rejects at 5%; one without the other is 'borderline'",
      scoring: "only status='done' trials are scored; infrastructure errors are excluded from agent success and reported",
      success_rates: 'agent success = passed / scored trials; end-to-end system success = passed / finalized trials (scored + exhausted infrastructure failures); infrastructure failure rate = infrastructure failures / finalized trials. Per task first, then the macro average over tasks. Pending, running and cancelled trials are in none of them; retried attempts are not extra trials.',
    },
    baseline: base ? { hash: base.hash, label: base.label } : null,
    leaderboard: configs.map((c) => leaderboardEntry(c, rows, grid, o)),
    tool_use: toolTasks.length ? { metrics: TOOL_METRIC_DEFS, tasks: toolTasks } : null,
    judge: judgeTasks.length ? { dimensions: DIMENSION_DEFS, tasks: judgeTasks } : null,
    comparisons: base ? configs.filter((c) => c.hash !== base.hash).map((c) => compare(base, c, grid, tmap, o, finals)) : [],
  };
}

/** Task level: one row per tool-use task, with every config's pooled metrics next to each other. */
function toolTaskRows(grid: Grid, configs: ConfigMeta[]) {
  const ids = new Set<string>();
  for (const m of grid.values()) for (const [t, ts] of m) if (ts.some(isToolTrial)) ids.add(t);
  return [...ids].sort().map((task_id) => ({
    task_id,
    per_config: configs.map((c) => {
      const ts = (grid.get(c.hash)?.get(task_id) ?? []).filter(isToolTrial);
      return { config_hash: c.hash, ...(ts.length ? taskToolStats(ts) : { n_trials: 0, outcome_pass_rate: null, trajectory_pass_rate: null, metrics: null }) };
    }),
  }));
}
