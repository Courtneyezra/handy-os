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
import { raiseException, resolveException } from '@handy-os/desk';
import { exceptionKey } from '@handy-os/contracts';
import { readCommitments } from '@handy-os/orchestration';
import { addTestJob } from '@handy-os/orchestration/testing';
import { sweepCommitments, sweepJobOwners, sweepOwnersThenCommitments } from './job-owners';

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

  it('treats an owner another sweep recorded first as settled, not as a failure', async () => {
    const live = await t.admin<{ id: string }>(
      `select id from jobs where business_id = $1 and stage not in ('closed','cancelled','not_serviceable') order by created_at`,
      [seeded.second.businessId],
    );
    const [job] = live;
    const [last] = await t.admin<{ owner: string | null; n: number }>(
      `select (array_agg(payload->>'owner' order by seq desc))[1] as owner, count(*)::int as n from events
       where type = 'job.owner_set' and business_id = $1 and job_id = $2`,
      [seeded.second.businessId, job!.id],
    );
    // Move the job to a stage with another owner, so the sweep will write one.
    const [current] = await t.admin<{ stage: string }>(`select stage from jobs where id = $1`, [job!.id]);
    const stage = current!.stage;
    const next = (['scoping', 'quoted', 'accepted', 'scheduled'] as const).find(
      (candidate) => candidate !== stage && jobOwner({ stage: candidate, openCardKinds: [] }) !== last!.owner,
    )!;
    await withBusiness(t.db, seeded.second, async (scope) => {
      await scope.tx.update(schema.jobs).set({ stage: next }).where(eq(schema.jobs.id, job!.id));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: systemActor('test'),
        subjectId: job!.id,
        jobId: job!.id,
        payload: { from: stage as never, to: next },
        idempotencyKey: `test:owner-stage:${job!.id}`,
      });
    });
    // The other sweep gets there between this one's read and its write: its owner event, with the job
    // link and key every writer gives it, lands just before this sweep's own insert.
    await t.admin(
      `create function peer_sweep() returns trigger language plpgsql as $$
         begin
           if pg_trigger_depth() = 1 and new.type = 'job.owner_set' and new.job_id = '${job!.id}' then
             insert into events (business_id, occurred_at, recorded_at, type, schema_version, actor, subject_table,
                                 subject_id, job_id, party_id, channel, run_id, payload, idempotency_key)
             values (new.business_id, new.occurred_at, new.recorded_at, new.type, new.schema_version, new.actor,
                     new.subject_table, new.subject_id, new.job_id, new.party_id, new.channel, new.run_id,
                     new.payload, new.idempotency_key);
           end if;
           return new;
         end $$`,
    );
    await t.admin(
      `create trigger peer_sweep before insert on events for each row execute function peer_sweep()`,
    );
    const told: unknown[] = [];
    let changed: number;
    try {
      changed = await sweepJobOwners(t.db, seeded.second, { onError: (error) => told.push(error) });
    } finally {
      await t.admin(`drop trigger peer_sweep on events`);
      await t.admin(`drop function peer_sweep()`);
    }
    expect(told).toEqual([]);
    expect(changed).toBe(0);
    const [counted] = await t.admin<{ n: number }>(
      `select count(*)::int as n from events where type = 'job.owner_set' and business_id = $1 and job_id = $2`,
      [seeded.second.businessId, job!.id],
    );
    expect(counted!.n).toBe(last!.n + 1);
  });
});

describe('the commitment sweep', () => {
  it("opens one commitment for a card on Ben's queue, once, and closes it when the card is resolved", async () => {
    const jobId = seeded.second.jobId;
    const at = new Date('2026-12-01T09:00:00Z');
    const card = await withBusiness(t.db, seeded.second, (scope) =>
      raiseException(scope, {
        jobId,
        kind: 'unassigned',
        reason: 'offers_ran_out',
        context: {},
        key: exceptionKey.unassigned(jobId),
        by: systemActor('test'),
        at,
      }),
    );
    const opened = await sweepCommitments(t.db, seeded.second, { now: at });
    expect(opened.opened).toBeGreaterThanOrEqual(1);
    expect(await sweepCommitments(t.db, seeded.second, { now: at })).toEqual({
      opened: 0,
      held: 0,
      closed: 0,
    });
    const mine = async () =>
      (await withBusiness(t.db, seeded.second, (scope) => readCommitments(scope))).filter(
        (row) => row.sourceKey === `card:${card.id}`,
      );
    expect(await mine()).toHaveLength(1);
    expect((await mine())[0]!.state).not.toBe('closed');
    await withBusiness(t.db, seeded.second, (scope) =>
      resolveException(scope, {
        key: exceptionKey.unassigned(jobId),
        resolution: 'cleared',
        by: systemActor('test'),
        at,
      }),
    );
    expect(await sweepCommitments(t.db, seeded.second, { now: at })).toEqual({
      opened: 0,
      held: 0,
      closed: 1,
    });
    expect((await mine())[0]).toMatchObject({
      state: 'closed',
      closingEvidence: expect.stringMatching(/^card:[0-9a-f-]{36}:resolved:cleared$/),
    });
  });

  // Source: HAO-1780's review. The commitment is held by the owner the same sweep just recorded.
  it("runs the worker's sweep with owners first: a new job's card opens held by the owner recorded in that sweep", async () => {
    const at = new Date('2026-12-02T09:00:00Z');
    const jobId = await addTestJob(t.db, seeded.first, {
      customerPartyId: seeded.first.parties.customer,
      postcode: 'NG9 1AA',
      skills: ['plumbing'],
    });
    const key = exceptionKey.unassigned(jobId);
    const card = await withBusiness(t.db, seeded.first, (scope) =>
      raiseException(scope, {
        jobId,
        kind: 'unassigned',
        reason: 'offers_ran_out',
        context: {},
        key,
        by: systemActor('test'),
        at,
      }),
    );
    const before = await t.admin<{ n: number }>(
      `select count(*)::int as n from events where type = 'job.owner_set' and business_id = $1 and job_id = $2`,
      [seeded.first.businessId, jobId],
    );
    expect(before[0]!.n).toBe(0);
    await sweepOwnersThenCommitments(t.db, seeded.first, {
      now: at,
      onError: (error) => {
        throw error;
      },
    });
    const [owner] = await t.admin<{ seq: string; owner: string }>(
      `select seq, payload->>'owner' as owner from events where type = 'job.owner_set' and business_id = $1 and job_id = $2`,
      [seeded.first.businessId, jobId],
    );
    const [opened] = await t.admin<{ seq: string }>(
      `select seq from events where type = 'commitment.opened' and business_id = $1 and job_id = $2`,
      [seeded.first.businessId, jobId],
    );
    expect(Number(owner!.seq)).toBeLessThan(Number(opened!.seq));
    const mine = (await withBusiness(t.db, seeded.first, (scope) => readCommitments(scope))).find(
      (row) => row.sourceKey === `card:${card.id}`,
    );
    expect(mine!.holder).toBe(owner!.owner);
  });
});
