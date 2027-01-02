/**
 * Intent (HAO-1908 part lets-pick-top-up, the approved plan; HAO-876 Part 2): a Let us pick visit the handyman
 * stands alone on is granted the pay floor through agreed pay, whichever way its day was confirmed; the grant
 * follows the handyman who holds the day, stays when another job joins it, and is refused and shown to Ben when
 * the price cannot carry it. Each case plays the real booking writers, drains the queued rechecks, and reads
 * live agreed pay.
 */
import { randomUUID } from 'node:crypto';
import { systemActor, type PricedLine } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  liveAgreedPayOf,
  openCheckout,
  paymentTermsOf,
  pricedLine,
  reconcileAgreedPay,
  recordPaymentRequested,
  settleCheckout,
} from '@handy-os/money';
import { confirmBooking, holdSlot, loadJobBooking, transferBooking, type LatLng } from '@handy-os/scheduling';
import {
  acceptOfferedQuote,
  approveOrEditQuote,
  overrideInstantPrice,
  setLoneVisitSetting,
} from '@handy-os/quoting';
import { draftTestQuote } from '@handy-os/quoting/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { holdingExceptions, raisePaidWithoutDate } from '@handy-os/desk';
import { recheckLonePay } from './lone-pay';
import { paidDayPicker, pickPaidDay } from './paid-day';
import { placeVisit } from './operator-placement';
import {
  attachClaimCheckout,
  bookUnpickedFlexible,
  instantBookingPaid,
  startInstantBooking,
  vetHandyman,
} from './picks';
import { setAllocationSetting } from './settings';
import { addTestHandyman, addTestJob, milesNorth, TEST_CENTRE } from './testing';
import { assignLead, releaseLead } from './assignments';

/** Monday 9 November 2026, 09:00 in the UK (GMT). */
const NOW = new Date('2026-11-09T09:00:00Z');
const BY = systemActor('lone-pay-test');
const NEW_JOB: LatLng = { latitude: 52.99, longitude: -1.14 };
/** The floor: above the £300 job's own pay, and low enough that the price still carries the difference. */
const FLOOR = 13_000;

let t: TestDatabase;
let business: SeededBusiness;
const inBusiness = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, business, work);
const people = { ann: '', bea: '' };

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
}, 300_000);
afterAll(() => t?.close());

// Each case needs a diary with nobody else booked on its day.
beforeEach(async () => {
  await t.admin('set session_replication_role = replica');
  await t.admin(
    "update bookings set status = 'released', confirmed_at = null, move_kind = null, move_reason = null, move_requested_at = null, move_requested_by = null, released_at = now(), released_reason = 'replaced' where status = 'confirmed'",
  );
  await t.admin("delete from queue.jobs where type = 'lone_pay.recheck'");
  await t.admin('set session_replication_role = origin');
});

const switchOn = (on = true, floorPence = FLOOR) =>
  inBusiness(async (scope) => {
    // The charge reads only with the packer on.
    await setAllocationSetting(scope, 'allocation.strategy', 'full_days', BY);
    await setLoneVisitSetting(scope, 'routing.lone_visit_charge', on, BY);
    await setLoneVisitSetting(scope, 'routing.lone_visit_floor_pence', floorPence, BY);
  });

/** The rechecks the booking events queued, run as the worker runs them; what is queued is what ran. */
async function drain(): Promise<string[]> {
  const queued = await t.admin<{ id: string; payload: { jobId: string }; dedupe_key: string }>(
    "select id, payload, dedupe_key from queue.jobs where type = 'lone_pay.recheck' and status = 'pending' order by created_at",
  );
  // HAO-1908: the four booking events are the only trigger, so no recheck is queued under any other key.
  expect(queued.filter((job) => !job.dedupe_key.startsWith('lone_pay.recheck:booking.'))).toEqual([]);
  const outcomes: string[] = [];
  for (const job of queued) {
    outcomes.push(await inBusiness((scope) => recheckLonePay(scope, { jobId: job.payload.jobId, now: NOW })));
    await t.admin("update queue.jobs set status = 'done' where id = $1", [job.id]);
  }
  return outcomes;
}
const queuedRechecks = async () =>
  (await t.admin("select 1 from queue.jobs where type = 'lone_pay.recheck'")).length;
