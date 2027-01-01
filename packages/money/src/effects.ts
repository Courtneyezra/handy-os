/**
 * Every saved-card charge and every refund asked of the payment provider goes through here, under one
 * effect key (`effect_intents`, @handy-os/db) recorded before the provider is called. The provider's own
 * idempotency key stays what it was; the effect key is the durable record that the call was made.
 *
 *   - Only the caller that claims the key calls the provider's create. A repeat reads the record.
 *   - A create that threw, or answered `pending`, is held. A later caller never creates again: it asks
 *     the provider's read-only lookup what it holds under the same key, and records that answer.
 *   - A lookup that finds nothing, finds a refund made only in part, or names another amount leaves the
 *     effect held, and nothing is booked from it.
 *   - A claim another caller is still answering for is held: this caller asks nothing. One older than
 *     `EFFECT_STALE_MS` has nobody behind it and is held as unknown.
 */
import { CARD_DECLINE_REASONS, systemActor, type Actor, type CardDeclineReason } from '@handy-os/contracts';
import {
  claimEffect,
  dispatchEffect,
  EFFECT_STALE_MS,
  holdStaleEffect,
  recordEffect,
  settleEffect,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
  type EffectIntent,
  type EffectReply,
} from '@handy-os/db';
import type {
  CardChargeRequest,
  CardChargeResult,
  CardRefund,
  PaymentProvider,
  ProviderRefund,
  RefundRequest,
  SavedCards,
} from './provider';

/**
 * A charge held with its answer unknown, thrown where the caller always treated a provider it could not
 * reach as a failed try (a queue job that retries): the retry only looks, and never charges again.
 */
export class EffectHeldError extends Error {
  constructor(readonly effectKey: string) {
    super(`the effect ${effectKey} is held with its answer unknown`);
    this.name = 'EffectHeldError';
  }
}

const MONEY = systemActor('money-effect');

interface Once<T> {
  effectKey: string;
  kind: 'charge' | 'refund';
  operation: string;
  subjectRef: string;
  amountPence: number;
  provider: string;
  /** The one call that moves money. Only the caller that claims the key makes it. */
  ask: () => Promise<T>;
  /** What the provider already holds under this key, read only. Recovery calls this and never `ask`. */
  lookup?: () => Promise<T | null>;
  reply: (answer: T) => EffectReply;
  /** False for an answer that is not what was asked for: it is held, never booked. */
  valid: (answer: T) => boolean;
  rebuild: (intent: EffectIntent) => T;
  /** Look even while another caller's create is out: the provider's own telling (its webhook). */
  askAfterInFlight?: boolean;
  /** Never create: a key nobody has sent is recorded from the provider's answer, or left unsent. */
  readOnly?: boolean;
  at: Date;
  by?: Actor;
}

/** The provider's answer, or null while the effect is held and nothing proven is known. */
async function once<T>(db: Database, business: BusinessContext, input: Once<T>): Promise<T | null> {
  const by = input.by ?? MONEY;
  const facts = {
    effectKey: input.effectKey,
    kind: input.kind,
    operation: input.operation,
    subjectRef: input.subjectRef,
    amountPence: input.amountPence,
    provider: input.provider,
    at: input.at,
    by,
  };
  let row: EffectIntent;
  if (input.readOnly) {
    row = (await withBusiness(db, business, (scope) => recordEffect(scope, facts))).intent;
  } else {
    const sent = await dispatchEffect<EffectReply & { answer: T }>(db, business, {
      ...facts,
      send: async () => {
        const answer = await input.ask();
        const reply: EffectReply = input.valid(answer) ? input.reply(answer) : { status: 'pending' };
        return { ...reply, answer };
      },
    });
    row = sent.intent;
    if (sent.sent) return answered(input, sent.reply?.answer ?? null, row);
  }
  if (row.state === 'submitting' && input.at.getTime() - row.updatedAt.getTime() >= EFFECT_STALE_MS)
    row = await withBusiness(db, business, (scope) => holdStaleEffect(scope, input.effectKey, input.at, by));
  if (row.state === 'confirmed' || row.state === 'failed') return input.rebuild(row);
  const mayLook =
    row.state === 'submitted_unknown' ||
    (row.state === 'submitting' && input.askAfterInFlight) ||
    (row.state === 'intent' && input.readOnly);
  if (!mayLook || !input.lookup) return null;
  let answer: T | null;
  try {
    answer = await input.lookup();
  } catch (error) {
    // The provider's own telling must fail when its record could not be read: an acknowledged webhook
    // is never delivered again, and no later press asks for this key. A press stays held instead.
    if (input.readOnly) throw error;
    return null;
  }
  if (!answer || !input.valid(answer)) return null;
  const outcome = input.reply(answer);
  if (outcome.status === 'pending') return answer;
  const found = outcome.status;
  const settled = await withBusiness(db, business, async (scope) => {
    // The provider's record of an effect nobody here had claimed: it stands for the one submission.
    if (row.state === 'intent') await claimEffect(scope, input.effectKey, input.at, by);
    return settleEffect(
      scope,
      input.effectKey,
      {
        state: found,
        providerReference: outcome.providerReference,
        receipt: outcome.receipt,
        providerAt: outcome.providerAt,
      },
      input.at,
      by,
    );
  });
  return answered(input, answer, settled);
}

