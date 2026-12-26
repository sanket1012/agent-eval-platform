/**
 * Why did trials fail? A rule-based classifier over the stored grader results and trace, served to the Diagnosis tab.
 * Twelve causes, including the assignment's five: wrong tool, hallucinated (bad) tool arguments, gave up early, loop or step exhaustion, grader disagreement.
 * Rules run in order and the first match wins, so every failure gets exactly one cause. This is a heuristic, not ground truth.
 */
/** The same tool call (name and arguments) this many times in one run is called a loop. */
export const LOOP_REPEATS = 4;

export type Cause = 'loop' | 'limit' | 'missing_feature' | 'feature_misused' | 'feature_unused' | 'gave_up' | 'bad_args' | 'wrong_tool' | 'grader_disagreement' | 'judge_unmet' | 'wrong_code' | 'wrong_output';

export const CAUSES: Record<Cause, { label: string; hint: string }> = {
  loop: { label: 'Stuck in a loop', hint: `The agent made the same tool call with the same arguments ${LOOP_REPEATS} or more times and still did not succeed. Heuristic: it counts identical calls, it does not read the agent's intent.` },
  limit: { label: 'Ran out of budget', hint: 'Hit the step, token or time limit and its output was not correct. (Task success is decided by the graders alone: a run that was stopped but whose output passes is a success, and is not listed here.)' },
  missing_feature: { label: 'Needed memory/skills (off)', hint: 'The task needs memory or skills and this config has them switched off, so the agent could not know.' },
  feature_misused: { label: 'Used memory/skills, still wrong', hint: 'The feature was on and the agent used it, but the output is still wrong.' },
  feature_unused: { label: 'Had memory/skills, ignored them', hint: 'The feature was on but the agent never touched it.' },
  gave_up: { label: 'Gave up early', hint: 'The run ended normally with a short reply that says the agent could not or would not do the task, after at most two tool calls. Heuristic: it looks for refusal wording, so a long answer that happens to contain such a phrase is not counted.' },
  bad_args: { label: 'Wrong tool arguments', hint: 'The right tool was called but the arguments were wrong: rejected by the tool\'s schema, or never matching what the tool-trace check expects; or, with no tool-trace check, the agent\'s last tool call had arguments that were not valid JSON (it never recovered).' },
  wrong_tool: { label: 'Wrong tool', hint: 'The tool-trace check failed because an expected tool was never called, a forbidden tool was called, the calls were out of the required order, or there were too many unnecessary calls.' },
  grader_disagreement: { label: 'Graders disagree', hint: 'The LLM judge passed the trial but a deterministic output check (file, value, state, tests) failed. One of the two is wrong, so read the trial before trusting either. Judge-fail with deterministic-pass is not counted here: the judge looks at things the checks cannot, so that is reported as criteria not met.' },
  judge_unmet: { label: 'Judge: criteria not met', hint: 'The LLM judge marked at least one rubric criterion as not met.' },
  wrong_code: { label: 'Hidden tests failed', hint: 'The code ran but failed the hidden unit tests.' },
  wrong_output: { label: 'Output did not match', hint: 'A file, value, reply or final-state check failed; "missing" means the required file, value or state was absent.' },
};

export interface DiagTrial {
  id: string; task_id: string; category: string; config_hash: string; trial_index: number;
  passed: boolean | null; outcome: string | null;
  graders: { grader: string; passed: boolean; details?: any }[] | null;
  settings: Record<string, unknown>;
  kinds: Record<string, number>; final: string;
  /** Longest run of identical tool calls; tool calls whose arguments were not valid JSON, and whether the agent's last call was one of them (it never recovered). Optional: absent means unknown / none. */
  max_repeat?: number; malformed_calls?: number; malformed_last?: boolean;
}

