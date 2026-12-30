/**
 * Ben's call cards close themselves once the call they ask for has happened (the founder's
 * instruction of 23 Nov 2026: a card stays on his desk only while the system has no next step of
 * its own).
 *
 *   call_back_now       someone must ring this customer: closed by any connected call with them,
 *                       and by a message they write (`clearCallCardsOnReply`; the captain's "text
 *                       first", 5 Dec 2026)
 *   call_fit_uncertain  the follow-up to an unclear call could not reach them: closed by the office's
 *                       connected call, and by a message they write
 *   call_to_reconcile   a dial that failed: closed by any connected call with them. The card for a
 *                       recording nobody could transcribe is left alone; it closes as `reconciled`
 *                       when its words arrive
 *   callback_booked     a time Ben is to ring them: closed by the office's connected call, and by
 *                       the missed-callback card that replaces it, so one missed callback is one card
 *   call_thread         the chat so far, put on the desk as a call starts: closed by the office's connected call
 *                       (and by the sweep once the call has ended)
 *   router_escalation   a call the router sent to Ben first (a complaint or legal
 *                       voicemail, or such a call their handyman took): closed by the office's next
 *                       connected call with them, and by a message someone at the desk writes to
 *                       them (`clearCallCardsOnPersonReply`). Either way a person has picked it up
 *
 * A call the customer has with their handyman does not close a callback booked with Ben, nor a call
 * the router sent to Ben: the first was promised by the office and is still owed, and the second is a
 * matter for the office, not for the handyman it may be about.
 *
 * "Connected" is a call that lasted, not a pick-up (the founder, 23 Nov 2026): the bridge calls
 * `clearCallCardsOnConnect` only when a call ends having run `call.min_talk_seconds` of talk (20 by
 * default), so a call answered and gone within seconds leaves every card above where it was.
 */
import type { Actor } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import { resolveException } from './exceptions';

const { calls, exceptions } = schema;

/** Who the customer was connected to: the office (Ben), or the handyman on their job. */
export type CallConnectedWith = 'office' | 'handyman';

const OFFICE_REASONS = [
  'call_back_now',
  'call_fit_uncertain',
  'callback_booked',
  'router_escalation',
  'call_thread',
] as const;
const HANDYMAN_REASONS = ['call_back_now'] as const;

/**
 * A call with the customer connected: close every open call card on the conversation that the call
 * answers, as `cleared`. Cards on the conversation are matched by its id; a card with no
 * conversation is matched by the job. Returns the keys closed.
 */
export async function clearCallCardsOnConnect(
  scope: BusinessScope,
  input: {
    conversationId: string | null;
    jobId: string | null;
    connectedWith: CallConnectedWith;
    by: Actor;
    at: Date;
  },
): Promise<string[]> {
  const about = [
    ...(input.conversationId ? [eq(exceptions.conversationId, input.conversationId)] : []),
    ...(input.jobId ? [and(isNull(exceptions.conversationId), eq(exceptions.jobId, input.jobId))] : []),
  ];
  if (!about.length) return [];
  const open = await scope.tx
    .select({
      key: exceptions.publicKey,
      kind: exceptions.kind,
      context: exceptions.context,
    })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        isNull(exceptions.resolvedAt),
        or(...about),
        or(
          and(
            eq(exceptions.kind, 'held'),
            inArray(exceptions.reason, [
              ...(input.connectedWith === 'office' ? OFFICE_REASONS : HANDYMAN_REASONS),
            ]),
          ),
          eq(exceptions.kind, 'call_to_reconcile'),
        ),
      ),
    )
    .orderBy(exceptions.raisedAt, exceptions.id);
  const closed: string[] = [];
  for (const card of open) {
    if (card.kind === 'call_to_reconcile' && !(await isFailedDial(scope, card.context))) continue;
    const resolved = await resolveException(scope, {
      key: card.key,
      resolution: 'cleared',
      by: input.by,
      at: input.at,
    });
    if (resolved) closed.push(card.key);
  }
  return closed;
}

/**
 * The customer wrote to us: the desk carries on in the chat, so the cards that only asked Ben to
 * reach them close as `cleared`. Returns the keys closed.
 */
export async function clearCallCardsOnReply(
  scope: BusinessScope,
  input: { conversationId: string; by: Actor; at: Date },
): Promise<string[]> {
  return clearHeldCards(scope, ['call_back_now', 'call_fit_uncertain'], input);
}

/**
 * Someone at the desk wrote to the customer in their own words: the calls the router sent to Ben
 * first on that conversation are picked up, and their cards close as `cleared`. Only the bare
 * `router_escalation` reason is a call's card (`held:router_escalation:<turn>`); a chat's escalation
 * is its own kind, tied to a held item, and is closed by Ben. Returns the keys closed.
 */
export async function clearCallCardsOnPersonReply(
  scope: BusinessScope,
  input: { conversationId: string; by: Actor; at: Date },
): Promise<string[]> {
  return clearHeldCards(scope, ['router_escalation'], input);
}

async function clearHeldCards(
  scope: BusinessScope,
  reasons: string[],
  input: { conversationId: string; by: Actor; at: Date },
): Promise<string[]> {
  const open = await scope.tx
    .select({ key: exceptions.publicKey })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        isNull(exceptions.resolvedAt),
        eq(exceptions.conversationId, input.conversationId),
        eq(exceptions.kind, 'held'),
        inArray(exceptions.reason, reasons),
      ),
    )
    .orderBy(exceptions.raisedAt, exceptions.id);
  const closed: string[] = [];
  for (const card of open)
    if (await resolveException(scope, { key: card.key, resolution: 'cleared', by: input.by, at: input.at }))
      closed.push(card.key);
  return closed;
}

/**
 * Whether a call-to-reconcile card is about a dial that failed, not a recording to write up: its
 * call is recorded as failed and holds no recording.
 */
async function isFailedDial(scope: BusinessScope, context: unknown): Promise<boolean> {
  const callId = (context as { callId?: unknown } | null)?.callId;
  if (typeof callId !== 'string') return false;
  const [call] = await scope.tx
    .select({ status: calls.status, recordingDocumentId: calls.recordingDocumentId })
    .from(calls)
    .where(and(eq(calls.businessId, scope.businessId), eq(calls.id, callId)));
  return call?.status === 'failed' && !call.recordingDocumentId;
}

/**
 * A booked callback was missed and its "call back now" card is being raised: close the booking's own
 * card in the same transaction, so Ben has one card for it. `exceptionId` is the booking's row. Missing
 * or already closed is a no-op.
 */
export async function closeMissedCallbackBooking(
  scope: BusinessScope,
  input: { exceptionId: string; by: Actor; at: Date },
): Promise<boolean> {
  const [booked] = await scope.tx
    .select({ key: exceptions.publicKey })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.id, input.exceptionId),
        eq(exceptions.kind, 'held'),
        eq(exceptions.reason, 'callback_booked'),
        isNull(exceptions.resolvedAt),
      ),
    );
  if (!booked) return false;
  return !!(await resolveException(scope, {
    key: booked.key,
    resolution: 'cleared',
    by: input.by,
    at: input.at,
  }));
}

/**
 * The booked callback a call-first run rings for (`callback:<id>`, its follow-up `callback:<id>:follow-up`,
 * or either's one retry), or null.
 */
export function callbackOfRun(run: string): string | null {
  return (
    /^(?:ben:)?callback:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?::follow-up)?(?::retry)?$/i.exec(
      run,
    )?.[1] ?? null
  );
}