/**
 * What the caller is told. Once the row is settled, the row is what the books follow: another caller,
 * or the provider's webhook, may have settled it first, and an answer that disagrees is not booked.
 */
function answered<T>(input: Once<T>, answer: T | null, row: EffectIntent): T | null {
  if (row.state === 'confirmed' || row.state === 'failed') {
    const agrees = answer !== null && input.valid(answer) && input.reply(answer).status === row.state;
    return agrees ? answer : input.rebuild(row);
  }
  return answer !== null && input.valid(answer) ? answer : null;
}

const refundReply = (refund: ProviderRefund): EffectReply =>
  refund.status === 'succeeded'
    ? {
        status: 'confirmed',
        providerReference: refund.reference,
        receipt: `refund:${refund.reference}`,
        providerAt: refund.succeededAt,
      }
    : refund.status === 'failed' || refund.status === 'cancelled'
      ? { status: 'failed', providerReference: refund.reference, receipt: refund.failure }
      : { status: 'pending', providerReference: refund.reference };

const rebuiltRefund = (intent: EffectIntent): ProviderRefund => ({
  reference: intent.providerReference ?? '',
  status: intent.state === 'confirmed' ? 'succeeded' : 'failed',
  amountPence: intent.amountPence!,
  failure: intent.state === 'failed' ? intent.localReceipt : null,
  succeededAt: intent.state === 'confirmed' ? (intent.providerSettledAt ?? intent.updatedAt) : null,
});

/** A refund that carries a reference and the pence asked for; anything else is held. */
const refundIsAsked = (refund: ProviderRefund, amountPence: number) =>
  refund.reference !== '' && refund.amountPence === amountPence;

/** The refund request's own key is the effect's, so a press, a retry and a webhook find one row. */
export const refundEffectKey = (request: Pick<RefundRequest, 'idempotencyKey'>) =>
  `refund:${request.idempotencyKey}`;

/**
 * Ask the provider to give a job's money back, once for the request's key. Null while it is held with
 * nothing known. `readOnly` and `askAfterInFlight` are the provider's own telling (`confirmHeldRefund`).
 */
export function refundOnce(
  db: Database,
  business: BusinessContext,
  payments: Pick<PaymentProvider, 'name' | 'refundPayment' | 'findRefund'>,
  request: RefundRequest,
  at: Date,
  by?: Actor,
  options: { askAfterInFlight?: boolean; readOnly?: boolean } = {},
): Promise<ProviderRefund | null> {
  return once(db, business, {
    ...options,
    effectKey: refundEffectKey(request),
    kind: 'refund',
    operation: 'refund_payment',
    subjectRef: `job:${request.jobId}`,
    amountPence: request.amountPence,
    provider: payments.name,
    ask: () => payments.refundPayment(request),
    lookup: payments.findRefund ? () => payments.findRefund!(request) : undefined,
    valid: (refund) => refundIsAsked(refund, request.amountPence),
    reply: refundReply,
    rebuild: rebuiltRefund,
    at,
    by,
  });
}

