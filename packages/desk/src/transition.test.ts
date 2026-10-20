/**
 * The one stage writer: a move the machine allows is the row and its event in one transaction, the
 * same move again changes nothing, and a move the machine refuses rolls the transaction back.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { openEnquiryJob } from './database-store';
import { JobStageRefusedError, transitionJobStage } from './transition';

let t: TestDatabase;
let business: SeededBusiness;
const BY = systemActor('test');

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());

const newJob = () =>
  withBusiness(t.db, business, (scope) =>
    openEnquiryJob(scope, { customerPartyId: business.parties.customer, by: BY }),
  );

const stageOf = async (jobId: string) =>
  (await t.admin<{ stage: string }>('select stage from jobs where id = $1', [jobId]))[0]!.stage;

const stageEvents = (jobId: string) =>
  t.admin<{ payload: { from: string; to: string; evidence?: string }; schema_version: number }>(
    `select payload, schema_version from events where subject_id = $1 and type = 'job.stage_changed' order by seq`,
    [jobId],
  );

describe('transitionJobStage', () => {
  it('moves the job and records the move with its evidence, once, however often it is asked', async () => {
    const { jobId } = await newJob();
    const first = await withBusiness(t.db, business, (scope) =>
      transitionJobStage(scope, { jobId, to: 'scoping', by: BY, evidence: 'conversation:abc' }),
    );
    expect(first).toEqual({ moved: true, from: 'enquiry', to: 'scoping' });
    const again = await withBusiness(t.db, business, (scope) =>
      transitionJobStage(scope, { jobId, to: 'scoping', by: BY, evidence: 'conversation:abc' }),
    );
    expect(again).toEqual({ moved: false, from: 'scoping', to: 'scoping' });
    expect(await stageOf(jobId)).toBe('scoping');
    expect(await stageEvents(jobId)).toEqual([
      { payload: { from: 'enquiry', to: 'scoping', evidence: 'conversation:abc' }, schema_version: 2 },
    ]);
  });

  it('persists chat scoping and a human-approved unsupported-work closure', async () => {
    const { jobId } = await newJob();
    await withBusiness(t.db, business, async (scope) => {
      await transitionJobStage(scope, { jobId, to: 'chat_scoping', by: BY, evidence: 'case:chat' });
      await transitionJobStage(scope, {
        jobId,
        to: 'not_serviceable',
        by: BY,
        evidence: 'approval:unsupported',
      });
    });
    expect(await stageOf(jobId)).toBe('not_serviceable');
    expect((await stageEvents(jobId)).map((event) => event.payload.to)).toEqual([
      'chat_scoping',
      'not_serviceable',
    ]);
    await expect(
      withBusiness(t.db, business, (scope) =>
        transitionJobStage(scope, {
          jobId,
          to: 'chat_scoping',
          by: BY,
          evidence: 'test:reopen',
        }),
      ),
    ).rejects.toMatchObject({ reason: 'terminal_stage' });
    expect(await stageOf(jobId)).toBe('not_serviceable');
  });

  it('refuses a move the machine does not allow and leaves the row and the record untouched', async () => {
    const { jobId } = await newJob();
    await expect(
      withBusiness(t.db, business, (scope) =>
        transitionJobStage(scope, { jobId, to: 'done', by: BY, evidence: 'test:skip' }),
      ),
    ).rejects.toMatchObject({
      name: 'JobStageRefusedError',
      reason: 'move_not_allowed',
      from: 'enquiry',
      to: 'done',
    });
    await expect(
      withBusiness(t.db, business, (scope) =>
        transitionJobStage(scope, { jobId, to: 'scoping', by: BY, evidence: 'the customer wrote back' }),
      ),
    ).rejects.toBeInstanceOf(JobStageRefusedError);
    expect(await stageOf(jobId)).toBe('enquiry');
    expect(await stageEvents(jobId)).toEqual([]);
  });

  it('moves the columns that travel with the stage, and a terminal stage moves no further', async () => {
    const { jobId } = await newJob();
    const closedAt = new Date('2026-10-18T12:00:00Z');
    await withBusiness(t.db, business, async (scope) => {
      await transitionJobStage(scope, { jobId, to: 'scoping', by: BY, evidence: 'test:1' });
      await transitionJobStage(scope, { jobId, to: 'accepted', by: BY, evidence: 'payment.received:x' });
      await transitionJobStage(scope, {
        jobId,
        to: 'in_progress',
        by: BY,
        evidence: 'progress:on_my_way',
        columns: { progressStep: 'on_my_way' },
      });
      await transitionJobStage(scope, { jobId, to: 'done', by: BY, evidence: 'job.completed:y' });
      await transitionJobStage(scope, {
        jobId,
        to: 'closed',
        by: BY,
        evidence: 'payout.approved:z',
        at: closedAt,
        columns: { closedAt },
      });
    });
    const [row] = await t.admin<{ stage: string; progress_step: string; closed_at: Date }>(
      'select stage, progress_step, closed_at from jobs where id = $1',
      [jobId],
    );
    expect(row).toMatchObject({ stage: 'closed', progress_step: 'on_my_way' });
    expect(new Date(row!.closed_at).toISOString()).toBe(closedAt.toISOString());
    await expect(
      withBusiness(t.db, business, (scope) =>
        transitionJobStage(scope, { jobId, to: 'done', by: BY, evidence: 'test:back' }),
      ),
    ).rejects.toMatchObject({ reason: 'terminal_stage' });
    expect((await stageEvents(jobId)).map((e) => e.payload.to)).toEqual([
      'scoping',
      'accepted',
      'in_progress',
      'done',
      'closed',
    ]);
  });
});
