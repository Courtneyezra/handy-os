import Stripe from 'stripe';
import { describe, expect, it, vi } from 'vitest';
import { createStripePaymentProvider } from './stripe';

const now = new Date('2026-10-07T08:00:00Z');
const session = {
  id: 'cs_invented',
  currency: 'gbp',
  amount_total: 12000,
  url: 'https://checkout.example.invalid',
  status: 'open',
  payment_status: 'unpaid',
  expires_at: now.getTime() / 1000 + 1800,
  metadata: { businessId: 'business-invented', jobId: 'job-invented' },
};
function setup() {
  const sdk = new Stripe('placeholder-for-offline-tests');
  const create = vi.fn().mockResolvedValue(session);
  const retrieve = vi.fn().mockResolvedValue(session);
  const expire = vi.fn().mockResolvedValue({ ...session, status: 'expired' });
  sdk.checkout.sessions.create = create;
  sdk.checkout.sessions.retrieve = retrieve;
  sdk.checkout.sessions.expire = expire;
  return {
    sdk,
    create,
    retrieve,
    expire,
    provider: createStripePaymentProvider({
      secretKey: 'placeholder-for-offline-tests',
      returnUrl: 'https://example.invalid/paid',
      client: sdk,
    }),
  };
}
const request = {
  idempotencyKey: 'checkout-invented',
  businessId: 'business-invented',
  checkoutId: 'checkout-invented',
  jobId: 'job-invented',
  amountPence: 12000,
  currency: 'GBP' as const,
  expiresAt: new Date(now.getTime() + 1800000),
};

