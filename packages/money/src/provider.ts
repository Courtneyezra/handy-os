import { createHmac, timingSafeEqual } from 'node:crypto';
import { CARD_DECLINE_REASONS, refuseProductionHost, type CardDeclineReason } from '@handy-os/contracts';
import { cardRefundEffectKey, chargeEffectKey, refundEffectKey } from './effects';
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
  /**
   * The key the provider keeps with the payment and tells back on its webhook (`PaymentEvent.checkoutId`):
   * the checkout's id, or the idempotency key when none is given.
   */
  checkoutId?: string;
  /** Where the customer is sent once they have paid. */
  returnUrl?: string;
  /** Where the provider's card page sends a customer who leaves it without paying. */
  cancelUrl?: string;
  /** After this the provider takes no payment for it: the price it was asked for is no longer held. */
  expiresAt?: Date;
  /**
   * Take it in the customer's device wallet, on the business's own page: there is no pay page, and
   * the answer carries the secret the provider's script confirms it with. Only a provider with
   * `wallet` takes one.
   */
  wallet?: boolean;
}

export interface ProviderPayment {
  /** The provider's own reference: what a payment is recorded under. */
  reference: string;
  status: ProviderStatus;
  amountPence: number;
  /** Where the customer goes to pay. */
  payUrl: string;
  /** When the money arrived, once it has. */
  succeededAt: Date | null;
  /** What the provider kept as its fee for taking the payment, in pence, once it says so. */
  feePence?: number;
  /** When the provider booked that fee: the one date every path books it on. */
  feeAt?: Date;
  /** After this it cannot be paid. Null when it has no end. */
  expiresAt: Date | null;
  /**
   * For a wallet payment still to be confirmed: the provider's secret for its own script and this
   * one payment. Handed to the page that asked and kept nowhere.
   */
  clientSecret?: string;
}

/**
 * Payments in the customer's device wallet (Apple Pay, Google Pay), confirmed on the business's own
 * page by the provider's script. A wallet payment is a card payment: it is recorded, cancelled and
 * refunded as any other, under its own reference.
 */
export interface WalletPayments {
  /** The provider's public key for its script. Public by design: it can only start a payment. */
  readonly publishableKey: string;
  /** Whether a payment's reference is a wallet payment's. */
  owns(reference: string): boolean;
  /**
   * The secret a wallet payment is confirmed with, for a customer who asks again for the payment
   * they already started, while it still waits to be confirmed. Null once it is paid, cancelled or
   * unknown, and while a confirmation is under way (the card's bank is checking it, or the provider
   * is processing it): the same quote open in a second window must not confirm it a second time.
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
  /**
   * Set on a refund made only in part that the provider will make no more of: each of its parts is
   * final, and the ones that went back come to less than was asked, the rest refused or never sent. Its
   * status is `failed`; this is what went back, and `succeededAt` when the last of it did.
   */
  madePence?: number;
}

/** A card the provider keeps for one customer. Only its references and what names it to a person. */
export interface SavedCard {
  customerRef: string;
  methodRef: string;
  brand: string;
  last4: string;
}

/** What a charge of a saved card is for: a plan's month, or a booking's deposit on the landlord's limit. */
export type SavedCardAbout = { planId: string; chargeId: string } | { jobId: string; checkoutId: string };

export interface CardPageRequest {
  idempotencyKey: string;
  businessId: string;
  planId: string;
  /** The month the page also takes, or null when it only saves a card. */
  chargeId: string | null;
  /** Nothing to pay when only a card is saved. */
  amountPence: number;
  currency: 'GBP';
  /** The provider's customer a card was saved for before, so a new one joins them. */
  customerRef: string | null;
  successUrl: string;
  cancelUrl: string;
}

export interface CardPageOutcome {
  status: 'open' | 'complete' | 'expired';
  planId: string;
  chargeId: string | null;
  /** The card saved, once complete. */
  card: SavedCard | null;
  /** The money the page took, once complete. Null on a page that only saved a card. */
  payment: { reference: string; amountPence: number; at: Date } | null;
  /** Where the holder fills it in, while it is open. */
  url?: string | null;
  /** The key the page was opened under, which the provider keeps with it (`CardPageRequest.idempotencyKey`). */
  key?: string;
}

