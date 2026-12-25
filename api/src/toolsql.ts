/** SQL fragments shared by the analysis and export queries. They expect `t` = trials, `k` = task_versions, `tt.r` = the trial's tool_trace grader result (LEFT JOIN LATERAL). */
import { TOOL_METRICS } from './toolmetrics';

export const TOOL_LATERAL_SQL = `LEFT JOIN LATERAL (SELECT g AS r FROM jsonb_array_elements(t.grader_results) g WHERE g->>'grader'='tool_trace' LIMIT 1) tt ON true`;

/**
 * Outcome correctness = every REQUIRED grader other than tool_trace passed. Trajectory = the tool_trace grader's own verdict. Two separate facts.
 *
 * Walks the TASK's grader list (so a grader that has no result row is seen, not skipped) and lines each one up with grader_results by position:
 *   - `required` defaults to true (an omitted flag must NOT make a grader optional): only an explicit false / null / 0 does, as in the worker.
 *   - a required grader fails the outcome when its result is missing or not passed (a missing result is never silently ignored).
 *   - optional graders never decide it.
 *   - no required non-trace grader, or no results at all (an infrastructure-error trial) -> NULL, shown as N/A.
 * The previous version aggregated `passed OR required = 'false'`, which is NULL for an omitted flag; bool_and skips NULLs, so a failed
 * grader without an explicit `required` was ignored and the outcome could read as passed.
 */
export const OUTCOME_SQL = `(SELECT CASE
      WHEN t.grader_results IS NULL OR jsonb_typeof(t.grader_results) <> 'array' THEN NULL
      WHEN count(*) FILTER (WHERE g.required) = 0 THEN NULL
      ELSE count(*) FILTER (WHERE g.required AND coalesce((t.grader_results->((g.i - 1)::int)->>'passed')::boolean, false)) = count(*) FILTER (WHERE g.required)
    END
    FROM (SELECT sg.i, NOT (coalesce(sg.s->'required', 'true'::jsonb) IN ('false'::jsonb, 'null'::jsonb, '0'::jsonb)) AS required
          FROM jsonb_array_elements(k.spec->'graders') WITH ORDINALITY AS sg(s, i) WHERE sg.s->>'type' <> 'tool_trace') g)`;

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
