/** SQL fragments shared by the analysis and export queries. They expect `t` = trials, `k` = task_versions, `tt.r` = the trial's tool_trace grader result (LEFT JOIN LATERAL). */
import { TOOL_METRICS } from './toolmetrics';

export const TOOL_LATERAL_SQL = `LEFT JOIN LATERAL (SELECT g AS r FROM jsonb_array_elements(t.grader_results) g WHERE g->>'grader'='tool_trace' LIMIT 1) tt ON true`;

/** Outcome correctness = every REQUIRED grader other than tool_trace passed. Trajectory = the tool_trace grader's own verdict. Kept as two separate facts. */
const OUTCOME_SQL = `(SELECT bool_and((g.r->>'passed')::boolean OR (k.spec->'graders'->((g.i - 1)::int)->>'required') = 'false')
    FROM jsonb_array_elements(t.grader_results) WITH ORDINALITY AS g(r, i) WHERE g.r->>'grader' <> 'tool_trace')`;

export const TOOL_COLUMNS_SQL = `tt.r->'details'->'metrics' AS tool, (tt.r->>'passed')::boolean AS trajectory_passed, ${OUTCOME_SQL} AS outcome_passed`;

/** Flat columns for the CSV/JSON export: per metric num, den and rate. Empty num/den = not applicable; den 0 = applicable but no denominator (N/A rate). */
export const TOOL_EXPORT_SQL = [
  `${OUTCOME_SQL} AS outcome_passed`,
  `(tt.r->>'passed')::boolean AS trajectory_passed`,
  `tt.r->'details'->'metrics'->>'trajectory' AS tool_trajectory`,
  `(tt.r->'details'->'metrics'->>'n_calls')::int AS tool_calls`,
  ...TOOL_METRICS.flatMap((m) => {
    const p = `tt.r->'details'->'metrics'->'${m}'`;
    return [`(${p}->>'num')::int AS tool_${m}_num`, `(${p}->>'den')::int AS tool_${m}_den`,
      `CASE WHEN (${p}->>'den')::int > 0 THEN (${p}->>'num')::float8 / (${p}->>'den')::int END AS tool_${m}_rate`];
  }),
].join(',\n              ');
