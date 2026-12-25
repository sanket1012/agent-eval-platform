import { existsSync, readdirSync, readFileSync } from 'fs';
import { load } from 'js-yaml';
import { join } from 'path';
import { GRADER_TYPES, gradersProblems, graderProblems } from '../src/graderschema';
import { TaskSchema } from '../src/schemas';

const GOOD = { type: 'exact_match', expected: 'k' };
const bad = (g: unknown) => gradersProblems([g, GOOD]);
const task = (over: Record<string, unknown>) => ({ id: 't', prompt: 'p', graders: [GOOD], ...over });
const issues = (t: unknown) => { const r = TaskSchema.safeParse(t); return r.success ? [] : r.error.issues.map((i) => i.message); };

describe('grader specifications are validated when a task is saved', () => {
  it.each([
    [{ type: 'nonsense' }, 'unknown grader type'], ['exact_match', 'must be an object'],
    [{ type: 'exact_match' }, '`expected` is required'], [{ type: 'exact_match', expected: ['a'] }, 'string or number'], [{ type: 'exact_match', expected: true }, 'string or number'],
    [{ type: 'exact_match', expected: 'x', expectd: 1 }, 'unknown key'],
    [{ type: 'file_equals', expected: 'x' }, '`path` is required'], [{ type: 'file_equals', path: '/etc/passwd', expected: 'x' }, 'relative path'],
    [{ type: 'file_equals', path: '../x', expected: 'x' }, 'relative path'], [{ type: 'file_equals', path: '~/x', expected: 'x' }, 'relative path'], [{ type: 'file_equals', path: '', expected: 'x' }, 'non-empty'],
    [{ type: 'file_contains', path: 'a' }, 'exactly one of `regex` or `text`'], [{ type: 'file_contains', path: 'a', regex: '(' }, 'valid regular expression'],
    [{ type: 'file_contains', path: 'a', regex: 3 }, 'must be a string'], [{ type: 'file_contains', path: 'a', regex: 'x', negate: 'yes' }, 'true or false'],
    [{ type: 'file_exists', path: 'a', exists: 1 }, 'true or false'], [{ type: 'json_equals', path: 'a' }, '`expected` is required'],
    [{ type: 'json_equals', path: 'a', expected: 1, subset: true }, 'needs an object'], [{ type: 'text_stats' }, 'at least one of'],
    [{ type: 'text_stats', max_words: -1 }, 'non-negative integer'], [{ type: 'text_stats', min_words: 9, max_words: 2 }, 'larger than'], [{ type: 'text_stats', max_words: true }, 'non-negative integer'],
    [{ type: 'pytest', files: [] }, 'must be an object'], [{ type: 'pytest', files: { 't.py': 'x = 1' } }, 'defines a test function'],
    [{ type: 'pytest', files: { '../t.py': 'def test_a(): pass' } }, 'relative path'], [{ type: 'pytest', files: { 't.py': 'def test_a(): pass' }, timeout_s: 0 }, 'positive'],
    [{ type: 'exact_match', expected: 'x', weight: 0 }, 'positive, finite'], [{ type: 'exact_match', expected: 'x', weight: -1 }, 'positive, finite'],
    [{ type: 'exact_match', expected: 'x', weight: Infinity }, 'positive, finite'], [{ type: 'exact_match', expected: 'x', weight: NaN }, 'positive, finite'],
    [{ type: 'exact_match', expected: 'x', weight: true }, 'positive, finite'], [{ type: 'exact_match', expected: 'x', weight: '2' }, 'positive, finite'],
    [{ type: 'exact_match', expected: 'x', required: 'true' }, 'true or false'], [{ type: 'exact_match', expected: 'x', required: 1 }, 'true or false'],
    [{ type: 'tool_trace' }, 'exactly one of `steps` or `trajectories`'], [{ type: 'tool_trace', steps: [] }, 'non-empty'], [{ type: 'tool_trace', steps: [{ args: {} }] }, 'needs a `tool` name'],
    [{ type: 'tool_trace', steps: [{ tool: 'a', allow_error: 'x' }] }, 'true or false'], [{ type: 'tool_trace', steps: [{ tool: 'a' }], scope: 'some' }, 'scope'],
    [{ type: 'tool_trace', steps: [{ tool: 'a' }], max_extra_calls: -1 }, 'non-negative'], [{ type: 'tool_trace', steps: [{ tool: 'a' }], forbid: [3] }, 'forbid'],
    [{ type: 'state_equals', path: 'a' }, '`expected` is required'], [{ type: 'state_equals', path: 'a..b', expected: 1 }, 'dotted state path'],
    [{ type: 'state_equals', exists: false }, 'needs a `path`'], [{ type: 'state_equals', path: 'a', exists: false, expected: 1 }, 'takes no `expected`'],
    [{ type: 'state_equals', path: 'a', expected: 1, subset: true }, 'needs an object'],
  ])('%j -> %s', (g, fragment) => { expect(bad(g).join('\n')).toContain(fragment); });

  it('accepts well-formed graders of every type', () => {
    for (const g of [
      { type: 'exact_match', expected: 42, weight: 2.5, required: false }, { type: 'file_equals', path: 'a.txt', expected: 'x' }, { type: 'file_contains', path: 'a', regex: '^\\d+$' },
      { type: 'file_exists', path: 'a/b', exists: false }, { type: 'json_equals', path: 'o.json', expected: { a: 1 }, subset: true }, { type: 'text_stats', max_words: 5 },
      { type: 'pytest', files: { 'tests/test_x.py': 'def test_a():\n    assert 1\n' }, args: ['-k', 'a'] }, { type: 'pytest', files: {} },
      { type: 'tool_trace', steps: [{ tool: 'a', args: { x: 1 }, allow_error: true }], forbid: ['b', { tool: 'c', args: { y: 2 } }], max_extra_calls: 0 },
      { type: 'state_equals', path: 'a.b-1', expected: [1, 2] }, { type: 'state_equals', path: 'a', exists: false },
    ]) expect(graderProblems(g)).toEqual([]);
  });

  it('needs at least one required grader, and at most one tool_trace', () => {
    expect(gradersProblems([{ ...GOOD, required: false }]).join()).toContain('at least one grader must be required');
    expect(gradersProblems([{ ...GOOD, required: false }, GOOD])).toEqual([]);
    const tt = { type: 'tool_trace', steps: [{ tool: 'a' }] };
    expect(gradersProblems([tt, tt, GOOD]).join()).toContain('at most one tool_trace');
    expect(gradersProblems([]).length).toBe(1);
  });

  it('rejects an invalid task at save time with the reason', () => {
    expect(issues(task({ graders: [{ type: 'file_contains', path: 'a', regex: '(' }] })).join()).toContain('regular expression');
    expect(issues(task({ graders: [{ type: 'exact_match', expected: 'x', weight: -2 }] })).join()).toContain('positive, finite');
    expect(issues(task({}))).toEqual([]);
  });
});

