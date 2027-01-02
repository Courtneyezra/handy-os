import type { CardDeclineReason } from '@handy-os/contracts';
import Stripe from 'stripe';
import { pence } from './pence';
import {
  WEBHOOK_TOLERANCE_SECONDS,
  type CardChargeResult,
  type SavedCards,
  type PaymentProvider,
  type ProviderPayment,
  type ProviderRefund,
  type RefundRequest,
} from './provider';

const seconds = (date: Date) => Math.floor(date.getTime() / 1000);
function amount(value: number): number {
  if (!pence(value, 'Stripe amount')) throw new RangeError('a payment must be positive');
  return value;
}
/** The fee Stripe kept, from the charge's balance transaction when it was expanded; an account in pounds only. */
function feeOf(charge: Stripe.Charge | null): { feePence: number; feeAt: Date } | Record<string, never> {
  const taken = charge && typeof charge.balance_transaction === 'object' ? charge.balance_transaction : null;
  // The fee is dated by its balance transaction, so every path that reads it books it in the same period.
  return taken && taken.currency === 'gbp' && Number.isSafeInteger(taken.fee)
    ? { feePence: taken.fee, feeAt: new Date(taken.created * 1000) }
    : {};
}
function payment(session: Stripe.Checkout.Session): ProviderPayment {
  if (session.currency !== 'gbp' || !session.amount_total) throw new Error('invalid Stripe payment');
  const intent = typeof session.payment_intent === 'object' ? session.payment_intent : null;
  const charge = intent && typeof intent.latest_charge === 'object' ? intent.latest_charge : null;
  return {
    reference: session.id,
    status:
      session.payment_status === 'paid'
        ? 'succeeded'
        : session.status === 'expired'
          ? 'cancelled'
          : 'pending',
    amountPence: amount(session.amount_total),
    payUrl: session.url ?? '',
    succeededAt: session.payment_status === 'paid' && charge ? new Date(charge.created * 1000) : null,
    ...feeOf(charge),
    expiresAt: new Date(session.expires_at * 1000),
  };
}

/** What marks a PaymentIntent as a wallet payment this adapter created, in its metadata. */
const WALLET_FLOW = 'wallet';
/** A charge of a saved card this adapter made, and a page it opened to save one. */
const SAVED_CARD_FLOW = 'saved_card';
const CARD_PAGE_FLOW = 'card_page';
const isIntent = (reference: string) => reference.startsWith('pi_');

/**
 * Stripe's decline codes and error codes, grouped. The bank's `decline_code` is the finer of the
 * two. Any code of a card decline not listed here is `declined`, a bank's fraud, lost and stolen
 * codes among them; an attempt that failed some other way is `other`.
 */
const DECLINES: Readonly<Record<string, CardDeclineReason>> = {
  insufficient_funds: 'insufficient_funds',
  expired_card: 'expired_card',
  incorrect_cvc: 'incorrect_details',
  incorrect_number: 'incorrect_details',
  incorrect_zip: 'incorrect_details',
  invalid_cvc: 'incorrect_details',
  invalid_expiry_month: 'incorrect_details',
  invalid_expiry_year: 'incorrect_details',
  invalid_number: 'incorrect_details',
  authentication_required: 'authentication_failed',
  payment_intent_authentication_failure: 'authentication_failed',
  processing_error: 'processing_error',
  card_velocity_exceeded: 'limit_exceeded',
  withdrawal_count_limit_exceeded: 'limit_exceeded',
  card_not_supported: 'not_supported',
  currency_not_supported: 'not_supported',
  transaction_not_allowed: 'not_supported',
};
function declineReason(error: Stripe.PaymentIntent['last_payment_error']): CardDeclineReason {
  const listed = DECLINES[error?.decline_code ?? ''] ?? DECLINES[error?.code ?? ''];
  return listed ?? (error?.code === 'card_declined' ? 'declined' : 'other');
}

function intentPayment(intent: Stripe.PaymentIntent, payUrl = ''): ProviderPayment {
  if (intent.currency !== 'gbp' || !intent.amount) throw new Error('invalid Stripe payment');
  const charge = typeof intent.latest_charge === 'object' ? intent.latest_charge : null;
  const paid = intent.status === 'succeeded';
  return {
    reference: intent.id,
    status: paid ? 'succeeded' : intent.status === 'canceled' ? 'cancelled' : 'pending',
    amountPence: amount(intent.amount),
    payUrl,
    succeededAt: paid ? new Date((charge?.created ?? intent.created) * 1000) : null,
    ...feeOf(charge),
    expiresAt: null,
  };
}

/**
 * Card payments: hosted Checkout, and with a publishable key the device wallet (Apple Pay and
 * Google Pay, which are cards) through a PaymentIntent the page confirms. Inject the SDK in tests;
 * never substitute a local money writer.
 */
