import { CAUSES, classify, DiagTrial, isFailure, LOOP_REPEATS } from '../src/diagnosis';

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

describe('failure classifier: the assignment categories', () => {
  const toolTrace = (checks: { check: string; ok: boolean; detail?: string }[], calls: { class: string }[] = []) =>
    ({ grader: 'tool_trace', passed: false, details: { checks, calls } });
  const ok = (grader: string) => ({ grader, passed: true });
  const no = (grader: string, details?: any) => ({ grader, passed: false, details });

  it('has a label and a hint for every cause', () => {
    for (const k of ['loop', 'limit', 'gave_up', 'bad_args', 'wrong_tool', 'grader_disagreement'] as const) expect(CAUSES[k].label && CAUSES[k].hint).toBeTruthy();
  });

  describe('loop or step exhaustion', () => {
    it('the same call repeated the threshold number of times is a loop, even in a run that ended normally', () => {
      expect(classify(t({ max_repeat: LOOP_REPEATS })).cause).toBe('loop');
      expect(classify(t({ max_repeat: LOOP_REPEATS - 1 })).cause).not.toBe('loop');
    });
    it('a loop that ended in a step limit says so; a limit without a loop is still budget exhaustion', () => {
      expect(classify(t({ max_repeat: 7, outcome: 'step_limit' }))).toEqual({ cause: 'loop', detail: 'the same call 7 times, then step limit' });
      expect(classify(t({ max_repeat: 2, outcome: 'timeout' })).cause).toBe('limit');
    });
  });

  describe('gave up early', () => {
    it('a short refusal after at most two tool calls', () => {
      const r = classify(t({ final: "I'm unable to complete this request.", kinds: { tool_call: 1 } }));
      expect(r.cause).toBe('gave_up'); expect(r.detail).toMatch(/1 tool call/);
      expect(classify(t({ final: 'Sorry, but I cannot do that.' })).cause).toBe('gave_up');
    });
    it('not when the agent worked for a while, wrote a long answer, or said nothing like a refusal', () => {
      expect(classify(t({ final: "I'm unable to complete this", kinds: { tool_call: 5 } })).cause).not.toBe('gave_up');
      expect(classify(t({ final: 'I cannot ' + 'x'.repeat(700) })).cause).not.toBe('gave_up');
      expect(classify(t({ final: 'Here is the answer: 42', graders: [no('exact_match')] })).cause).toBe('wrong_output');
    });
    it('beats the tool-trace causes: a refusal with no tool calls is giving up, not a "missing tool"', () => {
      const g = [toolTrace([{ check: 'step lookup()', ok: false, detail: 'missing (the tool was never called)' }])];
      expect(classify(t({ final: "I can't help with that.", graders: g })).cause).toBe('gave_up');
    });
  });

  describe('wrong tool and wrong arguments', () => {
    it('an expected tool that was never called, or a forbidden call, is a wrong tool', () => {
      const never = toolTrace([{ check: 'step get_order()', ok: false, detail: 'missing (the tool was never called)' }]);
      const r = classify(t({ graders: [never] }));
      expect(r.cause).toBe('wrong_tool'); expect(r.detail).toMatch(/get_order/);
      expect(classify(t({ graders: [toolTrace([{ check: 'never refund()', ok: false, detail: 'called 1x' }])] })).cause).toBe('wrong_tool');
    });
    it('the right tool with arguments that never matched is bad arguments', () => {
      const g = toolTrace([{ check: 'step refund({"id":1})', ok: false, detail: 'missing (the tool was called 2x, but never with these arguments / a successful result)' }]);
      expect(classify(t({ graders: [g] })).cause).toBe('bad_args');
    });
    it('a call rejected by the tool schema is bad arguments', () => {
      const g = toolTrace([{ check: 'at most 0 call(s) with invalid arguments', ok: false, detail: '2 rejected by the schema' }], [{ class: 'invalid' }, { class: 'matched' }, { class: 'invalid' }]);
      const r = classify(t({ graders: [g] }));
      expect(r.cause).toBe('bad_args'); expect(r.detail).toMatch(/2 call\(s\) rejected/);
    });
    it('a forbidden call wins over an argument miss in the same trial', () => {
      const g = toolTrace([
        { check: 'step prepare({"id":1})', ok: false, detail: 'missing (the tool was called 1x, but never with these arguments / a successful result)' },
        { check: 'never send()', ok: false, detail: 'called 1x' },
      ]);
      expect(classify(t({ graders: [g] })).cause).toBe('wrong_tool');
    });
    it('the detail keeps the reason, not just a cut-off check label', () => {
      const g = toolTrace([{ check: 'step prepare({"id":1})', ok: false, detail: 'missing (the tool was called 2x, but never with these arguments / a successful result)' }]);
      expect(classify(t({ graders: [g] })).detail).toBe('step prepare({"id":1}): called 2x, never with these arguments');
    });
    it('arguments that were not valid JSON count only if the agent never recovered, and when no tool-trace check says otherwise', () => {
      const r = classify(t({ malformed_calls: 2, malformed_last: true, graders: [no('file_equals')] }));
      expect(r.cause).toBe('bad_args'); expect(r.detail).toMatch(/2 call\(s\).*last one/);
      expect(classify(t({ malformed_calls: 2, malformed_last: false, graders: [no('file_equals')] })).cause).toBe('wrong_output');   // it recovered
      expect(classify(t({ malformed_calls: 2, malformed_last: true, graders: [ok('tool_trace'), no('file_equals')] })).cause).toBe('wrong_output');
    });
  });

  describe('grader disagreement', () => {
    it('the judge passed it but a deterministic output check failed', () => {
      const r = classify(t({ graders: [ok('llm_judge'), no('json_equals'), ok('text_stats')] }));
      expect(r).toEqual({ cause: 'grader_disagreement', detail: 'the judge passed it, but json_equals failed' });
    });
    it('a trajectory failure next to a passing judge is not a disagreement: they measure different things', () => {
      expect(classify(t({ graders: [ok('llm_judge'), toolTrace([{ check: 'step a()', ok: false, detail: 'missing (the tool was never called)' }])] })).cause).toBe('wrong_tool');
    });
    it('the judge failing while the checks pass is the judge finding something the checks cannot see: criteria not met', () => {
      const judge = no('llm_judge', { criteria: [{ id: 'grounded', met: false, required: true }] });
      expect(classify(t({ graders: [judge, ok('state_equals'), ok('tool_trace')] }))).toEqual({ cause: 'judge_unmet', detail: 'grounded (required)' });
    });
    it('a judge and a deterministic check both failing is the check failing: the graders agree', () => {
      expect(classify(t({ graders: [no('llm_judge', { criteria: [] }), no('exact_match')] })).cause).toBe('judge_unmet');
    });
  });

  it('rule order: loop, then limit, then memory/skills, then giving up, tools, disagreement, judge, code, output', () => {
    expect(classify(t({ max_repeat: 9, outcome: 'timeout', category: 'memory', settings: {} })).cause).toBe('loop');
    expect(classify(t({ outcome: 'timeout', category: 'memory', settings: {}, final: "I can't" })).cause).toBe('limit');
    expect(classify(t({ category: 'memory', settings: {}, final: "I can't" })).cause).toBe('missing_feature');
  });
});
