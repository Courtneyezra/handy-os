/**
 * Open call cards today's rules would not raise are closed by the system, and Activity lists each
 * one, so Ben can still find it (the captain, 5 Dec 2026). It runs on a clock, not once: during a
 * deploy the older worker still raises.
 *
 *   call_back_now       the customer has written, or had a connected call, since it was raised
 *   callback_booked     the same, once its time has passed; a time still to come rings as booked
 *   call_thread         the call it was raised for has ended
 *   call_fit_uncertain  something has reached them since the call, either way
 *   call_to_reconcile   a recording with no words; a failed dial, and a recording the queue gave up
 *                       on, stay
 *   call_task           with new-lead call tasks off, one no web form asked for, unless it is a
 *                       missed call the customer has stayed silent after
 */
import { CALL_CARDS_ACTOR, EXCEPTION_CONTEXT } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { resolveException } from '@handy-os/desk';
import { and, eq, gt, inArray, isNull, ne, or } from 'drizzle-orm';
import { heardFromSince } from './call-bridge';
import { loadCallSettings } from './call-settings';
import { RECORDING_COPY_ACTOR } from './recording-copy';

const { bridgeCalls, calls, conversations, exceptions, turns } = schema;

const REASONS = ['call_back_now', 'callback_booked', 'call_fit_uncertain', 'call_task', 'call_thread'];

type Card = typeof exceptions.$inferSelect & { partyId: string | null };

/** How many cards this pass closed. */
export function closeCallCards(
  db: Database,
  context: BusinessContext,
  { now = new Date() }: { now?: Date } = {},
): Promise<number> {
  return withBusiness(db, context, async (scope) => {
    const rows = await scope.tx
      .select({ card: exceptions, partyId: conversations.partyId })
      .from(exceptions)
      .leftJoin(
        conversations,
        and(
          eq(conversations.businessId, exceptions.businessId),
          eq(conversations.id, exceptions.conversationId),
        ),
      )
      .where(
        and(
          eq(exceptions.businessId, scope.businessId),
          isNull(exceptions.resolvedAt),
          or(
            and(eq(exceptions.kind, 'held'), inArray(exceptions.reason, REASONS)),
            eq(exceptions.kind, 'call_to_reconcile'),
          ),
        ),
      )
      .orderBy(exceptions.raisedAt, exceptions.id);
    let closed = 0;
    for (const { card, partyId } of rows) {
      if (!(await needless(scope, { ...card, partyId }, now))) continue;
      if (
        await resolveException(scope, {
          key: card.publicKey,
          resolution: 'cleared',
          by: CALL_CARDS_ACTOR,
          at: now,
        })
      )
        closed += 1;
    }
    return closed;
  });
}

async function needless(scope: BusinessScope, card: Card, now: Date): Promise<boolean> {
  if (card.kind === 'call_to_reconcile') {
    if (card.raisedBy === RECORDING_COPY_ACTOR) return false;
    const { callId } = EXCEPTION_CONTEXT.call_to_reconcile.parse(card.context);
    const [call] = await scope.tx
      .select({ status: calls.status, recordingDocumentId: calls.recordingDocumentId })
      .from(calls)
      .where(and(eq(calls.businessId, scope.businessId), eq(calls.id, callId)));
    return !(call?.status === 'failed' && !call.recordingDocumentId);
  }
  const { conversationId, partyId } = card;
  if (!conversationId || !partyId) return false;
  const heard = (occurredAt: Date) =>
    heardFromSince(scope, { conversationId, customerPartyId: partyId, occurredAt });
  if (card.reason === 'call_back_now') return heard(card.raisedAt);
  if (card.reason === 'call_thread') {
    const [bridge] = await scope.tx
      .select({ endedAt: bridgeCalls.endedAt })
      .from(bridgeCalls)
      .where(
        and(
          eq(bridgeCalls.businessId, scope.businessId),
          eq(bridgeCalls.id, card.publicKey.replace(/^call_thread:/, '')),
        ),
      );
    return !bridge || !!bridge.endedAt;
  }
  const context = EXCEPTION_CONTEXT.held.parse(card.context);
  if (card.reason === 'callback_booked')
    return !!context.callback && new Date(context.callback.endsAt) < now && heard(card.raisedAt);
  if (card.reason === 'call_fit_uncertain') return fitSettled(scope, card, conversationId, heard);
  const task = context.callTask;
  if (!task || task.formFields.length || (await loadCallSettings(scope)).callTaskOnNewLead) return false;
  const [missed] = await scope.tx
    .select({ occurredAt: bridgeCalls.occurredAt })
    .from(bridgeCalls)
    .where(
      and(
        eq(bridgeCalls.businessId, scope.businessId),
        eq(bridgeCalls.conversationId, conversationId),
        eq(bridgeCalls.direction, 'inbound'),
        inArray(bridgeCalls.status, ['missed', 'customer_missed', 'assignee_missed', 'failed']),
      ),
    )
    .limit(1);
  return !missed || heard(missed.occurredAt);
}

async function fitSettled(
  scope: BusinessScope,
  card: Card,
  conversationId: string,
  heard: (since: Date) => Promise<boolean>,
): Promise<boolean> {
  const bridgeId = card.publicKey.replace(/^call_fit:/, '');
  const [bridge] = await scope.tx
    .select()
    .from(bridgeCalls)
    .where(and(eq(bridgeCalls.businessId, scope.businessId), eq(bridgeCalls.id, bridgeId)));
  if (!bridge) return false;
  const since = bridge.endedAt ?? bridge.occurredAt;
  if (await heard(since)) return true;
  const [reached] = await scope.tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.conversationId, conversationId),
        eq(turns.direction, 'outbound'),
        ne(turns.channel, 'call'),
        inArray(turns.status, ['sent', 'delivered']),
        gt(turns.occurredAt, since),
      ),
    )
    .limit(1);
  return !!reached;
}
