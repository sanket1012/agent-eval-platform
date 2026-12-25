/**
 * Validation of a task's grader list, run when a task is saved. Mirrors worker/evalworker/graders/validation.py (which re-checks before
 * every trial); test/graders.spec.ts keeps the two in step by running every seeded task and a table of bad specs through this file.
 */
import { pathProblems } from './toolschema';

export const GRADER_TYPES = ['exact_match', 'file_equals', 'file_contains', 'file_exists', 'json_equals', 'text_stats', 'pytest', 'llm_judge', 'tool_trace', 'state_equals'] as const;
const COMMON = ['type', 'weight', 'required'];
const KEYS: Record<string, string[]> = {
  exact_match: ['expected', 'normalize', 'contains'],
  file_equals: ['path', 'expected', 'normalize'],
  file_contains: ['path', 'regex', 'text', 'negate'],
  file_exists: ['path', 'exists'],
  json_equals: ['path', 'expected', 'subset'],
  text_stats: ['path', 'min_words', 'max_words', 'max_lines'],
  pytest: ['files', 'args', 'timeout_s'],
  llm_judge: ['source', 'criteria', 'material_files', 'grounding', 'pass_threshold', 'model', 'task_context'],
  tool_trace: ['scope', 'trajectories', 'steps', 'forbid', 'max_extra_calls', 'max_invalid_calls'],
  state_equals: ['path', 'expected', 'subset', 'exists'],
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isCount = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0;
const isStr = (x: unknown): x is string => typeof x === 'string';
const isBool = (x: unknown): x is boolean => typeof x === 'boolean';

/** null when `p` is a relative path that stays inside the workspace. */
export function pathProblem(p: unknown): string | null {
  if (!isStr(p) || !p.trim()) return 'must be a non-empty string';
  if (p.includes('\0') || p.length > 255) return 'is not a valid path';
  if (p.startsWith('/') || p.startsWith('~') || p.split('/').includes('..')) return `${JSON.stringify(p)} must be a relative path inside the workspace (no leading /, ~ or ..)`;
  return null;
}

/**
 * The worker compiles these with Python's `re`; this is JavaScript. Python-only spellings that tasks use are translated first (leading inline
 * flags like (?i), named groups (?P<n>...)). A pattern only Python accepts would be rejected here, and one only JavaScript accepts is caught
 * by the worker's own check before the trial starts.
 */
export function regexProblem(rx: string): string | null {
  const js = rx.replace(/^\(\?[aiLmsux]+\)/, '').replace(/\(\?P</g, '(?<').replace(/\(\?P=(\w+)\)/g, '\\k<$1>');
  try { new RegExp(js); return null; } catch (e) { return (e as Error).message; }
}

const need = (g: Record<string, unknown>, k: string, ok: (x: unknown) => boolean, what: string, where: string, out: string[]) => {
  if (!(k in g)) out.push(`${where}: \`${k}\` is required`); else if (!ok(g[k])) out.push(`${where}: \`${k}\` must be ${what}`);
};
const opt = (g: Record<string, unknown>, k: string, ok: (x: unknown) => boolean, what: string, where: string, out: string[]) => {
  if (k in g && !ok(g[k])) out.push(`${where}: \`${k}\` must be ${what}`);
};
const pathField = (g: Record<string, unknown>, where: string, out: string[], required = true) => {
  if (!('path' in g)) { if (required) out.push(`${where}: \`path\` is required`); return; }
  const m = pathProblem(g.path);
  if (m) out.push(`${where}: \`path\` ${m}`);
};

function traceProblems(g: Record<string, unknown>, where: string, out: string[]) {
  if ('scope' in g && g.scope !== 'mock' && g.scope !== 'all') out.push(`${where}: \`scope\` must be 'mock' or 'all'`);
  if (('trajectories' in g) === ('steps' in g)) out.push(`${where}: give exactly one of \`steps\` or \`trajectories\``);
  let trajs: unknown = 'trajectories' in g ? g.trajectories : [{ steps: g.steps }];
  if (!Array.isArray(trajs) || !trajs.length) { out.push(`${where}: \`trajectories\` must be a non-empty list`); trajs = []; }
  (trajs as unknown[]).forEach((t, ti) => {
    const w = 'trajectories' in g ? `${where}.trajectories[${ti}]` : where;
    if (!isObj(t) || !Array.isArray(t.steps) || !t.steps.length) { out.push(`${w}: needs a non-empty \`steps\` list`); return; }
    const extra = Object.keys(t).filter((k) => !['name', 'ordered', 'steps'].includes(k));
    if (extra.length) out.push(`${w}: unknown key(s) ${JSON.stringify(extra)}`);
    if ('ordered' in t && !isBool(t.ordered)) out.push(`${w}: \`ordered\` must be true or false`);
    t.steps.forEach((st: unknown, si: number) => {
      const sw = `${w}.steps[${si}]`;
      if (!isObj(st) || !isStr(st.tool) || !st.tool) { out.push(`${sw}: needs a \`tool\` name`); return; }
      const bad = Object.keys(st).filter((k) => !['tool', 'args', 'allow_error'].includes(k));
      if (bad.length) out.push(`${sw}: unknown key(s) ${JSON.stringify(bad)}`);
      if ('args' in st && !isObj(st.args)) out.push(`${sw}: \`args\` must be an object`);
      if ('allow_error' in st && !isBool(st.allow_error)) out.push(`${sw}: \`allow_error\` must be true or false`);
    });
  });
  if ('forbid' in g) {
    if (!Array.isArray(g.forbid)) out.push(`${where}: \`forbid\` must be a list`);
    else for (const f of g.forbid) if (!(isStr(f) || (isObj(f) && isStr(f.tool) && Object.keys(f).every((k) => k === 'tool' || k === 'args') && (!('args' in f) || isObj(f.args))))) out.push(`${where}: each \`forbid\` entry must be a tool name or {tool, args}`);
  }
  for (const k of ['max_extra_calls', 'max_invalid_calls']) opt(g, k, isCount, 'a non-negative integer', where, out);
}

export function graderProblems(g: unknown, i = 0): string[] {
  if (!isObj(g)) return [`graders[${i}]: must be an object`];
  const t = g.type;
  if (!isStr(t) || !(GRADER_TYPES as readonly string[]).includes(t)) return [`graders[${i}]: unknown grader type ${JSON.stringify(t)} (supported: ${GRADER_TYPES.join(', ')})`];
  const where = `graders[${i}] (${t})`;
  const out: string[] = [];
  opt(g, 'weight', (x) => isNum(x) && x > 0, 'a positive, finite number', where, out);
  opt(g, 'required', isBool, 'true or false', where, out);
  const allowed = [...COMMON, ...KEYS[t]];
  const extra = Object.keys(g).filter((k) => !allowed.includes(k));
  if (extra.length) out.push(`${where}: unknown key(s) ${JSON.stringify(extra.sort())} (allowed: ${[...allowed].sort().join(', ')})`);
  switch (t) {
    case 'exact_match':
      need(g, 'expected', (x) => isStr(x) || isNum(x), 'a string or number', where, out);
      for (const k of ['normalize', 'contains']) opt(g, k, isBool, 'true or false', where, out);
      break;
    case 'file_equals':
      pathField(g, where, out); need(g, 'expected', isStr, 'a string', where, out); opt(g, 'normalize', isBool, 'true or false', where, out);
      break;
    case 'file_contains':
      pathField(g, where, out);
      if (('regex' in g) === ('text' in g)) out.push(`${where}: give exactly one of \`regex\` or \`text\``);
      if ('regex' in g) {
        if (!isStr(g.regex)) out.push(`${where}: \`regex\` must be a string`);
        else { const m = regexProblem(g.regex); if (m) out.push(`${where}: \`regex\` is not a valid regular expression (${m})`); }
      }
      opt(g, 'text', (x) => isStr(x) && x !== '', 'a non-empty string', where, out); opt(g, 'negate', isBool, 'true or false', where, out);
      break;
    case 'file_exists':
      pathField(g, where, out); opt(g, 'exists', isBool, 'true or false', where, out);
      break;
    case 'json_equals':
      pathField(g, where, out);
      if (!('expected' in g)) out.push(`${where}: \`expected\` is required`);
      opt(g, 'subset', isBool, 'true or false', where, out);
      if (g.subset === true && !isObj(g.expected)) out.push(`${where}: \`subset: true\` needs an object as \`expected\``);
      break;
    case 'text_stats':
      pathField(g, where, out, false);
      for (const k of ['min_words', 'max_words', 'max_lines']) opt(g, k, isCount, 'a non-negative integer', where, out);
      if (!['min_words', 'max_words', 'max_lines'].some((k) => k in g)) out.push(`${where}: needs at least one of min_words, max_words, max_lines (otherwise it can never fail)`);
      if (isCount(g.min_words) && isCount(g.max_words) && g.min_words > g.max_words) out.push(`${where}: min_words is larger than max_words`);
      break;
    case 'pytest': {
      const files = 'files' in g ? g.files : {};        // empty / absent: run the tests the agent's own workspace contains
      if (!isObj(files)) out.push(`${where}: \`files\` must be an object of test file path -> content`);
      else if (Object.keys(files).length) {
        for (const [n, c] of Object.entries(files)) {
          const m = pathProblem(n);
          if (m) out.push(`${where}: test file name ${m}`);
          if (!isStr(c)) out.push(`${where}: content of ${JSON.stringify(n)} must be a string`);
        }
        if (!Object.values(files).some((c) => isStr(c) && /^\s*(?:async\s+)?def\s+test/m.test(c))) out.push(`${where}: none of the files defines a test function (def test_...)`);
      }
      opt(g, 'args', (x) => Array.isArray(x) && x.every(isStr), 'a list of strings', where, out);
      opt(g, 'timeout_s', (x) => isNum(x) && x > 0, 'a positive number', where, out);
      break;
    }
    case 'tool_trace':
      traceProblems(g, where, out);
      break;
    case 'state_equals':
      opt(g, 'path', (x) => isStr(x) && pathProblems(x, 'path').length === 0, 'a dotted state path such as orders.ORD-1.status', where, out);
      opt(g, 'subset', isBool, 'true or false', where, out); opt(g, 'exists', isBool, 'true or false', where, out);
      if (g.exists === false) {
        if ('expected' in g) out.push(`${where}: \`exists: false\` takes no \`expected\``);
        if (!('path' in g)) out.push(`${where}: \`exists: false\` needs a \`path\``);
      } else if (!('expected' in g)) out.push(`${where}: \`expected\` is required (or \`exists: false\`)`);
      if (g.subset === true && !isObj(g.expected)) out.push(`${where}: \`subset: true\` needs an object as \`expected\``);
      break;
  }
  return out;
}

export function gradersProblems(graders: unknown): string[] {
  if (!Array.isArray(graders) || !graders.length) return ['graders: a task needs at least one grader'];
  const out = graders.flatMap((g, i) => graderProblems(g, i));
  if (!graders.some((g) => isObj(g) && (g.required ?? true) === true)) out.push('graders: at least one grader must be required (otherwise every run passes)');
  if (graders.filter((g) => isObj(g) && g.type === 'tool_trace').length > 1) out.push('graders: at most one tool_trace grader per task (list alternative trajectories inside it with `trajectories`)');
  return out;
}
