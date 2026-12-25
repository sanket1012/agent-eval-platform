import { classify, DiagTrial, isFailure } from '../src/diagnosis';

const base: DiagTrial = { id: 't', task_id: 'x', category: 'code', config_hash: 'c', trial_index: 0, passed: false, outcome: 'completed', graders: [], settings: {}, kinds: {}, final: '' };
const t = (o: Partial<DiagTrial>): DiagTrial => ({ ...base, ...o });

describe('failure classifier', () => {
  it('a trial is a failure when it did not pass; how the run ended does not change that (task success = required graders passed)', () => {
    expect(isFailure(t({ passed: true }))).toBe(false);
    expect(isFailure(t({ passed: true, outcome: 'timeout' }))).toBe(false);
    expect(isFailure(t({ passed: false, outcome: 'timeout' }))).toBe(true);
    expect(isFailure(t({ passed: false }))).toBe(true);
  });
  it('resource limits win over everything else', () => {
    expect(classify(t({ outcome: 'step_limit', category: 'memory' }))).toEqual({ cause: 'limit', detail: 'step limit' });
  });
  it('memory/skill tasks: feature off, used, or ignored', () => {
    expect(classify(t({ category: 'memory', settings: { memory: false } })).cause).toBe('missing_feature');
    expect(classify(t({ category: 'skill', settings: { skills: true }, kinds: { skill_invoked: 1 } })).cause).toBe('feature_misused');
    expect(classify(t({ category: 'memory', settings: { memory: true } })).cause).toBe('feature_unused');
  });
  it('notes when the agent admitted it lacked the information', () => {
    expect(classify(t({ category: 'memory', settings: {}, final: "I don't have any record of that convention" })).detail).toMatch(/lacked/);
  });
  it('judge failures list the unmet criteria; pytest failures are wrong code; anything else is wrong output', () => {
    const judge = { grader: 'llm_judge', passed: false, details: { criteria: [{ id: 'fix', met: false }, { id: 'impact', met: true }] } };
    expect(classify(t({ graders: [judge] }))).toEqual({ cause: 'judge_unmet', detail: 'fix' });
    expect(classify(t({ graders: [{ grader: 'pytest', passed: false }] })).cause).toBe('wrong_code');
    expect(classify(t({ graders: [{ grader: 'file_equals', passed: false }] }))).toEqual({ cause: 'wrong_output', detail: 'file_equals' });
  });
});
