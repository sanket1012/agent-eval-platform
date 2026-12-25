/**
 * The mock-tool editor's form state <-> the task spec's `tools` / `disable_builtin_tools`.
 * Kept free of Vue so it can be unit-tested. The API and the worker validate again; this only gives quick, readable feedback.
 */
/** `if_state` and `effects` are optional JSON lists (stateful tools); empty = none. */
export interface ResponseForm { when: string; kind: 'returns' | 'error'; value: string; if_state?: string; effects?: string }
export interface ToolForm { name: string; description: string; parameters: string; responses: ResponseForm[] }
export interface BuiltinForm { mode: 'keep' | 'all' | 'some'; some: string[] }

export const BUILTIN_TOOLS = ['terminal', 'read_file', 'write_file', 'list_dir', 'patch', 'search_files', 'process_manage', 'memory', 'skills_list', 'skill_view', 'skill_manage'];
const NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const pretty = (v: unknown) => JSON.stringify(v, null, 2);

export const emptyResponse = (): ResponseForm => ({ when: '', kind: 'returns', value: '{}', if_state: '', effects: '' });
export const emptyTool = (): ToolForm => ({
  name: '', description: '',
  parameters: pretty({ type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }),
  responses: [emptyResponse()],
});

/** Spec -> form (used by Edit). */
export function toolsFromSpec(tools: any[] | null | undefined): ToolForm[] {
  return (tools ?? []).map((t) => ({
    name: t.name ?? '', description: t.description ?? '',
    parameters: t.parameters ? pretty(t.parameters) : '',
    responses: (t.responses ?? []).map((r: any): ResponseForm => ({
      when: r.when ? JSON.stringify(r.when) : '',
      kind: 'error' in r ? 'error' : 'returns',
      value: 'error' in r ? String(r.error) : JSON.stringify(r.returns),
      if_state: r.if_state ? JSON.stringify(r.if_state) : '', effects: r.effects ? JSON.stringify(r.effects) : '',
    })),
  }));
}

function parseJson(text: string, what: string, errors: string[]): unknown {
  try { return JSON.parse(text); } catch { errors.push(`${what} is not valid JSON`); return undefined; }
}

/** Form -> spec. Returns the tools to send and a list of readable problems (empty list = fine). */
export function toolsToSpec(forms: ToolForm[]): { tools: any[]; errors: string[] } {
  const errors: string[] = [];
  const seen = new Set<string>();
  const tools = forms.map((f, i) => {
    const label = `Tool ${i + 1}${f.name ? ` (${f.name})` : ''}`;
    const name = f.name.trim();
    if (!NAME_RE.test(name)) errors.push(`${label}: name must start with a letter and use only letters, digits, _ or -`);
    else if (BUILTIN_TOOLS.includes(name)) errors.push(`${label}: "${name}" is a built-in tool name`);
    else if (seen.has(name)) errors.push(`${label}: name is used twice`);
    seen.add(name);
    if (!f.description.trim()) errors.push(`${label}: add a description; the model only knows the tool from it`);
    const tool: any = { name, description: f.description.trim() };
    if (f.parameters.trim()) {
      const p = parseJson(f.parameters, `${label}: parameters`, errors);
      if (p !== undefined) tool.parameters = p;
    }
    if (!f.responses.length) errors.push(`${label}: add at least one response`);
    tool.responses = f.responses.map((r, j) => {
      const rl = `${label}, response ${j + 1}`;
      const out: any = {};
      if (r.when.trim()) {
        const w = parseJson(r.when, `${rl}: "when"`, errors);
        if (w !== undefined && (typeof w !== 'object' || w === null || Array.isArray(w))) errors.push(`${rl}: "when" must be a JSON object such as {"order_id": "A-100"}`);
        else if (w !== undefined) out.when = w;
      }
      for (const k of ['if_state', 'effects'] as const) {
        if (!r[k]?.trim()) continue;
        const v = parseJson(r[k], `${rl}: "${k}"`, errors);
        if (v !== undefined && !Array.isArray(v)) errors.push(`${rl}: "${k}" must be a JSON list`);
        else if (v !== undefined) out[k] = v;
      }
      if (r.kind === 'error') {
        if (!r.value.trim()) errors.push(`${rl}: write the error message`);
        out.error = r.value;
      } else {
        const v = parseJson(r.value, `${rl}: return value`, errors);
        if (v !== undefined) out.returns = v;
      }
      return out;
    });
    return tool;
  });
  return { tools, errors };
}

export function builtinFromSpec(v: unknown): BuiltinForm {
  if (v === 'all') return { mode: 'all', some: [] };
  if (Array.isArray(v) && v.length) return { mode: 'some', some: [...v] };
  return { mode: 'keep', some: [] };
}
/** null = keep all built-ins (the API removes the field). */
export const builtinToSpec = (f: BuiltinForm): 'all' | string[] | null => (f.mode === 'all' ? 'all' : f.mode === 'some' && f.some.length ? f.some : null);
