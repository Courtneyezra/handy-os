/**
 * Book-and-pay in the books: a checkout waits on one payment, and when the money arrives the invoice
 * is issued, the payment recorded once and the ledger posted, with the fake provider standing in.
 * A checkout that no longer stands is closed, and money that reaches it all the same is held
 * unallocated, never booked and never refused.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JOB_CATEGORIES, LINE_CATEGORIES, type PricedLine } from '@handy-os/contracts';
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
  failure,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { sql } from 'drizzle-orm';
import {
  closeCheckoutsOfVersion,
  expireCheckout,
  failCheckout,
  loadCheckout,
  loadOpenCheckout,
  openCheckout,
  recordPaymentRequested,
  settleCheckout,
} from './checkout';
import { invoiceBalance } from './invoices';
import { accountBalance } from './ledger';
import { depositFor, loadPaymentTerms } from './payment-terms';
import { createFakePaymentProvider, signFakeWebhook } from './provider';
import { recordProviderFee } from './provider-fees';
import { JOB_CATEGORY_LINE, pricedLinesOfQuote } from './quote-lines';
import { newJob, REPAIR_LINES, TEST, TEST_PAYMENT_TERMS } from './test-support';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const NOW = new Date('2026-10-12T10:00:00Z');
/** The price lock the checkouts here are opened under: 48 hours from the open. */
const LOCKED_UNTIL = new Date('2026-10-14T10:00:00Z');
const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);

/** A held place in the seeded handyman's diary, as scheduling would write it. */
async function heldBooking(scope: BusinessScope, jobId: string, day = '2026-10-19'): Promise<string> {
  const id = randomUUID();
  const holdExpiresAt = new Date(NOW.getTime() + 20 * 60_000);
  await scope.tx.insert(schema.bookings).values({
    id,
    businessId: scope.businessId,
    jobId,
    contractorPartyId: seeded.first.parties.contractor,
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
    subjectId: id,
    payload: {
      contractorPartyId: seeded.first.parties.contractor,
      day,
      slot: 'am',
      days: 1,
      holdExpiresAt: holdExpiresAt.toISOString(),
    },
    idempotencyKey: `test:booking.held:${id}`,
    jobId,
  });
  return id;
}

/** A job with a quote version to accept (the seeded one stands in) and a held date. */
async function readyToPay(scope: BusinessScope) {
  const jobId = await newJob(scope, seeded.first);
  return {
    jobId,
    bookingId: await heldBooking(scope, jobId),
    quoteVersionId: seeded.first.quoteVersionId,
    expiresAt: LOCKED_UNTIL,
  };
}

/** The queue work waiting on a checkout: its type and when it runs. */
async function queuedFor(scope: BusinessScope, checkoutId: string) {
  const rows = await scope.tx
    .select({ type: queueSchema.queueJobs.type, runAt: queueSchema.queueJobs.runAt })
    .from(queueSchema.queueJobs)
    .where(sql`${queueSchema.queueJobs.payload} ->> 'checkoutId' = ${checkoutId}`);
  return rows.sort((a, b) => a.type.localeCompare(b.type));
}

/** Open a checkout and record its payment as asked for under `reference`. */
async function openAndAsk(
  scope: BusinessScope,
  ready: Awaited<ReturnType<typeof readyToPay>>,
  paymentOption: 'deposit_then_balance' | 'pay_in_full',
  reference: string,
) {
  const { checkout } = await openCheckout(
    scope,
    { ...ready, lines: REPAIR_LINES, paymentOption, by: TEST },
    NOW,
  );
  await recordPaymentRequested(scope, {
    checkoutId: checkout.id,
    provider: 'fake',
    providerReference: reference,
    payUrl: `https://pay.example.invalid/${reference}`,
    by: TEST,
  });
  return checkout;
}

