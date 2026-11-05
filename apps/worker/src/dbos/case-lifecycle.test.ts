/**
 * The durable workflow on a private real PostgreSQL (WP0 done-when): a worker that dies between two
 * steps is replaced by one that resumes at the second step, and the move the first worker already
 * made is not made again; a second start for the same case is refused.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type RealPostgres,
  type SeededBusiness,
} from '@handy-os/db/testing';
import { openEnquiryJob } from '@handy-os/desk';
import { DBOS } from '@dbos-inc/dbos-sdk';
import { Pool } from 'pg';
import {
  caseWorkflowId,
  registerCaseLifecycle,
  type CaseLifecycle,
  type CaseLifecycleDeps,
} from './case-lifecycle';
import { DBOS_APPLICATION_VERSION, configureDbos, launchDbos, shutdownDbos } from './runtime';

vi.setConfig({ testTimeout: 120_000 });

let t: RealPostgres;
/** The runtime's own pool, as the worker gives it one (openSystemPool). */
let system: Pool;
const systemDisconnected: Promise<void>[] = [];
let business: SeededBusiness;
let lifecycle: CaseLifecycle;
const deps: CaseLifecycleDeps = { db: null as never };
const BY = systemActor('test');

const configure = () => configureDbos({ pool: system, name: 'handy-worker-test', logLevel: 'error' });

beforeAll(async () => {
  t = await realPostgres('handy_dbos');
  system = new Pool({ connectionString: t.url, max: 5 });
  system.on('connect', (client) => {
    // DBOS removes the notification client's listeners when it releases it.
    systemDisconnected.push(new Promise<void>((resolve) => client.connection.once('end', resolve)));
  });
  business = (await seedTestBusinesses(t.db)).first;
  deps.db = t.db;
  expect(configure().applicationVersion).toBe(DBOS_APPLICATION_VERSION);
  lifecycle = registerCaseLifecycle(deps);
  await launchDbos();
}, 180_000);
afterAll(async () => {
  await shutdownDbos();
  await system.end();
  // Pool.end() can resolve before its clients' sockets have closed.
  await Promise.all(systemDisconnected);
  await t.close();
});

const newJob = () =>
  withBusiness(t.db, business, (scope) =>
    openEnquiryJob(scope, { customerPartyId: business.parties.customer, by: BY }),
  );
const stageOf = async (jobId: string) =>
  (await t.admin<{ stage: string }>('select stage from jobs where id = $1', [jobId]))[0]!.stage;
const stageEvents = async (jobId: string) =>
  (
    await t.admin<{ payload: { to: string } }>(
      `select payload from events where subject_id = $1 and type = 'job.stage_changed' order by seq`,
      [jobId],
    )
  ).map((e) => e.payload.to);
const workflowStatus = async (id: string) =>
  (
    await t.admin<{ status: string }>('select status from dbos.workflow_status where workflow_uuid = $1', [
      id,
    ])
  )[0]?.status;

describe('case.lifecycle', () => {
  it('recovers across builds with the same application version and a changed step hook', async () => {
    const { jobId } = await newJob();
    const steps: string[] = [];
    // The first worker: dies (never returns) inside the second step, before its write.
    deps.onStep = async (name) => {
      steps.push(`build-a:${name}`);
      if (name === 'transition:quoted') await new Promise<never>(() => {});
    };
    await lifecycle.start({
      businessId: business.businessId,
      jobId,
      by: BY,
      moves: [
        { to: 'scoping', evidence: 'test:first-step' },
        { to: 'quoted', evidence: 'test:second-step' },
      ],
    });
    await vi.waitFor(
      () => expect(steps).toEqual(['build-a:transition:scoping', 'build-a:transition:quoted']),
      {
        timeout: 30_000,
      },
    );
    expect(await stageOf(jobId)).toBe('scoping');
    const id = caseWorkflowId(business.businessId, jobId);

    // The worker dies with the step in flight: the workflow is pending in the system database.
    await shutdownDbos();
    expect(await workflowStatus(id)).toBe('PENDING');
    expect(
      (
        await t.admin<{ application_version: string }>(
          'select application_version from dbos.workflow_status where workflow_uuid = $1',
          [id],
        )
      )[0]?.application_version,
    ).toBe(DBOS_APPLICATION_VERSION);
    expect(await stageOf(jobId)).toBe('scoping');

    // A new worker starts. Nothing blocks the second step now; recovery resumes the workflow.
    deps.onStep = async (name) => {
      steps.push(`build-b:${name}`);
    };
    expect(configure().applicationVersion).toBe(DBOS_APPLICATION_VERSION);
    await launchDbos();
    const result = await lifecycle.handle(business.businessId, jobId).getResult();
    expect(result.moved.map((m) => [m.to, m.moved])).toEqual([
      ['scoping', true],
      ['quoted', true],
    ]);
    // The first step was checkpointed, so the replay did not run it again; the second ran once more.
    expect(steps).toEqual([
      'build-a:transition:scoping',
      'build-a:transition:quoted',
      'build-b:transition:quoted',
    ]);
    expect(await stageOf(jobId)).toBe('quoted');
    expect(await stageEvents(jobId)).toEqual(['scoping', 'quoted']);
    expect(await workflowStatus(id)).toBe('SUCCESS');
    expect((await DBOS.listWorkflowSteps(id))?.map((s) => s.name)).toEqual([
      'transition:scoping',
      'transition:quoted',
    ]);
  });

  it('refuses a second start for the same case', async () => {
    deps.onStep = undefined;
    const { jobId } = await newJob();
    const input = {
      businessId: business.businessId,
      jobId,
      by: BY,
      moves: [{ to: 'scoping' as const, evidence: 'test:scoped' }],
    };
    const handle = await lifecycle.start(input);
    await expect(lifecycle.start(input)).rejects.toThrow(/conflict|in use|already/i);
    expect((await handle.getResult()).moved.map((move) => move.to)).toEqual(['scoping']);
    expect(await stageEvents(jobId)).toEqual(['scoping']);
  });
});
