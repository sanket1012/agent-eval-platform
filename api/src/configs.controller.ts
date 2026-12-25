import { Body, Controller, Get, Post } from '@nestjs/common';
import { Catalog } from './catalog.service';
import { Db } from './db.service';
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
  list() { return this.db.q('SELECT hash, name, version, spec, created_at FROM config_versions ORDER BY created_at DESC, name, version DESC'); }
}
