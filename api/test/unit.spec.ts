import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { toCsv } from '../src/csv';
import { expandTrials } from '../src/expand';
import { canonicalJson, specHash } from '../src/hash';
import { ExperimentSchema, TaskSchema } from '../src/schemas';
import { BUILTIN_TOOLS, SCHEMA_KEYWORDS, taskToolProblems } from '../src/toolschema';

describe('expandTrials', () => {
  const tasks = [{ hash: 't1', id: 'a' }, { hash: 't2', id: 'b' }];
  it('builds the full tasks x configs x N matrix', () => {
    const rows = expandTrials(tasks, ['c1', 'c2'], 3);
    expect(rows).toHaveLength(2 * 2 * 3);
    expect(new Set(rows.map((r) => `${r.taskId}|${r.configHash}|${r.trialIndex}`)).size).toBe(rows.length);
  });
  it('is index-major so early stopping leaves balanced coverage', () => {
    const rows = expandTrials(tasks, ['c1', 'c2'], 3);
    expect(rows.slice(0, 4).every((r) => r.trialIndex === 0)).toBe(true);
  });
  it('rejects empty designs', () => {
    expect(() => expandTrials([], ['c'], 1)).toThrow();
    expect(() => expandTrials(tasks, [], 1)).toThrow();
    expect(() => expandTrials(tasks, ['c'], 0)).toThrow();
  });
});

describe('specHash', () => {
  it('ignores key order and undefined, but not content', () => {
    expect(specHash({ a: 1, b: { x: 1, y: 2 } })).toBe(specHash({ b: { y: 2, x: 1 }, a: 1, z: undefined }));
    expect(specHash({ a: 1 })).not.toBe(specHash({ a: 2 }));
    expect(canonicalJson({ b: [1, { d: 1, c: 2 }], a: null })).toBe('{"a":null,"b":[1,{"c":2,"d":1}]}');
  });
});

describe('toCsv', () => {
  it('escapes commas, quotes, newlines and serialises objects', () => {
    const out = toCsv([{ a: 'x,y', b: 'say "hi"', c: { k: 1 }, d: null }], ['a', 'b', 'c', 'd']);
    expect(out).toBe('a,b,c,d\n"x,y","say ""hi""","{""k"":1}",\n');
  });
});

describe('schemas', () => {
  it('requires exactly one of prompt or phases and at least one grader', () => {
    const base = { id: 't', graders: [{ type: 'exact_match', expected: '1' }] };
    expect(TaskSchema.safeParse({ ...base, prompt: 'p' }).success).toBe(true);
    expect(TaskSchema.safeParse({ ...base, phases: ['a', 'b'] }).success).toBe(true);
    expect(TaskSchema.safeParse({ ...base }).success).toBe(false);
    expect(TaskSchema.safeParse({ ...base, prompt: 'p', phases: ['a'] }).success).toBe(false);
    expect(TaskSchema.safeParse({ id: 't', prompt: 'p', graders: [] }).success).toBe(false);
  });
  it('bounds experiment size', () => {
    expect(ExperimentSchema.safeParse({ name: 'e', n_trials: 0, configs: ['c'] }).success).toBe(false);
    expect(ExperimentSchema.safeParse({ name: 'e', n_trials: 5, configs: ['c'] }).success).toBe(true);
  });
});


describe('mock tools in the task schema', () => {
  const tool = (over: any = {}) => ({ name: 'echo', description: 'Echo a word.', parameters: { type: 'object', properties: { word: { type: 'string' } }, required: ['word'] },
    responses: [{ when: { word: 'hi' }, returns: { said: 'hello' } }, { error: 'unknown word' }], ...over });
  const task = (over: any = {}) => ({ id: 't', prompt: 'p', graders: [{ type: 'exact_match', expected: '1' }], ...over });
  const problems = (over: any) => { const r = TaskSchema.safeParse(task(over)); return r.success ? [] : r.error.issues.map((i) => i.message); };

  it('a task without tools keeps its exact content (and so its hash): the new fields have no defaults', () => {
    const parsed = TaskSchema.parse(task());
    expect(Object.keys(parsed)).not.toContain('tools');
    expect(Object.keys(parsed)).not.toContain('disable_builtin_tools');
    expect(specHash(parsed)).toBe(specHash(TaskSchema.parse(task({ tools: undefined }))));
  });
  it('accepts a valid tool, a no-argument tool, and disabling built-ins', () => {
    expect(problems({ tools: [tool()] })).toEqual([]);
    expect(problems({ tools: [tool({ parameters: undefined })] })).toEqual([]);
    expect(problems({ tools: [tool()], disable_builtin_tools: 'all' })).toEqual([]);
    expect(problems({ tools: [tool()], disable_builtin_tools: ['terminal', 'patch'] })).toEqual([]);
  });
  it.each([
    ['a built-in name', { tools: [tool({ name: 'terminal' })] }, /built-in/],
    ['a bad name', { tools: [tool({ name: 'bad name' })] }, /name/],
    ['duplicate names', { tools: [tool(), tool()] }, /duplicate/],
    ['no description', { tools: [tool({ description: ' ' })] }, /description/],
    ['no responses', { tools: [tool({ responses: [] })] }, /response/],
    ['both returns and error', { tools: [tool({ responses: [{ returns: 1, error: 'x' }] })] }, /exactly one/],
    ['neither returns nor error', { tools: [tool({ responses: [{ when: { word: 'a' } }] })] }, /exactly one/],
    ['a type list', { tools: [tool({ parameters: { type: 'object', properties: { w: { type: ['string', 'null'] } } } })] }, /single type/],
    ['$ref', { tools: [tool({ parameters: { type: 'object', properties: { w: { $ref: '#/x' } } } })] }, /\$ref/],
    ['a typo in disable_builtin_tools', { tools: [tool()], disable_builtin_tools: ['terminall'] }, /terminall/],
    ['a tool_trace naming an unknown tool', { tools: [tool()], graders: [{ type: 'tool_trace', steps: [{ tool: 'ecko' }] }] }, /ecko/],
    ['a tool_trace forbidding an unknown tool', { tools: [tool()], graders: [{ type: 'tool_trace', forbid: ['nope'] }] }, /nope/],
  ])('rejects %s', (_n, over, re) => {
    expect(problems(over).join(' | ')).toMatch(re as RegExp);
  });
  it('lets a tool_trace refer to declared and built-in tools', () => {
    expect(taskToolProblems({ tools: [tool()], graders: [{ type: 'tool_trace', trajectories: [{ steps: [{ tool: 'echo' }, { tool: 'terminal' }] }], forbid: [{ tool: 'echo', args: { word: 'x' } }] }] })).toEqual([]);
  });
  // The worker is the authority at run time; these lists must not drift from it.
  const py = join(__dirname, '..', '..', 'worker', 'evalworker', 'mocktools.py');
  (existsSync(py) ? it : it.skip)('keeps the built-in tool and schema keyword lists in step with the worker', () => {
    const src = readFileSync(py, 'utf8');
    const grab = (name: string) => [...(src.split(new RegExp(`${name} = frozenset\\(\\{`))[1].split('})')[0]).matchAll(/"([A-Za-z_]+)"/g)].map((m) => m[1]).sort();
    expect(grab('BUILTIN_TOOLS')).toEqual([...BUILTIN_TOOLS].sort());
    expect(grab('SCHEMA_KEYWORDS')).toEqual([...SCHEMA_KEYWORDS].sort());
  });
});
