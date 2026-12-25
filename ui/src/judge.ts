/** Labels and small helpers for the LLM-judge dimension display. Definitions: README, "LLM judge: dimensions". */
import { pct } from './format';
import type { JudgeCriterionResult, JudgeFailure } from './types';

export const DIMENSION_ORDER = ['factual_correctness', 'completeness', 'relevance', 'groundedness', 'custom'] as const;
export const DIMENSION_LABEL: Record<string, string> = { factual_correctness: 'Factual correctness', completeness: 'Completeness', relevance: 'Relevance', groundedness: 'Groundedness', custom: 'Custom' };
export const NA = 'N/A';

/** How a failed deterministic grader failed (worker/evalworker/graders/__init__.py). Agent failures only: a grader that crashes is an infrastructure error and the trial is not scored. */
export const FAILURE_KIND: Record<string, { label: string; hint: string }> = {
  agent_output: { label: 'wrong output', hint: "The agent's output or final state is wrong." },
  missing_artifact: { label: 'missing', hint: 'A required file, value or state is absent.' },
  invalid_artifact: { label: 'unusable path', hint: 'The agent left a path that points outside its workspace.' },
};

/** A criterion's verdict. Results stored before dimensions existed only have `met`. */
export const verdictOf = (c: JudgeCriterionResult): 'pass' | 'fail' | 'not_applicable' => c.verdict ?? (c.met ? 'pass' : 'fail');
export const dimensionOf = (c: JudgeCriterionResult): string => c.dimension ?? 'custom';
export const scoreText = (x: number | null | undefined, d = 0): string => (x == null ? NA : pct(x, d));

/** Why the judge grader failed, in one sentence a reader can act on. Empty when it did not fail for a judge reason. */
export function failureReason(crit: JudgeCriterionResult[], f: JudgeFailure | undefined, threshold: number | undefined): string {
  const name = (id: string) => crit.find((c) => c.id === id)?.id ?? id;
  const parts: string[] = [];
  if (f?.required_failed?.length) parts.push(`required ${f.required_failed.length === 1 ? 'criterion' : 'criteria'} not met: ${f.required_failed.map(name).join(', ')}`);
  if (f?.required_unevaluable?.length) parts.push(`required ${f.required_unevaluable.length === 1 ? 'criterion' : 'criteria'} could not be evaluated (no grounding evidence): ${f.required_unevaluable.map(name).join(', ')}`);
  if (f?.below_threshold) parts.push(`criteria score ${scoreText(f.score)} is below the pass threshold ${scoreText(threshold ?? 1)}`);
  if (!parts.length && f && f.score === null) parts.push('no criterion could be evaluated');
  if (!parts.length) { // legacy result: no failure block, derive from the criteria
    const unmet = crit.filter((c) => verdictOf(c) === 'fail').map((c) => c.id);
    if (unmet.length) parts.push(`criteria not met: ${unmet.join(', ')}`);
  }
  return parts.join('; ');
}
