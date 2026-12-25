/**
 * The "Add task" form's state <-> the task spec (and its YAML). Kept free of Vue so it can be unit-tested.
 * The form is the single source of truth: the YAML on the right is generated from it and is exactly what gets saved.
 * The API validates again; this only gives quick, readable feedback and says which required keys are still missing.
 */
import { dump, load } from 'js-yaml';
import { toolsFromSpec, toolsToSpec, builtinFromSpec, builtinToSpec, type BuiltinForm, type ToolForm } from './toolForm';

export type FieldKind = 'text' | 'textarea' | 'number' | 'bool' | 'json' | 'list' | 'criteria' | 'files' | 'select' | 'source';
export interface FieldDef {
  key: string; label: string; kind: FieldKind;
  required?: boolean;           // must be filled
  alwaysEmit?: boolean;         // the key is written even when empty (the worker reads it unconditionally)
  default?: boolean | string;   // value the platform assumes when the key is left out (bools: only written when different)
  hint?: string; placeholder?: string; options?: string[];
  into?: string;                // written under this key of the grader (for example `grounding`) instead of at its top level
}
export interface GraderDef { type: string; label: string; blurb: string; fields: FieldDef[]; oneOf?: string[] }

export const JUDGE_DIMENSIONS = ['factual_correctness', 'completeness', 'relevance', 'groundedness', 'custom'] as const;
export const DIMENSION_LABELS: Record<string, string> = { factual_correctness: 'Factual correctness', completeness: 'Completeness', relevance: 'Relevance', groundedness: 'Groundedness', custom: 'Custom' };
/** `explicit` = keys the loaded spec spelled out although they equal the default; written back so an unchanged edit keeps its hash. `rest` = keys the form has no field for. */
export interface Criterion { id: string; text: string; dimension: string; required: boolean; explicit?: string[]; rest?: Record<string, unknown> }
/** "What to judge" is stored as one string: final_response, or file:<path>. The editor shows it as a choice plus a path. */
export const sourceKind = (v: string): 'final_response' | 'file' => (v.startsWith('file:') ? 'file' : 'final_response');
export const sourcePath = (v: string): string => (v.startsWith('file:') ? v.slice(5) : '');
export const makeSource = (kind: string, path: string): string => (kind === 'file' ? `file:${path}` : 'final_response');
export const newCriterion = (): Criterion => ({ id: '', text: '', dimension: 'custom', required: false });
export interface FileRow { path: string; content: string }
export type FieldValue = string | boolean | Criterion[] | FileRow[];

const path = (hint = 'Relative to the agent workspace, for example answer.txt'): FieldDef => ({ key: 'path', label: 'File path', kind: 'text', required: true, placeholder: 'answer.txt', hint });
const normalize: FieldDef = { key: 'normalize', label: 'Ignore case and extra whitespace', kind: 'bool', default: true };

