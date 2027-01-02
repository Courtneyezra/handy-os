/**
 * Every saved-card charge, every hosted payment put up for a customer to pay, and every refund asked of
 * the payment provider goes through here, under one effect key (`effect_intents`, @handy-os/db) recorded
 * before the provider is called. The provider keeps its own idempotency key; the effect key is the
 * durable record that the call was made.
 *
 *   - Only the caller that claims the key calls the provider's create for a charge or a refund. A repeat
 *     reads the record.
 *   - A create that threw, or answered `pending`, is held. A later caller never creates again: it asks
 *     the provider's read-only lookup what it holds under the same key, and records that answer.
 *   - A lookup that finds nothing, finds a refund made only in part, or names another amount leaves the
 *     effect held, and nothing is booked from it (a Guarantee refund made in part: `settlePartialRefund`).
 *   - A hosted payment moves no money when it is put up, so it is asked again under the provider's same
 *     idempotency key, which hands back the same payable (`payableOnce`); its receipt settles it.
 *   - A claim another caller is still answering for is held: this caller asks nothing. One older than
 *     `EFFECT_STALE_MS` has nobody behind it and is held as unknown.
 */
import { CARD_DECLINE_REASONS, systemActor, type Actor, type CardDeclineReason } from '@handy-os/contracts';
import {
  claimEffect,
  dispatchEffect,
  EFFECT_STALE_MS,
  holdStaleEffect,
  readEffect,
  recordEffect,
  settleChargesByReceipt,
  settleEffect,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
  type EffectIntent,
  type EffectReply,
} from '@handy-os/db';
import { PaymentMismatchError } from './errors';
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
  /** The caller read the provider under the refund's earlier attempt keys first (`dispatchEffect`). */
  earlierKeysRead?: boolean;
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
      earlierKeysRead: input.earlierKeysRead,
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

/** The receipt of a refund settled as made only in part: what went back, in pence. */
const PARTIAL = 'partial:';

/** A refund settled as made only in part (`settlePartialRefund`): each of its parts is final. */
const settledInPart = (intent: EffectIntent) =>
  intent.state === 'failed' && !!intent.localReceipt?.startsWith(PARTIAL);

const rebuiltRefund = (intent: EffectIntent): ProviderRefund => {
  const made = intent.localReceipt?.startsWith(PARTIAL)
    ? Number(intent.localReceipt.slice(PARTIAL.length))
    : 0;
  return {
    reference: intent.providerReference ?? '',
    status: intent.state === 'confirmed' ? 'succeeded' : 'failed',
    amountPence: intent.amountPence!,
    failure: intent.state === 'failed' ? intent.localReceipt : null,
    succeededAt: intent.state === 'confirmed' || made ? (intent.providerSettledAt ?? intent.updatedAt) : null,
    ...(made ? { madePence: made } : {}),
  };
};

/**
 * A refund of the pence asked for that carries a reference, or a refusal of them with none: the
 * provider refused before making anything (a refund the named payments cannot cover), so nothing can
 * still go back under the key. Anything else is held, one made only in part too: only
 * `settlePartialRefund` settles it, once its ask cannot still be sending parts.
 */
const refundIsAsked = (refund: ProviderRefund, amountPence: number) =>
  (refund.reference !== '' || refund.status === 'failed') &&
  refund.amountPence === amountPence &&
  refund.madePence === undefined;

/** The refund request's own key is the effect's, so a press, a retry and a webhook find one row. */
export const refundEffectKey = (request: Pick<RefundRequest, 'idempotencyKey'>) =>
  `refund:${request.idempotencyKey}`;

/**
 * Ask the provider to give a job's money back, once for the request's key. Null while it is held with
 * nothing known. `readOnly` and `askAfterInFlight` are the provider's own telling (`confirmHeldRefund`).
 * `lookFrom` reads every payment of the job as it stands, when the one submission may have named
 * payments the request does not: another release, or a payment taken since the press, may have put one
 * in it. It is read again at each read of the provider, never kept from the press: a lookup reads the
 * refund on those payments, since a refund refused on the payments asked of it may have a part made on
 * another, and only every part refused ends it. With it, a key nobody here has claimed is claimed only
 * once the provider answers that it holds no part under the key on any of them (`refundAsked`): a
 * release from before effect keys asked the provider itself, with no row here. When it holds one,
 * nothing is sent and that refund is read as the provider's own telling is: every part refused, or the
 * whole amount made, is recorded from that read, and anything else, or no answer, leaves it unsent and
 * held. With it too, a refusal no read of those payments gave here (the provider's answer to a send,
 * or one recorded before) is answered only once a read of them now finds no part under the key that
 * the provider has not refused; otherwise it is null, so the caller keeps the attempt and its key.
 * `pastKeys` are the keys the same refund was asked under before this one: a key nobody here has
 * claimed is sent under only once none of them holds a part made or not yet settled on any of those
 * payments (`refundDrewOn`). One that does, or a read that fails, sends nothing and answers null.
 * A past key whose refund settled as made in part (`settlePartialRefund`) is not read: every part of it
 * is final and what went back is posted, and the key moved past it only with that posting, so this
 * refund is for the rest. Given with `lookFrom`, its claim says so, and only such a claim may send under
 * a key moved past one already asked (migration 0209): a release from before that read names no
 * `pastKeys`.
 */
