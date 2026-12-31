/**
 * The day packer at the steps where a handyman is chosen (HAO-876, Part 1; the plan card's answers):
 * off by default with `allocation.strategy = as_built`, on with `full_days`. Invented handymen, jobs
 * and places on a throwaway database.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { partyActor, systemActor } from '@handy-os/contracts';
import {
  appendEvent,
  queueSchema,
  schema,
  withBusiness,
  writeSetting,
  type BusinessScope,
} from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { credit, debit, issueInvoice, openCheckout, paymentTermsOf, postEntry } from '@handy-os/money';
import { pay, REPAIR_LINES } from '@handy-os/money/testing';
import {
  confirmBooking,
  holdSlot,
  loadJobBooking,
  setStandingDay,
  setTypedDay,
  type LatLng,
} from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { lastAtProperty, packedOrder, pricedForOf } from './allocation';
import { memoryObjectStore } from './storage';
import { readFeed } from './feed';
import { feedPicksOf, handBackUntilOf, jobOfPost, jobsToHandBack, orderPlacesByStrategy } from './picks';
import { allocationWeek } from './allocation-week';
import { runDayMove } from './day-move';
import { suggestedDates } from './day';
import { suggestPackedTierDays } from './quote-visit';
import { flexDaysOf, loadFlexConfig, overrideInstantPrice } from '@handy-os/quoting';
import { draftTestQuote, setTestFlexOptions } from '@handy-os/quoting/testing';
import { readHandBackMinutes, setAllocationSetting } from './settings';
import {
  barredUntil,
  choosePicksAlerts,
  attachClaimCheckout,
  dropClaim,
  handOnShutDay,
  bookUnpickedFlexible,
  holdClaimDay,
  instantBookingPaid,
  leadOf,
  rehomeClaimHold,
  repackHeldPlaces,
  startInstantBooking,
  vetHandyman,
} from './picks';
import { addTestHandyman, addTestJob, milesNorth, TEST_CENTRE } from './testing';

/** Monday 9 November 2026, 09:00 in the UK (GMT). */
const NOW = new Date('2026-11-09T09:00:00Z');
const THURSDAY = '2026-11-12';
const BY = systemActor('allocation-test');

let t: TestDatabase;
let business: SeededBusiness;
const inBusiness = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, business, work);

const SHERWOOD: LatLng = { latitude: 52.9867, longitude: -1.1462 };
const NEW_JOB: LatLng = { latitude: 52.99, longitude: -1.14 };
/** Ann: based in the city centre, nothing booked on Thursday. Bea: based farther out, works Sherwood on Thursday. */
const people = { ann: '', bea: '' };

const strategy = (value: string) =>
  inBusiness((scope) => setAllocationSetting(scope, 'allocation.strategy', value, BY));
const setting = (key: 'allocation.head_start_minutes' | 'allocation.late_handback', value: unknown) =>
  inBusiness((scope) => setAllocationSetting(scope, key, value, BY));

async function jobAt(place: LatLng, postcode: string, minutes = 60): Promise<string> {
  return addTestJob(t.db, business, {
    customerPartyId: business.parties.customer,
    skills: ['carpentry'],
    minutes,
    location: place,
    postcode,
  });
}

async function lead(
  jobId: string,
  partyId: string,
  booking: { day: string; slot: 'am' | 'pm' | 'full_day'; minutes?: number } | null,
) {
  await inBusiness(async (scope) => {
    const id = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id,
      businessId: scope.businessId,
      jobId,
      contractorPartyId: partyId,
      offerId: null,
      role: 'lead',
      assignedAt: NOW,
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: BY,
      subjectId: id,
      payload: { jobId, contractorPartyId: partyId, role: 'lead' },
      idempotencyKey: `allocation-test:assignment:${id}`,
      occurredAt: NOW,
      jobId,
      partyId,
    });
    if (booking) {
      const held = await holdSlot(
        scope,
        { jobId, contractorPartyId: partyId, minutes: 60, ...booking, by: BY },
        NOW,
      );
      await confirmBooking(scope, { bookingId: held.bookingId, by: BY }, NOW);
    }
  });
}

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  const add = async (name: string, base: LatLng) => {
    const partyId = await addTestHandyman(t.db, business, {
      skills: ['carpentry'],
      base,
      radiusMiles: 20,
      now: NOW,
      displayName: name,
    });
    await inBusiness((scope) =>
      vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-11-01', by: BY }, NOW),
    );
    return partyId;
  };
  people.ann = await add('Ann', TEST_CENTRE);
  people.bea = await add('Bea', milesNorth(6));
  // Bea already works Sherwood on Thursday morning, a few hundred metres from the new job.
  await lead(await jobAt(SHERWOOD, 'NG5 1AA', 90), people.bea, { day: THURSDAY, slot: 'am' });
}, 300_000);
afterAll(() => t?.close());

const holder = async (jobId: string) =>
  (await inBusiness((scope) => loadJobBooking(scope, jobId)))?.contractorPartyId ?? null;
const hold = (jobId: string, only?: string, day = THURSDAY) =>
  inBusiness((scope) =>
    holdClaimDay(
      scope,
      { jobId, day, slot: 'pm', minutes: 60, earlyStartRequest: null },
      BY,
      new Date(NOW.getTime() + 3_600_000),
      NOW,
      false,
      only,
    ),
  );

// Intent: HAO-876 plan card: the packer is off by default, and booking a picked day books the
// handyman whose day it fills rather than the nearest once it is on.
describe('a picked day', () => {
  it('goes to the nearest handyman while allocation.strategy is as_built', async () => {
    await strategy('as_built');
    const jobId = await jobAt(NEW_JOB, 'NG5 2AB');
    expect(await hold(jobId)).not.toBeNull();
    expect(await holder(jobId)).toBe(people.ann);
  });

  it('goes to the handyman already working nearby once the packer is full_days', async () => {
    await strategy('full_days');
    const jobId = await jobAt(NEW_JOB, 'NG5 2AB');
    expect(await hold(jobId)).not.toBeNull();
    expect(await holder(jobId)).toBe(people.bea);
  });

  it('goes back to the nearest handyman when the way back, as_built, is set again', async () => {
    await strategy('full_days');
    await strategy('as_built');
    const jobId = await jobAt(NEW_JOB, 'NG5 2AB');
    await hold(jobId);
    expect(await holder(jobId)).toBe(people.ann);
  });
});

/** A paid job's open claim, as the Feed would hold it. */
async function openClaim(
  slot: 'am' | 'pm' | 'full_day' = 'pm',
  day = THURSDAY,
  minutes = 60,
): Promise<{ jobId: string; claimId: string }> {
  const jobId = await jobAt(NEW_JOB, 'NG5 2AB');
  const claimId = randomUUID();
  await inBusiness(async (scope) => {
    await scope.tx.insert(schema.jobClaims).values({
      id: claimId,
      businessId: scope.businessId,
      jobId,
      status: 'open',
      day,
      slot,
      minutes,
      openedAt: NOW,
    });
    await appendEvent(scope, {
      type: 'job_claim.opened',
      actor: BY,
      subjectId: claimId,
      payload: { jobId, urgent: false, status: 'open' },
      idempotencyKey: `allocation-test:claim:${claimId}`,
    });
  });
  return { jobId, claimId };
}
const alerts = (claim: { jobId: string; claimId: string }, rest = false) =>
  inBusiness((scope) =>
    choosePicksAlerts(
      scope,
      { jobId: claim.jobId, kind: 'claimable', subjectId: claim.claimId, ...(rest ? { rest: true } : {}) },
      NOW,
    ),
  );
const ourAlerts = (chosen: { contractorPartyId: string }[]) =>
  chosen.map((a) => a.contractorPartyId).filter((id) => id === people.ann || id === people.bea);

