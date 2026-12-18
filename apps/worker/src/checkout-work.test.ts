/**
 * The checkout's queued work, run as the worker runs it: a checkout whose price lock lapses is
 * closed on the queue's clock, and a closed checkout's payment is withdrawn at the provider, so the
 * customer cannot pay a price that no longer stands. A fix: a closed checkout for a booking at
 * Handy's price left its claim waiting, in the way of offers and alerts; the same queued work now
 * cancels it and frees its day.
 */
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor, type PricedLine } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  cancelCheckout,
  closeCheckoutsOfVersion,
  createFakePaymentProvider,
  loadCheckout,
  openCheckout,
  recordPaymentRequested,
} from '@handy-os/money';
import { addTestJob } from '@handy-os/orchestration/testing';
import { queueHandlers } from './handlers';
import { createWorker } from './queue';

/** Tuesday 6 October 2026, 11:00 in the UK. */
const T0 = new Date('2026-10-06T10:00:00Z');

let t: TestDatabase;
let seeded: SeededBusinesses;
/** One provider for the file, as there is one in the process: its references do not repeat. */
const payments = createFakePaymentProvider({ now: () => T0 });
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const LOCKED_UNTIL = new Date('2026-10-08T10:00:00Z');
const TEST = systemActor('test');
const LINES: PricedLine[] = [
  { category: 'general_repairs', kind: 'labour', grossPence: 8_600, vatRate: 'standard', vatRateBps: 2000 },
  {
    category: 'general_repairs',
    kind: 'materials',
    grossPence: 1_500,
    vatRate: 'standard',
    vatRateBps: 2000,
  },
];

/** A held place in the seeded handyman's diary, as scheduling would write it. */
async function heldBooking(scope: BusinessScope, jobId: string): Promise<string> {
  const id = randomUUID();
  const holdExpiresAt = new Date(T0.getTime() + 20 * 60_000);
  await scope.tx.insert(schema.bookings).values({
    id,
    businessId: scope.businessId,
    jobId,
    contractorPartyId: seeded.first.parties.contractor,
    status: 'held',
    slot: 'am',
    days: ['2026-10-07'],
    firstDay: '2026-10-07',
    lastDay: '2026-10-07',
    minutes: 120,
    heldBy: TEST,
    heldAt: T0,
    holdExpiresAt,
  });
  await appendEvent(scope, {
    type: 'booking.held',
    actor: TEST,
    subjectId: id,
    payload: {
      contractorPartyId: seeded.first.parties.contractor,
      day: '2026-10-07',
      slot: 'am',
      days: 1,
      holdExpiresAt: holdExpiresAt.toISOString(),
    },
    idempotencyKey: `test:booking.held:${id}`,
    jobId,
  });
  return id;
}

/** The claim a booking at Handy's price waits on its payment with, as picks would write it. */
async function awaitingClaim(scope: BusinessScope, jobId: string, checkoutId: string): Promise<void> {
  const id = randomUUID();
  await scope.tx.insert(schema.jobClaims).values({
    id,
    businessId: scope.businessId,
    jobId,
    status: 'awaiting_payment',
    day: '2026-10-07',
    slot: 'am',
    minutes: 120,
    checkoutId,
    createdAt: T0,
  });
  await appendEvent(scope, {
    type: 'job_claim.opened',
    actor: TEST,
    subjectId: id,
    payload: { jobId, urgent: false, status: 'awaiting_payment' },
    idempotencyKey: `test:job_claim.opened:${id}`,
    jobId,
  });
}

/**
 * A checkout for a new job, its payment asked of the provider as the quote page asks it. `instant`:
 * at Handy's price, so the checkout names no booking and the held day is its claim's.
 */
