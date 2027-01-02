/**
 * A quote made on site for a customer whose data has been erased (HAO-2144 engineering call): the form
 * writes nothing when opened, so one opened before the erasure still finds the customer erased when it is
 * sent, and no job, note or card is made for them. A submit that meets an erasure under way waits for its
 * locks and then refuses. A private real PostgreSQL, for two connections; everyone is invented.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import {
  realPostgres,
  seedTestBusinesses,
  type RealPostgres,
  type SeededBusiness,
} from '@handy-os/db/testing';
import { recordImportedBooking } from '@handy-os/scheduling';
import { assignLead, sendSiteQuote, setHandycamEnabled } from '@handy-os/orchestration';
import { addTestJob, markTestJobScheduled } from '@handy-os/orchestration/testing';

const TEST = systemActor('test');
const NOW = new Date('2026-10-07T08:30:00Z');

let t: RealPostgres;
let business: SeededBusiness;

beforeAll(async () => {
  t = await realPostgres('site_quote_erasure');
  business = (await seedTestBusinesses(t.db)).first;
  await withBusiness(t.db, business, (scope) => setHandycamEnabled(scope, true, TEST));
});
afterAll(async () => {
  await t.close();
});

const count = async (table: string) =>
  Number(
    (
      await t.admin<{ n: string }>(`select count(*) as n from ${table} where business_id = $1`, [
        business.businessId,
      ])
    )[0]?.n,
  );

/** Resolves once some backend is blocked on a lock, so the test never guesses how long to wait. */
async function untilSomeoneWaitsOnALock() {
  for (let tries = 0; tries < 200; tries++) {
    const [row] = await t.admin<{ n: string }>(
      `select count(*) as n from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`,
    );
    if (Number(row?.n) > 0) return;
    await new Promise((done) => setTimeout(done, 25));
  }
  throw new Error('the submit never waited on the erasure');
}

describe('New quote while the customer is being erased', () => {
  // HAO-2144's last protected finding: the submit takes the customer's jobs and party row in the order an
  // erasure does, so it waits for one under way and then finds the customer erased, or it is refused.
  it('waits for the erasure to finish, then refuses and writes no note, job or card', async () => {
    const handyman = business.parties.contractor;
    const customer = business.parties.customer;
    const from = await addTestJob(t.db, business, {
      customerPartyId: customer,
      skills: [],
      postcode: 'NG1 2BB',
      title: 'Fix a tap',
    });
    await withBusiness(t.db, business, async (scope) => {
      await recordImportedBooking(
        scope,
        { jobId: from, contractorPartyId: handyman, days: ['2026-10-07'], slot: 'pm', minutes: 5, by: TEST },
        NOW,
      );
      await assignLead(scope, { jobId: from, contractorPartyId: handyman, by: TEST }, NOW);
      await markTestJobScheduled(scope, from);
    });
    const before = {
      jobs: await count('jobs'),
      notes: await count('site_quotes'),
      cards: await count('exceptions'),
    };

    // Connection one: the erasure's own locks (jobs, then the party row), its change and its event, held
    // open until the submit on connection two is waiting. Real erasure refuses a customer with a booked
    // job, which is the only kind New quote lists, so its step is written out here.
    let release!: () => void;
    let held!: () => void;
    const holding = new Promise<void>((done) => (held = done));
    const erasing = withBusiness(t.db, business, async (scope) => {
      await scope.tx
        .select({ id: schema.jobs.id })
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.customerPartyId, customer)))
        .orderBy(schema.jobs.id)
        .for('update');
      await scope.tx
        .select({ id: schema.parties.id })
        .from(schema.parties)
        .where(and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, customer)))
        .for('update');
      await scope.tx
        .update(schema.parties)
        .set({ erasedAt: NOW })
        .where(and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, customer)));
      await appendEvent(scope, {
        type: 'party.erased',
        actor: TEST,
        subjectId: customer,
        payload: { reason: 'erasure' },
        idempotencyKey: `party.erased:${customer}`,
        partyId: customer,
      });
      held();
      await new Promise<void>((done) => (release = done));
    });
    await holding;

    // Connection two: the submit, from a form opened before the erasure.
    const submitting = sendSiteQuote(
      t.db,
      business,
      { fromJobId: from, byPartyId: handyman, description: 'Fix the tap' },
      NOW,
    ).then(
      () => 'written',
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    await untilSomeoneWaitsOnALock();
    release();
    await erasing;

    expect(await submitting).toMatch(/not_found/);
    expect({
      jobs: await count('jobs'),
      notes: await count('site_quotes'),
      cards: await count('exceptions'),
    }).toEqual(before);
  });
});

describe('New quote while the source job changes customer', () => {
  // HAO-2144's final finding: the locks are the first read's customer's, so a lookup under them that
  // finds another customer is refused and writes nothing, rather than quoting for someone unlocked.
  it('refuses when the customer under the locks is not the customer locked, and writes nothing', async () => {
    const handyman = business.parties.contractor;
    const locked = business.parties.landlordAgent;
    const other = business.parties.tenant;
    const from = await addTestJob(t.db, business, {
      customerPartyId: locked,
      skills: [],
      postcode: 'NG1 5EE',
      title: 'Fix a gate',
    });
    await withBusiness(t.db, business, async (scope) => {
      await recordImportedBooking(
        scope,
        { jobId: from, contractorPartyId: handyman, days: ['2026-10-08'], slot: 'pm', minutes: 5, by: TEST },
        NOW,
      );
      await assignLead(scope, { jobId: from, contractorPartyId: handyman, by: TEST }, NOW);
      await markTestJobScheduled(scope, from);
    });
    const before = {
      jobs: await count('jobs'),
      notes: await count('site_quotes'),
      cards: await count('exceptions'),
    };

    // Connection one hands the source job to another customer and holds that open until the submit on
    // connection two has read the first customer and is waiting on the job's lock.
    let release!: () => void;
    let held!: () => void;
    const holding = new Promise<void>((done) => (held = done));
    const changing = withBusiness(t.db, business, async (scope) => {
      const [job] = await scope.tx
        .update(schema.jobs)
        .set({ customerPartyId: other })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, from)))
        .returning({ propertyId: schema.jobs.propertyId });
      await appendEvent(scope, {
        type: 'job.returned_to_requester',
        actor: TEST,
        subjectId: from,
        payload: { requesterPartyId: other, formerPayerPartyId: locked, propertyId: job!.propertyId! },
        idempotencyKey: `job.returned_to_requester:${from}`,
        jobId: from,
      });
      held();
      await new Promise<void>((done) => (release = done));
    });
    await holding;

    const submitting = sendSiteQuote(
      t.db,
      business,
      { fromJobId: from, byPartyId: handyman, description: 'Fix the gate' },
      NOW,
    ).then(
      () => 'written',
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    await untilSomeoneWaitsOnALock();
    release();
    await changing;

    expect(await submitting).toMatch(/not_found/);
    expect({
      jobs: await count('jobs'),
      notes: await count('site_quotes'),
      cards: await count('exceptions'),
    }).toEqual(before);
  });
});
