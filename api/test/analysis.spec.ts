import { analyze, ConfigMeta, TaskMeta, TrialIn } from '../src/analysis';

const A: ConfigMeta = { hash: 'A', label: 'base' };
const B: ConfigMeta = { hash: 'B', label: 'cand' };
const opts = { iters: 2000, seed: 1 };

function trial(task: string, cfg: string, i: number, passed: boolean, over: Partial<TrialIn> = {}): TrialIn {
  return { task_id: task, config_hash: cfg, trial_index: i, status: 'done', outcome: 'completed', passed, score: passed ? 1 : 0,
    cost: cfg === 'A' ? 0.01 : 0.02, judge_cost: 0, latency: cfg === 'A' ? 10 : 20, tokens: 1000, steps: 3, ...over };
}
/** n trials with k passes */
const cell = (task: string, cfg: string, n: number, k: number, over: Partial<TrialIn> = {}) =>
  Array.from({ length: n }, (_, i) => trial(task, cfg, i, i < k, over));

// 6 control tasks (both configs always pass), 2 judge-graded tasks (both always pass) and `nMem` memory tasks
// where B always passes and A never does.
function world(nMem: number) {
  const ts: TaskMeta[] = [
    ...Array.from({ length: nMem }, (_, i) => ({ id: `mem${i}`, category: 'memory', judge: false })),
    ...Array.from({ length: 6 }, (_, i) => ({ id: `ctl${i}`, category: 'code', judge: false })),
    { id: 'j0', category: 'judge', judge: true }, { id: 'j1', category: 'judge', judge: true },
  ];
  const rows: TrialIn[] = [];
  for (const t of ts) {
    if (t.id.startsWith('mem')) rows.push(...cell(t.id, 'A', 5, 0), ...cell(t.id, 'B', 5, 5));
    else rows.push(...cell(t.id, 'A', 5, 5), ...cell(t.id, 'B', 5, 5));
  }
  return { ts, rows };
}
const tasks = world(4).ts;
const fixture = () => world(4).rows;