async function checkoutWaiting(options: { instant?: boolean; unasked?: boolean } = {}) {
  const jobId = await addTestJob(t.db, seeded.first, {
    customerPartyId: seeded.first.parties.customer,
    skills: [],
  });
  await withBusiness(t.db, seeded.first, async (scope) => {
    // This fixture starts ready to pay, with the service address already supplied.
    await scope.tx
      .update(schema.jobs)
      .set({ propertyId: seeded.first.propertyId })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.enquiry_projected',
      actor: TEST,
      subjectId: jobId,
      payload: { scopeVersion: 1 },
      idempotencyKey: `test:checkout-address:${jobId}`,
      jobId,
    });
  });
  const { checkout } = await withBusiness(t.db, seeded.first, async (scope) => {
    const bookingId = await heldBooking(scope, jobId);
    const opened = await openCheckout(
      scope,
      {
        jobId,
        quoteVersionId: seeded.first.quoteVersionId,
        lines: LINES,
        bookingId: options.instant ? null : bookingId,
        paymentOption: 'deposit_then_balance',
        expiresAt: LOCKED_UNTIL,
        by: TEST,
      },
      T0,
    );
    if (options.instant) await awaitingClaim(scope, jobId, opened.checkout.id);
    return opened;
  });
  if (options.unasked) return { jobId, checkoutId: checkout.id, reference: null };
  const asked = await payments.requestPayment({
    idempotencyKey: checkout.id,
    amountPence: checkout.amountPence,
    currency: 'GBP',
    jobId,
    expiresAt: checkout.expiresAt,
  });
  await withBusiness(t.db, seeded.first, (scope) =>
    recordPaymentRequested(
      scope,
      {
        checkoutId: checkout.id,
        provider: payments.name,
        providerReference: asked.reference,
        payUrl: asked.payUrl,
        by: TEST,
      },
      T0,
    ),
  );
  return { jobId, checkoutId: checkout.id, reference: asked.reference };
}

const claimAndDay = async (jobId: string) =>
  (
    await t.admin<{ claim: string; booking: string; reason: string | null }>(
      `select c.status as claim, b.status as booking, b.released_reason as reason
         from job_claims c join bookings b on b.business_id = c.business_id and b.job_id = c.job_id
        where c.business_id = $1 and c.job_id = $2`,
      [seeded.first.businessId, jobId],
    )
  )[0];

function worker(at: { now: Date }) {
  return createWorker({
    db: t.db,
    handlers: queueHandlers({ db: t.db, payments }),
    clock: () => at.now,
  });
}

const checkoutStatus = async (checkoutId: string) =>
  (await withBusiness(t.db, seeded.first, (scope) => loadCheckout(scope, checkoutId)))?.status;

describe('a checkout on the queue', () => {
  it('is closed when its price lock lapses, and its payment withdrawn at the provider', async () => {
    const at = { now: T0 };
    const { checkoutId, reference } = await checkoutWaiting();

    // Before the lock lapses, nothing is due.
    await worker(at).runDue();
    expect(await checkoutStatus(checkoutId)).toBe('open');
    expect(await payments.getPayment(reference!)).toMatchObject({
      status: 'pending',
      expiresAt: LOCKED_UNTIL,
    });

    at.now = LOCKED_UNTIL;
    expect(await worker(at).runDue()).toMatchObject({ retried: 0, dead: 0 });
    expect(await checkoutStatus(checkoutId)).toBe('expired');
    expect(await payments.getPayment(reference!)).toMatchObject({ status: 'cancelled' });
  });

  it('has its payment withdrawn when its quote version is superseded', async () => {
    const at = { now: T0 };
    const { checkoutId, reference } = await checkoutWaiting();
    await withBusiness(t.db, seeded.first, (scope) =>
      closeCheckoutsOfVersion(scope, { quoteVersionId: seeded.first.quoteVersionId, by: TEST }, T0),
    );

    expect(await worker(at).runDue()).toMatchObject({ retried: 0, dead: 0 });
    expect(await checkoutStatus(checkoutId)).toBe('superseded');
    expect(await payments.getPayment(reference!)).toMatchObject({ status: 'cancelled' });
    // Its clock, run later, finds nothing left to close.
    at.now = LOCKED_UNTIL;
    expect(await worker(at).runDue()).toMatchObject({ retried: 0, dead: 0 });
    expect(await checkoutStatus(checkoutId)).toBe('superseded');
  });

  it('cancels the claim of a booking at Handy’s price when its window ends, and frees its day', async () => {
    const at = { now: T0 };
    const { jobId } = await checkoutWaiting({ instant: true });
    await worker(at).runDue();
    expect(await claimAndDay(jobId)).toEqual({ claim: 'awaiting_payment', booking: 'held', reason: null });

    at.now = LOCKED_UNTIL;
    expect(await worker(at).runDue()).toMatchObject({ retried: 0, dead: 0 });
    expect(await claimAndDay(jobId)).toEqual({
      claim: 'cancelled',
      booking: 'released',
      reason: 'payment_failed',
    });
  });

  it('cancels the claim of a booking at Handy’s price when its checkout is superseded', async () => {
    const at = { now: T0 };
    const { jobId } = await checkoutWaiting({ instant: true });
    await withBusiness(t.db, seeded.first, (scope) =>
      closeCheckoutsOfVersion(scope, { quoteVersionId: seeded.first.quoteVersionId, by: TEST }, T0),
    );

    expect(await worker(at).runDue()).toMatchObject({ retried: 0, dead: 0 });
    expect(await claimAndDay(jobId)).toEqual({ claim: 'cancelled', booking: 'released', reason: 'replaced' });
  });
});