const live = (jobId: string) => inBusiness((scope) => liveAgreedPayOf(scope, jobId));

async function jobAt(): Promise<string> {
  return addTestJob(t.db, business, {
    customerPartyId: business.parties.customer,
    skills: ['carpentry'],
    minutes: 60,
    location: NEW_JOB,
    postcode: 'NG5 2AB',
  });
}

/** A Let us pick sale paid for: the claim holds a place until its deadline books it. */
async function paidLetsPick(deskLead?: string, flexible = true, pricePence = 30_000) {
  const jobId = await jobAt();
  const quote = await inBusiness((scope) =>
    draftTestQuote(scope, jobId, [{ title: 'Hang a door', category: 'carpentry', pricePence }], NOW),
  );
  await inBusiness((scope) => overrideInstantPrice(scope, { jobId, instant: true, by: BY }, NOW));
  const lines: PricedLine[] = quote.amountsPence.map((gross) =>
    pricedLine('general_repairs', 'labour', gross),
  );
  await inBusiness(async (scope) => {
    const { claimId } = await startInstantBooking(
      scope,
      {
        jobId,
        ...(flexible ? { flexible: { notDays: [] } } : { day: '2026-11-12', slot: 'pm' as const }),
        by: BY,
        holdMinutes: 60,
        quoteVersionId: quote.versionId,
      },
      NOW,
    );
    const { checkout } = await openCheckout(
      scope,
      {
        jobId,
        quoteVersionId: quote.versionId,
        lines,
        bookingId: null,
        paymentOption: 'pay_in_full',
        expiresAt: new Date(NOW.getTime() + 3_600_000),
        terms: paymentTermsOf(30, 5),
        by: BY,
      },
      NOW,
    );
    await attachClaimCheckout(scope, { claimId, checkoutId: checkout.id, by: BY }, NOW);
    const providerReference = `lone_${checkout.id}`;
    await recordPaymentRequested(scope, {
      checkoutId: checkout.id,
      provider: 'fake',
      providerReference,
      payUrl: 'https://pay.example.invalid/p',
      by: BY,
    });
    await settleCheckout(scope, {
      provider: 'fake',
      providerReference,
      amountPence: checkout.amountPence,
      receivedAt: NOW,
      by: BY,
    });
    // A desk lead placed while the customer paid: payment confirms the day through her.
    if (deskLead) await assignLead(scope, { jobId, contractorPartyId: deskLead, by: BY }, NOW);
    await instantBookingPaid(scope, { jobId, checkoutId: checkout.id }, NOW);
  });
  const [claim] = (
    await t.db.select().from(schema.jobClaims).where(eq(schema.jobClaims.jobId, jobId))
  ).filter((row) => row.status === 'open' || row.status === 'awaiting_payment' || row.flexThrough);
  return { jobId, claim: claim!, versionId: quote.versionId };
}

/** A paid job is accepted: payment moves the stage, which this fixture's direct checkout settle does not. */
async function markAccepted(jobId: string) {
  await t.admin('set session_replication_role = replica');
  await t.admin("update jobs set stage = 'accepted' where id = $1", [jobId]);
  await t.admin('set session_replication_role = origin');
}

const bookAtDeadline = async (claim: { id: string; day: string }) => {
  const due = new Date(Date.parse(`${claim.day}T09:00:00Z`) - 3 * 86_400_000);
  expect(await inBusiness((scope) => bookUnpickedFlexible(scope, claim.id, due))).toBe('booked');
};

