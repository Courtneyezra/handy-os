/**
 * Intent: HAO-1117, "every live job records its owner through appendEvent": the sweep records the
 * owner of each live job once, leaves a finished job out, and goes on after one job fails.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { jobOwner, systemActor } from '@handy-os/contracts';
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

  it('goes on to the next job after one fails, and meets it again on the next sweep', async () => {
    const live = await t.admin<{ id: string }>(
      `select id from jobs where business_id = $1 and stage not in ('closed','cancelled','not_serviceable') order by created_at`,
      [seeded.second.businessId],
    );
    expect(live.length).toBeGreaterThan(1);
    const [bad, ...rest] = live;
    // The database refuses this one job's owner write, as a failing disk or a rule might; the others go through.
    await t.admin(
      `create function refuse_owner() returns trigger language plpgsql as $$
         begin
           if new.type = 'job.owner_set' and new.job_id = '${bad!.id}' then raise exception 'refused'; end if;
           return new;
         end $$`,
    );
    await t.admin(
      `create trigger refuse_owner before insert on events for each row execute function refuse_owner()`,
    );
    const told: unknown[] = [];
    try {
      expect(await sweepJobOwners(t.db, seeded.second, { onError: (error) => told.push(error) })).toBe(
        rest.length,
      );
      expect(told).toHaveLength(1);
      const recorded = await t.admin<{ job: string }>(
        `select job_id as job from events where type = 'job.owner_set' and business_id = $1`,
        [seeded.second.businessId],
      );
      expect(new Set(recorded.map((row) => row.job))).toEqual(new Set(rest.map((row) => row.id)));
    } finally {
      await t.admin(`drop trigger refuse_owner on events`);
      await t.admin(`drop function refuse_owner()`);
    }
    expect(await sweepJobOwners(t.db, seeded.second, { onError: (error) => told.push(error) })).toBe(1);
    expect(told).toHaveLength(1);
  });

  it('treats an owner another writer recorded first as settled, not as a failure', async () => {
    const [job] = await t.admin<{ id: string; stage: string }>(
      `select id, stage from jobs where business_id = $1 and stage not in ('closed','cancelled','not_serviceable') limit 1`,
      [seeded.second.businessId],
    );
    const [last] = await t.admin<{ owner: string; n: number }>(
      `select (array_agg(payload->>'owner' order by seq desc))[1] as owner, count(*)::int as n from events
       where type = 'job.owner_set' and business_id = $1 and job_id = $2`,
      [seeded.second.businessId, job!.id],
    );
    // A competing sweep that had read the same count: its owner event, with the key this sweep will use,
    // reaches the record without the job column the sweep reads by, so the sweep still sees the old count.
    const stage = (['scoping', 'quoted', 'booked'] as const).find(
      (candidate) => jobOwner({ stage: candidate, openCardKinds: [] }) !== last!.owner,
    )!;
    await withBusiness(t.db, seeded.second, async (scope) => {
      await scope.tx.update(schema.jobs).set({ stage }).where(eq(schema.jobs.id, job!.id));
      await appendEvent(scope, {
        type: 'job.owner_set',
        actor: systemActor('job_owners'),
        subjectId: job!.id,
        payload: { owner: jobOwner({ stage, openCardKinds: [] })!, previous: last!.owner as never },
        idempotencyKey: `job.owner_set:${job!.id}:${last!.n + 1}`,
      });
    });
    const told: unknown[] = [];
    expect(await sweepJobOwners(t.db, seeded.second, { onError: (error) => told.push(error) })).toBe(0);
    expect(told).toEqual([]);
  });
});
