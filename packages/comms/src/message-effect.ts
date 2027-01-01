/**
 * A message is an outside effect, so every provider send the gate makes is kept under its own effect key
 * (`recordEffect`, @handy-os/db), claimed and committed before the provider is asked. One turn can make
 * several sends: each WhatsApp bubble, and an SMS or email that carries the words when WhatsApp cannot.
 * `message:<turn>:<channel>:<n>` names the nth send on that channel. The turn and its receipts stay the
 * policy record (what the customer was told and whether it arrived); the keys are what say a send was
 * made, so a send that was claimed is held as unknown and never asked again, whoever retries it.
 *
 * The claim always commits in its own transaction before the transport is called, never inside the
 * transaction that holds the send: a crash between the two leaves a committed claim that the worker pass
 * holds as unknown, never a send nobody recorded.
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
 * Claim the send in its own transaction, committed before the provider is asked. False when another
 * caller already holds the key: nothing is sent, and the caller reads the send as one whose outcome is
 * unknown.
 */
export async function claimSend(db: Database, context: BusinessContext, facts: SendFacts): Promise<boolean> {
  const key = messageEffectKey(facts.turnId, facts.channel, facts.slot);
  return withBusiness(db, context, async (scope) => {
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
}

/** Record what came back from a claimed send: confirmed, held as unknown, or failed. */
export async function settleSend(
  scope: BusinessScope,
  facts: SendFacts,
  tried: Attempted | null,
): Promise<void> {
  await settleEffect(
    scope,
    messageEffectKey(facts.turnId, facts.channel, facts.slot),
    !tried
      ? { state: 'failed', receipt: 'refused before the provider was asked' }
      : tried.ok
        ? { state: 'confirmed', providerReference: tried.deliveryId }
        : tried.unknown
          ? { state: 'submitted_unknown' }
          : { state: 'failed' },
    facts.at,
    facts.by,
  );
}

/** Claim, send and settle, each in its own transaction: the path of a send that holds none open. */
export async function sendUnderKey<T extends Attempted>(
  db: Database,
  context: BusinessContext,
  facts: SendFacts,
  send: () => Promise<T>,
): Promise<T | null> {
  if (!(await claimSend(db, context, facts))) return null;
  const tried = await send();
  await withBusiness(db, context, (scope) => settleSend(scope, facts, tried));
  return tried;
}

/** The slot and channel a message key names, or null for a key of another shape. */
const partsOf = (effectKey: string): { channel: string; slot: number } | null => {
  const [, , channel, slot] = effectKey.split(':');
  return channel && slot !== undefined && /^\d+$/.test(slot) ? { channel, slot: Number(slot) } : null;
};

/**
 * Follow the turn's delivery receipts onto its sends that are still held. Each receipt names the
 * provider's message id, and that id is the send's own: a receipt whose id an effect already holds, or
 * that sits at the effect's bubble (`bubble` is the WhatsApp slot), settles exactly that key: delivered or
 * accepted confirms it, failed fails it. A receipt the rollback build already recorded on the turn
 * settles the same key the next time the turn is read. A send whose answer was lost and that no receipt
 * names stays held, and a turn read as unknown holds a send still claimed. A send already settled is
 * never moved.
 */
export async function followTurnEffects(
  scope: BusinessScope,
  turnId: string,
  by: Actor,
  at: Date,
): Promise<void> {
  const [turn] = await scope.tx
    .select({ status: schema.turns.status, receipts: schema.turns.deliveryReceipts })
    .from(schema.turns)
    .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, turnId)));
  if (!turn) return;
  const sends = await scope.tx
    .select({
      effectKey: schema.effectIntents.effectKey,
      state: schema.effectIntents.state,
      providerReference: schema.effectIntents.providerReference,
    })
    .from(schema.effectIntents)
    .where(
      and(
        eq(schema.effectIntents.businessId, scope.businessId),
        eq(schema.effectIntents.kind, 'message'),
        eq(schema.effectIntents.subjectRef, `turn:${turnId}`),
      ),
    );
  const named = turn.receipts.filter((receipt) => !receipt.deliveryId.startsWith('pending:'));
  for (const send of sends) {
    if (send.state === 'submitting' && turn.status === 'unknown') {
      await holdStaleEffect(scope, send.effectKey, at, by);
      continue;
    }
    if (send.state !== 'submitted_unknown' && send.state !== 'submitting') continue;
    const parts = partsOf(send.effectKey);
    if (!parts) continue;
    const onChannel = named.filter((receipt) => receipt.channel === parts.channel);
    const mine =
      onChannel.find((receipt) => send.providerReference && receipt.deliveryId === send.providerReference) ??
      onChannel.find((receipt) => receipt.bubble === parts.slot) ??
      (parts.channel !== 'whatsapp' || !onChannel.some((receipt) => receipt.bubble !== undefined)
        ? onChannel.length === 1 && parts.slot === 0
          ? onChannel[0]
          : undefined
        : undefined);
    if (!mine) continue;
    if (send.state === 'submitting') await holdStaleEffect(scope, send.effectKey, at, by);
    await settleEffect(
      scope,
      send.effectKey,
      mine.status === 'failed'
        ? { state: 'failed', providerReference: mine.deliveryId }
        : { state: 'confirmed', providerReference: mine.deliveryId },
      at,
      by,
    );
  }
}