// HAO-1908 acceptance 1: confirmed alone at the deadline, the lead's total equals the floor.
describe('a Let us pick visit confirmed alone at its deadline', () => {
  it('pays the lead the floor, and leaves the customer’s settled price as it was with the switch off', async () => {
    await switchOn();
    const { jobId, claim } = await paidLetsPick();
    const settled = async (id: string) =>
      (
        await t.admin<{ amount_pence: number }>('select amount_pence from checkouts where job_id = $1', [id])
      )[0]!.amount_pence;
    await bookAtDeadline(claim);
    expect(await drain()).toEqual(['granted']);
    const row = (await live(jobId))!;
    expect(row.totalPence).toBe(FLOOR);
    expect(row.floorPence).toBe(FLOOR);
    expect(row.labourPence + row.giftPence + row.topUpPence).toBe(FLOOR);
    const priceOn = await settled(jobId);

    // The same sale through its own checkout and deadline with the switch off: the customer paid the same.
    await switchOn(false);
    const off = await paidLetsPick();
    await bookAtDeadline(off.claim);
    expect(await drain()).toEqual([]);
    expect(await settled(off.jobId)).toBe(priceOn);
  });
});

// HAO-1908 acceptance 8: with the switch off no recheck is queued and no pay is written.
describe('with routing.lone_visit_charge off', () => {
  it('queues no recheck and leaves agreed pay as agreed', async () => {
    await switchOn(false);
    const { jobId, claim } = await paidLetsPick();
    await bookAtDeadline(claim);
    expect(await queuedRechecks()).toBe(0);
    const row = (await live(jobId))!;
    expect(row.floorPence).toBe(0);
    expect(row.topUpPence).toBe(0);
    expect(row.totalPence).toBe(row.labourPence + row.routeBandPence + row.giftPence);
  });
});

// HAO-1908 review: sign-off backfills a lead's missing row before it checks the grant, so the payout it then
// stores is the final agreement, never base pay waiting for a later worker pass.
describe('a lead who has no agreed pay row yet', () => {
  it('is granted the floor once his row is backfilled, and not before', async () => {
    await switchOn(false);
    const { jobId, claim } = await paidLetsPick();
    await bookAtDeadline(claim);
    await t.admin('set session_replication_role = replica');
    await t.admin('delete from agreed_pay where job_id = $1', [jobId]);
    await t.admin('set session_replication_role = origin');
    await switchOn();
    expect(await inBusiness((scope) => recheckLonePay(scope, { jobId, now: NOW }))).toBe('no_lead');

    const brought = await inBusiness((scope) => reconcileAgreedPay(scope, { jobId, by: BY, at: NOW }));
    expect(brought?.written).toBe(true);
    expect(await inBusiness((scope) => recheckLonePay(scope, { jobId, now: NOW }))).toBe('granted');
    expect((await live(jobId))!.totalPence).toBe(FLOOR);
  });
});

// HAO-1908 acceptance 3: the desk placed the lead before payment; payment confirms the day through her.
describe('a lead the desk placed before the customer paid', () => {
  it('is granted the floor once the day is confirmed', async () => {
    await switchOn();
    const { jobId } = await paidLetsPick(people.ann);
    expect((await inBusiness((scope) => loadJobBooking(scope, jobId)))?.contractorPartyId).toBe(people.ann);
    expect(await drain()).toContain('granted');
    expect((await live(jobId))!.totalPence).toBe(FLOOR);
  });
});

