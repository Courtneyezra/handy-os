/**
 * The running-flows route, on a private real PostgreSQL with real DBOS rows: the operator sees the
 * durable workflows of their business in flight, with what each waits on and until when, and those
 * that finished in error inside the window; never another business's, never a flow that finished
 * well, and never by a handyman. The application role cannot read the `dbos` schema itself.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DBOS } from '@dbos-inc/dbos-sdk';
import { Pool } from 'pg';
import { API_ROUTES, BUSINESS_HEADER, systemActor, type WorkflowRunsView } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type RealPostgres,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin, type AuthIdentity } from '@handy-os/identity';
import { sql } from 'drizzle-orm';
import { createApp } from './app';
import type { Auth } from './auth';
import { WORKFLOW_ERROR_WINDOW_HOURS } from './views/workflow-runs';

vi.setConfig({ testTimeout: 120_000 });

const ORIGIN = 'https://api.handy-os.example.invalid';
const HOUR_MS = 3_600_000;
let t: RealPostgres;
let system: Pool;
const systemDisconnected: Promise<void>[] = [];
let seeded: SeededBusinesses;
let auth: Auth;

const identity = (subject: string): AuthIdentity => ({
  provider: 'clerk',
  subject,
  expiresAt: new Date(Date.now() + HOUR_MS),
});

// The worker's workflow names and id shapes (apps/worker/src/dbos), with bodies that stop where
// the view has something to show: a nudge waiting in `DBOS.recv`, a case whose step failed, a case
// that finished, and a timer.
const CASE_FILE = 'b7e1f0c2-3d4a-4b5c-8d6e-7f8091a2b3c4';
const OTHER_CASE_FILE = 'c8f2a1d3-4e5b-4c6d-9e7f-8091a2b3c4d5';
const TURN = 'd9a3b2e4-5f6c-4d7e-8f90-91a2b3c4d5e6';
const FAILED_JOB = 'e0b4c3f5-6a7d-4e8f-9a01-a2b3c4d5e6f7';
const OLD_FAILED_JOB = 'f1c5d4a6-7b8e-4f90-8b12-b3c4d5e6f7a8';
const DONE_JOB = 'a2d6e5b7-8c9f-4a01-9c23-c4d5e6f7a8b9';
const TIMER_CASE = 'b3e7f6c8-9d0a-4b12-8d34-d5e6f7a8b9c0';

const nudges = DBOS.registerWorkflow(
  async (_businessId: string) => {
    await DBOS.runStep(async () => 'sent', { name: 'nudge:1' });
    return DBOS.recv<string>('reply', { deadlineEpochMS: Date.now() + 2 * HOUR_MS });
  },
  { name: 'lead.nudges' },
);
const lifecycle = DBOS.registerWorkflow(
  async (fail: boolean) => {
    await DBOS.runStep(async () => 'moved', { name: 'transition:scoping' });
    await DBOS.runStep(
      async () => {
        if (fail) throw new TypeError('no such job');
        return 'moved';
      },
      { name: 'transition:quoting' },
    );
  },
  { name: 'case.lifecycle' },
);
const timer = DBOS.registerWorkflow(
  async () => {
    await DBOS.sleep(3 * HOUR_MS);
  },
  { name: 'test.timer' },
);

const nudgesId = (businessId: string, caseFileId: string) =>
  `lead.nudges:${businessId}:${caseFileId}:${TURN}`;
const caseId = (businessId: string, jobId: string) => `case.lifecycle:${businessId}:${jobId}`;

/** Wait until a flow has recorded `steps` steps (its wait included). */
const recorded = (workflowId: string, steps: number) =>
  vi.waitFor(
    async () => {
      const [row] = await t.admin<{ n: string }>(
        'select count(*) n from dbos.operation_outputs where workflow_uuid = $1',
        [workflowId],
      );
      expect(Number(row!.n)).toBeGreaterThanOrEqual(steps);
    },
    { timeout: 30_000, interval: 100 },
  );

