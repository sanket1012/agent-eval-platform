import { toCsv } from '../src/csv';
import { expandTrials } from '../src/expand';
import { canonicalJson, specHash } from '../src/hash';
import { ExperimentSchema, TaskSchema } from '../src/schemas';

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