describe('what the checkout clock records as a rule action', () => {
  // Intent: HAO-1117 review, "the decision record counts what a rule did, not that its callback returned".
  const expireRecords = async (jobId: string) =>
    t.admin<{ payload: unknown }>(
      `select payload from events where business_id = $1 and job_id = $2 and type = 'rule.acted'
         and payload->>'rule' = 'checkout.expire'`,
      [seeded.first.businessId, jobId],
    );

  it('records the expiry that closed a checkout, on its job', async () => {
    const at = { now: T0 };
    const { jobId } = await checkoutWaiting();
    at.now = LOCKED_UNTIL;
    await worker(at).runDue();
    expect(await expireRecords(jobId)).toEqual([{ payload: { rule: 'checkout.expire', skill: 'money' } }]);
  });

  it('records nothing when the checkout was already closed and no claim waited on it', async () => {
    const at = { now: T0 };
    const { jobId } = await checkoutWaiting();
    await withBusiness(t.db, seeded.first, (scope) =>
      closeCheckoutsOfVersion(scope, { quoteVersionId: seeded.first.quoteVersionId, by: TEST }, T0),
    );
    at.now = LOCKED_UNTIL;
    await worker(at).runDue();
    expect(await expireRecords(jobId)).toEqual([]);
  });

  it('records the release of a claim’s day when the customer had already abandoned the checkout', async () => {
    const at = { now: T0 };
    const { jobId, checkoutId } = await checkoutWaiting({ instant: true });
    await withBusiness(t.db, seeded.first, (scope) => cancelCheckout(scope, { checkoutId, by: TEST }, T0));
    at.now = LOCKED_UNTIL;
    await worker(at).runDue();
    expect((await claimAndDay(jobId))?.claim).toBe('cancelled');
    expect(await expireRecords(jobId)).toEqual([{ payload: { rule: 'checkout.expire', skill: 'money' } }]);
  });

  // No payment was ever asked of the provider, so the handler had nothing to withdraw while the day went free.
  it('records the day a payment-cancel job released, though it had no payment to withdraw', async () => {
    const at = { now: T0 };
    const { jobId, checkoutId } = await checkoutWaiting({ instant: true, unasked: true });
    await withBusiness(t.db, seeded.first, (scope) => cancelCheckout(scope, { checkoutId, by: TEST }, T0));
    await worker(at).runDue();
    expect((await claimAndDay(jobId))?.claim).toBe('cancelled');
    const rows = await t.admin<{ payload: unknown }>(
      `select payload from events where business_id = $1 and job_id = $2 and type = 'rule.acted'
         and payload->>'rule' = 'checkout.cancel_payment'`,
      [seeded.first.businessId, jobId],
    );
    expect(rows).toEqual([{ payload: { rule: 'checkout.cancel_payment', skill: 'money' } }]);
  });
});