describe('a quote’s lines as money charges them', () => {
  it('splits each line into its labour and its materials, adding up to what the quote came to', () => {
    const lines = pricedLinesOfQuote([
      // The tap: £90 labour, £11 materials, £8 of the batch discount.
      {
        category: 'plumbing_minor',
        labourPence: 9_000,
        materialsPence: 1_100,
        adjustmentPence: -800,
        vatRateBps: 2000,
      },
      {
        category: 'shelving',
        labourPence: 12_000,
        materialsPence: 0,
        adjustmentPence: -900,
        vatRateBps: 2000,
      },
    ]);
    expect(lines).toEqual<PricedLine[]>([
      {
        category: 'system_small_addition',
        kind: 'labour',
        grossPence: 8_200,
        vatRate: 'standard',
        vatRateBps: 2000,
      },
      {
        category: 'system_small_addition',
        kind: 'materials',
        grossPence: 1_100,
        vatRate: 'standard',
        vatRateBps: 2000,
      },
      {
        category: 'general_repairs',
        kind: 'labour',
        grossPence: 11_100,
        vatRate: 'standard',
        vatRateBps: 2000,
      },
    ]);
    expect(lines.reduce((sum, l) => sum + l.grossPence, 0)).toBe(20_400);
    // The deposit rule on those lines: all £11 of materials and 30% of £193 of labour, to the pound.
    expect(depositFor(lines, TEST_PAYMENT_TERMS)).toBe(6_900);
  });

  it('carries no VAT rate for a business that was not registered, and never a negative line', () => {
    expect(
      pricedLinesOfQuote([
        { category: 'flat_pack', labourPence: 5_000, materialsPence: 0, adjustmentPence: 0, vatRateBps: 0 },
      ]),
    ).toEqual([
      { category: 'flat_pack_assembly', kind: 'labour', grossPence: 5_000, vatRate: 'zero', vatRateBps: 0 },
    ]);
    // A discount bigger than the labour it sits on comes off the materials, not below nothing.
    expect(
      pricedLinesOfQuote([
        {
          category: 'tiling',
          labourPence: 1_000,
          materialsPence: 3_000,
          adjustmentPence: -1_500,
          vatRateBps: 2000,
        },
      ]),
    ).toEqual([
      { category: 'tiling', kind: 'materials', grossPence: 2_500, vatRate: 'standard', vatRateBps: 2000 },
    ]);
    expect(() =>
      pricedLinesOfQuote([
        {
          category: 'tiling',
          labourPence: 1_000,
          materialsPence: 0,
          adjustmentPence: -1_500,
          vatRateBps: 2000,
        },
      ]),
    ).toThrow(/whole number of pence/);
  });

  it('puts every job category in a money category', () => {
    expect(Object.keys(JOB_CATEGORY_LINE).sort()).toEqual([...JOB_CATEGORIES].sort());
    for (const category of Object.values(JOB_CATEGORY_LINE)) expect(LINE_CATEGORIES).toContain(category);
  });
});

