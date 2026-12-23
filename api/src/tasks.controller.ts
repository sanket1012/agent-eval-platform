import { Controller, Get, Param, NotFoundException, Post } from '@nestjs/common';
import { readdirSync, readFileSync } from 'fs';
import { load } from 'js-yaml';
import { join } from 'path';
import { Db } from './db.service';
import { specHash } from './hash';
import { TaskSchema } from './schemas';

@Controller()
export class TasksController {
  constructor(private readonly db: Db) {}

  @Get('health')
  health() { return { ok: true }; }

  /** Load every tasks/*.yaml into the DB as immutable content-hashed versions. Idempotent. */
  @Post('tasks/sync')
  async sync() {
    const dir = process.env.TASKS_DIR ?? '/tasks';
    const out: { id: string; hash: string; new: boolean }[] = [];
    const errors: { file: string; error: string }[] = [];
    for (const f of readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).sort()) {
      const parsed = TaskSchema.safeParse(load(readFileSync(join(dir, f), 'utf8')));
      if (!parsed.success) { errors.push({ file: f, error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') }); continue; }
      const hash = specHash(parsed.data);
      const r = await this.db.q('INSERT INTO task_versions (hash, task_id, spec) VALUES ($1,$2,$3) ON CONFLICT (hash) DO NOTHING RETURNING hash',
        [hash, parsed.data.id, JSON.stringify(parsed.data)]);
      out.push({ id: parsed.data.id, hash, new: r.length > 0 });
    }
    return { synced: out, errors };
  }

  /** Latest version of each task. */
  @Get('tasks')
  tasks() {
    return this.db.q(`SELECT DISTINCT ON (task_id) task_id AS id, hash, spec->>'category' AS category, spec->>'description' AS description,
                        spec->>'difficulty' AS difficulty, spec->'tags' AS tags,
                        (SELECT coalesce(jsonb_agg(g->>'type'), '[]'::jsonb) FROM jsonb_array_elements(spec->'graders') g) AS graders,
                        jsonb_array_length(coalesce(spec->'phases','[]'::jsonb)) AS n_phases, created_at
                      FROM task_versions ORDER BY task_id, created_at DESC`);
  }

  @Get('tasks/:id')
  async task(@Param('id') id: string) {
    const r = await this.db.one('SELECT hash, spec, created_at FROM task_versions WHERE task_id=$1 ORDER BY created_at DESC LIMIT 1', [id]);
    if (!r) throw new NotFoundException();
    return r;
  }
}
