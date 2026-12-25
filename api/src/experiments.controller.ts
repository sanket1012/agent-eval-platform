import { BadRequestException, Body, Controller, Get, NotFoundException, Param, Post, Query, Res } from '@nestjs/common';
import { Response } from 'express';
import { Db } from './db.service';
import { toCsv } from './csv';
import { expandTrials } from './expand';
import { ExperimentSchema } from './schemas';
import { TOOL_EXPORT_SQL, TOOL_LATERAL_SQL } from './toolsql';

@Controller('experiments')
export class ExperimentsController {
  constructor(private readonly db: Db) {}

  @Post()
  async create(@Body() body: unknown) {
    const p = ExperimentSchema.safeParse(body);
    if (!p.success) throw new BadRequestException(p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
    const { name, hypothesis, n_trials, configs, tasks, max_attempts } = p.data;

    const cfgRows = await this.db.q('SELECT hash, name, version FROM config_versions WHERE hash = ANY($1)', [configs]);
    if (cfgRows.length !== new Set(configs).size) throw new BadRequestException('unknown config hash');
    const taskRows = tasks === 'all'
      ? await this.db.q('SELECT DISTINCT ON (task_id) hash, task_id AS id FROM task_versions ORDER BY task_id, created_at DESC')
      : await this.db.q('SELECT DISTINCT ON (task_id) hash, task_id AS id FROM task_versions WHERE task_id = ANY($1) ORDER BY task_id, created_at DESC', [tasks]);
    if (tasks !== 'all' && taskRows.length !== tasks.length) throw new BadRequestException('unknown task id(s) (did you POST /tasks/sync?)');
    if (!taskRows.length) throw new BadRequestException('no tasks; POST /tasks/sync first');

    const rows = expandTrials(taskRows, [...new Set(configs)], n_trials);
    const client = await this.db.pool.connect();
    try {
      await client.query('BEGIN');
      const e = (await client.query('INSERT INTO experiments (name, hypothesis, n_trials) VALUES ($1,$2,$3) RETURNING id, seq', [name, hypothesis ?? null, n_trials])).rows[0];
      for (const c of cfgRows)
        await client.query('INSERT INTO experiment_configs (experiment_id, config_hash, label) VALUES ($1,$2,$3)', [e.id, c.hash, `${c.name}@v${c.version}`]);
      await client.query(
        `INSERT INTO trials (experiment_id, task_hash, task_id, config_hash, trial_index, max_attempts)
         SELECT $1, * , $6::int FROM unnest($2::text[], $3::text[], $4::text[], $5::int[])`,
        [e.id, rows.map((r) => r.taskHash), rows.map((r) => r.taskId), rows.map((r) => r.configHash), rows.map((r) => r.trialIndex), max_attempts]);
      await client.query('COMMIT');
      return { id: e.id, seq: e.seq, trials: rows.length, tasks: taskRows.length, configs: cfgRows.length, n_trials };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  @Get()
  list() {
    return this.db.q(`SELECT e.id, e.seq, e.name, e.hypothesis, e.n_trials, e.cancelled, e.created_at,
        count(t.*)::int AS trials, (count(*) FILTER (WHERE t.status IN ('done','error','cancelled')))::int AS finished,
        (count(*) FILTER (WHERE t.status='error'))::int AS errors,
        (count(*) FILTER (WHERE t.status='running'))::int AS running,
        (count(*) FILTER (WHERE t.status='pending'))::int AS pending,
        count(DISTINCT t.task_id)::int AS n_tasks, count(DISTINCT t.config_hash)::int AS n_configs,
        (coalesce(sum((t.usage->>'cost_usd')::float8), 0) + coalesce(sum((t.usage->>'judge_cost_usd')::float8), 0))::float8 AS cost_usd,
        coalesce(bool_or(jsonb_array_length(coalesce(tv.spec->'tools', '[]'::jsonb)) > 0), false) AS has_tools
      FROM experiments e LEFT JOIN trials t ON t.experiment_id = e.id LEFT JOIN task_versions tv ON tv.hash = t.task_hash
      GROUP BY e.id ORDER BY e.seq DESC`);
  }

  @Get(':id')
  async get(@Param('id') id: string) {
    const e = await this.db.one('SELECT * FROM experiments WHERE id=$1', [id]).catch(() => undefined);
    if (!e) throw new NotFoundException();
    const progress = await this.db.q('SELECT status, count(*)::int AS n FROM trials WHERE experiment_id=$1 GROUP BY status', [id]);
    const perConfig = await this.db.q(
      `SELECT ec.config_hash, ec.label, c.spec,
         count(DISTINCT t.task_id)::int AS n_tasks,
         count(*) FILTER (WHERE t.status='done')::int AS n_done,
         count(*) FILTER (WHERE t.status='error')::int AS n_error,
         count(*) FILTER (WHERE t.status IN ('pending','running'))::int AS n_open,
         (avg(t.score) FILTER (WHERE t.status='done'))::float8 AS mean_score,
         (avg(t.passed::int) FILTER (WHERE t.status='done'))::float8 AS pass_rate,
         sum((t.usage->>'cost_usd')::float8) AS cost_usd,
         sum(coalesce((t.usage->>'judge_cost_usd')::float8, 0)) AS judge_cost_usd,
         sum((t.usage->>'input_tokens')::float8 + (t.usage->>'output_tokens')::float8) AS tokens,
         (avg((t.usage->>'latency_s')::float8) FILTER (WHERE t.status='done'))::float8 AS mean_latency_s
       FROM experiment_configs ec JOIN config_versions c ON c.hash = ec.config_hash
       LEFT JOIN trials t ON t.experiment_id = ec.experiment_id AND t.config_hash = ec.config_hash
       WHERE ec.experiment_id=$1 GROUP BY ec.config_hash, ec.label, c.spec ORDER BY ec.label`, [id]);
    return { ...e, progress, configs: perConfig };
  }

  @Get(':id/trials')
  trials(@Param('id') id: string, @Query('config') config?: string, @Query('task') task?: string, @Query('status') status?: string) {
    return this.db.q(
      `SELECT t.id, t.task_id, t.config_hash, ec.label AS config, t.trial_index, t.status, t.outcome, t.passed, t.score,
              t.error_class, t.attempts, t.usage, t.started_at, t.finished_at
       FROM trials t JOIN experiment_configs ec ON ec.experiment_id=t.experiment_id AND ec.config_hash=t.config_hash
       WHERE t.experiment_id=$1 AND ($2::text IS NULL OR t.config_hash=$2) AND ($3::text IS NULL OR t.task_id=$3) AND ($4::text IS NULL OR t.status=$4)
       ORDER BY t.task_id, ec.label, t.trial_index`, [id, config ?? null, task ?? null, status ?? null]);
  }

  @Post(':id/cancel')
  async cancel(@Param('id') id: string) {
    await this.db.q('UPDATE experiments SET cancelled=true WHERE id=$1', [id]);
    const r = await this.db.q("UPDATE trials SET status='cancelled' WHERE experiment_id=$1 AND status='pending' RETURNING id", [id]);
    return { cancelled_trials: r.length };
  }

  /** Everything needed to re-analyse offline: one row per trial with config, task, score, cost, latency, tokens. */
  @Get(':id/export')
  async export(@Param('id') id: string, @Query('format') format: string = 'json', @Res() res: Response) {
    const rows = await this.db.q(
      `SELECT t.id AS trial_id, t.task_id, t.task_hash, ec.label AS config, t.config_hash, c.spec->>'harness' AS harness,
              c.spec->>'model' AS model, c.spec->'settings' AS settings, t.trial_index, t.status, t.outcome, t.passed, t.score,
              t.error_class, t.attempts, (t.usage->>'input_tokens')::float8 AS input_tokens, (t.usage->>'output_tokens')::float8 AS output_tokens, (t.usage->>'cache_read_tokens')::float8 AS cache_read_tokens, (t.usage->>'cache_write_tokens')::float8 AS cache_write_tokens,
              (t.usage->>'api_calls')::float8 AS api_calls, (t.usage->>'steps')::float8 AS steps,
              (t.usage->>'cost_usd')::float8 AS cost_usd, (t.usage->>'judge_cost_usd')::float8 AS judge_cost_usd, (t.usage->>'latency_s')::float8 AS latency_s,
              ${TOOL_EXPORT_SQL}, t.grader_results
       FROM trials t JOIN experiment_configs ec ON ec.experiment_id=t.experiment_id AND ec.config_hash=t.config_hash
       JOIN config_versions c ON c.hash=t.config_hash JOIN task_versions k ON k.hash=t.task_hash ${TOOL_LATERAL_SQL} WHERE t.experiment_id=$1 ORDER BY t.task_id, ec.label, t.trial_index`, [id]);
    const seq = (await this.db.one('SELECT seq FROM experiments WHERE id=$1', [id]))?.seq;
    const code = seq ? `EXP-${String(seq).padStart(3, '0')}` : id;
    if (format === 'csv') {
      res.setHeader('Content-Type', 'text/csv'); res.setHeader('Content-Disposition', `attachment; filename="${code}.csv"`);
      return res.send(toCsv(rows));
    }
    res.setHeader('Content-Disposition', `attachment; filename="${code}.json"`);
    return res.json(rows);
  }
}
