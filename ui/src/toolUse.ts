/** Labels and formatting for the tool-use (trajectory) metrics. Definitions and denominators: docs/tool-metrics.md (the API returns the same list). */
import { pct } from './format';
import type { ToolRatio } from './types';

export const TOOL_METRIC_KEYS = ['selection_precision', 'selection_recall', 'argument_accuracy', 'sequence_compliance', 'unnecessary_calls', 'forbidden_calls', 'invalid_calls'] as const;
export type ToolMetricKey = (typeof TOOL_METRIC_KEYS)[number];

export const TOOL_METRIC_INFO: Record<ToolMetricKey, { label: string; better: 'higher' | 'lower'; count: boolean; denominator: string }> = {
  selection_precision: { label: 'Tool selection precision', better: 'higher', count: false, denominator: 'distinct tools called' },
  selection_recall: { label: 'Tool selection recall', better: 'higher', count: false, denominator: 'distinct tools the matched trajectory expects' },
  argument_accuracy: { label: 'Argument accuracy', better: 'higher', count: false, denominator: 'argument-constrained expected steps whose tool was called' },
  sequence_compliance: { label: 'Sequence compliance', better: 'higher', count: false, denominator: 'expected steps (ordered trajectories with 2+ steps only)' },
  unnecessary_calls: { label: 'Unnecessary calls', better: 'lower', count: true, denominator: 'all tool calls' },
  forbidden_calls: { label: 'Forbidden calls', better: 'lower', count: true, denominator: 'all tool calls (tasks with a forbid list only)' },
  invalid_calls: { label: 'Invalid calls', better: 'lower', count: true, denominator: 'all tool calls' },
};

export const NA = 'N/A';
/** A ratio that may be missing: null = the metric does not apply, den 0 = nothing to divide by. Both read "N/A". */
export const ratioText = (r: ToolRatio | null | undefined, d = 0): string => (!r || r.den === 0 ? NA : pct(r.num / r.den, d));
export const rateText = (x: number | null | undefined, d = 0): string => (x == null ? NA : pct(x, d));