// HAO-1908 acceptance 4 and 5.
describe('a granted visit', () => {
  it('goes to the handyman Ben moves it to, whose empty day is the new lead’s floor, and the released row stays as it was', async () => {
    await switchOn();
    const { jobId, claim } = await paidLetsPick();
    await bookAtDeadline(claim);
    await drain();
    const first = (await live(jobId))!;
    expect(first.totalPence).toBe(FLOOR);
    const booking = (await inBusiness((scope) => loadJobBooking(scope, jobId)))!;
    const oldRows = () =>
      t.admin(
        'select id, revision, floor_pence, labour_pence from agreed_pay where assignment_id = $1 order by revision',
        [first.assignmentId],
      );
    const rowsBefore = await oldRows();
    await inBusiness(async (scope) => {
      await releaseLead(scope, jobId, BY, NOW, 'reassigned');
      await assignLead(scope, { jobId, contractorPartyId: people.bea, by: BY }, NOW, { tellCustomer: false });
      await transferBooking(scope, { bookingId: booking.id, toContractorPartyId: people.bea, by: BY }, NOW);
    });
    await drain();
    const next = (await live(jobId))!;
    expect(next.contractorPartyId).toBe(people.bea);
    expect(next.assignmentId).not.toBe(first.assignmentId);
    expect(next.totalPence).toBe(FLOOR);
    const [released] = await t.admin<{ floor_pence: number; labour_pence: number; released_at: Date | null }>(
      `select a.floor_pence, a.labour_pence, s.released_at from agreed_pay a join assignments s on s.id = a.assignment_id where a.id = $1`,
      [first.id],
    );
    expect(released).toMatchObject({ floor_pence: FLOOR, labour_pence: first.labourPence });
    expect(released!.released_at).not.toBeNull();
    // The old agreement is the row captured before the move, never rewritten, and the live one is the new lead's.
    expect(next.id).not.toBe(first.id);
    const [before] = await t.admin<{ route_band_pence: number; gift_pence: number; revision: number }>(
      'select route_band_pence, gift_pence, revision from agreed_pay where id = $1',
      [first.id],
    );
    expect(before).toEqual({
      route_band_pence: first.routeBandPence,
      gift_pence: first.giftPence,
      revision: first.revision,
    });
    expect(await oldRows()).toEqual(rowsBefore);
  });

  it('keeps its floor when another job joins the day', async () => {
    await switchOn();
    const { jobId, claim } = await paidLetsPick();
    await bookAtDeadline(claim);
    await drain();
    const booking = (await inBusiness((scope) => loadJobBooking(scope, jobId)))!;
    const other = await jobAt();
    await inBusiness(async (scope) => {
      const assignmentId = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id: assignmentId,
        businessId: scope.businessId,
        jobId: other,
        contractorPartyId: booking.contractorPartyId,
        offerId: null,
        role: 'lead',
        assignedAt: NOW,
      });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: BY,
        subjectId: assignmentId,
        payload: { jobId: other, contractorPartyId: booking.contractorPartyId, role: 'lead' },
        idempotencyKey: `lone-pay-test:assignment:${assignmentId}`,
        jobId: other,
        partyId: booking.contractorPartyId,
      });
      const held = await holdSlot(
        scope,
        {
          jobId: other,
          contractorPartyId: booking.contractorPartyId,
          day: claim.day,
          slot: 'pm',
          minutes: 60,
          by: BY,
        },
        NOW,
      );
      await confirmBooking(scope, { bookingId: held.bookingId, by: BY }, NOW);
    });
    await drain();
    // The joining visit is confirmed for the same handyman on the same day before the original job is read.
    const joined = await inBusiness((scope) => loadJobBooking(scope, other));
    expect(joined).toMatchObject({ status: 'confirmed', contractorPartyId: booking.contractorPartyId });
    expect(joined!.days).toEqual(booking.days);
    // A later recheck of the original granted assignment, with the day now shared, leaves the grant as it is.
    expect(await inBusiness((scope) => recheckLonePay(scope, { jobId, now: NOW }))).toBe('kept');
    const row = (await live(jobId))!;
    expect(row.floorPence).toBe(FLOOR);
    expect(row.totalPence).toBe(FLOOR);
  });

  // HAO-1908 acceptance 6: extra work accepted on a settled job that earned its floor lowers the top-up.
  it('pays less top-up once the customer accepts extra work, and keeps the floor', async () => {
    await switchOn();
    const { jobId, claim, versionId } = await paidLetsPick();
    await bookAtDeadline(claim);
    await drain();
    const first = (await live(jobId))!;
    expect(first.topUpPence).toBeGreaterThan(0);
    const offered = await approveOrEditQuote(t.db, business, {
      versionId,
      byPartyId: first.contractorPartyId,
      kind: 'extra_work',
      edit: {
        lines: [
          {
            lineKey: 'extra-1',
            add: { title: 'Board over the hole', category: 'general_fixing', minutes: 30 },
          },
        ],
      },
    });
    await acceptOfferedQuote(t.db, business, {
      versionId: offered.versionId,
      byPartyId: business.parties.customer,
    });
    const after = (await live(jobId))!;
    expect(after.assignmentId).toBe(first.assignmentId);
    expect(after.floorPence).toBe(FLOOR);
    expect(after.labourPence).toBeGreaterThan(first.labourPence);
    expect(after.topUpPence).toBeLessThan(first.topUpPence);
    // The floor less the labour and gift the row now pays, never below nothing.
    expect(after.topUpPence).toBe(Math.max(0, FLOOR - after.labourPence - after.giftPence));
  });

  it('is not granted to a visit that shares its day when it is confirmed', async () => {
    await switchOn();
    const { jobId, claim } = await paidLetsPick();
    const holder = (await inBusiness((scope) => loadJobBooking(scope, jobId)))!.contractorPartyId;
    const other = await jobAt();
    await inBusiness(async (scope) => {
      const assignmentId = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id: assignmentId,
        businessId: scope.businessId,
        jobId: other,
        contractorPartyId: holder,
        offerId: null,
        role: 'lead',
        assignedAt: NOW,
      });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: BY,
        subjectId: assignmentId,
        payload: { jobId: other, contractorPartyId: holder, role: 'lead' },
        idempotencyKey: `lone-pay-test:assignment:${assignmentId}`,
        jobId: other,
        partyId: holder,
      });
      const held = await holdSlot(
        scope,
        { jobId: other, contractorPartyId: holder, day: claim.day, slot: 'am', minutes: 60, by: BY },
        NOW,
      );
      await confirmBooking(scope, { bookingId: held.bookingId, by: BY }, NOW);
    });
    await bookAtDeadline(claim);
    expect(await drain()).toContain('not_alone');
    expect((await live(jobId))?.floorPence ?? 0).toBe(0);
  });
});