export interface CardChargeRequest {
  /** The same for a retake of one try: the provider answers with the first one. */
  idempotencyKey: string;
  businessId: string;
  about: SavedCardAbout;
  amountPence: number;
  currency: 'GBP';
  card: Pick<SavedCard, 'customerRef' | 'methodRef'>;
  description: string;
}

/**
 * `declined` moved no money: a card that wants its holder present is one, since nobody is there to
 * confirm it. `pending` is an answer the provider does not have yet.
 */
export type CardChargeResult =
  | { status: 'succeeded'; reference: string; at: Date }
  | { status: 'declined'; reference: string | null; reason: CardDeclineReason }
  | { status: 'pending'; reference: string };

/** Cards saved on the provider's own pages and charged later without their holder. */
export interface SavedCards {
  openPage(request: CardPageRequest): Promise<{ reference: string; url: string; expiresAt: Date }>;
  readPage(reference: string): Promise<CardPageOutcome | null>;
  /**
   * Charge a saved card. A charge already taken for the same `about` is answered with itself, never
   * taken again, however long ago it was.
   */
  charge(request: CardChargeRequest): Promise<CardChargeResult>;
  /**
   * What the provider already holds for this charge, read only: it never takes money. Null when it holds
   * nothing it can name, which keeps the charge held.
   */
  findCharge?(request: CardChargeRequest): Promise<CardChargeResult | null>;
  /** Give back a charge of a saved card, or the money a card page took. */
  refund(request: CardRefund): Promise<ProviderRefund>;
  /** The refund the provider already holds under this request's key, read only: it gives nothing back. */
  findRefund?(request: CardRefund): Promise<ProviderRefund | null>;
}

export interface CardRefund {
  idempotencyKey: string;
  businessId: string;
  reference: string;
  amountPence: number;
}

/** What a provider's webhook says became of a payment, or of one card attempt on it. */
export interface PaymentEvent {
  /** The provider's id for this telling: the same event delivered twice has the same one. */
  id: string;
  /** `payment.declined` is one attempt refused: the payment still stands, and no money moved. */
  type:
    | 'payment.succeeded'
    | 'payment.failed'
    | 'payment.expired'
    | 'payment.refunded'
    | 'payment.declined'
    /** The provider has the fee it kept on a payment: it can arrive after the payment's success. */
    | 'payment.fee_ready'
    /** A card page was completed: `reference` is the page's, for `SavedCards.readPage`. */
    | 'card.page_completed';
  businessId?: string;
  /**
   * The key the payment was asked under (`PaymentRequest.checkoutId`), or the checkout a saved card was
   * charged for: on a decline the checkout the attempt was on, and on an outcome how a payment whose
   * reference was never saved is found.
   */
  checkoutId?: string;
  /** On `payment.declined`: why the attempt was refused. */
  declineReason?: CardDeclineReason;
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
  /** The device wallet, when the provider offers one and is configured for it. */
  readonly wallet?: WalletPayments;
  /** Saved cards, which the landlord plan needs. */
  readonly cards?: SavedCards;
  /** Ask a customer for a payment. Nothing has been paid until its status is `succeeded`. */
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
   * The fee the provider kept on the payment a `payment.fee_ready` event is about, with the reference
   * that payment is recorded under here, without a fee while the provider has none for it yet. Null for a
   * payment this provider does not record under a reference here. A provider
   * without this reads the fee from `getPayment` under the event's own reference.
   */
  chargeFee?(reference: string): Promise<{ reference: string; feePence?: number; feeAt?: Date } | null>;
  /**
   * Give a customer money back from what the job's payments brought in. Nothing has gone back until
   * its status is `succeeded`; only then is it posted to the ledger.
   */
  refundPayment(request: RefundRequest): Promise<ProviderRefund>;
  /**
   * The refund the provider already holds under this request's key, read only: it gives nothing back.
   * Null unless its refunds under the key cover the whole amount or all failed, so one made only in part
   * stays held rather than being made again.
   */
  findRefund?(request: RefundRequest): Promise<ProviderRefund | null>;
  /** Send a handyman his payout. */
  sendPayout(request: TransferRequest): Promise<ProviderTransfer>;
  getPayout(reference: string): Promise<ProviderTransfer | null>;
}

