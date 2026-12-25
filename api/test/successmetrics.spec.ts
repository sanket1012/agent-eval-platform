import { analyze, ConfigMeta, TrialIn } from '../src/analysis';
import { configSuccess, errorCategory, finalizedCells, SuccessTrial } from '../src/successmetrics';

const T = (task_id: string, status: string, passed: boolean | null = null, extra: Partial<SuccessTrial> = {}): SuccessTrial => ({ task_id, status, passed, ...extra });
const many = (n: number, f: () => SuccessTrial) => Array.from({ length: n }, f);

describe('three success rates (one task, the worked example)', () => {
  // 80 successes, 10 agent failures, 10 exhausted infrastructure failures
  const trials = [...many(80, () => T('a', 'done', true)), ...many(10, () => T('a', 'done', false)), ...many(10, () => T('a', 'error', null, { error_class: 'provider_transient', attempts: 3 }))];
  const s = configSuccess(trials, { iters: 500 });
  it('conditional agent success = passed / scored', () => { expect(s.agent.rate).toBeCloseTo(80 / 90, 10); expect(s.agent).toMatchObject({ num: 80, den: 90, n_tasks: 1 }); });
  it('end-to-end system success = passed / finalized', () => { expect(s.system.rate).toBeCloseTo(0.8, 10); expect(s.system).toMatchObject({ num: 80, den: 100, n_tasks: 1 }); });
  it('infrastructure failure rate = infrastructure failures / finalized', () => { expect(s.infra.rate).toBeCloseTo(0.1, 10); expect(s.infra).toMatchObject({ num: 10, den: 100 }); });
  it('keeps the counts that explain them', () => { expect(s).toMatchObject({ n_finalized: 100, n_scored: 90, n_infra_failed: 10, n_open: 0 }); });
});

describe('macro average over tasks', () => {
  it('computes each task first, so a task with many trials does not outweigh one with few', () => {
    // task a: 9/10 pass; task b: 0/1 pass. micro = 9/11 = 82%; macro = (0.9 + 0) / 2 = 45%
    const s = configSuccess([...many(9, () => T('a', 'done', true)), T('a', 'done', false), T('b', 'done', false)], { iters: 200 });
    expect(s.agent.rate).toBeCloseTo(0.45, 10);
    expect(s.agent.num).toBe(9); expect(s.agent.den).toBe(11); expect(s.agent.n_tasks).toBe(2);
  });
  it('a task whose trials all hit infrastructure failures has no agent rate (left out) but is a 0 in system success', () => {
    const s = configSuccess([T('a', 'done', true), T('a', 'done', true), T('b', 'error', null, { error_class: 'auth_or_billing' })], { iters: 200 });
    expect(s.agent).toMatchObject({ rate: 1, n_tasks: 1 });                    // only task a has scored trials
    expect(s.system).toMatchObject({ n_tasks: 2 }); expect(s.system.rate).toBeCloseTo(0.5, 10);   // task b counts as 0
    expect(s.infra.rate).toBeCloseTo(0.5, 10);
  });
  it('is N/A (null), not 0, when nothing is finalized or scored', () => {
    expect(configSuccess([], {}).system.rate).toBeNull();
    const onlyOpen = configSuccess([T('a', 'pending'), T('a', 'running')], {});
    expect(onlyOpen.agent.rate).toBeNull(); expect(onlyOpen.system.rate).toBeNull(); expect(onlyOpen.infra.rate).toBeNull(); expect(onlyOpen.n_open).toBe(2);
    expect(configSuccess([T('a', 'error', null, { error_class: 'config' })], {}).agent.rate).toBeNull();
  });
});

describe('what is finalized', () => {
  it('pending, running and cancelled trials do not touch any rate', () => {
    const base = [T('a', 'done', true), T('a', 'done', false), T('a', 'error', null, { error_class: 'runner_crash' })];
    const noisy = [...base, T('a', 'pending'), T('a', 'running'), T('a', 'cancelled')];
    const x = configSuccess(base, { iters: 200 }), y = configSuccess(noisy, { iters: 200 });
    expect([y.agent.rate, y.system.rate, y.infra.rate]).toEqual([x.agent.rate, x.system.rate, x.infra.rate]);
    expect(y.n_finalized).toBe(3); expect(y.n_open).toBe(2);              // cancelled is neither finalized nor open
  });
  it('retries are attempts of one trial, never additional trials', () => {
    const s = configSuccess([T('a', 'done', true, { attempts: 3 }), T('a', 'done', false, { attempts: 1 }), T('a', 'error', null, { attempts: 3, error_class: 'provider_throttled' })], { iters: 200 });
    expect(s.n_finalized).toBe(3);
    expect(s.attempts).toEqual({ total: 7, retried_trials: 2, extra: 4 });
    expect(s.system.den).toBe(3);                                         // the denominator counts trials, not attempts
  });
  it('rows from before attempts were recorded still work', () => {
    const s = configSuccess([T('a', 'done', true), T('a', 'done', false)], { iters: 200 });
    expect(s.attempts).toEqual({ total: 2, retried_trials: 0, extra: 0 });
  });
});