export function createStripePaymentProvider(options: {
  secretKey: string;
  returnUrl: string;
  /** Production credentials belong to this one business. */
  businessId?: string;
  /** The account's public key. With it the adapter offers wallet payments; without it, none. */
  publishableKey?: string;
  client?: Stripe;
}): PaymentProvider {
  const stripe = options.client ?? new Stripe(options.secretKey, { maxNetworkRetries: 2 });
  const assertBusiness = (businessId: string | undefined) => {
    if (options.businessId && businessId !== options.businessId)
      throw new Error('Stripe credentials belong to another business');
  };
  /** A wallet or saved-card payment this adapter created, with its charge. No other intent is ours. */
  const retrieveIntent = async (reference: string) => {
    const intent = await stripe.paymentIntents.retrieve(reference, {
      expand: ['latest_charge.balance_transaction'],
    });
    if (intent.metadata?.flow !== WALLET_FLOW && intent.metadata?.flow !== SAVED_CARD_FLOW)
      throw new Error('not a wallet or saved-card payment');
    assertBusiness(intent.metadata.businessId);
    return intent;
  };
  const retrieve = async (reference: string) => {
    const session = await stripe.checkout.sessions.retrieve(reference, {
      expand: ['payment_intent.latest_charge.balance_transaction'],
    });
    assertBusiness(session.metadata?.businessId);
    return session;
  };
  const paidLinkSession = async (reference: string): Promise<Stripe.Checkout.Session | null> => {
    for await (const session of stripe.checkout.sessions.list({
      payment_link: reference,
      status: 'complete',
      limit: 100,
    })) {
      if (session.payment_status === 'paid') return retrieve(session.id);
    }
    return null;
  };
  const linkPayment = async (reference: string): Promise<ProviderPayment> => {
    const link = await stripe.paymentLinks.retrieve(reference);
    assertBusiness(link.metadata.businessId);
    const paid = await paidLinkSession(reference);
    if (paid) return { ...payment(paid), reference, payUrl: link.url, expiresAt: null };
    return {
      reference,
      status: link.active ? 'pending' : 'cancelled',
      amountPence: amount(Number(link.metadata.amountPence)),
      payUrl: link.url,
      succeededAt: null,
      expiresAt: null,
    };
  };
  /** The page's own intent, whichever mode it ran in, with the card it saved. */
  const pageIntent = (session: Stripe.Checkout.Session) =>
    typeof session.payment_intent === 'object' && session.payment_intent
      ? session.payment_intent
      : typeof session.setup_intent === 'object'
        ? session.setup_intent
        : null;
  const succeededAt = (intent: Stripe.PaymentIntent) =>
    new Date(
      (typeof intent.latest_charge === 'object' && intent.latest_charge
        ? intent.latest_charge.created
        : intent.created) * 1000,
    );
  /** The saved-card intents made for the same thing, however old: an idempotency key only lasts a day. */
  const intentsFor = async (customer: string, about: Record<string, string>) => {
    const same = about.chargeId ? 'chargeId' : 'checkoutId';
    const found: Stripe.PaymentIntent[] = [];
    for await (const intent of stripe.paymentIntents.list({
      customer,
      limit: 100,
      expand: ['data.latest_charge'],
    }))
      if (intent.metadata?.[same] === about[same]) found.push(intent);
    return found;
  };
  const taking = (intent: Stripe.PaymentIntent) =>
    intent.status === 'succeeded' || intent.status === 'processing';
  /** A charge already taken, or being taken, for the same thing. */
  const takenAlready = async (customer: string, about: Record<string, string>) =>
    (await intentsFor(customer, about)).find(taking) ?? null;
  const providerRefund = (refund: Stripe.Refund): ProviderRefund => ({
    reference: refund.id,
    amountPence: refund.amount,
    status: refund.status === 'succeeded' ? 'succeeded' : refund.status === 'pending' ? 'pending' : 'failed',
    failure: refund.failure_reason ?? null,
    succeededAt: refund.status === 'succeeded' ? new Date(refund.created * 1000) : null,
  });
  /** The refunds made under a request's key (its `attempt`), over these charges: a read, never a create. */
  const refundsUnder = async (chargeIds: string[], attempt: string) => {
    const found: Stripe.Refund[] = [];
    for (const charge of chargeIds)
      for await (const refund of stripe.refunds.list({ charge, limit: 100 }))
        if (refund.metadata?.attempt === attempt) found.push(refund);
    return found;
  };
  const gone = (refund: Stripe.Refund) => refund.status === 'failed' || refund.status === 'canceled';
  const chargeResult = (intent: Stripe.PaymentIntent): CardChargeResult =>
    intent.status === 'succeeded'
      ? { status: 'succeeded', reference: intent.id, at: succeededAt(intent) }
      : { status: 'pending', reference: intent.id };

  const cards: SavedCards = {
    async openPage(request) {
      assertBusiness(request.businessId);
      const metadata = {
        businessId: request.businessId,
        flow: CARD_PAGE_FLOW,
        planId: request.planId,
        ...(request.chargeId ? { chargeId: request.chargeId } : {}),
        pageKey: request.idempotencyKey,
      };
      const paying: Stripe.Checkout.SessionCreateParams = request.amountPence
        ? {
            mode: 'payment',
            ...(request.customerRef ? {} : { customer_creation: 'always' }),
            payment_intent_data: {
              setup_future_usage: 'off_session',
              metadata: { ...metadata, flow: SAVED_CARD_FLOW },
            },
            line_items: [
              {
                quantity: 1,
                price_data: {
                  currency: 'gbp',
                  unit_amount: amount(request.amountPence),
                  product_data: { name: 'Handy Services landlord plan, one month' },
                },
              },
            ],
          }
        : {
            mode: 'setup',
            currency: 'gbp',
            ...(request.customerRef ? {} : { customer_creation: 'always' }),
            setup_intent_data: { metadata },
          };
      const session = await stripe.checkout.sessions.create(
        {
          ...paying,
          allowed_payment_method_types: ['card'],
          ...(request.customerRef ? { customer: request.customerRef } : {}),
          success_url: request.successUrl,
          cancel_url: request.cancelUrl,
          metadata,
        },
        { idempotencyKey: `${request.businessId}:${request.idempotencyKey}` },
      );
      if (!session.url) throw new Error('Stripe returned no card page');
      return { reference: session.id, url: session.url, expiresAt: new Date(session.expires_at * 1000) };
    },
    async readPage(reference) {
      const session = await stripe.checkout.sessions.retrieve(reference, {
        expand: [
          'payment_intent.payment_method',
          'payment_intent.latest_charge',
          'setup_intent.payment_method',
        ],
      });
      const { businessId, flow, planId, chargeId, pageKey } = session.metadata ?? {};
      if (flow !== CARD_PAGE_FLOW || !planId) return null;
      assertBusiness(businessId);
      const about = { planId, chargeId: chargeId ?? null, ...(pageKey ? { key: pageKey } : {}) };
      if (session.status !== 'complete')
        return {
          ...about,
          status: session.status === 'expired' ? 'expired' : 'open',
          card: null,
          payment: null,
          url: session.url,
        };
      const intent = pageIntent(session);
      const method = intent && typeof intent.payment_method === 'object' ? intent.payment_method : null;
      const customer = typeof session.customer === 'string' ? session.customer : session.customer?.id;
      if (!method?.card || !customer) throw new Error('a completed Stripe card page saved no card');
      const paid =
        session.mode === 'payment' && session.payment_status === 'paid'
          ? (intent as Stripe.PaymentIntent)
          : null;
      // A payment the bank has not settled yet leaves the page to be read again.
      if (session.mode === 'payment' && !paid) return { ...about, status: 'open', card: null, payment: null };
      return {
        ...about,
        status: 'complete',
        card: {
          customerRef: customer,
          methodRef: method.id,
          brand: method.card.brand,
          last4: method.card.last4,
        },
        payment: paid
          ? { reference: paid.id, amountPence: paid.amount_received, at: succeededAt(paid) }
          : null,
      };
    },
    async charge(request) {
      assertBusiness(request.businessId);
      const metadata = { businessId: request.businessId, flow: SAVED_CARD_FLOW, ...request.about };
      const taken = await takenAlready(request.card.customerRef, metadata);
      if (taken) return chargeResult(taken);
      try {
        const intent = await stripe.paymentIntents.create(
          {
            amount: amount(request.amountPence),
            currency: 'gbp',
            customer: request.card.customerRef,
            payment_method: request.card.methodRef,
            allowed_payment_method_types: ['card'],
            off_session: true,
            confirm: true,
            description: request.description,
            metadata,
            expand: ['latest_charge'],
          },
          { idempotencyKey: `${request.businessId}:${request.idempotencyKey}` },
        );
        return chargeResult(intent);
      } catch (error) {
        if (!(error instanceof Stripe.errors.StripeCardError)) throw error;
        const intent = error.payment_intent;
        // A card the bank wants its holder to confirm leaves an intent nobody will finish.
        if (intent && intent.status !== 'canceled' && intent.status !== 'succeeded')
          await stripe.paymentIntents.cancel(intent.id);
        return {
          status: 'declined',
          reference: intent?.id ?? null,
          reason: declineReason({ code: error.code, decline_code: error.decline_code } as never),
        };
      }
    },
    async findCharge(request) {
      assertBusiness(request.businessId);
      const metadata = { businessId: request.businessId, flow: SAVED_CARD_FLOW, ...request.about };
      const made = await intentsFor(request.card.customerRef, metadata);
      const taken = made.find(taking);
      if (taken) return chargeResult(taken);
      // A checkout's charge is asked under one key, so its intent that the bank refused after taking
      // it, or that was cancelled, is this charge's answer: nothing was taken. Without it a charge
      // still being taken when its hold ran out would be held for good (`heldChargeCheckout`). A plan
      // charge is asked again under a new key for the same charge: an earlier try's refusal is not this
      // one's answer.
      if (!('checkoutId' in request.about)) return null;
      const refused = made.find(
        (intent) =>
          intent.status === 'canceled' ||
          (intent.status === 'requires_payment_method' && intent.last_payment_error),
      );
      return refused
        ? { status: 'declined', reference: refused.id, reason: declineReason(refused.last_payment_error) }
        : null;
    },
    async findRefund(request) {
      assertBusiness(request.businessId);
      const intent = await retrieveIntent(request.reference);
      const charge = intent.latest_charge;
      if (!charge || typeof charge !== 'object') return null;
      const under = await refundsUnder([charge.id], request.idempotencyKey);
      const made = under.find((refund) => !gone(refund)) ?? under[0];
      return made ? providerRefund(made) : null;
    },
    async refund(request) {
      assertBusiness(request.businessId);
      const intent = await retrieveIntent(request.reference);
      const charge = intent.latest_charge;
      if (!charge || typeof charge !== 'object') throw new Error('Stripe payment has no charge to refund');
      let existing: Stripe.Refund | null = null;
      for await (const refund of stripe.refunds.list({ charge: charge.id, limit: 100 }))
        if (refund.metadata?.attempt === request.idempotencyKey && refund.status !== 'failed')
          existing = refund;
      const refund =
        existing ??
        (await stripe.refunds.create(
          {
            charge: charge.id,
            amount: amount(request.amountPence),
            metadata: { attempt: request.idempotencyKey },
          },
          { idempotencyKey: `${request.businessId}:${request.idempotencyKey}` },
        ));
      return providerRefund(refund);
    },
  };

  /** The paid charge of one of this job's payments, by the reference it was recorded under: reads only. */
  const paidCharge = async (reference: string, job: { businessId: string; jobId: string }) => {
    let intent: Stripe.PaymentIntent | null;
    let about: Stripe.Metadata | null;
    if (isIntent(reference)) {
      intent = await retrieveIntent(reference);
      about = intent.metadata;
    } else {
      const session = reference.startsWith('plink_')
        ? await paidLinkSession(reference)
        : await retrieve(reference);
      if (!session) return null;
      intent = typeof session.payment_intent === 'object' ? session.payment_intent : null;
      about = session.metadata;
    }
    if (about?.businessId !== job.businessId || about.jobId !== job.jobId)
      throw new Error('refund payment belongs to another job');
    const charge = intent && typeof intent.latest_charge === 'object' ? intent.latest_charge : null;
    return charge && charge.paid && charge.currency === 'gbp' ? charge : null;
  };

  /**
   * Every refund on one of this job's payments, in one paginated read of its paid charge: reads only.
   * Null when its paid charge cannot be found, which says nothing of what was taken from it.
   */
  const refundsOn = async (reference: string, job: { businessId: string; jobId: string }) => {
    const charge = await paidCharge(reference, job);
    if (!charge) return null;
    const found: Stripe.Refund[] = [];
    for await (const refund of stripe.refunds.list({ charge: charge.id, limit: 100 })) found.push(refund);
    return found;
  };

  /** The job a refund request is scoped to, once it names its business, ledger key and payments. */
  const refundScope = (request: RefundRequest) => {
    if (!request.businessId || !request.ledgerKey || !request.paymentReferences?.length)
      throw new Error('Stripe refund requires scoped payment references');
    assertBusiness(request.businessId);
    if (request.currency !== 'GBP') throw new Error('Stripe refunds require GBP');
    return { businessId: request.businessId, jobId: request.jobId, references: request.paymentReferences };
  };

  /** The paid charges of this job that a refund request draws on: reads only. */
  const refundCharges = async (request: RefundRequest) => {
    const job = refundScope(request);
    const charges: Stripe.Charge[] = [];
    for (const reference of [...new Set(job.references)].sort()) {
      const charge = await paidCharge(reference, job);
      if (charge) charges.push(charge);
    }
    return charges;
  };

  return {
    name: 'stripe',
    cards,
    // Stripe checks the thirty-minute minimum when it creates the session, after the DB hold.
    // Reserve a minute for provisioning without extending the recorded checkout expiry.
    minSessionMinutes: 31,
    ...(options.publishableKey
      ? {
          wallet: {
            publishableKey: options.publishableKey,
            owns: isIntent,
            async secretFor(reference: string) {
              if (!isIntent(reference)) return null;
              try {
                const intent = await retrieveIntent(reference);
                // `requires_action` is the bank checking a card someone already confirmed with, and
                // `processing` follows a confirmation: a second confirmation would race the first.
                return intent.status === 'requires_payment_method' ||
                  intent.status === 'requires_confirmation'
                  ? intent.client_secret
                  : null;
              } catch (error) {
                if (
                  error instanceof Stripe.errors.StripeInvalidRequestError &&
                  error.code === 'resource_missing'
                )
                  return null;
                throw error;
              }
            },
          },
        }
      : {}),
    async requestPayment(request) {
      if (!request.businessId) throw new Error('Stripe payment requires a business');
      assertBusiness(request.businessId);
      if (request.currency !== 'GBP') throw new Error('Stripe payments require GBP');
      const metadata = {
        businessId: request.businessId,
        jobId: request.jobId,
        checkoutId: request.checkoutId ?? request.idempotencyKey,
        ...(request.invoiceId ? { invoiceId: request.invoiceId } : {}),
      };
      if (request.wallet) {
        if (!options.publishableKey) throw new Error('Stripe wallet payments are not configured');
        if (request.invoiceId) throw new Error('a wallet payment books a quote, not an invoice');
        // Card only, as hosted Checkout is: Apple Pay and Google Pay are cards. The intent has no
        // expiry of its own, so the checkout's expiry job cancels it when the date's hold ends.
        const intent = await stripe.paymentIntents.create(
          {
            amount: amount(request.amountPence),
            currency: 'gbp',
            allowed_payment_method_types: ['card'],
            description: 'Handy Services booking',
            metadata: { ...metadata, flow: WALLET_FLOW },
          },
          { idempotencyKey: `${request.businessId}:${request.idempotencyKey}:wallet` },
        );
        if (!intent.client_secret) throw new Error('Stripe returned no client secret');
        return {
          ...intentPayment(intent, request.returnUrl ?? options.returnUrl),
          expiresAt: request.expiresAt ?? null,
          clientSecret: intent.client_secret,
        };
      }
      if (request.invoiceId && !request.expiresAt) {
        // Balance invoices stay payable after their fourteen-day due date. A Payment Link opens
        // fresh Checkout sessions and stops after one successful payment, rather than expiring daily.
        const key = `${request.businessId}:${request.idempotencyKey}`;
        const price = await stripe.prices.create(
          {
            currency: 'gbp',
            unit_amount: amount(request.amountPence),
            product_data: { name: 'Handy Services balance' },
          },
          { idempotencyKey: `${key}:price` },
        );
        const link = await stripe.paymentLinks.create(
          {
            line_items: [{ price: price.id, quantity: 1 }],
            payment_method_types: ['card'],
            metadata: { ...metadata, amountPence: String(request.amountPence) },
            payment_intent_data: { metadata },
            restrictions: { completed_sessions: { limit: 1 } },
            after_completion: { type: 'redirect', redirect: { url: request.returnUrl ?? options.returnUrl } },
          },
          { idempotencyKey: key },
        );
        return {
          reference: link.id,
          status: 'pending',
          amountPence: request.amountPence,
          payUrl: link.url,
          succeededAt: null,
          expiresAt: null,
        };
      }
      const session = await stripe.checkout.sessions.create(
        {
          mode: 'payment',
          allowed_payment_method_types: ['card'],
          success_url: request.returnUrl ?? options.returnUrl,
          // The return address tells the page the customer paid, so leaving unpaid never goes there.
          // Without an address of its own, Checkout shows no back link at all.
          ...(request.cancelUrl ? { cancel_url: request.cancelUrl } : {}),
          ...(request.expiresAt ? { expires_at: seconds(request.expiresAt) } : {}),
          metadata,
          payment_intent_data: { metadata },
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: 'gbp',
                unit_amount: amount(request.amountPence),
                product_data: {
                  name: request.invoiceId ? 'Handy Services balance' : 'Handy Services booking',
                },
              },
            },
          ],
        },
        { idempotencyKey: `${request.businessId}:${request.idempotencyKey}` },
      );
      return payment(session);
    },
    async getPayment(reference) {
      try {
        if (isIntent(reference)) return intentPayment(await retrieveIntent(reference));
        return reference.startsWith('plink_')
          ? await linkPayment(reference)
          : payment(await retrieve(reference));
      } catch (error) {
        if (error instanceof Stripe.errors.StripeInvalidRequestError && error.code === 'resource_missing')
          return null;
        throw error;
      }
    },
    async chargeFee(reference) {
      if (!isIntent(reference)) return null;
      const intent = await stripe.paymentIntents.retrieve(reference, {
        expand: ['latest_charge.balance_transaction'],
      });
      assertBusiness(intent.metadata?.businessId);
      const charge = typeof intent.latest_charge === 'object' ? intent.latest_charge : null;
      // A hosted Checkout payment is recorded under its session or link, a wallet or saved-card one under its intent.
      const own = intent.metadata?.flow === WALLET_FLOW || intent.metadata?.flow === SAVED_CARD_FLOW;
      const [session] = own
        ? []
        : (await stripe.checkout.sessions.list({ payment_intent: reference, limit: 1 })).data;
      const recordedAs = session
        ? typeof session.payment_link === 'string'
          ? session.payment_link
          : (session.payment_link?.id ?? session.id)
        : reference;
      return { reference: recordedAs, ...feeOf(charge) };
    },
    async cancelPayment(reference) {
      try {
        if (isIntent(reference)) {
          const intent = await retrieveIntent(reference);
          if (intent.status === 'succeeded' || intent.status === 'canceled') return intentPayment(intent);
          try {
            return intentPayment(await stripe.paymentIntents.cancel(reference));
          } catch (error) {
            // Payment can win the race with the cancel. Retrieve its authoritative outcome.
            if (error instanceof Stripe.errors.StripeInvalidRequestError)
              return intentPayment(await retrieveIntent(reference));
            throw error;
          }
        }
        if (reference.startsWith('plink_')) {
          const current = await linkPayment(reference);
          if (current.status === 'succeeded' || current.status === 'failed') return current;
          if (current.status === 'pending') await stripe.paymentLinks.update(reference, { active: false });
          // A deactivated link opens no new checkout, but one the customer opened before could still
          // be paid: expire each, so a withdrawn link takes no money. A link found deactivated has
          // them expired too, in case a withdrawal stopped half way. One paid meanwhile reads as paid.
          for await (const open of stripe.checkout.sessions.list({
            payment_link: reference,
            status: 'open',
            limit: 100,
          })) {
            try {
              await stripe.checkout.sessions.expire(open.id);
            } catch (error) {
              if (!(error instanceof Stripe.errors.StripeInvalidRequestError)) throw error;
            }
          }
          return linkPayment(reference);
        }
        const session = await retrieve(reference);
        if (session.status !== 'open') return payment(session);
        try {
          return payment(await stripe.checkout.sessions.expire(reference));
        } catch (error) {
          // Payment can win the race with expiry. Retrieve its authoritative outcome.
          if (error instanceof Stripe.errors.StripeInvalidRequestError)
            return payment(await retrieve(reference));
          throw error;
        }
      } catch (error) {
        if (error instanceof Stripe.errors.StripeInvalidRequestError && error.code === 'resource_missing')
          return null;
        throw error;
      }
    },
    readWebhook(delivery) {
      if (!delivery.signature || !delivery.secret) return null;
      let event: Stripe.Event;
      try {
        const now = seconds(delivery.now ?? new Date());
        const timestamps = delivery.signature.split(',').filter((part) => part.startsWith('t='));
        if (
          timestamps.length !== 1 ||
          Math.abs(now - Number(timestamps[0]!.slice(2))) > WEBHOOK_TOLERANCE_SECONDS
        )
          return null;
        event = stripe.webhooks.constructEvent(
          delivery.rawBody,
          delivery.signature,
          delivery.secret,
          WEBHOOK_TOLERANCE_SECONDS,
          undefined,
          now,
        );
      } catch {
        return null;
      }
      if (
        event.type === 'refund.created' ||
        event.type === 'refund.updated' ||
        event.type === 'refund.failed'
      ) {
        const refund = event.data.object;
        if (!refund.metadata?.request || refund.status !== 'succeeded') return 'ignored';
        try {
          const request = JSON.parse(refund.metadata.request) as RefundRequest;
          if (
            typeof request.businessId !== 'string' ||
            !request.businessId ||
            typeof request.jobId !== 'string' ||
            !request.jobId ||
            typeof request.ledgerKey !== 'string' ||
            !request.ledgerKey ||
            typeof request.idempotencyKey !== 'string' ||
            !request.idempotencyKey ||
            request.currency !== 'GBP' ||
            !Array.isArray(request.paymentReferences) ||
            !request.paymentReferences.length ||
            !request.paymentReferences.every(
              (reference) => typeof reference === 'string' && reference.length > 0,
            ) ||
            !Number.isSafeInteger(request.amountPence) ||
            request.amountPence <= 0
          )
            return 'ignored';
          return {
            id: event.id,
            type: 'payment.refunded',
            reference: refund.id,
            amountPence: request.amountPence,
            occurredAt: new Date(event.created * 1000),
            businessId: request.businessId,
            refundRequest: request,
          };
        } catch {
          return 'ignored';
        }
      }
      if (event.type === 'charge.updated') {
        // Stripe sets a late-captured charge's balance transaction, and so its fee, with this event.
        const charge = event.data.object;
        const intent = typeof charge.payment_intent === 'string' ? charge.payment_intent : null;
        if (
          !intent ||
          !charge.balance_transaction ||
          charge.status !== 'succeeded' ||
          charge.currency !== 'gbp' ||
          !charge.amount ||
          !charge.metadata?.businessId
        )
          return 'ignored';
        return {
          id: event.id,
          type: 'payment.fee_ready',
          reference: intent,
          amountPence: amount(charge.amount),
          businessId: charge.metadata.businessId,
          occurredAt: new Date(event.created * 1000),
        };
      }
      if (
        event.type === 'payment_intent.succeeded' ||
        event.type === 'payment_intent.canceled' ||
        event.type === 'payment_intent.payment_failed'
      ) {
        const intent = event.data.object;
        if (event.type === 'payment_intent.payment_failed') {
          // A declined attempt, in the wallet or on hosted Checkout: the customer may try again, so
          // the payment still stands and this says only why. A balance invoice's is not read.
          const { businessId, checkoutId, invoiceId } = intent.metadata ?? {};
          if (!businessId || !checkoutId || invoiceId || intent.currency !== 'gbp' || !intent.amount)
            return 'ignored';
          return {
            id: event.id,
            type: 'payment.declined',
            reference: intent.id,
            amountPence: amount(intent.amount),
            businessId,
            checkoutId,
            declineReason: declineReason(intent.last_payment_error),
            occurredAt: new Date(event.created * 1000),
          };
        }
        // A hosted Checkout session has an intent of its own, which says what its session already
        // says. Only a wallet payment this adapter created is settled or ended from its intent.
        // A saved card charged for a booking's deposit is a wallet-like payment of its checkout; one
        // charged for a plan's month is settled from the provider's answer and the plan's clock.
        // A saved card's intent is cancelled only after a refusal the booking has already heard of.
        const ours =
          intent.metadata?.flow === WALLET_FLOW ||
          (intent.metadata?.flow === SAVED_CARD_FLOW &&
            Boolean(intent.metadata.checkoutId) &&
            event.type === 'payment_intent.succeeded');
        if (!ours || !intent.metadata.businessId) return 'ignored';
        if (intent.currency !== 'gbp') return 'ignored';
        const paid = event.type === 'payment_intent.succeeded';
        const taken = paid ? intent.amount_received : intent.amount;
        if (!taken) return 'ignored';
        return {
          id: event.id,
          type: paid ? 'payment.succeeded' : 'payment.expired',
          reference: intent.id,
          amountPence: amount(taken),
          businessId: intent.metadata.businessId,
          ...(intent.metadata.checkoutId ? { checkoutId: intent.metadata.checkoutId } : {}),
          occurredAt: new Date(event.created * 1000),
        };
      }
      if (
        event.type !== 'checkout.session.completed' &&
        event.type !== 'checkout.session.async_payment_succeeded' &&
        event.type !== 'checkout.session.async_payment_failed' &&
        event.type !== 'checkout.session.expired'
      )
        return 'ignored';
      const session = event.data.object;
      if (session.metadata?.flow === CARD_PAGE_FLOW) {
        // An expired page is read by the plan's clock; only a completed one says something new.
        if (event.type === 'checkout.session.expired' || !session.metadata.businessId) return 'ignored';
        return {
          id: event.id,
          type: 'card.page_completed',
          reference: session.id,
          amountPence: session.amount_total ?? 0,
          businessId: session.metadata.businessId,
          occurredAt: new Date(event.created * 1000),
        };
      }
      if (session.currency !== 'gbp' || !session.amount_total || !session.metadata?.businessId)
        return 'ignored';
      const type =
        event.type === 'checkout.session.expired'
          ? 'payment.expired'
          : event.type === 'checkout.session.async_payment_failed'
            ? 'payment.failed'
            : session.payment_status === 'paid'
              ? 'payment.succeeded'
              : null;
      if (!type) return 'ignored';
      return {
        id: event.id,
        type,
        reference:
          typeof session.payment_link === 'string'
            ? session.payment_link
            : (session.payment_link?.id ?? session.id),
        amountPence: amount(session.amount_total),
        businessId: session.metadata.businessId,
        ...(session.metadata.checkoutId ? { checkoutId: session.metadata.checkoutId } : {}),
        occurredAt: new Date(event.created * 1000),
      };
    },
    async refundPayment(request) {
      if (!request.businessId || !request.ledgerKey || !request.paymentReferences?.length)
        throw new Error('Stripe refund requires scoped payment references');
      assertBusiness(request.businessId);
      if (request.currency !== 'GBP') throw new Error('Stripe refunds require GBP');
      const encoded = JSON.stringify({
        idempotencyKey: request.idempotencyKey,
        amountPence: request.amountPence,
        currency: request.currency,
        businessId: request.businessId,
        jobId: request.jobId,
        ledgerKey: request.ledgerKey,
        paymentReferences: request.paymentReferences,
      });
      if (encoded.length > 500) throw new Error('refund metadata exceeds Stripe limit');
      let remaining = amount(request.amountPence);
      const charges = await refundCharges(request);
      const existing = await refundsUnder(
        charges.map((charge) => charge.id),
        request.idempotencyKey,
      );
      const successful = existing.filter((refund) => !gone(refund));
      for (const refund of successful) remaining -= refund.amount;
      if (remaining < 0) throw new Error('refund retry amount changed');
      if (charges.reduce((sum, charge) => sum + charge.amount - charge.amount_refunded, 0) < remaining) {
        // Refused before anything was sent: a definite no, so the card can say nothing went back and
        // leave the job's other refunds free. Once part of this attempt has gone, what it left is unknown.
        if (successful.length) throw new Error('refund exceeds job payments');
        return {
          reference: '',
          amountPence: request.amountPence,
          status: 'failed',
          failure: 'exceeds_payments',
          succeededAt: null,
        };
      }
      const results = [...successful];
      for (const charge of charges) {
        if (!remaining) break;
        if (successful.some((refund) => refund.charge === charge.id)) continue;
        const part = Math.min(remaining, charge.amount - charge.amount_refunded);
        if (!part) continue;
        const refund = await stripe.refunds.create(
          {
            charge: charge.id,
            amount: part,
            metadata: { attempt: request.idempotencyKey, request: encoded },
          },
          {
            idempotencyKey: `${request.businessId}:${request.idempotencyKey}:${charge.id}:${existing.filter((refund) => refund.charge === charge.id).length}`,
          },
        );
        results.push(refund);
        remaining -= refund.amount;
      }
      if (remaining) throw new Error('refund allocation incomplete');
      const failed = results.find((refund) => refund.status === 'failed' || refund.status === 'canceled');
      const succeeded = results.every((refund) => refund.status === 'succeeded');
      return {
        reference: results.map((refund) => refund.id).join(','),
        amountPence: request.amountPence,
        status:
          failed && !results.some((refund) => refund.status === 'succeeded' || refund.status === 'pending')
            ? 'failed'
            : succeeded
              ? 'succeeded'
              : 'pending',
        failure: failed?.failure_reason ?? null,
        succeededAt: succeeded ? new Date(Math.max(...results.map((refund) => refund.created)) * 1000) : null,
      };
    },
    async findRefund(request) {
      const job = refundScope(request);
      const under: Stripe.Refund[] = [];
      for (const reference of [...new Set(job.references)].sort()) {
        const refunds = await refundsOn(reference, job);
        // A part under the key may sit on a charge it cannot read: nothing is known of the refund yet.
        if (!refunds) return null;
        under.push(...refunds.filter((refund) => refund.metadata?.attempt === request.idempotencyKey));
      }
      const made = under.filter((refund) => !gone(refund));
      // Every part refused is a refusal: nothing went back, and a new try is a new key.
      if (!made.length && under.length)
        return { ...providerRefund(under.at(-1)!), amountPence: request.amountPence };
      const madePence = made.reduce((sum, refund) => sum + refund.amount, 0);
      // Made only in part, each part final: nobody sends the rest under this key, as recovery only reads.
      if (madePence < amount(request.amountPence) && made.every((refund) => refund.status === 'succeeded'))
        return made.length
          ? {
              reference: made.map((refund) => refund.id).join(','),
              amountPence: request.amountPence,
              status: 'failed',
              failure: under.find(gone)?.failure_reason ?? 'partial',
              succeededAt: new Date(Math.max(...made.map((refund) => refund.created)) * 1000),
              madePence,
            }
          : null;
      if (madePence !== amount(request.amountPence)) return null;
      const succeeded = made.every((refund) => refund.status === 'succeeded');
      return {
        reference: made.map((refund) => refund.id).join(','),
        amountPence: request.amountPence,
        status: succeeded ? 'succeeded' : 'pending',
        failure: null,
        succeededAt: succeeded ? new Date(Math.max(...made.map((refund) => refund.created)) * 1000) : null,
      };
    },
    async refundAsked(request) {
      const job = refundScope(request);
      for (const reference of [...new Set(job.references)].sort()) {
        const refunds = await refundsOn(reference, job);
        if (!refunds) return null;
        if (refunds.some((refund) => refund.metadata?.attempt === request.idempotencyKey)) return true;
      }
      return false;
    },
    async refundDrewOn(request) {
      assertBusiness(request.businessId);
      const refunds = await refundsOn(request.paymentReference, request);
      if (!refunds) return null;
      return request.idempotencyKeys.filter((key) =>
        refunds.some((refund) => refund.metadata?.attempt === key && !gone(refund)),
      );
    },
    // Contractor payouts require a separate approved Connect onboarding lane.
    async sendPayout() {
      throw new Error('Stripe contractor payouts are not configured');
    },
    async getPayout() {
      return null;
    },
  };
}
