/**
 * Checks for task-level mock tools, run when a task is saved so a bad definition is rejected with a clear message in the UI
 * instead of failing later inside a worker. The worker re-checks everything before a trial (worker/evalworker/mocktools.py);
 * the two lists below mirror that file on purpose and a test keeps them in step.
 */
export const NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

/** Built-in tool names across both harnesses. A mock tool may not reuse one; `disable_builtin_tools` must name one of them. */
export const BUILTIN_TOOLS = ['terminal', 'read_file', 'write_file', 'list_dir', 'patch', 'search_files', 'process_manage',
  'memory', 'skills_list', 'skill_view', 'skill_manage'] as const;

/** JSON Schema keywords a mock tool may use (the ones both harnesses pass to the model unchanged). */
export const SCHEMA_KEYWORDS = ['type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'description', 'title',
  'minimum', 'maximum', 'minLength', 'maxLength', 'pattern', 'minItems', 'maxItems'];
const SCHEMA_TYPES = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function schemaProblems(schema: unknown, path = 'parameters'): string[] {
  if (!isObj(schema)) return [`${path}: must be an object`];
  const out: string[] = [];
  for (const [k, v] of Object.entries(schema)) {
    if (!SCHEMA_KEYWORDS.includes(k)) out.push(`${path}: keyword '${k}' is not supported (allowed: ${[...SCHEMA_KEYWORDS].sort().join(', ')})`);
    else if (k === 'type' && !(typeof v === 'string' && SCHEMA_TYPES.includes(v))) out.push(`${path}.type ${JSON.stringify(v)}: must be one of ${[...SCHEMA_TYPES].sort().join(', ')} (a single type, not a list)`);
    else if (k === 'properties') {
      if (!isObj(v)) out.push(`${path}.properties: must be an object`);
      else for (const [pk, pv] of Object.entries(v)) out.push(...schemaProblems(pv, `${path}.properties.${pk}`));
    } else if (k === 'items') out.push(...schemaProblems(v, `${path}.items`));
    else if (k === 'required' && !(Array.isArray(v) && v.every((x) => typeof x === 'string'))) out.push(`${path}.required: must be a list of strings`);
    else if (k === 'enum' && !Array.isArray(v)) out.push(`${path}.enum: must be a list`);
  }
  return out;
}

export function builtinNameProblems(v: unknown): string[] {
  if (v === undefined || v === null || v === 'all') return [];
  if (!Array.isArray(v)) return ["disable_builtin_tools: must be 'all' or a list of built-in tool names"];
  const bad = v.filter((n) => !(BUILTIN_TOOLS as readonly string[]).includes(n as string));
  return bad.length ? [`disable_builtin_tools: unknown built-in tool(s) ${bad.map((b) => JSON.stringify(b)).join(', ')} (known: ${BUILTIN_TOOLS.join(', ')})`] : [];
}

/** Tool names a tool_trace grader refers to (steps, trajectories, forbid). */
export function referencedTools(g: Record<string, unknown>): Set<string> {
  const names = new Set<string>();
  const steps = (xs: unknown) => { if (Array.isArray(xs)) for (const s of xs) if (isObj(s) && typeof s.tool === 'string') names.add(s.tool); };
  steps(g.steps);
  if (Array.isArray(g.trajectories)) for (const t of g.trajectories) if (isObj(t)) steps(t.steps);
  if (Array.isArray(g.forbid)) for (const f of g.forbid) { if (typeof f === 'string') names.add(f); else if (isObj(f) && typeof f.tool === 'string') names.add(f.tool); }
  return names;
}

// ---- stateful mock tools (mirrors worker/evalworker/mocktools.py) ----
const SEGMENT_RE = /^(?:[A-Za-z0-9_:-]|\{[A-Za-z_][A-Za-z0-9_]*\})+$/;
const TEMPLATE_RE = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
export const EFFECT_OPS = ['set', 'delete', 'append', 'increment'] as const;
const RESPONSE_KEYS = ['when', 'returns', 'error', 'if_state', 'effects'];

/** Static check of a state path such as "orders.{order_id}.status". `props`: the tool's parameter names when {arg} templates are allowed. */
export function pathProblems(path: unknown, where: string, props?: Set<string>): string[] {
  if (typeof path !== 'string' || !path) return [`${where}: path must be a non-empty string`];
  const out: string[] = [];
  for (const seg of path.split('.')) {
    if (!SEGMENT_RE.test(seg)) { out.push(`${where}: bad path segment ${JSON.stringify(seg)} in ${JSON.stringify(path)} (letters, digits, _ - : and {argument} only, dots separate keys)`); continue; }
    for (const m of seg.matchAll(TEMPLATE_RE)) {
      if (!props) out.push(`${where}: {${m[1]}} is only allowed in a tool's paths, not here`);
      else if (!props.has(m[1])) out.push(`${where}: {${m[1]}} is not a parameter of this tool`);
    }
  }
  return out;
}

function exprProblems(v: unknown, where: string, props: Set<string>): string[] {
  if (isObj(v)) {
    const keys = Object.keys(v);
    if (keys.length === 1 && keys[0] === '$arg') return typeof v.$arg === 'string' && props.has(v.$arg) ? [] : [`${where}: $arg must name a parameter of this tool`];
    if (keys.length === 1 && keys[0] === '$state') return pathProblems(v.$state, `${where}.$state`, props);
    return Object.entries(v).flatMap(([k, x]) => exprProblems(x, `${where}.${k}`, props));
  }
  return Array.isArray(v) ? v.flatMap((x, i) => exprProblems(x, `${where}[${i}]`, props)) : [];
}

