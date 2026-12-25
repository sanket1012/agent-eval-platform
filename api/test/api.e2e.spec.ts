/** Hits a real Postgres (skipped unless DATABASE_URL is set; run inside compose). */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { Catalog } from '../src/catalog.service';
import { Db } from '../src/db.service';
import { seedFromFiles } from '../src/seed';

const run = process.env.DATABASE_URL ? describe : describe.skip;
const MIGRATIONS = process.env.MIGRATIONS_DIR ?? join(__dirname, '..', '..', 'db', 'migrations');

/** Each run gets its own throwaway database, so tests never touch (or leave debris in) the dev data. */
async function createThrowawayDb(): Promise<{ url: string; drop: () => Promise<void> }> {
  const base = new URL(process.env.DATABASE_URL!);
  const name = `evals_test_${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  const admin = new Client({ connectionString: base.toString() });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${name}"`);
  const u = new URL(base.toString()); u.pathname = `/${name}`;
  const c = new Client({ connectionString: u.toString() });
  await c.connect();
  for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()) await c.query(readFileSync(join(MIGRATIONS, f), 'utf8'));
  await c.end();
  return { url: u.toString(), drop: async () => { await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`); await admin.end(); } };
}

run('API (real Postgres)', () => {
  let app: INestApplication;
  const tasksDir = mkdtempSync(join(tmpdir(), 'tasks-'));
  const uniq = Date.now();   // tasks from earlier runs stay in the DB; scope assertions to this run
  const modelsYaml = join(mkdtempSync(join(tmpdir(), 'cfg-')), 'models.yaml');

  let testDb: Awaited<ReturnType<typeof createThrowawayDb>>;
  beforeAll(async () => {
    testDb = await createThrowawayDb();
    process.env.DATABASE_URL = testDb.url;   // must be set before the Db provider is constructed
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
    await app.close();
    await testDb.drop();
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
    // The list is newest first, so what was just created is at the top (not alphabetical).
    const listed = (await request(http).get('/configs').expect(200)).body as any[];
    expect(listed.slice(0, 2).map((c) => [c.name, c.version])).toEqual([[name, 2], [name, 1]]);
    expect(listed[0].created_at).toBeTruthy();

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

  it('analysis: leaderboard + paired comparison from stored trials; estimate before launch', async () => {
    const http = app.getHttpServer();
    const db = app.get(Db);
    const mk = async (name: string, settings: object) => (await request(http).post('/configs').send({ name, harness: 'minimal', model: 'fake/scripted', settings }).expect(201)).body.hash as string;
    const base = await mk(`an-base-${uniq}`, { memory: false });
    const cand = await mk(`an-cand-${uniq}`, { memory: true });
    const taskIds = (await request(http).get('/tasks')).body.filter((t: any) => t.id.endsWith(`-${uniq}`)).map((t: any) => t.id);
    const e = (await request(http).post('/experiments').send({ name: 'an', n_trials: 3, configs: [base, cand], tasks: taskIds }).expect(201)).body;

    const before = await request(http).post('/experiments/estimate').send({ configs: [base, cand], n_trials: 5 }).expect(201);
    expect(before.body.trials).toBe(taskIds.length * 2 * 5);
    expect(before.body.per_config[0].basis).toMatch(/no history|history|harness/);
    expect(typeof before.body.est_cost_usd).toBe('number');

    // act as a worker: candidate passes the first task, baseline never does
    const usage = (cost: number) => JSON.stringify({ cost_usd: cost, latency_s: 5, input_tokens: 100, output_tokens: 10, steps: 2 });
    await db.q(`UPDATE trials SET status='done', outcome='completed', passed=(config_hash=$2 AND task_id=$3), score=(CASE WHEN config_hash=$2 AND task_id=$3 THEN 1 ELSE 0 END),
                usage=$4::jsonb, finished_at=now() WHERE experiment_id=$1`, [e.id, cand, taskIds[0], usage(0.01)]);
    const a = (await request(http).get(`/experiments/${e.id}/analysis`).expect(200)).body;
    expect(a.leaderboard).toHaveLength(2);
    expect(a.comparisons).toHaveLength(1);
    expect(typeof a.leaderboard[0].pass_rate.est).toBe('number');
    // the trial export reproduces the numbers the UI shows: per-task means first, then the mean over tasks, per config
    const rows = (await request(http).get(`/experiments/${e.id}/export?format=json`).expect(200)).body as any[];
    expect(rows).toHaveLength(taskIds.length * 2 * 3);
    for (const row of a.leaderboard) {
      const mine = rows.filter((r) => r.config_hash === row.config_hash && r.status === 'done');
      const perTask = new Map<string, number[]>();
      for (const r of mine) perTask.set(r.task_id, [...(perTask.get(r.task_id) ?? []), r.passed ? 1 : 0]);
      const macro = [...perTask.values()].map((v) => v.reduce((x, y) => x + y, 0) / v.length).reduce((x, y) => x + y, 0) / perTask.size;
      expect(row.pass_rate.est).toBeCloseTo(macro, 10);
    }
    const pass = a.comparisons[0].subsets.all.pass;
    expect(pass.delta.est).toBeCloseTo(1 / taskIds.length, 10);
    expect(pass.mcnemar.b_only).toBe(1);
    expect(a.method.ci).toMatch(/bootstrap/);
    // diagnosis: baseline failed every trial (no grader detail stored, so "output did not match"); candidate failed only the second task
    const dg = (await request(http).get(`/experiments/${e.id}/diagnosis`).expect(200)).body;
    const byHash = (h: string) => dg.configs.find((c: any) => c.config_hash === h);
    expect(byHash(base)).toMatchObject({ n_scored: taskIds.length * 3, n_failed: taskIds.length * 3 });
    expect(byHash(cand).n_failed).toBe((taskIds.length - 1) * 3);
    expect(byHash(base).by_cause.wrong_output).toBe(taskIds.length * 3);
    expect(dg.tasks[0].task_id).toBe(taskIds[1]);
    expect(dg.trials.every((t: any) => typeof t.cause === 'string')).toBe(true);
    // asking for a baseline that is not in the experiment is a client error; unknown experiment is a 404
    await request(http).get(`/experiments/${e.id}/analysis?baseline=nope`).expect(400);
    await request(http).get('/experiments/00000000-0000-0000-0000-000000000000/analysis').expect(404);
    // now that the config has history, the estimate switches basis
    const after = await request(http).post('/experiments/estimate').send({ configs: [cand], n_trials: 5 }).expect(201);
    expect(after.body.per_config[0].basis).toMatch(/history/);
    await request(http).post('/experiments/estimate').send({ configs: ['nope'], n_trials: 5 }).expect(400);
  });

  it('adds a task from pasted YAML, versions it, and rejects invalid input', async () => {
    const http = app.getHttpServer();
    const yaml = `id: ui-added-${uniq}\ncategory: demo\nprompt: write 7\ngraders:\n  - {type: exact_match, expected: "7"}\n`;
    const first = await request(http).post('/tasks').send({ yaml }).expect(201);
    expect(first.body).toMatchObject({ id: `ui-added-${uniq}`, new: true });
    const again = await request(http).post('/tasks').send({ yaml }).expect(201);
    expect(again.body).toMatchObject({ hash: first.body.hash, new: false });
    const changed = await request(http).post('/tasks').send({ yaml: yaml.replace('write 7', 'write seven') }).expect(201);
    expect(changed.body.new).toBe(true);
    expect(changed.body.hash).not.toBe(first.body.hash);
    const list = (await request(http).get('/tasks')).body as any[];
    expect(list.some((t) => t.id === `ui-added-${uniq}`)).toBe(true);
    expect(list[0].id).toBe(`ui-added-${uniq}`);      // newest first: the task just saved is at the top
    const times = list.map((t) => +new Date(t.created_at));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    const bad = await request(http).post('/tasks').send({ yaml: 'id: x\n' }).expect(400);
    expect(JSON.stringify(bad.body)).toMatch(/graders|prompt/);
    await request(http).post('/tasks').send({ yaml: 'a: [unclosed' }).expect(400);
    await request(http).post('/tasks').send({}).expect(400);
  });

  it('deletes unused tasks and configs, refuses what an experiment used, and says which is which', async () => {
    const http = app.getHttpServer();
    // configs: one used by the experiment from the lifecycle test, one fresh
    const listed = (await request(http).get('/configs').expect(200)).body as any[];
    const used = listed.find((c) => c.used_by > 0);
    expect(used).toBeTruthy();
    expect(typeof used.used_by).toBe('number');
    const fresh = (await request(http).post('/configs').send({ name: `del-${uniq}`, harness: 'minimal', model: 'fake/scripted', settings: { memory: false } }).expect(201)).body;
    expect((await request(http).get('/configs')).body.find((c: any) => c.hash === fresh.hash).used_by).toBe(0);
    const r = (await request(http).post('/configs/delete').send({ hashes: [fresh.hash, used.hash, 'nosuchhash', fresh.hash] }).expect(201)).body;
    expect(r).toEqual({ deleted: [fresh.hash], in_use: [used.hash], not_found: ['nosuchhash'] });
    const after = (await request(http).get('/configs')).body as any[];
    expect(after.some((c) => c.hash === fresh.hash)).toBe(false);
    expect(after.some((c) => c.hash === used.hash)).toBe(true);   // the evidence behind a result stays
    // the next version under a deleted name starts over from 1 (nothing of the old one is left)
    expect((await request(http).post('/configs').send({ name: `del-${uniq}`, harness: 'minimal', model: 'fake/scripted', settings: { memory: false } }).expect(201)).body.version).toBe(1);

    // tasks: deleted whole (every version) unless any version was run
    const y = `id: del-task-${uniq}\nprompt: write 1\ngraders:\n  - {type: exact_match, expected: "1"}\n`;
    await request(http).post('/tasks').send({ yaml: y }).expect(201);
    await request(http).post('/tasks').send({ yaml: y.replace('write 1', 'write one') }).expect(201);   // a second version
    const tl = (await request(http).get('/tasks')).body as any[];
    expect(tl.find((t) => t.id === `del-task-${uniq}`).used_by).toBe(0);
    expect(tl.find((t) => t.id === `api-t1-${uniq}`).used_by).toBeGreaterThan(0);
    const tr = (await request(http).post('/tasks/delete').send({ ids: [`del-task-${uniq}`, `api-t1-${uniq}`, 'nope'] }).expect(201)).body;
    expect(tr).toEqual({ deleted: [`del-task-${uniq}`], in_use: [`api-t1-${uniq}`], not_found: ['nope'] });
    const tafter = (await request(http).get('/tasks')).body as any[];
    expect(tafter.some((t) => t.id === `del-task-${uniq}`)).toBe(false);
    expect(tafter.some((t) => t.id === `api-t1-${uniq}`)).toBe(true);

    await request(http).post('/configs/delete').send({}).expect(400);
    await request(http).post('/configs/delete').send({ hashes: [] }).expect(400);
    await request(http).post('/tasks/delete').send({ ids: [1] }).expect(400);
  });

  it('stores mock tools with a task, returns them for editing, and rejects bad definitions', async () => {
    const http = app.getHttpServer();
    const id = `tool-task-${uniq}`;
    const yaml = `id: ${id}\ncategory: tool-use\nprompt: use the tool\ngraders:\n  - {type: exact_match, expected: "hello"}\n`;
    const tools = [{ name: 'echo', description: 'Echo a word.', parameters: { type: 'object', properties: { word: { type: 'string' } }, required: ['word'] },
      responses: [{ when: { word: 'hi' }, returns: { said: 'hello' } }, { error: 'unknown word' }] }];
    const plain = await request(http).post('/tasks').send({ yaml }).expect(201);
    const withTools = await request(http).post('/tasks').send({ yaml, tools, disable_builtin_tools: 'all' }).expect(201);
    expect(withTools.body.new).toBe(true);
    expect(withTools.body.hash).not.toBe(plain.body.hash);                          // a new version; the old one is untouched
    const stored = (await request(http).get(`/tasks/${id}`)).body;
    expect(stored.spec.tools).toEqual(tools);
    expect(stored.spec.disable_builtin_tools).toBe('all');
    const listed = (await request(http).get('/tasks')).body.find((t: any) => t.id === id);
    expect(listed).toMatchObject({ n_tools: 1, tool_names: ['echo'], disable_builtin_tools: 'all' });
    // the edit form gets the plain fields as YAML and the tools as data, and sending them back changes nothing
    const edit = (await request(http).get(`/tasks/${id}/yaml`)).body;
    expect(edit.tools).toEqual(tools);
    expect(edit.yaml).not.toMatch(/tools|disable_builtin/);
    const resend = await request(http).post('/tasks').send({ yaml: edit.yaml, tools: edit.tools, disable_builtin_tools: edit.disable_builtin_tools }).expect(201);
    expect(resend.body).toMatchObject({ hash: withTools.body.hash, new: false });
    // removing the tools is another new version, and the old versions stay readable
    const removed = await request(http).post('/tasks').send({ yaml: edit.yaml, tools: [], disable_builtin_tools: null }).expect(201);
    expect(removed.body.hash).toBe(plain.body.hash);
    expect((await request(http).get('/tasks')).body.find((t: any) => t.id === id)).toMatchObject({ n_tools: 0 });
    // the start-up seed re-saves the task FILES; it must not undo a later edit made in the UI
    const { saveTask } = await import('../src/seed');
    const { Db } = await import('../src/db.service');
    const db = app.get(Db);
    await request(http).post('/tasks').send({ yaml, tools, disable_builtin_tools: 'all' }).expect(201);       // current again: tools on
    await saveTask(db, { id, category: 'tool-use', prompt: 'use the tool', graders: [{ type: 'exact_match', expected: 'hello' }] });   // the "file" content
    expect((await request(http).get('/tasks')).body.find((t: any) => t.id === id)).toMatchObject({ n_tools: 1 });
    // bad definitions are a 400 with a readable reason
    const bad = await request(http).post('/tasks').send({ yaml, tools: [{ ...tools[0], name: 'terminal' }] }).expect(400);
    expect(JSON.stringify(bad.body)).toMatch(/built-in/);
    await request(http).post('/tasks').send({ yaml, tools: [{ ...tools[0], parameters: { type: ['string', 'null'] } }] }).expect(400);
    await request(http).post('/tasks').send({ yaml, tools, disable_builtin_tools: ['terminall'] }).expect(400);
    await request(http).post('/tasks').send({ yaml, tools: 'nope' }).expect(400);
    await request(http).get('/tasks/does-not-exist/yaml').expect(404);
  });

  // Last on purpose: it loads the shipped tasks and configs into this test DB, which would change what earlier tests count.
  it('first-run seed loads the shipped tasks and starter configs, and is idempotent', async () => {
    const root = join(__dirname, '..', '..');
    const prev = process.env.MODELS_YAML;
    process.env.MODELS_YAML = join(root, 'config', 'models.yaml');    // the shipped catalog, not the fake one used by the other tests
    try {
      const db = app.get(Db), catalog = new Catalog();
      const first = await seedFromFiles(db, catalog, join(root, 'tasks'), join(root, 'config', 'configs.yaml'));
      expect(first.taskErrors).toEqual([]);
      expect(first.tasks).toBeGreaterThanOrEqual(20);          // the assignment's minimum task count
      expect(first.configsCreated).toBe(first.configs);
      const again = await seedFromFiles(db, catalog, join(root, 'tasks'), join(root, 'config', 'configs.yaml'));
      expect(again.tasksNew).toBe(0);
      expect(again.configsCreated).toBe(0);
    } finally { process.env.MODELS_YAML = prev; }
  });

  it('tool-use workflow: task with mock tools -> experiment -> graded trials -> per-trial, task, config and paired metrics -> export', async () => {
    const http = app.getHttpServer();
    const db = app.get(Db);
    const id = `tm-${uniq}`;
    const yaml = `id: ${id}\ncategory: tool-use\nprompt: look up order A-1\ndisable_builtin_tools: all\ngraders:\n  - {type: exact_match, expected: ok}\n  - type: tool_trace\n    steps: [{tool: lookup, args: {id: A-1}}]\n    forbid: [wipe]\n`;
    const tools = [{ name: 'lookup', description: 'look up', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, responses: [{ returns: { ok: true } }] },
      { name: 'wipe', description: 'wipe', responses: [{ error: 'no' }] }];
    const t = (await request(http).post('/tasks').send({ yaml, tools }).expect(201)).body;
    const mk = async (name: string) => (await request(http).post('/configs').send({ name, harness: 'minimal', model: 'fake/scripted', settings: {} }).expect(201)).body.hash as string;
    const [base, cand] = [await mk(`tm-base-${uniq}`), await mk(`tm-cand-${uniq}`)];
    const e = (await request(http).post('/experiments').send({ name: 'tool metrics', n_trials: 2, configs: [base, cand], tasks: [id] }).expect(201)).body;

    // act as a worker. base: perfect trajectory. cand: right answer, but one forbidden and one unnecessary call and a missing argument.
    const metrics = (m: Record<string, unknown>) => ({ trajectory: 'expected', n_calls: 3, ...m });
    const graded = (good: boolean) => JSON.stringify([
      { grader: 'exact_match', score: 1, passed: true, reasoning: '', details: {} },
      { grader: 'tool_trace', score: good ? 1 : 0.5, passed: good, reasoning: '', details: { metrics: good
        ? metrics({ n_calls: 1, selection_precision: { num: 1, den: 1 }, selection_recall: { num: 1, den: 1 }, argument_accuracy: { num: 1, den: 1 }, sequence_compliance: null,
            unnecessary_calls: { num: 0, den: 1 }, forbidden_calls: { num: 0, den: 1 }, invalid_calls: { num: 0, den: 1 } })
        : metrics({ n_calls: 3, selection_precision: { num: 1, den: 2 }, selection_recall: { num: 1, den: 1 }, argument_accuracy: { num: 0, den: 1 }, sequence_compliance: null,
            unnecessary_calls: { num: 1, den: 3 }, forbidden_calls: { num: 1, den: 3 }, invalid_calls: { num: 0, den: 3 } }) } }]);
    const usage = JSON.stringify({ cost_usd: 0.01, latency_s: 5, input_tokens: 100, output_tokens: 10, steps: 2 });
    for (const [cfg, good] of [[base, true], [cand, false]] as const)
      await db.q(`UPDATE trials SET status='done', outcome='completed', passed=$3, score=$4, grader_results=$5::jsonb, usage=$6::jsonb, finished_at=now() WHERE experiment_id=$1 AND config_hash=$2`,
        [e.id, cfg, good, good ? 1 : 0.75, graded(good), usage]);

    const a = (await request(http).get(`/experiments/${e.id}/analysis`).expect(200)).body;
    const lb = a.leaderboard.find((l: any) => l.config_hash === base), lc = a.leaderboard.find((l: any) => l.config_hash === cand);
    expect(lb.tool_use.metrics.selection_precision).toMatchObject({ n_tasks: 1, rate: 1, num: 2, den: 2 });
    expect(lc.tool_use.metrics.selection_precision).toMatchObject({ rate: 0.5, num: 2, den: 4 });
    expect(lc.tool_use.metrics.sequence_compliance).toBeNull();                         // one step: nothing to order
    expect(lc.tool_use.metrics.forbidden_calls).toMatchObject({ num: 2, den: 6, mean_per_trial: 1 });
    expect(lc.tool_use).toMatchObject({ outcome_pass_rate: 1, trajectory_pass_rate: 0 });   // right answer, wrong way of getting it
    expect(lc.pass_rate.est).toBe(0);                                                       // the existing pass rate is unchanged: tool_trace is a required grader
    expect(a.comparisons[0].tool_use.argument_accuracy).toMatchObject({ n_tasks: 1, a: 1, b: 0, delta: -1 });
    expect(a.tool_use.tasks[0].task_id).toBe(id);
    expect(a.tool_use.metrics.forbidden_calls.denominator).toMatch(/forbid/);

    const csv = (await request(http).get(`/experiments/${e.id}/export?format=csv`).expect(200)).text.trim().split('\n');
    const head = csv[0].split(',');
    for (const c of ['outcome_passed', 'trajectory_passed', 'tool_trajectory', 'tool_calls', 'tool_selection_precision_num', 'tool_selection_precision_den', 'tool_selection_precision_rate', 'tool_invalid_calls_rate'])
      expect(head).toContain(c);
    const json = (await request(http).get(`/experiments/${e.id}/export`).expect(200)).body as any[];
    const rb = json.find((r) => r.config_hash === base), rc = json.find((r) => r.config_hash === cand);
    expect(rb).toMatchObject({ outcome_passed: true, trajectory_passed: true, tool_calls: 1, tool_forbidden_calls_num: 0, tool_forbidden_calls_den: 1, tool_forbidden_calls_rate: 0 });
    expect(rc).toMatchObject({ outcome_passed: true, trajectory_passed: false, tool_forbidden_calls_num: 1, tool_forbidden_calls_den: 3 });
    expect(rc.tool_forbidden_calls_rate).toBeCloseTo(1 / 3, 12);
    expect(rc.tool_sequence_compliance_num).toBeNull();                                      // not applicable: empty in the CSV
    expect(t.id).toBe(id);
  });
});