describe('analyze', () => {
  it('finds a clear, task-concentrated improvement and labels it better', () => {
    const { ts, rows } = world(8);
    const c = analyze(rows, ts, [A, B], 'A', opts).comparisons[0];
    expect(c.n_tasks_paired).toBe(16);
    const p = c.subsets.all!.pass;
    expect(p.a).toBeCloseTo(8 / 16, 12);
    expect(p.b).toBeCloseTo(1, 12);
    expect(p.delta.est).toBeCloseTo(8 / 16, 12);
    expect(p.delta.lo).toBeGreaterThan(0);
    expect(p.verdict).toBe('better');
    expect(p.mcnemar).toMatchObject({ b_only: 8, a_only: 0, both_pass: 8, both_fail: 0 });
    expect(p.p_signflip).toBeCloseTo(2 / 256, 10);   // 8 differing tasks, all one direction: exact 2/2^8
  });

  it('with only 4 differing tasks the exact test cannot reject (min p = 2/16), so the verdict is borderline, not better', () => {
    const p = analyze(fixture(), tasks, [A, B], 'A', opts).comparisons[0].subsets.all!.pass;
    expect(p.delta.lo).toBeGreaterThan(0);              // the bootstrap interval excludes 0 ...
    expect(p.p_signflip).toBeCloseTo(2 / 16, 10);       // ... but the paired test is limited by how few tasks differ
    expect(p.verdict).toBe('borderline');
  });

  it('reports the per-task deltas and category deltas', () => {
    const c = analyze(fixture(), tasks, [A, B], 'A', opts).comparisons[0];
    const mem = c.per_task.filter((t) => t.task_id.startsWith('mem'));
    expect(mem.every((t) => t.delta === 1 && t.verdict === 'better')).toBe(true);
    expect(c.per_task.filter((t) => t.task_id.startsWith('ctl')).every((t) => t.verdict === 'same' && t.delta === 0)).toBe(true);
    expect(c.by_category.find((x) => x.category === 'memory')!.delta.est).toBe(1);
    expect(c.by_category.find((x) => x.category === 'code')!.delta.est).toBe(0);
  });

  it('excludes infrastructure errors from scoring and from the denominators, but reports them', () => {
    const rows = fixture();
    // 3 errored trials of config A on a control task: must not count as failures
    rows.push(...[5, 6, 7].map((i) => trial('ctl0', 'A', i, false, { status: 'error', outcome: null, passed: null, score: null })));
    const r = analyze(rows, tasks, [A, B], 'A', opts);
    const la = r.leaderboard.find((l) => l.config_hash === 'A')!;
    expect(la.n_error).toBe(3);
    // the pooled counts, and the macro rate (a rate per task first, then the mean over tasks: only ctl0 has failures)
    expect(la.success.infra).toMatchObject({ num: 3, den: la.n_done + 3 });
    const ctl0Done = rows.filter((x) => x.config_hash === 'A' && x.task_id === 'ctl0' && x.status === 'done').length;
    expect(la.infra_error_rate).toBeCloseTo((3 / (ctl0Done + 3)) / la.n_tasks, 12);
    expect(la.system_pass_rate!.est).toBeLessThan(la.pass_rate!.est);      // end-to-end success is charged for the lost trials; agent success is not
    expect(la.n_passed).toBeGreaterThanOrEqual(0);
    expect(la.n_passed).toBeLessThanOrEqual(la.n_done);
    expect(la.pass_rate!.est).toBeCloseTo(8 / 12, 12);              // unchanged by the errors
  });

  it('drops tasks scored under only one config from the pairing and lists them', () => {
    const rows = fixture().filter((r) => !(r.task_id === 'mem0' && r.config_hash === 'B'));
    const c = analyze(rows, tasks, [A, B], 'A', opts).comparisons[0];
    expect(c.n_tasks_paired).toBe(11);
    expect(c.tasks_excluded).toEqual(['mem0']);
  });

  it('averages tasks equally even when trial counts differ (macro average)', () => {
    const rows = [...cell('t1', 'A', 10, 10), ...cell('t2', 'A', 2, 0), ...cell('t1', 'B', 10, 10), ...cell('t2', 'B', 2, 2)];
    const ts: TaskMeta[] = [{ id: 't1', category: 'x', judge: false }, { id: 't2', category: 'x', judge: false }];
    const c = analyze(rows, ts, [A, B], 'A', opts).comparisons[0];
    expect(c.subsets.all!.pass.a).toBeCloseTo(0.5, 12);   // (1 + 0) / 2, not 10/12
  });

  it('splits judge-graded from deterministic tasks', () => {
    const rows = fixture().filter((r) => !r.task_id.startsWith('j'));
    for (const j of ['j0', 'j1']) rows.push(...cell(j, 'A', 5, 5), ...cell(j, 'B', 5, 0));   // B collapses on judged tasks only
    const c = analyze(rows, tasks, [A, B], 'A', opts).comparisons[0];
    expect(c.subsets.deterministic!.n_tasks).toBe(10);
    expect(c.subsets.judge!.n_tasks).toBe(2);
    expect(c.subsets.deterministic!.pass.delta.est).toBeCloseTo(0.4, 12);
    expect(c.subsets.judge!.pass.delta.est).toBe(-1);
    expect(c.subsets.judge!.warning).toMatch(/only 2 tasks/);
  });

  it('says within_noise when nothing differs and quantifies the cost/latency deltas', () => {
    const rows: TrialIn[] = [];
    for (const t of tasks) rows.push(...cell(t.id, 'A', 5, 3), ...cell(t.id, 'B', 5, 3));
    const c = analyze(rows, tasks, [A, B], 'A', opts).comparisons[0];
    expect(c.subsets.all!.pass.verdict).toBe('within_noise');
    expect(c.resources.cost_usd!.delta.est).toBeCloseTo(0.01, 12);
    expect(c.resources.latency_s!.delta.est).toBeCloseTo(10, 12);
  });

  it('is deterministic for a fixed seed', () => {
    const a = analyze(fixture(), tasks, [A, B], 'A', opts);
    const b = analyze(fixture(), tasks, [A, B], 'A', opts);
    expect(a).toEqual(b);
  });

  it('computes leaderboard fields: task mix, outcomes, cost per pass', () => {
    const l = analyze(fixture(), tasks, [A, B], 'A', opts).leaderboard.find((x) => x.config_hash === 'A')!;
    expect(l.task_mix).toEqual({ always_pass: 8, always_fail: 4, mixed: 0 });
    expect(l.outcomes).toEqual({ completed: 60 });
    expect(l.cost_per_pass!.est).toBeCloseTo(0.01 * 60 / 40, 12);
    expect(l.latency_s!.p50).toBe(10);
  });

  it('flags a comparison where no task differs, with an honest bound instead of [0, 0]', () => {
    const rows: TrialIn[] = [];
    for (const t of tasks) rows.push(...cell(t.id, 'A', 5, 5), ...cell(t.id, 'B', 5, 5));
    const s = analyze(rows, tasks, [A, B], 'A', opts).comparisons[0].subsets.all!;
    expect(s.n_differing).toBe(0);
    expect(s.pass.delta.degenerate).toBe(true);
    expect(s.pass.delta.hi).toBeGreaterThan(0.05);
    expect(s.pass.verdict).toBe('within_noise');
    expect(s.warning).toMatch(/not evidence of equivalence/);
  });

  it('warns when very few tasks carry the difference', () => {
    const s = analyze(fixture(), tasks, [A, B], 'A', opts).comparisons[0].subsets.all!;   // 4 differing tasks
    expect(s.n_differing).toBe(4);
    expect(s.warning).toMatch(/only 4 of 12 tasks differ/);
  });
});
