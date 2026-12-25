import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { changeGraderType, emptyTask, specToYaml, taskFromSpec, taskToSpec } from './taskForm';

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
    f.graders[1].values.criteria = [{ id: 'a', text: 'Says yes' }, { id: '', text: 'Polite' }];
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