describe('a checkout', () => {
  it("is opened under the business's own payment terms when none are handed to it, and keeps them", async () => {
    await inFirst(async (scope) => {
      expect(await loadPaymentTerms(scope)).toEqual(TEST_PAYMENT_TERMS);
      await writeSetting(scope, { key: 'pricing.deposit_percent', value: 50, by: TEST });
      await writeSetting(scope, { key: 'pricing.pay_in_full_discount_percent', value: 5, by: TEST });
      try {
        const opened = await openCheckout(
          scope,
          {
            ...(await readyToPay(scope)),
            lines: REPAIR_LINES,
            paymentOption: 'deposit_then_balance',
            by: TEST,
          },
          NOW,
        );
        // All £15 of materials and half of £86 of labour.
        expect(opened.checkout).toMatchObject({
          amountPence: 5_800,
          terms: { depositMaterialsBps: 10_000, depositLabourBps: 5_000, payInFullDiscountBps: 500 },
        });
      } finally {
        await writeSetting(scope, { key: 'pricing.deposit_percent', value: 30, by: TEST });
        await writeSetting(scope, { key: 'pricing.pay_in_full_discount_percent', value: 3, by: TEST });
      }
    });
  });

  it('waits on one payment: nothing is invoiced or posted until the money arrives', async () => {
    await inFirst(async (scope) => {
      const ready = await readyToPay(scope);
      const opened = await openCheckout(
        scope,
        { ...ready, lines: REPAIR_LINES, paymentOption: 'deposit_then_balance', by: TEST },
        NOW,
      );
      expect(opened).toMatchObject({ created: true });
      // All £15 of materials and 30% of £86 of labour, to the pound.
      expect(opened.checkout).toMatchObject({
        status: 'open',
        amountPence: 4_100,
        provider: null,
        payUrl: null,
        expiresAt: LOCKED_UNTIL,
      });
      // Its clock: when the price lock lapses, the queue closes it.
      expect(await queuedFor(scope, opened.checkout.id)).toEqual([
        { type: 'checkout.expire', runAt: LOCKED_UNTIL },
      ]);
      expect(opened.plan).toMatchObject({
        totalGrossPence: 10_100,
        dueOnAcceptancePence: 4_100,
        balancePence: 6_000,
      });
      expect(await accountBalance(scope, 'provider_clearing', { jobId: ready.jobId })).toBe(0);
      const invoices = await scope.tx.select().from(schema.invoices);
      expect(invoices.filter((i) => i.jobId === ready.jobId)).toEqual([]);

      // The same choice again is the same checkout.
      const again = await openCheckout(
        scope,
        { ...ready, lines: REPAIR_LINES, paymentOption: 'deposit_then_balance', by: TEST },
        NOW,
      );
      expect(again).toMatchObject({ created: false, checkout: { id: opened.checkout.id } });
    });
  });

  it('is one per job: another choice replaces it until its payment is asked for, and nothing does after', async () => {
    await inFirst(async (scope) => {
      const ready = await readyToPay(scope);
      const first = await openCheckout(
        scope,
        { ...ready, lines: REPAIR_LINES, paymentOption: 'deposit_then_balance', by: TEST },
        NOW,
      );
      const second = await openCheckout(
        scope,
        { ...ready, lines: REPAIR_LINES, paymentOption: 'pay_in_full', by: TEST },
        NOW,
      );
      // 3% off £101 is £3.03.
      expect(second.checkout).toMatchObject({
        status: 'open',
        amountPence: 9_797,
        paymentOption: 'pay_in_full',
      });
      expect((await loadOpenCheckout(scope, ready.jobId))?.id).toBe(second.checkout.id);
      expect(await loadCheckout(scope, first.checkout.id)).toMatchObject({ status: 'abandoned' });

      // Once the provider has been asked, the payment is in progress: no other choice is opened.
      await recordPaymentRequested(scope, {
        checkoutId: second.checkout.id,
        provider: 'fake',
        providerReference: `in_progress_${second.checkout.id}`,
        payUrl: 'https://pay.example.invalid/in-progress',
        by: TEST,
      });
      expect(
        await failure(
          openCheckout(
            scope,
            { ...ready, lines: REPAIR_LINES, paymentOption: 'deposit_then_balance', by: TEST },
            NOW,
          ),
        ),
      ).toMatch(/PaymentInProgressError/);
      // The same choice is the same payment.
      expect(
        await openCheckout(
          scope,
          { ...ready, lines: REPAIR_LINES, paymentOption: 'pay_in_full', by: TEST },
          NOW,
        ),
      ).toMatchObject({ created: false, checkout: { id: second.checkout.id } });
      expect(await loadCheckout(scope, second.checkout.id)).toMatchObject({ status: 'open' });

      // Refused by the provider, it ends, and the customer can choose again.
      await failCheckout(
        scope,
        { provider: 'fake', providerReference: `in_progress_${second.checkout.id}`, by: TEST },
        NOW,
      );
      await expect(
        openCheckout(
          scope,
          { ...ready, lines: REPAIR_LINES, paymentOption: 'deposit_then_balance', by: TEST },
          NOW,
        ),
      ).resolves.toMatchObject({ created: true });
    });
  });

  it('settles when the money arrives: the invoice issued, the payment recorded, the ledger posted, once', async () => {
    const provider = createFakePaymentProvider({ now: () => NOW });
    const paidAt = new Date('2026-10-12T10:07:00Z');
    await inFirst(async (scope) => {
      const ready = await readyToPay(scope);
      const { checkout } = await openCheckout(
        scope,
        { ...ready, lines: REPAIR_LINES, paymentOption: 'deposit_then_balance', by: TEST },
        NOW,
      );
      const asked = await provider.requestPayment({
        idempotencyKey: checkout.id,
        amountPence: checkout.amountPence,
        currency: 'GBP',
        jobId: ready.jobId,
      });
      const requested = await recordPaymentRequested(scope, {
        checkoutId: checkout.id,
        provider: provider.name,
        providerReference: asked.reference,
        payUrl: asked.payUrl,
        by: TEST,
      });
      expect(requested).toMatchObject({
        provider: 'fake',
        providerReference: asked.reference,
        payUrl: asked.payUrl,
      });
      // Said again, it changes nothing; said with another reference, it is refused.
      await recordPaymentRequested(scope, {
        checkoutId: checkout.id,
        provider: provider.name,
        providerReference: asked.reference,
        payUrl: asked.payUrl,
        by: TEST,
      });

      const settled = provider.settlePayment(asked.reference, paidAt);
      const payment = {
        provider: provider.name,
        providerReference: settled.reference,
        amountPence: settled.amountPence,
        receivedAt: paidAt,
        by: TEST,
      };
      const first = await settleCheckout(scope, payment);
      expect(first).toMatchObject({
        outcome: 'paid',
        checkoutId: checkout.id,
        jobId: ready.jobId,
        bookingId: ready.bookingId,
        kind: 'deposit',
        recorded: true,
      });
      if (first?.outcome !== 'paid') throw new Error('the checkout was not paid');
      expect(await invoiceBalance(scope, first.invoiceId)).toEqual({
        totalGrossPence: 10_100,
        paidPence: 4_100,
        outstandingPence: 6_000,
      });
      const [invoice] = (await scope.tx.select().from(schema.invoices)).filter(
        (i) => i.id === first!.invoiceId,
      );
      expect(invoice).toMatchObject({
        jobId: ready.jobId,
        paymentOption: 'deposit_then_balance',
        dueOnAcceptancePence: 4_100,
        status: 'open',
        issuedAt: paidAt,
        // A sixth of £101: the business is registered and on standard accounting.
        vatPence: 1_683,
      });
      // The receipt is the tax point: the VAT in the deposit is owed, the rest is income.
      expect(await accountBalance(scope, 'provider_clearing', { jobId: ready.jobId })).toBe(4_100);
      expect(await accountBalance(scope, 'vat_control', { jobId: ready.jobId })).toBe(683);
      expect(await accountBalance(scope, 'sales', { jobId: ready.jobId })).toBe(3_417);

      // The provider tells of it again.
      const second = await settleCheckout(scope, payment);
      expect(second).toMatchObject({
        invoiceId: first!.invoiceId,
        paymentId: first!.paymentId,
        recorded: false,
      });
      expect(await accountBalance(scope, 'provider_clearing', { jobId: ready.jobId })).toBe(4_100);
      expect(await loadOpenCheckout(scope, ready.jobId)).toBeNull();

      // A job that is paid for takes no new checkout.
      expect(
        await failure(
          openCheckout(scope, { ...ready, lines: REPAIR_LINES, paymentOption: 'pay_in_full', by: TEST }, NOW),
        ),
      ).toMatch(/InvoiceExistsError/);
    });
  });

  it('issues the discounted invoice, paid in full, when the customer pays it all', async () => {
    await inFirst(async (scope) => {
      const ready = await readyToPay(scope);
      const { checkout } = await openCheckout(
        scope,
        { ...ready, lines: REPAIR_LINES, paymentOption: 'pay_in_full', by: TEST },
        NOW,
      );
      await recordPaymentRequested(scope, {
        checkoutId: checkout.id,
        provider: 'fake',
        providerReference: `full_${checkout.id}`,
        payUrl: 'https://pay.example.invalid/full',
        by: TEST,
      });
      const settled = await settleCheckout(scope, {
        provider: 'fake',
        providerReference: `full_${checkout.id}`,
        amountPence: 9_797,
        receivedAt: NOW,
        by: TEST,
      });
      expect(settled).toMatchObject({ outcome: 'paid', kind: 'full', recorded: true });
      if (settled?.outcome !== 'paid') throw new Error('the checkout was not paid');
      const [invoice] = (await scope.tx.select().from(schema.invoices)).filter(
        (i) => i.id === settled.invoiceId,
      );
      expect(invoice).toMatchObject({ status: 'paid', totalGrossPence: 9_797, discountPence: 303 });
    });
  });

  it('refuses a payment of the wrong amount, and knows nothing of a payment that is not its own', async () => {
    await inFirst(async (scope) => {
      const ready = await readyToPay(scope);
      const { checkout } = await openCheckout(
        scope,
        { ...ready, lines: REPAIR_LINES, paymentOption: 'deposit_then_balance', by: TEST },
        NOW,
      );
      await recordPaymentRequested(scope, {
        checkoutId: checkout.id,
        provider: 'fake',
        providerReference: `short_${checkout.id}`,
        payUrl: 'https://pay.example.invalid/short',
        by: TEST,
      });
      const payment = {
        provider: 'fake',
        providerReference: `short_${checkout.id}`,
        receivedAt: NOW,
        by: TEST,
      };
      expect(await failure(settleCheckout(scope, { ...payment, amountPence: 4_000 }))).toMatch(
        /PaymentMismatchError/,
      );
      expect(
        await settleCheckout(scope, {
          ...payment,
          providerReference: 'nobody_knows_this',
          amountPence: 4_100,
        }),
      ).toBeNull();
      expect(await accountBalance(scope, 'provider_clearing', { jobId: ready.jobId })).toBe(0);
      expect(
        await failure(
          recordPaymentRequested(scope, {
            checkoutId: checkout.id,
            provider: 'fake',
            providerReference: 'another_reference',
            payUrl: 'https://pay.example.invalid/other',
            by: TEST,
          }),
        ),
      ).toMatch(/PaymentMismatchError/);
    });
  });

  it('closes when the provider refuses the payment, and names the hold to give up', async () => {
    await inFirst(async (scope) => {
      const ready = await readyToPay(scope);
      const { checkout } = await openCheckout(
        scope,
        { ...ready, lines: REPAIR_LINES, paymentOption: 'deposit_then_balance', by: TEST },
        NOW,
      );
      await recordPaymentRequested(scope, {
        checkoutId: checkout.id,
        provider: 'fake',
        providerReference: `declined_${checkout.id}`,
        payUrl: 'https://pay.example.invalid/declined',
        by: TEST,
      });
      const refusal = { provider: 'fake', providerReference: `declined_${checkout.id}`, by: TEST };
      expect(await failCheckout(scope, refusal, NOW)).toEqual({
        checkoutId: checkout.id,
        jobId: ready.jobId,
        bookingId: ready.bookingId,
      });
      expect(await failCheckout(scope, refusal, NOW)).toBeNull();
      expect(await loadOpenCheckout(scope, ready.jobId)).toBeNull();
      // The customer can try again: a failed checkout is not an acceptance.
      await expect(
        openCheckout(
          scope,
          { ...ready, lines: REPAIR_LINES, paymentOption: 'deposit_then_balance', by: TEST },
          NOW,
        ),
      ).resolves.toMatchObject({ created: true });
    });
  });

  it('is opened only while the price is held', async () => {
    await inFirst(async (scope) => {
      const ready = await readyToPay(scope);
      expect(
        await failure(
          openCheckout(
            scope,
            {
              ...ready,
              expiresAt: NOW,
              lines: REPAIR_LINES,
              paymentOption: 'deposit_then_balance',
              by: TEST,
            },
            NOW,
          ),
        ),
      ).toMatch(/MoneyRuleError/);
    });
  });

  it('closes when its price lock lapses, and has its payment withdrawn', async () => {
    await inFirst(async (scope) => {
      const ready = await readyToPay(scope);
      const checkout = await openAndAsk(scope, ready, 'deposit_then_balance', `lapse_${randomUUID()}`);
      // Early, the clock does nothing.
      expect(await expireCheckout(scope, checkout.id, new Date(LOCKED_UNTIL.getTime() - 1))).toBe(false);
      expect(await loadCheckout(scope, checkout.id)).toMatchObject({ status: 'open' });

      expect(await expireCheckout(scope, checkout.id, LOCKED_UNTIL)).toBe(true);
      expect(await loadCheckout(scope, checkout.id)).toMatchObject({
        status: 'expired',
        closedAt: LOCKED_UNTIL,
      });
      expect(await loadOpenCheckout(scope, ready.jobId)).toBeNull();
      expect((await queuedFor(scope, checkout.id)).map((job) => job.type)).toContain(
        'checkout.cancel_payment',
      );
      // Run twice, it changes nothing.
      expect(await expireCheckout(scope, checkout.id, LOCKED_UNTIL)).toBe(false);
    });
  });

  it('closes when its quote version is superseded, and has its payment withdrawn', async () => {
    await inFirst(async (scope) => {
      const ready = await readyToPay(scope);
      const checkout = await openAndAsk(scope, ready, 'deposit_then_balance', `superseded_${randomUUID()}`);
      await closeCheckoutsOfVersion(scope, { quoteVersionId: ready.quoteVersionId, by: TEST }, NOW);
      expect(await loadCheckout(scope, checkout.id)).toMatchObject({ status: 'superseded' });
      expect((await queuedFor(scope, checkout.id)).map((job) => job.type)).toContain(
        'checkout.cancel_payment',
      );
    });
  });

  it('has its payment withdrawn when it closed while the provider was being asked', async () => {
    await inFirst(async (scope) => {
      const ready = await readyToPay(scope);
      const { checkout } = await openCheckout(
        scope,
        { ...ready, lines: REPAIR_LINES, paymentOption: 'deposit_then_balance', by: TEST },
        NOW,
      );
      await closeCheckoutsOfVersion(scope, { quoteVersionId: ready.quoteVersionId, by: TEST }, NOW);
      const recorded = await recordPaymentRequested(
        scope,
        {
          checkoutId: checkout.id,
          provider: 'fake',
          providerReference: `late_ask_${checkout.id}`,
          payUrl: 'https://pay.example.invalid/late',
          by: TEST,
        },
        NOW,
      );
      expect(recorded).toMatchObject({ status: 'superseded', providerReference: `late_ask_${checkout.id}` });
      const cancels = (await queuedFor(scope, checkout.id)).filter(
        (job) => job.type === 'checkout.cancel_payment',
      );
      expect(cancels).toHaveLength(2);
    });
  });

  it('holds a late payment unallocated: after the lock lapsed, or after the version was superseded', async () => {
    await inFirst(async (scope) => {
      // Paid after the lock lapsed, before the clock closed it.
      const lapsedReady = await readyToPay(scope);
      const lapsedRef = `late_${randomUUID()}`;
      const lapsed = await openAndAsk(scope, lapsedReady, 'deposit_then_balance', lapsedRef);
      const payment = { provider: 'fake', amountPence: 4_100, by: TEST };
      const late = await settleCheckout(scope, {
        ...payment,
        providerReference: lapsedRef,
        receivedAt: new Date(LOCKED_UNTIL.getTime() + 60_000),
      });
      expect(late).toMatchObject({ outcome: 'unallocated', checkoutId: lapsed.id, recorded: true });
      expect(await loadCheckout(scope, lapsed.id)).toMatchObject({ status: 'expired', invoiceId: null });
      // Money received, owed back or to be applied: no sale, no VAT, no invoice.
      expect(await accountBalance(scope, 'provider_clearing', { jobId: lapsedReady.jobId })).toBe(4_100);
      expect(await accountBalance(scope, 'unallocated_receipts', { jobId: lapsedReady.jobId })).toBe(4_100);
      expect(await accountBalance(scope, 'sales', { jobId: lapsedReady.jobId })).toBe(0);
      expect(
        (await scope.tx.select().from(schema.invoices)).filter((i) => i.jobId === lapsedReady.jobId),
      ).toEqual([]);
      // Told again, it changes nothing.
      expect(
        await settleCheckout(scope, {
          ...payment,
          providerReference: lapsedRef,
          receivedAt: new Date(LOCKED_UNTIL.getTime() + 60_000),
        }),
      ).toMatchObject({ outcome: 'unallocated', recorded: false });
      expect(await accountBalance(scope, 'unallocated_receipts', { jobId: lapsedReady.jobId })).toBe(4_100);

      // Paid on a version a later one replaced.
      const supersededReady = await readyToPay(scope);
      const supersededRef = `superseded_paid_${randomUUID()}`;
      const superseded = await openAndAsk(scope, supersededReady, 'deposit_then_balance', supersededRef);
      await closeCheckoutsOfVersion(scope, { quoteVersionId: supersededReady.quoteVersionId, by: TEST }, NOW);
      expect(
        await settleCheckout(scope, { ...payment, providerReference: supersededRef, receivedAt: NOW }),
      ).toMatchObject({ outcome: 'unallocated', checkoutId: superseded.id, recorded: true });
      expect(await loadCheckout(scope, superseded.id)).toMatchObject({
        status: 'superseded',
        invoiceId: null,
      });
      expect(await accountBalance(scope, 'unallocated_receipts', { jobId: supersededReady.jobId })).toBe(
        4_100,
      );
    });
  });

  it('books a payment made inside the lock whose news came after the clock closed the checkout', async () => {
    await inFirst(async (scope) => {
      const ready = await readyToPay(scope);
      const reference = `in_time_${randomUUID()}`;
      const lapsed = await openAndAsk(scope, ready, 'deposit_then_balance', reference);
      expect(await expireCheckout(scope, lapsed.id, LOCKED_UNTIL)).toBe(true);
      // The customer then had the quote refreshed and started paying the new price.
      const refreshed = await openCheckout(
        scope,
        {
          ...ready,
          expiresAt: new Date(LOCKED_UNTIL.getTime() + 48 * 3_600_000),
          lines: REPAIR_LINES,
          paymentOption: 'pay_in_full',
          by: TEST,
        },
        LOCKED_UNTIL,
      );

      const paidAt = new Date(LOCKED_UNTIL.getTime() - 30_000);
      const settled = await settleCheckout(scope, {
        provider: 'fake',
        providerReference: reference,
        amountPence: 4_100,
        receivedAt: paidAt,
        by: TEST,
      });
      expect(settled).toMatchObject({
        outcome: 'paid',
        checkoutId: lapsed.id,
        kind: 'deposit',
        recorded: true,
      });
      expect(await loadCheckout(scope, lapsed.id)).toMatchObject({ status: 'paid', closedAt: null, paidAt });
      expect(await accountBalance(scope, 'sales', { jobId: ready.jobId })).toBeGreaterThan(0);
      expect(await accountBalance(scope, 'unallocated_receipts', { jobId: ready.jobId })).toBe(0);
      // The job is paid for: the checkout opened since is closed, and its payment withdrawn.
      expect(await loadCheckout(scope, refreshed.checkout.id)).toMatchObject({ status: 'abandoned' });
      expect(await loadOpenCheckout(scope, ready.jobId)).toBeNull();
      expect((await queuedFor(scope, refreshed.checkout.id)).map((job) => job.type)).toContain(
        'checkout.cancel_payment',
      );
    });
  });

  it('books a payment received before a later version superseded its checkout, on the version paid for', async () => {
    await inFirst(async (scope) => {
      const ready = await readyToPay(scope);
      const reference = `before_supersede_${randomUUID()}`;
      const paid = await openAndAsk(scope, ready, 'deposit_then_balance', reference);
      await closeCheckoutsOfVersion(
        scope,
        { quoteVersionId: ready.quoteVersionId, by: TEST },
        new Date(NOW.getTime() + 10_000),
      );
      expect(await loadCheckout(scope, paid.id)).toMatchObject({ status: 'superseded' });

      const settled = await settleCheckout(scope, {
        provider: 'fake',
        providerReference: reference,
        amountPence: 4_100,
        receivedAt: NOW,
        by: TEST,
      });
      expect(settled).toMatchObject({
        outcome: 'paid',
        checkoutId: paid.id,
        quoteVersionId: ready.quoteVersionId,
        kind: 'deposit',
      });
      expect(await loadCheckout(scope, paid.id)).toMatchObject({ status: 'paid', closedAt: null });
      expect(await accountBalance(scope, 'unallocated_receipts', { jobId: ready.jobId })).toBe(0);
    });
  });

  it('never books a payment on a checkout the provider refused, whenever it says it was received', async () => {
    await inFirst(async (scope) => {
      const ready = await readyToPay(scope);
      const reference = `refused_${randomUUID()}`;
      const refused = await openAndAsk(scope, ready, 'deposit_then_balance', reference);
      const failedAt = new Date(NOW.getTime() + 10_000);
      await failCheckout(scope, { provider: 'fake', providerReference: reference, by: TEST }, failedAt);
      expect(
        await settleCheckout(scope, {
          provider: 'fake',
          providerReference: reference,
          amountPence: 4_100,
          receivedAt: NOW,
          by: TEST,
        }),
      ).toMatchObject({ outcome: 'unallocated', checkoutId: refused.id });
      expect(await loadCheckout(scope, refused.id)).toMatchObject({ status: 'failed' });
    });
  });

  it('never refuses a second payment for a job: whichever lands second is held unallocated', async () => {
    await inFirst(async (scope) => {
      // The first payment is made inside the lock, but its news comes after the clock closed the
      // checkout; meanwhile the customer refreshed the quote and paid again.
      for (const firstTold of ['lapsed', 'refreshed'] as const) {
        const ready = await readyToPay(scope);
        const lapsedRef = `lapsed_${randomUUID()}`;
        const refreshedRef = `refreshed_${randomUUID()}`;
        const lapsed = await openAndAsk(scope, ready, 'deposit_then_balance', lapsedRef);
        expect(await expireCheckout(scope, lapsed.id, LOCKED_UNTIL)).toBe(true);
        const { checkout: refreshed } = await openCheckout(
          scope,
          {
            ...ready,
            expiresAt: new Date(LOCKED_UNTIL.getTime() + 48 * 3_600_000),
            lines: REPAIR_LINES,
            paymentOption: 'pay_in_full',
            by: TEST,
          },
          LOCKED_UNTIL,
        );
        await recordPaymentRequested(scope, {
          checkoutId: refreshed.id,
          provider: 'fake',
          providerReference: refreshedRef,
          payUrl: `https://pay.example.invalid/${refreshedRef}`,
          by: TEST,
        });
        const payLapsed = () =>
          settleCheckout(scope, {
            provider: 'fake',
            providerReference: lapsedRef,
            amountPence: 4_100,
            receivedAt: new Date(LOCKED_UNTIL.getTime() - 30_000),
            by: TEST,
          });
        const payRefreshed = () =>
          settleCheckout(scope, {
            provider: 'fake',
            providerReference: refreshedRef,
            amountPence: 9_797,
            receivedAt: new Date(LOCKED_UNTIL.getTime() + 60_000),
            by: TEST,
          });

        const [first, second] =
          firstTold === 'lapsed'
            ? [await payLapsed(), await payRefreshed()]
            : [await payRefreshed(), await payLapsed()];
        expect(first).toMatchObject({ outcome: 'paid' });
        expect(second).toMatchObject({ outcome: 'unallocated' });
        expect(await accountBalance(scope, 'provider_clearing', { jobId: ready.jobId })).toBe(9_797 + 4_100);
        expect(await accountBalance(scope, 'unallocated_receipts', { jobId: ready.jobId })).toBe(
          firstTold === 'lapsed' ? 9_797 : 4_100,
        );
      }
    });
  });

  it('keeps one business’s checkouts from another', async () => {
    const reference = `mine_${randomUUID()}`;
    await inFirst(async (scope) => {
      const ready = await readyToPay(scope);
      const { checkout } = await openCheckout(
        scope,
        { ...ready, lines: REPAIR_LINES, paymentOption: 'deposit_then_balance', by: TEST },
        NOW,
      );
      await recordPaymentRequested(scope, {
        checkoutId: checkout.id,
        provider: 'fake',
        providerReference: reference,
        payUrl: 'https://pay.example.invalid/mine',
        by: TEST,
      });
    });
    const elsewhere = await withBusiness(t.db, seeded.second, (scope) =>
      settleCheckout(scope, {
        provider: 'fake',
        providerReference: reference,
        amountPence: 4_100,
        receivedAt: NOW,
        by: TEST,
      }),
    );
    expect(elsewhere).toBeNull();
  });
});

