import { BadRequestException, ConflictException } from '@nestjs/common';
import { Db } from './db.service';

/**
 * Deleting tasks and configs.
 *
 * Rule: anything an experiment has used stays. A result is only evidence while the exact task and config versions behind it
 * still exist, so a task or config that any experiment ran is never deleted (the database enforces the same with foreign keys
 * that do not cascade). What is unused can go. A task is deleted whole (every version), a config one version at a time.
 * The caller learns what was deleted, what was refused because it is in use, and what did not exist.
 */
export interface DeleteResult { deleted: string[]; in_use: string[]; not_found: string[] }

function ids(body: unknown, field: string): string[] {
  const v = (body as Record<string, unknown> | null)?.[field];
  if (!Array.isArray(v) || !v.length || v.length > 500 || v.some((x) => typeof x !== 'string' || !x)) {
    throw new BadRequestException(`send {"${field}": ["..."]} with 1 to 500 non-empty strings`);
  }
  return [...new Set(v as string[])];
}

/** A reference can appear between our check and the delete (an experiment launched meanwhile): the foreign key then refuses, and that is a conflict, not a crash. */
async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try { return await run(); } catch (e) {
    if ((e as { code?: string }).code === '23503') throw new ConflictException('something you selected was just used by an experiment; nothing was deleted, reload and try again');
    throw e;
  }
}

export async function deleteConfigs(db: Db, body: unknown): Promise<DeleteResult> {
  const wanted = ids(body, 'hashes');
  return guarded(async () => {
    const exist = new Set((await db.q('SELECT hash FROM config_versions WHERE hash = ANY($1)', [wanted])).map((r) => r.hash as string));
    const gone = (await db.q(
      `DELETE FROM config_versions c WHERE c.hash = ANY($1)
         AND NOT EXISTS (SELECT 1 FROM experiment_configs e WHERE e.config_hash = c.hash)
         AND NOT EXISTS (SELECT 1 FROM trials t WHERE t.config_hash = c.hash)
       RETURNING c.hash`, [wanted])).map((r) => r.hash as string);
    const done = new Set(gone);
    return { deleted: gone, in_use: [...exist].filter((h) => !done.has(h)), not_found: wanted.filter((h) => !exist.has(h)) };
  });
}

export async function deleteTasks(db: Db, body: unknown): Promise<DeleteResult> {
  const wanted = ids(body, 'ids');
  return guarded(async () => {
    const exist = new Set((await db.q('SELECT DISTINCT task_id FROM task_versions WHERE task_id = ANY($1)', [wanted])).map((r) => r.task_id as string));
    const gone = [...new Set((await db.q(
      `DELETE FROM task_versions v WHERE v.task_id = ANY($1)
         AND NOT EXISTS (SELECT 1 FROM trials t JOIN task_versions u ON u.hash = t.task_hash WHERE u.task_id = v.task_id)
       RETURNING v.task_id`, [wanted])).map((r) => r.task_id as string))];
    const done = new Set(gone);
    return { deleted: gone, in_use: [...exist].filter((t) => !done.has(t)), not_found: wanted.filter((t) => !exist.has(t)) };
  });
}