const featureOf = (category: string) => (category === 'memory' ? 'memory' : category === 'skill' ? 'skills' : null);
const featureOn = (settings: Record<string, unknown>, feat: string) => { const v = settings?.[feat]; return !!v && !(Array.isArray(v) && !v.length); };
const GAVE_UP = /\b(i('| a)?m (unable|not able)|i (can('|no)t|could not|couldn't|won't|will not|am unable|wasn't able|was not able)|unable to (complete|do|help|proceed|perform|access)|not (possible|something i can)|(sorry|apologi[sz]e),? but)\b/i;
const DISCLOSES = /(don't|do not|didn't|did not|couldn't|could not|can't|cannot|no)\b.{0,40}\b(memory|record|convention|conventions|information|details|access|find|found)|placeholder|CHANGE_ME/i;

/**
 * Task success = every required grader passed (the stored `passed`), whatever stopped the run; `outcome` says how it ended and is reported
 * separately. So a failure is a trial that did not pass: the same definition as the executor, the analysis and the trial page.
 */
export function isFailure(t: Pick<DiagTrial, 'passed' | 'outcome'>) { return !t.passed; }

type GraderRes = NonNullable<DiagTrial['graders']>[number];
const clip = (x: string, n = 110) => (x.length > n ? x.slice(0, n - 1) + '…' : x);

/** The tool-trace check's wording, shortened to the part that explains the miss. */
function reasonOf(detail: string | undefined): string {
  const d = detail ?? '';
  if (/never called/.test(d)) return 'never called';
  const args = d.match(/called (\d+)x, but never with these arguments/);
  if (args) return `called ${args[1]}x, never with these arguments`;
  if (/out of the required order/.test(d)) return 'called, but out of order';
  if (/no result was recorded/.test(d)) return 'called, but no result recorded';
  return d.replace(/^missing\s*/, '');
}

/**
 * What the tool-trace check says went wrong. A forbidden call is the most basic fault (the wrong tool was used at all), so it wins;
 * otherwise the right tool with arguments that never matched, or rejected by the tool's schema, is an argument fault; anything else
 * (expected tool never called, out of order, too many unnecessary calls) is a tool-choice fault.
 */
function toolFault(tt: GraderRes): { kind: 'args' | 'tool'; detail: string } {
  const checks: { check: string; ok: boolean; detail?: string }[] = tt.details?.checks ?? [];
  const calls: { class?: string }[] = tt.details?.calls ?? [];
  const failing = checks.filter((c) => !c.ok);
  const forbidden = failing.some((c) => /^never /.test(c.check));
  const argMiss = failing.some((c) => /never with these arguments/.test(c.detail ?? ''));
  const invalid = calls.filter((c) => c.class === 'invalid').length;
  const parts = failing.map((c) => { const r = reasonOf(c.detail); return `${clip(c.check, 70)}${r ? `: ${r}` : ''}`; });
  if (invalid > 0 && !argMiss) parts.unshift(`${invalid} call(s) rejected by the tool's schema`);
  return { kind: !forbidden && (argMiss || invalid > 0) ? 'args' : 'tool', detail: parts.join('; ') };
}

/**
 * First matching rule wins, so a failure has exactly one cause. Order matters: a loop or a limit explains everything after it,
 * then memory/skill causes, then giving up, then the tool-use causes, then what the graders say.
 */
export function classify(t: DiagTrial): { cause: Cause; detail: string } {
  const repeat = t.max_repeat ?? 0;
  if (repeat >= LOOP_REPEATS) return { cause: 'loop', detail: `the same call ${repeat} times${t.outcome && t.outcome !== 'completed' ? `, then ${t.outcome.replace('_', ' ')}` : ''}` };
  if (t.outcome && t.outcome !== 'completed') return { cause: 'limit', detail: t.outcome.replace('_', ' ') };
  const feat = featureOf(t.category);
  if (feat) {
    if (!featureOn(t.settings, feat)) return { cause: 'missing_feature', detail: DISCLOSES.test(t.final ?? '') ? 'the agent said it lacked the information' : '' };
    const used = (t.kinds.memory_read ?? 0) + (t.kinds.memory_write ?? 0) + (t.kinds.skill_invoked ?? 0) > 0;
    return { cause: used ? 'feature_misused' : 'feature_unused', detail: '' };
  }
  const all = t.graders ?? [];
  const bad = all.filter((g) => !g.passed);
  const calls = t.kinds.tool_call ?? 0;
  const final = (t.final ?? '').trim();
  if (final && final.length <= 600 && calls <= 2 && GAVE_UP.test(final)) return { cause: 'gave_up', detail: `${calls} tool call(s), then: “${clip(final, 90)}”` };
  const tt = bad.find((g) => g.grader === 'tool_trace');
  if (tt) { const f = toolFault(tt); return { cause: f.kind === 'args' ? 'bad_args' : 'wrong_tool', detail: f.detail }; }
  if (!all.some((g) => g.grader === 'tool_trace') && t.malformed_last) return { cause: 'bad_args', detail: `${t.malformed_calls ?? 1} call(s) with arguments that were not valid JSON, including the last one` };
  const judge = bad.find((g) => g.grader === 'llm_judge');
  const judgePassed = all.some((g) => g.grader === 'llm_judge' && g.passed);
  const outputBad = bad.filter((g) => g.grader !== 'llm_judge' && g.grader !== 'tool_trace');
  if (judgePassed && outputBad.length) return { cause: 'grader_disagreement', detail: `the judge passed it, but ${outputBad.map((g) => g.grader).join(', ')} failed` };
  if (judge) {
    const unmet = (judge.details?.criteria ?? []).filter((c: any) => (c.verdict ? c.verdict === 'fail' : !c.met)).map((c: any) => (c.required ? `${c.id} (required)` : c.id));
    const unevaluable = (judge.details?.failure?.required_unevaluable ?? []).map((id: string) => `${id} (required, could not be evaluated)`);
    return { cause: 'judge_unmet', detail: [...unmet, ...unevaluable].join(', ') };
  }
  const kind = (g: { details?: any }) => ({ missing_artifact: 'missing', invalid_artifact: 'unusable path' } as Record<string, string>)[g.details?.failure_kind] ?? '';
  return bad.some((g) => g.grader === 'pytest') ? { cause: 'wrong_code', detail: '' } : { cause: 'wrong_output', detail: bad.map((g) => (kind(g) ? `${g.grader} (${kind(g)})` : g.grader)).join(', ') };
}

export interface DiagConfig { hash: string; label: string }
export interface Suspect { id: string; task_id: string; config_hash: string; touched_library: boolean }

export function buildDiagnosis(trials: DiagTrial[], nScored: Map<string, number>, taskTotals: Map<string, Map<string, number>>, configs: DiagConfig[], suspects: Suspect[]) {
  const failed = trials.filter(isFailure).map((t) => ({ t, ...classify(t) }));
  const byConfig = configs.map((c) => {
    const mine = failed.filter((f) => f.t.config_hash === c.hash);
    const by_cause: Partial<Record<Cause, number>> = {};
    for (const f of mine) by_cause[f.cause] = (by_cause[f.cause] ?? 0) + 1;
    return { config_hash: c.hash, label: c.label, n_scored: nScored.get(c.hash) ?? 0, n_failed: mine.length, by_cause };
  });
  const taskIds = [...new Set(failed.map((f) => f.t.task_id))];
  const tasks = taskIds.map((id) => {
    const mine = failed.filter((f) => f.t.task_id === id);
    return {
      task_id: id, category: mine[0].t.category, failed: mine.length,
      per_config: configs.map((c) => {
        const f = mine.filter((x) => x.t.config_hash === c.hash);
        const causes: Partial<Record<Cause, number>> = {};
        for (const x of f) causes[x.cause] = (causes[x.cause] ?? 0) + 1;
        return { config_hash: c.hash, n: taskTotals.get(id)?.get(c.hash) ?? 0, failed: f.length, causes };
      }),
    };
  }).sort((a, b) => b.failed - a.failed || a.task_id.localeCompare(b.task_id));
  const sus = new Map<string, { config_hash: string; task_id: string; passes: number; touched_library: number }>();
  for (const s of suspects) {
    const k = `${s.config_hash}|${s.task_id}`;
    const e = sus.get(k) ?? { config_hash: s.config_hash, task_id: s.task_id, passes: 0, touched_library: 0 };
    e.passes++; if (s.touched_library) e.touched_library++; sus.set(k, e);
  }
  return {
    causes: CAUSES, configs: byConfig, tasks,
    trials: failed.map((f) => ({ id: f.t.id, task_id: f.t.task_id, config_hash: f.t.config_hash, trial_index: f.t.trial_index, cause: f.cause, detail: f.detail })),
    contamination: [...sus.values()],
  };
}
