import { createHmac, timingSafeEqual } from 'node:crypto';
import { refuseProductionHost } from '@handy-os/contracts';
import { pence } from './pence';

/**
 * The payment provider seam. The business is the merchant: it takes the customer's whole payment and
 * later sends the handyman his payout. Stripe (`stripe.ts`) is the live provider, behind this interface.
 *
 * The fake below and the Stripe adapter implement this seam. An adapter moves no money in the
 * books either: what it reports is recorded through `recordCustomerPayment`, `refundCustomer` and
 * `markPayoutPaid`, which post to the one ledger.
 */

export const PROVIDER_STATUSES = ['pending', 'succeeded', 'failed', 'cancelled'] as const;
export type ProviderStatus = (typeof PROVIDER_STATUSES)[number];

export interface PaymentRequest {
  /** The same for a retry of the same request: the provider answers with the first one. */
  idempotencyKey: string;
  amountPence: number;
  currency: 'GBP';
  jobId: string;
  /**
   * The invoice it pays, when one is already issued. A deposit taken at acceptance has none yet:
   * the invoice is issued when the money arrives.
   */
  invoiceId?: string;
  businessId?: string;
  checkoutId?: string;
  /** Where the customer is sent once they have paid. */
  returnUrl?: string;
  /** After this the provider takes no payment for it: the price it was asked for is no longer held. */
  expiresAt?: Date;
}

export interface ProviderPayment {
  /** The provider's own reference: what a payment is recorded under. */
  reference: string;
  status: ProviderStatus;
  amountPence: number;
  /**
   * Where the customer goes to pay a balance invoice. For a booking paid on the business's own page
   * there is no pay page: it is where the provider sends the customer back after a bank's check.
   */
  payUrl: string;
  /** When the money arrived, once it has. */
  succeededAt: Date | null;
  /** After this it cannot be paid. Null when it has no end. */
  expiresAt: Date | null;
  /**
   * For a booking still to be confirmed on the page: the provider's secret for its own script and
   * this one payment. Handed to the page that asked and kept nowhere.
   */
  clientSecret?: string;
}

/**
 * Bookings paid on the business's own page, never leaving it: the card typed into the provider's
 * own fields, or the device wallet (Apple Pay, Google Pay, which are cards), confirmed by the
 * provider's script against one payment per booking attempt. It is recorded, cancelled and refunded
 * as any other payment, under its own reference, and only the provider's webhook settles it.
 */
export interface InPagePayments {
  /** The provider's public key for its script. Public by design: it can only start a payment. */
  readonly publishableKey: string;
  /**
   * The secret a payment still waiting is confirmed with, for a customer who asks again for the
   * payment they already started (a declined card tried again). Null once it is paid, cancelled or
   * unknown.
   */
  secretFor(reference: string): Promise<string | null>;
}

export interface TransferRequest {
  idempotencyKey: string;
  amountPence: number;
  currency: 'GBP';
  payoutId: string;
  /** The handyman, as the provider knows him. */
  recipient: string;
}

export interface ProviderTransfer {
  reference: string;
  status: ProviderStatus;
  amountPence: number;
  succeededAt: Date | null;
}

export interface RefundRequest {
  businessId?: string;
  /** Persisted Checkout references for this job, supplied inside business scope. */
  paymentReferences?: string[];
  /** The exception id used by the existing refund ledger path. */
  ledgerKey?: string;
  /** The same for a retry of the same refund: the provider answers with the first one. */
  idempotencyKey: string;
  amountPence: number;
  currency: 'GBP';
  /** The job whose payments it is taken back from. */
  jobId: string;
}

export interface ProviderRefund {
  reference: string;
  /** Only `succeeded` is money that has gone back to the customer. */
  status: ProviderStatus;
  amountPence: number;
  /** Why it did not go, as a word (`insufficient_funds`). Null unless it failed. */
  failure: string | null;
  succeededAt: Date | null;
}

/** What a provider's webhook says became of a payment. */
export interface PaymentEvent {
  /** The provider's id for this telling: the same event delivered twice has the same one. */
  id: string;
  type: 'payment.succeeded' | 'payment.failed' | 'payment.expired' | 'payment.refunded';
  businessId?: string;
  refundRequest?: RefundRequest;
  /** The provider's reference for the payment. */
  reference: string;
  amountPence: number;
  occurredAt: Date;
}

/** One delivery of a provider's webhook, as it arrived: the body untouched, and the header that signs it. */
export interface WebhookDelivery {
  rawBody: string;
  signature: string | null;
  /** The business's signing secret for this provider's webhook. */
  secret: string;
  now?: Date;
}