describe('the fake provider’s webhook and cancel', () => {
  const SECRET = 'whsec_test_only';
  const request = { idempotencyKey: 'k1', amountPence: 4_100, currency: 'GBP' as const, jobId: randomUUID() };

  it('reports a payment’s outcome, signed, and reads it back only when the signature verifies', async () => {
    const provider = createFakePaymentProvider({ now: () => NOW });
    const asked = await provider.requestPayment(request);
    expect(() => provider.webhookFor(asked.reference, SECRET)).toThrow(/reports an outcome/);
    provider.settlePayment(asked.reference, NOW);
    const delivery = provider.webhookFor(asked.reference, SECRET, NOW);

    expect(provider.readWebhook({ ...delivery, secret: SECRET, now: NOW })).toEqual({
      id: `fake_evt_${asked.reference}_succeeded`,
      type: 'payment.succeeded',
      reference: asked.reference,
      amountPence: 4_100,
      // The key it was asked under, told back with its outcome (HAO-1774 part effect-keys).
      checkoutId: request.idempotencyKey,
      occurredAt: NOW,
    });
    const read = (change: { rawBody?: string; signature?: string | null; secret?: string; now?: Date }) =>
      provider.readWebhook({ ...delivery, secret: SECRET, now: NOW, ...change });
    expect(read({ secret: 'whsec_another' })).toBeNull();
    expect(read({ secret: '' })).toBeNull();
    expect(read({ signature: null })).toBeNull();
    expect(read({ signature: 'nonsense' })).toBeNull();
    expect(read({ rawBody: delivery.rawBody.replace('4100', '1') })).toBeNull();
    // A delivery replayed long after it was signed.
    expect(read({ now: new Date(NOW.getTime() + 6 * 60_000) })).toBeNull();
    // Signed, but not about a payment's outcome.
    const other = JSON.stringify({ id: 'evt_1', type: 'payout.paid' });
    expect(read({ rawBody: other, signature: signFakeWebhook(SECRET, other, NOW) })).toBe('ignored');
    const notJson = 'not json';
    expect(read({ rawBody: notJson, signature: signFakeWebhook(SECRET, notJson, NOW) })).toBe('ignored');
  });

  it('withdraws a payment nobody has paid, and leaves a paid one as it is', async () => {
    const provider = createFakePaymentProvider({ now: () => NOW });
    const unpaid = await provider.requestPayment(request);
    expect(await provider.cancelPayment(unpaid.reference)).toMatchObject({ status: 'cancelled' });
    expect(() => provider.settlePayment(unpaid.reference, NOW)).toThrow(/already cancelled/);

    const paid = await provider.requestPayment({ ...request, idempotencyKey: 'k2' });
    provider.settlePayment(paid.reference, NOW);
    expect(await provider.cancelPayment(paid.reference)).toMatchObject({ status: 'succeeded' });
    expect(await provider.cancelPayment('fake_pay_unknown')).toBeNull();
  });
});

