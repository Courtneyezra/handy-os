/**
 * Book-and-pay in the books: a checkout waits on one payment, and when the money arrives the invoice
 * is issued, the payment recorded once and the ledger posted, with the fake provider standing in.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JOB_CATEGORIES, LINE_CATEGORIES, type PricedLine } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  failure,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  failCheckout,
  loadOpenCheckout,
  openCheckout,
  recordPaymentRequested,
  settleCheckout,
} from './checkout';
import { invoiceBalance } from './invoices';
import { accountBalance } from './ledger';
import { depositFor } from './payment-terms';
import { createFakePaymentProvider, signFakeWebhook } from './provider';
import { JOB_CATEGORY_LINE, pricedLinesOfQuote } from './quote-lines';
import { newJob, REPAIR_LINES, TEST } from './test-support';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const NOW = new Date('2026-10-12T10:00:00Z');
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
  return { jobId, bookingId: await heldBooking(scope, jobId), quoteVersionId: seeded.first.quoteVersionId };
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
    expect(depositFor(lines)).toBe(6_900);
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
  it('waits on one payment: nothing is invoiced or posted until the money arrives', async () => {
    await inFirst(async (scope) => {
      const ready = await readyToPay(scope);
      const opened = await openCheckout(
        scope,
        { ...ready, lines: REPAIR_LINES, paymentOption: 'deposit_then_balance', by: TEST },
        NOW,
      );
      expect(opened).toMatchObject({ created: true, replaced: null });
      // All £15 of materials and 30% of £86 of labour, to the pound.
      expect(opened.checkout).toMatchObject({
        status: 'open',
        amountPence: 4_100,
        provider: null,
        payUrl: null,
      });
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

  it('is one per job: a different choice replaces the one that was open', async () => {
    await inFirst(async (scope) => {
      const ready = await readyToPay(scope);
      const first = await openCheckout(
        scope,
        { ...ready, lines: REPAIR_LINES, paymentOption: 'deposit_then_balance', by: TEST },
        NOW,
      );
      await recordPaymentRequested(scope, {
        checkoutId: first.checkout.id,
        provider: 'fake',
        providerReference: `fake_pay_${first.checkout.id}`,
        payUrl: 'https://pay.example.invalid/one',
        by: TEST,
      });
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
      expect(second.replaced).toEqual({
        checkoutId: first.checkout.id,
        bookingId: ready.bookingId,
        provider: 'fake',
        providerReference: `fake_pay_${first.checkout.id}`,
      });
      expect((await loadOpenCheckout(scope, ready.jobId))?.id).toBe(second.checkout.id);
      const rows = await scope.tx.select().from(schema.checkouts);
      expect(rows.find((r) => r.id === first.checkout.id)).toMatchObject({ status: 'abandoned' });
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
        checkoutId: checkout.id,
        jobId: ready.jobId,
        bookingId: ready.bookingId,
        kind: 'deposit',
        recorded: true,
      });
      expect(await invoiceBalance(scope, first!.invoiceId)).toEqual({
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
      expect(settled).toMatchObject({ kind: 'full', recorded: true });
      const [invoice] = (await scope.tx.select().from(schema.invoices)).filter(
        (i) => i.id === settled!.invoiceId,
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