/**
 * One call the fake provider received, by the effect key it came under and what it was about whatever
 * the key: `card:<customer>` for a saved card's charge, `payment:<reference>` for a refund of one, and
 * `job:<id>` for a job's refund.
 */
export interface ProviderCall {
  kind: 'charge' | 'refund';
  effectKey: string;
  about: string;
}

/** The fake provider, with the controls a test uses to play the customer and the bank. */
export interface FakePaymentProvider extends PaymentProvider {
  readonly cards: SavedCards;
  /** The holder fills in a card page, paying what it asks. `declining` is a card that fails later. */
  completeCardPage(reference: string, at: Date, last4?: string): void;
  /** The webhook a real provider posts when a card page is completed. */
  cardPageWebhookFor(reference: string, secret: string, at?: Date): { rawBody: string; signature: string };
  /** Decline every later charge of saved cards with this reason, or take them again with null. */
  declineCards(reason: CardDeclineReason | null): void;
  /** Every charge of a saved card that took money, in order, with the card's customer. */
  cardCharges(): { reference: string; about: SavedCardAbout; amountPence: number; customerRef: string }[];
  /** Every refund of a saved card's charge, or of a card page's payment, that went back, in order. */
  cardRefunds(): { reference: string; amountPence: number }[];
  /**
   * Every time the provider was asked to take or give back money, in order, repeats under one key
   * included, named by the effect key the money owner sends it under. Reading what it holds is not one.
   */
  createCalls(): ProviderCall[];
  /** Every time the provider was asked what it holds for a charge or a refund, in order. */
  readCalls(): ProviderCall[];
  /**
   * The webhook a real provider posts once the job refund asked under this key has gone back, signed
   * with the business's secret and carrying the request it was asked with, as Stripe's refund metadata does.
   */
  refundWebhookFor(idempotencyKey: string, secret: string, at?: Date): { rawBody: string; signature: string };
  /** The customer pays. Refused after the payment's expiry, as a real provider refuses it. */
  settlePayment(reference: string, at: Date): ProviderPayment;
  /** The provider reports the fee it kept on a payment, as Stripe does with the charge. */
  setFee(reference: string, feePence: number, at?: Date): ProviderPayment;
  /** The webhook a real provider posts when the fee on a payment becomes known, after its success. */
  feeWebhookFor(reference: string, secret: string, at?: Date): { rawBody: string; signature: string };
  /** The customer's payment fails. */
  failPayment(reference: string): ProviderPayment;
  /**
   * The customer confirms a wallet payment with a card whose bank checks it first: until the check
   * ends, the payment waits on the bank and its secret is not given out again.
   */
  startBankCheck(reference: string): void;
  /** The customer abandons or fails the bank's check: the payment waits to be confirmed again. */
  endBankCheck(reference: string): void;
  /**
   * The webhook a real provider posts when one card attempt on a checkout's payment is declined, at
   * `at`. One dated before the payment succeeded may still be delivered after it, signed at `signedAt`.
   */
  declineWebhookFor(
    reference: string,
    reason: CardDeclineReason,
    secret: string,
    at?: Date,
    signedAt?: Date,
  ): { rawBody: string; signature: string };
  /** Make the next payouts fail, as a provider with no balance would. */
  failPayouts(fail: boolean): void;
  /** Make the next refunds fail with this reason, or succeed again with null. */
  failRefunds(reason: string | null): void;
  /**
   * Make the next job refunds give back only this many pence and no more, as a split refund whose
   * later part the bank refused: answered as pending, and read back as made in part. Null stops it.
   */
  refundInPart(pence: number | null): void;
  /** The webhook a real provider would post about a payment as it stands, signed with the business's secret. */
  webhookFor(reference: string, secret: string, at?: Date): { rawBody: string; signature: string };
  /** The payment's session runs out unpaid, and the webhook a real provider would post to say so. */
  expiryWebhookFor(reference: string, secret: string, at?: Date): { rawBody: string; signature: string };
}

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
  const { id, type, reference, amountPence, occurredAt, checkoutId, declineReason, refundRequest } =
    body ?? {};
  const at = typeof occurredAt === 'string' ? new Date(occurredAt) : null;
  if (
    typeof id !== 'string' ||
    !id ||
    (type !== 'payment.succeeded' &&
      type !== 'payment.failed' &&
      type !== 'payment.expired' &&
      type !== 'payment.declined' &&
      type !== 'payment.fee_ready' &&
      type !== 'payment.refunded' &&
      type !== 'card.page_completed') ||
    typeof reference !== 'string' ||
    !reference ||
    typeof amountPence !== 'number' ||
    !Number.isSafeInteger(amountPence) ||
    // A page that only saves a card takes nothing.
    amountPence < (type === 'card.page_completed' ? 0 : 1) ||
    !at ||
    !Number.isFinite(at.getTime())
  )
    return 'ignored';
  const event: PaymentEvent = { id, type, reference, amountPence, occurredAt: at };
  if (type === 'payment.refunded') {
    const request = refundRequestOf(refundRequest);
    return request ? { ...event, businessId: request.businessId!, refundRequest: request } : 'ignored';
  }
  if (type !== 'payment.declined')
    return typeof checkoutId === 'string' && checkoutId ? { ...event, checkoutId } : event;
  const reason = CARD_DECLINE_REASONS.find((known) => known === declineReason);
  return typeof checkoutId === 'string' && reason
    ? { ...event, checkoutId, declineReason: reason }
    : 'ignored';
}