// Intent: the captain chose to record the payment provider's fees before the bookkeeping export ships.
describe('the provider’s fee on a payment', () => {
  it('books it once as an expense out of the money the provider holds, tagged to no job', async () => {
    await inFirst(async (scope) => {
      const reference = `fee_${randomUUID()}`;
      await openAndAsk(scope, await readyToPay(scope), 'deposit_then_balance', reference);
      const fee = { provider: 'fake', providerReference: reference, feePence: 29, at: NOW, by: TEST };
      const feesBefore = await accountBalance(scope, 'payment_fees');
      const clearingBefore = await accountBalance(scope, 'provider_clearing');
      expect(await recordProviderFee(scope, fee)).toEqual({ recorded: true });
      expect(await accountBalance(scope, 'payment_fees')).toBe(feesBefore + 29);
      expect(await accountBalance(scope, 'provider_clearing')).toBe(clearingBefore - 29);
      // Told again, by a retried webhook, it books nothing more.
      expect(await recordProviderFee(scope, fee)).toMatchObject({ recorded: false, why: 'duplicate' });
      expect(await accountBalance(scope, 'payment_fees')).toBe(feesBefore + 29);
    });
  });

  it('books nothing for a payment that is not this business’s, or for a fee of nothing', async () => {
    await inFirst(async (scope) => {
      const stranger = { provider: 'fake', providerReference: 'fake_pay_unknown', at: NOW, by: TEST };
      expect(await recordProviderFee(scope, { ...stranger, feePence: 29 })).toMatchObject({
        recorded: false,
        why: 'unknown_payment',
      });
      expect(await recordProviderFee(scope, { ...stranger, feePence: 0 })).toMatchObject({
        recorded: false,
        why: 'no_fee',
      });
      await expect(recordProviderFee(scope, { ...stranger, feePence: -1 })).rejects.toThrow(/whole number/);
    });
  });

  it('is read off a fake provider’s payment once it reports one', async () => {
    const provider = createFakePaymentProvider({ now: () => NOW });
    const paid = await provider.requestPayment({
      idempotencyKey: `fee-read-${randomUUID()}`,
      amountPence: 4_100,
      currency: 'GBP',
      jobId: randomUUID(),
    });
    expect((await provider.getPayment(paid.reference))?.feePence).toBeUndefined();
    provider.setFee(paid.reference, 29);
    expect((await provider.getPayment(paid.reference))?.feePence).toBe(29);
  });
});
