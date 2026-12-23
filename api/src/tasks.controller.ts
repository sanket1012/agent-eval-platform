import { BadRequestException, Body, Controller, Get, Param, NotFoundException, Post } from '@nestjs/common';
import { Db } from './db.service';
import { addTaskYaml, syncTasks } from './seed';

@Controller()
export class TasksController {
  constructor(private readonly db: Db) {}

  @Get('health')
  health() { return { ok: true }; }

  /** Load every tasks/*.yaml into the DB as immutable content-hashed versions. Idempotent. */
  @Post('tasks/sync')
  sync() { return syncTasks(this.db, process.env.TASKS_DIR ?? '/tasks'); }

  /** Add (or update, as a new version) one task from YAML text. */
  @Post('tasks')
  add(@Body() body: { yaml?: string }) {
    if (typeof body?.yaml !== 'string' || !body.yaml.trim()) throw new BadRequestException('send {"yaml": "<task yaml>"}');
    return addTaskYaml(this.db, body.yaml);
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