export async function refundOnce(
  db: Database,
  business: BusinessContext,
  payments: Pick<PaymentProvider, 'name' | 'refundPayment' | 'findRefund' | 'refundAsked' | 'refundDrewOn'>,
  request: RefundRequest,
  at: Date,
  by?: Actor,
  {
    lookFrom,
    pastKeys,
    ...options
  }: {
    askAfterInFlight?: boolean;
    readOnly?: boolean;
    lookFrom?: () => Promise<string[]>;
    pastKeys?: string[];
  } = {},
): Promise<ProviderRefund | null> {
  const looked = async () => (lookFrom ? { ...request, paymentReferences: await lookFrom() } : request);
  // A lookup reads every payment of the job at that moment, so a refusal it reads needs no second read.
  let refusalRead = false;
  const confirmed = async (answer: ProviderRefund | null): Promise<ProviderRefund | null> => {
    if (!lookFrom || !answer || !refused(answer) || refusalRead) return answer;
    try {
      const now = await looked();
      const asked = await payments.refundAsked?.(now);
      if (asked === false) return answer;
      if (!asked) return null;
      const found = await payments.findRefund?.(now);
      return found && refused(found) ? answer : null;
    } catch {
      return null;
    }
  };
  // Whether no earlier key holds a part made or not yet settled on any payment of the job, read now.
  const pastUntouched = async (): Promise<boolean> => {
    const unposted = await withBusiness(db, business, async (scope) => {
      const keys: string[] = [];
      for (const idempotencyKey of pastKeys ?? []) {
        const row = await readEffect(scope, refundEffectKey({ idempotencyKey }));
        if (!(row && settledInPart(row))) keys.push(idempotencyKey);
      }
      return keys;
    });
    if (!unposted.length) return true;
    if (!payments.refundDrewOn || !request.businessId) return false;
    try {
      for (const paymentReference of (await looked()).paymentReferences ?? []) {
        const drew = await payments.refundDrewOn({
          businessId: request.businessId,
          jobId: request.jobId,
          paymentReference,
          idempotencyKeys: unposted,
        });
        if (!drew || drew.length) return false;
      }
      return true;
    } catch {
      return false;
    }
  };
  const refund: Once<ProviderRefund> = {
    effectKey: refundEffectKey(request),
    kind: 'refund',
    operation: 'refund_payment',
    subjectRef: `job:${request.jobId}`,
    amountPence: request.amountPence,
    provider: payments.name,
    ask: () => payments.refundPayment(request),
    lookup: payments.findRefund
      ? async () => {
          const answer = await payments.findRefund!(await looked());
          refusalRead ||= !!answer && refused(answer);
          return answer;
        }
      : undefined,
    valid: (answer) => refundIsAsked(answer, request.amountPence),
    reply: refundReply,
    rebuild: rebuiltRefund,
    at,
    by,
  };
  if (lookFrom && !options.readOnly) {
    const row = await withBusiness(db, business, (scope) => readEffect(scope, refund.effectKey));
    if (!row || row.state === 'intent') {
      const asked = payments.refundAsked
        ? await looked()
            .then((request) => payments.refundAsked!(request))
            .catch(() => null)
        : null;
      if (asked === null) return null;
      // Read as the provider's own telling, a lookup that fails would throw; a press stays held instead.
      const lookup = refund.lookup;
      if (asked)
        return confirmed(
          await once(db, business, {
            ...refund,
            readOnly: true,
            lookup: lookup && (() => lookup().catch(() => null)),
          }),
        );
      // Another release may have moved the card past an earlier key on a read of fewer payments, with a
      // part of that refund made: a send under this key could give back more than was approved.
      if (pastKeys?.length && !(await pastUntouched())) return null;
    }
  }
  return confirmed(
    await once(db, business, {
      ...refund,
      ...options,
      earlierKeysRead: lookFrom !== undefined && pastKeys !== undefined,
    }),
  );
}

/**
 * A held refund the provider made only in part and will make no more of (`ProviderRefund.madePence`),
 * settled as failed with what went back kept in its receipt, so the caller books that part and asks for
 * the rest under a new key. Only once the effect has been held `EFFECT_STALE_MS`: until then the create
 * that was asked may still be sending a part, which a lookup would miss. A refund settled so already
 * answers as it was. Null while nothing of the kind is known, or while it cannot be read. `lookFrom` is
 * `refundOnce`'s: the refund is read on every payment of the job as it stands, since a part of it may
 * sit on one its request does not name, and a part missed there would be asked for twice.
 */
