/**
 * A WhatsApp or SMS message intake could not take in. The provider has delivered it and will not
 * send it again, so the webhook keeps it on an `inbound_receipts` row and answers success, and the
 * queue takes it in again (`inbound.message.retry`) at the time it arrived. When every try fails,
 * the sender's conversation is opened and Ben gets one card holding the words
 * (`inbound_not_recorded`). The row keeps the content only while it is not a turn.
 */
import { randomUUID } from 'node:crypto';
import { partyActor, systemActor, type Actor, type InboundReceiptStatus } from '@handy-os/contracts';
import {
  appendEvent,
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { raiseCommunicationRecovery } from '@handy-os/desk';
import { addressesOfParty, parsePhone, partyArrivedFrom, recordOptOut } from '@handy-os/identity';
import { and, eq, gt, inArray } from 'drizzle-orm';
import { ensureConversation } from './conversations';
import { receiveMessage, type InboundMessage, type InboundOutcome } from './inbound';
import { detectOptOut } from './opt-out-detect';

const { inboundReceipts } = schema;

const INTAKE: Actor = systemActor('intake');

/** The wait before the first try again; the queue backs off from there. */
export const INBOUND_RETRY_DELAY_MS = 30 * 1000;

const failureName = (failure: unknown): string =>
  failure instanceof Error && /^[a-zA-Z][a-zA-Z0-9_]*$/.test(failure.name) ? failure.name : 'Error';

/**
 * Keep a message whose intake threw, and queue its next try, in a transaction of its own. A second
 * delivery of the same message is the same row and the same queued try.
 */
export async function keepInboundForRetry(
  db: Database,
  context: BusinessContext,
  message: InboundMessage,
  failure: unknown,
  deps: { now?: () => Date } = {},
): Promise<void> {
  const at = (deps.now ?? (() => new Date()))();
  const sender = parsePhone(message.from);
  if (!sender) throw new TypeError('only a message with a readable sender can be kept');
  await withBusiness(db, context, async (scope) => {
    const id = randomUUID();
    const kept = await scope.tx
      .insert(inboundReceipts)
      .values({
        id,
        businessId: scope.businessId,
        channel: message.channel,
        providerMessageId: message.providerMessageId,
        sender,
        recipient: message.to,
        body: message.body,
        profileName: message.profileName ?? null,
        media: [...(message.media ?? [])],
        failure: failureName(failure),
        receivedAt: at,
      })
      .onConflictDoNothing()
      .returning({ id: inboundReceipts.id });
    if (!kept.length) return;
    await appendEvent(scope, {
      type: 'inbound_receipt.kept',
      actor: INTAKE,
      subjectId: id,
      payload: { channel: message.channel },
      idempotencyKey: `inbound_receipt.kept:${id}`,
      occurredAt: at,
      channel: message.channel,
    });
    await enqueueJob(
      scope,
      {
        type: 'inbound.message.retry',
        payload: { receiptId: id },
        dedupeKey: `inbound.message.retry:${message.channel}:${message.providerMessageId}`,
        runAt: new Date(at.getTime() + INBOUND_RETRY_DELAY_MS),
      },
      at,
    );
  });
}

/**
 * Whether a message from one of the party's numbers, received after `since`, was kept and is not a
 * turn: still waiting for its next try, or given up on and left on Ben's card. A reader of the
 * turns asking whether the customer has written since cannot see it there.
 */
export async function unrecordedInboundSince(
  scope: BusinessScope,
  partyId: string,
  since: Date,
): Promise<boolean> {
  const phones = (await addressesOfParty(scope, partyId))
    .filter((address) => address.kind === 'phone_e164')
    .map((address) => address.value);
  if (!phones.length) return false;
  const [kept] = await scope.tx
    .select({ id: inboundReceipts.id })
    .from(inboundReceipts)
    .where(
      and(
        eq(inboundReceipts.businessId, scope.businessId),
        inArray(inboundReceipts.sender, phones),
        inArray(inboundReceipts.status, ['pending', 'failed']),
        gt(inboundReceipts.receivedAt, since),
      ),
    )
    .limit(1);
  return !!kept;
}

type Receipt = typeof inboundReceipts.$inferSelect;

async function lockedReceipt(scope: BusinessScope, receiptId: string): Promise<Receipt | null> {
  const [row] = await scope.tx
    .select()
    .from(inboundReceipts)
    .where(and(eq(inboundReceipts.businessId, scope.businessId), eq(inboundReceipts.id, receiptId)))
    .for('update');
  return row ?? null;
}

/** Close a pending receipt. Taken in or refused, its content goes; failed, Ben's card reads it. */
async function settleReceipt(
  scope: BusinessScope,
  receipt: Receipt,
  status: Exclude<InboundReceiptStatus, 'pending'>,
  at: Date,
): Promise<void> {
  const remove = status !== 'failed' && !receipt.redactedAt;
  await scope.tx
    .update(inboundReceipts)
    .set({
      status,
      settledAt: at,
      ...(remove ? { sender: null, body: '', profileName: null, media: [], redactedAt: at } : {}),
    })
    .where(and(eq(inboundReceipts.businessId, scope.businessId), eq(inboundReceipts.id, receipt.id)));
  await appendEvent(scope, {
    type: 'inbound_receipt.settled',
    actor: INTAKE,
    subjectId: receipt.id,
    payload: { status },
    idempotencyKey: `inbound_receipt.settled:${receipt.id}`,
    occurredAt: at,
    channel: receipt.channel,
  });
}

/**
 * Take a kept message in again, as it arrived. Throws when intake fails again, which is what makes
 * the queue back off. A run cut off after intake finds the turn there and settles the receipt.
 */
export async function retryInboundReceipt(
  db: Database,
  context: BusinessContext,
  receiptId: string,
  deps: { now?: () => Date } = {},
): Promise<InboundOutcome | 'skipped'> {
  const at = () => (deps.now ?? (() => new Date()))();
  const receipt = await withBusiness(db, context, async (scope) => {
    const row = await lockedReceipt(scope, receiptId);
    if (row?.status !== 'pending') return null;
    if (row.sender) return { ...row, sender: row.sender };
    // Erased or aged out while it waited: there is no message left to take in.
    await settleReceipt(scope, row, 'refused', at());
    return null;
  });
  if (!receipt) return 'skipped';
  const outcome = await receiveMessage(
    db,
    context,
    {
      channel: receipt.channel,
      from: receipt.sender,
      to: receipt.recipient,
      body: receipt.body,
      providerMessageId: receipt.providerMessageId,
      profileName: receipt.profileName,
      media: receipt.media,
    },
    { now: () => receipt.receivedAt },
  );
  await withBusiness(db, context, async (scope) => {
    const current = await lockedReceipt(scope, receiptId);
    if (current?.status !== 'pending') return;
    await settleReceipt(
      scope,
      current,
      outcome.outcome === 'recorded' || outcome.outcome === 'duplicate' ? 'recorded' : 'refused',
      at(),
    );
  });
  return outcome;
}

/**
 * The end of a kept message's tries, in the queue's terminal transaction or the worker's later sweep
 * for tries that ended without it: open the sender's conversation and raise Ben's one card. No turn
 * is written, since writing it is what kept failing, so an opt-out in its words is recorded on the
 * number here.
 */
export async function escalateInboundReceiptInScope(
  scope: BusinessScope,
  input: { receiptId: string; attempts: number; at: Date },
): Promise<boolean> {
  const receipt = await lockedReceipt(scope, input.receiptId);
  if (receipt?.status !== 'pending') return false;
  const phone = receipt.sender ? parsePhone(receipt.sender) : null;
  if (!phone) {
    await settleReceipt(scope, receipt, 'refused', input.at);
    return true;
  }
  const from = await partyArrivedFrom(scope, {
    address: { kind: 'phone_e164', value: phone },
    channel: receipt.channel,
    createdFrom: receipt.channel,
    displayName: receipt.profileName,
    at: receipt.receivedAt,
    by: INTAKE,
  });
  const conversation = await ensureConversation(scope, from.partyId, INTAKE);
  const optOut = detectOptOut(receipt.body);
  if (optOut)
    await recordOptOut(scope, {
      identifierId: from.identifierId,
      partyId: from.partyId,
      scope: optOut.scope,
      channel: receipt.channel,
      by: partyActor(from.partyId),
      recordedAt: receipt.receivedAt,
    });
  await raiseCommunicationRecovery(scope, {
    conversationId: conversation.conversationId,
    sourceId: receipt.id,
    failureKind: 'inbound_not_recorded',
    jobId: null,
    attempts: input.attempts,
    failureCode: receipt.failure ?? 'Error',
    by: INTAKE,
    at: input.at,
  });
  await settleReceipt(scope, receipt, 'failed', input.at);
  return true;
}
