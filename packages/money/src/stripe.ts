import Stripe from 'stripe';
import { pence } from './pence';
import {
  WEBHOOK_TOLERANCE_SECONDS,
  type PaymentProvider,
  type ProviderPayment,
  type RefundRequest,
} from './provider';

const seconds = (date: Date) => Math.floor(date.getTime() / 1000);
function amount(value: number): number {
  if (!pence(value, 'Stripe amount')) throw new RangeError('a payment must be positive');
  return value;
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
    expiresAt: new Date(session.expires_at * 1000),
  };
}

/** Card-only hosted Checkout. Inject the SDK in tests; never substitute a local money writer. */
export function createStripePaymentProvider(options: {
  secretKey: string;
  returnUrl: string;
  /** Production credentials belong to this one business. */
  businessId?: string;
  client?: Stripe;
}): PaymentProvider {
  const stripe = options.client ?? new Stripe(options.secretKey, { maxNetworkRetries: 2 });
  const assertBusiness = (businessId: string | undefined) => {
    if (options.businessId && businessId !== options.businessId)
      throw new Error('Stripe credentials belong to another business');
  };
  const retrieve = async (reference: string) => {
    const session = await stripe.checkout.sessions.retrieve(reference, {
      expand: ['payment_intent.latest_charge'],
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
  return {
    name: 'stripe',
    // Stripe checks the thirty-minute minimum when it creates the session, after the DB hold.
    // Reserve a minute for provisioning without extending the recorded checkout expiry.
    minSessionMinutes: 31,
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
          cancel_url: request.returnUrl ?? options.returnUrl,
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
        return reference.startsWith('plink_')
          ? await linkPayment(reference)
          : payment(await retrieve(reference));
      } catch (error) {
        if (error instanceof Stripe.errors.StripeInvalidRequestError && error.code === 'resource_missing')
          return null;
        throw error;
      }
    },
    async cancelPayment(reference) {
      try {
        if (reference.startsWith('plink_')) {
          const current = await linkPayment(reference);
          if (current.status !== 'pending') return current;
          await stripe.paymentLinks.update(reference, { active: false });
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
      if (event.type === 'payment_intent.payment_failed') {
        const intent = event.data.object;
        if (intent.currency !== 'gbp' || !intent.metadata.businessId || !intent.metadata.checkoutId)
          return 'ignored';
        return {
          id: event.id,
          type: 'payment.failed',
          reference: intent.id,
          amountPence: amount(intent.amount),
          businessId: intent.metadata.businessId,
          checkoutId: intent.metadata.checkoutId,
          ...(intent.metadata.invoiceId ? { invoiceId: intent.metadata.invoiceId } : {}),
          occurredAt: new Date(event.created * 1000),
        };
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
      if (
        event.type !== 'checkout.session.completed' &&
        event.type !== 'checkout.session.async_payment_succeeded' &&
        event.type !== 'checkout.session.async_payment_failed' &&
        event.type !== 'checkout.session.expired'
      )
        return 'ignored';
      const session = event.data.object;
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
      const charges: Stripe.Charge[] = [];
      const existing: Stripe.Refund[] = [];
      for (const reference of [...new Set(request.paymentReferences)].sort()) {
        const session = reference.startsWith('plink_')
          ? await paidLinkSession(reference)
          : await retrieve(reference);
        if (!session) continue;
        if (session.metadata?.businessId !== request.businessId || session.metadata.jobId !== request.jobId)
          throw new Error('refund payment belongs to another job');
        const intent = typeof session.payment_intent === 'object' ? session.payment_intent : null;
        const charge = intent && typeof intent.latest_charge === 'object' ? intent.latest_charge : null;
        if (!charge || !charge.paid || charge.currency !== 'gbp') continue;
        charges.push(charge);
        for await (const refund of stripe.refunds.list({ charge: charge.id, limit: 100 })) {
          if (refund.metadata?.attempt === request.idempotencyKey) existing.push(refund);
        }
      }
      const successful = existing.filter(
        (refund) => refund.status !== 'failed' && refund.status !== 'canceled',
      );
      for (const refund of successful) remaining -= refund.amount;
      if (remaining < 0) throw new Error('refund retry amount changed');
      if (charges.reduce((sum, charge) => sum + charge.amount - charge.amount_refunded, 0) < remaining)
        throw new Error('refund exceeds job payments');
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
    // Contractor payouts require a separate approved Connect onboarding lane.
    async sendPayout() {
      throw new Error('Stripe contractor payouts are not configured');
    },
    async getPayout() {
      return null;
    },
  };
}