// Intent: plan card, "Feed alerts give the packer's pick a head start; 0 alerts everyone at once".
describe('the Feed alert', () => {
  it('goes to every eligible handyman at once while as_built', async () => {
    await strategy('as_built');
    expect(ourAlerts(await alerts(await openClaim())).sort()).toEqual([people.ann, people.bea].sort());
  });

  it("goes to the packer's pick alone for the head start, and the rest ten minutes later", async () => {
    await strategy('full_days');
    await setting('allocation.head_start_minutes', 10);
    const claim = await openClaim();
    expect(ourAlerts(await alerts(claim))).toEqual([people.bea]);
    const queued = await t.db
      .select({ runAt: queueSchema.queueJobs.runAt, payload: queueSchema.queueJobs.payload })
      .from(queueSchema.queueJobs)
      .where(eq(queueSchema.queueJobs.type, 'picks.alert'));
    const second = queued.find(
      (job) =>
        (job.payload as { rest?: boolean; subjectId: string }).rest &&
        (job.payload as { subjectId: string }).subjectId === claim.claimId,
    );
    expect(second?.runAt.toISOString()).toBe(new Date(NOW.getTime() + 10 * 60_000).toISOString());
    // The rest wave also hands back the first pick's saved notice, so a retry after an interruption
    // loses none; the gate keys each notice by its alert, so he is not told twice.
    expect(ourAlerts(await alerts(claim, true)).sort()).toEqual([people.bea, people.ann].sort());
    expect(ourAlerts(await alerts(claim, true)).sort()).toEqual([people.bea, people.ann].sort());
  });

  // Intent: HAO-1369 finding 3, first alert "to someone who can take it": a claim for the whole day is one the
  // booking check refuses a handyman whose morning is taken, though his afternoon would hold its hour.
  it('does not make a handyman the pick for a whole day his morning cannot give', async () => {
    await strategy('full_days');
    await setting('allocation.head_start_minutes', 10);
    // Bea works Sherwood on the morning of this Tuesday; Ann's day is empty.
    await lead(await jobAt(SHERWOOD, 'NG5 1AA', 60), people.bea, { day: '2026-11-17', slot: 'am' });
    expect(ourAlerts(await alerts(await openClaim('full_day', '2026-11-17')))).toEqual([people.ann]);
  });

  // Intent: HAO-1369 first-alert-against-the-actual-held-place: the place the job already holds in his diary is not
  // asked to leave room it was made without, so the one holding the whole afternoon still hears first.
  it('makes the handyman who holds the claimed afternoon the pick, though it fills his afternoon', async () => {
    await strategy('full_days');
    await setting('allocation.head_start_minutes', 10);
    const day = '2026-11-23';
    const claim = await openClaim('pm', day, 240);
    await inBusiness((scope) =>
      holdSlot(
        scope,
        { jobId: claim.jobId, contractorPartyId: people.bea, day, slot: 'pm', minutes: 240, by: BY },
        NOW,
      ),
    );
    await shut(people.ann, day);
    expect(ourAlerts(await alerts(claim))).toEqual([people.bea]);
  });

  // Intent: plan card, first alert "to someone who can take it": a flexible claim's days are the ones the
  // picker would offer, so a day the customer crossed out does not make a handyman the pick.
  it('does not make a handyman the pick for a day the customer crossed out', async () => {
    await strategy('full_days');
    await setting('allocation.head_start_minutes', 10);
    const jobId = await jobAt(NEW_JOB, 'NG5 2AB');
    const claimId = randomUUID();
    await inBusiness(async (scope) => {
      await scope.tx.insert(schema.jobClaims).values({
        id: claimId,
        businessId: scope.businessId,
        jobId,
        status: 'open',
        day: '2026-11-18',
        slot: 'am',
        minutes: 60,
        flexThrough: '2026-11-20',
        // She crossed out every weekday but Wednesday 18 November, Bea's good day (Thursday 12) with them.
        excludedDays: [
          '2026-11-11',
          '2026-11-12',
          '2026-11-13',
          '2026-11-16',
          '2026-11-17',
          '2026-11-19',
          '2026-11-20',
        ],
        openedAt: NOW,
      });
      await appendEvent(scope, {
        type: 'job_claim.opened',
        actor: BY,
        subjectId: claimId,
        payload: { jobId, urgent: false, status: 'open' },
        idempotencyKey: `allocation-test:flex-alert:${claimId}`,
      });
    });
    // Both handymen have only that Wednesday, empty, so the nearer, Ann, hears first.
    expect(ourAlerts(await alerts({ jobId, claimId }))).toEqual([people.ann]);
  });

  it('goes to everyone at once when the head start is 0', async () => {
    await strategy('full_days');
    await setting('allocation.head_start_minutes', 0);
    expect(ourAlerts(await alerts(await openClaim())).sort()).toEqual([people.bea, people.ann].sort());
  });
});

/** A handyman's late hand-back: a dropped claim that bars him for seven days. */
let lateDay = 24;
async function lateHandBack(partyId: string) {
  const jobId = await jobAt(NEW_JOB, 'NG5 2AB');
  const day = `2026-11-${lateDay++}`;
  await inBusiness(async (scope) => {
    const id = randomUUID();
    const held = await holdSlot(
      scope,
      { jobId, contractorPartyId: partyId, day, slot: 'am', minutes: 60, by: BY },
      NOW,
    );
    await scope.tx.insert(schema.jobClaims).values({
      id,
      businessId: scope.businessId,
      jobId,
      status: 'dropped',
      day,
      slot: 'am',
      minutes: 60,
      contractorPartyId: partyId,
      claimedAt: NOW,
      bookingId: held.bookingId,
      openedAt: NOW,
      droppedAt: NOW,
      closedAt: NOW,
      barsUntil: new Date(NOW.getTime() + 7 * 86_400_000),
    });
    await appendEvent(scope, {
      type: 'job_claim.opened',
      actor: BY,
      subjectId: id,
      payload: { jobId, urgent: false, status: 'dropped' },
      idempotencyKey: `allocation-test:late:${id}`,
    });
  });
}

// Intent: plan card answer late_handback = last_in_line: last in the packer's order for 7 days, still bookable.
describe('a late hand-back', () => {
  it('bars the handyman for seven days as built, and while the rule is bar', async () => {
    await lateHandBack(people.ann);
    await strategy('as_built');
    expect(await inBusiness((scope) => barredUntil(scope, people.ann, NOW))).not.toBeNull();
    await strategy('full_days');
    await setting('allocation.late_handback', 'bar');
    expect(await inBusiness((scope) => barredUntil(scope, people.ann, NOW))).not.toBeNull();
  });

  it('puts him last in line instead, and still books him, once the rule is last_in_line', async () => {
    await strategy('full_days');
    await setting('allocation.late_handback', 'last_in_line');
    expect(await inBusiness((scope) => barredUntil(scope, people.ann, NOW))).toBeNull();
    const jobId = await jobAt(NEW_JOB, 'NG5 2AB');
    const order = await inBusiness((scope) =>
      packedOrder(
        scope,
        jobId,
        [
          { partyId: people.ann, rating: null, miles: 1 },
          { partyId: people.bea, rating: null, miles: 5 },
        ],
        new Map(),
        null,
        NOW,
      ),
    );
    expect(order?.map((h) => h.partyId)).toEqual([people.bea, people.ann]);
    expect(await hold(jobId, people.ann, '2026-11-26')).not.toBeNull();
    expect(await holder(jobId)).toBe(people.ann);
  });
});

// Intent: plan card "same_handyman": whoever last finished a job at the property comes first.
describe('the handyman who last worked at a home', () => {
  it('is read from the finished job at the same property, and goes first in the packer order', async () => {
    await strategy('full_days');
    const earlier = await jobAt(NEW_JOB, 'NG5 2AB');
    await lead(earlier, people.bea, null);
    const next = await jobAt(NEW_JOB, 'NG5 2AB');
    await inBusiness(async (scope) => {
      const [row] = await scope.tx
        .select({ propertyId: schema.jobs.propertyId })
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, earlier)));
      const propertyId = row?.propertyId ?? null;
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'done' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, earlier)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: BY,
        subjectId: earlier,
        payload: { from: 'enquiry', to: 'done' },
        idempotencyKey: `allocation-test:done:${earlier}`,
        jobId: earlier,
      });
      const completionId = randomUUID();
      await scope.tx.insert(schema.jobCompletions).values({
        id: completionId,
        businessId: scope.businessId,
        jobId: earlier,
        completedBy: BY,
        completedAt: NOW,
        verdict: 'happy',
        nothingToReport: true,
      });
      await appendEvent(scope, {
        type: 'job.completed',
        actor: BY,
        subjectId: completionId,
        jobId: earlier,
        payload: { jobId: earlier, signOff: 'happy' },
        idempotencyKey: `allocation-test:completed:${earlier}`,
      });
      await scope.tx
        .update(schema.jobs)
        .set({ propertyId })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, next)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: BY,
        subjectId: next,
        payload: { from: 'enquiry', to: 'enquiry' },
        idempotencyKey: `allocation-test:same:${next}`,
        jobId: next,
      });
    });
    expect(await inBusiness((scope) => lastAtProperty(scope, next))).toBe(people.bea);
    expect(await inBusiness((scope) => lastAtProperty(scope, earlier))).toBeNull();
  });
});

const shut = (partyId: string, day: string) =>
  inBusiness((scope) => setTypedDay(scope, { partyId, day, isAvailable: false, by: BY }, NOW));

const reopen = (partyId: string, day: string) =>
  inBusiness((scope) =>
    setTypedDay(scope, { partyId, day, isAvailable: true, by: BY }, new Date(NOW.getTime() + 60_000)),
  );