/** The refund request a refund's webhook carries, when it names all the ledger path needs; as Stripe's reader checks it. */
function refundRequestOf(value: unknown): RefundRequest | null {
  const request = value as Partial<RefundRequest> | null;
  const named = (text: unknown) => typeof text === 'string' && text.length > 0;
  return request &&
    named(request.businessId) &&
    named(request.jobId) &&
    named(request.ledgerKey) &&
    named(request.idempotencyKey) &&
    request.currency === 'GBP' &&
    Array.isArray(request.paymentReferences) &&
    request.paymentReferences.length > 0 &&
    request.paymentReferences.every(named) &&
    Number.isSafeInteger(request.amountPence) &&
    request.amountPence! > 0
    ? (request as RefundRequest)
    : null;
}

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
    /** Offer the device wallet, with this public key: the fake has none unless a test asks. */
    walletPublishableKey?: string;
  } = {},
): FakePaymentProvider {
  refuseProductionHost('the fake payment provider');
  const now = options.now ?? (() => new Date());
  const payments = new Map<string, ProviderPayment>();
  const transfers = new Map<string, ProviderTransfer>();
  const refunds = new Map<string, ProviderRefund>();
  const byKey = new Map<string, string>();
  const checkoutOf = new Map<string, string>();
  const pages = new Map<
    string,
    CardPageOutcome & { amountPence: number; customerRef: string | null; expiresAt: Date }
  >();
  const charges: {
    reference: string;
    about: SavedCardAbout;
    amountPence: number;
    customerRef: string;
    at: Date;
  }[] = [];
  /** What `cards.refund` gave back: the charge's reference, not the refund's own. */
  const cardRefunds: { reference: string; amountPence: number }[] = [];
  let cardsDecline: CardDeclineReason | null = null;
  const bankChecks = new Set<string>();
  let payoutsFail = false;
  let refundsFail: string | null = null;
  let refundsInPart: number | null = null;
  /** What a refund made only in part gave back, by the refund's reference. */
  const madeInPart = new Map<string, { pence: number; at: Date }>();
  const created: ProviderCall[] = [];
  const read: ProviderCall[] = [];
  /** What each job refund was asked with, by the refund's reference, for its webhook. */
  const refundRequests = new Map<string, RefundRequest>();
  /** What each saved-card charge answered, by its key, declines included, for `findCharge`. */
  const chargeAnswers = new Map<string, CardChargeResult>();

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

  const knownPage = (reference: string) => {
    const page = pages.get(reference);
    if (!page) throw new Error(`the fake provider has no card page ${reference}`);
    return page;
  };
  const cards: SavedCards = {
    async openPage(request) {
      const seen = byKey.get(`page:${request.idempotencyKey}`);
      const reference = seen ?? `fake_card_page_${++sequence}`;
      if (!seen) {
        pages.set(reference, {
          status: 'open',
          planId: request.planId,
          chargeId: request.chargeId,
          card: null,
          payment: null,
          amountPence: request.amountPence,
          customerRef: request.customerRef,
          expiresAt: new Date(now().getTime() + 24 * 60 * 60_000),
          key: request.idempotencyKey,
        });
        byKey.set(`page:${request.idempotencyKey}`, reference);
      }
      return {
        reference,
        url: `https://pay.example.invalid/${reference}`,
        expiresAt: knownPage(reference).expiresAt,
      };
    },
    async readPage(reference) {
      const page = pages.get(reference);
      if (!page) return null;
      if (page.status === 'open' && now() >= page.expiresAt) page.status = 'expired';
      const { status, planId, chargeId, card, payment, key } = page;
      return {
        status,
        planId,
        chargeId,
        card,
        payment,
        key,
        ...(status === 'open' ? { url: `https://pay.example.invalid/${reference}` } : {}),
      };
    },
    async charge(request) {
      created.push({
        kind: 'charge',
        effectKey: chargeEffectKey(request),
        about: `card:${request.card.customerRef}`,
      });
      const sameThing = JSON.stringify(request.about);
      const taken = charges.find((charge) => JSON.stringify(charge.about) === sameThing);
      if (taken) return { status: 'succeeded', reference: taken.reference, at: taken.at };
      if (cardsDecline) {
        const declined = { status: 'declined' as const, reference: null, reason: cardsDecline };
        chargeAnswers.set(request.idempotencyKey, declined);
        return declined;
      }
      const reference = `fake_card_pay_${++sequence}`;
      const at = now();
      charges.push({
        reference,
        about: request.about,
        amountPence: amount(request.amountPence),
        customerRef: request.card.customerRef,
        at,
      });
      if ('checkoutId' in request.about) checkoutOf.set(reference, request.about.checkoutId);
      payments.set(reference, {
        reference,
        status: 'succeeded',
        amountPence: request.amountPence,
        payUrl: '',
        succeededAt: at,
        expiresAt: null,
      });
      chargeAnswers.set(request.idempotencyKey, { status: 'succeeded', reference, at });
      return { status: 'succeeded', reference, at };
    },
    async findCharge(request) {
      read.push({
        kind: 'charge',
        effectKey: chargeEffectKey(request),
        about: `card:${request.card.customerRef}`,
      });
      const sameThing = JSON.stringify(request.about);
      const taken = charges.find((charge) => JSON.stringify(charge.about) === sameThing);
      if (taken) return { status: 'succeeded', reference: taken.reference, at: taken.at };
      const answer = chargeAnswers.get(request.idempotencyKey);
      return answer ? { ...answer } : null;
    },
    async findRefund(request) {
      read.push({
        kind: 'refund',
        effectKey: cardRefundEffectKey(request),
        about: `payment:${request.reference}`,
      });
      const seen = byKey.get(`refund:${request.idempotencyKey}`);
      return seen ? { ...refunds.get(seen)! } : null;
    },
    async refund(request) {
      created.push({
        kind: 'refund',
        effectKey: cardRefundEffectKey(request),
        about: `payment:${request.reference}`,
      });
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
      if (!refundsFail) {
        refunds.set(reference, refund);
        byKey.set(`refund:${request.idempotencyKey}`, reference);
        cardRefunds.push({ reference: request.reference, amountPence: refund.amountPence });
      }
      return { ...refund };
    },
  };

  const walletSecret = (reference: string) => `${reference}_secret_fake`;
  const isWallet = (reference: string) => reference.startsWith('fake_wallet_');
  return {
    name: 'fake',
    minSessionMinutes: options.minSessionMinutes ?? 0,
    cards,
    completeCardPage(reference, at, last4 = '4242') {
      const page = knownPage(reference);
      if (page.status !== 'open') throw new Error(`card page ${reference} is ${page.status}`);
      page.status = 'complete';
      const serial = ++sequence;
      page.card = {
        customerRef: page.customerRef ?? `fake_cus_${serial}`,
        methodRef: `fake_pm_${serial}`,
        brand: 'visa',
        last4,
      };
      if (page.amountPence) {
        const paid = `fake_card_pay_${serial}`;
        page.payment = { reference: paid, amountPence: page.amountPence, at };
        charges.push({
          reference: paid,
          about: { planId: page.planId, chargeId: page.chargeId! },
          amountPence: page.amountPence,
          customerRef: page.card.customerRef,
          at,
        });
      }
    },
    cardPageWebhookFor(reference, secret, at = now()) {
      const page = knownPage(reference);
      if (page.status !== 'complete') throw new Error(`card page ${reference} is ${page.status}`);
      const rawBody = JSON.stringify({
        id: `fake_evt_${reference}_complete`,
        type: 'card.page_completed',
        reference,
        amountPence: page.amountPence,
        occurredAt: at.toISOString(),
      });
      return { rawBody, signature: signFakeWebhook(secret, rawBody, at) };
    },
    declineCards(reason) {
      cardsDecline = reason;
    },
    cardCharges: () =>
      charges.map(({ reference, about, amountPence, customerRef }) => ({
        reference,
        about,
        amountPence,
        customerRef,
      })),
    cardRefunds: () => cardRefunds.map((refund) => ({ ...refund })),
    createCalls: () => created.map((call) => ({ ...call })),
    readCalls: () => read.map((call) => ({ ...call })),
    ...(options.walletPublishableKey
      ? {
          wallet: {
            publishableKey: options.walletPublishableKey,
            owns: isWallet,
            secretFor: async (reference: string) =>
              isWallet(reference) &&
              payments.get(reference)?.status === 'pending' &&
              !bankChecks.has(reference)
                ? walletSecret(reference)
                : null,
          },
        }
      : {}),
    async requestPayment(request) {
      if (request.wallet && !options.walletPublishableKey)
        throw new Error('the fake provider was not given a wallet');
      const seen = byKey.get(`payment:${request.idempotencyKey}`);
      if (seen) return { ...known(seen), ...(isWallet(seen) ? { clientSecret: walletSecret(seen) } : {}) };
      const reference = request.wallet ? `fake_wallet_${++sequence}` : `fake_pay_${++sequence}`;
      const payment: ProviderPayment = {
        reference,
        status: 'pending',
        amountPence: amount(request.amountPence),
        // A wallet payment has no pay page: the customer comes back to the business's own.
        payUrl: request.wallet
          ? (request.returnUrl ?? 'https://quote.example.invalid/')
          : `https://pay.example.invalid/${reference}`,
        succeededAt: null,
        expiresAt: request.expiresAt ?? null,
      };
      payments.set(reference, payment);
      byKey.set(`payment:${request.idempotencyKey}`, reference);
      checkoutOf.set(reference, request.checkoutId ?? request.idempotencyKey);
      return { ...payment, ...(request.wallet ? { clientSecret: walletSecret(reference) } : {}) };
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
        checkoutId: checkoutOf.get(reference),
        occurredAt: (payment.succeededAt ?? at).toISOString(),
      });
      return { rawBody, signature: signFakeWebhook(secret, rawBody, at) };
    },
    refundWebhookFor(idempotencyKey, secret, at = now()) {
      const reference = byKey.get(`refund:${idempotencyKey}`);
      const refund = reference ? refunds.get(reference) : undefined;
      if (!reference || refund?.status !== 'succeeded')
        throw new Error(`no refund has gone back under ${idempotencyKey}: a provider tells of one made`);
      const rawBody = JSON.stringify({
        id: `fake_evt_${reference}_refunded`,
        type: 'payment.refunded',
        reference,
        amountPence: refund.amountPence,
        occurredAt: (refund.succeededAt ?? at).toISOString(),
        refundRequest: refundRequests.get(reference),
      });
      return { rawBody, signature: signFakeWebhook(secret, rawBody, at) };
    },
    expiryWebhookFor(reference, secret, at = now()) {
      const payment = known(reference);
      if (payment.status === 'pending') update(reference, { status: 'cancelled' });
      else if (payment.status !== 'cancelled')
        throw new Error(`payment ${reference} is ${payment.status}: it did not expire`);
      const rawBody = JSON.stringify({
        id: `fake_evt_${reference}_expired`,
        type: 'payment.expired',
        reference,
        amountPence: payment.amountPence,
        checkoutId: checkoutOf.get(reference),
        occurredAt: at.toISOString(),
      });
      return { rawBody, signature: signFakeWebhook(secret, rawBody, at) };
    },
    async findRefund(request) {
      read.push({ kind: 'refund', effectKey: refundEffectKey(request), about: `job:${request.jobId}` });
      const seen = byKey.get(`refund:${request.idempotencyKey}`);
      if (!seen) return null;
      const made = madeInPart.get(seen);
      return made
        ? {
            ...refunds.get(seen)!,
            status: 'failed',
            failure: 'partial',
            madePence: made.pence,
            succeededAt: made.at,
          }
        : { ...refunds.get(seen)! };
    },
    async refundPayment(request) {
      created.push({ kind: 'refund', effectKey: refundEffectKey(request), about: `job:${request.jobId}` });
      const seen = byKey.get(`refund:${request.idempotencyKey}`);
      if (seen) return { ...refunds.get(seen)! };
      const reference = `fake_re_${++sequence}`;
      const inPart = refundsInPart !== null && refundsInPart < request.amountPence;
      const refund: ProviderRefund = {
        reference,
        status: inPart ? 'pending' : refundsFail ? 'failed' : 'succeeded',
        amountPence: amount(request.amountPence),
        failure: inPart ? null : refundsFail,
        succeededAt: inPart || refundsFail ? null : now(),
      };
      if (inPart) madeInPart.set(reference, { pence: refundsInPart!, at: now() });
      refunds.set(reference, refund);
      refundRequests.set(reference, { ...request });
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
    settlePayment: (reference, at) => {
      const { expiresAt } = known(reference);
      if (expiresAt && at >= expiresAt)
        throw new Error(`payment ${reference} expired at ${expiresAt.toISOString()}`);
      return update(reference, { status: 'succeeded', succeededAt: at });
    },
    failPayment: (reference) => update(reference, { status: 'failed' }),
    feeWebhookFor(reference, secret, at = now()) {
      const payment = known(reference);
      const rawBody = JSON.stringify({
        id: `fake_evt_${reference}_fee_ready`,
        type: 'payment.fee_ready',
        reference,
        amountPence: payment.amountPence,
        occurredAt: at.toISOString(),
      });
      return { rawBody, signature: signFakeWebhook(secret, rawBody, at) };
    },
    setFee: (reference, feePence, at) => {
      const current = known(reference);
      const next = {
        ...current,
        feePence,
        ...((at ?? current.succeededAt) ? { feeAt: at ?? current.succeededAt! } : {}),
      };
      payments.set(reference, next);
      return { ...next };
    },
    startBankCheck(reference) {
      const payment = known(reference);
      if (!isWallet(reference) || payment.status !== 'pending')
        throw new Error(`payment ${reference} is not a wallet payment waiting to be confirmed`);
      bankChecks.add(reference);
    },
    endBankCheck(reference) {
      bankChecks.delete(reference);
    },
    declineWebhookFor(reference, declineReason, secret, at = now(), signedAt = at) {
      const payment = known(reference);
      const beforeItSucceeded = payment.succeededAt !== null && at < payment.succeededAt;
      if (payment.status !== 'pending' && !beforeItSucceeded)
        throw new Error(`payment ${reference} is ${payment.status}: it takes no further attempt`);
      const rawBody = JSON.stringify({
        id: `fake_evt_${reference}_declined_${declineReason}`,
        type: 'payment.declined',
        reference,
        amountPence: payment.amountPence,
        checkoutId: checkoutOf.get(reference),
        declineReason,
        occurredAt: at.toISOString(),
      });
      return { rawBody, signature: signFakeWebhook(secret, rawBody, signedAt) };
    },
    failPayouts(fail) {
      payoutsFail = fail;
    },
    failRefunds(reason) {
      refundsFail = reason;
    },
    refundInPart(pence) {
      refundsInPart = pence;
    },
  };
}