/** The record a card refund is for, and what it is for when that is not a plain card refund. */
export interface CardRefundAbout {
  /** Named by its kind and id, as `effect_intents` keeps it: `job:<id>`, `plan_charge:<id>`. */
  subjectRef: string;
  operation?: string;
}

export const cardRefundEffectKey = (request: Pick<CardRefund, 'idempotencyKey'>) =>
  `card-refund:${request.idempotencyKey}`;

const cardRefundFacts = (provider: string, request: CardRefund, about: CardRefundAbout) => ({
  effectKey: cardRefundEffectKey(request),
  kind: 'refund' as const,
  operation: about.operation ?? 'refund_saved_card',
  subjectRef: about.subjectRef,
  amountPence: request.amountPence,
  provider,
});

/**
 * Record a card refund as owed inside the caller's own transaction, before anything asks for it: a
 * crash after that transaction commits leaves an unsent intent for a sweep (`unsettledEffects`) to send
 * once through `cardRefundOnce`.
 */
export async function oweCardRefund(
  scope: BusinessScope,
  provider: string,
  request: CardRefund,
  about: CardRefundAbout,
  at: Date,
  by?: Actor,
): Promise<void> {
  await recordEffect(scope, { ...cardRefundFacts(provider, request, about), at, by: by ?? MONEY });
}

/** The same as `refundOnce`, for a refund of a saved-card charge or of what a card page took. */
export function cardRefundOnce(
  db: Database,
  business: BusinessContext,
  provider: { name: string; cards: Pick<SavedCards, 'refund' | 'findRefund'> },
  request: CardRefund,
  about: CardRefundAbout,
  at: Date,
  by?: Actor,
): Promise<ProviderRefund | null> {
  return once(db, business, {
    ...cardRefundFacts(provider.name, request, about),
    ask: () => provider.cards.refund(request),
    lookup: provider.cards.findRefund ? () => provider.cards.findRefund!(request) : undefined,
    valid: (refund) => refundIsAsked(refund, request.amountPence),
    reply: refundReply,
    rebuild: rebuiltRefund,
    at,
    by,
  });
}

/** What a charge answers. `held` is nothing known, so a caller never books money it has not seen. */
export type ChargeOnce = CardChargeResult | { status: 'held' };

const chargeReply = (charge: CardChargeResult): EffectReply =>
  charge.status === 'succeeded'
    ? { status: 'confirmed', providerReference: charge.reference, providerAt: charge.at }
    : charge.status === 'declined'
      ? { status: 'failed', providerReference: charge.reference, receipt: charge.reason }
      : { status: 'pending', providerReference: charge.reference };

const declineReason = (word: string | null): CardDeclineReason =>
  (CARD_DECLINE_REASONS as readonly string[]).includes(word ?? '') ? (word as CardDeclineReason) : 'declined';

export const chargeEffectKey = (request: Pick<CardChargeRequest, 'idempotencyKey'>) =>
  `charge:${request.idempotencyKey}`;

/** Charge a saved card, once for the request's key. */
export async function chargeOnce(
  db: Database,
  business: BusinessContext,
  provider: { name: string; cards: Pick<SavedCards, 'charge' | 'findCharge'> },
  request: CardChargeRequest,
  at: Date,
  by?: Actor,
): Promise<ChargeOnce> {
  const answer = await once<CardChargeResult>(db, business, {
    effectKey: chargeEffectKey(request),
    kind: 'charge',
    operation: 'charge_saved_card',
    subjectRef:
      'checkoutId' in request.about
        ? `checkout:${request.about.checkoutId}`
        : `plan_charge:${request.about.chargeId}`,
    amountPence: request.amountPence,
    provider: provider.name,
    ask: () => provider.cards.charge(request),
    lookup: provider.cards.findCharge ? () => provider.cards.findCharge!(request) : undefined,
    valid: (charge) => charge.status === 'declined' || charge.reference !== '',
    reply: chargeReply,
    rebuild: (intent) =>
      intent.state === 'confirmed'
        ? {
            status: 'succeeded',
            reference: intent.providerReference ?? '',
            at: intent.providerSettledAt ?? intent.updatedAt,
          }
        : {
            status: 'declined',
            reference: intent.providerReference,
            reason: declineReason(intent.localReceipt),
          },
    at,
    by,
  });
  return answer ?? { status: 'held' };
}