// Intent: HAO-876 "at the property, or for its landlord": another home of the same landlord counts.
describe('the handyman who last worked for the same landlord', () => {
  it('is read from a finished job at another home the same manager keeps', async () => {
    await strategy('full_days');
    const manager = business.parties.customer;
    const earlier = await jobAt(NEW_JOB, 'NG5 2AB');
    await lead(earlier, people.ann, null);
    const next = await jobAt(NEW_JOB, 'NG5 2AB');
    const elsewhere = await jobAt(NEW_JOB, 'NG5 2AB');
    await inBusiness(async (scope) => {
      for (const id of [earlier, next]) {
        const [row] = await scope.tx
          .select({ propertyId: schema.jobs.propertyId })
          .from(schema.jobs)
          .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, id)));
        await scope.tx
          .update(schema.properties)
          .set({ managingPartyId: manager })
          .where(
            and(
              eq(schema.properties.businessId, scope.businessId),
              eq(schema.properties.id, row!.propertyId!),
            ),
          );
        await appendEvent(scope, {
          type: 'property.created',
          actor: BY,
          subjectId: row!.propertyId!,
          payload: {},
          idempotencyKey: `allocation-test:managed:${row!.propertyId}`,
        });
      }
      const completionId = randomUUID();
      await scope.tx.insert(schema.jobCompletions).values({
        id: completionId,
        businessId: scope.businessId,
        jobId: earlier,
        completedBy: BY,
        completedAt: NOW,
        verdict: 'happy',
        nothingToReport: true,
      });
      await appendEvent(scope, {
        type: 'job.completed',
        actor: BY,
        subjectId: completionId,
        jobId: earlier,
        payload: { jobId: earlier, signOff: 'happy' },
        idempotencyKey: `allocation-test:completed:${earlier}`,
      });
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'done' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, earlier)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: BY,
        subjectId: earlier,
        payload: { from: 'enquiry', to: 'done' },
        idempotencyKey: `allocation-test:done:${earlier}`,
        jobId: earlier,
      });
    });
    expect(await inBusiness((scope) => lastAtProperty(scope, next))).toBe(people.ann);
    // A home no landlord of his keeps is not his.
    expect(await inBusiness((scope) => lastAtProperty(scope, elsewhere))).toBeNull();
  });
});

// Intent: plan card "sick_day": keep the customer's day with another handyman before the date picker.
describe('a handyman shutting a booked day', () => {
  it('stays on the same day with another handyman, who has the usual hour to hand it back', async () => {
    await strategy('full_days');
    const jobId = await jobAt(NEW_JOB, 'NG5 2AB');
    await lead(jobId, people.bea, { day: '2026-11-19', slot: 'pm' });
    await shut(people.bea, '2026-11-19');
    const bookingId = (await inBusiness((scope) => loadJobBooking(scope, jobId)))!.id;
    const claimId = randomUUID();
    await inBusiness(async (scope) => {
      await scope.tx.insert(schema.jobClaims).values({
        id: claimId,
        businessId: scope.businessId,
        jobId,
        status: 'claimed',
        day: '2026-11-19',
        slot: 'pm',
        minutes: 60,
        openedAt: NOW,
        contractorPartyId: people.bea,
        claimedAt: NOW,
        bookingId,
      });
      await appendEvent(scope, {
        type: 'job_claim.opened',
        actor: BY,
        subjectId: claimId,
        payload: { jobId, urgent: false, status: 'claimed' },
        idempotencyKey: `allocation-test:claimed:${claimId}`,
      });
    });
    const moved = await inBusiness((scope) => handOnShutDay(scope, jobId, NOW));
    expect(moved).toEqual({ kind: 'moved', partyId: people.ann });
    const [claim] = await t.db
      .select({ by: schema.jobClaims.contractorPartyId, until: schema.jobClaims.handBackUntil })
      .from(schema.jobClaims)
      .where(eq(schema.jobClaims.id, claimId));
    expect(claim?.by).toBe(people.ann);
    const hour = await inBusiness((scope) => readHandBackMinutes(scope));
    expect(claim?.until?.toISOString()).toBe(new Date(NOW.getTime() + hour * 60_000).toISOString());
    // The same clash again, after the hand-on, is out of date: nothing moves and no picker follows.
    expect(await inBusiness((scope) => handOnShutDay(scope, jobId, NOW))).toEqual({ kind: 'stale' });
    // A replay that arrives after the visit has started is still stale, never a clash with no cover.
    const afterStart = new Date('2026-11-19T13:00:00Z');
    expect(await inBusiness((scope) => handOnShutDay(scope, jobId, afterStart))).toEqual({ kind: 'stale' });
    expect(await holder(jobId)).toBe(people.ann);
    expect(await inBusiness((scope) => leadOf(scope, jobId))).toBe(people.ann);
    const booking = await inBusiness((scope) => loadJobBooking(scope, jobId));
    expect(booking?.firstDay).toBe('2026-11-19');
  });

  // Intent: plan card "give all replacements the penalty-free hour": a desk-made booking has no Feed record.
  it('gives a replacement of a booking with no claim the hour to hand it back on the same day', async () => {
    await strategy('full_days');
    const jobId = await jobAt(NEW_JOB, 'NG5 2AB');
    await lead(jobId, people.bea, { day: '2026-12-03', slot: 'pm' });
    await shut(people.bea, '2026-12-03');
    expect(await inBusiness((scope) => handOnShutDay(scope, jobId, NOW))).toEqual({
      kind: 'moved',
      partyId: people.ann,
    });
    const inHour = new Date(NOW.getTime() + 10 * 60_000);
    // Intent: HAO-1369 a-hand-back-needs-a-reachable-next-owner: with the one other handyman's day shut, nobody
    // could take the job back up, so it stays with him and nothing changes.
    await expect(
      inBusiness((scope) => dropClaim(scope, { jobId, contractorPartyId: people.ann }, inHour)),
    ).rejects.toMatchObject({ refusal: 'no_next_owner' });
    expect(await holder(jobId)).toBe(people.ann);
    await reopen(people.bea, '2026-12-03');
    const handedBack = await inBusiness((scope) =>
      dropClaim(scope, { jobId, contractorPartyId: people.ann }, inHour),
    );
    // Inside the free hour: no bar, and the job is up to claim again on its own date.
    expect(handedBack.barredUntil).toBeNull();
    const [reopened] = await t.db
      .select({ status: schema.jobClaims.status, day: schema.jobClaims.day, slot: schema.jobClaims.slot })
      .from(schema.jobClaims)
      .where(eq(schema.jobClaims.id, handedBack.claimId));
    expect(reopened).toEqual({ status: 'open', day: '2026-12-03', slot: 'pm' });
  });

  // Intent: HAO-1369 give-all-eligible-sick-day-bookings-the-handoff: a replacement whose job has no live Feed post
  // (the desk took it down) is given the hand-back by the job, whatever strategy is set now, and a taken-down
  // post is never shown or made live by it.
  it('lets a replacement hand a job back by the job when the desk took its post down, at any strategy', async () => {
    await strategy('full_days');
    const jobId = await jobAt(NEW_JOB, 'NG5 2AB');
    await lead(jobId, people.bea, { day: '2026-12-08', slot: 'pm' });
    await inBusiness((scope) =>
      draftTestQuote(
        scope,
        jobId,
        [{ title: 'Hang a shelf', category: 'carpentry', pricePence: 9_000 }],
        NOW,
      ),
    );
    const postId = randomUUID();
    await inBusiness(async (scope) => {
      await scope.tx.insert(schema.feedPosts).values({
        id: postId,
        businessId: scope.businessId,
        kind: 'job',
        jobId,
        customerPartyId: business.parties.customer,
        title: 'Hang a shelf',
        parts: [{ title: 'Hang a shelf', estimateMinutes: 60 }],
        media: [],
        status: 'taken_down',
        takenDownReason: 'desk',
        takenDownBy: BY,
        takenDownAt: NOW,
        actualMinutes: null,
        postedBy: BY,
        postedAt: NOW,
      });
      await appendEvent(scope, {
        type: 'feed_post.posted',
        actor: BY,
        subjectId: postId,
        payload: { kind: 'job', jobId, parts: 1, media: 0 },
        idempotencyKey: `allocation-test:post:${postId}`,
        jobId,
      });
    });
    await shut(people.bea, '2026-12-08');
    expect(await inBusiness((scope) => handOnShutDay(scope, jobId, NOW))).toEqual({
      kind: 'moved',
      partyId: people.ann,
    });
    const inside = new Date(NOW.getTime() + 10 * 60_000);
    const until = new Date(NOW.getTime() + 60 * 60_000);
    const untilOf = (partyId: string, at: Date) =>
      inBusiness((scope) => handBackUntilOf(scope, partyId, jobId, at));
    expect(await untilOf(people.ann, inside)).toEqual(until);
    // Rolled back to as built, the replacement keeps the way back he was given.
    await strategy('as_built');
    expect(await untilOf(people.ann, inside)).toEqual(until);
    // Not another handyman's, and not once the hour has passed.
    expect(await untilOf(people.bea, inside)).toBeNull();
    expect(await untilOf(people.ann, new Date(until.getTime() + 1))).toBeNull();
    expect(await inBusiness((scope) => jobsToHandBack(scope, people.ann, inside))).toContain(jobId);
    // The post stays down: it is not on his Feed, and the post's own door still refuses it.
    expect(await inBusiness((scope) => jobOfPost(scope, postId))).toBeNull();
    vi.useFakeTimers({ toFake: ['Date'], now: inside });
    const feed = await inBusiness((scope) =>
      readFeed(scope, { partyId: people.ann, plays: true }, {}, { store: memoryObjectStore() }),
    ).finally(() => vi.useRealTimers());
    expect(feed.posts.some((post) => post.id === postId)).toBe(false);
    await reopen(people.bea, '2026-12-08');
    const handedBack = await inBusiness((scope) =>
      dropClaim(scope, { jobId, contractorPartyId: people.ann }, inside),
    );
    expect(handedBack.barredUntil).toBeNull();
    const [after] = await t.db
      .select({ status: schema.feedPosts.status })
      .from(schema.feedPosts)
      .where(eq(schema.feedPosts.id, postId));
    expect(after?.status).toBe('taken_down');
  });

  it('leaves a replayed clash alone once his diary can take the day again', async () => {
    await strategy('full_days');
    const jobId = await jobAt(NEW_JOB, 'NG5 2AB');
    await lead(jobId, people.bea, { day: '2026-11-20', slot: 'pm' });
    expect(await inBusiness((scope) => handOnShutDay(scope, jobId, NOW))).toEqual({ kind: 'stale' });
    expect(await holder(jobId)).toBe(people.bea);
  });

  // Intent: HAO-876 "sick day", through the worker's own command: she is sent no date picker when the day is kept.
  it('through the day-move command keeps the day, sends no picker, and sends none on a replay either', async () => {
    await strategy('full_days');
    const jobId = await jobAt(NEW_JOB, 'NG5 2AB');
    await lead(jobId, people.bea, { day: '2026-11-27', slot: 'pm' });
    await shut(people.bea, '2026-11-27');
    const bookingId = (await inBusiness((scope) => loadJobBooking(scope, jobId)))!.id;
    const payload = { jobId, reason: 'date_clash' as const, subjectId: bookingId };
    const run = () => runDayMove(t.db, business, payload, { gate: null, now: NOW });
    expect(await run()).toEqual({ outcome: 'skipped', reason: 'handed_on' });
    expect(await holder(jobId)).toBe(people.ann);
    expect(await run()).toEqual({ outcome: 'skipped', reason: 'handed_on' });
    expect(await holder(jobId)).toBe(people.ann);
    // With the packer off nobody covers the day: she is sent on to the picker, which needs the gate.
    await strategy('as_built');
    const other = await jobAt(NEW_JOB, 'NG5 2AB');
    await lead(other, people.bea, { day: '2026-12-01', slot: 'am' });
    const otherBooking = (await inBusiness((scope) => loadJobBooking(scope, other)))!.id;
    expect(
      await runDayMove(
        t.db,
        business,
        { jobId: other, reason: 'date_clash', subjectId: otherBooking },
        { gate: null, now: NOW },
      ),
    ).toEqual({ outcome: 'carded', reason: 'notices_not_configured' });
  });

  it('is left for the date picker while the packer is off', async () => {
    await strategy('as_built');
    const jobId = await jobAt(NEW_JOB, 'NG5 2AB');
    await lead(jobId, people.bea, { day: '2026-11-13', slot: 'pm' });
    expect(await inBusiness((scope) => handOnShutDay(scope, jobId, NOW))).toEqual({ kind: 'none' });
    expect(await holder(jobId)).toBe(people.bea);
  });

  it('is left for the date picker when nobody else is free that day', async () => {
    await strategy('full_days');
    const jobId = await jobAt(NEW_JOB, 'NG5 2AB');
    await lead(jobId, people.bea, { day: '2026-11-16', slot: 'pm' });
    await shut(people.bea, '2026-11-16');
    await shut(people.ann, '2026-11-16');
    expect(await inBusiness((scope) => handOnShutDay(scope, jobId, NOW))).toEqual({ kind: 'none' });
    expect(await holder(jobId)).toBe(people.bea);
  });
});