export interface PaymentProvider {
  /** The provider's name, recorded on every payment and payout it carries. */
  readonly name: string;
  /** The shortest time the provider lets a payment stay open for, in minutes. */
  readonly minSessionMinutes: number;
  /**
   * Bookings paid on the page, when the provider is configured for them. A provider without them
   * takes no booking: a quote is never paid on a hosted page.
   */
  readonly inPage?: InPagePayments;
  /**
   * Ask a customer for a payment. A booking (no `invoiceId`) is taken on the page and answered with
   * its `clientSecret`; a balance invoice has a pay page. Nothing has been paid until its status is
   * `succeeded`.
   */
  requestPayment(request: PaymentRequest): Promise<ProviderPayment>;
  getPayment(reference: string): Promise<ProviderPayment | null>;
  /**
   * Withdraw a payment nobody has paid: the customer chose again. One that has already been paid,
   * or has failed, is left as it is and answered as it stands.
   */
  cancelPayment(reference: string): Promise<ProviderPayment | null>;
  /**
   * Read one delivery of the provider's webhook. Null unless its signature verifies over the body
   * exactly as it arrived and it is recent: an unsigned, mis-signed or replayed-late delivery says
   * nothing. A verified delivery about anything but a payment's outcome is `ignored`.
   */
  readWebhook(delivery: WebhookDelivery): PaymentEvent | 'ignored' | null;
  /**
   * Give a customer money back from what the job's payments brought in. Nothing has gone back until
   * its status is `succeeded`; only then is it posted to the ledger.
   */
  refundPayment(request: RefundRequest): Promise<ProviderRefund>;
  /** Send a handyman his payout. */
  sendPayout(request: TransferRequest): Promise<ProviderTransfer>;
  getPayout(reference: string): Promise<ProviderTransfer | null>;
}

/** The fake provider, with the controls a test uses to play the customer and the bank. */
export interface FakePaymentProvider extends PaymentProvider {
  /** The customer pays. Refused after the payment's expiry, as a real provider refuses it. */
  settlePayment(reference: string, at: Date): ProviderPayment;
  /**
   * The customer confirms a booking on the page with one of Stripe's published test cards
   * (`FAKE_TEST_CARDS`), as the provider's script would: a good card pays it, a declined one leaves
   * it waiting to be tried again, and one that needs the bank's check pays only once `authenticated`.
   */
  confirmInPage(
    reference: string,
    attempt: { card: string; authenticated?: boolean },
    at: Date,
  ): FakeConfirmation;
  /** The customer's payment fails. */
  failPayment(reference: string): ProviderPayment;
  /** Make the next payouts fail, as a provider with no balance would. */
  failPayouts(fail: boolean): void;
  /** Make the next refunds fail with this reason, or succeed again with null. */
  failRefunds(reason: string | null): void;
  /** The webhook a real provider would post about a payment as it stands, signed with the business's secret. */
  webhookFor(reference: string, secret: string, at?: Date): { rawBody: string; signature: string };
}

/**
 * Stripe's published test card numbers the fake knows (stripe.com/docs/testing), and what each does.
 * Never a real card: any other number is declined as the provider declines an invalid one.
 */
export const FAKE_TEST_CARDS = {
  /** Visa: succeeds. */
  '4242424242424242': 'succeeds',
  /** Generic decline. */
  '4000000000000002': 'declined',
  /** Insufficient funds decline. */
  '4000000000009995': 'insufficient_funds',
  /** 3-D Secure 2: always asks for the bank's check, then succeeds. */
  '4000002760003184': 'authenticate',
} as const;

/** What confirming on the page came to, in the provider script's terms. */
export type FakeConfirmation =
  | { status: 'succeeded'; payment: ProviderPayment }
  | { status: 'requires_action' }
  | { status: 'declined'; message: string };

/** How far a webhook's timestamp may be from now. Older is a replay. */
export const WEBHOOK_TOLERANCE_SECONDS = 5 * 60;

/** The fake provider's webhook signature: `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. */
export function signFakeWebhook(secret: string, rawBody: string, at: Date): string {
  const t = Math.floor(at.getTime() / 1000);
  const v1 = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return `t=${t},v1=${v1}`;
}

function verifyFakeWebhook({ rawBody, signature, secret, now = new Date() }: WebhookDelivery): boolean {
  if (!secret || !signature) return false;
  const parts = new Map(signature.split(',').map((part) => part.trim().split('=') as [string, string]));
  const t = parts.get('t') ?? '';
  const v1 = parts.get('v1') ?? '';
  if (!/^\d{1,12}$/.test(t) || !/^[0-9a-f]{64}$/.test(v1)) return false;
  if (Math.abs(Math.floor(now.getTime() / 1000) - Number(t)) > WEBHOOK_TOLERANCE_SECONDS) return false;
  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest();
  return timingSafeEqual(expected, Buffer.from(v1, 'hex'));
}

