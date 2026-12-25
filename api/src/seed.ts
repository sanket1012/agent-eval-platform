import { BadRequestException, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { load } from 'js-yaml';
import { join } from 'path';
import { Catalog } from './catalog.service';
import { Db } from './db.service';
import { specHash } from './hash';
import { ConfigSchema, TaskSchema } from './schemas';

/** Store one validated task as an immutable content-hashed version. Same content again is a no-op. */
export async function saveTask(db: Db, data: unknown, allowRevert = false): Promise<{ id: string; hash: string; new: boolean; reverted?: boolean } | { error: string }> {
  const parsed = TaskSchema.safeParse(data);
  if (!parsed.success) return { error: parsed.error.issues.map((i) => `${i.path.join('.') || 'task'}: ${i.message}`).join('; ') };
  const hash = specHash(parsed.data);
  const r = await db.q('INSERT INTO task_versions (hash, task_id, spec) VALUES ($1,$2,$3) ON CONFLICT (hash) DO NOTHING RETURNING hash',
    [hash, parsed.data.id, JSON.stringify(parsed.data)]);
  if (r.length) return { id: parsed.data.id, hash, new: true };
  // Content seen before. "Latest version" is the newest row, so if an edit goes BACK to older content (for example removing the
  // mock tools again) that older version must become the latest again. The content itself is never changed.
  const latest = await db.one('SELECT hash FROM task_versions WHERE task_id=$1 ORDER BY created_at DESC LIMIT 1', [parsed.data.id]);
  if (allowRevert && latest && latest.hash !== hash) {   // only a deliberate save: the start-up seed must never undo an edit made in the UI
    await db.q('UPDATE task_versions SET created_at = now() WHERE hash=$1', [hash]);
    return { id: parsed.data.id, hash, new: false, reverted: true };
  }
  return { id: parsed.data.id, hash, new: false };
}

/** Add a task from pasted YAML (the "Add task" form). */
export async function addTaskYaml(db: Db, text: string, extra: { tools?: unknown[]; disable_builtin_tools?: unknown } = {}) {
  let doc: unknown;
  try { doc = load(text); } catch (e) { throw new BadRequestException(`not valid YAML: ${(e as Error).message}`); }
  if (doc && typeof doc === 'object' && !Array.isArray(doc)) {
    // The form's structured fields win over the YAML text. An empty list / null removes the setting (so an edit can drop its tools).
    const d = doc as Record<string, unknown>;
    if (extra.tools !== undefined) { if (extra.tools.length) d.tools = extra.tools; else delete d.tools; }
    if (extra.disable_builtin_tools !== undefined) { if (extra.disable_builtin_tools === null || (Array.isArray(extra.disable_builtin_tools) && !extra.disable_builtin_tools.length)) delete d.disable_builtin_tools; else d.disable_builtin_tools = extra.disable_builtin_tools; }
  }
  const r = await saveTask(db, doc, true);
  if ('error' in r) throw new BadRequestException(r.error);
  return r;
}

/** Load every tasks/*.yaml into the DB as immutable content-hashed versions. Idempotent. */
export async function syncTasks(db: Db, dir: string) {
  const out: { id: string; hash: string; new: boolean }[] = [];
  const errors: { file: string; error: string }[] = [];
  for (const f of readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).sort()) {
    const r = await saveTask(db, load(readFileSync(join(dir, f), 'utf8')));
    if ('error' in r) errors.push({ file: f, error: r.error }); else out.push(r);
  }
  return { synced: out, errors };
}

/**
 * Configs are immutable. Posting the same content again returns the existing version; posting changed content
 * under an existing name creates version N+1, so any past experiment still points at exactly what it ran.
 */
export async function upsertConfig(db: Db, catalog: Catalog, body: unknown) {
  const p = ConfigSchema.safeParse(body);
  if (!p.success) throw new BadRequestException(p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
  const { name, harness, model, settings } = p.data;
  if (!catalog.has(model)) throw new BadRequestException(`unknown model ${model}; add it to config/models.yaml`);
  const known = (await db.q("SELECT name FROM worker_registry WHERE kind='harness' ORDER BY name")).map((r) => r.name as string);
  if (known.length && !known.includes(harness)) throw new BadRequestException(`unknown harness ${harness}; available: ${known.join(', ')}`);
  // Identity of a config is its content (name + harness + model + settings), never a mutable row.
  const base = { name, harness, model, settings };
  const hash = specHash(base);
  const dup = await db.one('SELECT hash, name, version FROM config_versions WHERE hash=$1', [hash]);
  if (dup) return { ...dup, created: false };
  const version = ((await db.one('SELECT max(version) AS v FROM config_versions WHERE name=$1', [name]))?.v ?? 0) + 1;
  const spec = { ...base, version };
  await db.q('INSERT INTO config_versions (hash, name, version, spec) VALUES ($1,$2,$3,$4)', [hash, name, version, JSON.stringify(spec)]);
  return { hash, name, version, created: true };
}

/** Load the task files and the starter configs. Safe to run on every start: identical content creates nothing new. */
export async function seedFromFiles(db: Db, catalog: Catalog, tasksDir: string, configsFile: string) {
  const t = await syncTasks(db, tasksDir);
  const configs = existsSync(configsFile) ? ((load(readFileSync(configsFile, 'utf8')) as { configs?: unknown[] })?.configs ?? []) : [];
  let configsCreated = 0;
  for (const c of configs) if ((await upsertConfig(db, catalog, c)).created) configsCreated++;
  return { tasks: t.synced.length, tasksNew: t.synced.filter((s) => s.new).length, taskErrors: t.errors, configs: configs.length, configsCreated };
}

/**
 * First-run convenience: with SEED_ON_START=1 (set in docker-compose) the API loads tasks/ and config/configs.yaml at start,
 * so a fresh `docker compose up` shows the tasks in tasks/ and the starter configs immediately. Off by default (tests, scripts).
 */
@Injectable()
export class SeedService implements OnApplicationBootstrap {
  private readonly log = new Logger('seed');
  constructor(private readonly db: Db, private readonly catalog: Catalog) {}
  async onApplicationBootstrap() {
    if (process.env.SEED_ON_START !== '1') return;
    try {
      const r = await seedFromFiles(this.db, this.catalog, process.env.TASKS_DIR ?? '/tasks', process.env.CONFIGS_YAML ?? '/config/configs.yaml');
      this.log.log(`tasks: ${r.tasks} loaded (${r.tasksNew} new); configs: ${r.configs} listed (${r.configsCreated} new)` + (r.taskErrors.length ? `; INVALID task files: ${r.taskErrors.map((e) => e.file).join(', ')}` : ''));
    } catch (e) { this.log.warn(`seeding skipped: ${(e as Error).message}`); }
  }
}