// Intent: HAO-876 plan card, the founder's week: the approved measures of the days worked, each with the jobs
// counted, read from payout statements, never estimated, under the strategy standing at the week's end.
describe('the allocation week', () => {
  const statement = (jobId: string, partyId: string, netPence: number) =>
    inBusiness(async (scope) => {
      const { entryId } = await postEntry(scope, {
        kind: 'contractor_payout_due',
        jobId,
        occurredAt: NOW,
        postings: [debit('subcontract_labour', netPence), credit('contractor_payable', netPence, partyId)],
        by: BY,
        idempotencyKey: `allocation-test:due:${jobId}`,
      });
      const id = randomUUID();
      await scope.tx.insert(schema.payouts).values({
        id,
        businessId: scope.businessId,
        jobId,
        contractorPartyId: partyId,
        statementNumber: Math.floor(Math.random() * 1_000_000) + 1,
        labourPence: netPence,
        materialsPence: 0,
        cisInScope: false,
        cisStatus: 'unverified',
        cisDeductionBps: 0,
        cisDeductionPence: 0,
        selfBilled: false,
        vatPence: 0,
        reverseCharge: false,
        reverseChargeVatPence: 0,
        netPence,
        vatRateBps: 2000,
        issuer: {} as never,
        subcontractor: {} as never,
        signedOffAt: NOW,
        dueEntryId: entryId,
      });
      await appendEvent(scope, {
        type: 'payout.approved',
        actor: BY,
        subjectId: id,
        payload: {
          jobId,
          contractorPartyId: partyId,
          labourPence: netPence,
          materialsPence: 0,
          cisDeductionPence: 0,
          vatPence: 0,
          netPence,
        },
        idempotencyKey: `allocation-test:payout:${id}`,
        occurredAt: NOW,
        jobId,
        partyId,
      });
    });

  // As the handset's progress command records it: the handyman is the actor, the event has no party.
  const tap = (jobId: string, partyId: string, step: 'on_my_way' | 'arrived' | 'complete', at: string) =>
    inBusiness((scope) =>
      appendEvent(scope, {
        type: 'job.progress_reported',
        actor: partyActor(partyId),
        subjectId: jobId,
        payload: { step },
        idempotencyKey: `allocation-test:tap:${jobId}:${partyId}:${step}:${at}`,
        occurredAt: new Date(at),
        jobId,
      }),
    );
  const paid = (jobId: string, receivedAt: string) =>
    inBusiness(async (scope) => {
      const invoice = await issueInvoice(scope, {
        jobId,
        lines: REPAIR_LINES,
        paymentOption: 'deposit_then_balance',
        by: BY,
      });
      await pay(scope, invoice.invoiceId, invoice.totalGrossPence, new Date(receivedAt));
    });

  // The week of Monday 7 June 2027 in London starts at 23:00 UTC on the Sunday: British Summer Time.
  const SUMMER = { start: new Date('2027-06-06T23:00:00Z'), end: new Date('2027-06-13T23:00:00Z') };

  it('reads worked days, one payout for a multi-day job, drive and payment lag over a summer week', async () => {
    await strategy('full_days');
    const multi = await jobAt(TEST_CENTRE, 'NG1 1AA');
    const second = await jobAt(TEST_CENTRE, 'NG1 1AB');
    const bea = await jobAt(SHERWOOD, 'NG5 1AC');
    const unpaid = await jobAt(TEST_CENTRE, 'NG1 1AD');
    const midnight = await jobAt(SHERWOOD, 'NG5 1AE');
    const after = await jobAt(TEST_CENTRE, 'NG1 1AF');
    // Two working days: 8 and 9 June.
    await lead(multi, people.ann, { day: '2027-06-08', slot: 'full_day', minutes: 600 });
    await lead(second, people.ann, { day: '2027-06-07', slot: 'pm' });
    await lead(bea, people.bea, { day: '2027-06-09', slot: 'am' });
    await lead(unpaid, people.ann, { day: '2027-06-10', slot: 'am' });
    await lead(midnight, people.bea, { day: '2027-06-07', slot: 'pm' });
    await lead(after, people.ann, { day: '2027-06-14', slot: 'am' });
    // Ann works the multi-day job on 8 and 9 June and a second job on 7 June.
    await tap(multi, people.ann, 'arrived', '2027-06-08T07:30:00Z');
    // The handset records one arrival for the assignment; the second day is read from the booking.
    await tap(multi, people.ann, 'complete', '2027-06-09T15:30:00Z');
    await tap(second, people.ann, 'arrived', '2027-06-07T12:30:00Z');
    // Bea leaves at 08:00 and arrives at 08:40 British time on 9 June.
    await tap(bea, people.bea, 'on_my_way', '2027-06-09T07:00:00Z');
    await tap(bea, people.bea, 'arrived', '2027-06-09T07:40:00Z');
    await tap(unpaid, people.ann, 'arrived', '2027-06-10T07:30:00Z');
    // 00:30 on Monday 7 June in London is 23:30 UTC on Sunday: inside the week.
    await tap(midnight, people.bea, 'arrived', '2027-06-06T23:30:00Z');
    // 00:30 on Monday 14 June in London is after the week ends.
    await tap(after, people.ann, 'arrived', '2027-06-13T23:30:00Z');
    await statement(multi, people.ann, 12_000);
    await statement(second, people.ann, 3_000);
    await statement(bea, people.bea, 5_000);
    await statement(midnight, people.bea, 2_000);
    await statement(after, people.ann, 1_000);
    await paid(second, '2027-06-07T12:00:00Z');
    await paid(bea, '2027-06-02T12:00:00Z');
    const week = await inBusiness((scope) => allocationWeek(scope, SUMMER, NOW));
    const by = (key: string) => week.measures.find((m) => m.key === key)!;
    expect(week.strategy).toBe('full_days');
    // The £120 job is shared over its two days, £60 each: Ann 7 June £30, Ann 8 June £60, Ann 9 June £60,
    // Bea 9 June £50, Bea 7 June £20; her unpaid 10 June is left out. Mean £44.
    expect(by('pay_per_handyman_day')).toMatchObject({ value: 4_400, unit: 'pence' });
    expect(by('pay_per_handyman_day').jobIds.sort()).toEqual([multi, second, bea, midnight].sort());
    expect(by('pay_per_handyman_day').note).toBe(
      '1 of 6 days have no measured pay (no payout statement yet, or a booked day with no recorded attendance).',
    );
    expect(by('full_days')).toMatchObject({ value: 0, unit: 'days' });
    // Lone small visits: Ann 7 June, Bea 9 June, Bea 7 June, Ann 10 June; the two-day job is no small visit.
    expect(by('small_lone_visits').value).toBe(4);
    expect(by('small_lone_visits').jobIds.sort()).toEqual([second, bea, midnight, unpaid].sort());
    // Ann has an unpaid day, so Bea (£70 over the week) is the only one ranked.
    expect(by('lowest_weekly_pay')).toMatchObject({ value: 7_000 });
    // Bea's on-my-way to arrived tap is a commute from home, not a trip between jobs: unavailable.
    expect(by('drive_minutes')).toMatchObject({ value: null, jobIds: [] });
    // Paid 7 June, first visit 7 June: 0 days. Paid 2 June, visit 9 June: 7 days.
    expect(by('days_to_first_date')).toMatchObject({ value: 3.5 });
    expect(by('days_to_first_date').jobIds.sort()).toEqual([second, bea].sort());
  });

  // Intent: HAO-1369 finding 10, "payee keying and payment-after-visit lag": a statement for someone else is not
  // the handyman's pay for the day, and a payment taken after the visit is no lead time to it.
  it('keeps a statement to the payee it was made for and leaves a payment after the visit out of the lag', async () => {
    const WEEK = { start: new Date('2027-08-01T23:00:00Z'), end: new Date('2027-08-08T23:00:00Z') };
    const job = await jobAt(TEST_CENTRE, 'NG1 1AG');
    await lead(job, people.ann, { day: '2027-08-03', slot: 'am' });
    await tap(job, people.ann, 'arrived', '2027-08-03T08:00:00Z');
    // Only Bea has a statement, for work Ann did: Ann's day has no payout.
    await statement(job, people.bea, 9_000);
    await paid(job, '2027-08-04T12:00:00Z');
    const week = await inBusiness((scope) => allocationWeek(scope, WEEK, NOW));
    const by = (key: string) => week.measures.find((m) => m.key === key)!;
    expect(by('pay_per_handyman_day')).toMatchObject({ value: null });
    expect(by('pay_per_handyman_day').note).toBe(
      '1 of 1 days have no measured pay (no payout statement yet, or a booked day with no recorded attendance).',
    );
    expect(by('days_to_first_date')).toMatchObject({ value: null, jobIds: [] });
  });

  // Intent: HAO-1369 measure-worked-days-and-payment-lag-from-records: a day with no tap is neither counted as worked
  // nor guessed, so a booked-for-three-days job seen only at arrival and completion has no measured pay;
  // and a payment received later on the arrival's own date is no lead time.
  it('leaves pay unmeasured for a job booked three days that was seen on two, and a same-day payment out of the lag', async () => {
    const WEEK = { start: new Date('2027-09-05T23:00:00Z'), end: new Date('2027-09-12T23:00:00Z') };
    const job = await jobAt(TEST_CENTRE, 'NG1 1AH');
    await lead(job, people.ann, { day: '2027-09-07', slot: 'full_day', minutes: 1_200 });
    await tap(job, people.ann, 'arrived', '2027-09-07T08:00:00Z');
    await tap(job, people.ann, 'complete', '2027-09-09T15:00:00Z');
    await statement(job, people.ann, 45_000);
    await paid(job, '2027-09-07T12:00:00Z');
    const week = await inBusiness((scope) => allocationWeek(scope, WEEK, NOW));
    const by = (key: string) => week.measures.find((m) => m.key === key)!;
    expect(by('pay_per_handyman_day')).toMatchObject({ value: null, jobIds: [] });
    expect(by('full_days')).toMatchObject({ value: null });
    expect(by('days_to_first_date')).toMatchObject({ value: null, jobIds: [] });
  });

  // Intent: HAO-1369 accepted-later-visits-stay-in-measured-pay: a later visit the customer accepted extra work
  // for is a worked day of the same payout, and it is expected: one never seen leaves the pay unmeasured.
  it('keeps an accepted later visit in the measured pay when it was seen, and not when it was missed', async () => {
    const WEEK = { start: new Date('2027-10-03T23:00:00Z'), end: new Date('2027-10-10T23:00:00Z') };
    const laterVisit = (jobId: string, day: string) =>
      inBusiness(async (scope) => {
        const id = randomUUID();
        const quote = await draftTestQuote(
          scope,
          jobId,
          [{ title: 'Fit a second shelf', category: 'carpentry', pricePence: 6_000 }],
          NOW,
        );
        await scope.tx.insert(schema.extraWork).values({
          id,
          businessId: scope.businessId,
          jobId,
          quoteVersionId: quote.versionId,
          lineKey: 'extra-1',
          status: 'accepted',
          minutes: 120,
          bookedMinutes: 60,
          acceptedBy: people.ann,
          visitDays: [day],
          visitSlot: 'am',
          visitMinutes: 120,
        });
        await appendEvent(scope, {
          type: 'extra.work_accepted',
          actor: BY,
          subjectId: id,
          payload: { quoteVersionId: randomUUID(), visit: { day, slot: 'am', minutes: 120 } },
          idempotencyKey: `allocation-test:later:${id}`,
          occurredAt: NOW,
          jobId,
        });
      });
    const seen = await jobAt(TEST_CENTRE, 'NG1 1AJ');
    await lead(seen, people.ann, { day: '2027-10-05', slot: 'am' });
    await laterVisit(seen, '2027-10-06');
    await tap(seen, people.ann, 'arrived', '2027-10-05T08:00:00Z');
    await tap(seen, people.ann, 'complete', '2027-10-06T10:00:00Z');
    await statement(seen, people.ann, 20_000);
    const week = await inBusiness((scope) => allocationWeek(scope, WEEK, NOW));
    expect(week.measures.find((m) => m.key === 'pay_per_handyman_day')).toMatchObject({ value: 10_000 });
    // The same job with the later visit's day never seen is not measured.
    const missed = await jobAt(TEST_CENTRE, 'NG1 1AK');
    await lead(missed, people.ann, { day: '2027-10-07', slot: 'am' });
    await laterVisit(missed, '2027-10-08');
    await tap(missed, people.ann, 'arrived', '2027-10-07T08:00:00Z');
    await statement(missed, people.ann, 20_000);
    const again = await inBusiness((scope) => allocationWeek(scope, WEEK, NOW));
    expect(again.measures.find((m) => m.key === 'pay_per_handyman_day')!.jobIds).not.toContain(missed);
  });

  it('names the strategy that stood at the end of the week and leaves an empty week null', async () => {
    const early = await inBusiness((scope) =>
      allocationWeek(
        scope,
        { start: new Date('2020-01-01T00:00:00Z'), end: new Date('2020-01-08T00:00:00Z') },
        NOW,
      ),
    );
    expect(early.strategy).toBe('as_built');
    for (const key of ['pay_per_handyman_day', 'days_to_first_date', 'lowest_weekly_pay'])
      expect(early.measures.find((m) => m.key === key)!.value).toBeNull();
    expect(early.measures.find((m) => m.key === 'pay_per_handyman_day')!.note).toBe(
      'No handyman day worked this week.',
    );
  });
});

