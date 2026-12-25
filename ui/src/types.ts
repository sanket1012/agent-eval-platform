export interface CI { est: number; lo: number; hi: number; degenerate?: boolean }
export type Verdict = 'better' | 'worse' | 'borderline' | 'within_noise';

export interface ExperimentRow {
  id: string; seq: number; name: string; hypothesis: string | null; n_trials: number; cancelled: boolean; created_at: string;
  trials: number; finished: number; errors: number; running: number; pending: number;
  n_tasks: number; n_configs: number; cost_usd: number;
}
export interface ConfigSpec { name: string; harness: string; model: string; settings: Record<string, unknown>; version: number }
export interface ConfigProgress {
  config_hash: string; label: string; spec: ConfigSpec; n_tasks: number; n_done: number; n_error: number; n_open: number;
  pass_rate: number | null; mean_score: number | null; cost_usd: number | null; judge_cost_usd: number | null; tokens: number | null; mean_latency_s: number | null;
}
export interface ExperimentDetail {
  id: string; seq: number; name: string; hypothesis: string | null; n_trials: number; cancelled: boolean; created_at: string;
  progress: { status: string; n: number }[]; configs: ConfigProgress[];
}

export interface ConfigVersion {
  hash: string; name: string; version: number; created_at: string; used_by: number;
  spec: { name: string; harness: string; model: string; settings: Record<string, unknown>; version: number };
}
export interface ModelEntry { provider: string; price_in_per_m?: number; price_out_per_m?: number; notes?: string }

export interface TaskRow {
  id: string; hash: string; category: string; description: string; difficulty: string | null;
  tags: string[]; graders: string[]; n_phases: number; created_at: string;
  n_tools: number; tool_names: string[]; disable_builtin_tools: 'all' | string[] | null; used_by: number;
}
export interface DeleteResult { deleted: string[]; in_use: string[]; not_found: string[] }
export interface TaskDetail { hash: string; spec: { id: string; prompt?: string; phases?: string[]; files: Record<string, string>; graders: Record<string, unknown>[]; limits: Record<string, number>; category: string; description: string;
  tools?: MockTool[]; disable_builtin_tools?: 'all' | string[] }; created_at: string }
export interface MockTool { name: string; description: string; parameters?: Record<string, unknown>; responses: { when?: Record<string, unknown>; returns?: unknown; error?: string }[] }
export interface TaskYaml { hash: string; yaml: string; tools: MockTool[]; disable_builtin_tools: 'all' | string[] | null }

export interface TrialRow {
  id: string; task_id: string; config_hash: string; config: string; trial_index: number; status: string; outcome: string | null;
  passed: boolean | null; score: number | null; error_class: string | null; attempts: number;
  usage: Usage | null; started_at: string | null; finished_at: string | null;
}
export interface Usage {
  input_tokens?: number; output_tokens?: number; cache_read_tokens?: number; cache_write_tokens?: number; reasoning_tokens?: number;
  api_calls?: number; steps?: number; cost_usd?: number | null; judge_cost_usd?: number; judge_tokens?: number; latency_s?: number;
}
export interface GraderResult { grader: string; score: number; passed: boolean; reasoning: string; details: Record<string, any> }
export interface TraceEvent {
  seq: number; phase: number; kind: string; content?: string; prompt?: string; tool_name?: string; tool_call_id?: string;
  arguments?: unknown; result?: string; is_error?: boolean; latency_ms?: number; mock?: boolean;
}
export interface TrialDetail {
  id: string; experiment_id: string; experiment_seq: number; experiment_name: string; task_id: string; task_hash: string; config_hash: string; trial_index: number;
  status: string; outcome: string | null; error_class: string | null; error_message: string | null; score: number | null; passed: boolean | null;
  grader_results: GraderResult[] | null; usage: Usage | null; attempts: number; max_attempts: number;
  attempt_log: { attempt: number; error_class?: string; error_message?: string }[]; started_at: string | null; finished_at: string | null;
  config: ConfigVersion['spec']; task: TaskDetail['spec']; events: TraceEvent[] | null; harness_meta: Record<string, any> | null;
}

