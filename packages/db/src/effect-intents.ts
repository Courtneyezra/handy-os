/**
 * THE ONE EFFECT KEY. Every outside effect is recorded here, under one key, before the provider is asked,
 * and this is the only file that writes `effect_intents` (the lint refuses another). Charges, hosted
 * payments and refunds send under it (`chargeOnce`, `payableOnce`, `refundOnce` and `cardRefundOnce` in
 * @handy-os/money); messages join it in a later change.
 *
 *   `recordEffect`      the intent, once per key. The same key again answers the first, and a key reused
 *                       for a different effect is refused.
 *   `claimEffect`       intent -> submitting, committed before the provider is called. Only one caller
 *                       wins: the row is locked, so a second worker reads the held state and sends nothing.
 *   `settleEffect`      the provider's answer. A lost or pending answer is held as `submitted_unknown`.
 *   `holdStaleEffect`   what a restart does with a claim whose answer was never recorded: hold it as
 *                       unknown. It is never sent again, even under the same key.
 *   `settleChargesByReceipt`  the provider's signed word that a payment succeeded or ended, settling the
 *                       charges it answers, found by reference or, before one was saved, by their key.
 *   `dispatchEffect`    record, claim, call the provider with no transaction open, record what came back:
 *                       each step commits on its own, so a crash between them leaves a state a later
 *                       caller reads and never sends again.
 */
import { systemActor, type Actor, type EffectKind, type EffectState } from '@handy-os/contracts';
import { and, asc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { withBusiness, type BusinessContext, type BusinessScope, type Database } from './client';
import { appendEvent } from './events';
import { effectIntents } from './schema';

export type EffectIntent = typeof effectIntents.$inferSelect;

export class EffectKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EffectKeyError';
  }
}

const DISPATCHER = systemActor('effect-dispatch');

export interface EffectInput {
  effectKey: string;
  kind: EffectKind;
  operation: string;
  subjectRef: string;
  /** Pence of a charge or a refund; a message has none. */
  amountPence?: number | null;
  destinationPartyId?: string | null;
  provider: string;
  by?: Actor;
  at: Date;
}

const same = (row: EffectIntent, input: EffectInput) =>
  row.kind === input.kind &&
  row.provider === input.provider &&
  row.operation === input.operation &&
  row.subjectRef === input.subjectRef &&
  row.amountPence === (input.amountPence ?? null) &&
  row.destinationPartyId === (input.destinationPartyId ?? null);

const lock = async (scope: BusinessScope, effectKey: string): Promise<EffectIntent | undefined> =>
  (
    await scope.tx
      .select()
      .from(effectIntents)
      .where(and(eq(effectIntents.businessId, scope.businessId), eq(effectIntents.effectKey, effectKey)))
      .for('update')
  )[0];

const lockedOrThrow = async (scope: BusinessScope, effectKey: string) => {
  const row = await lock(scope, effectKey);
  if (!row) throw new EffectKeyError(`no effect ${effectKey}`);
  return row;
};

async function move(
  scope: BusinessScope,
  row: EffectIntent,
  to: EffectState,
  set: Partial<
    Pick<EffectIntent, 'providerReference' | 'localReceipt' | 'submissions' | 'providerSettledAt'>
  >,
  by: Actor,
  at: Date,
): Promise<EffectIntent> {
  const [moved] = await scope.tx
    .update(effectIntents)
    .set({ ...set, state: to, updatedAt: at })
    .where(and(eq(effectIntents.businessId, scope.businessId), eq(effectIntents.id, row.id)))
    .returning();
  await appendEvent(scope, {
    type: 'effect_intent.moved',
    actor: by,
    subjectId: row.id,
    payload: { from: row.state, to, submissions: moved!.submissions },
    idempotencyKey: `effect_intent.moved:${row.id}:${row.state}:${to}`,
    occurredAt: at,
  });
  return moved!;
}