// Intent: HAO-876 plan card, Priority and Pick your day: the strategy's order places the customer's choice among
// the days she was offered, never a day she did not choose, and an edit keeps whom a day was priced for.
describe('the strategy order for a booking at once', () => {
  const places = [
    { day: '2026-11-18', slot: 'pm' as const },
    { day: THURSDAY, slot: 'pm' as const },
  ];
  it('puts the day the packer prefers first under full_days and leaves the order as built when off', async () => {
    const jobId = await jobAt(NEW_JOB, 'NG5 2AB');
    await strategy('as_built');
    const off = await inBusiness((scope) => orderPlacesByStrategy(scope, jobId, places, NOW));
    expect(off.map((p) => p.day)).toEqual(['2026-11-18', THURSDAY]);
    await strategy('full_days');
    const on = await inBusiness((scope) => orderPlacesByStrategy(scope, jobId, places, NOW));
    // Bea already works Sherwood that Thursday, a few hundred metres away: the day filled first.
    expect(on.map((p) => p.day)).toEqual([THURSDAY, '2026-11-18']);
    expect(on).toHaveLength(2);
  });

  it('puts a half that cannot take the work after one that can, even on a day that scores better', async () => {
    const jobId = await jobAt(NEW_JOB, 'NG5 2AB');
    await strategy('full_days');
    // Nine hours fits no half; an hour fits Thursday's afternoon beside Bea's Sherwood job.
    const offered = [
      { day: THURSDAY, slot: 'am' as const, minutes: 540 },
      { day: THURSDAY, slot: 'pm' as const, minutes: 60 },
    ];
    const ordered = await inBusiness((scope) => orderPlacesByStrategy(scope, jobId, offered, NOW));
    expect(ordered.map((p) => p.slot)).toEqual(['pm', 'am']);
  });

  it('puts a place nobody can take after a later one a handyman can, under Soonest', async () => {
    const jobId = await jobAt(NEW_JOB, 'NG5 2AB');
    await strategy('soonest');
    const offered = [
      { day: THURSDAY, slot: 'am' as const, minutes: 540 },
      { day: '2026-11-18', slot: 'pm' as const, minutes: 60 },
    ];
    const ordered = await inBusiness((scope) => orderPlacesByStrategy(scope, jobId, offered, NOW));
    expect(ordered.map((p) => p.day)).toEqual(['2026-11-18', THURSDAY]);
  });

  // Intent: HAO-1369 exact-slot-ranking: a place is ranked only where the booking check itself would accept it, so
  // an evening nobody works, which claiming refuses, is last under Soonest however early its day.
  it('puts an evening the booking check refuses after a later place it accepts, under Soonest', async () => {
    const jobId = await jobAt(NEW_JOB, 'NG5 2AB');
    await strategy('soonest');
    const offered = [
      { day: THURSDAY, slot: 'evening' as const, minutes: 60 },
      { day: '2026-11-18', slot: 'pm' as const, minutes: 60 },
    ];
    const ordered = await inBusiness((scope) => orderPlacesByStrategy(scope, jobId, offered, NOW));
    expect(ordered.map((p) => p.slot)).toEqual(['pm', 'evening']);
  });

  it('keeps whom each offered day was priced for when a stored version is read back', () => {
    const stored = {
      tiers: [
        {
          tier: 'pick_a_day',
          days: [{ date: THURSDAY, routeReason: 'near', handyman: people.bea }],
        },
      ],
    };
    expect(flexDaysOf(stored)?.pick_a_day?.[0]).toMatchObject({ date: THURSDAY, handyman: people.bea });
  });
});