const ask = (as: string | null, business = seeded.first) =>
  createApp({ auth }).request(`${ORIGIN}${API_ROUTES.deskWorkflowRuns.path}`, {
    headers: { ...(as ? { authorization: `Bearer ${as}` } : {}), [BUSINESS_HEADER]: business.businessId },
  });
const viewOf = async (business = seeded.first): Promise<WorkflowRunsView> => {
  const response = await ask(business === seeded.first ? 'operator' : 'other', business);
  expect(response.status).toBe(200);
  return API_ROUTES.deskWorkflowRuns.response.parse(await response.json());
};

let beforeLaunch: WorkflowRunsView;

beforeAll(async () => {
  t = await realPostgres('handy_flows');
  seeded = await seedTestBusinesses(t.db);
  const by = systemActor('test');
  for (const [business, subject] of [
    [seeded.first, 'user_ben'],
    [seeded.second, 'user_other'],
  ] as const)
    await withBusiness(t.db, business, (scope) =>
      linkLogin(scope, { partyId: business.parties.operator, provider: 'clerk', subject, by }),
    );
  await withBusiness(t.db, seeded.first, (scope) =>
    linkLogin(scope, {
      partyId: seeded.first.parties.contractor,
      provider: 'clerk',
      subject: 'user_handy',
      by,
    }),
  );
  auth = {
    db: t.db,
    provider: createStubAuthProvider({
      operator: identity('user_ben'),
      other: identity('user_other'),
      handyman: identity('user_handy'),
    }),
    clerkWebhookSigningSecret: null,
  };
  // Before the worker has ever launched DBOS there is no `dbos` schema, and nothing to list.
  beforeLaunch = await viewOf();

  system = new Pool({ connectionString: t.url, max: 5 });
  system.on('connect', (client) => {
    systemDisconnected.push(new Promise<void>((resolve) => client.connection.once('end', resolve)));
  });
  // As apps/worker/src/dbos/runtime.ts configures it.
  DBOS.setConfig({
    name: 'handy-worker-test',
    systemDatabasePool: system,
    systemDatabaseSchemaName: 'dbos',
    applicationVersion: 'handy-worker-v1',
    runMigrations: true,
    logLevel: 'error',
    enableOTLP: false,
  });
  await DBOS.launch();

  const first = seeded.first.businessId;
  const second = seeded.second.businessId;
  await DBOS.startWorkflow(nudges, { workflowID: nudgesId(first, CASE_FILE) })(first);
  await DBOS.startWorkflow(nudges, { workflowID: nudgesId(second, OTHER_CASE_FILE) })(second);
  await DBOS.startWorkflow(timer, { workflowID: `test.timer:${first}:${TIMER_CASE}` })();
  // An id without the business in it is nobody's.
  await DBOS.startWorkflow(timer, { workflowID: `test.timer:${CASE_FILE}` })();
  for (const [jobId, fail] of [
    [FAILED_JOB, true],
    [OLD_FAILED_JOB, true],
    [DONE_JOB, false],
  ] as const) {
    const handle = await DBOS.startWorkflow(lifecycle, { workflowID: caseId(first, jobId) })(fail);
    if (fail) await expect(handle.getResult()).rejects.toThrow('no such job');
    else await handle.getResult();
  }
  // The second business has a failed case too.
  await expect(
    (await DBOS.startWorkflow(lifecycle, { workflowID: caseId(second, FAILED_JOB) })(true)).getResult(),
  ).rejects.toThrow('no such job');
  // One failure finished before the window.
  await t.admin('update dbos.workflow_status set updated_at = $1 where workflow_uuid = $2', [
    Date.now() - (WORKFLOW_ERROR_WINDOW_HOURS + 1) * HOUR_MS,
    caseId(first, OLD_FAILED_JOB),
  ]);
  // Each pending flow has reached its wait: the nudge its step and its receive's timer.
  await recorded(nudgesId(first, CASE_FILE), 2);
  await recorded(nudgesId(second, OTHER_CASE_FILE), 2);
  await recorded(`test.timer:${first}:${TIMER_CASE}`, 1);
}, 240_000);

afterAll(async () => {
  await DBOS.shutdown({ workflowCompletionTimeoutMS: 0 });
  await system?.end();
  await Promise.all(systemDisconnected);
  await t?.close();
});

