import { analyze, ConfigMeta, TaskMeta, TrialIn } from '../src/analysis';
import { configToolUse, metricDelta, taskToolStats, TOOL_METRICS, ToolTrial, TrialToolMetrics } from '../src/toolmetrics';

const r = (num: number, den: number) => ({ num, den });
/** a trial's metrics; anything not given is N/A-by-denominator (0/0) except the ones passed as null (not applicable) */
function tm(over: Partial<Record<(typeof TOOL_METRICS)[number], { num: number; den: number } | null>> = {}): TrialToolMetrics {
  const base = Object.fromEntries(TOOL_METRICS.map((k) => [k, r(0, 0)])) as Record<(typeof TOOL_METRICS)[number], { num: number; den: number } | null>;
  return { trajectory: 't', n_calls: 3, ...base, ...over } as TrialToolMetrics;
}
const tt = (tool: TrialToolMetrics | null, trajectory_passed = true, outcome_passed: boolean | null = true): ToolTrial => ({ tool, trajectory_passed, outcome_passed });

describe('task level (pooled over trials)', () => {
  it('sums numerators and denominators, so a trial with more calls weighs more', () => {
    const s = taskToolStats([tt(tm({ unnecessary_calls: r(1, 2) })), tt(tm({ unnecessary_calls: r(0, 6) }))]);
    expect(s.metrics.unnecessary_calls).toMatchObject({ num: 1, den: 8, rate: 1 / 8, mean_per_trial: 0.5, n_trials: 2 });
  });
  it('keeps "not applicable" (null) apart from "no denominator" (den 0)', () => {
    const s = taskToolStats([tt(tm({ forbidden_calls: null, sequence_compliance: r(0, 0) }))]);
    expect(s.metrics.forbidden_calls).toBeNull();                              // the task forbids nothing
    expect(s.metrics.sequence_compliance).toMatchObject({ den: 0, rate: null }); // applicable, but nothing to divide by
  });
  it('reports outcome correctness and trajectory quality as two separate rates', () => {
    const s = taskToolStats([tt(tm(), true, false), tt(tm(), false, true), tt(tm(), true, true), tt(tm(), true, true)]);
    expect(s.outcome_pass_rate).toBe(0.75);
    expect(s.trajectory_pass_rate).toBe(0.75);
    expect(taskToolStats([tt(tm(), true, null)]).outcome_pass_rate).toBeNull();   // no outcome grader: N/A, not 0
  });
  it('treats trials graded before the metrics existed as having none', () => {
    expect(taskToolStats([tt(null)]).metrics.selection_recall).toBeNull();
  });
});

describe('config level (macro over tasks)', () => {
  it('averages task ratios with each task counting once, and skips tasks where the ratio is N/A', () => {
    const m = new Map<string, ToolTrial[]>([
      ['t1', [tt(tm({ selection_precision: r(1, 1) }))]],
      ['t2', [tt(tm({ selection_precision: r(1, 2) })), tt(tm({ selection_precision: r(1, 2) })), tt(tm({ selection_precision: r(0, 0) }))]],   // pooled 2/4
      ['t3', [tt(tm({ selection_precision: r(0, 0) }))]],                                                                                       // N/A: left out
      ['plain', [{ passed: true } as ToolTrial]],                                                                                               // no tool_trace grader: not a tool task
    ]);
    const u = configToolUse(m)!;
    expect(u.n_tasks).toBe(3);
    expect(u.metrics.selection_precision).toMatchObject({ n_tasks: 2, rate: 0.75, num: 3, den: 5 });
  });
  it('is null when the experiment has no tool-use task', () => {
    expect(configToolUse(new Map([['plain', [{ passed: true } as ToolTrial]]]))).toBeNull();
  });
});