export const GRADER_DEFS: GraderDef[] = [
  { type: 'exact_match', label: 'exact_match', blurb: 'The final reply equals an expected string.', fields: [
    { key: 'expected', label: 'Expected reply', kind: 'text', required: true }, normalize,
    { key: 'contains', label: 'Also accept a longer reply that contains the expected value as a whole word', kind: 'bool', default: false }] },
  { type: 'file_equals', label: 'file_equals', blurb: 'A file in the workspace has exactly this content.', fields: [
    path(), { key: 'expected', label: 'Expected content', kind: 'textarea', required: true }, normalize] },
  { type: 'file_contains', label: 'file_contains', blurb: 'A file matches a regular expression or contains some text.', oneOf: ['regex', 'text'], fields: [
    path(), { key: 'regex', label: 'Regular expression', kind: 'text', placeholder: '\\b42\\b', hint: 'Give a regex or a plain text, one of the two' },
    { key: 'text', label: 'Plain text', kind: 'text' }, { key: 'negate', label: 'Must NOT contain it', kind: 'bool', default: false }] },
  { type: 'file_exists', label: 'file_exists', blurb: 'A file exists (or must not exist).', fields: [
    path(), { key: 'exists', label: 'File must exist', kind: 'bool', default: true }] },
  { type: 'json_equals', label: 'json_equals', blurb: 'A JSON file equals the expected JSON.', fields: [
    path('A JSON file, for example result.json'), { key: 'expected', label: 'Expected JSON', kind: 'json', required: true, placeholder: '{"total": 42}' },
    { key: 'subset', label: 'Extra keys in the file are fine', kind: 'bool', default: false }] },
  { type: 'text_stats', label: 'text_stats', blurb: 'Length limits on a file or on the final reply.', fields: [
    { key: 'path', label: 'File path', kind: 'text', hint: 'Leave empty to check the final reply' },
    { key: 'min_words', label: 'Min words', kind: 'number' }, { key: 'max_words', label: 'Max words', kind: 'number' }, { key: 'max_lines', label: 'Max lines', kind: 'number' }] },
  { type: 'pytest', label: 'pytest', blurb: 'Hidden tests, added after the agent finishes and run on a copy of its workspace.', fields: [
    { key: 'files', label: 'Hidden test files', kind: 'files', alwaysEmit: true, hint: 'The agent never sees these. Leave empty to run only the project\'s own tests (name them under pytest arguments)' },
    { key: 'args', label: 'Extra pytest arguments', kind: 'list', hint: 'One per line, optional' },
    { key: 'timeout_s', label: 'Timeout (s)', kind: 'number', placeholder: '60' }] },
  { type: 'llm_judge', label: 'llm_judge', blurb: 'A second model checks a rubric of yes/no criteria, each with a dimension.', fields: [
    { key: 'source', label: 'What to judge', kind: 'source', default: 'final_response', hint: 'The agent\'s final reply, or a file it writes' },
    { key: 'criteria', label: 'Criteria', kind: 'criteria', required: true, hint: 'Each is met or not met; a required one must be met for the grader to pass. Write it so a stranger could check it' },
    { key: 'material_files', label: 'Reference files the judge may read', kind: 'list', hint: 'Task files, one name per line, optional. Used for factual correctness and groundedness' },
    { key: 'tool_responses', into: 'grounding', label: 'Tool responses the judge may use', kind: 'list', hint: 'What tools really returned in the trial: tool names one per line, or all. Optional' },
    { key: 'reference_data', into: 'grounding', label: 'Trusted reference data', kind: 'textarea', hint: 'Text the answer must stay faithful to. Hidden from the agent. Optional' },
    { key: 'pass_threshold', label: 'Pass threshold (share of applicable criteria met)', kind: 'number', placeholder: '1' }] },
  { type: 'tool_trace', label: 'tool_trace', blurb: 'Checks which mock tools were called, with which arguments and in which order.', oneOf: ['steps', 'trajectories'], fields: [
    { key: 'scope', label: 'Which calls count', kind: 'select', options: ['mock', 'all'], default: 'mock', hint: 'mock = only this task\'s mock tools' },
    { key: 'steps', label: 'Expected steps (JSON list)', kind: 'json', placeholder: '[{"tool": "lookup_order", "args": {"order_id": "A-100"}}]', hint: 'One trajectory. Give steps or trajectories' },
    { key: 'trajectories', label: 'Alternative trajectories (JSON list)', kind: 'json', placeholder: '[{"name": "a", "steps": [...]}, {"name": "b", "steps": [...]}]', hint: 'Several valid ways; the best match is used' },
    { key: 'forbid', label: 'Forbidden tools (JSON list)', kind: 'json', placeholder: '["cancel_order"]' },
    { key: 'max_extra_calls', label: 'Max unnecessary calls', kind: 'number' }, { key: 'max_invalid_calls', label: 'Max invalid calls', kind: 'number' }] },
  { type: 'state_equals', label: 'state_equals', blurb: 'The REAL final state of the task\'s stateful mock tools, checked independently of what the agent said or any tool replied.', fields: [
    { key: 'path', label: 'State path', kind: 'text', placeholder: 'orders.ORD-101.status', hint: 'Dotted keys into the state. Leave empty for the whole state' },
    { key: 'expected', label: 'Expected value (JSON)', kind: 'json', placeholder: '"cancelled"', hint: 'Compared strictly: true is not 1' },
    { key: 'subset', label: 'Extra keys in the state are fine (objects only)', kind: 'bool', default: false },
    { key: 'exists', label: 'The path must exist (untick to require that it is absent)', kind: 'bool', default: true }] },
];
export const CUSTOM = 'other';
export const graderDef = (type: string) => GRADER_DEFS.find((d) => d.type === type);