describe('Stripe provider (no network)', () => {
  it('creates card Checkout in GBP with the existing expiry and scoped retry key', async () => {
    const { provider, create } = setup();
    expect(await provider.requestPayment(request)).toMatchObject({
      reference: session.id,
      status: 'pending',
      amountPence: 12000,
      expiresAt: request.expiresAt,
    });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'payment',
        allowed_payment_method_types: ['card'],
        expires_at: session.expires_at,
        metadata: { businessId: request.businessId, jobId: request.jobId, checkoutId: request.checkoutId },
        line_items: [
          expect.objectContaining({
            price_data: expect.objectContaining({ currency: 'gbp', unit_amount: 12000 }),
          }),
        ],
      }),
      { idempotencyKey: 'business-invented:checkout-invented' },
    );
    await expect(provider.requestPayment({ ...request, amountPence: 1.5 })).rejects.toThrow();
    await expect(provider.requestPayment({ ...request, businessId: undefined })).rejects.toThrow();
  });
  // Intent: a customer who leaves the card page without paying returns to their quote told nothing
  // was taken: the back link never goes to the return address, which says they paid.
  it('sends a customer who leaves Checkout to the cancel address, and shows no back link without one', async () => {
    const { provider, create } = setup();
    const returnUrl = 'https://example.invalid/quote/token?paid=1';
    await provider.requestPayment({
      ...request,
      returnUrl,
      cancelUrl: 'https://example.invalid/quote/token?paid=0',
    });
    expect(create.mock.calls[0]![0]).toMatchObject({
      success_url: returnUrl,
      cancel_url: 'https://example.invalid/quote/token?paid=0',
    });
    await provider.requestPayment({ ...request, idempotencyKey: 'checkout-invented-2', returnUrl });
    expect(create.mock.calls[1]![0]).not.toHaveProperty('cancel_url');
  });

  // Intent: docs/deploy.md, "Money fixes": a carried-over balance is voided only once its pay link
  // can take no more money, including through a checkout the customer opened from it before.
  describe('withdrawing a balance link', () => {
    const link = {
      id: 'plink_invented',
      url: 'https://buy.example.invalid',
      active: true,
      metadata: { amountPence: '12000' },
    };
    const opened = { ...session, id: 'cs_opened', payment_link: link.id };
    const paid = {
      ...opened,
      status: 'complete',
      payment_status: 'paid',
      payment_intent: { latest_charge: { created: now.getTime() / 1000 } },
    };
    /** The link's checkouts as Stripe lists them, by status. */
    const listing = (sdk: Stripe, byStatus: () => Partial<Record<'open' | 'complete', object[]>>) => {
      sdk.checkout.sessions.list = vi.fn().mockImplementation((query: { status: 'open' | 'complete' }) => ({
        async *[Symbol.asyncIterator]() {
          yield* byStatus()[query.status] ?? [];
        },
      })) as never;
    };

    it('deactivates the link and expires the checkouts already opened from it', async () => {
      const { provider, sdk, expire } = setup();
      sdk.paymentLinks.retrieve = vi
        .fn()
        .mockResolvedValueOnce(link)
        .mockResolvedValue({ ...link, active: false });
      sdk.paymentLinks.update = vi.fn().mockResolvedValue({ ...link, active: false });
      listing(sdk, () => ({ open: [opened] }));
      expect(await provider.cancelPayment(link.id)).toMatchObject({
        reference: link.id,
        status: 'cancelled',
      });
      expect(sdk.paymentLinks.update).toHaveBeenCalledWith(link.id, { active: false });
      expect(expire).toHaveBeenCalledWith('cs_opened');
    });

    it('answers paid when the customer pays an opened checkout before it expires', async () => {
      const { provider, sdk, expire, retrieve } = setup();
      sdk.paymentLinks.retrieve = vi.fn().mockResolvedValue(link);
      sdk.paymentLinks.update = vi.fn().mockResolvedValue({ ...link, active: false });
      let paidNow = false;
      listing(sdk, () => (paidNow ? { complete: [paid] } : { open: [opened] }));
      expire.mockImplementation(async () => {
        paidNow = true;
        throw new Stripe.errors.StripeInvalidRequestError({ type: 'invalid_request_error', message: 'paid' });
      });
      retrieve.mockResolvedValue(paid);
      expect(await provider.cancelPayment(link.id)).toMatchObject({
        reference: link.id,
        status: 'succeeded',
      });
    });
  });

  it('keeps balance links payable after the invoice due date and stops after one payment', async () => {
    const { provider, sdk, retrieve } = setup();
    const link = {
      id: 'plink_invented',
      url: 'https://buy.example.invalid',
      active: true,
      metadata: { amountPence: '12000' },
    };
    sdk.prices.create = vi.fn().mockResolvedValue({ id: 'price_invented' });
    sdk.paymentLinks.create = vi.fn().mockResolvedValue(link);
    sdk.paymentLinks.retrieve = vi.fn().mockResolvedValue(link);
    const list = vi.fn().mockImplementation(() => ({ async *[Symbol.asyncIterator]() {} }));
    sdk.checkout.sessions.list = list;
    const asked = await provider.requestPayment({
      ...request,
      invoiceId: 'invoice-invented',
      expiresAt: undefined,
    });
    expect(asked).toMatchObject({ reference: link.id, expiresAt: null, payUrl: link.url });
    expect(sdk.paymentLinks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        restrictions: { completed_sessions: { limit: 1 } },
        payment_method_types: ['card'],
        metadata: expect.objectContaining({ invoiceId: 'invoice-invented', businessId: request.businessId }),
      }),
      { idempotencyKey: 'business-invented:checkout-invented' },
    );
    expect((await provider.getPayment(link.id))?.status).toBe('pending');
    const paid = {
      ...session,
      payment_status: 'paid',
      status: 'complete',
      payment_link: link.id,
      payment_intent: { latest_charge: { created: now.getTime() / 1000 } },
    };
    list.mockImplementation(() => ({
      async *[Symbol.asyncIterator]() {
        yield paid;
      },
    }));
    retrieve.mockResolvedValue(paid);
    expect(await provider.getPayment(link.id)).toMatchObject({
      reference: link.id,
      status: 'succeeded',
      succeededAt: now,
      expiresAt: null,
    });
    const secret = 'invented-offline-secret';
    const rawBody = JSON.stringify({
      id: 'evt_balance',
      type: 'checkout.session.completed',
      created: now.getTime() / 1000,
      data: { object: paid },
    });
    const signature = sdk.webhooks.generateTestHeaderString({
      payload: rawBody,
      secret,
      timestamp: now.getTime() / 1000,
    });
    expect(provider.readWebhook({ rawBody, signature, secret, now })).toMatchObject({
      reference: link.id,
      type: 'payment.succeeded',
    });
  });
  // Intent: the captain chose to record the provider's fees; Stripe reports one on the charge's balance transaction.
  it('reads the fee Stripe kept from the paid charge, in pounds only, and asks for it expanded', async () => {
    const { provider, retrieve } = setup();
    const paid = (balanceTransaction: unknown) => ({
      ...session,
      status: 'complete',
      payment_status: 'paid',
      payment_intent: {
        latest_charge: { created: now.getTime() / 1000, balance_transaction: balanceTransaction },
      },
    });
    retrieve.mockResolvedValueOnce(paid({ fee: 191, currency: 'gbp' }));
    expect(await provider.getPayment(session.id)).toMatchObject({ status: 'succeeded', feePence: 191 });
    expect(retrieve).toHaveBeenCalledWith(session.id, {
      expand: ['payment_intent.latest_charge.balance_transaction'],
    });
    retrieve.mockResolvedValueOnce(paid({ fee: 191, currency: 'eur' }));
    expect((await provider.getPayment(session.id))?.feePence).toBeUndefined();
    retrieve.mockResolvedValueOnce(paid('txn_not_expanded'));
    expect((await provider.getPayment(session.id))?.feePence).toBeUndefined();
  });

  // Intent: the captain chose Stripe notifications so a fee captured after the payment succeeded is booked as soon as Stripe has it.
  it('reads a charge.updated that carries a fee as the fee being ready, and finds the hosted payment it belongs to', async () => {
    const { provider, sdk } = setup();
    const secret = 'invented-offline-secret';
    const charge = {
      id: 'ch_invented',
      status: 'succeeded',
      currency: 'gbp',
      amount: 12000,
      payment_intent: 'pi_hosted',
      balance_transaction: 'txn_invented',
      metadata: { businessId: request.businessId },
    };
    const deliver = (object: unknown) => {
      const rawBody = JSON.stringify({
        id: 'evt_charge',
        type: 'charge.updated',
        created: now.getTime() / 1000,
        data: { object },
      });
      const signature = sdk.webhooks.generateTestHeaderString({
        payload: rawBody,
        secret,
        timestamp: now.getTime() / 1000,
      });
      return provider.readWebhook({ rawBody, signature, secret, now });
    };
    expect(deliver(charge)).toEqual({
      id: 'evt_charge',
      type: 'payment.fee_ready',
      reference: 'pi_hosted',
      amountPence: 12000,
      businessId: request.businessId,
      occurredAt: now,
    });
    // No balance transaction yet, or no business to book it to, says nothing.
    expect(deliver({ ...charge, balance_transaction: null })).toBe('ignored');
    expect(deliver({ ...charge, metadata: {} })).toBe('ignored');
    sdk.paymentIntents.retrieve = vi.fn().mockResolvedValue({
      id: 'pi_hosted',
      metadata: { businessId: request.businessId },
      latest_charge: {
        created: now.getTime() / 1000,
        balance_transaction: { fee: 191, currency: 'gbp', created: now.getTime() / 1000 },
      },
    });
    sdk.checkout.sessions.list = vi.fn().mockResolvedValue({ data: [{ ...session, payment_link: null }] });
    expect(await provider.chargeFee!('pi_hosted')).toEqual({
      reference: session.id,
      feePence: 191,
      feeAt: now,
    });
    expect(sdk.paymentIntents.retrieve).toHaveBeenCalledWith('pi_hosted', {
      expand: ['latest_charge.balance_transaction'],
    });
  });

  it('expires unpaid sessions and leaves paid sessions alone', async () => {
    const { provider, retrieve, expire } = setup();
    expect((await provider.cancelPayment(session.id))?.status).toBe('cancelled');
    retrieve.mockResolvedValue({
      ...session,
      status: 'complete',
      payment_status: 'paid',
      payment_intent: { latest_charge: { created: now.getTime() / 1000 } },
    });
    expect(await provider.cancelPayment(session.id)).toMatchObject({ status: 'succeeded', succeededAt: now });
    expect(expire).toHaveBeenCalledTimes(1);
  });
  it('verifies raw signatures and rejects tampering, stale/future signatures and wrong secrets', () => {
    const { provider, sdk } = setup();
    const rawBody = JSON.stringify({
      id: 'evt_invented',
      type: 'checkout.session.completed',
      created: now.getTime() / 1000,
      data: { object: { ...session, payment_status: 'paid' } },
    });
    const secret = 'invented-offline-webhook-secret';
    const sign = (timestamp = now.getTime() / 1000) =>
      sdk.webhooks.generateTestHeaderString({ payload: rawBody, secret, timestamp });
    const delivery = { rawBody, signature: sign(), secret, now };
    expect(provider.readWebhook(delivery)).toMatchObject({
      id: 'evt_invented',
      type: 'payment.succeeded',
      reference: session.id,
      businessId: request.businessId,
    });
    for (const change of [
      { rawBody: `${rawBody} ` },
      { secret: 'wrong' },
      { signature: null },
      { signature: sign(now.getTime() / 1000 - 301) },
      { signature: sign(now.getTime() / 1000 + 301) },
    ])
      expect(provider.readWebhook({ ...delivery, ...change })).toBeNull();
    const unpaid = rawBody.replace('paid"', 'unpaid"');
    expect(
      provider.readWebhook({
        ...delivery,
        rawBody: unpaid,
        signature: sdk.webhooks.generateTestHeaderString({
          payload: unpaid,
          secret,
          timestamp: now.getTime() / 1000,
        }),
      }),
    ).toBe('ignored');
  });
  it('maps expiry and failure without claiming payment', () => {
    const { provider, sdk } = setup();
    for (const [type, expected] of [
      ['checkout.session.expired', 'payment.expired'],
      ['checkout.session.async_payment_failed', 'payment.failed'],
    ]) {
      const rawBody = JSON.stringify({
        id: 'evt_invented',
        type,
        created: now.getTime() / 1000,
        data: { object: session },
      });
      const secret = 'invented-offline-secret';
      const signature = sdk.webhooks.generateTestHeaderString({
        payload: rawBody,
        secret,
        timestamp: now.getTime() / 1000,
      });
      expect(provider.readWebhook({ rawBody, secret, signature, now })).toMatchObject({ type: expected });
    }
  });
  // Intent: HAO-1774 part effect-keys. A hosted payment's outcome carries the key it was asked under,
  // so a payment whose reference was never saved is still found by it.
  it('tells a hosted payment’s outcome with the key it was asked under', () => {
    const { provider, sdk } = setup();
    const secret = 'invented-offline-secret';
    const keyed = {
      ...session,
      payment_status: 'paid',
      metadata: { ...session.metadata, checkoutId: request.checkoutId },
    };
    const deliver = (type: string) => {
      const rawBody = JSON.stringify({
        id: 'evt_keyed',
        type,
        created: now.getTime() / 1000,
        data: { object: keyed },
      });
      const signature = sdk.webhooks.generateTestHeaderString({
        payload: rawBody,
        secret,
        timestamp: now.getTime() / 1000,
      });
      return provider.readWebhook({ rawBody, signature, secret, now });
    };
    expect(deliver('checkout.session.completed')).toMatchObject({
      type: 'payment.succeeded',
      reference: session.id,
      checkoutId: request.checkoutId,
    });
    expect(deliver('checkout.session.expired')).toMatchObject({
      type: 'payment.expired',
      checkoutId: request.checkoutId,
    });
  });

  // Intent: HAO-1774 part effect-keys. The landlord plan's card page keeps the key it was opened under,
  // and reading the page tells it back with the page's address while it is open.
  it('keeps a card page’s key with the page and reads it back', async () => {
    const { provider, create, retrieve } = setup();
    const pageKey = 'plan-card:plan-1:charge-1:0';
    const page = {
      ...session,
      id: 'cs_page',
      metadata: {
        businessId: request.businessId,
        flow: 'card_page',
        planId: 'plan-1',
        chargeId: 'charge-1',
        pageKey,
      },
    };
    create.mockResolvedValueOnce(page);
    await provider.cards!.openPage({
      idempotencyKey: pageKey,
      businessId: request.businessId,
      planId: 'plan-1',
      chargeId: 'charge-1',
      amountPence: 3000,
      currency: 'GBP',
      customerRef: null,
      successUrl: 'https://example.invalid/done',
      cancelUrl: 'https://example.invalid/cancelled',
    });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ metadata: page.metadata }), {
      idempotencyKey: `${request.businessId}:${pageKey}`,
    });
    retrieve.mockResolvedValueOnce(page);
    expect(await provider.cards!.readPage('cs_page')).toEqual({
      planId: 'plan-1',
      chargeId: 'charge-1',
      key: pageKey,
      status: 'open',
      card: null,
      payment: null,
      url: session.url,
    });
  });
  it('maps signed refund confirmation back to the approved request and ignores pending refunds', () => {
    const { provider, sdk } = setup();
    const refundRequest = {
      idempotencyKey: 'attempt',
      businessId: request.businessId,
      jobId: request.jobId,
      ledgerKey: 'exception',
      amountPence: 5000,
      currency: 'GBP',
      paymentReferences: [session.id],
    };
    const secret = 'invented-offline-secret';
    const read = (status: string) => {
      const rawBody = JSON.stringify({
        id: 'evt_refund',
        type: 'refund.updated',
        created: now.getTime() / 1000,
        data: { object: { id: 're_invented', status, metadata: { request: JSON.stringify(refundRequest) } } },
      });
      const signature = sdk.webhooks.generateTestHeaderString({
        payload: rawBody,
        secret,
        timestamp: now.getTime() / 1000,
      });
      return provider.readWebhook({ rawBody, signature, secret, now });
    };
    expect(read('succeeded')).toMatchObject({ type: 'payment.refunded', amountPence: 5000, refundRequest });
    expect(read('pending')).toBe('ignored');
    expect(read('failed')).toBe('ignored');
  });
  // Intent: a refused payment on the way to booking is recorded with why. The attempt ends nothing:
  // the Checkout session stays open for another card.
  const attempt = (lastPaymentError: object, metadata: object = {}) => {
    const { provider, sdk } = setup();
    const secret = 'invented-offline-secret';
    const rawBody = JSON.stringify({
      id: 'evt_declined',
      type: 'payment_intent.payment_failed',
      created: now.getTime() / 1000,
      data: {
        object: {
          id: 'pi_invented',
          currency: 'gbp',
          amount: 12000,
          metadata: { businessId: request.businessId, checkoutId: request.checkoutId, ...metadata },
          last_payment_error: { type: 'card_error', ...lastPaymentError },
        },
      },
    });
    const signature = sdk.webhooks.generateTestHeaderString({
      payload: rawBody,
      secret,
      timestamp: now.getTime() / 1000,
    });
    return provider.readWebhook({ rawBody, signature, secret, now });
  };
  it.each([
    [{ code: 'card_declined', decline_code: 'insufficient_funds' }, 'insufficient_funds'],
    [{ code: 'expired_card', decline_code: 'expired_card' }, 'expired_card'],
    [{ code: 'incorrect_cvc' }, 'incorrect_details'],
    [{ code: 'payment_intent_authentication_failure' }, 'authentication_failed'],
    [{ code: 'processing_error' }, 'processing_error'],
    [{ code: 'card_declined', decline_code: 'withdrawal_count_limit_exceeded' }, 'limit_exceeded'],
    [{ code: 'card_declined', decline_code: 'transaction_not_allowed' }, 'not_supported'],
    // A bank's word on the card or its holder is never kept apart from any other decline.
    [{ code: 'card_declined', decline_code: 'stolen_card' }, 'declined'],
    [{ code: 'card_declined', decline_code: 'fraudulent' }, 'declined'],
    [{ code: 'card_declined', decline_code: 'generic_decline' }, 'declined'],
    [{ code: 'resource_missing' }, 'other'],
  ])('reads a declined card attempt %j as %s', (error, reason) => {
    expect(attempt(error)).toEqual({
      id: 'evt_declined',
      type: 'payment.declined',
      reference: 'pi_invented',
      amountPence: 12000,
      businessId: request.businessId,
      checkoutId: request.checkoutId,
      declineReason: reason,
      occurredAt: now,
    });
  });
  it('does not read a declined attempt on a balance invoice', () => {
    expect(attempt({ code: 'card_declined' }, { invoiceId: 'invoice-invented' })).toBe('ignored');
  });
  it('keeps a partially failed refund pending and retries only the failed portion', async () => {
    const { provider, sdk, retrieve } = setup();
    const charges = [
      { id: 'ch_a', paid: true, currency: 'gbp', amount: 8000, amount_refunded: 0 },
      { id: 'ch_b', paid: true, currency: 'gbp', amount: 4000, amount_refunded: 0 },
    ];
    const refunds: Stripe.Refund[] = [];
    retrieve.mockImplementation(async (id: string) => ({
      ...session,
      payment_intent: { latest_charge: charges[id === 'cs_a' ? 0 : 1] },
    }));
    sdk.refunds.list = vi.fn().mockImplementation(({ charge }: { charge: string }) => ({
      async *[Symbol.asyncIterator]() {
        yield* refunds.filter((refund) => refund.charge === charge);
      },
    }));
    const create = vi
      .fn()
      .mockImplementation(async (input: { charge: string; amount: number; metadata: Stripe.Metadata }) => {
        const failed = input.charge === 'ch_b' && refunds.length === 1;
        const refund = {
          ...input,
          id: `re_${refunds.length}`,
          status: failed ? 'failed' : 'succeeded',
          created: now.getTime() / 1000,
          failure_reason: failed ? 'insufficient_funds' : null,
        } as Stripe.Refund;
        refunds.push(refund);
        if (!failed) charges.find((charge) => charge.id === input.charge)!.amount_refunded += input.amount;
        return refund;
      });
    sdk.refunds.create = create;
    const refundRequest = {
      idempotencyKey: 'attempt',
      businessId: request.businessId,
      jobId: request.jobId,
      ledgerKey: 'exception',
      amountPence: 10000,
      currency: 'GBP' as const,
      paymentReferences: ['cs_a', 'cs_b'],
    };
    expect(await provider.refundPayment(refundRequest)).toMatchObject({ status: 'pending' });
    expect(await provider.refundPayment(refundRequest)).toMatchObject({
      status: 'succeeded',
      amountPence: 10000,
    });
    expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ charge: 'ch_b', amount: 2000 }), {
      idempotencyKey: 'business-invented:attempt:ch_b:1',
    });
    expect(charges.map((charge) => charge.amount_refunded)).toEqual([8000, 2000]);
  });
  it('splits refunds across this job’s charges and recovers a partial retry without refunding twice', async () => {
    const { provider, sdk, retrieve } = setup();
    const refunds: Stripe.Refund[] = [];
    const charges = [
      { id: 'ch_a', paid: true, currency: 'gbp', amount: 8000, amount_refunded: 0 },
      { id: 'ch_b', paid: true, currency: 'gbp', amount: 4000, amount_refunded: 0 },
    ];
    retrieve.mockImplementation(async (id: string) => ({
      ...session,
      payment_intent: { latest_charge: charges[id === 'cs_a' ? 0 : 1] },
    }));
    sdk.refunds.list = vi.fn().mockImplementation(({ charge }: { charge: string }) => ({
      async *[Symbol.asyncIterator]() {
        yield* refunds.filter((refund) => refund.charge === charge);
      },
    }));
    const createRefund = vi
      .fn()
      .mockImplementation(async (input: { charge: string; amount: number; metadata: Stripe.Metadata }) => {
        if (input.charge === 'ch_b' && refunds.length === 1) throw new Error('connection interrupted');
        const refund = {
          id: `re_${input.charge}`,
          ...input,
          status: 'succeeded',
          created: now.getTime() / 1000,
        } as Stripe.Refund;
        refunds.push(refund);
        charges.find((charge) => charge.id === input.charge)!.amount_refunded += input.amount;
        return refund;
      });
    sdk.refunds.create = createRefund;
    const refundRequest = {
      ...request,
      idempotencyKey: 'attempt-invented',
      ledgerKey: 'exception-invented',
      amountPence: 10000,
      paymentReferences: ['cs_a', 'cs_b'],
    };
    await expect(provider.refundPayment(refundRequest)).rejects.toThrow('connection interrupted');
    createRefund.mockImplementation(
      async (input: { charge: string; amount: number; metadata: Stripe.Metadata }) => {
        const refund = {
          id: 're_b',
          ...input,
          status: 'succeeded',
          created: now.getTime() / 1000,
        } as Stripe.Refund;
        refunds.push(refund);
        charges[1]!.amount_refunded += input.amount;
        return refund;
      },
    );
    expect(await provider.refundPayment(refundRequest)).toMatchObject({
      status: 'succeeded',
      amountPence: 10000,
    });
    expect(await provider.refundPayment(refundRequest)).toMatchObject({
      status: 'succeeded',
      amountPence: 10000,
    });
    expect(createRefund).toHaveBeenCalledTimes(3);
    // Intent: HAO-1848's review, a refund for more than the charges have left is refused before
    // anything is sent, as a definite failure, so the desk says nothing went back and no refund waits.
    expect(
      await provider.refundPayment({ ...refundRequest, idempotencyKey: 'another', amountPence: 3000 }),
    ).toEqual({
      reference: '',
      amountPence: 3000,
      status: 'failed',
      failure: 'exceeds_payments',
      succeededAt: null,
    });
    expect(createRefund).toHaveBeenCalledTimes(3);
    await expect(provider.refundPayment({ ...refundRequest, businessId: 'other' })).rejects.toThrow(
      'another job',
    );
  });

  // Intent: HAO-1774 part effect-keys. Recovery of a refund or charge whose answer was lost reads what
  // Stripe holds under its key and never creates: a refund made only in part is named with what it made
  // once every part is final (nothing sends the rest under that key), and not while a part is still
  // being made; the whole amount is named, and every part refused is a refusal.
  describe('reading what Stripe holds under a key', () => {
    const split = (made: Array<{ charge: string; amount: number; status: Stripe.Refund['status'] }>) => {
      const { provider, sdk, retrieve } = setup();
      const charges = [
        { id: 'ch_a', paid: true, currency: 'gbp', amount: 8000, amount_refunded: 0 },
        { id: 'ch_b', paid: true, currency: 'gbp', amount: 4000, amount_refunded: 0 },
      ];
      // `cs_gone` is a payment whose session Stripe holds without a paid charge.
      retrieve.mockImplementation(async (id: string) => ({
        ...session,
        payment_intent: id === 'cs_gone' ? null : { latest_charge: charges[id === 'cs_a' ? 0 : 1] },
      }));
      const metadata: Stripe.Metadata = { attempt: 'attempt-read' };
      const refunds = made.map(
        (refund, index) =>
          ({
            ...refund,
            id: `re_${index}`,
            created: now.getTime() / 1000 + index,
            metadata,
            failure_reason: refund.status === 'failed' ? 'insufficient_funds' : null,
          }) as Stripe.Refund,
      );
      const list = vi.fn().mockImplementation(({ charge }: { charge: string }) => ({
        async *[Symbol.asyncIterator]() {
          yield* refunds.filter((refund) => refund.charge === charge);
        },
      }));
      sdk.refunds.list = list;
      const create = vi.fn();
      sdk.refunds.create = create;
      return { provider, create, list };
    };
    const asked = {
      idempotencyKey: 'attempt-read',
      businessId: request.businessId,
      jobId: request.jobId,
      ledgerKey: 'exception-read',
      amountPence: 10000,
      currency: 'GBP' as const,
      paymentReferences: ['cs_a', 'cs_b'],
    };

    it('names a split refund made only in part as failed, with what its final parts made', async () => {
      const { provider, create } = split([
        { charge: 'ch_a', amount: 8000, status: 'succeeded' },
        { charge: 'ch_b', amount: 2000, status: 'failed' },
      ]);
      expect(await provider.findRefund!(asked)).toEqual({
        reference: 're_0',
        amountPence: 10000,
        status: 'failed',
        failure: 'insufficient_funds',
        succeededAt: now,
        madePence: 8000,
      });
      expect(create).not.toHaveBeenCalled();
    });

    it('names nothing while a part of a split refund is still being made', async () => {
      const { provider, create } = split([{ charge: 'ch_a', amount: 8000, status: 'pending' }]);
      expect(await provider.findRefund!(asked)).toBeNull();
      expect(create).not.toHaveBeenCalled();
    });

    it('names the whole refund once every part is made, at the last part’s time', async () => {
      const { provider, create } = split([
        { charge: 'ch_a', amount: 8000, status: 'succeeded' },
        { charge: 'ch_b', amount: 2000, status: 'succeeded' },
      ]);
      expect(await provider.findRefund!(asked)).toEqual({
        reference: 're_0,re_1',
        amountPence: 10000,
        status: 'succeeded',
        failure: null,
        succeededAt: new Date(now.getTime() + 1000),
      });
      expect(create).not.toHaveBeenCalled();
    });

    it('names a refusal when every part was refused', async () => {
      const { provider } = split([{ charge: 'ch_a', amount: 8000, status: 'failed' }]);
      expect(await provider.findRefund!(asked)).toMatchObject({
        status: 'failed',
        amountPence: 10000,
        failure: 'insufficient_funds',
      });
    });

    // Intent: HAO-1848's review, on rolling back. Whether a refund spent a held payment is read from
    // what Stripe holds on that payment's charge, in one read of it for every key: a part not yet
    // settled drew on it, and a part refused did not.
    it('names the keys whose refund drew on a payment, in one read of its charge, and never refunds', async () => {
      const { provider, create, list } = split([
        { charge: 'ch_a', amount: 8000, status: 'pending' },
        { charge: 'ch_b', amount: 2000, status: 'failed' },
      ]);
      const read = {
        businessId: asked.businessId,
        jobId: asked.jobId,
        idempotencyKeys: [asked.idempotencyKey, 'another'],
      };
      expect(await provider.refundDrewOn!({ ...read, paymentReference: 'cs_a' })).toEqual([
        asked.idempotencyKey,
      ]);
      expect(list).toHaveBeenCalledTimes(1);
      expect(await provider.refundDrewOn!({ ...read, paymentReference: 'cs_b' })).toEqual([]);
      expect(create).not.toHaveBeenCalled();
    });

    // Intent: HAO-1848's review. A payment whose paid charge Stripe cannot find says nothing of what was
    // taken from it: it is unknown, never unspent, and a refund with a part that may sit there is not
    // refused though every part found was.
    it('says nothing of a payment whose charge it cannot find', async () => {
      const { provider } = split([{ charge: 'ch_b', amount: 2000, status: 'failed' }]);
      expect(
        await provider.refundDrewOn!({
          businessId: asked.businessId,
          jobId: asked.jobId,
          idempotencyKeys: [asked.idempotencyKey],
          paymentReference: 'cs_gone',
        }),
      ).toBeNull();
      expect(await provider.findRefund!({ ...asked, paymentReferences: ['cs_gone', 'cs_b'] })).toBeNull();
      expect(await provider.findRefund!({ ...asked, paymentReferences: ['cs_b'] })).toMatchObject({
        status: 'failed',
      });
    });

    // Intent: HAO-1848's review, on rolling back. A first press claims a refund's key only when Stripe
    // holds no part under it on any payment of the job: a part made, not yet settled or refused counts,
    // and a payment whose charge it cannot find leaves that unknown.
    it.each(['succeeded', 'pending', 'failed'] as const)(
      'says a refund was asked under the key when one part of it is %s, and never refunds',
      async (status) => {
        const { provider, create } = split([{ charge: 'ch_b', amount: 2000, status }]);
        expect(await provider.refundAsked!(asked)).toBe(true);
        expect(create).not.toHaveBeenCalled();
      },
    );

    it('says no refund was asked under the key only once it read every payment’s charge', async () => {
      const { provider, list } = split([{ charge: 'ch_b', amount: 2000, status: 'failed' }]);
      expect(await provider.refundAsked!({ ...asked, idempotencyKey: 'another' })).toBe(false);
      expect(list.mock.calls.map(([read]) => read.charge)).toEqual(['ch_a', 'ch_b']);
      expect(
        await provider.refundAsked!({
          ...asked,
          idempotencyKey: 'another',
          paymentReferences: ['cs_a', 'cs_gone'],
        }),
      ).toBeNull();
    });

    it('finds a saved card’s charge by what it was for, and never charges', async () => {
      const { provider, sdk } = setup();
      const intent = {
        id: 'pi_saved',
        status: 'succeeded',
        created: now.getTime() / 1000,
        metadata: {
          businessId: request.businessId,
          flow: 'saved_card',
          planId: 'plan-1',
          chargeId: 'charge-1',
        },
        latest_charge: { created: now.getTime() / 1000 },
      };
      sdk.paymentIntents.list = vi.fn().mockImplementation(() => ({
        async *[Symbol.asyncIterator]() {
          yield intent;
        },
      }));
      const create = vi.fn();
      sdk.paymentIntents.create = create;
      const charge = {
        idempotencyKey: 'plan-charge:charge-1:0:pm_1',
        businessId: request.businessId,
        about: { planId: 'plan-1', chargeId: 'charge-1' },
        amountPence: 3000,
        currency: 'GBP' as const,
        card: { customerRef: 'cus_1', methodRef: 'pm_1' },
        description: 'Handy Services landlord plan',
      };
      expect(await provider.cards!.findCharge!(charge)).toMatchObject({
        status: 'succeeded',
        reference: 'pi_saved',
      });
      expect(
        await provider.cards!.findCharge!({ ...charge, about: { planId: 'plan-1', chargeId: 'charge-2' } }),
      ).toBeNull();
      expect(create).not.toHaveBeenCalled();
    });

    // HAO-1774 part effect-keys: a job stays unbooked while a charge still being taken has no answer, so
    // a charge the bank refused after taking it must read as the answer it is, or the job waits for good.
    it('names a checkout’s charge the bank refused after taking it as declined, but not a plan charge’s earlier try', async () => {
      const { provider, sdk } = setup();
      const refused = (id: string, about: Record<string, string>) => ({
        id,
        status: 'requires_payment_method',
        created: now.getTime() / 1000,
        metadata: { businessId: request.businessId, flow: 'saved_card', ...about },
        last_payment_error: { code: 'card_declined', decline_code: 'insufficient_funds' },
        latest_charge: null,
      });
      sdk.paymentIntents.list = vi.fn().mockImplementation(() => ({
        async *[Symbol.asyncIterator]() {
          yield refused('pi_checkout', { jobId: 'job-1', checkoutId: 'checkout-1' });
          yield refused('pi_plan', { planId: 'plan-1', chargeId: 'charge-1' });
        },
      }));
      const create = vi.fn();
      sdk.paymentIntents.create = create;
      const charge = {
        idempotencyKey: 'landlord-booking:checkout-1',
        businessId: request.businessId,
        about: { jobId: 'job-1', checkoutId: 'checkout-1' },
        amountPence: 5000,
        currency: 'GBP' as const,
        card: { customerRef: 'cus_1', methodRef: 'pm_1' },
        description: 'Handy Services booking deposit',
      };
      expect(await provider.cards!.findCharge!(charge)).toEqual({
        status: 'declined',
        reference: 'pi_checkout',
        reason: 'insufficient_funds',
      });
      expect(
        await provider.cards!.findCharge!({
          ...charge,
          idempotencyKey: 'plan-charge:charge-1:1:pm_1',
          about: { planId: 'plan-1', chargeId: 'charge-1' },
        }),
      ).toBeNull();
      expect(create).not.toHaveBeenCalled();
    });
  });
});