/** Record the intent. The same key for the same effect answers the one already there. */
export async function recordEffect(
  scope: BusinessScope,
  input: EffectInput,
): Promise<{ intent: EffectIntent; recorded: boolean }> {
  if (!input.effectKey.trim()) throw new EffectKeyError('an effect needs a key');
  const [inserted] = await scope.tx
    .insert(effectIntents)
    .values({
      businessId: scope.businessId,
      effectKey: input.effectKey,
      kind: input.kind,
      operation: input.operation,
      subjectRef: input.subjectRef,
      amountPence: input.amountPence ?? null,
      destinationPartyId: input.destinationPartyId ?? null,
      provider: input.provider,
      updatedAt: input.at,
    })
    .onConflictDoNothing()
    .returning();
  if (inserted) {
    await appendEvent(scope, {
      type: 'effect_intent.recorded',
      actor: input.by ?? DISPATCHER,
      subjectId: inserted.id,
      payload: { kind: input.kind, operation: input.operation, amountPence: input.amountPence ?? null },
      idempotencyKey: `effect_intent.recorded:${inserted.id}`,
      occurredAt: input.at,
      ...(input.destinationPartyId ? { partyId: input.destinationPartyId } : {}),
    });
    return { intent: inserted, recorded: true };
  }
  const prior = await lockedOrThrow(scope, input.effectKey);
  if (!same(prior, input))
    throw new EffectKeyError(`effect ${input.effectKey} is already recorded differently`);
  return { intent: prior, recorded: false };
}

/**
 * Claim the one attempt. `claimed` is true for the caller that moved the intent to `submitting`; every
 * other caller, now or after a restart, reads the state the effect is in and must send nothing.
 */
export async function claimEffect(
  scope: BusinessScope,
  effectKey: string,
  at: Date,
  by: Actor = DISPATCHER,
): Promise<{ claimed: boolean; intent: EffectIntent }> {
  const row = await lockedOrThrow(scope, effectKey);
  if (row.state !== 'intent') return { claimed: false, intent: row };
  return { claimed: true, intent: await move(scope, row, 'submitting', { submissions: 1 }, by, at) };
}

export interface EffectOutcome {
  state: 'confirmed' | 'failed' | 'submitted_unknown';
  providerReference?: string | null;
  receipt?: string | null;
  /** When the provider says it settled, so a later reader books the provider's time, not ours. */
  providerAt?: Date | null;
}

/**
 * Record the provider's answer to the claimed attempt. A held effect may still be answered later by
 * the provider's own word, and an effect that is already confirmed or failed is never moved again.
 */
export async function settleEffect(
  scope: BusinessScope,
  effectKey: string,
  outcome: EffectOutcome,
  at: Date,
  by: Actor = DISPATCHER,
): Promise<EffectIntent> {
  const row = await lockedOrThrow(scope, effectKey);
  const open =
    row.state === 'submitting' || (row.state === 'submitted_unknown' && outcome.state !== row.state);
  if (!open) return row;
  return move(
    scope,
    row,
    outcome.state,
    {
      providerReference: outcome.providerReference ?? row.providerReference,
      localReceipt:
        outcome.state === 'confirmed'
          ? (outcome.receipt ?? `reply:${outcome.providerReference ?? effectKey}`)
          : outcome.state === 'failed'
            ? (outcome.receipt ?? row.localReceipt)
            : row.localReceipt,
      providerSettledAt:
        outcome.state === 'submitted_unknown' ? row.providerSettledAt : (outcome.providerAt ?? at),
    },
    by,
    at,
  );
}

/** A restart reads a claimed attempt whose answer was never recorded: it is held, not sent again. */
export async function holdStaleEffect(
  scope: BusinessScope,
  effectKey: string,
  at: Date,
  by: Actor = DISPATCHER,
): Promise<EffectIntent> {
  const row = await lockedOrThrow(scope, effectKey);
  return row.state === 'submitting' ? move(scope, row, 'submitted_unknown', {}, by, at) : row;
}

