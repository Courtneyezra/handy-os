/**
 * Bookings paid on the quote page through the Stripe adapter: one PaymentIntent per booking attempt,
 * confirmed by the page's card fields (Payment Element) or its wallet button (Express Checkout
 * Element), never a hosted Checkout session. No network: the SDK's operations are mocked and its own
 * generator signs the webhooks.
 */
import Stripe from 'stripe';
import { describe, expect, it, vi } from 'vitest';
import { createFakePaymentProvider, fakeReferenceOfSecret } from './provider';
import { createStripePaymentProvider } from './stripe';

const now = new Date('2026-10-07T08:00:00Z');
const secret = 'whsec_invented';
const metadata = {
  businessId: 'business-invented',
  jobId: 'job-invented',
  checkoutId: 'checkout-invented',
  flow: 'in_page',
};
const intent = {
  id: 'pi_invented',
  currency: 'gbp',
  amount: 6000,
  amount_received: 0,
  status: 'requires_payment_method',
  client_secret: 'pi_invented_secret_invented',
  created: now.getTime() / 1000,
  latest_charge: null,
  metadata,
};
const request = {
  idempotencyKey: 'checkout-invented',
  businessId: 'business-invented',
  checkoutId: 'checkout-invented',
  jobId: 'job-invented',
  amountPence: 6000,
  currency: 'GBP' as const,
  expiresAt: new Date(now.getTime() + 1_860_000),
  returnUrl: 'https://example.invalid/quote/token?paid=1',
};