/** `explicit` = keys the loaded spec spelled out even though they equal the default; they are written back so an unchanged edit keeps its hash. */
export interface GraderForm { type: string; customType: string; values: Record<string, FieldValue>; weight: string; required: boolean; extra: string; explicit: string[] }
export interface TaskForm {
  id: string; category: string; description: string; difficulty: '' | 'easy' | 'medium' | 'hard'; tags: string;
  promptMode: 'prompt' | 'phases'; prompt: string; phases: string[];
  files: FileRow[]; graders: GraderForm[]; maxSteps: string; timeoutS: string;
  tools: ToolForm[]; builtin: BuiltinForm;
  extra: Record<string, unknown>;     // top-level keys the form has no field for (for example `reference`), kept as they are
}

const emptyValue = (f: FieldDef): FieldValue =>
  f.kind === 'bool' ? !!f.default : f.kind === 'criteria' ? [newCriterion()] : f.kind === 'files' ? [{ path: '', content: '' }] : f.kind === 'select' || f.kind === 'source' ? String(f.default ?? '') : '';
export function emptyGrader(type = 'exact_match'): GraderForm {
  const d = graderDef(type);
  return { type, customType: '', values: Object.fromEntries((d?.fields ?? []).map((f) => [f.key, emptyValue(f)])), weight: '', required: true, extra: '', explicit: [] };
}
export const emptyTask = (): TaskForm => ({
  id: '', category: '', description: '', difficulty: '', tags: '', promptMode: 'prompt', prompt: '', phases: [''],
  files: [], graders: [emptyGrader()], maxSteps: '', timeoutS: '', tools: [], builtin: { mode: 'keep', some: [] }, extra: {},
});
/** Switching the grader type keeps the shared scoring fields but starts the type's own fields from scratch. */
export function changeGraderType(g: GraderForm, type: string) { Object.assign(g, emptyGrader(type), { weight: g.weight, required: g.required, explicit: [] }); }

// ---------- form -> spec ----------
const num = (s: string, what: string, errors: string[], { int = false, min = 0 } = {}): number | undefined => {
  if (!s.trim()) return undefined;
  const n = Number(s);
  if (!Number.isFinite(n) || n < min || (int && !Number.isInteger(n))) { errors.push(`${what}: enter ${int ? 'a whole number' : 'a number'} of ${min} or more`); return undefined; }
  return n;
};
function json(s: string, what: string, errors: string[]): unknown {
  try { return JSON.parse(s); } catch { errors.push(`${what} is not valid JSON`); return undefined; }
}
const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);
const filled = (v: FieldValue | undefined) => (typeof v === 'string' ? v.trim() !== '' : Array.isArray(v) ? v.some((r) => ('text' in r ? r.text.trim() : r.path.trim() || r.content.trim())) : !!v);