// Intent: HAO-876 plan card "price each day from its likely handyman": a booking is for the version and way
// the customer was sold, not whichever quote is newest or whichever tier names the date first.
// A Wednesday no other test books, so this test's holds leave the shared diaries as they were found.
const WEDNESDAY_AFTER = '2026-12-02';

describe('the handyman a sold day was priced for', () => {
  it('reads the way the customer was sold, never the first tier that names the date', async () => {
    const jobId = await jobAt(NEW_JOB, 'NG5 2AB');
    const day = '2026-12-01';
    const lines = [{ title: 'Hang a door', category: 'carpentry' as const, pricePence: 9_000 }];
    // The version the customer was sold: Relax and Pick a Day both offer the date, to different handymen.
    const sold = await inBusiness(async (scope) => {
      const first = await draftTestQuote(scope, jobId, lines, NOW);
      await setTestFlexOptions(scope, first.versionId, {
        tiers: [
          { tier: 'relax', pricedHandymen: { [day]: people.ann } },
          { tier: 'pick_a_day', pricedHandymen: { [day]: people.bea } },
        ],
      });
      return first.versionId;
    });
    const read = (opts?: { versionId?: string; tier?: string }) =>
      inBusiness((scope) => pricedForOf(scope, jobId, day, opts));
    // No way sold named: the first tier to name the date, Relax's, which is Ann's.
    expect(await read()).toBe(people.ann);
    expect(await read({ versionId: sold })).toBe(people.ann);
    // The way sold was Pick a Day: Bea's.
    expect(await read({ versionId: sold, tier: 'pick_a_day' })).toBe(people.bea);
  });

  // Intent: HAO-876 plan card, per-day price: a payment books the handyman the way sold priced the day
  // for, never the holder of a hold another way or checkout made.
  it('books that handyman at payment over the holder of the job-wide hold', async () => {
    await strategy('full_days');
    const jobId = await jobAt(NEW_JOB, 'NG5 2AB');
    const lines = [{ title: 'Hang a door', category: 'carpentry' as const, pricePence: 9_000 }];
    const versionId = await inBusiness(async (scope) => {
      const first = await draftTestQuote(scope, jobId, lines, NOW);
      await setTestFlexOptions(scope, first.versionId, {
        tiers: [
          { tier: 'relax', pricedHandymen: { [WEDNESDAY_AFTER]: people.bea } },
          { tier: 'pick_a_day', pricedHandymen: { [WEDNESDAY_AFTER]: people.ann } },
        ],
      });
      return first.versionId;
    });
    const until = new Date(NOW.getTime() + 60 * 60_000);
    const place = { jobId, day: WEDNESDAY_AFTER, slot: 'pm' as const, minutes: 60, earlyStartRequest: null };
    // Bea, whose diary the packer favours that day, holds it for another way.
    await inBusiness((scope) => holdClaimDay(scope, place, BY, until, NOW, false, people.bea));
    const holder = () => inBusiness(async (scope) => (await loadJobBooking(scope, jobId))?.contractorPartyId);
    expect(await holder()).toBe(people.bea);
    await inBusiness((scope) =>
      holdClaimDay(scope, { ...place, quoteVersionId: versionId, tier: 'pick_a_day' }, BY, until, NOW, true),
    );
    expect(await holder()).toBe(people.ann);
  });
});