/**
 * Five minutes exceeds the providers' call timeouts: a claim older than this has no live caller behind
 * it. The same age the gate holds a pending message at (`PENDING_SEND_MAX_AGE_MS`).
 */
export const EFFECT_STALE_MS = 5 * 60 * 1000;

/** Hold every effect whose claimed attempt was never answered; the worker pass's recovery tick. */
export async function holdStaleEffects(
  scope: BusinessScope,
  at: Date,
  by: Actor = DISPATCHER,
): Promise<string[]> {
  const stale = await scope.tx
    .select({ effectKey: effectIntents.effectKey })
    .from(effectIntents)
    .where(
      and(
        eq(effectIntents.businessId, scope.businessId),
        eq(effectIntents.state, 'submitting'),
        lte(effectIntents.updatedAt, new Date(at.getTime() - EFFECT_STALE_MS)),
      ),
    )
    .orderBy(asc(effectIntents.updatedAt))
    .limit(50);
  for (const row of stale) await holdStaleEffect(scope, row.effectKey, at, by);
  return stale.map((row) => row.effectKey);
}

export async function readEffect(scope: BusinessScope, effectKey: string): Promise<EffectIntent | null> {
  const [row] = await scope.tx
    .select()
    .from(effectIntents)
    .where(and(eq(effectIntents.businessId, scope.businessId), eq(effectIntents.effectKey, effectKey)));
  return row ?? null;
}

const UNSETTLED: EffectState[] = ['intent', 'submitting', 'submitted_unknown'];

/**
 * Every effect of this operation the provider has not settled: never sent, out, or held. What a sweep
 * reads to drive each one on (`dispatchEffect` again sends an unsent one once and only looks at the rest).
 * With `subjectRefs`, only those about these subjects.
 */
export async function unsettledEffects(
  scope: BusinessScope,
  operation: string,
  subjectRefs?: readonly string[],
): Promise<EffectIntent[]> {
  if (subjectRefs && !subjectRefs.length) return [];
  return scope.tx
    .select()
    .from(effectIntents)
    .where(
      and(
        eq(effectIntents.businessId, scope.businessId),
        eq(effectIntents.operation, operation),
        inArray(effectIntents.state, UNSETTLED),
        subjectRefs ? inArray(effectIntents.subjectRef, [...subjectRefs]) : undefined,
      ),
    )
    .orderBy(asc(effectIntents.createdAt))
    .limit(50);
}

export interface ChargeReceipt {
  provider: string;
  /** The provider's reference for the payment, or for the page it was paid on. */
  providerReference: string;
  /**
   * The keys and subjects the provider kept with the payment, for a charge out under them whose
   * reference was never saved: a lost answer, or a crash before it was recorded.
   */
  effectKeys?: readonly string[];
  subjectRefs?: readonly string[];
  /** What was paid; null only for a payment that ended, whose word names no amount taken. */
  amountPence: number | null;
  outcome: 'confirmed' | 'failed';
  receipt: string;
  providerAt?: Date | null;
  at: Date;
  by?: Actor;
}

/**
 * The provider's signed word that a payment it holds succeeded or ended: each charge effect it answers
 * that is still out is settled by it, once. A charge out under another reference, or for another
 * amount, is not this payment and stays as it is, as does one already settled, so a repeat of the same
 * word changes nothing.
 */
