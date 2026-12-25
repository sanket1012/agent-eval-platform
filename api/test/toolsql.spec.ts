/** The outcome SQL against real Postgres (skipped unless DATABASE_URL is set). Pure SELECTs on inline rows: no tables are touched. */
import { Client } from 'pg';
import { OUTCOME_SQL } from '../src/toolsql';

const run = process.env.DATABASE_URL ? describe : describe.skip;

type G = Record<string, unknown>;
const r = (grader: string, passed: boolean) => ({ grader, passed, score: passed ? 1 : 0 });

run('outcome_passed (SQL)', () => {
  let db: Client;
  beforeAll(async () => { db = new Client({ connectionString: process.env.DATABASE_URL }); await db.connect(); });
  afterAll(async () => { await db.end(); });

  /** graders: the task's grader specs; results: stored grader_results (null = an infrastructure-error trial). */
  const outcome = async (graders: G[], results: unknown[] | null): Promise<boolean | null> => {
    const q = await db.query(`SELECT ${OUTCOME_SQL} AS o FROM (SELECT $1::jsonb AS grader_results) t, (SELECT $2::jsonb AS spec) k`, [results === null ? null : JSON.stringify(results), JSON.stringify({ graders })]);
    return q.rows[0].o;
  };
  const em = (extra: G = {}): G => ({ type: 'exact_match', expected: 'x', ...extra });
  const tt: G = { type: 'tool_trace', steps: [{ tool: 'a' }] };

  it('an omitted required flag means required: a failed grader fails the outcome (the original bug read this as passed)', async () => {
    expect(await outcome([em()], [r('exact_match', false)])).toBe(false);
    expect(await outcome([em()], [r('exact_match', true)])).toBe(true);
  });
  it('explicit required: true behaves the same as omitted', async () => {
    expect(await outcome([em({ required: true })], [r('exact_match', false)])).toBe(false);
    expect(await outcome([em({ required: true })], [r('exact_match', true)])).toBe(true);
  });
  it('an optional grader that fails does not fail the outcome, and one that passes does not rescue a failed required grader', async () => {
    expect(await outcome([em(), em({ required: false })], [r('exact_match', true), r('exact_match', false)])).toBe(true);
    expect(await outcome([em(), em({ required: false })], [r('exact_match', false), r('exact_match', true)])).toBe(false);
  });
  it('any failed required grader fails it, even when others pass (omitted and explicit mixed)', async () => {
    expect(await outcome([em(), em({ required: true }), em({ required: false })], [r('exact_match', true), r('exact_match', false), r('exact_match', true)])).toBe(false);
    expect(await outcome([em(), em({ required: true })], [r('exact_match', true), r('exact_match', true)])).toBe(true);
  });
  it('no required outcome grader is N/A, not a pass', async () => {
    expect(await outcome([em({ required: false })], [r('exact_match', true)])).toBeNull();
    expect(await outcome([tt], [r('tool_trace', true)])).toBeNull();                       // a trajectory-only task has no outcome grader
    expect(await outcome([tt, em({ required: false })], [r('tool_trace', true), r('exact_match', false)])).toBeNull();
  });
  it('the tool_trace grader never counts toward the outcome, wherever it sits in the list', async () => {
    expect(await outcome([tt, em()], [r('tool_trace', false), r('exact_match', true)])).toBe(true);
    expect(await outcome([em(), tt], [r('exact_match', true), r('tool_trace', false)])).toBe(true);
    expect(await outcome([em(), tt], [r('exact_match', false), r('tool_trace', true)])).toBe(false);
  });
  it('a required grader whose result is missing is not ignored', async () => {
    expect(await outcome([em(), em()], [r('exact_match', true)])).toBe(false);
    expect(await outcome([em()], [])).toBe(false);
  });
  it('a trial without grader results (an infrastructure error) has no outcome', async () => {
    expect(await outcome([em()], null)).toBeNull();
  });
  it('treats an explicit null or 0 like false, as the worker does', async () => {
    expect(await outcome([em({ required: null }), em()], [r('exact_match', false), r('exact_match', true)])).toBe(true);
  });
});
