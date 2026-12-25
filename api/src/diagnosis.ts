/**
 * Why did trials fail? A rule-based classifier (the same rules as scripts/failure_analysis.py, now served to the UI).
 * Rules run in order and the first match wins, so every failure gets exactly one cause. This is a heuristic, not ground truth.
 */
export type Cause = 'limit' | 'missing_feature' | 'feature_misused' | 'feature_unused' | 'judge_unmet' | 'wrong_code' | 'wrong_output';

export const CAUSES: Record<Cause, { label: string; hint: string }> = {
  limit: { label: 'Ran out of budget', hint: 'Hit the step, token or time limit and its output was not correct. (Task success is decided by the graders alone: a run that was stopped but whose output passes is a success, and is not listed here.)' },
  missing_feature: { label: 'Needed memory/skills (off)', hint: 'The task needs memory or skills and this config has them switched off, so the agent could not know.' },
  feature_misused: { label: 'Used memory/skills, still wrong', hint: 'The feature was on and the agent used it, but the output is still wrong.' },
  feature_unused: { label: 'Had memory/skills, ignored them', hint: 'The feature was on but the agent never touched it.' },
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
}

const featureOf = (category: string) => (category === 'memory' ? 'memory' : category === 'skill' ? 'skills' : null);
const featureOn = (settings: Record<string, unknown>, feat: string) => { const v = settings?.[feat]; return !!v && !(Array.isArray(v) && !v.length); };
const DISCLOSES = /(don't|do not|didn't|did not|couldn't|could not|can't|cannot|no)\b.{0,40}\b(memory|record|convention|conventions|information|details|access|find|found)|placeholder|CHANGE_ME/i;

/**
 * Task success = every required grader passed (the stored `passed`), whatever stopped the run; `outcome` says how it ended and is reported
 * separately. So a failure is a trial that did not pass: the same definition as the executor, the analysis and the trial page.
 */
export function isFailure(t: Pick<DiagTrial, 'passed' | 'outcome'>) { return !t.passed; }

export function classify(t: DiagTrial): { cause: Cause; detail: string } {
  if (t.outcome && t.outcome !== 'completed') return { cause: 'limit', detail: t.outcome.replace('_', ' ') };
  const feat = featureOf(t.category);
  if (feat) {
    if (!featureOn(t.settings, feat)) return { cause: 'missing_feature', detail: DISCLOSES.test(t.final ?? '') ? 'the agent said it lacked the information' : '' };
    const used = (t.kinds.memory_read ?? 0) + (t.kinds.memory_write ?? 0) + (t.kinds.skill_invoked ?? 0) > 0;
    return { cause: used ? 'feature_misused' : 'feature_unused', detail: '' };
  }
  const bad = (t.graders ?? []).filter((g) => !g.passed);
  const judge = bad.find((g) => g.grader === 'llm_judge');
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