// Intent: plan card "Let us pick": a flexible place nobody has picked is re-packed nightly, only while the packer is on.
describe('the nightly re-pack of a held flexible place', () => {
  const heldFlexible = async () => {
    const jobId = await jobAt(NEW_JOB, 'NG5 2AB');
    const claimId = randomUUID();
    // Held on a Wednesday nobody works nearby; Bea works Thursday 12 and Friday 13 at Sherwood.
    await inBusiness(async (scope) => {
      await scope.tx.insert(schema.jobClaims).values({
        id: claimId,
        businessId: scope.businessId,
        jobId,
        status: 'open',
        day: '2026-11-18',
        slot: 'am',
        minutes: 60,
        flexThrough: '2026-11-20',
        openedAt: NOW,
      });
      await appendEvent(scope, {
        type: 'job_claim.opened',
        actor: BY,
        subjectId: claimId,
        payload: { jobId, urgent: false, status: 'open' },
        idempotencyKey: `allocation-test:flex:${claimId}`,
      });
    });
    return { jobId, claimId };
  };
  const claimDay = async (claimId: string) =>
    inBusiness(async (scope) => {
      const [row] = await scope.tx
        .select({ day: schema.jobClaims.day, slot: schema.jobClaims.slot })
        .from(schema.jobClaims)
        .where(and(eq(schema.jobClaims.businessId, scope.businessId), eq(schema.jobClaims.id, claimId)));
      return row!;
    });

  it('moves nothing while allocation.strategy is as_built', async () => {
    const { claimId } = await heldFlexible();
    await strategy('as_built');
    expect(await inBusiness((scope) => repackHeldPlaces(scope, NOW))).toBe(0);
    expect(await claimDay(claimId)).toEqual({ day: '2026-11-18', slot: 'am' });
  });

  it('moves it to the first place the strategy ranks, and a second night finds it settled', async () => {
    const { claimId } = await heldFlexible();
    await strategy('soonest');
    // The place the as_built case above left held moves too: both are open and unpicked.
    expect(await inBusiness((scope) => repackHeldPlaces(scope, NOW))).toBe(2);
    // Soonest ranks the earliest open day in her window first: earlier than the held 18th.
    const moved = await claimDay(claimId);
    expect(moved.day < '2026-11-18').toBe(true);
    expect(await inBusiness((scope) => repackHeldPlaces(scope, NOW))).toBe(0);
    expect(await claimDay(claimId)).toEqual(moved);
  });

  it("lists a flexible claim's days to the picker in the strategy order", async () => {
    const { jobId } = await heldFlexible();
    await inBusiness((scope) =>
      draftTestQuote(scope, jobId, [{ title: 'Hang a door', category: 'carpentry', pricePence: 9_000 }], NOW),
    );
    const listed = async () => {
      const view = await inBusiness((scope) =>
        feedPicksOf(scope, { jobId }, { partyId: people.bea, plays: true }, NOW),
      );
      return view?.flexible?.days.map((d) => d.day) ?? [];
    };
    await strategy('as_built');
    const asBuilt = await listed();
    // As built the days follow the diary (beside her Sherwood job first), never plain date order; Soonest
    // lists them earliest first. Earlier tests in this file leave different diaries, so only that
    // relation is pinned.
    const ascending = [...asBuilt].sort();
    expect(asBuilt).not.toEqual(ascending);
    await strategy('soonest');
    const soonest = await listed();
    // The same days, the earliest first. Days an earlier test shut for everyone sort after the rest
    // (the no-fit rule has its own test), so the full list is not simply ascending.
    expect([...soonest].sort()).toEqual(ascending);
    expect(soonest[0]).toBe(ascending[0]);
  });
});

// Intent: plan card "price each day from its likely handyman": a day offered on the quote page is
// worked out for the handyman the packer would book, and says whom.
describe('the days a quote is priced for', () => {
  const days = async (tier: string) => {
    const jobId = await jobAt(NEW_JOB, 'NG5 2AB');
    return inBusiness((scope) =>
      suggestPackedTierDays(
        scope,
        { jobId, handyman: people.ann, place: { postcode: 'NG5 2AB', ...NEW_JOB }, tier, minutes: 60 },
        NOW,
        {},
      ),
    );
  };

  it("names no handyman for a day while as_built, which is the one handyman's days as before", async () => {
    await strategy('as_built');
    const tiers = (await inBusiness((scope) => loadFlexConfig(scope))).tiers;
    const offered = await days(tiers[0]!.tier);
    expect(offered.length).toBeGreaterThan(0);
    expect(offered.every((day) => (day as { handyman?: string }).handyman === undefined)).toBe(true);
  });

  it('names the handyman whose day it fills, once the packer is on', async () => {
    await strategy('full_days');
    const offered = (await days('pick_a_day')) as { date: string; handyman?: string }[];
    // Every day says whom it was priced for; Thursday's place beside Bea's Sherwood job is hers, the rest, with nobody working nearby, the nearest handyman's.
    expect(offered.every((day) => day.handyman === people.ann || day.handyman === people.bea)).toBe(true);
    expect(offered.filter((day) => day.handyman === people.bea).map((day) => day.date)).toContain(THURSDAY);
    expect(offered.some((day) => day.handyman === people.ann)).toBe(true);
  });
});

// Intent: HAO-876 plan card, per-day price: a quote routes at most the ten nearest eligible handymen.
// Last in this file: it adds handymen the other tests do not expect.
describe('the handymen a quote is routed for', () => {
  it('stops at the ten nearest, so a farther handyman already working nearby is not named', async () => {
    await strategy('full_days');
    for (let i = 0; i < 10; i++) {
      const partyId = await addTestHandyman(t.db, business, {
        skills: ['carpentry'],
        base: NEW_JOB,
        radiusMiles: 20,
        now: NOW,
        displayName: `Near ${i}`,
      });
      await inBusiness((scope) =>
        vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-11-01', by: BY }, NOW),
      );
    }
    const jobId = await jobAt(NEW_JOB, 'NG5 2AB');
    const offered = (await inBusiness((scope) =>
      suggestPackedTierDays(
        scope,
        {
          jobId,
          handyman: people.ann,
          place: { postcode: 'NG5 2AB', ...NEW_JOB },
          tier: 'pick_a_day',
          minutes: 60,
        },
        NOW,
        {},
      ),
    )) as { date: string; handyman?: string }[];
    expect(offered.length).toBeGreaterThan(0);
    // Bea, six miles out and working beside the job on Thursday, is the eleventh nearest or farther.
    expect(offered.some((day) => day.handyman === people.bea || day.handyman === people.ann)).toBe(false);
  });
});

// Intent: HAO-1369 finding 2, the desk's suggested dates "in the packer's order": Soonest lists them earliest first,
// where as built groups days beside the handyman's other work first.
describe("the desk's suggested dates", () => {
  it('list the earliest first under Soonest, and the grouped Thursday first as built', async () => {
    const jobId = await jobAt(NEW_JOB, 'NG5 2AB');
    // Bea holds the job, so only the order of her days differs between the two strategies.
    await lead(jobId, people.bea, null);
    const days = async () =>
      (await inBusiness((scope) => suggestedDates(scope, jobId, NOW))).map((date) => date.day);
    await strategy('as_built');
    const asBuilt = await days();
    await strategy('soonest');
    const soonest = await days();
    expect(soonest).toEqual([...soonest].sort());
    expect(asBuilt[0]).toBe(THURSDAY);
    expect(soonest[0]).not.toBe(THURSDAY);
  });
});

// Intent: HAO-1369 sold-hold-is-the-paid-claim's-own, through the production path of her page: each press of
// book is startInstantBooking, its checkout is attached to the claim, and payment is instantBookingPaid.
// No claim time is written by hand: the claim must own the hold it made when it was created.
describe("a sold hold on an instant booking when its holder's week has lapsed", () => {
  const lines = REPAIR_LINES;
  // Each lapse is its own confirmation, so its event key differs from the last test's.
  let lapses = 0;
  /** She presses book for the morning, then for the afternoon of the same day: the second press replaces the first's hold. */
  async function pressedTwice() {
    await strategy('as_built');
    const day = '2026-11-24';
    const jobId = await jobAt(NEW_JOB, 'NG5 2AB');
    const quote = await inBusiness((scope) =>
      draftTestQuote(scope, jobId, [{ title: 'Hang a door', category: 'carpentry', pricePence: 9_000 }], NOW),
    );
    await inBusiness((scope) => overrideInstantPrice(scope, { jobId, instant: true, by: BY }, NOW));
    const press = (at: Date, slot: 'am' | 'pm') =>
      inBusiness(async (scope) => {
        const { claimId } = await startInstantBooking(
          scope,
          { jobId, day, slot, by: BY, holdMinutes: 60, quoteVersionId: quote.versionId },
          at,
        );
        const { checkout } = await openCheckout(
          scope,
          {
            jobId,
            quoteVersionId: quote.versionId,
            lines,
            bookingId: null,
            paymentOption: 'pay_in_full',
            expiresAt: new Date(at.getTime() + 3_600_000),
            terms: paymentTermsOf(30, 5),
            by: BY,
          },
          at,
        );
        await attachClaimCheckout(scope, { claimId, checkoutId: checkout.id, by: BY }, at);
        return checkout.id;
      });
    const first = await press(NOW, 'am');
    const second = await press(new Date(NOW.getTime() + 1_000), 'pm');
    lapses += 1;
    const holds = (await holder(jobId))!;
    expect(holds).not.toBeNull();
    // The holder's usual days were last confirmed so long ago that, two minutes on, the week has lapsed.
    await inBusiness(async (scope) => {
      for (const dayOfWeek of [1, 2, 3, 4, 5])
        await setStandingDay(
          scope,
          { partyId: holds, dayOfWeek, startTime: '08:00', endTime: '17:00', isActive: true, by: BY },
          new Date(NOW.getTime() - 14 * 86_400_000 + 60_000 + lapses * 1_000),
        );
    });
    return { jobId, first, second, holds, at: new Date(NOW.getTime() + 120_000) };
  }
  const pays = (jobId: string, checkoutId: string, at: Date) =>
    inBusiness((scope) => instantBookingPaid(scope, { jobId, checkoutId }, at));

  it('stays with the checkout of the press that made it', async () => {
    const { jobId, second, holds, at } = await pressedTwice();
    expect(await pays(jobId, second, at)).toMatchObject({ dated: true });
    expect(await holder(jobId)).toBe(holds);
  });

  it('is not kept for the earlier press paid after the later one replaced it', async () => {
    const { jobId, first, holds, at } = await pressedTwice();
    await pays(jobId, first, at);
    expect(await holder(jobId)).not.toBe(holds);
  });
});

