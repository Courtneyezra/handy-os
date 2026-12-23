/**
 * The authenticated receipt of a saved-card charge whose answer was lost (`settleCheckout` with the
 * checkout it names), over a real PostgreSQL with two sessions: the same receipt told twice at once
 * binds its reference and settles the money once, however the checkout stands. The captain's choice:
 * match a late charge to its checkout. Each case has a job, quote version and checkout of its own, so a
 * closure reaches nothing else. The receipt is already the provider
 * adapter's reading; webhook authentication and routing are not under test. Everyone is invented.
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
import { and, eq, sql } from 'drizzle-orm';
import {
  accountBalance,
  closeCheckoutsOfVersion,
  loadCheckout,
  openCheckout,
  settleCheckout,
} from '@handy-os/money';
import { newJob, REPAIR_LINES, TEST } from '@handy-os/money/testing';
import { draftTestQuote } from '@handy-os/quoting/testing';

const NOW = new Date('2026-10-12T10:00:00Z');
const LATER = new Date(NOW.getTime() + 10 * 60_000);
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
async function checkoutWithoutReference(closeAt: Date | null, replaced = false) {
  return as(async (scope) => {
    const jobId = await newJob(scope, first);
    // The quote this checkout accepts belongs to this job, so closing it reaches this checkout alone.
    const { versionId } = await draftTestQuote(scope, jobId, [
      { title: 'Fix the sink', category: 'door_fitting', pricePence: 18_500 },
    ]);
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
    const chosen = {
      jobId,
      bookingId,
      quoteVersionId: versionId,
      expiresAt: new Date('2026-10-14T10:00:00Z'),
      lines: REPAIR_LINES,
      paymentOption: 'deposit_then_balance' as const,
      by: TEST,
    };
    const { checkout } = await openCheckout(scope, chosen, NOW);
    if (closeAt) await closeCheckoutsOfVersion(scope, { quoteVersionId: versionId, by: TEST }, closeAt);
    // The customer chose again after the closure, so a newer checkout stands for the same job.
    const replacement = replaced ? (await openCheckout(scope, chosen, closeAt ?? NOW)).checkout : null;
    return { jobId, checkoutId: checkout.id, replacementId: replacement?.id ?? null };
  });
}

const receiptFor = (checkoutId: string, receivedAt: Date) => ({
  provider: 'fake',
  providerReference: `lost_answer_${randomUUID()}`,
  checkoutId,
  amountPence: 4_100,
  by: TEST,
  receivedAt,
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

const invoicesOf = (jobId: string) =>
  as((scope) =>
    scope.tx
      .select({ id: schema.invoices.id })
      .from(schema.invoices)
      .where(and(eq(schema.invoices.businessId, scope.businessId), eq(schema.invoices.jobId, jobId))),
  );

const balance = (jobId: string, account: 'provider_clearing' | 'unallocated_receipts' | 'sales') =>
  as((scope) => accountBalance(scope, account, { jobId }));

/**
 * Tells the receipt on two sessions that must meet at the binding: the first holds the job lock and the
 * checkout lock it took until the database shows the second waiting on the first's transaction at the job
 * lock, the binding's first read, so a run in which the second waits elsewhere, or never, fails here instead
 * of passing as two serial calls. Each session's outcome is observed from the moment it starts; if the
 * observation itself fails, both sessions are released and joined before its error is thrown.
 */
async function toldTwiceAtOnce(receipt: ReturnType<typeof receiptFor>) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let firstPid: number | undefined;
  let held!: () => void;
  const holding = new Promise<void>((resolve) => (held = resolve));
  const settledAlone = <T>(session: Promise<T>) =>
    Promise.allSettled([session]).then(([outcome]) => outcome!);
  let ready = false;
  // The signal follows the session's own outcome as well as its ready point, so a rejection before the
  // callback is entered (transaction or scope setup) wakes the wait below instead of leaving it pending.
  const first = settledAlone(
    as(async (scope) => {
      const [backend] = (
        (await scope.tx.execute(sql`select pg_backend_pid() as pid`)) as unknown as {
          rows: Array<{ pid: number }>;
        }
      ).rows;
      firstPid = backend?.pid;
      const settled = await settleCheckout(scope, receipt);
      ready = true;
      held();
      await gate;
      return settled;
    }),
  ).then((outcome) => {
    held();
    return outcome;
  });
  let second: ReturnType<typeof settledAlone<Awaited<ReturnType<typeof settleCheckout>>>> | undefined;
  let secondWaitedAtBinding = false;
  let observation: unknown;
  try {
    await holding;
    if (!ready)
      throw (
        ((await first) as PromiseRejectedResult).reason ?? new Error('the first session ended before binding')
      );
    second = settledAlone(as((scope) => settleCheckout(scope, receipt)));
    for (let attempt = 0; attempt < 200 && !secondWaitedAtBinding && firstPid !== undefined; attempt++) {
      const waiting = await pg.admin(
        `select 1 from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'
            and $1 = any(pg_blocking_pids(pid)) and query like '%from "jobs"%for no key update%'`,
        [firstPid],
      );
      secondWaitedAtBinding = waiting.length > 0;
      if (!secondWaitedAtBinding) await new Promise((resolve) => setTimeout(resolve, 50));
    }
  } catch (error) {
    observation = error;
  } finally {
    release();
  }
  const told = await Promise.all(second ? [first, second] : [first]);
  if (observation !== undefined) throw observation;
  return { told, secondWaitedAtBinding };
}

