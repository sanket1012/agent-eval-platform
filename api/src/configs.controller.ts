import { BadRequestException, Body, Controller, Get, Post } from '@nestjs/common';
import { Catalog } from './catalog.service';
import { Db } from './db.service';
import { specHash } from './hash';
import { ConfigSchema } from './schemas';

@Controller()
export class ConfigsController {
  constructor(private readonly db: Db, private readonly catalog: Catalog) {}

  @Get('models')
  models() { return this.catalog.models(); }

  @Get('harnesses')
  async harnesses() { return (await this.db.q("SELECT name FROM worker_registry WHERE kind='harness' ORDER BY name")).map((r) => r.name); }

  /**
   * Configs are immutable. Posting the same content again returns the existing version; posting changed content
   * under an existing name creates version N+1, so any past experiment still points at exactly what it ran.
   */
  @Post('configs')
  async create(@Body() body: unknown) {
    const p = ConfigSchema.safeParse(body);
    if (!p.success) throw new BadRequestException(p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
    const { name, harness, model, settings } = p.data;
    if (!this.catalog.has(model)) throw new BadRequestException(`unknown model ${model}; add it to config/models.yaml`);
    const known = (await this.harnesses()) as string[];
    if (known.length && !known.includes(harness)) throw new BadRequestException(`unknown harness ${harness}; available: ${known.join(', ')}`);
    // Identity of a config is its content (name + harness + model + settings), never a mutable row.
    const base = { name, harness, model, settings };
    const hash = specHash(base);
    const dup = await this.db.one('SELECT hash, name, version FROM config_versions WHERE hash=$1', [hash]);
    if (dup) return { ...dup, created: false };
    const version = ((await this.db.one('SELECT max(version) AS v FROM config_versions WHERE name=$1', [name]))?.v ?? 0) + 1;
    const spec = { ...base, version };
    await this.db.q('INSERT INTO config_versions (hash, name, version, spec) VALUES ($1,$2,$3,$4)', [hash, name, version, JSON.stringify(spec)]);
    return { hash, name, version, created: true };
  }

  @Get('configs')
  list() { return this.db.q('SELECT hash, name, version, spec, created_at FROM config_versions ORDER BY name, version'); }
}