function readFakeWebhook(delivery: WebhookDelivery): PaymentEvent | 'ignored' | null {
  if (!verifyFakeWebhook(delivery)) return null;
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(delivery.rawBody) as Record<string, unknown>;
  } catch {
    return 'ignored';
  }
  const { id, type, reference, amountPence, occurredAt } = body ?? {};
  const at = typeof occurredAt === 'string' ? new Date(occurredAt) : null;
  if (
    typeof id !== 'string' ||
    !id ||
    (type !== 'payment.succeeded' && type !== 'payment.failed') ||
    typeof reference !== 'string' ||
    !reference ||
    typeof amountPence !== 'number' ||
    !Number.isSafeInteger(amountPence) ||
    amountPence <= 0 ||
    !at ||
    !Number.isFinite(at.getTime())
  )
    return 'ignored';
  return { id, type, reference, amountPence, occurredAt: at };
}

/** What the fake's client secrets end in, after the payment's reference. */
export const FAKE_SECRET_SUFFIX = '_secret_fake';

/** The fake's payment reference inside one of its client secrets. */
export const fakeReferenceOfSecret = (clientSecret: string): string =>
  clientSecret.endsWith(FAKE_SECRET_SUFFIX)
    ? clientSecret.slice(0, -FAKE_SECRET_SUFFIX.length)
    : clientSecret;

/** One sequence for every fake in the process, as a real provider's references never repeat. */
let sequence = 0;

/**
 * A payment provider that exists only in memory. It keeps the rules a real one keeps (whole pence, a
 * retried request answered with the first, a payout that succeeds or fails) and touches nothing
 * outside the process.
 */
const LIVE_PAYMENT_REFUSAL = 'the live payment provider is not built; refusing to move money';

/**
 * The payment provider the production worker holds when Stripe is not configured. It refuses every
 * movement of money: taking a payment, refunding one, and paying a handyman. A webhook is not a
 * payment event.
 */
export function createUnavailablePaymentProvider(): PaymentProvider {
  const refuse = (): Promise<never> => Promise.reject(new Error(LIVE_PAYMENT_REFUSAL));
  return {
    name: 'stripe',
    minSessionMinutes: 30,
    requestPayment: refuse,
    getPayment: refuse,
    cancelPayment: refuse,
    readWebhook: () => null,
    refundPayment: refuse,
    sendPayout: refuse,
    getPayout: refuse,
  };
}

