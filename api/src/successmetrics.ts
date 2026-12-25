/**
 * Three success numbers per config, computed from FINALIZED trials only. Pure functions, no I/O. Definitions: README, "Success metrics".
 *
 *   finalized  = status 'done' (scored) or 'error' (infrastructure failure after retries ran out). Pending, running and cancelled trials
 *                are not finalized and never enter a rate. Retried ATTEMPTS are not trials: one trial is one row however often it was retried.
 *
 *   agent success   (conditional)  passed / scored trials            infrastructure failures are not in the denominator
 *   system success  (end to end)   passed / finalized trials         an exhausted infrastructure failure counts as a non-success
 *   infra failure                  infrastructure failures / finalized trials
 *
 * Each is a rate per TASK first, then the macro average over the tasks that have a denominator (every task counts once).
 * Example, one task: 80 passed, 10 agent failures, 10 exhausted infrastructure failures -> agent 80/90 = 88.89%, system 80/100 = 80%, infra 10/100 = 10%.
 */
import { bootstrapMean, CI, mean } from './stats';

export type ErrorCategory = 'provider' | 'judge' | 'platform';

/** Who failed. The agent's own failures are not infrastructure errors: they are scored trials (outcome agent_error, step_limit, timeout, wrong answer). */
export function errorCategory(kind: string | null | undefined): ErrorCategory {
  const k = kind ?? '';
  if (k.startsWith('judge')) return 'judge';                                       // judge_unavailable, judge_parse, judge_evidence
  if (k.startsWith('provider') || k === 'auth_or_billing') return 'provider';       // the model provider: rate limits, 5xx, auth, billing
  return 'platform';                                                                // config, grader_error, runner_crash, runner_exception, lease_expired, ...
}

export const ERROR_CATEGORY_INFO: Record<ErrorCategory, string> = {
  provider: 'The model provider failed (rate limit, outage, authentication or billing).',
  judge: 'The LLM judge was unavailable or returned unusable output.',
  platform: 'Our own setup failed: invalid configuration, a grader that crashed, a lost worker or a crashed runner.',
};

export interface SuccessTrial { task_id: string; status: string; passed: boolean | null; attempts?: number | null; error_class?: string | null }
export interface SuccessRate {
  /** macro average of the per-task rates, or null (N/A) when no task has a denominator */
  rate: number | null; ci: CI | null;
  /** pooled trial counts behind it, and how many tasks it was evaluated on */
  num: number; den: number; n_tasks: number;
}
export interface SuccessMetrics {
  agent: SuccessRate; system: SuccessRate; infra: SuccessRate;
  n_finalized: number; n_scored: number; n_infra_failed: number; n_open: number;
  /** execution attempts of the finalized trials (>= trials): retries are attempts, not extra trials */
  attempts: { total: number; retried_trials: number; extra: number };
  errors_by_category: Record<ErrorCategory, number>;
  errors_by_class: Record<string, number>;
}

const isFinal = (t: SuccessTrial) => t.status === 'done' || t.status === 'error';

/** per task: passed, scored, finalized */
function perTask(trials: SuccessTrial[]): Map<string, { pass: number; done: number; err: number }> {
  const m = new Map<string, { pass: number; done: number; err: number }>();
  for (const t of trials) {
    if (!isFinal(t)) continue;
    const x = m.get(t.task_id) ?? { pass: 0, done: 0, err: 0 };
    if (t.status === 'done') { x.done++; if (t.passed) x.pass++; } else x.err++;
    m.set(t.task_id, x);
  }
  return m;
}

function rate(cells: { num: number; den: number }[], opts: { iters?: number; seed?: number }): SuccessRate {
  const used = cells.filter((c) => c.den > 0);
  const rates = used.map((c) => c.num / c.den);
  return { rate: rates.length ? mean(rates) : null, ci: rates.length ? bootstrapMean(rates, opts) : null,
    num: used.reduce((s, c) => s + c.num, 0), den: used.reduce((s, c) => s + c.den, 0), n_tasks: used.length };
}

/** One config's three success rates (and the counts that explain them). `trials`: all of the config's rows in any status. */
export function configSuccess(trials: SuccessTrial[], opts: { iters?: number; seed?: number } = {}): SuccessMetrics {
  const tasks = [...perTask(trials).values()];
  const fin = trials.filter(isFinal);
  const byCat: Record<ErrorCategory, number> = { provider: 0, judge: 0, platform: 0 };
  const byClass: Record<string, number> = {};
  for (const t of fin) if (t.status === 'error') { byCat[errorCategory(t.error_class)]++; const k = t.error_class ?? 'unknown'; byClass[k] = (byClass[k] ?? 0) + 1; }
  const attempts = fin.reduce((s, t) => s + Math.max(1, t.attempts ?? 1), 0);
  return {
    agent: rate(tasks.map((x) => ({ num: x.pass, den: x.done })), opts),
    system: rate(tasks.map((x) => ({ num: x.pass, den: x.done + x.err })), opts),
    infra: rate(tasks.map((x) => ({ num: x.err, den: x.done + x.err })), opts),
    n_finalized: fin.length, n_scored: fin.filter((t) => t.status === 'done').length, n_infra_failed: fin.length - fin.filter((t) => t.status === 'done').length,
    n_open: trials.filter((t) => t.status === 'pending' || t.status === 'running').length,
    attempts: { total: attempts, retried_trials: fin.filter((t) => (t.attempts ?? 1) > 1).length, extra: attempts - fin.length },
    errors_by_category: byCat, errors_by_class: byClass,
  };
}

/** Per-task 0/1 outcomes over FINALIZED trials (an infrastructure failure is a 0): the cells of the paired end-to-end comparison. */
export function finalizedCells(trials: SuccessTrial[]): Map<string, number[]> {
  const m = new Map<string, number[]>();
  for (const t of trials) {
    if (!isFinal(t)) continue;
    if (!m.has(t.task_id)) m.set(t.task_id, []);
    m.get(t.task_id)!.push(t.status === 'done' && t.passed ? 1 : 0);
  }
  return m;
}
