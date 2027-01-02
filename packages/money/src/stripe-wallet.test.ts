/**
 * Wallet payments through the Stripe adapter (docs/handover/quote-express, section 3.5): a
 * PaymentIntent the page confirms, in place of a hosted Checkout session. No network: the SDK's
 * operations are mocked and its own generator signs the webhooks.
 */
import Stripe from 'stripe';
import { describe, expect, it, vi } from 'vitest';
import { createFakePaymentProvider } from './provider';
import { createStripePaymentProvider } from './stripe';

const now = new Date('2026-10-07T08:00:00Z');
const secret = 'whsec_invented';
const metadata = {
  businessId: 'business-invented',
  jobId: 'job-invented',
  checkoutId: 'checkout-invented',
  flow: 'wallet',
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
  wallet: true,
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

describe('Stripe wallet payments (no network)', () => {
  it('offers the wallet only when it has the publishable key', () => {
    expect(setup().provider.wallet?.publishableKey).toBe('pk_test_invented');
    expect(setup('').provider.wallet).toBeUndefined();
  });

  it('refuses a wallet payment it is not configured for, and creates nothing', async () => {
    const { provider, create, session } = setup('');
    await expect(provider.requestPayment(request)).rejects.toThrow('not configured');
    expect(create).not.toHaveBeenCalled();
    expect(session).not.toHaveBeenCalled();
  });

  it('creates a card-only GBP intent for the checkout amount, marked as a wallet payment', async () => {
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
      { idempotencyKey: 'business-invented:checkout-invented:wallet' },
    );
    expect(session).not.toHaveBeenCalled();
  });

  it('never takes a balance invoice in the wallet', async () => {
    const { provider, create } = setup();
    await expect(provider.requestPayment({ ...request, invoiceId: 'invoice-invented' })).rejects.toThrow(
      'not an invoice',
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('gives the secret again only while the payment still waits', async () => {
    const { provider, retrieve } = setup();
    expect(await provider.wallet!.secretFor('pi_invented')).toBe('pi_invented_secret_invented');
    retrieve.mockResolvedValue({ ...intent, status: 'succeeded' });
    expect(await provider.wallet!.secretFor('pi_invented')).toBeNull();
    retrieve.mockResolvedValue({ ...intent, status: 'canceled' });
    expect(await provider.wallet!.secretFor('pi_invented')).toBeNull();
    expect(await provider.wallet!.secretFor('cs_invented')).toBeNull();
    expect(provider.wallet!.owns('pi_invented')).toBe(true);
    expect(provider.wallet!.owns('cs_invented')).toBe(false);
  });

  // A second window on the same quote must not confirm a payment the first already confirmed.
  it('gives no secret while the bank checks the card it was confirmed with, or while it processes', async () => {
    const { provider, retrieve } = setup();
    retrieve.mockResolvedValue({ ...intent, status: 'requires_action' });
    expect(await provider.wallet!.secretFor('pi_invented')).toBeNull();
    retrieve.mockResolvedValue({ ...intent, status: 'processing' });
    expect(await provider.wallet!.secretFor('pi_invented')).toBeNull();
    retrieve.mockResolvedValue({ ...intent, status: 'requires_confirmation' });
    expect(await provider.wallet!.secretFor('pi_invented')).toBe('pi_invented_secret_invented');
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

  it('refuses to read an intent it did not create as a wallet payment, or another business’s', async () => {
    const { provider, retrieve } = setup();
    retrieve.mockResolvedValue({ ...intent, metadata: { ...metadata, flow: undefined } });
    await expect(provider.getPayment('pi_invented')).rejects.toThrow('not a wallet or saved-card payment');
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

  it('reads a paid wallet intent as the payment succeeding, for what was received', () => {
    const { deliver } = setup();
    expect(
      deliver('payment_intent.succeeded', { ...intent, status: 'succeeded', amount_received: 6000 }),
    ).toEqual({
      id: 'evt_invented',
      type: 'payment.succeeded',
      reference: 'pi_invented',
      amountPence: 6000,
      businessId: 'business-invented',
      // The key it was asked under, which finds it when its reference was never saved (HAO-1774 part
      // effect-keys).
      checkoutId: 'checkout-invented',
      occurredAt: now,
    });
  });

  // Intent: a declined attempt is recorded with why, and ends no payment.
  it('reads a cancelled wallet intent as the payment ending, and a declined attempt only as why', () => {
    const { deliver } = setup();
    expect(deliver('payment_intent.canceled', { ...intent, status: 'canceled' })).toMatchObject({
      type: 'payment.expired',
      reference: 'pi_invented',
    });
    expect(
      deliver('payment_intent.payment_failed', {
        ...intent,
        last_payment_error: { code: 'card_declined', decline_code: 'insufficient_funds' },
      }),
    ).toMatchObject({
      type: 'payment.declined',
      reference: 'pi_invented',
      checkoutId: 'checkout-invented',
      declineReason: 'insufficient_funds',
    });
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

describe('the fake provider’s wallet', () => {
  it('has none unless a test gives it a key', async () => {
    const plain = createFakePaymentProvider();
    expect(plain.wallet).toBeUndefined();
    await expect(
      plain.requestPayment({
        idempotencyKey: 'k',
        amountPence: 100,
        currency: 'GBP',
        jobId: 'j',
        wallet: true,
      }),
    ).rejects.toThrow('wallet');
  });

  it('answers a wallet payment with a secret, the same one on a retry, until it is paid', async () => {
    const fake = createFakePaymentProvider({ walletPublishableKey: 'pk_test_fake', now: () => now });
    const asked = {
      idempotencyKey: 'k',
      amountPence: 6000,
      currency: 'GBP' as const,
      jobId: 'j',
      wallet: true,
    };
    const first = await fake.requestPayment(asked);
    expect(first.clientSecret).toBeTruthy();
    expect(fake.wallet!.owns(first.reference)).toBe(true);
    expect((await fake.requestPayment(asked)).clientSecret).toBe(first.clientSecret);
    expect(await fake.wallet!.secretFor(first.reference)).toBe(first.clientSecret);
    fake.settlePayment(first.reference, now);
    expect(await fake.wallet!.secretFor(first.reference)).toBeNull();
    const hosted = await fake.requestPayment({ ...asked, idempotencyKey: 'other', wallet: false });
    expect(hosted.clientSecret).toBeUndefined();
    expect(fake.wallet!.owns(hosted.reference)).toBe(false);
  });
});