// ---- analysis (mirrors api/src/analysis.ts) ----
export interface Noise {
  se_total: number; se_trial_raw: number; se_trial_smoothed: number; trial_share_raw: number; trial_share_smoothed: number;
  mean_trials_per_cell: number; degenerate: boolean; projected_halfwidth: { n: number; halfwidth: number }[]; mde_80: number;
}
export interface PairSubset {
  n_tasks: number; n_differing: number; warning?: string;
  pass: { a: number; b: number; delta: CI; p_signflip: number; verdict: Verdict; noise: Noise;
          mcnemar: { b_only: number; a_only: number; both_pass: number; both_fail: number; tied_excluded: number; p: number } };
  score: { a: number; b: number; delta: CI; p_signflip: number };
}
export interface PerTask {
  task_id: string; category: string; judge: boolean; difficulty: string | null;
  a: { n: number; passes: number; rate: number }; b: { n: number; passes: number; rate: number };
  delta: number; ci: [number, number]; verdict: 'better' | 'worse' | 'same' | 'unclear'; score_delta: number | null; cost_a: number; cost_b: number;
}
export interface ResourceDelta { a: number; b: number; delta: CI; n_tasks: number }
export interface Comparison {
  baseline: { hash: string; label: string }; candidate: { hash: string; label: string };
  n_tasks_paired: number; tasks_excluded: string[];
  subsets: { all: PairSubset | null; deterministic: PairSubset | null; judge: PairSubset | null };
  per_task: PerTask[]; by_category: { category: string; n_tasks: number; a: number; b: number; delta: CI }[];
  tool_use: Record<string, ToolDelta | null> | null;
  judge: Record<JudgeDimension, DimensionDelta | null> | null;
  /** paired end-to-end success (infrastructure failures count as failures), same statistics as subsets.all.pass */
  system: SystemComparison | null;
  resources: { cost_usd: ResourceDelta | null; latency_s: ResourceDelta | null; tokens: ResourceDelta | null; steps: ResourceDelta | null };
}
export interface LeaderRow {
  config_hash: string; label: string; harness?: string; model?: string; settings?: Record<string, unknown>;
  n_tasks: number; n_done: number; n_passed: number; n_error: number; n_open: number; infra_error_rate: number;
  pass_rate: CI | null; mean_score: CI | null; task_mix: { always_pass: number; always_fail: number; mixed: number }; flaky_fraction: number;
  outcomes: Record<string, number>; cost_per_trial: number | null; cost_total: number; judge_cost_total: number; cost_per_pass: CI | null;
  latency_s: { mean: number; p50: number; p95: number } | null; tokens_per_trial: number | null; steps_per_trial: number | null;
  tool_use: ToolUse | null;
  judge: ConfigJudge | null;
  /** end-to-end success: passed / finalized trials (infrastructure failures count as not successful) */
  system_pass_rate: CI | null;
  success: SuccessMetrics;
}
export interface Analysis {
  experiment: { id: string; seq: number; name: string; hypothesis: string | null; n_trials: number; cancelled: boolean; created_at: string };
  method: Record<string, string | number>;
  baseline: { hash: string; label: string } | null;
  leaderboard: LeaderRow[]; comparisons: Comparison[];
  tool_use: { metrics: Record<string, unknown>; tasks: ToolTaskRow[] } | null;
  judge: { dimensions: Record<string, { label: string; means: string }>; tasks: JudgeTaskRow[] } | null;
}
// ---- success metrics (mirrors api/src/successmetrics.ts) ----
export interface SuccessRate { rate: number | null; ci: CI | null; num: number; den: number; n_tasks: number }
export interface SuccessMetrics {
  agent: SuccessRate; system: SuccessRate; infra: SuccessRate;
  n_finalized: number; n_scored: number; n_infra_failed: number; n_open: number;
  attempts: { total: number; retried_trials: number; extra: number };
  errors_by_category: Record<'provider' | 'judge' | 'platform', number>; errors_by_class: Record<string, number>;
}
export type SystemComparison = Pick<PairSubset['pass'], 'a' | 'b' | 'delta' | 'p_signflip' | 'verdict'> & { n_tasks: number; n_differing: number; warning?: string };
// ---- judge dimensions (mirrors api/src/judgemetrics.ts) ----
export type JudgeDimension = 'factual_correctness' | 'completeness' | 'relevance' | 'groundedness' | 'custom';
export interface DimensionAgg { n_tasks: number; n_tasks_total: number; coverage: number | null; score: number | null; n_trials: number; n_criteria: number; n_not_applicable: number }
export interface ConfigJudge { n_judge_tasks: number; dimensions: Record<JudgeDimension, DimensionAgg> }
export interface DimensionDelta { a: number; b: number; delta: number; n_tasks: number }
export interface JudgeTaskRow {
  task_id: string;
  per_config: { config_hash: string; n_trials: number; dimensions: Record<string, { passed: number; applicable: number; not_applicable: number; score: number | null } | null> }[];
}
// What the worker stores for one llm_judge grader (worker/evalworker/graders/llm_judge.py). Older results only have id/met/evidence.
export interface JudgeCriterionResult {
  id: string; text?: string; dimension?: string; required?: boolean; verdict?: 'pass' | 'fail' | 'not_applicable'; met?: boolean | null; evidence?: string;
}
export interface JudgeFailure { required_failed: string[]; required_unevaluable: string[]; below_threshold: boolean; score: number | null }
// ---- tool-use (trajectory) metrics (mirrors api/src/toolmetrics.ts) ----
export interface ToolRatio { num: number; den: number }
export interface ToolMetricAgg { n_tasks: number; rate: number | null; num: number; den: number; mean_per_trial: number | null }
export interface ToolUse { n_tasks: number; n_trials: number; outcome_pass_rate: number | null; trajectory_pass_rate: number | null; metrics: Record<string, ToolMetricAgg | null> }
export interface ToolDelta { n_tasks: number; a: number; b: number; delta: number; ci: CI | null; warning?: string }
export interface ToolTaskRow { task_id: string; per_config: { config_hash: string; n_trials: number; outcome_pass_rate: number | null; trajectory_pass_rate: number | null; metrics: Record<string, { num: number; den: number; rate: number | null; mean_per_trial: number | null } | null> | null }[] }
export interface Estimate {
  trials: number; tasks: number; n_trials: number; concurrency: number; formula: string; judge_overhead_usd: number;
  est_cost_usd: number; est_wall_minutes: number;
  per_config: { config_hash: string; label: string; trials: number; cost_per_trial: number; est_cost: number; est_trial_seconds: number; basis: string }[];
}

// ---- diagnosis (mirrors api/src/diagnosis.ts) ----
export type CauseKey = 'loop' | 'limit' | 'missing_feature' | 'feature_misused' | 'feature_unused' | 'gave_up' | 'bad_args' | 'wrong_tool' | 'grader_disagreement' | 'judge_unmet' | 'wrong_code' | 'wrong_output';
export interface Diagnosis {
  causes: Record<CauseKey, { label: string; hint: string }>;
  configs: { config_hash: string; label: string; n_scored: number; n_failed: number; by_cause: Partial<Record<CauseKey, number>> }[];
  tasks: { task_id: string; category: string; failed: number; per_config: { config_hash: string; n: number; failed: number; causes: Partial<Record<CauseKey, number>> }[] }[];
  trials: { id: string; task_id: string; config_hash: string; trial_index: number; cause: CauseKey; detail: string }[];
  contamination: { config_hash: string; task_id: string; passes: number; touched_library: number }[];
  /** finalized infrastructure failures per config, by who failed */
  infra: { config_hash: string; label: string; n: number; attempts: number; by_category: Record<'provider' | 'judge' | 'platform', number>; by_class: Record<string, number> }[];
  infra_categories: Record<'provider' | 'judge' | 'platform', string>;
}