// Intent: HAO-1369 paid-hold-lifecycle: a paid hold that moved to another place is still the claim's own,
// so when the flexible deadline comes with every diary week lapsed it books the holder and is not undated.
describe('a paid flexible hold that moved before its deadline', () => {
  it('keeps its sold days and its booking when the weeks have lapsed by then', async () => {
    await strategy('as_built');
    const jobId = await jobAt(NEW_JOB, 'NG5 2AB');
    const quote = await inBusiness((scope) =>
      draftTestQuote(scope, jobId, [{ title: 'Hang a door', category: 'carpentry', pricePence: 9_000 }], NOW),
    );
    await inBusiness((scope) => overrideInstantPrice(scope, { jobId, instant: true, by: BY }, NOW));
    const claimOf = async () =>
      (await t.db.select().from(schema.jobClaims).where(eq(schema.jobClaims.jobId, jobId))).find(
        (row) => row.status === 'open',
      )!;
    await inBusiness(async (scope) => {
      const { claimId } = await startInstantBooking(
        scope,
        { jobId, flexible: { notDays: [] }, by: BY, holdMinutes: 60, quoteVersionId: quote.versionId },
        NOW,
      );
      const { checkout } = await openCheckout(
        scope,
        {
          jobId,
          quoteVersionId: quote.versionId,
          lines: REPAIR_LINES,
          bookingId: null,
          paymentOption: 'pay_in_full',
          expiresAt: new Date(NOW.getTime() + 3_600_000),
          terms: paymentTermsOf(30, 5),
          by: BY,
        },
        NOW,
      );
      await attachClaimCheckout(scope, { claimId, checkoutId: checkout.id, by: BY }, NOW);
      expect(await instantBookingPaid(scope, { jobId, checkoutId: checkout.id }, NOW)).toMatchObject({
        claimId,
      });
    });
    const before = await claimOf();
    const firstHold = (await inBusiness((scope) => loadJobBooking(scope, jobId)))!;
    // The holder shuts the held day: the hold moves to another place, a new booking.
    await shut(firstHold.contractorPartyId, before.day);
    expect(await inBusiness((scope) => rehomeClaimHold(scope, jobId, NOW))).toBe('moved');
    const moved = await claimOf();
    const movedHold = (await inBusiness((scope) => loadJobBooking(scope, jobId)))!;
    expect(movedHold.id).not.toBe(firstHold.id);
    expect(moved.holdBookingId).toBe(movedHold.id);
    // By its deadline every week has lapsed: only the sold days keep the place.
    for (const partyId of [people.ann, people.bea])
      await inBusiness(async (scope) => {
        for (const dayOfWeek of [1, 2, 3, 4, 5])
          await setStandingDay(
            scope,
            { partyId, dayOfWeek, startTime: '08:00', endTime: '17:00', isActive: true, by: BY },
            new Date(NOW.getTime() - 14 * 86_400_000 + 60_000 + 3_000),
          );
      });
    const due = new Date(Date.parse(`${moved.day}T09:00:00Z`) - 3 * 86_400_000);
    expect(await inBusiness((scope) => bookUnpickedFlexible(scope, moved.id, due))).toBe('booked');
    expect((await inBusiness((scope) => loadJobBooking(scope, jobId)))?.id).toBe(movedHold.id);
  });
});

// Intent: HAO-1369 legacy-claims-never-inherit-a-hold: an instant payment in flight when this change ships has no
// recorded hold. The upgrade's data statements must give it none: it keeps the place the job holds now, whatever
// booking its checkout once named, and a late payment takes no sold-day credit from the newer hold.
describe('an old instant claim with no recorded hold after the upgrade', () => {
  it('takes no hold, and no sold-day credit from the newer hold, when it is paid late', async () => {
    await strategy('as_built');
    const day = '2026-11-25';
    const jobId = await jobAt(NEW_JOB, 'NG5 2AB', 240);
    const quote = await inBusiness((scope) =>
      draftTestQuote(scope, jobId, [{ title: 'Hang a door', category: 'carpentry', pricePence: 9_000 }], NOW),
    );
    const hold = (slot: 'am' | 'pm') =>
      inBusiness((scope) =>
        holdSlot(scope, { jobId, contractorPartyId: people.bea, day, slot, minutes: 240, by: BY }, NOW),
      );
    // The checkout was opened on the morning hold; a later recovery replaced it with the afternoon's.
    const named = await hold('am');
    const current = await hold('pm');
    expect(current.bookingId).not.toBe(named.bookingId);
    const checkoutId = randomUUID();
    const claimId = randomUUID();
    await inBusiness(async (scope) => {
      await scope.tx.insert(schema.checkouts).values({
        id: checkoutId,
        businessId: scope.businessId,
        jobId,
        quoteVersionId: quote.versionId,
        bookingId: named.bookingId,
        status: 'superseded',
        closedAt: NOW,
        paymentOption: 'pay_in_full',
        lines: [],
        terms: { depositMaterialsBps: 10_000, depositLabourBps: 5_000, payInFullDiscountBps: 0 },
        amountPence: 9_000,
        expiresAt: new Date(NOW.getTime() + 3_600_000),
      });
      await appendEvent(scope, {
        type: 'checkout.opened',
        actor: BY,
        subjectId: checkoutId,
        payload: {
          quoteVersionId: quote.versionId,
          bookingId: named.bookingId,
          paymentOption: 'pay_in_full',
          amountPence: 9_000,
        },
        idempotencyKey: `allocation-test:legacy-checkout:${checkoutId}`,
        jobId,
      });
      await scope.tx.insert(schema.jobClaims).values({
        id: claimId,
        businessId: scope.businessId,
        jobId,
        status: 'open',
        day,
        slot: 'pm',
        minutes: 240,
        checkoutId,
        openedAt: NOW,
      });
      await appendEvent(scope, {
        type: 'job_claim.opened',
        actor: BY,
        subjectId: claimId,
        payload: { jobId, urgent: false, status: 'open' },
        idempotencyKey: `allocation-test:legacy-claim:${claimId}`,
      });
    });
    // The upgrade's data statements, as the migration file has them.
    const upgrade = readFileSync(
      new URL('../../db/migrations/0193_claim_sold_tier_and_hold.sql', import.meta.url),
      'utf8',
    )
      .split('--> statement-breakpoint')
      .map((statement) => statement.trim())
      .filter((statement) => /^UPDATE\b/i.test(statement.replace(/^(--.*\n)+/, '')));
    await t.admin('set session_replication_role = replica');
    for (const statement of upgrade) await t.admin(statement);
    await t.admin('set session_replication_role = origin');
    const [row] = await t.db.select().from(schema.jobClaims).where(eq(schema.jobClaims.id, claimId));
    expect(row!.holdBookingId).toBeNull();
    // The week has lapsed by the time the late payment arrives.
    await inBusiness(async (scope) => {
      for (const dayOfWeek of [1, 2, 3, 4, 5])
        await setStandingDay(
          scope,
          { partyId: people.bea, dayOfWeek, startTime: '08:00', endTime: '17:00', isActive: true, by: BY },
          new Date(NOW.getTime() - 14 * 86_400_000 + 60_000 + 5_000),
        );
    });
    const later = new Date(NOW.getTime() + 120_000);
    const kept = await inBusiness((scope) =>
      holdClaimDay(
        scope,
        {
          jobId,
          day,
          slot: 'pm',
          minutes: 240,
          earlyStartRequest: null,
          checkoutId,
          holdBookingId: row!.holdBookingId,
        },
        BY,
        new Date(later.getTime() + 3_600_000),
        later,
        true,
        people.bea,
      ),
    );
    expect(kept).toBeNull();
  });
});

// Intent: HAO-1822 part 3, the brief's rule that a place the placer's fit rejects is never held: the
// capacity check alone must not book what the timeline refused (here a drive past the limit from the
// booked Sherwood morning), and switching the packer off is the way back to the capacity check.
describe('a place the placer rejects', () => {
  const CITY: LatLng = { latitude: 52.953, longitude: -1.149 };
  const maxDrive = (minutes: number) =>
    inBusiness((scope) => writeSetting(scope, { key: 'routing.max_drive_minutes', value: minutes, by: BY }));

  it('is held as built, and is not held once the packer is on, though the diary has the room', async () => {
    await maxDrive(5);
    try {
      await strategy('as_built');
      const built = await jobAt(CITY, 'NG1 5AW');
      expect(await hold(built, people.bea)).not.toBeNull();
      await strategy('full_days');
      const refused = await jobAt(CITY, 'NG1 5AW');
      expect(await hold(refused, people.bea)).toBeNull();
    } finally {
      await maxDrive(25);
      await strategy('as_built');
    }
  });
});
