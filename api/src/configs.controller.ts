import { Body, Controller, Get, Post } from '@nestjs/common';
import { Catalog } from './catalog.service';
import { Db } from './db.service';
import { deleteConfigs } from './deletion';
import { upsertConfig } from './seed';

@Controller()
export class ConfigsController {
  constructor(private readonly db: Db, private readonly catalog: Catalog) {}

  @Get('models')
  models() { return this.catalog.models(); }

  @Get('harnesses')
  async harnesses() { return (await this.db.q("SELECT name FROM worker_registry WHERE kind='harness' ORDER BY name")).map((r) => r.name); }

  /** Configs are immutable: same content returns the existing version, changed content under a name creates the next one. */
  @Post('configs')
  create(@Body() body: unknown) { return upsertConfig(this.db, this.catalog, body); }

  /** Newest first, so a config just created is at the top. */
  @Get('configs')
  list() {
    // used_by: how many experiments ran this version. A version that was used cannot be deleted.
    return this.db.q(`SELECT c.hash, c.name, c.version, c.spec, c.created_at,
                        (SELECT count(DISTINCT e.experiment_id) FROM experiment_configs e WHERE e.config_hash = c.hash)::int AS used_by
                      FROM config_versions c ORDER BY c.created_at DESC, c.name, c.version DESC`);
  }

  /** Delete the selected config versions that no experiment used; reports what was deleted and what was refused. */
  @Post('configs/delete')
  remove(@Body() body: unknown) { return deleteConfigs(this.db, body); }
}