describe('paired comparison', () => {
  const side = (rates: (number | null)[]) => new Map<string, ToolTrial[]>(rates.map((x, i) => [`t${i}`, [tt(tm({ selection_recall: x == null ? r(0, 0) : r(Math.round(x * 10), 10) }))]]));
  it('pairs only tasks where both configs have a defined ratio', () => {
    const d = metricDelta(side([1, 0.5, null]), side([1, 1, 0.5]), 'selection_recall')!;
    expect(d.n_tasks).toBe(2);
    expect(d.delta).toBeCloseTo(0.25, 12);
    expect(d.ci).toBeNull();                      // too few tasks for an interval
    expect(d.warning).toMatch(/only 2 tool task/);
  });
  it('gives an interval from 5 paired tasks when something differs, and none when nothing does', () => {
    const a = side([0.2, 0.4, 0.5, 0.6, 0.8, 0.9]), b = side([0.5, 0.7, 0.9, 0.8, 1, 1]);
    const d = metricDelta(a, b, 'selection_recall', { iters: 2000, seed: 1 })!;
    expect(d.ci!.lo).toBeLessThan(d.delta); expect(d.ci!.hi).toBeGreaterThan(d.delta);
    expect(metricDelta(a, a, 'selection_recall')!.ci).toBeNull();
  });
  it('returns null when no task can be paired', () => {
    expect(metricDelta(side([null]), side([1]), 'selection_recall')).toBeNull();
  });
});

describe('analyze: tool use is reported next to, not inside, the pass rate', () => {
  const A: ConfigMeta = { hash: 'A', label: 'a' }, B: ConfigMeta = { hash: 'B', label: 'b' };
  const trial = (task: string, cfg: string, i: number, extra: Partial<TrialIn> = {}): TrialIn => ({ task_id: task, config_hash: cfg, trial_index: i, status: 'done', outcome: 'completed',
    passed: true, score: 1, cost: 0.01, judge_cost: 0, latency: 5, tokens: 100, steps: 2, ...extra });
  const rows: TrialIn[] = [
    ...[0, 1].map((i) => trial('tool1', 'A', i, { tool: tm({ selection_recall: r(3, 3), unnecessary_calls: r(0, 3) }), trajectory_passed: true, outcome_passed: true })),
    ...[0, 1].map((i) => trial('tool1', 'B', i, { passed: false, tool: tm({ selection_recall: r(1, 3), unnecessary_calls: r(2, 4) }), trajectory_passed: false, outcome_passed: true })),
    ...[0, 1].map((i) => trial('plain', 'A', i)), ...[0, 1].map((i) => trial('plain', 'B', i)),
  ];
  const tasks: TaskMeta[] = [{ id: 'tool1', category: 'tool-use', judge: false }, { id: 'plain', category: 'code', judge: false }];
  const out = analyze(rows, tasks, [A, B], 'A', { iters: 500, seed: 1 });
  it('adds a tool_use block per config, a paired change per metric, and one row per tool task', () => {
    const [la, lb] = out.leaderboard;
    expect(la.tool_use!.n_tasks).toBe(1);                       // the plain task is not a tool task
    expect(la.tool_use!.metrics.selection_recall!.rate).toBe(1);
    expect(lb.tool_use!.metrics.selection_recall!.rate).toBeCloseTo(1 / 3, 12);
    expect(lb.tool_use!.metrics.unnecessary_calls).toMatchObject({ num: 4, den: 8, mean_per_trial: 2 });
    expect(out.comparisons[0].tool_use!.selection_recall).toMatchObject({ n_tasks: 1, a: 1 });
    expect(out.comparisons[0].tool_use!.selection_recall!.delta).toBeCloseTo(1 / 3 - 1, 12);
    expect(out.tool_use!.tasks.map((t) => t.task_id)).toEqual(['tool1']);
  });
  it('keeps outcome correctness and trajectory quality apart: B got the answer right with a bad trajectory', () => {
    const lb = out.leaderboard[1].tool_use!;
    expect(lb.outcome_pass_rate).toBe(1);
    expect(lb.trajectory_pass_rate).toBe(0);
  });
  it('leaves the existing pass-rate results untouched and adds no combined score', () => {
    expect(out.leaderboard[0].pass_rate!.est).toBe(1);
    expect(JSON.stringify(out)).not.toMatch(/combined|weighted_score|composite/);
  });
  it('has no tool_use at all when no trial has a tool_trace grader', () => {
    const plain = analyze(rows.filter((x) => x.task_id === 'plain'), tasks, [A, B], 'A', { iters: 200, seed: 1 });
    expect(plain.tool_use).toBeNull();
    expect(plain.leaderboard[0].tool_use).toBeNull();
    expect(plain.comparisons[0].tool_use).toBeNull();
  });
});