function setup(publishableKey: string | undefined = 'pk_test_invented') {
  const sdk = new Stripe('placeholder-for-offline-tests');
  const create = vi.fn().mockResolvedValue(intent);
  const retrieve = vi.fn().mockResolvedValue(intent);
  const cancel = vi.fn().mockResolvedValue({ ...intent, status: 'canceled' });
  const session = vi.fn();
  sdk.paymentIntents.create = create;
  sdk.paymentIntents.retrieve = retrieve;
  sdk.paymentIntents.cancel = cancel;
  sdk.checkout.sessions.create = session;
  const provider = createStripePaymentProvider({
    secretKey: 'placeholder-for-offline-tests',
    returnUrl: 'https://example.invalid/paid',
    client: sdk,
    ...(publishableKey ? { publishableKey } : {}),
  });
  const deliver = (type: string, object: object) => {
    const rawBody = JSON.stringify({
      id: 'evt_invented',
      object: 'event',
      type,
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
  return { provider, create, retrieve, cancel, session, deliver };
}

describe('Stripe bookings paid on the page (no network)', () => {
  it('takes bookings on the page only when it has the publishable key', () => {
    expect(setup().provider.inPage?.publishableKey).toBe('pk_test_invented');
    expect(setup('').provider.inPage).toBeUndefined();
  });

  it('refuses a booking it is not configured for, and creates nothing, hosted or not', async () => {
    const { provider, create, session } = setup('');
    await expect(provider.requestPayment(request)).rejects.toThrow('not configured');
    expect(create).not.toHaveBeenCalled();
    expect(session).not.toHaveBeenCalled();
  });

  it('creates a card-only GBP intent for the checkout amount, marked as paid on the page', async () => {
    const { provider, create, session } = setup();
    expect(await provider.requestPayment(request)).toEqual({
      reference: 'pi_invented',
      status: 'pending',
      amountPence: 6000,
      payUrl: request.returnUrl,
      succeededAt: null,
      expiresAt: request.expiresAt,
      clientSecret: 'pi_invented_secret_invented',
    });
    expect(create).toHaveBeenCalledWith(
      {
        amount: 6000,
        currency: 'gbp',
        allowed_payment_method_types: ['card'],
        description: 'Handy Services booking',
        metadata,
      },
      { idempotencyKey: 'business-invented:checkout-invented:in_page' },
    );
    expect(session).not.toHaveBeenCalled();
  });

  it('reads an intent created before card fields joined the wallet as its own', async () => {
    const { provider, retrieve, deliver } = setup();
    const legacy = { ...intent, metadata: { ...metadata, flow: 'wallet' } };
    retrieve.mockResolvedValue(legacy);
    expect(await provider.inPage!.secretFor('pi_invented')).toBe('pi_invented_secret_invented');
    expect(
      deliver('payment_intent.succeeded', { ...legacy, status: 'succeeded', amount_received: 6000 }),
    ).toMatchObject({ type: 'payment.succeeded', reference: 'pi_invented' });
  });

  it('gives the secret again only while the payment still waits', async () => {
    const { provider, retrieve } = setup();
    expect(await provider.inPage!.secretFor('pi_invented')).toBe('pi_invented_secret_invented');
    retrieve.mockResolvedValue({ ...intent, status: 'succeeded' });
    expect(await provider.inPage!.secretFor('pi_invented')).toBeNull();
    retrieve.mockResolvedValue({ ...intent, status: 'canceled' });
    expect(await provider.inPage!.secretFor('pi_invented')).toBeNull();
    expect(await provider.inPage!.secretFor('cs_invented')).toBeNull();
  });

  it('cancels a waiting intent and leaves a paid one alone', async () => {
    const { provider, retrieve, cancel } = setup();
    expect((await provider.cancelPayment('pi_invented'))?.status).toBe('cancelled');
    expect(cancel).toHaveBeenCalledWith('pi_invented');
    cancel.mockClear();
    retrieve.mockResolvedValue({
      ...intent,
      status: 'succeeded',
      latest_charge: { created: now.getTime() / 1000 + 5 },
    });
    expect(await provider.cancelPayment('pi_invented')).toMatchObject({
      status: 'succeeded',
      succeededAt: new Date(now.getTime() + 5000),
    });
    expect(cancel).not.toHaveBeenCalled();
  });

  it('reads the authoritative outcome when payment wins the race with a cancel', async () => {
    const { provider, retrieve, cancel } = setup();
    cancel.mockRejectedValue(
      new Stripe.errors.StripeInvalidRequestError({ type: 'invalid_request_error', message: 'paid' }),
    );
    retrieve.mockResolvedValueOnce(intent).mockResolvedValueOnce({ ...intent, status: 'succeeded' });
    expect((await provider.cancelPayment('pi_invented'))?.status).toBe('succeeded');
  });

  it('refuses to read an intent it did not create for the page, or another business’s', async () => {
    const { provider, retrieve } = setup();
    retrieve.mockResolvedValue({ ...intent, metadata: { ...metadata, flow: undefined } });
    await expect(provider.getPayment('pi_invented')).rejects.toThrow('not a booking paid on the page');
    const sdk = new Stripe('placeholder-for-offline-tests');
    sdk.paymentIntents.retrieve = vi.fn().mockResolvedValue(intent);
    const scoped = createStripePaymentProvider({
      secretKey: 'placeholder-for-offline-tests',
      returnUrl: 'https://example.invalid/paid',
      businessId: 'another-business',
      publishableKey: 'pk_test_invented',
      client: sdk,
    });
    await expect(scoped.getPayment('pi_invented')).rejects.toThrow('another business');
  });

  it('reads a paid intent as the payment succeeding, for what was received', () => {
    const { deliver } = setup();
    expect(
      deliver('payment_intent.succeeded', { ...intent, status: 'succeeded', amount_received: 6000 }),
    ).toEqual({
      id: 'evt_invented',
      type: 'payment.succeeded',
      reference: 'pi_invented',
      amountPence: 6000,
      businessId: 'business-invented',
      occurredAt: now,
    });
  });

  it('reads a cancelled intent as the payment ending, and a declined attempt as nothing', () => {
    const { deliver } = setup();
    expect(deliver('payment_intent.canceled', { ...intent, status: 'canceled' })).toMatchObject({
      type: 'payment.expired',
      reference: 'pi_invented',
    });
    expect(deliver('payment_intent.payment_failed', intent)).toBe('ignored');
  });

  it('ignores the intent of a hosted Checkout session, so a card payment is never read twice', () => {
    const { deliver } = setup();
    const hosted = { ...intent, status: 'succeeded', amount_received: 6000 };
    expect(
      deliver('payment_intent.succeeded', { ...hosted, metadata: { ...metadata, flow: undefined } }),
    ).toBe('ignored');
    expect(deliver('payment_intent.succeeded', { ...hosted, metadata: {} })).toBe('ignored');
    expect(deliver('payment_intent.succeeded', { ...hosted, currency: 'eur' })).toBe('ignored');
  });
});

describe('the fake provider’s bookings on the page', () => {
  const asked = { idempotencyKey: 'k', amountPence: 6000, currency: 'GBP' as const, jobId: 'j' };

  it('answers a booking with a secret, the same one on a retry, until it is paid; an invoice has a pay page', async () => {
    const fake = createFakePaymentProvider({ publishableKey: 'pk_test_fake', now: () => now });
    expect(fake.inPage?.publishableKey).toBe('pk_test_fake');
    const first = await fake.requestPayment(asked);
    expect(first.clientSecret).toBe(`${first.reference}_secret_fake`);
    expect(fakeReferenceOfSecret(first.clientSecret!)).toBe(first.reference);
    expect((await fake.requestPayment(asked)).clientSecret).toBe(first.clientSecret);
    expect(await fake.inPage!.secretFor(first.reference)).toBe(first.clientSecret);
    fake.settlePayment(first.reference, now);
    expect(await fake.inPage!.secretFor(first.reference)).toBeNull();
    const balance = await fake.requestPayment({ ...asked, idempotencyKey: 'other', invoiceId: 'i' });
    expect(balance.clientSecret).toBeUndefined();
    expect(balance.payUrl).toMatch(/^https:\/\/pay\.example\.invalid\//);
    expect(await fake.inPage!.secretFor(balance.reference)).toBeNull();
  });

  it('plays Stripe’s published test cards: success, a decline she can retry, and the bank’s check', async () => {
    const fake = createFakePaymentProvider({ now: () => now });
    const { reference } = await fake.requestPayment(asked);
    expect(fake.confirmInPage(reference, { card: '4000 0000 0000 0002' }, now)).toEqual({
      status: 'declined',
      message: 'Your card was declined.',
    });
    expect(fake.confirmInPage(reference, { card: '4000000000009995' }, now)).toMatchObject({
      status: 'declined',
      message: 'Your card has insufficient funds.',
    });
    expect((await fake.getPayment(reference))?.status).toBe('pending');
    expect(fake.confirmInPage(reference, { card: '4000002760003184' }, now)).toEqual({
      status: 'requires_action',
    });
    expect(
      fake.confirmInPage(reference, { card: '4000002760003184', authenticated: true }, now),
    ).toMatchObject({ status: 'succeeded', payment: { status: 'succeeded', succeededAt: now } });
    const other = await fake.requestPayment({ ...asked, idempotencyKey: 'k2' });
    expect(fake.confirmInPage(other.reference, { card: '4242424242424242' }, now).status).toBe('succeeded');
    expect(
      fake.confirmInPage(
        (await fake.requestPayment({ ...asked, idempotencyKey: 'k3' })).reference,
        { card: '1234' },
        now,
      ),
    ).toMatchObject({ status: 'declined' });
  });
});
