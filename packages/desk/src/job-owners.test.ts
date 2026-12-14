/**
 * Intent: HAO-1117's foundation, "every live job records its owner through appendEvent". A job's
 * owner is its stage's skill, or the seat while a card only a person keeps is open, and a change is
 * one `job.owner_set` event.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SKILLS, STAGE_SKILL, systemActor, type JobStage } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import { eq } from 'drizzle-orm';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { raiseComplaint, resolveException } from './exceptions';
import { liveJobIds, recordJobOwner } from './job-owners';

const BY = systemActor('test');
let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());

const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);
/** Moves the job to a stage, with the event every state change carries. */
const moveTo = (jobId: string, stage: JobStage) =>
  inFirst(async (scope) => {
    const [job] = await scope.tx
      .select({ stage: schema.jobs.stage })
      .from(schema.jobs)
      .where(eq(schema.jobs.id, jobId));
    await scope.tx.update(schema.jobs).set({ stage }).where(eq(schema.jobs.id, jobId));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: BY,
      subjectId: jobId,
      payload: { from: job!.stage, to: stage },
      idempotencyKey: `test:job.stage_changed:${jobId}:${randomUUID()}`,
      jobId,
    });
  });
const owners = async (jobId: string) =>
  (
    await t.admin<{ owner: string; previous: string | null }>(
      `select payload->>'owner' as owner, payload->>'previous' as previous from events
       where type = 'job.owner_set' and subject_id = $1 order by seq`,
      [jobId],
    )
  ).map((row) => [row.previous, row.owner]);

describe('the owner of a live job', () => {
  it('is recorded once at the stage’s skill, then follows a card a person keeps, and returns', async () => {
    const jobId = seeded.first.jobId;
    await moveTo(jobId, 'quoted');
    expect(await inFirst((scope) => recordJobOwner(scope, jobId))).toBe('quoted');
    expect(await inFirst((scope) => recordJobOwner(scope, jobId))).toBeNull();

    const complaint = await inFirst((scope) =>
      raiseComplaint(scope, { jobId, subjectId: randomUUID(), by: BY }),
    );
    expect(await inFirst((scope) => recordJobOwner(scope, jobId))).toBe('seat:complaints');
    await inFirst((scope) => resolveException(scope, { key: complaint.key, resolution: 'cleared', by: BY }));
    expect(await inFirst((scope) => recordJobOwner(scope, jobId))).toBe('quoted');

    expect(await owners(jobId)).toEqual([
      [null, 'quoted'],
      ['quoted', 'seat:complaints'],
      ['seat:complaints', 'quoted'],
    ]);
  });

  it('is its stage’s skill at every stage, and nobody’s once the job is over', async () => {
    const jobId = seeded.first.jobId;
    for (const [stage, skill] of Object.entries(STAGE_SKILL)) {
      await moveTo(jobId, stage as JobStage);
      const live = await inFirst((scope) => liveJobIds(scope));
      expect(live.includes(jobId), stage).toBe(skill !== null);
      const before = (await owners(jobId)).length;
      await inFirst((scope) => recordJobOwner(scope, jobId));
      expect((await owners(jobId)).length - before <= 1, stage).toBe(true);
      if (skill) expect((await owners(jobId)).at(-1)![1], stage).toBe(SKILLS[skill].built ? skill : 'rules');
      else expect((await owners(jobId)).length, stage).toBe(before);
    }
  });

  it('is written for the business’s own jobs only', async () => {
    const other = await withBusiness(t.db, seeded.second, (scope) => liveJobIds(scope));
    expect(other).not.toContain(seeded.first.jobId);
  });
});