/** A plain string when nothing but the text is set (exactly the old shape); otherwise an object holding only what differs from the defaults. */
function criterionToSpec(c: Criterion): string | Record<string, unknown> {
  const ex = c.explicit ?? [];
  const dimension = c.dimension || 'custom';        // a criterion built without the new fields is a plain custom, optional one
  const o: Record<string, unknown> = {};
  if (c.id.trim()) o.id = c.id.trim();
  if (dimension !== 'custom' || ex.includes('dimension')) o.dimension = dimension;
  o.text = c.text.trim();
  if (c.required || ex.includes('required')) o.required = !!c.required;
  Object.assign(o, c.rest ?? {});
  return Object.keys(o).length === 1 ? (o.text as string) : o;
}

function graderToSpec(g: GraderForm, n: number, errors: string[]): Record<string, unknown> {
  const label = `Grader ${n}`;
  const out: Record<string, unknown> = {};
  const def = graderDef(g.type);
  const type = g.type === CUSTOM ? g.customType.trim() : g.type;
  if (!type) errors.push(`${label}: choose a type`);
  out.type = type;
  for (const f of def?.fields ?? []) {
    const v = g.values[f.key];
    const where = `${label} (${type}): ${f.label}`;
    if (f.required && !filled(v)) { errors.push(`${where} is required`); continue; }
    const keep = g.explicit.includes(f.key);        // defaults are left out unless the loaded spec had them
    const target = f.into ? ((out[f.into] ??= {}) as Record<string, unknown>) : out;
    if (f.kind === 'bool') { if (v !== !!f.default || keep) target[f.key] = v; continue; }
    if (!filled(v)) { if (f.alwaysEmit) target[f.key] = f.kind === 'files' ? {} : ''; continue; }
    if (f.kind === 'number') { const x = num(v as string, where, errors); if (x !== undefined) target[f.key] = x; }
    else if (f.kind === 'json') { const x = json(v as string, where, errors); if (x !== undefined) target[f.key] = x; }
    else if (f.kind === 'list') target[f.key] = lines(v as string);
    else if (f.kind === 'criteria') {
      const rows = (v as Criterion[]).filter((c) => c.text.trim());
      const ids = rows.map((c) => c.id.trim()).filter(Boolean);
      if (new Set(ids).size !== ids.length) errors.push(`${where}: ids must be different`);
      target[f.key] = rows.map(criterionToSpec);
    } else if (f.kind === 'files') {
      const rows = (v as FileRow[]).filter((r) => r.path.trim() || r.content.trim());
      if (rows.some((r) => !r.path.trim())) errors.push(`${where}: every file needs a name`);
      target[f.key] = Object.fromEntries(rows.map((r) => [r.path.trim(), r.content]));
    } else if (f.kind === 'select' || f.kind === 'text' || f.kind === 'source') { if (String(v).trim() !== String(f.default ?? '') || keep) target[f.key] = String(v); }
    else target[f.key] = v;
  }
  if (out.grounding && !Object.keys(out.grounding as object).length) delete out.grounding;
  if (type === 'llm_judge') {
    const rows = (g.values.criteria as Criterion[] | undefined)?.filter((c) => c.text.trim()) ?? [];
    const grounding = (out.grounding ?? {}) as Record<string, unknown>;
    if (rows.some((c) => c.dimension === 'groundedness') && !(out.material_files || grounding.tool_responses || grounding.reference_data))
      errors.push(`${label} (llm_judge): a groundedness criterion needs a grounding source: reference files, tool responses or reference data`);
  }
  if (def?.oneOf && !def.oneOf.some((k) => k in out)) errors.push(`${label} (${type}): give ${def.oneOf.join(' or ')}`);
  if (g.weight.trim()) { const w = num(g.weight, `${label}: weight`, errors); if (w !== undefined && (w !== 1 || g.explicit.includes('weight'))) out.weight = w; }
  if (!g.required || g.explicit.includes('required')) out.required = g.required;
  if (g.extra.trim()) {
    const x = json(g.extra, `${label}: other settings`, errors);
    if (x && typeof x === 'object' && !Array.isArray(x)) Object.assign(out, x);
    else if (x !== undefined) errors.push(`${label}: other settings must be a JSON object`);
  }
  return out;
}

