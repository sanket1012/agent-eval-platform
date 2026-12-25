import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { analyze, ConfigMeta, TrialIn } from '../src/analysis';
import { JUDGE_DIMENSIONS, judgeProblems, taskJudgeProblems } from '../src/judgeschema';
import { configJudge, judgeDelta, judgeTaskRows, taskCounts, trialCounts, JudgeCrit, JudgeTrial } from '../src/judgemetrics';
import { TaskSchema } from '../src/schemas';

const c = (d: string, v: string): JudgeCrit => ({ d, v });
const trial = (...crit: JudgeCrit[]): JudgeTrial => ({ status: 'done', judge_crit: crit });

describe('trial and task level', () => {
  it('counts passed and applicable per dimension and leaves not-applicable criteria out of both', () => {
    expect(trialCounts([c('factual_correctness', 'pass'), c('factual_correctness', 'fail'), c('groundedness', 'not_applicable'), c('completeness', 'pass')])).toEqual({
      factual_correctness: { passed: 1, applicable: 2, not_applicable: 0 },
      groundedness: { passed: 0, applicable: 0, not_applicable: 1 },
      completeness: { passed: 1, applicable: 1, not_applicable: 0 },
    });
  });
  it('reads an unknown or missing dimension as custom and has nothing for a trial without judge criteria', () => {
    expect(trialCounts([c('vibes', 'pass')])).toEqual({ custom: { passed: 1, applicable: 1, not_applicable: 0 } });
    expect(trialCounts(null)).toEqual({}); expect(trialCounts([])).toEqual({});
  });
  it('pools a task over its trials (criteria counts add up) and counts only trials where the dimension applied', () => {
    const t = taskCounts([trial(c('groundedness', 'pass'), c('groundedness', 'pass')), trial(c('groundedness', 'not_applicable')), trial(c('groundedness', 'fail'))]);
    expect(t.groundedness).toEqual({ passed: 2, applicable: 3, not_applicable: 1, n_trials: 2 });
  });
});

describe('config level: macro average, N/A excluded, coverage shown', () => {
  const cells = new Map<string, JudgeTrial[]>([
    // big task: 1 of 10 criteria met. small task: 1 of 1 met. Macro = (0.1 + 1) / 2, NOT pooled 2/11.
    ['big', [trial(...Array.from({ length: 10 }, (_, i) => c('completeness', i === 0 ? 'pass' : 'fail')))]],
    ['small', [trial(c('completeness', 'pass'), c('groundedness', 'pass'))]],
    ['grounded_na', [trial(c('groundedness', 'not_applicable'), c('relevance', 'fail'))]],
    ['no_judge', [{ status: 'done', judge_crit: null }]],
  ]);
  const j = configJudge(cells)!;
  it('lets every task count once within a dimension', () => {
    expect(j.dimensions.completeness.score).toBeCloseTo((0.1 + 1) / 2, 10);
    expect(j.dimensions.completeness).toMatchObject({ n_tasks: 2, n_criteria: 11, n_trials: 2 });
  });
  it('excludes tasks where a dimension was not applicable from that dimension, and reports it as N/A (null) when nobody evaluated it', () => {
    expect(j.dimensions.groundedness).toMatchObject({ n_tasks: 1, score: 1, n_not_applicable: 1 });     // the N/A task is not in the average
    expect(j.dimensions.factual_correctness).toMatchObject({ n_tasks: 0, score: null, coverage: 0 });   // never 0
    expect(j.dimensions.relevance).toMatchObject({ n_tasks: 1, score: 0 });
  });
  it('shows evaluated task counts and coverage against all scored tasks of the config', () => {
    expect(j.n_judge_tasks).toBe(3);
    expect(j.dimensions.completeness).toMatchObject({ n_tasks: 2, n_tasks_total: 4, coverage: 0.5 });
    expect(j.dimensions.groundedness.coverage).toBe(0.25);
  });
  it('is null when no trial had a judge criterion, and never invents a combined score', () => {
    expect(configJudge(new Map([['t', [{ status: 'done' }]]]))).toBeNull();
    expect(Object.keys(j)).toEqual(['n_judge_tasks', 'dimensions']);
    expect(Object.keys(j.dimensions)).toEqual([...JUDGE_DIMENSIONS]);
  });
  it('treats results stored before dimensions existed as custom, so old experiments still show a custom score', () => {
    const legacy = configJudge(new Map([['t', [trial(c('custom', 'pass'), c('custom', 'fail'))]]]))!;
    expect(legacy.dimensions.custom).toMatchObject({ score: 0.5, n_tasks: 1 });
    expect(legacy.dimensions.completeness.score).toBeNull();
  });
});

