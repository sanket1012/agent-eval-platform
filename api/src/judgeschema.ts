/**
 * Checks for llm_judge graders, run when a task is saved so a bad rubric is rejected with a clear message in the UI instead of failing
 * later inside a worker. The worker re-checks before a trial (worker/evalworker/graders/llm_judge.py, judge_problems); the rules and the
 * dimension list below mirror that file on purpose and a test keeps the list in step.
 */
import { BUILTIN_TOOLS } from './toolschema';

export const JUDGE_DIMENSIONS = ['factual_correctness', 'completeness', 'relevance', 'groundedness', 'custom'] as const;
export type JudgeDimension = (typeof JUDGE_DIMENSIONS)[number];
export const DEFAULT_DIMENSION: JudgeDimension = 'custom';

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Problems with one llm_judge grader spec (empty = fine). `knownTools` = the task's mock tools plus the built-ins. */
export function judgeProblems(spec: Record<string, unknown>, taskFiles: Record<string, unknown>, knownTools: Set<string>): string[] {
  const out: string[] = [];
  const raw = Array.isArray(spec.criteria) ? spec.criteria : [];
  if (!raw.length) return ['llm_judge: give at least one criterion'];
  const ids: string[] = [];
  const dims: string[] = [];
  raw.forEach((c, i) => {
    if (typeof c === 'string') { ids.push(`c${i + 1}`); dims.push(DEFAULT_DIMENSION); return; }
    if (!isObj(c) || typeof c.text !== 'string' || !c.text.trim()) { out.push(`llm_judge: criterion ${i + 1} needs text`); return; }
    const id = String(c.id || `c${i + 1}`);
    ids.push(id);
    const dim = String(c.dimension || DEFAULT_DIMENSION);
    dims.push(dim);
    if (!(JUDGE_DIMENSIONS as readonly string[]).includes(dim)) out.push(`llm_judge: criterion ${id}: unknown dimension '${dim}'; use one of ${JUDGE_DIMENSIONS.join(', ')}`);
    if (c.required !== undefined && typeof c.required !== 'boolean') out.push(`llm_judge: criterion ${id}: 'required' must be true or false`);
  });
  if (new Set(ids).size !== ids.length) out.push(`llm_judge: duplicate criterion ids: ${ids.join(', ')}`);

  const src = spec.source ?? 'final_response';
  if (!(src === 'final_response' || (typeof src === 'string' && src.startsWith('file:') && src.length > 5))) out.push(`llm_judge: source '${String(src)}' must be final_response or file:<path>`);
  const thr = spec.pass_threshold ?? 1;
  if (typeof thr !== 'number' || !(thr > 0 && thr <= 1)) out.push('llm_judge: pass_threshold must be a number above 0 and at most 1');
  const mats = Array.isArray(spec.material_files) ? (spec.material_files as unknown[]) : [];
  for (const f of mats) if (typeof f !== 'string' || !(f in taskFiles)) out.push(`llm_judge: material_files names '${String(f)}', which is not a file of the task`);

  let g: Record<string, unknown> = {};
  if (spec.grounding !== undefined) {
    if (!isObj(spec.grounding)) out.push('llm_judge: grounding must be an object with tool_responses and/or reference_data');
    else g = spec.grounding;
  }
  for (const k of Object.keys(g)) if (k !== 'tool_responses' && k !== 'reference_data') out.push(`llm_judge: grounding has unknown key '${k}' (use tool_responses, reference_data)`);
  const tr = g.tool_responses;
  const trOk = tr === undefined || typeof tr === 'boolean' || tr === 'all' || (Array.isArray(tr) && tr.every((n) => typeof n === 'string'));
  if (!trOk) out.push("llm_judge: grounding.tool_responses must be true, 'all' or a list of tool names");
  else if (Array.isArray(tr)) for (const n of tr) if (n !== 'all' && !knownTools.has(n as string)) out.push(`llm_judge: grounding.tool_responses names unknown tool '${n}'`);
  if (g.reference_data !== undefined && typeof g.reference_data !== 'string') out.push('llm_judge: grounding.reference_data must be text');
  const toolsOn = tr === true || tr === 'all' || (Array.isArray(tr) && tr.length > 0);
  const hasSource = mats.length > 0 || toolsOn || (typeof g.reference_data === 'string' && g.reference_data.trim() !== '');
  if (dims.includes('groundedness') && !hasSource) out.push('llm_judge: a groundedness criterion needs a grounding source: material_files, grounding.tool_responses or grounding.reference_data');
  return out;
}

/** All llm_judge problems of a task (used by the task schema). */
export function taskJudgeProblems(t: { graders: Record<string, unknown>[]; files?: Record<string, unknown>; tools?: { name: string }[] }): string[] {
  const known = new Set<string>([...BUILTIN_TOOLS, ...(t.tools ?? []).map((x) => x.name)]);
  return t.graders.filter((g) => g.type === 'llm_judge').flatMap((g) => judgeProblems(g, t.files ?? {}, known));
}
