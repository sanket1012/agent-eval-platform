import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { changeGraderType, emptyTask, newCriterion, specToYaml, taskFromSpec, taskToSpec } from './taskForm';
import { dimensionOf, failureReason, scoreText, verdictOf } from './judge';

const fill = (f = emptyTask()) => {
  f.id = 'my-task'; f.prompt = 'Write answer.txt with 42.\n';
  f.graders[0].values.expected = '42';
  return f;
};

describe('taskToSpec', () => {
  it('lists every missing required key on an empty form, and still shows where they go', () => {
    const { spec, errors } = taskToSpec(emptyTask());
    expect(errors).toEqual(expect.arrayContaining(['id is required', 'prompt is required (or switch to phases)']));
    expect(errors.join('\n')).toContain('Expected reply is required');
    expect(Object.keys(spec)).toEqual(expect.arrayContaining(['id', 'prompt', 'graders']));
  });
  it('a filled form has no errors and a minimal spec (defaults left out)', () => {
    const { spec, errors } = taskToSpec(fill());
    expect(errors).toEqual([]);
    expect(spec).toEqual({ id: 'my-task', prompt: 'Write answer.txt with 42.\n', graders: [{ type: 'exact_match', expected: '42' }] });
  });
  it('writes a default only when it differs, and numbers/lists/json in the right shape', () => {
    const f = fill();
    f.graders[0].values.normalize = false;
    changeGraderType(f.graders[0], 'text_stats'); f.graders[0].values.min_words = '30'; f.graders[0].values.max_words = '250';
    f.graders.push({ ...taskToSpecGrader('llm_judge') });
    f.graders[1].values.criteria = [{ ...newCriterion(), id: 'a', text: 'Says yes' }, { ...newCriterion(), text: 'Polite' }];
    f.graders[1].values.material_files = 'ticket.txt\npolicy.md\n';
    f.graders.push({ ...taskToSpecGrader('json_equals') });
    f.graders[2].values.path = 'r.json'; f.graders[2].values.expected = '{"a": 1}'; f.graders[2].values.subset = true;
    f.maxSteps = '8'; f.timeoutS = '120'; f.tags = 'judge, python'; f.difficulty = 'hard';
    const { spec, errors } = taskToSpec(f);
    expect(errors).toEqual([]);
    expect(spec.graders).toEqual([
      { type: 'text_stats', min_words: 30, max_words: 250 },
      { type: 'llm_judge', criteria: [{ id: 'a', text: 'Says yes' }, 'Polite'], material_files: ['ticket.txt', 'policy.md'] },
      { type: 'json_equals', path: 'r.json', expected: { a: 1 }, subset: true },
    ]);
    expect(spec.limits).toEqual({ max_steps: 8, timeout_s: 120 });
    expect(spec.tags).toEqual(['judge', 'python']);
  });
  it('reports bad input in plain words', () => {
    const f = fill();
    f.id = 'bad id'; f.maxSteps = 'abc';
    changeGraderType(f.graders[0], 'json_equals'); f.graders[0].values.path = 'r.json'; f.graders[0].values.expected = '{nope';
    f.graders.push({ ...taskToSpecGrader('file_contains') }); f.graders[1].values.path = 'a.txt';
    const e = taskToSpec(f).errors.join('\n');
    expect(e).toContain('id: use letters');
    expect(e).toContain('Max steps');
    expect(e).toContain('Expected JSON is not valid JSON');
    expect(e).toContain('give regex or text');
  });
  it('phases replace the prompt', () => {
    const f = fill(); f.promptMode = 'phases'; f.phases = ['one', '', 'two'];
    const { spec } = taskToSpec(f);
    expect(spec.phases).toEqual(['one', 'two']);
    expect('prompt' in spec).toBe(false);
  });
  it('turns mock tools and built-in settings into the spec', () => {
    const f = fill();
    f.tools = [{ name: 'lookup', description: 'Look it up', parameters: '', responses: [{ when: '', kind: 'returns', value: '{"ok": true}' }] }];
    f.builtin = { mode: 'all', some: [] };
    const { spec, errors } = taskToSpec(f);
    expect(errors).toEqual([]);
    expect(spec.tools).toEqual([{ name: 'lookup', description: 'Look it up', responses: [{ returns: { ok: true } }] }]);
    expect(spec.disable_builtin_tools).toBe('all');
  });
});

