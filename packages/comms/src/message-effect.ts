/**
 * A message is an outside effect, so every provider send the gate makes is kept under its own effect key
 * (`recordEffect`, @handy-os/db), claimed and committed before the provider is asked. One turn can make
 * several sends: each WhatsApp bubble, and an SMS or email that carries the words when WhatsApp cannot.
 * `message:<turn>:<channel>:<n>` names the nth send on that channel. The turn and its receipts stay the
 * policy record (what the customer was told and whether it arrived); the keys are what say a send was
 * made, so a send that was claimed is held as unknown and never asked again, whoever retries it.
 *
 * A send made inside a transaction the caller holds (a burst's later bubbles) commits its claim with that
 * transaction; a crash before it leaves the turn `pending`, which `reconcilePendingSends` holds as unknown.
 */
import { type Actor } from '@handy-os/contracts';
import {
  claimEffect,
  holdStaleEffect,
  recordEffect,
  schema,
  settleEffect,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { and, eq } from 'drizzle-orm';

export const messageEffectKey = (turnId: string, channel: string, slot: number) =>
  `message:${turnId}:${channel}:${slot}`;

interface SendFacts {
  turnId: string;
  channel: string;
  /** The nth send of the turn on this channel: a WhatsApp bubble's place in its burst. */
  slot: number;
  sender: string;
  toPartyId: string;
  by: Actor;
  at: Date;
}

interface Attempted {
  ok: boolean;
  unknown?: boolean;
  deliveryId?: string;
}

/**
 * Claim the send, make it, record what came back. `null` when another caller already holds the key:
 * nothing is sent, and the caller reads the send as one whose outcome is unknown.
 */
export async function sendUnderKey<T extends Attempted>(
  db: Database,
  context: BusinessContext,
  facts: SendFacts,
  send: () => Promise<T>,
  /** The transaction the caller already holds open around the send: the claim then commits with it. */
  inside?: BusinessScope,
): Promise<T | null> {
  const key = messageEffectKey(facts.turnId, facts.channel, facts.slot);
  const run = <R>(work: (scope: BusinessScope) => Promise<R>): Promise<R> =>
    inside ? work(inside) : withBusiness(db, context, work);
  const claimed = await run(async (scope) => {
    await recordEffect(scope, {
      effectKey: key,
      kind: 'message',
      operation: facts.sender,
      subjectRef: `turn:${facts.turnId}`,
      destinationPartyId: facts.toPartyId,
      provider: facts.channel,
      by: facts.by,
      at: facts.at,
    });
    return (await claimEffect(scope, key, facts.at, facts.by)).claimed;
  });
  if (!claimed) return null;
  const tried = await send();
  await run((scope) =>
    settleEffect(
      scope,
      key,
      tried.ok
        ? { state: 'confirmed', providerReference: tried.deliveryId }
        : tried.unknown
          ? { state: 'submitted_unknown' }
          : { state: 'failed' },
      facts.at,
      facts.by,
    ),
  );
  return tried;
}

/**
 * Follow the turn's record onto its sends that are still unknown: a turn the provider took confirms the
 * send on the turn's own channel, and a turn read as unknown holds a send still claimed. A failed turn
 * settles nothing: its failure may come from another bubble, and a send whose answer was lost stays held. A send already settled is never moved: a later failure of the turn is its own fact, and the
 * fallback is another key.
 */
export async function followTurnEffects(
  scope: BusinessScope,
  turnId: string,
  by: Actor,
  at: Date,
): Promise<void> {
  const [turn] = await scope.tx
    .select({
      status: schema.turns.status,
      deliveryId: schema.turns.deliveryId,
      channel: schema.turns.channel,
    })
    .from(schema.turns)
    .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, turnId)));
  if (!turn) return;
  const sends = await scope.tx
    .select({
      effectKey: schema.effectIntents.effectKey,
      state: schema.effectIntents.state,
      provider: schema.effectIntents.provider,
    })
    .from(schema.effectIntents)
    .where(
      and(
        eq(schema.effectIntents.businessId, scope.businessId),
        eq(schema.effectIntents.kind, 'message'),
        eq(schema.effectIntents.subjectRef, `turn:${turnId}`),
      ),
    );
  for (const send of sends) {
    if (turn.status === 'unknown') {
      await holdStaleEffect(scope, send.effectKey, at, by);
      continue;
    }
    if (send.state !== 'submitted_unknown' || send.provider !== turn.channel) continue;
    if (turn.status === 'sent' || turn.status === 'delivered')
      await settleEffect(
        scope,
        send.effectKey,
        { state: 'confirmed', providerReference: turn.deliveryId },
        at,
        by,
      );
  }
}