/**
 * Required keys are always present in the output (empty when not filled in yet) so the YAML shows where they go;
 * `errors` lists everything that still blocks saving.
 */
export function taskToSpec(f: TaskForm): { spec: Record<string, unknown>; errors: string[] } {
  const errors: string[] = [];
  const spec: Record<string, unknown> = {};
  const id = f.id.trim();
  if (!id) errors.push('id is required'); else if (!/^[a-z0-9][a-z0-9._-]*$/i.test(id)) errors.push('id: use letters, digits, . _ - and start with a letter or digit');
  spec.id = id;
  if (f.category.trim()) spec.category = f.category.trim();
  if (f.description.trim()) spec.description = f.description;
  if (f.difficulty) spec.difficulty = f.difficulty;
  const tags = f.tags.split(',').map((t) => t.trim()).filter(Boolean);
  if (tags.length) spec.tags = tags;
  if (f.promptMode === 'prompt') {
    if (!f.prompt.trim()) errors.push('prompt is required (or switch to phases)');
    spec.prompt = f.prompt;
  } else {
    const ph = f.phases.filter((p) => p.trim());
    if (!ph.length) errors.push('phases: add at least one phase');
    spec.phases = ph;
  }
  const files = f.files.filter((r) => r.path.trim() || r.content.trim());
  if (files.some((r) => !r.path.trim())) errors.push('Workspace files: every file needs a name');
  if (files.length) spec.files = Object.fromEntries(files.map((r) => [r.path.trim(), r.content]));
  spec.graders = f.graders.map((g, i) => graderToSpec(g, i + 1, errors));
  if (!f.graders.length) errors.push('graders: add at least one grader');
  const limits: Record<string, number> = {};
  const ms = num(f.maxSteps, 'Max steps', errors, { int: true, min: 1 }); if (ms !== undefined) limits.max_steps = ms;
  const ts = num(f.timeoutS, 'Timeout', errors, { int: true, min: 1 }); if (ts !== undefined) limits.timeout_s = ts;
  if (Object.keys(limits).length) spec.limits = limits;
  const t = toolsToSpec(f.tools);
  errors.push(...t.errors);
  if (t.tools.length) spec.tools = t.tools;
  const b = builtinToSpec(f.builtin);
  if (b !== null && !(Array.isArray(b) && !b.length)) spec.disable_builtin_tools = b;
  for (const [k, v] of Object.entries(f.extra)) if (!(k in spec)) spec[k] = v;
  return { spec, errors };
}

export const specToYaml = (spec: Record<string, unknown>): string => dump(spec, { lineWidth: 100, noRefs: true, quotingType: '"' });

