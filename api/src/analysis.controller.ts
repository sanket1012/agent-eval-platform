import { BadRequestException, Body, Controller, Get, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { analyze, ConfigMeta, TaskMeta, TrialIn } from './analysis';
import { Catalog } from './catalog.service';
import { Db } from './db.service';
import { TOOL_COLUMNS_SQL, TOOL_LATERAL_SQL } from './toolsql';
import { JUDGE_COLUMN_SQL, JUDGE_LATERAL_SQL } from './judgesql';
import { buildDiagnosis, DiagTrial, Suspect } from './diagnosis';
import { ERROR_CATEGORY_INFO, ErrorCategory, errorCategory } from './successmetrics';

const EstimateSchema = z.object({
  configs: z.array(z.string()).min(1),
  tasks: z.union([z.literal('all'), z.array(z.string()).min(1)]).default('all'),
  n_trials: z.number().int().min(1).max(100),
  concurrency: z.number().int().min(1).max(64).default(4),
});

// Used only when a config's harness has never produced a scored trial anywhere. Labelled as such in the response.
const DEFAULT_TOKENS = { input: 30000, output: 3000, latency_s: 30 };

@Controller('experiments')
export class AnalysisController {
  private readonly cache = new Map<string, unknown>();
  constructor(private readonly db: Db, private readonly catalog: Catalog) {}

  /**
   * Leaderboard (each config with a CI) plus a paired comparison of every other config against the baseline.
   * Everything is computed from the stored trials on request, so it is always consistent with the raw export.
   */
  @Get(':id/analysis')
  async analysis(@Param('id') id: string, @Query('baseline') baseline?: string, @Query('iters') iters?: string, @Query('seed') seed?: string) {
    const e = await this.db.one('SELECT id, seq, name, hypothesis, n_trials, cancelled, created_at FROM experiments WHERE id=$1', [id]).catch(() => undefined);
    if (!e) throw new NotFoundException();
    const it = Math.min(20000, Math.max(500, Number(iters) || 10000));
    const sd = Number.isFinite(Number(seed)) && seed !== undefined ? Number(seed) : 1234;

    const fp = await this.db.one(`SELECT count(*) FILTER (WHERE status IN ('done','error'))::int AS n, max(finished_at) AS last FROM trials WHERE experiment_id=$1`, [id]);
    const key = `${id}|${baseline ?? ''}|${it}|${sd}|${fp?.n}|${fp?.last?.toISOString?.() ?? ''}`;
    const hit = this.cache.get(key);
    if (hit) return hit;

    const rows: TrialIn[] = await this.db.q(
      `SELECT t.task_id, t.config_hash, t.trial_index, t.status, t.outcome, t.passed, t.score, t.attempts, t.error_class,
              (t.usage->>'cost_usd')::float8 AS cost, (t.usage->>'judge_cost_usd')::float8 AS judge_cost, (t.usage->>'latency_s')::float8 AS latency,
              ((t.usage->>'input_tokens')::float8 + (t.usage->>'output_tokens')::float8) AS tokens, (t.usage->>'steps')::float8 AS steps,
              ${TOOL_COLUMNS_SQL}, ${JUDGE_COLUMN_SQL}
       FROM trials t JOIN task_versions k ON k.hash = t.task_hash
       ${TOOL_LATERAL_SQL}
       ${JUDGE_LATERAL_SQL}
       WHERE t.experiment_id=$1 AND t.status IN ('done','error','pending','running')`, [id]);
    const tasks: TaskMeta[] = await this.db.q(
      `SELECT DISTINCT ON (k.task_id) k.task_id AS id, coalesce(k.spec->>'category','general') AS category, k.spec->>'difficulty' AS difficulty,
              EXISTS (SELECT 1 FROM jsonb_array_elements(k.spec->'graders') g WHERE g->>'type'='llm_judge') AS judge
       FROM task_versions k WHERE k.hash IN (SELECT DISTINCT task_hash FROM trials WHERE experiment_id=$1) ORDER BY k.task_id, k.created_at DESC`, [id]);
    const configs: ConfigMeta[] = await this.db.q(
      `SELECT ec.config_hash AS hash, ec.label, c.spec->>'harness' AS harness, c.spec->>'model' AS model, c.spec->'settings' AS settings
       FROM experiment_configs ec JOIN config_versions c ON c.hash=ec.config_hash WHERE ec.experiment_id=$1 ORDER BY ec.label`, [id]);
    if (baseline && !configs.some((c) => c.hash === baseline)) throw new BadRequestException('baseline is not a config of this experiment');

    const out = { experiment: e, ...analyze(rows, tasks, configs, baseline, { iters: it, seed: sd }) };
    if (this.cache.size > 50) this.cache.clear();
    this.cache.set(key, out);
    return out;
  }

  /**
   * Why trials failed, per config and per task, plus the contamination check (a pass on a memory/skill task under a config with
   * that feature OFF). Computed from stored trials and traces on request; rules live in diagnosis.ts (scripts/failure_analysis.py is the older stand-alone version with fewer categories).
   */
  @Get(':id/diagnosis')
  async diagnosis(@Param('id') id: string) {
    const light = await this.db.q(
      `SELECT t.id, t.task_id, t.config_hash, t.trial_index, t.status, t.passed, t.outcome, t.grader_results AS graders,
              coalesce(k.spec->>'category','general') AS category, coalesce(c.spec->'settings','{}'::jsonb) AS settings
       FROM trials t JOIN task_versions k ON k.hash=t.task_hash JOIN config_versions c ON c.hash=t.config_hash
       WHERE t.experiment_id=$1 AND t.status='done'`, [id]);
    const configs = await this.db.q('SELECT config_hash AS hash, label FROM experiment_configs WHERE experiment_id=$1 ORDER BY label', [id]);
    const feat = (c: string) => (c === 'memory' ? 'memory' : c === 'skill' ? 'skills' : null);
    const on = (s: any, f: string) => !!s?.[f] && !(Array.isArray(s[f]) && !s[f].length);
    const failing = light.filter((r) => !r.passed);          // task success = required graders passed; `outcome` (how the run ended) is separate
    const suspectRows = light.filter((r) => r.passed && feat(r.category) && !on(r.settings, feat(r.category)!));
    const need = [...failing, ...suspectRows].map((r) => r.id);
    const extra = new Map<string, any>((await this.db.q(
      `SELECT tr.trial_id AS id,
              (SELECT coalesce(jsonb_object_agg(x.k, x.n), '{}'::jsonb) FROM (SELECT e->>'kind' AS k, count(*) AS n FROM jsonb_array_elements(tr.events) e GROUP BY 1) x) AS kinds,
              (SELECT e->>'content' FROM jsonb_array_elements(tr.events) e WHERE e->>'kind'='assistant_message' ORDER BY (e->>'seq')::int DESC LIMIT 1) AS final,
              (SELECT coalesce(max(x.n), 0)::int FROM (SELECT count(*) AS n FROM jsonb_array_elements(tr.events) e WHERE e->>'kind'='tool_call' GROUP BY e->>'tool_name', e->'arguments') x) AS max_repeat,
              (SELECT count(*)::int FROM jsonb_array_elements(tr.events) e WHERE e->>'kind'='tool_call' AND e->'arguments'->>'_unparseable' IS NOT NULL) AS malformed_calls,
              (SELECT e->'arguments'->>'_unparseable' IS NOT NULL FROM jsonb_array_elements(tr.events) e WHERE e->>'kind'='tool_call' ORDER BY (e->>'seq')::int DESC LIMIT 1) AS malformed_last,
              tr.events::text ~ '/skills/[a-z-]+/SKILL\\.md|/skills/(commit-style|report-format|changelog-entry|release-procedure)' AS touched
       FROM trial_traces tr WHERE tr.trial_id = ANY($1)`, [need])).map((r) => [r.id, r]));
    const trials: DiagTrial[] = failing.map((r) => ({ ...r, kinds: extra.get(r.id)?.kinds ?? {}, final: extra.get(r.id)?.final ?? '', max_repeat: extra.get(r.id)?.max_repeat ?? 0, malformed_calls: extra.get(r.id)?.malformed_calls ?? 0, malformed_last: !!extra.get(r.id)?.malformed_last }));
    const suspects: Suspect[] = suspectRows.map((r) => ({ id: r.id, task_id: r.task_id, config_hash: r.config_hash, touched_library: !!extra.get(r.id)?.touched }));
    const nScored = new Map<string, number>(); const totals = new Map<string, Map<string, number>>();
    for (const r of light) {
      nScored.set(r.config_hash, (nScored.get(r.config_hash) ?? 0) + 1);
      const m = totals.get(r.task_id) ?? new Map<string, number>(); m.set(r.config_hash, (m.get(r.config_hash) ?? 0) + 1); totals.set(r.task_id, m);
    }
    // Finalized infrastructure failures are not agent failures and are not in the causes above; they are classified by WHO failed.
    const infraRows = await this.db.q(`SELECT config_hash, coalesce(error_class,'unknown') AS error_class, count(*)::int AS n, sum(attempts)::int AS attempts
                                       FROM trials WHERE experiment_id=$1 AND status='error' GROUP BY 1, 2`, [id]);
    const infra = configs.map((c) => {
      const mine = infraRows.filter((r) => r.config_hash === c.hash);
      const by_category: Record<ErrorCategory, number> = { provider: 0, judge: 0, platform: 0 };
      for (const r of mine) by_category[errorCategory(r.error_class)] += r.n;
      return { config_hash: c.hash, label: c.label, n: mine.reduce((s, r) => s + r.n, 0), attempts: mine.reduce((s, r) => s + (r.attempts ?? 0), 0), by_category, by_class: Object.fromEntries(mine.map((r) => [r.error_class, r.n])) };
    });
    return { ...buildDiagnosis(trials, nScored, totals, configs.map((c) => ({ hash: c.hash, label: c.label })), suspects), infra, infra_categories: ERROR_CATEGORY_INFO };
  }

  /**
   * Cost/time estimate before launching.
   *   cost = sum over configs of  (#tasks x N) x mean_cost_per_trial(config)   + judge overhead
   * mean_cost_per_trial comes from past scored trials of that exact config; failing that, from the average tokens of the
   * same harness priced at the model's list price; failing that, a stated default. The basis is returned per config.
   */
  @Post('estimate')
  async estimate(@Body() body: unknown) {
    const p = EstimateSchema.safeParse(body);
    if (!p.success) throw new BadRequestException(p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
    const { configs, tasks, n_trials, concurrency } = p.data;
    const cfgs = await this.db.q(`SELECT hash, name, version, spec->>'harness' AS harness, spec->>'model' AS model FROM config_versions WHERE hash = ANY($1)`, [configs]);
    if (cfgs.length !== new Set(configs).size) throw new BadRequestException('unknown config hash');
    const nTasks = tasks === 'all'
      ? (await this.db.one('SELECT count(DISTINCT task_id)::int AS n FROM task_versions'))!.n
      : (await this.db.one('SELECT count(DISTINCT task_id)::int AS n FROM task_versions WHERE task_id = ANY($1)', [tasks]))!.n;
    if (!nTasks) throw new BadRequestException('no matching tasks; sync tasks first');

    const byCfg = new Map((await this.db.q(
      `SELECT config_hash, count(*)::int AS n, avg((usage->>'cost_usd')::float8) AS cost, avg((usage->>'latency_s')::float8) AS latency
       FROM trials WHERE status='done' AND config_hash = ANY($1) GROUP BY config_hash`, [configs])).map((r) => [r.config_hash, r]));
    const byHarness = new Map((await this.db.q(
      `SELECT c.spec->>'harness' AS harness, count(*)::int AS n, avg((t.usage->>'input_tokens')::float8) AS tin, avg((t.usage->>'output_tokens')::float8) AS tout,
              avg((t.usage->>'latency_s')::float8) AS latency
       FROM trials t JOIN config_versions c ON c.hash=t.config_hash WHERE t.status='done' GROUP BY 1`)).map((r) => [r.harness, r]));
    const judge = await this.db.one(`SELECT avg(coalesce((usage->>'judge_cost_usd')::float8,0)) AS j FROM trials WHERE status='done'`);
    const models = this.catalog.models();

    const trials = nTasks * n_trials;
    const per = cfgs.map((c) => {
      const h = byCfg.get(c.hash);
      const m = models[c.model];
      let perTrial: number, latency: number, basis: string;
      if (h && h.n >= 5 && h.cost != null) {
        perTrial = h.cost; latency = h.latency ?? DEFAULT_TOKENS.latency_s; basis = `history: mean of ${h.n} past trials of this config`;
      } else if (byHarness.get(c.harness)?.n >= 5 && m?.price_in_per_m != null) {
        const hh = byHarness.get(c.harness);
        perTrial = (hh.tin * m.price_in_per_m + hh.tout * (m.price_out_per_m ?? 0)) / 1e6; latency = hh.latency ?? DEFAULT_TOKENS.latency_s;
        basis = `harness average tokens (${Math.round(hh.tin)} in / ${Math.round(hh.tout)} out) x ${c.model} list price`;
      } else {
        perTrial = ((m?.price_in_per_m ?? 1) * DEFAULT_TOKENS.input + (m?.price_out_per_m ?? 3) * DEFAULT_TOKENS.output) / 1e6; latency = DEFAULT_TOKENS.latency_s;
        basis = `no history: assumed ${DEFAULT_TOKENS.input} in / ${DEFAULT_TOKENS.output} out tokens x list price (rough)`;
      }
      return { config_hash: c.hash, label: `${c.name}@v${c.version}`, trials, cost_per_trial: perTrial, est_cost: perTrial * trials, est_trial_seconds: latency * trials, basis };
    });
    const judgeCost = (judge?.j ?? 0) * trials * configs.length;
    const total = per.reduce((s, r) => s + r.est_cost, 0) + judgeCost;
    const seconds = per.reduce((s, r) => s + r.est_trial_seconds, 0) / concurrency;
    return {
      trials: trials * configs.length, tasks: nTasks, n_trials, concurrency,
      formula: 'cost = sum_configs( tasks x N x mean_cost_per_trial(config) ) + judge_overhead;  wall_time = sum(trial latency) / concurrency',
      per_config: per, judge_overhead_usd: judgeCost, est_cost_usd: total, est_wall_minutes: seconds / 60,
    };
  }
}