export function createFakePaymentProvider(
  options: {
    now?: () => Date;
    minSessionMinutes?: number;
    /** The public key it offers for bookings paid on the page; a placeholder unless a test names one. */
    publishableKey?: string;
  } = {},
): FakePaymentProvider {
  refuseProductionHost('the fake payment provider');
  const now = options.now ?? (() => new Date());
  const payments = new Map<string, ProviderPayment>();
  const transfers = new Map<string, ProviderTransfer>();
  const refunds = new Map<string, ProviderRefund>();
  const byKey = new Map<string, string>();
  let payoutsFail = false;
  let refundsFail: string | null = null;

  const amount = (value: number) => {
    if (pence(value, 'a provider amount') === 0) throw new RangeError('a provider moves more than nothing');
    return value;
  };
  const known = (reference: string): ProviderPayment => {
    const payment = payments.get(reference);
    if (!payment) throw new Error(`the fake provider has no payment ${reference}`);
    return payment;
  };
  const update = (reference: string, change: Partial<ProviderPayment>): ProviderPayment => {
    const current = known(reference);
    if (current.status !== 'pending') throw new Error(`payment ${reference} is already ${current.status}`);
    const next = { ...current, ...change };
    payments.set(reference, next);
    return { ...next };
  };

  const settle = (reference: string, at: Date): ProviderPayment => {
    const { expiresAt } = known(reference);
    if (expiresAt && at >= expiresAt)
      throw new Error(`payment ${reference} expired at ${expiresAt.toISOString()}`);
    return update(reference, { status: 'succeeded', succeededAt: at });
  };
  const inPageSecret = (reference: string) => `${reference}${FAKE_SECRET_SUFFIX}`;
  const isInPage = (reference: string) => reference.startsWith('fake_pi_');
  return {
    name: 'fake',
    minSessionMinutes: options.minSessionMinutes ?? 0,
    inPage: {
      publishableKey: options.publishableKey ?? 'pk_test_fake_provider',
      secretFor: async (reference: string) =>
        isInPage(reference) && payments.get(reference)?.status === 'pending' ? inPageSecret(reference) : null,
    },
    async requestPayment(request) {
      const seen = byKey.get(`payment:${request.idempotencyKey}`);
      if (seen) return { ...known(seen), ...(isInPage(seen) ? { clientSecret: inPageSecret(seen) } : {}) };
      // A booking is paid on the page; a balance invoice on the provider's pay page.
      const inPage = !request.invoiceId;
      const reference = inPage ? `fake_pi_${++sequence}` : `fake_pay_${++sequence}`;
      const payment: ProviderPayment = {
        reference,
        status: 'pending',
        amountPence: amount(request.amountPence),
        // A booking has no pay page: the customer comes back to the business's own.
        payUrl: inPage
          ? (request.returnUrl ?? 'https://quote.example.invalid/')
          : `https://pay.example.invalid/${reference}`,
        succeededAt: null,
        expiresAt: request.expiresAt ?? null,
      };
      payments.set(reference, payment);
      byKey.set(`payment:${request.idempotencyKey}`, reference);
      return { ...payment, ...(inPage ? { clientSecret: inPageSecret(reference) } : {}) };
    },
    async getPayment(reference) {
      const payment = payments.get(reference);
      return payment ? { ...payment } : null;
    },
    async cancelPayment(reference) {
      const payment = payments.get(reference);
      if (!payment) return null;
      return payment.status === 'pending' ? update(reference, { status: 'cancelled' }) : { ...payment };
    },
    readWebhook: readFakeWebhook,
    webhookFor(reference, secret, at = now()) {
      const payment = known(reference);
      if (payment.status !== 'succeeded' && payment.status !== 'failed')
        throw new Error(`payment ${reference} is ${payment.status}: a provider reports an outcome`);
      const rawBody = JSON.stringify({
        id: `fake_evt_${reference}_${payment.status}`,
        type: `payment.${payment.status}`,
        reference,
        amountPence: payment.amountPence,
        occurredAt: (payment.succeededAt ?? at).toISOString(),
      });
      return { rawBody, signature: signFakeWebhook(secret, rawBody, at) };
    },
    async refundPayment(request) {
      const seen = byKey.get(`refund:${request.idempotencyKey}`);
      if (seen) return { ...refunds.get(seen)! };
      const reference = `fake_re_${++sequence}`;
      const refund: ProviderRefund = {
        reference,
        status: refundsFail ? 'failed' : 'succeeded',
        amountPence: amount(request.amountPence),
        failure: refundsFail,
        succeededAt: refundsFail ? null : now(),
      };
      refunds.set(reference, refund);
      byKey.set(`refund:${request.idempotencyKey}`, reference);
      return { ...refund };
    },
    async sendPayout(request) {
      const seen = byKey.get(`payout:${request.idempotencyKey}`);
      if (seen) return { ...transfers.get(seen)! };
      const reference = `fake_po_${++sequence}`;
      const transfer: ProviderTransfer = {
        reference,
        status: payoutsFail ? 'failed' : 'succeeded',
        amountPence: amount(request.amountPence),
        succeededAt: payoutsFail ? null : now(),
      };
      transfers.set(reference, transfer);
      byKey.set(`payout:${request.idempotencyKey}`, reference);
      return { ...transfer };
    },
    async getPayout(reference) {
      const transfer = transfers.get(reference);
      return transfer ? { ...transfer } : null;
    },
    settlePayment: settle,
    confirmInPage(reference, attempt, at) {
      if (!isInPage(reference)) throw new Error(`payment ${reference} is not paid on the page`);
      const card = attempt.card.replace(/\s+/g, '');
      const behaviour = (FAKE_TEST_CARDS as Record<string, string>)[card] ?? 'invalid';
      if (behaviour === 'authenticate' && !attempt.authenticated) return { status: 'requires_action' };
      if (behaviour === 'succeeds' || behaviour === 'authenticate')
        return { status: 'succeeded', payment: settle(reference, at) };
      // A declined card leaves the payment waiting, as the provider's does: she may try again.
      return {
        status: 'declined',
        message:
          behaviour === 'insufficient_funds'
            ? 'Your card has insufficient funds.'
            : behaviour === 'declined'
              ? 'Your card was declined.'
              : 'Your card number is invalid.',
      };
    },
    failPayment: (reference) => update(reference, { status: 'failed' }),
    failPayouts(fail) {
      payoutsFail = fail;
    },
    failRefunds(reason) {
      refundsFail = reason;
    },
  };
}
