import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import { Db } from './db.service';

@Controller('trials')
export class TrialsController {
  constructor(private readonly db: Db) {}

  /** One trial in full: result, grader reasoning, retry history, config and task as run, and the normalized trace. */
  @Get(':id')
  async get(@Param('id') id: string) {
    const t = await this.db.one(
      `SELECT t.*, e.seq AS experiment_seq, e.name AS experiment_name, c.spec AS config, k.spec AS task, tr.events, tr.messages, tr.harness_meta
       FROM trials t JOIN experiments e ON e.id=t.experiment_id JOIN config_versions c ON c.hash=t.config_hash JOIN task_versions k ON k.hash=t.task_hash
       LEFT JOIN trial_traces tr ON tr.trial_id=t.id WHERE t.id=$1`, [id]).catch(() => undefined);
    if (!t) throw new NotFoundException();
    return t;
  }
}
