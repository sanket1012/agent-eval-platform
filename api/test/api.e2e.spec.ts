/** Hits a real Postgres (skipped unless DATABASE_URL is set; run inside compose). */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { Db } from '../src/db.service';

const run = process.env.DATABASE_URL ? describe : describe.skip;

run('API (real Postgres)', () => {
  let app: INestApplication;
  const tasksDir = mkdtempSync(join(tmpdir(), 'tasks-'));
  const uniq = Date.now();   // tasks from earlier runs stay in the DB; scope assertions to this run
  const modelsYaml = join(mkdtempSync(join(tmpdir(), 'cfg-')), 'models.yaml');

  beforeAll(async () => {
    process.env.TASKS_DIR = tasksDir;
    process.env.MODELS_YAML = modelsYaml;
    writeFileSync(modelsYaml, 'models:\n  fake/scripted: { provider: fake, price_in_per_m: 1, price_out_per_m: 2 }\n');
    writeFileSync(join(tasksDir, 'a.yaml'), `id: api-t1-${uniq}\nprompt: write 42\ngraders:\n  - {type: exact_match, expected: "42"}\n`);
    writeFileSync(join(tasksDir, 'b.yaml'), `id: api-t2-${uniq}\nphases: [one, two]\ngraders:\n  - {type: exact_match, expected: "x"}\n`);
    writeFileSync(join(tasksDir, 'bad.yaml'), 'id: bad\n');
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    await app.init();
  });
  const created: string[] = [];
  const cfgNames: string[] = [];
  afterAll(async () => {
    // Leave the database as we found it: stray tasks would be swept into `tasks: "all"` experiments and
    // stray pending trials would be claimed by a running worker.
    const db = app.get(Db);
    await db.q('DELETE FROM experiments WHERE id = ANY($1::uuid[])', [created]);
    await db.q('DELETE FROM task_versions WHERE task_id LIKE $1', [`%-${uniq}`]);
    await db.q('DELETE FROM config_versions WHERE name = ANY($1)', [cfgNames]);
    await app.close();
  });

  it('syncs tasks idempotently and reports invalid ones', async () => {
    const first = await request(app.getHttpServer()).post('/tasks/sync').expect(201);
    expect(first.body.synced).toHaveLength(2);
    expect(first.body.synced.every((s: any) => s.new)).toBe(true);
    expect(first.body.errors).toHaveLength(1);
    const second = await request(app.getHttpServer()).post('/tasks/sync').expect(201);
    expect(second.body.synced.every((s: any) => !s.new)).toBe(true);
  });

  it('versions configs immutably, validates models, and runs a full experiment lifecycle', async () => {
    const http = app.getHttpServer();
    const name = `cfg-${Date.now()}`;
    cfgNames.push(name);
    const c1 = await request(http).post('/configs').send({ name, harness: 'minimal', model: 'fake/scripted', settings: { memory: false } }).expect(201);
    expect(c1.body).toMatchObject({ version: 1, created: true });
    const same = await request(http).post('/configs').send({ name, harness: 'minimal', model: 'fake/scripted', settings: { memory: false } }).expect(201);
    expect(same.body).toMatchObject({ hash: c1.body.hash, created: false });
    const c2 = await request(http).post('/configs').send({ name, harness: 'minimal', model: 'fake/scripted', settings: { memory: true } }).expect(201);
    expect(c2.body.version).toBe(2);
    expect(c2.body.hash).not.toBe(c1.body.hash);
    await request(http).post('/configs').send({ name: 'x', harness: 'minimal', model: 'no/such' }).expect(400);

    const tasks = (await request(http).get('/tasks')).body.filter((t: any) => t.id.endsWith(`-${uniq}`));
    const e = await request(http).post('/experiments').send({ name: 'e2e', n_trials: 3, configs: [c1.body.hash, c2.body.hash], tasks: tasks.map((t: any) => t.id) }).expect(201);
    created.push(e.body.id);
    expect(e.body.trials).toBe(2 * 2 * 3);

    const detail = (await request(http).get(`/experiments/${e.body.id}`).expect(200)).body;
    expect(detail.progress).toEqual([{ status: 'pending', n: 12 }]);
    expect(detail.configs).toHaveLength(2);
    expect(typeof detail.configs[0].n_done).toBe('number');   // aggregates must be JSON numbers, not pg numeric strings
    expect(detail.configs[0].pass_rate).toBeNull();            // nothing finished yet: null, not 0

    expect((await request(http).post(`/experiments/${e.body.id}/cancel`).expect(201)).body.cancelled_trials).toBe(12);
    const csv = await request(http).get(`/experiments/${e.body.id}/export?format=csv`).expect(200);
    expect(csv.text.split('\n')[0]).toContain('trial_id,task_id');
    expect(csv.text.trim().split('\n')).toHaveLength(13);
    const one = (await request(http).get(`/experiments/${e.body.id}/trials`)).body[0];
    expect((await request(http).get(`/trials/${one.id}`).expect(200)).body.config.harness).toBe('minimal');
    await request(http).get('/trials/00000000-0000-0000-0000-000000000000').expect(404);
  });
});