describe('stateful mock tools are validated when a task is saved', () => {
  const tool = (resp: Record<string, unknown>) => ({ name: 't', description: 'd', parameters: { type: 'object', properties: { x: { type: 'string' } } }, responses: [resp] });
  it('accepts a complete stateful task', () => {
    expect(issues(task({
      initial_state: { orders: { 'ORD-1': { status: 'confirmed' } } },
      tools: [tool({ if_state: [{ path: 'orders.{x}.status', equals: 'confirmed' }], effects: [{ set: 'orders.{x}.status', to: 'cancelled' }], returns: { id: { $arg: 'x' }, s: { $state: 'orders.{x}.status' } } })],
      graders: [{ type: 'state_equals', path: 'orders.ORD-1.status', expected: 'cancelled' }],
    }))).toEqual([]);
  });
  it.each([
    [{ if_state: [{ path: 'a' }], returns: 1 }, 'exactly one of `equals` or `exists`'], [{ effects: [{ set: 'a' }], returns: 1 }, 'needs `to`'],
    [{ effects: [{ set: 'a', to: 1, x: 2 }], returns: 1 }, 'unknown key'], [{ effects: [{ set: 'a', to: 1 }], error: 'no' }, 'cannot have effects'],
    [{ effects: [{ set: 'a..b', to: 1 }], returns: 1 }, 'bad path segment'], [{ effects: [{ set: '{nope}.a', to: 1 }], returns: 1 }, 'not a parameter'],
    [{ returns: { $arg: 'nope' } }, '$arg must name a parameter'], [{ returns: 1, surprise: true }, 'Unrecognized key'], [{ effects: [{ increment: 'a', by: true }], returns: 1 }, 'must be a number'],
  ])('%j -> %s', (resp, fragment) => { expect(issues(task({ tools: [tool(resp)] })).join('\n')).toContain(fragment); });
  it('state_equals needs stateful tools', () => {
    expect(issues(task({ graders: [{ type: 'state_equals', path: 'a', expected: 1 }], tools: [tool({ returns: 1 })] })).join()).toContain('needs stateful mock tools');
  });
  it('a task without any of this keeps exactly the shape it had (no new defaults)', () => {
    const r = TaskSchema.parse(task({}));
    expect(Object.keys(r)).not.toContain('initial_state');
  });
});

describe('session: separate phases (default) or one shared conversation', () => {
  it('accepts session: shared on a phased task and keeps it', () => {
    const r = TaskSchema.parse(task({ prompt: undefined, phases: ['a', 'b'], session: 'shared' }));
    expect(r.session).toBe('shared');
  });
  it('rejects any other value', () => { expect(issues(task({ prompt: undefined, phases: ['a', 'b'], session: 'sticky' })).join()).toContain("'shared'"); });
  it('a task that does not set it gains no key, so its content hash is unchanged', () => {
    expect(Object.keys(TaskSchema.parse(task({})))).not.toContain('session');
  });
});

describe('the seeded tasks and the worker agree', () => {
  const dir = join(__dirname, '..', '..', 'tasks');
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)) : [];
  (files.length ? it.each(files) : it.skip.each(['(no tasks dir)']))('%s is valid', (f) => {
    const raw = load(readFileSync(join(dir, f), 'utf8')) as Record<string, unknown>;
    delete raw.reference;
    expect(issues(raw)).toEqual([]);
  });
  const py = join(__dirname, '..', '..', 'worker', 'evalworker', 'graders', 'validation.py');
  (existsSync(py) ? it : it.skip)('lists the same grader types as the worker', () => {
    const src = readFileSync(py, 'utf8');
    const list = [...src.match(/GRADER_TYPES = \(([^)]*)\)/)![1].matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
    expect(list).toEqual([...GRADER_TYPES]);
  });
});