function taskToSpecGrader(type: string) { const g = emptyTask().graders[0]; changeGraderType(g, type); return g; }

describe('keys the form has no field for', () => {
  it('are kept when the form is rebuilt from a spec', () => {
    const f = taskFromSpec({ id: 'x', prompt: 'p', graders: [{ type: 'exact_match', expected: '1' }], reference: { final: '1' } });
    expect(taskToSpec(f).spec.reference).toEqual({ final: '1' });
  });
  it('keeps session: shared when a task is opened and saved again (it has no field of its own)', () => {
    const f = taskFromSpec({ id: 'x', phases: ['a', 'b'], session: 'shared', graders: [{ type: 'exact_match', expected: '1' }] });
    expect(taskToSpec(f).spec.session).toBe('shared');
  });
});

describe('YAML', () => {
  it('is valid YAML that parses back to the spec, with multi-line text as a block', () => {
    const { spec } = taskToSpec(fill());
    const text = specToYaml(spec);
    expect(text).toContain('prompt: |');
    expect(load(text)).toEqual(spec);
  });
});

describe('every seeded task survives form -> spec unchanged', () => {
  // The edit form must not silently change a task: saving an untouched task has to give the same content (and hash).
  const dir = join(__dirname, '../../tasks');
  const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
  const clean = (o: any): any => {
    if (Array.isArray(o)) return o.map(clean);
    if (o && typeof o === 'object') return Object.fromEntries(Object.entries(o).filter(([k, v]) => !(v === undefined || (typeof v === 'object' && v !== null && !Object.keys(v).length) || (k === 'category' && v === 'general') || (k === 'description' && v === ''))).map(([k, v]) => [k, clean(v)]));
    return o;
  };
  it('finds the task files', () => expect(files.length).toBeGreaterThan(20));
  for (const f of files) {
    it(f, () => {
      const raw = load(readFileSync(join(dir, f), 'utf8')) as Record<string, unknown>;
      const { spec, errors } = taskToSpec(taskFromSpec(raw));
      expect(errors).toEqual([]);
      expect(clean(spec)).toEqual(clean(raw));
      expect(load(specToYaml(spec))).toEqual(spec);
    });
  }
});

describe('judge criteria: dimension, required, grounding', () => {
  const judgeTask = (graderSpec: Record<string, unknown>) => ({ id: 'j', prompt: 'p', graders: [graderSpec] });
  const base = { type: 'llm_judge', source: 'file:summary.md' };
  const roundTrip = (g: Record<string, unknown>) => taskToSpec(taskFromSpec(judgeTask(g)));

  it('a legacy criterion (string, or id + text) is written back unchanged: same content, same hash', () => {
    const g = { ...base, criteria: ['Polite', { id: 'a', text: 'Says yes' }] };
    const { spec, errors } = roundTrip(g);
    expect(errors).toEqual([]);
    expect((spec.graders as any[])[0].criteria).toEqual(['Polite', { id: 'a', text: 'Says yes' }]);
  });

  it('a new criterion defaults to custom + optional, and writes dimension / required only when set', () => {
    expect(newCriterion()).toMatchObject({ dimension: 'custom', required: false });
    const f = taskFromSpec(judgeTask({ ...base, criteria: ['x'] }));
    f.graders[0].values.criteria = [{ ...newCriterion(), id: 'amount', text: 'States the amount', dimension: 'factual_correctness', required: true }];
    const { spec } = taskToSpec(f);
    expect((spec.graders as any[])[0].criteria).toEqual([{ id: 'amount', dimension: 'factual_correctness', text: 'States the amount', required: true }]);
  });

  it('dimension, required and grounding survive form -> spec -> YAML -> form', () => {
    const g = {
      ...base, material_files: ['invoice.txt'], pass_threshold: 0.8,
      grounding: { tool_responses: ['lookup_order'], reference_data: 'Order 7 ships Friday.' },
      criteria: [{ id: 'amount', dimension: 'factual_correctness', text: 'Right amount', required: true }, { id: 'grounded', dimension: 'groundedness', text: 'Only invoice facts', required: true }, 'Concise'],
    };
    const first = roundTrip(g).spec;
    const again = taskToSpec(taskFromSpec((load(specToYaml(first)) as any))).spec;
    expect(again).toEqual(first);
    expect((first.graders as any[])[0].grounding).toEqual({ tool_responses: ['lookup_order'], reference_data: 'Order 7 ships Friday.' });
    expect((first.graders as any[])[0].criteria[1]).toMatchObject({ dimension: 'groundedness', required: true });
  });

  it('a groundedness criterion with no source of grounding is reported as an error', () => {
    const { errors } = roundTrip({ type: 'llm_judge', source: 'final_response', criteria: [{ id: 'g', dimension: 'groundedness', text: 'Supported' }] });
    expect(errors.join(' ')).toMatch(/ground/i);
  });

  it('reference files alone are enough grounding', () => {
    const { errors } = roundTrip({ type: 'llm_judge', source: 'final_response', material_files: ['a.txt'], criteria: [{ id: 'g', dimension: 'groundedness', text: 'Supported' }] });
    expect(errors).toEqual([]);
  });

  it('an empty grounding block is left out of the spec', () => {
    const { spec } = roundTrip({ ...base, criteria: ['x'] });
    expect((spec.graders as any[])[0]).not.toHaveProperty('grounding');
  });
});

