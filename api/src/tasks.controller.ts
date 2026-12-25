import { BadRequestException, Body, Controller, Get, Param, NotFoundException, Post } from '@nestjs/common';
import { dump } from 'js-yaml';
import { Db } from './db.service';
import { deleteTasks } from './deletion';
import { addTaskYaml, syncTasks } from './seed';

@Controller()
export class TasksController {
  constructor(private readonly db: Db) {}

  @Get('health')
  health() { return { ok: true }; }

  /** Load every tasks/*.yaml into the DB as immutable content-hashed versions. Idempotent. */
  @Post('tasks/sync')
  sync() { return syncTasks(this.db, process.env.TASKS_DIR ?? '/tasks'); }

  /** Delete the selected tasks (every version) that no experiment ran; reports what was deleted and what was refused. */
  @Post('tasks/delete')
  remove(@Body() body: unknown) { return deleteTasks(this.db, body); }

  /** Add (or update, as a new version) one task from YAML text. */
  @Post('tasks')
  add(@Body() body: { yaml?: string; tools?: unknown[]; disable_builtin_tools?: unknown }) {
    if (typeof body?.yaml !== 'string' || !body.yaml.trim()) throw new BadRequestException('send {"yaml": "<task yaml>", "tools": [...]?, "disable_builtin_tools": ...?}');
    if (body.tools !== undefined && !Array.isArray(body.tools)) throw new BadRequestException('tools must be a list');
    return addTaskYaml(this.db, body.yaml, { tools: body.tools, disable_builtin_tools: body.disable_builtin_tools });
  }

  /** Latest version of each task, newest first (a task just added or edited is at the top). */
  @Get('tasks')
  tasks() {
    return this.db.q(`SELECT * FROM (
                        SELECT DISTINCT ON (task_id) task_id AS id, hash, spec->>'category' AS category, spec->>'description' AS description,
                          spec->>'difficulty' AS difficulty, spec->'tags' AS tags,
                          (SELECT coalesce(jsonb_agg(g->>'type'), '[]'::jsonb) FROM jsonb_array_elements(spec->'graders') g) AS graders,
                          jsonb_array_length(coalesce(spec->'phases','[]'::jsonb)) AS n_phases,
                          jsonb_array_length(coalesce(spec->'tools','[]'::jsonb)) AS n_tools,
                          (SELECT coalesce(jsonb_agg(t->>'name'), '[]'::jsonb) FROM jsonb_array_elements(coalesce(spec->'tools','[]'::jsonb)) t) AS tool_names,
                          spec->'disable_builtin_tools' AS disable_builtin_tools, created_at,
                          (SELECT count(DISTINCT t.experiment_id) FROM trials t JOIN task_versions u ON u.hash = t.task_hash WHERE u.task_id = task_versions.task_id)::int AS used_by
                        FROM task_versions ORDER BY task_id, created_at DESC
                      ) latest ORDER BY created_at DESC, id`);
  }

  /** The latest version split the way the edit form wants it: YAML for the plain fields, structured data for the mock tools. */
  @Get('tasks/:id/yaml')
  async taskYaml(@Param('id') id: string) {
    const r = await this.db.one('SELECT hash, spec FROM task_versions WHERE task_id=$1 ORDER BY created_at DESC LIMIT 1', [id]);
    if (!r) throw new NotFoundException();
    const { tools, disable_builtin_tools, ...rest } = r.spec as Record<string, unknown>;
    return { hash: r.hash, yaml: dump(rest, { lineWidth: 120, noRefs: true }), tools: tools ?? [], disable_builtin_tools: disable_builtin_tools ?? null };
  }

  @Get('tasks/:id')
  async task(@Param('id') id: string) {
    const r = await this.db.one('SELECT hash, spec, created_at FROM task_versions WHERE task_id=$1 ORDER BY created_at DESC LIMIT 1', [id]);
    if (!r) throw new NotFoundException();
    return r;
  }
}
