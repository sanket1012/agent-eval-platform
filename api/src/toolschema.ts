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
    rs.forEach((r, j) => {
      const n = Number('returns' in r) + Number('error' in r);
      if (n !== 1) out.push(`${where}.responses[${j}]: needs exactly one of 'returns' or 'error'`);
      if (r.when !== undefined && !isObj(r.when)) out.push(`${where}.responses[${j}].when: must be an object of argument values`);
    });
  });
  return out;
}

/** Everything about a task's tool setup that can be checked without running it. */
export function taskToolProblems(t: { tools?: unknown[]; disable_builtin_tools?: unknown; graders: Record<string, unknown>[] }): string[] {
  const out = [...toolProblems(t.tools), ...builtinNameProblems(t.disable_builtin_tools)];
  const known = new Set<string>([...(t.tools ?? []).map((x: any) => x.name as string), ...BUILTIN_TOOLS]);
  for (const g of t.graders) {
    if (g.type !== 'tool_trace') continue;
    for (const n of [...referencedTools(g)].sort()) if (!known.has(n)) out.push(`tool_trace refers to unknown tool '${n}'`);
  }
  return out;
}