// HAO-1908 acceptance 2: a paid sale with no date, its lead already assigned, booked by the customer on the
// paid-day route. The day she picks goes on a copy of the sold claim, so the sale still reads as Let us pick.
describe('a paid Let us pick sale the customer dates on the paid-day route', () => {
  it('pays the lead the floor, on a dated claim that is not the sold one', async () => {
    await switchOn();
    const { jobId, claim } = await paidLetsPick();
    await markAccepted(jobId);
    await t.admin('set session_replication_role = replica');
    await t.admin("update job_claims set status = 'cancelled', closed_at = now() where id = $1", [claim.id]);
    await t.admin('set session_replication_role = origin');
    await inBusiness(async (scope) => {
      await raisePaidWithoutDate(scope, { jobId, by: BY, at: NOW });
      await assignLead(scope, { jobId, contractorPartyId: people.ann, by: BY }, NOW);
    });
    await drain();
    const offered = await inBusiness((scope) => paidDayPicker(scope, jobId, NOW));
    const first = offered!.dates.find((date) => date.slots.includes('am'))!;
    await inBusiness((scope) => pickPaidDay(scope, { jobId, day: first.day, slot: 'am', by: BY }, NOW));
    const claims = await t.admin<{ id: string; flex_through: string | null }>(
      'select id, flex_through from job_claims where job_id = $1 order by created_at',
      [jobId],
    );
    expect(claims.filter((row) => row.flex_through !== null).map((row) => row.id)).toEqual([claim.id]);
    expect(claims.length).toBeGreaterThan(1);
    expect(await drain()).toContain('granted');
    expect((await live(jobId))!.totalPence).toBe(FLOOR);
  });
});