// ---------- spec -> form (Edit) ----------
function criterionFromSpec(c: any): Criterion {
  if (typeof c === 'string') return { id: '', text: c, dimension: 'custom', required: false };
  const { id, text, dimension, required, ...rest } = c;
  const explicit = [dimension === 'custom' ? 'dimension' : '', required === false ? 'required' : ''].filter(Boolean);
  return { id: String(id ?? ''), text: String(text ?? ''), dimension: dimension === undefined ? 'custom' : String(dimension), required: required === true, ...(explicit.length ? { explicit } : {}), ...(Object.keys(rest).length ? { rest } : {}) };
}
const asText = (v: unknown) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : JSON.stringify(v));
export function graderFromSpec(s: Record<string, any>): GraderForm {
  const def = graderDef(s.type);
  const g = emptyGrader(def ? s.type : CUSTOM);
  if (!def) g.customType = String(s.type ?? '');
  const used = new Set(['type', 'weight', 'required']);
  // A nested block (grounding) is edited through its fields only when every key in it is one the form knows and has the expected shape;
  // otherwise it stays in the "other settings" JSON, untouched.
  const nestedOk = (into: string) => {
    const b = s[into];
    if (b === undefined) return true;
    const keys = (def?.fields ?? []).filter((x) => x.into === into);
    return !!b && typeof b === 'object' && !Array.isArray(b) && Object.entries(b).every(([k, val]) => keys.some((x) => x.key === k) && (typeof val === 'string' || (Array.isArray(val) && val.every((e) => typeof e === 'string'))));
  };
  for (const f of def?.fields ?? []) {
    if (f.into && !nestedOk(f.into)) continue;
    used.add(f.into ?? f.key);
    const v = f.into ? s[f.into]?.[f.key] : s[f.key];
    if (v === undefined) continue;
    if (v === f.default) g.explicit.push(f.key);
    g.values[f.key] =
      f.kind === 'bool' ? !!v
      : f.kind === 'number' ? String(v)
      : f.kind === 'json' ? JSON.stringify(v, null, 2)
      : f.kind === 'list' ? (Array.isArray(v) ? v : [v]).join('\n')
      : f.kind === 'criteria' ? (v as any[]).map(criterionFromSpec)
      : f.kind === 'files' ? Object.entries(v as Record<string, string>).map(([path, content]) => ({ path, content }))
      : asText(v);
  }
  if (s.weight !== undefined) { g.weight = String(s.weight); if (s.weight === 1) g.explicit.push('weight'); }
  if (s.required !== undefined) { g.required = !!s.required; if (s.required === true) g.explicit.push('required'); }
  const rest = Object.fromEntries(Object.entries(s).filter(([k]) => !used.has(k)));
  if (Object.keys(rest).length) g.extra = JSON.stringify(rest, null, 2);
  return g;
}
const KNOWN_KEYS = ['id', 'category', 'description', 'difficulty', 'tags', 'prompt', 'phases', 'files', 'graders', 'limits', 'tools', 'disable_builtin_tools'];
export function taskFromSpec(s: Record<string, any>): TaskForm {
  const f = emptyTask();
  f.id = s.id ?? ''; f.category = s.category ?? ''; f.description = s.description ?? ''; f.difficulty = s.difficulty ?? '';
  f.tags = (s.tags ?? []).join(', ');
  if (s.phases?.length) { f.promptMode = 'phases'; f.phases = [...s.phases]; } else f.prompt = s.prompt ?? '';
  f.files = Object.entries((s.files ?? {}) as Record<string, string>).map(([path, content]) => ({ path, content }));
  f.graders = (s.graders ?? []).map(graderFromSpec);
  f.maxSteps = s.limits?.max_steps != null ? String(s.limits.max_steps) : '';
  f.timeoutS = s.limits?.timeout_s != null ? String(s.limits.timeout_s) : '';
  f.tools = toolsFromSpec(s.tools); f.builtin = builtinFromSpec(s.disable_builtin_tools);
  f.extra = Object.fromEntries(Object.entries(s).filter(([k]) => !KNOWN_KEYS.includes(k)));
  return f;
}

/**
 * Pasted text that is a list of graders (or one grader, or a `graders:` block): the specs it contains, otherwise null.
 * Only known grader types count, so an expected-JSON value that happens to have a "type" key is never mistaken for a grader.
 * YAML anchors and aliases (`&id001` / `*id001`) are resolved, which is how a generator that reuses one list writes it.
 */
export function gradersFromPaste(text: string): Record<string, unknown>[] | null {
  let doc: unknown;
  try { doc = load(text); } catch { return null; }
  const known = new Set(GRADER_DEFS.map((d) => d.type));
  const isGrader = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x) && known.has((x as { type?: string }).type as string);
  const d = doc as { graders?: unknown } | null;
  const list = Array.isArray(doc) ? doc : d && typeof d === 'object' && Array.isArray(d.graders) ? d.graders : isGrader(doc) ? [doc] : null;
  return list && list.length && list.every(isGrader) ? list : null;
}
