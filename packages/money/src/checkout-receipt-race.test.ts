/**
 * The authenticated receipt of a saved-card charge whose answer was lost (`settleCheckout` with the
 * checkout it names), over a real PostgreSQL with two sessions: the same receipt told twice at once
 * binds its reference and books the money once, however the checkout stands. The captain's choice:
 * match a late charge to its checkout. Everyone is invented.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type RealPostgres,
  type SeededBusiness,
} from '@handy-os/db/testing';
import { and, eq } from 'drizzle-orm';
import { closeCheckoutsOfVersion, loadCheckout, openCheckout, settleCheckout } from './checkout';
import { accountBalance } from './ledger';
import { newJob, REPAIR_LINES, TEST } from './test-support';

const NOW = new Date('2026-10-12T10:00:00Z');
let pg: RealPostgres;
let first: SeededBusiness;

beforeAll(async () => {
  pg = await realPostgres('checkout_receipt_race');
  first = (await seedTestBusinesses(pg.db)).first;
}, 300_000);
afterAll(async () => {
  if (pg) await pg.close();
});

const as = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(pg.db, first, work);

/** A checkout that never took a provider reference, as one whose charge answer was lost leaves it. */
async function checkoutWithoutReference(close: boolean) {
  return as(async (scope) => {
    const jobId = await newJob(scope, first);
    const bookingId = randomUUID();
    const day = '2026-10-19';
    const holdExpiresAt = new Date(NOW.getTime() + 20 * 60_000);
    await scope.tx.insert(schema.bookings).values({
      id: bookingId,
      businessId: scope.businessId,
      jobId,
      contractorPartyId: first.parties.contractor,
      status: 'held',
      slot: 'am',
      days: [day],
      firstDay: day,
      lastDay: day,
      minutes: 120,
      heldBy: TEST,
      heldAt: NOW,
      holdExpiresAt,
    });
    await appendEvent(scope, {
      type: 'booking.held',
      actor: TEST,
      subjectId: bookingId,
      payload: {
        contractorPartyId: first.parties.contractor,
        day,
        slot: 'am',
        days: 1,
        holdExpiresAt: holdExpiresAt.toISOString(),
      },
      idempotencyKey: `test:booking.held:${bookingId}`,
      jobId,
    });
    const { checkout } = await openCheckout(
      scope,
      {
        jobId,
        bookingId,
        quoteVersionId: first.quoteVersionId,
        expiresAt: new Date('2026-10-14T10:00:00Z'),
        lines: REPAIR_LINES,
        paymentOption: 'deposit_then_balance',
        by: TEST,
      },
      NOW,
    );
    if (close) await closeCheckoutsOfVersion(scope, { quoteVersionId: first.quoteVersionId, by: TEST }, NOW);
    return { jobId, checkoutId: checkout.id };
  });
}

const receiptFor = (checkoutId: string) => ({
  provider: 'fake',
  providerReference: `lost_answer_${randomUUID()}`,
  checkoutId,
  amountPence: 4_100,
  by: TEST,
  receivedAt: NOW,
});

const paymentsOf = (jobId: string) =>
  as((scope) =>
    scope.tx
      .select({ id: schema.payments.id })
      .from(schema.payments)
      .innerJoin(
        schema.invoices,
        and(
          eq(schema.invoices.businessId, schema.payments.businessId),
          eq(schema.invoices.id, schema.payments.invoiceId),
        ),
      )
      .where(and(eq(schema.payments.businessId, scope.businessId), eq(schema.invoices.jobId, jobId))),
  );

describe('one receipt told twice at once, on two sessions', () => {
  // Intent: the captain's choice to match a late charge to its checkout. The same authenticated receipt
  // arriving on two sessions binds the reference once and books the money once, however the checkout stands.
  it.each([
    ['an open checkout', false],
    ['a checkout that has closed since', true],
  ])('books the money once for %s', async (_name, closed) => {
    const { jobId, checkoutId } = await checkoutWithoutReference(closed);
    const receipt = receiptFor(checkoutId);

    const told = await Promise.allSettled([
      as((scope) => settleCheckout(scope, receipt)),
      as((scope) => settleCheckout(scope, receipt)),
    ]);

    expect(told.map((outcome) => outcome.status)).toEqual(['fulfilled', 'fulfilled']);
    const results = told.map((outcome) => (outcome.status === 'fulfilled' ? outcome.value : null));
    expect(results.every((result) => result?.checkoutId === checkoutId)).toBe(true);
    expect(results.filter((result) => result?.recorded).length).toBe(1);
    expect(await as((scope) => accountBalance(scope, 'provider_clearing', { jobId }))).toBe(4_100);
    expect(await as(async (scope) => (await loadCheckout(scope, checkoutId))?.providerReference)).toBe(
      receipt.providerReference,
    );
    // Booked to an invoice or held unallocated, the 4,100 pence is in the books exactly once.
    expect(
      (await as((scope) => accountBalance(scope, 'sales', { jobId }))) +
        (await as((scope) => accountBalance(scope, 'vat_control', { jobId }))) +
        (await as((scope) => accountBalance(scope, 'unallocated_receipts', { jobId }))),
    ).toBe(4_100);
    expect((await paymentsOf(jobId)).length).toBeLessThanOrEqual(1);
  });
});