const cases = [
  { name: 'an open checkout', closeAt: null, receivedAt: NOW, outcome: 'paid' as const, replaced: false },
  {
    name: 'a checkout that closed after the money arrived',
    closeAt: LATER,
    receivedAt: NOW,
    outcome: 'paid' as const,
    replaced: false,
  },
  {
    name: 'a checkout that closed before the money arrived',
    closeAt: NOW,
    receivedAt: LATER,
    outcome: 'unallocated' as const,
    replaced: false,
  },
  {
    name: 'a checkout replaced by a newer one before the money arrived',
    closeAt: NOW,
    receivedAt: LATER,
    outcome: 'unallocated' as const,
    replaced: true,
  },
];

describe('one receipt told twice at once, on two sessions', () => {
  // Intent: the captain's choice to match a late charge to its checkout. The same authenticated receipt
  // arriving on two sessions binds the reference once and settles the money once: paid to an invoice
  // when it arrived while the checkout stood, held unallocated when it arrived after the checkout closed.
  it.each(cases)('settles once for $name', async ({ closeAt, receivedAt, outcome, replaced }) => {
    const { jobId, checkoutId, replacementId } = await checkoutWithoutReference(closeAt, replaced);
    // The case, not the fixture, says whether a newer checkout must stand beside the one the receipt names.
    if (replaced) {
      expect(replacementId).toEqual(expect.any(String));
      expect(replacementId).not.toBe(checkoutId);
      expect(await as((scope) => loadCheckout(scope, replacementId!))).toMatchObject({ status: 'open' });
    } else expect(replacementId).toBeNull();
    const receipt = receiptFor(checkoutId, receivedAt);

    const { told, secondWaitedAtBinding } = await toldTwiceAtOnce(receipt);

    expect(secondWaitedAtBinding).toBe(true);
    expect(told.map((settled) => settled.status)).toEqual(['fulfilled', 'fulfilled']);
    const results = told.map((settled) => (settled.status === 'fulfilled' ? settled.value : null));
    expect(results.map((result) => result?.outcome)).toEqual([outcome, outcome]);
    expect(results.every((result) => result?.checkoutId === checkoutId)).toBe(true);
    expect(results.filter((result) => result?.recorded).length).toBe(1);
    const checkout = await as((scope) => loadCheckout(scope, checkoutId));
    expect(checkout?.providerReference).toBe(receipt.providerReference);
    expect(await balance(jobId, 'provider_clearing')).toBe(4_100);
    if (outcome === 'paid') {
      expect(checkout).toMatchObject({ status: 'paid', unallocatedEntryId: null, closedAt: null });
      expect(checkout?.invoiceId).toEqual(expect.any(String));
      expect(await invoicesOf(jobId)).toHaveLength(1);
      expect(await paymentsOf(jobId)).toHaveLength(1);
      expect(await balance(jobId, 'unallocated_receipts')).toBe(0);
      expect(await balance(jobId, 'sales')).toBeGreaterThan(0);
    } else {
      // The closure is not undone: the checkout keeps the status and closing time it had.
      expect(checkout).toMatchObject({ status: 'superseded', closedAt: closeAt });
      expect(checkout?.unallocatedEntryId).toEqual(expect.any(String));
      expect(await invoicesOf(jobId)).toHaveLength(0);
      expect(await paymentsOf(jobId)).toHaveLength(0);
      expect(await balance(jobId, 'unallocated_receipts')).toBe(4_100);
      expect(await balance(jobId, 'sales')).toBe(0);
    }
    if (replaced) {
      // The obsolete receipt is the old checkout's: the newer one stays open, unbound and unpaid.
      const newer = await as((scope) => loadCheckout(scope, replacementId!));
      expect(newer).toMatchObject({
        status: 'open',
        providerReference: null,
        payUrl: null,
        paymentId: null,
        invoiceId: null,
        unallocatedEntryId: null,
      });
    }
  });
});