export async function settlePartialRefund(
  db: Database,
  business: BusinessContext,
  payments: Pick<PaymentProvider, 'name' | 'findRefund'>,
  request: RefundRequest,
  at: Date,
  by?: Actor,
  { lookFrom }: { lookFrom?: () => Promise<string[]> } = {},
): Promise<ProviderRefund | null> {
  const effectKey = refundEffectKey(request);
  const held = await withBusiness(db, business, (scope) => readEffect(scope, effectKey));
  if (held && settledInPart(held)) return rebuiltRefund(held);
  if (
    held?.state !== 'submitted_unknown' ||
    at.getTime() - held.updatedAt.getTime() < EFFECT_STALE_MS ||
    !payments.findRefund
  )
    return null;
  const found = await (
    lookFrom
      ? lookFrom().then((paymentReferences) => payments.findRefund!({ ...request, paymentReferences }))
      : payments.findRefund(request)
  ).catch(() => null);
  if (!found?.madePence || found.reference === '' || found.amountPence !== request.amountPence) return null;
  const settled = await withBusiness(db, business, (scope) =>
    settleEffect(
      scope,
      effectKey,
      {
        state: 'failed',
        providerReference: found.reference,
        receipt: `${PARTIAL}${found.madePence}`,
        providerAt: found.succeededAt,
      },
      at,
      by ?? MONEY,
    ),
  );
  return settled.state === 'confirmed' || settled.state === 'failed' ? rebuiltRefund(settled) : null;
}

const refused = (refund: ProviderRefund) => refund.status === 'failed' || refund.status === 'cancelled';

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

/** A hosted payment's effect key, from the key the provider keeps with it (`PaymentRequest.checkoutId`). */
export const payableEffectKey = (key: string) => `charge:payable:${key}`;

export interface Payable {
  /** The key the payment is asked under, which the provider keeps with it and tells back. */
  key: string;
  /** What it pays, named as `effect_intents` keeps it: `checkout:<id>`, `invoice:<id>`, `plan_charge:<id>`. */
  subjectRef: string;
  amountPence: number;
  provider: string;
  at: Date;
  by?: Actor;
}

/**
 * Key a hosted payment before it is put up: a Checkout session or wallet intent for a quote, a balance
 * link, a card page that takes a month. The provider's idempotency key hands back the same payable for
 * the same key, so asking again after a lost answer is safe; the effect is the record that this
 * obligation was put up for payment, so a receipt that arrives before its reference was saved still
 * finds it (`settleReceipt`). A provider answering the key with a payable other than the one recorded
 * is refused: one obligation, one payable. A page that takes nothing keeps no effect.
 */
export async function payableOnce<T extends { reference: string }>(
  db: Database,
  business: BusinessContext,
  payable: Payable,
  provision: () => Promise<T>,
): Promise<T> {
  if (payable.amountPence <= 0) return provision();
  const by = payable.by ?? MONEY;
  const effectKey = payableEffectKey(payable.key);
  const claim = await withBusiness(db, business, async (scope) => {
    await recordEffect(scope, {
      effectKey,
      kind: 'charge',
      operation: 'hosted_payment',
      subjectRef: payable.subjectRef,
      amountPence: payable.amountPence,
      provider: payable.provider,
      at: payable.at,
      by,
    });
    return claimEffect(scope, effectKey, payable.at, by);
  });
  let provisioned: T;
  try {
    provisioned = await provision();
  } catch (error) {
    // The provider may have put it up before the answer was lost: held, and its reference is learned
    // when the same key is asked again or when the payment's receipt arrives.
    if (claim.claimed)
      await withBusiness(db, business, (scope) =>
        settleEffect(scope, effectKey, { state: 'submitted_unknown' }, payable.at, by),
      );
    throw error;
  }
  const recorded = claim.intent.providerReference;
  if (recorded && recorded !== provisioned.reference)
    throw new PaymentMismatchError(payable.provider, provisioned.reference);
  if (claim.claimed)
    await withBusiness(db, business, (scope) =>
      settleEffect(
        scope,
        effectKey,
        { state: 'submitted_unknown', providerReference: provisioned.reference },
        payable.at,
        by,
      ),
    );
  return provisioned;
}

/**
 * The provider's signed word that a payment succeeded (`paid`) or ended: the charge effects it answers
 * settle by it, found by the payment's reference or, when that was never saved, by the key the provider
 * kept with it (`key`): the hosted payable asked under it, and a saved card's charge for the checkout of
 * that id. Inside the caller's transaction, so the word and what it settles commit together.
 */
export function settleReceipt(
  scope: BusinessScope,
  input: {
    provider: string;
    providerReference: string;
    key?: string;
    /** Null only for a payment that ended, whose word names no amount taken. */
    amountPence: number | null;
    paid: boolean;
    /** The provider's id for this telling. */
    receipt: string;
    providerAt?: Date | null;
    at: Date;
    by?: Actor;
  },
): Promise<EffectIntent[]> {
  return settleChargesByReceipt(scope, {
    provider: input.provider,
    providerReference: input.providerReference,
    effectKeys: input.key ? [payableEffectKey(input.key)] : [],
    subjectRefs: input.key ? [`checkout:${input.key}`] : [],
    amountPence: input.amountPence,
    outcome: input.paid ? 'confirmed' : 'failed',
    receipt: input.receipt,
    providerAt: input.providerAt,
    at: input.at,
    by: input.by ?? MONEY,
  });
}