// The desk placing the visit itself must leave the sale as it was sold, which the recheck reads.
describe('a paid Let us pick visit the desk places', () => {
  it('keeps the sold claim and pays the lead it places the floor', async () => {
    await switchOn();
    const { jobId, claim } = await paidLetsPick();
    await markAccepted(jobId);
    await inBusiness((scope) =>
      placeVisit(
        scope,
        { jobId, contractorPartyId: people.bea, day: '2026-11-16', by: BY, tellCustomer: false },
        NOW,
      ),
    );
    const [sold] = await t.admin<{ flex_through: string | null }>(
      'select flex_through from job_claims where id = $1',
      [claim.id],
    );
    expect(sold!.flex_through).not.toBeNull();
    expect(await drain()).toContain('granted');
    const row = (await live(jobId))!;
    expect(row.contractorPartyId).toBe(people.bea);
    expect(row.totalPence).toBe(FLOOR);
  });
});

// A floor the work already pays is stored all the same: nothing is topped up today, and no margin is checked.
describe('a floor the work already pays', () => {
  it('is stored with no top-up, so scope taken off later is topped up', async () => {
    await switchOn(true, 1_000);
    const { jobId, claim } = await paidLetsPick();
    await bookAtDeadline(claim);
    expect((await drain()).filter((outcome) => outcome !== 'kept')).toEqual(['granted']);
    const row = (await live(jobId))!;
    expect(row.floorPence).toBe(1_000);
    expect(row.topUpPence).toBe(0);
  });
});

// HAO-1908 acceptance 7: a refusal follows the captain's small_lets_pick answer (price_in) and is never silent.
describe('a floor the price cannot carry', () => {
  it('leaves the pay as agreed and shows Ben a lone_top_up_refused card', async () => {
    await switchOn(true, 50_000);
    const { jobId, claim } = await paidLetsPick();
    await bookAtDeadline(claim);
    expect(new Set(await drain())).toEqual(new Set(['refused']));
    const row = (await live(jobId))!;
    expect(row.floorPence).toBe(0);
    expect(row.totalPence).toBe(row.labourPence + row.routeBandPence + row.giftPence);
    const cards = await t.admin<{ reason: string; context: { expectedPence: number } }>(
      "select reason, context from exceptions where job_id = $1 and kind = 'anomaly'",
      [jobId],
    );
    expect(cards).toEqual([
      { reason: 'lone_top_up_refused', context: expect.objectContaining({ expectedPence: 50_000 }) },
    ]);
    // The pay stands as agreed: the card is Ben's to read and holds neither completion nor the invoice.
    expect(await inBusiness((scope) => holdingExceptions(scope, jobId))).toBe(0);
  });

  it('clears its card when a later recheck grants the floor', async () => {
    await switchOn(true, 50_000);
    const { jobId, claim } = await paidLetsPick();
    await bookAtDeadline(claim);
    await drain();
    await switchOn(true, FLOOR);
    expect(await inBusiness((scope) => recheckLonePay(scope, { jobId, now: NOW }))).toBe('granted');
    const open = await t.admin(
      "select 1 from exceptions where job_id = $1 and kind = 'anomaly' and resolved_at is null",
      [jobId],
    );
    expect(open).toEqual([]);
  });
});

// HAO-1908: the sale must be Let us pick, read from the settled checkout's own sold claim.
describe('a Pick a Day visit alone on its day', () => {
  it('is never granted the floor', async () => {
    await switchOn();
    const { jobId } = await paidLetsPick(undefined, false);
    expect(await drain()).toContain('not_lets_pick');
    expect((await live(jobId))?.floorPence ?? 0).toBe(0);
  });
});