describe('comparison', () => {
  const A = new Map<string, JudgeTrial[]>([['t1', [trial(c('completeness', 'fail'))]], ['t2', [trial(c('completeness', 'pass'))]], ['only_a', [trial(c('completeness', 'pass'))]]]);
  const B = new Map<string, JudgeTrial[]>([['t1', [trial(c('completeness', 'pass'))]], ['t2', [trial(c('completeness', 'pass'))]], ['t3', [trial(c('relevance', 'pass'))]]]);
  it('uses only the tasks where both configs had the dimension evaluated', () => {
    const d = judgeDelta(A, B)!;
    expect(d.completeness).toEqual({ a: 0.5, b: 1, delta: 0.5, n_tasks: 2 });
    expect(d.relevance).toBeNull();                      // only the candidate was evaluated: nothing to pair
  });
  it('is null when there is nothing to compare', () => { expect(judgeDelta(new Map(), B)).toBeNull(); });
  it('lays out a per-task table with every config side by side', () => {
    const grid = new Map([['ha', A], ['hb', B]]);
    const rows = judgeTaskRows(grid, ['ha', 'hb']);
    expect(rows.map((r) => r.task_id)).toEqual(['only_a', 't1', 't2', 't3']);
    const t1 = rows.find((r) => r.task_id === 't1')!;
    expect((t1.per_config[0].dimensions as any).completeness.score).toBe(0);
    expect((t1.per_config[1].dimensions as any).completeness.score).toBe(1);
    expect((t1.per_config[0].dimensions as any).relevance).toBeNull();
  });
});

describe('inside analyze()', () => {
  const cfg = (hash: string): ConfigMeta => ({ hash, label: hash });
  const row = (config: string, task: string, passed: boolean, crit?: JudgeCrit[]): TrialIn => ({
    task_id: task, config_hash: config, trial_index: 0, status: 'done', outcome: 'completed', passed, score: passed ? 1 : 0, cost: 0.001, judge_cost: 0, latency: 1, tokens: 10, steps: 2,
    tool: null, trajectory_passed: null, outcome_passed: null, judge_crit: crit,
  });
  const rows = [row('A', 't1', false, [c('factual_correctness', 'fail')]), row('B', 't1', true, [c('factual_correctness', 'pass')]), row('A', 'det', true), row('B', 'det', true)];
  const out = analyze(rows, [{ id: 't1', category: 'x', judge: true }, { id: 'det', category: 'x', judge: false }], [cfg('A'), cfg('B')], 'A', { iters: 500 });
  it('keeps dimension scores separate from the task pass rate and the other metrics', () => {
    expect(out.leaderboard[1].judge!.dimensions.factual_correctness.score).toBe(1);
    expect(out.leaderboard[1].pass_rate).toBeTruthy();                                  // the existing pass rate is still there
    expect(out.leaderboard[1].tool_use).toBeNull();
    expect(out.comparisons[0].judge!.factual_correctness).toMatchObject({ a: 0, b: 1, delta: 1 });
    expect(out.judge!.tasks.map((t) => t.task_id)).toEqual(['t1']);
  });
  it('adds nothing for an experiment without judge tasks', () => {
    const plain = analyze([row('A', 'det', true), row('B', 'det', false)], [{ id: 'det', category: 'x', judge: false }], [cfg('A'), cfg('B')], 'A', { iters: 500 });
    expect(plain.judge).toBeNull(); expect(plain.leaderboard[0].judge).toBeNull(); expect(plain.comparisons[0].judge).toBeNull();
  });
});