/** The stateful keys of one mock response: if_state, effects and the $arg / $state expressions. */
export function responseProblems(r: Record<string, any>, where: string, props: Set<string>): string[] {
  const out: string[] = [];
  for (const k of Object.keys(r)) if (!RESPONSE_KEYS.includes(k)) out.push(`${where}: unknown key '${k}' (allowed: ${[...RESPONSE_KEYS].sort().join(', ')})`);
  let conds = r.if_state ?? [];
  if (!Array.isArray(conds)) { out.push(`${where}.if_state: must be a list of conditions`); conds = []; }
  conds.forEach((c: any, i: number) => {
    const w = `${where}.if_state[${i}]`;
    if (!isObj(c) || Object.keys(c).some((k) => !['path', 'equals', 'exists'].includes(k)) || ('equals' in c) === ('exists' in c)) { out.push(`${w}: needs \`path\` and exactly one of \`equals\` or \`exists\``); return; }
    out.push(...pathProblems(c.path, w, props));
    if ('exists' in c && typeof c.exists !== 'boolean') out.push(`${w}.exists: must be true or false`);
    if ('equals' in c) out.push(...exprProblems(c.equals, `${w}.equals`, props));
  });
  let effects = r.effects ?? [];
  if (!Array.isArray(effects)) { out.push(`${where}.effects: must be a list`); effects = []; }
  if (effects.length && 'error' in r) out.push(`${where}: an error response cannot have effects (only a successful call changes state)`);
  effects.forEach((e: any, i: number) => {
    const w = `${where}.effects[${i}]`;
    const ops = EFFECT_OPS.filter((k) => isObj(e) && k in e);
    if (!isObj(e) || ops.length !== 1) { out.push(`${w}: needs exactly one of ${EFFECT_OPS.join(', ')}`); return; }
    const op = ops[0];
    const allowed = { set: ['set', 'to'], delete: ['delete'], append: ['append', 'value'], increment: ['increment', 'by'] }[op];
    const extra = Object.keys(e).filter((k) => !allowed.includes(k));
    if (extra.length) out.push(`${w}: unknown key(s) ${JSON.stringify(extra)} for ${op}`);
    out.push(...pathProblems(e[op], w, props));
    const needK = ({ set: 'to', append: 'value' } as Record<string, string>)[op];
    if (needK && !(needK in e)) out.push(`${w}: ${op} needs \`${needK}\``);
    for (const k of ['to', 'value']) if (k in e) out.push(...exprProblems(e[k], `${w}.${k}`, props));
    if (op === 'increment' && 'by' in e && (typeof e.by !== 'number' || !Number.isFinite(e.by))) out.push(`${w}.by: must be a number`);
  });
  if ('returns' in r) out.push(...exprProblems(r.returns, `${where}.returns`, props));
  return out;
}

export function stateProblems(state: unknown): string[] {
  if (state === undefined || state === null) return [];
  if (!isObj(state)) return ['initial_state: must be an object'];
  return [];
}

export function toolProblems(tools: unknown[] | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  (tools ?? []).forEach((raw, i) => {
    const t = raw as Record<string, any>;
    let where = `tools[${i}]`;
    if (!NAME_RE.test(t.name)) { out.push(`${where}.name: must match ${NAME_RE.source}`); return; }
    where = `tool '${t.name}'`;
    if (seen.has(t.name)) out.push(`${where}: duplicate name`);
    seen.add(t.name);
    if ((BUILTIN_TOOLS as readonly string[]).includes(t.name)) out.push(`${where}: clashes with a built-in tool name`);
    if (!String(t.description ?? '').trim()) out.push(`${where}: needs a description (the model only knows the tool from it)`);
    out.push(...schemaProblems(t.parameters ?? { type: 'object', properties: {} }).map((p) => `${where}: ${p}`));
    const rs: any[] = t.responses ?? [];
    if (!rs.length) out.push(`${where}: needs at least one response`);
    const props = new Set(Object.keys(isObj(t.parameters?.properties) ? t.parameters.properties : {}));
    rs.forEach((r, j) => {
      const n = Number('returns' in r) + Number('error' in r);
      if (n !== 1) out.push(`${where}.responses[${j}]: needs exactly one of 'returns' or 'error'`);
      if (r.when !== undefined && !isObj(r.when)) out.push(`${where}.responses[${j}].when: must be an object of argument values`);
      out.push(...responseProblems(r, `${where}.responses[${j}]`, props));
    });
  });
  return out;
}

/** Everything about a task's tool setup that can be checked without running it. */
export function taskToolProblems(t: { tools?: unknown[]; disable_builtin_tools?: unknown; initial_state?: unknown; graders: Record<string, unknown>[] }): string[] {
  const out = [...toolProblems(t.tools), ...builtinNameProblems(t.disable_builtin_tools), ...stateProblems(t.initial_state)];
  const stateful = t.initial_state !== undefined || (t.tools ?? []).some((x: any) => (x.responses ?? []).some((r: any) => 'if_state' in r || 'effects' in r || JSON.stringify(r.returns ?? null).includes('"$state"')));
  if (t.graders.some((g) => g.type === 'state_equals') && !stateful) out.push('state_equals needs stateful mock tools (an `initial_state`, or tools with `if_state` / `effects`)');
  const known = new Set<string>([...(t.tools ?? []).map((x: any) => x.name as string), ...BUILTIN_TOOLS]);
  for (const g of t.graders) {
    if (g.type !== 'tool_trace') continue;
    for (const n of [...referencedTools(g)].sort()) if (!known.has(n)) out.push(`tool_trace refers to unknown tool '${n}'`);
  }
  return out;
}
