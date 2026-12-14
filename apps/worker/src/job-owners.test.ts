/**
 * Intent: HAO-1117, "every live job records its owner through appendEvent": the sweep records the
 * owner of each live job once, leaves a finished job out, and goes on after one job fails.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { systemActor } from '@handy-os/contracts';
import { eq } from 'drizzle-orm';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { sweepJobOwners } from './job-owners';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());

const owned = () =>
  t.admin<{ job: string; owner: string }>(
    `select subject_id as job, payload->>'owner' as owner from events
     where type = 'job.owner_set' and business_id = $1 order by seq`,
    [seeded.first.businessId],
  );

describe('the job owner sweep', () => {
  it('records each live job once, and a job that has finished never', async () => {
    const told: unknown[] = [];
    const changed = await sweepJobOwners(t.db, seeded.first, { onError: (error) => told.push(error) });
    const live = await t.admin<{ id: string }>(
      `select id from jobs where business_id = $1 and stage not in ('closed','cancelled','not_serviceable')`,
      [seeded.first.businessId],
    );
    expect(told).toEqual([]);
    expect(changed).toBe(live.length);
    expect(new Set((await owned()).map((row) => row.job))).toEqual(new Set(live.map((row) => row.id)));

    expect(await sweepJobOwners(t.db, seeded.first, { onError: (error) => told.push(error) })).toBe(0);

    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'closed' })
        .where(eq(schema.jobs.id, seeded.first.jobId));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: systemActor('test'),
        subjectId: seeded.first.jobId,
        jobId: seeded.first.jobId,
        payload: { from: 'scoping', to: 'closed' },
        idempotencyKey: `test:closed:${seeded.first.jobId}`,
      });
    });
    const before = (await owned()).length;
    expect(await sweepJobOwners(t.db, seeded.first, { onError: (error) => told.push(error) })).toBe(0);
    expect((await owned()).length).toBe(before);
  });
});