describe('task validation at save time', () => {
  const base = { id: 'j', prompt: 'p', files: { 'ref.md': 'x' }, graders: [{ type: 'llm_judge', criteria: [{ id: 'a', text: 'x' }] }] };
  const parse = (over: Record<string, unknown>) => TaskSchema.safeParse({ ...base, ...over });
  const msg = (r: ReturnType<typeof parse>) => (r.success ? '' : r.error.issues.map((i) => i.message).join(' | '));
  it('accepts the spec example and existing-style criteria unchanged', () => {
    expect(parse({}).success).toBe(true);
    expect(parse({ graders: [{ type: 'llm_judge', pass_threshold: 0.8, criteria: [
      { id: 'payable_amount', dimension: 'factual_correctness', text: 'Correctly identifies the payable amount.', required: true },
      { id: 'invoice_date', dimension: 'completeness', text: 'Includes the invoice date.', required: false }, 'a plain string criterion'] }] }).success).toBe(true);
  });
  it.each([
    ['an unknown dimension', [{ id: 'a', text: 'x', dimension: 'tone' }], {}, /unknown dimension 'tone'/],
    ['a non-boolean required', [{ id: 'a', text: 'x', required: 'yes' }], {}, /'required' must be true or false/],
    ['duplicate ids', [{ id: 'a', text: 'x' }, { id: 'a', text: 'y' }], {}, /duplicate criterion ids/],
    ['a bad threshold', [{ id: 'a', text: 'x' }], { pass_threshold: 0 }, /pass_threshold/],
    ['a material file the task does not have', [{ id: 'a', text: 'x' }], { material_files: ['nope.md'] }, /not a file of the task/],
    ['a groundedness criterion with no grounding source', [{ id: 'g', text: 'x', dimension: 'groundedness' }], {}, /needs a grounding source/],
    ['an unknown grounding key', [{ id: 'a', text: 'x' }], { grounding: { rag: true } }, /unknown key 'rag'/],
    ['a tool the task does not have', [{ id: 'a', text: 'x' }], { grounding: { tool_responses: ['ghost'] } }, /unknown tool 'ghost'/],
  ])('rejects %s', (_n, criteria, grader, re) => {
    expect(msg(parse({ graders: [{ type: 'llm_judge', criteria, ...(grader as object) }] }))).toMatch(re as RegExp);
  });
  it('accepts each kind of grounding source', () => {
    const g = (extra: object) => ({ graders: [{ type: 'llm_judge', criteria: [{ id: 'g', text: 'x', dimension: 'groundedness' }], ...extra }] });
    expect(parse(g({ material_files: ['ref.md'] })).success).toBe(true);
    expect(parse(g({ grounding: { reference_data: 'trusted fact' } })).success).toBe(true);
    expect(parse({ ...g({ grounding: { tool_responses: ['echo'] } }), tools: [{ name: 'echo', description: 'd', responses: [{ returns: 1 }] }] }).success).toBe(true);
    expect(parse(g({ grounding: { tool_responses: true } })).success).toBe(true);
  });
  it('leaves a non-judge grader alone and returns no problems for one', () => {
    expect(taskJudgeProblems({ graders: [{ type: 'pytest' }] })).toEqual([]);
    expect(judgeProblems({ criteria: [] }, {}, new Set())).toEqual(['llm_judge: give at least one criterion']);
  });
  // The worker is the authority at run time; the dimension list must not drift from it.
  const py = join(__dirname, '..', '..', 'worker', 'evalworker', 'graders', 'llm_judge.py');
  (existsSync(py) ? it : it.skip)('keeps the dimension list in step with the worker', () => {
    const src = readFileSync(py, 'utf8');
    const list = [...src.match(/DIMENSIONS = \(([^)]*)\)/)![1].matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
    expect(list).toEqual([...JUDGE_DIMENSIONS]);
  });
});