describe('GET /v1/desk/queue/flows', () => {
  it('lists nothing before the worker has created the DBOS schema', () => {
    expect(beforeLaunch).toEqual({ windowHours: WORKFLOW_ERROR_WINDOW_HOURS, flows: [] });
  });

  it('lists the flows of the business in flight and failed in the window, latest change first', async () => {
    const view = await viewOf();
    const first = seeded.first.businessId;
    expect(view.windowHours).toBe(WORKFLOW_ERROR_WINDOW_HOURS);
    expect(view.flows.map((flow) => flow.workflowId).sort()).toEqual(
      [nudgesId(first, CASE_FILE), `test.timer:${first}:${TIMER_CASE}`, caseId(first, FAILED_JOB)].sort(),
    );
    const updated = view.flows.map((flow) => Date.parse(flow.updatedAt));
    expect(updated).toEqual([...updated].sort((a, b) => b - a));
  });

  it('shows a nudge waiting on its message, until its deadline', async () => {
    const flow = (await viewOf()).flows.find((f) => f.name === 'lead.nudges')!;
    expect(flow).toMatchObject({
      caseKind: 'case_file',
      caseId: CASE_FILE,
      status: 'PENDING',
      step: 'DBOS.recv',
      stepsRecorded: 2,
      finishedAt: null,
      attempts: 1,
      stepErrors: 0,
      lastError: null,
    });
    expect(flow.waiting?.on).toBe('message');
    const until = Date.parse(flow.waiting!.until);
    expect(until).toBeGreaterThan(Date.now() + HOUR_MS);
    expect(until).toBeLessThanOrEqual(Date.now() + 2 * HOUR_MS);
  });

  it('shows a timer as a sleep until its end', async () => {
    const flow = (await viewOf()).flows.find((f) => f.name === 'test.timer')!;
    expect(flow).toMatchObject({ caseKind: null, caseId: TIMER_CASE, status: 'PENDING', step: 'DBOS.sleep' });
    expect(flow.waiting?.on).toBe('sleep');
    expect(Date.parse(flow.waiting!.until)).toBeGreaterThan(Date.now() + 2 * HOUR_MS);
  });

  it('shows a case that failed with its failed step and its error in one line', async () => {
    const flow = (await viewOf()).flows.find((f) => f.name === 'case.lifecycle')!;
    expect(flow).toMatchObject({
      caseKind: 'job',
      caseId: FAILED_JOB,
      status: 'ERROR',
      step: 'transition:quoting',
      stepsRecorded: 2,
      waiting: null,
      stepErrors: 1,
      lastError: 'TypeError: no such job',
    });
    expect(flow.finishedAt).not.toBeNull();
  });

  it("never shows another business's flows, which that business sees as its own", async () => {
    const mine = JSON.stringify(await viewOf());
    expect(mine).not.toContain(seeded.second.businessId);
    expect(mine).not.toContain(OTHER_CASE_FILE);
    const theirs = await viewOf(seeded.second);
    expect(theirs.flows.map((flow) => flow.workflowId).sort()).toEqual(
      [
        nudgesId(seeded.second.businessId, OTHER_CASE_FILE),
        caseId(seeded.second.businessId, FAILED_JOB),
      ].sort(),
    );
    expect(JSON.stringify(theirs)).not.toContain(seeded.first.businessId);
  });

  it('answers no input, output or message of a flow', async () => {
    const body = JSON.stringify(await viewOf());
    expect(body).not.toContain('"sent"');
    expect(body).not.toContain('moved');
    expect(body).not.toContain('stack');
  });

  it('keeps the dbos schema closed to the application role', async () => {
    const refused = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx.execute(sql`select * from dbos.workflow_status`),
    ).then(
      () => null,
      (error: Error) => (error.cause instanceof Error ? error.cause : error).message,
    );
    expect(refused).toMatch(/permission denied/);
  });

  it("is the operator's to read and nobody else's", async () => {
    expect((await ask('handyman')).status).toBe(403);
    expect((await ask(null)).status).toBe(401);
  });
});
