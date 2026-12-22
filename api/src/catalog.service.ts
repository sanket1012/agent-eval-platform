import { Injectable } from '@nestjs/common';
import { readFileSync } from 'fs';
import { load } from 'js-yaml';

export interface ModelEntry { provider: string; price_in_per_m?: number; price_out_per_m?: number }

@Injectable()
export class Catalog {
  private readonly path = process.env.MODELS_YAML ?? '/config/models.yaml';
  models(): Record<string, ModelEntry> {
    return (load(readFileSync(this.path, 'utf8')) as { models: Record<string, ModelEntry> }).models;
  }
  has(id: string): boolean { return id in this.models(); }
}