describe('judge result helpers', () => {
  it('reads a result stored before dimensions existed: custom, and the verdict comes from `met`', () => {
    expect(dimensionOf({ id: 'a', met: true })).toBe('custom');
    expect(verdictOf({ id: 'a', met: true })).toBe('pass');
    expect(verdictOf({ id: 'a', met: false })).toBe('fail');
    expect(verdictOf({ id: 'a', verdict: 'not_applicable', met: null })).toBe('not_applicable');
  });
  it('names the mandatory criterion that caused the failure', () => {
    const crit = [{ id: 'amount', verdict: 'fail' as const, required: true }, { id: 'tone', verdict: 'pass' as const }];
    expect(failureReason(crit, { required_failed: ['amount'], required_unevaluable: [], below_threshold: false, score: 0.5 }, 0.8)).toBe('required criterion not met: amount');
  });
  it('says so when a required criterion could not be evaluated, and when the score is under the threshold', () => {
    expect(failureReason([], { required_failed: [], required_unevaluable: ['grounded'], below_threshold: false, score: 1 }, 1)).toContain('could not be evaluated');
    expect(failureReason([], { required_failed: [], required_unevaluable: [], below_threshold: true, score: 0.5 }, 0.8)).toBe('criteria score 50% is below the pass threshold 80%');
  });
  it('N/A is text, never 0', () => {
    expect(scoreText(null)).toBe('N/A');
    expect(scoreText(0)).toBe('0%');
  });
});

import { gradersFromPaste } from './taskForm';
describe('gradersFromPaste', () => {
  it('reads a list, a graders block or a single grader; resolves aliases; ignores anything else', () => {
    const list = gradersFromPaste('- type: json_equals\n  path: a.json\n  expected: &x {a: 1}\n- type: json_equals\n  path: a.json\n  expected: *x\n');
    expect(list).toHaveLength(2);
    expect((list![1] as any).expected).toEqual({ a: 1 });
    expect(gradersFromPaste('graders:\n- type: file_exists\n  path: a\n')).toHaveLength(1);
    expect(gradersFromPaste('type: pytest\ntests: {}\n')).toHaveLength(1);
    expect(gradersFromPaste('{"type": "x", "n": 1}')).toBeNull();               // not a known grader type
    expect(gradersFromPaste('- type: json_equals\n- 5\n')).toBeNull();          // every item must be a grader
    expect(gradersFromPaste('some words')).toBeNull();
    expect(gradersFromPaste('a: [unclosed')).toBeNull();
  });
});