export async function settleChargesByReceipt(
  scope: BusinessScope,
  input: ChargeReceipt,
): Promise<EffectIntent[]> {
  if (input.amountPence === null && input.outcome === 'confirmed')
    throw new EffectKeyError('a payment that succeeded names what it took');
  const by = input.by ?? DISPATCHER;
  const byKey = [
    ...(input.effectKeys?.length ? [inArray(effectIntents.effectKey, [...input.effectKeys])] : []),
    ...(input.subjectRefs?.length ? [inArray(effectIntents.subjectRef, [...input.subjectRefs])] : []),
  ];
  const rows = await scope.tx
    .select()
    .from(effectIntents)
    .where(
      and(
        eq(effectIntents.businessId, scope.businessId),
        eq(effectIntents.kind, 'charge'),
        eq(effectIntents.provider, input.provider),
        inArray(effectIntents.state, ['submitting', 'submitted_unknown']),
        input.amountPence === null ? undefined : eq(effectIntents.amountPence, input.amountPence),
        or(
          eq(effectIntents.providerReference, input.providerReference),
          byKey.length ? and(isNull(effectIntents.providerReference), or(...byKey)) : undefined,
        ),
      ),
    )
    .orderBy(asc(effectIntents.createdAt))
    .for('update');
  const settled: EffectIntent[] = [];
  for (const row of rows)
    settled.push(
      await move(
        scope,
        row,
        input.outcome,
        {
          providerReference: row.providerReference ?? input.providerReference,
          localReceipt: input.receipt,
          providerSettledAt: input.providerAt ?? input.at,
        },
        by,
        input.at,
      ),
    );
  return settled;
}

/**
 * Whether refunds are paused for an update (migration 0209, `handy_refunds_paused`). A press reads it before
 * it writes anything; while it holds, the database refuses any refund's send whoever asks.
 */
export async function refundsPaused(scope: BusinessScope): Promise<boolean> {
  const [row] = (
    (await scope.tx.execute(sql`select handy_refunds_paused() as paused`)) as unknown as {
      rows: { paused: boolean }[];
    }
  ).rows;
  if (!row) throw new Error('the database answered whether refunds are paused with no row');
  return row.paused;
}

/** What the provider answers: `pending` is an answer that is not final yet. */
export interface EffectReply {
  status: 'confirmed' | 'failed' | 'pending';
  providerReference?: string | null;
  receipt?: string | null;
  providerAt?: Date | null;
}

export interface EffectResult<T extends EffectReply> {
  /** True only for the caller that asked the provider; false when the effect was already claimed. */
  sent: boolean;
  reply: T | null;
  intent: EffectIntent;
}

/**
 * Record the intent, claim it, ask the provider once with no transaction open, and record what came
 * back. A caller that does not win the claim gets the state the effect is in and asks nothing. A call
 * that throws, or answers `pending`, is held as `submitted_unknown`.
 */
export async function dispatchEffect<T extends EffectReply>(
  db: Database,
  business: BusinessContext,
  input: EffectInput & {
    send: () => Promise<T>;
    /**
     * The caller read the provider under every earlier attempt key of this refund before claiming it. The
     * database refuses a refund's claim under a key moved past one already asked unless its transaction
     * says so (migration 0209, `handy.refund_earlier_keys_read`): a release from before that read never does.
     */
    earlierKeysRead?: boolean;
  },
): Promise<EffectResult<T>> {
  const by = input.by ?? DISPATCHER;
  const claim = await withBusiness(db, business, async (scope) => {
    if (input.earlierKeysRead)
      await scope.tx.execute(sql`select set_config('handy.refund_earlier_keys_read', 'on', true)`);
    await recordEffect(scope, input);
    return claimEffect(scope, input.effectKey, input.at, by);
  });
  if (!claim.claimed) return { sent: false, reply: null, intent: claim.intent };
  let reply: T | null = null;
  try {
    reply = await input.send();
  } catch {
    // The provider may have acted before the answer was lost: held below, never asked again.
  }
  const outcome: EffectOutcome =
    reply && reply.status !== 'pending'
      ? {
          state: reply.status,
          providerReference: reply.providerReference,
          receipt: reply.receipt,
          providerAt: reply.providerAt,
        }
      : { state: 'submitted_unknown', providerReference: reply?.providerReference };
  const intent = await withBusiness(db, business, (scope) =>
    settleEffect(scope, input.effectKey, outcome, input.at, by),
  );
  return { sent: true, reply, intent };
}