describe('who failed: separate classification of infrastructure errors', () => {
  it.each([
    ['provider_transient', 'provider'], ['provider_throttled', 'provider'], ['auth_or_billing', 'provider'],
    ['judge_unavailable', 'judge'], ['judge_parse', 'judge'], ['judge_evidence', 'judge'],
    ['grader_error', 'platform'], ['config', 'platform'], ['runner_crash', 'platform'], ['runner_exception', 'platform'], ['lease_expired', 'platform'], [null, 'platform'],
  ])('%s -> %s', (k, cat) => { expect(errorCategory(k)).toBe(cat); });
  it('counts them by category and by class', () => {
    const s = configSuccess([T('a', 'error', null, { error_class: 'provider_transient' }), T('a', 'error', null, { error_class: 'judge_parse' }), T('a', 'error', null, { error_class: 'grader_error' }), T('a', 'error', null, { error_class: 'grader_error' })], {});
    expect(s.errors_by_category).toEqual({ provider: 1, judge: 1, platform: 2 });
    expect(s.errors_by_class).toEqual({ provider_transient: 1, judge_parse: 1, grader_error: 2 });
  });
});

describe('paired comparison of end-to-end success', () => {
  const cfgs: ConfigMeta[] = [{ hash: 'A', label: 'base' }, { hash: 'B', label: 'cand' }];
  const row = (config_hash: string, task_id: string, i: number, status: string, passed: boolean | null, error_class: string | null = null): TrialIn => ({
    task_id, config_hash, trial_index: i, status, outcome: status === 'done' ? 'completed' : null, passed, score: passed ? 1 : 0, cost: 0, judge_cost: 0, latency: 1, tokens: 1, steps: 1, error_class, attempts: 1 });
  // both configs are equally good when they run, but B loses half of its trials to provider outages
  const rows: TrialIn[] = [];
  for (const t of ['t1', 't2', 't3', 't4', 't5', 't6']) for (let i = 0; i < 4; i++) {
    rows.push(row('A', t, i, 'done', true));
    rows.push(i < 2 ? row('B', t, i, 'done', true) : row('B', t, i, 'error', null, 'provider_transient'));
  }
  const out = analyze(rows, [], cfgs, 'A', { iters: 500 });
  it('agent success ignores the outages: the two configs look identical', () => {
    expect(out.leaderboard.map((l) => l.pass_rate!.est)).toEqual([1, 1]);
    expect(out.comparisons[0].subsets.all!.pass.delta.est).toBeCloseTo(0, 10);
  });
  it('end-to-end success charges the outages to the config that suffered them, per config and paired', () => {
    expect(out.leaderboard.map((l) => l.system_pass_rate!.est)).toEqual([1, 0.5]);
    expect(out.leaderboard[1].success.infra.rate).toBeCloseTo(0.5, 10);
    const sys = out.comparisons[0].system!;
    expect(sys).toMatchObject({ n_tasks: 6, a: 1, b: 0.5 }); expect(sys.delta.est).toBeCloseTo(-0.5, 10);
    expect(sys.verdict).toBeDefined(); expect(sys.mcnemar).toBeDefined();      // the same statistics as agent success
  });
  it('legacy infra_error_rate is now the macro infrastructure failure rate', () => { expect(out.leaderboard.map((l) => l.infra_error_rate)).toEqual([0, 0.5]); });
  it('says what each metric is', () => { expect(String(out.method.success_rates)).toContain('finalized'); });
});

describe('finalizedCells', () => {
  it('turns infrastructure failures into zeros and skips unfinished trials', () => {
    const m = finalizedCells([T('a', 'done', true), T('a', 'done', false), T('a', 'error'), T('a', 'pending'), T('b', 'cancelled')]);
    expect([...m.entries()]).toEqual([['a', [1, 0, 0]]]);
  });
});
