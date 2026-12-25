/**
 * SQL fragment for the judge-dimension metrics. Expects `t` = trials. It collects, per trial, a small list of {d: dimension, v: verdict}
 * for every criterion of every llm_judge grader (no evidence text, so the payload stays small).
 *
 * Historical results work unchanged: a criterion stored before dimensions existed has no `dimension` (read as 'custom') and no
 * `verdict` (derived from `met`: true = pass, anything else = fail).
 */
export const JUDGE_LATERAL_SQL = `LEFT JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object('d', coalesce(c->>'dimension', 'custom'),
                                        'v', coalesce(c->>'verdict', CASE WHEN c->>'met' = 'true' THEN 'pass' ELSE 'fail' END))) AS crit
    FROM jsonb_array_elements(t.grader_results) g, jsonb_array_elements(coalesce(g->'details'->'criteria', '[]'::jsonb)) c
    WHERE g->>'grader' = 'llm_judge') jc ON true`;

export const JUDGE_COLUMN_SQL = 'jc.crit AS judge_crit';
