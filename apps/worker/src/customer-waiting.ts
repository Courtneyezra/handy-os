/**
 * THE STALL WATCH: a customer with an open case, or whose first message was read as not from a
 * customer, is never left with nothing.
 *
 * Inbound customer turns on open cases, and messages from someone with no open case that the router
 * read as not from a customer (the intake's `router_unattached`: it sends nothing and raises no card
 * of its own), are checked after `CUSTOMER_WAITING_MS` (@handy-os/desk).
 * A turn routed to the handyman who holds the job is his first (the founder's decision of 18 Nov 2026): he was told of it
 * when it was routed, he is nudged again after `HANDYMAN_WAITING_MS`, and it is a stall only two
 * working hours after he was told (`HANDYMAN_FIRST_MINUTES`, ruling 248), counted within offer hours.
 * The watch looks for one of three things:
 *
 *   a reply     a later outbound message in the conversation with status sent or delivered;
 *   a card      a card on Ben's desk about the conversation raised after it, an open one that names
 *               it, or the message held for Ben to put on one of the customer's live jobs;
 *   a silence   a no-reply the product rules allow (`NO_REPLY_ALLOWED`): a plain thanks or ok, a known
 *               supplier's number or a system SMS (the contact pre-filter), a masked relay, or a
 *               customer who has opted out of all contact. A thanks or ok the desk itself read and
 *               chose not to answer is the same silence: the turn settled as `none` and its decision
 *               log holds `turn.acknowledgement` (the founder's instruction of 23 Nov 2026).
 *
 * Anything else is a stall, whatever caused it: the router read the answer as nobody's case, the
 * desk decided nothing, a guard refused, the pass keeps failing or never settles. The watch does not
 * ask which path dropped it; it raises one card per conversation (`raiseCustomerWaiting`) naming the
 * latest stalled turn still waiting and the intake's last word on it (`turn.intake_settled`, ./desk-queue.ts).
 * A conversation with that card open gets no second one, and a person's close of it covers every
 * message that had arrived by then. A card the desk's own
 * reply overtook, or one raised for a thanks the desk chose not to answer, is cleared on the next pass.
 *
 * It runs on its own clock in production (./production.ts), not inside the desk's pass, so a pass that
 * hangs cannot hide the turns it hangs on.
 */
import {
  HANDYMAN_FIRST_MINUTES,
  handymanOf,
  liveJobsOf,
  nudgeHandyman,
  readHeldTurn,
  whichJobHolds,
} from '@handy-os/comms';
import { systemActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import {
  CUSTOMER_WAITING_MS,
  NOT_A_CUSTOMER_ROLES,
  listOpenExceptions,
  openCaseFilesOf,
  raiseCustomerWaiting,
  resolveException,
} from '@handy-os/desk';
import { DEFAULT_OFFER_CLOCK } from '@handy-os/orchestration';
import { isWithinClock, workingMillisBetween } from '@handy-os/scheduling';
import { optOutsOfParty } from '@handy-os/identity';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, like, lte, ne, or, sql } from 'drizzle-orm';
import { roleOf } from './desk-intake';

const { conversations, eventOutbox, events, exceptions, partyIdentifiers, turns } = schema;

export const STALL_WATCH = systemActor('stall_watch');

/** How often production runs the watch. Well inside the bound, so a stall is carded soon after it. */
export const STALL_WATCH_INTERVAL_MS = 20_000;

/** The intake's settlements that are a deliberate no-reply by the product's rules. */
export const NO_REPLY_ALLOWED: ReadonlySet<string> = new Set([
  'acknowledgement',
  'prefiltered',
  'masked_relay',
  'week_confirmed',
  'not_a_customer',
  'call',
  'spam_tagged',
]);

/** The desk's decision, on the decision log, that a plain thanks or ok needs no reply (@handy-os/agents desk.ts). */
export const ACKNOWLEDGEMENT_DECISION = 'turn.acknowledgement';

/** When the handyman who holds the job is nudged again about a message he has not answered. */
export const HANDYMAN_WAITING_MS = 30 * 60_000;

export interface StallWatchPass {
  /** Turns a card was raised for, one per conversation. */
  raised: string[];
  /** Turns whose card was closed: a reply went after all, or another card took the turn over. */
  cleared: string[];
}

/** One pass of the watch over one business's inbound turns. */
export async function watchCustomerWaiting(
  db: Database,
  context: BusinessContext,
  options: { now?: Date } = {},
): Promise<StallWatchPass> {
  const now = options.now ?? new Date();
  return withBusiness(db, context, async (scope) => {
    const cleared = await clearAnswered(scope, now);
    const raised: string[] = [];
    const waiting = await unanswered(scope, now);
    const byConversation = new Map<string, Waiting[]>();
    for (const turn of waiting)
      byConversation.set(turn.conversationId, [...(byConversation.get(turn.conversationId) ?? []), turn]);
    if (!byConversation.size) return { raised, cleared };
    const open = await listOpenExceptions(scope);
    const held = await heldForBen(scope);
    for (const [conversationId, pending] of byConversation) {
      if (open.some((row) => row.conversationId === conversationId && isStallCard(row))) continue;
      const stalled = await latestStalled(scope, pending, { open, held }, now);
      if (!stalled) continue;
      const files = await openCaseFilesOf(scope, stalled.partyId, true);
      const file = files.find((f) => f.conversationId === conversationId) ?? null;
      await raiseCustomerWaiting(scope, {
        conversationId,
        jobId: stalled.jobId ?? file?.jobId ?? null,
        turnId: stalled.id,
        ...(file ? { caseFileId: file.file.id } : {}),
        lastReason: stalled.lastReason,
        by: STALL_WATCH,
        at: now,
      });
      raised.push(stalled.id);
    }
    return { raised, cleared };
  });
}

interface Waiting {
  id: string;
  conversationId: string;
  jobId: string | null;
  partyId: string;
  seq: number;
  occurredAt: Date;
}

type OpenCard = Awaited<ReturnType<typeof listOpenExceptions>>[number];

const isStallCard = (row: OpenCard) =>
  row.kind === 'held' && row.context.recovery?.failureKind === 'customer_waiting';

/** Whether an open card names the turn: as its turn, its recovery's, its call task's, or its review's. */
function names(row: OpenCard, turnId: string): boolean {
  const context = row.context as {
    turnId?: string;
    recovery?: { turnId?: string; communicationReview?: { sourceTurnIds: string[] } };
    callTask?: { firstTurnId?: string; turnIds?: string[] };
  };
  return (
    context.turnId === turnId ||
    context.recovery?.turnId === turnId ||
    !!context.recovery?.communicationReview?.sourceTurnIds.includes(turnId) ||
    context.callTask?.firstTurnId === turnId ||
    !!context.callTask?.turnIds?.includes(turnId)
  );
}

/** What Ben's desk shows besides the stored cards: the messages held for Ben to put on a job. */
async function heldForBen(scope: BusinessScope): Promise<Set<string>> {
  const held = new Set<string>();
  for (const hold of await whichJobHolds(scope)) {
    held.add(hold.turnId);
    for (const message of (await readHeldTurn(scope, hold.turnId))?.messages ?? []) held.add(message.id);
  }
  return held;
}

interface Visible {
  open: readonly OpenCard[];
  held: ReadonlySet<string>;
}

/**
 * Customer-channel inbound turns past the bound, with nothing sent to the
 * conversation since, oldest first.
 */
async function unanswered(scope: BusinessScope, now: Date): Promise<Waiting[]> {
  const rows = await scope.tx
    .select({
      id: turns.id,
      occurredAt: turns.occurredAt,
      conversationId: turns.conversationId,
      jobId: turns.jobId,
      partyId: partyIdentifiers.partyId,
      seq: events.seq,
    })
    .from(turns)
    .innerJoin(
      partyIdentifiers,
      and(
        eq(partyIdentifiers.businessId, turns.businessId),
        eq(partyIdentifiers.id, turns.partyIdentifierId),
      ),
    )
    .innerJoin(
      events,
      and(
        eq(events.businessId, turns.businessId),
        eq(events.subjectId, turns.id),
        eq(events.type, 'turn.recorded'),
      ),
    )
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.direction, 'inbound'),
        ne(turns.channel, 'call'),
        isNotNull(turns.partyIdentifierId),
        lte(turns.occurredAt, new Date(now.getTime() - CUSTOMER_WAITING_MS)),
      ),
    )
    .orderBy(asc(events.seq));
  if (!rows.length) return [];
  const replied = await scope.tx
    .select({ conversationId: turns.conversationId, seq: sql<string>`max(${events.seq})` })
    .from(turns)
    .innerJoin(
      events,
      and(
        eq(events.businessId, turns.businessId),
        eq(events.subjectId, turns.id),
        eq(events.type, 'turn.recorded'),
      ),
    )
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.direction, 'outbound'),
        inArray(turns.status, ['sent', 'delivered']),
        inArray(turns.conversationId, [...new Set(rows.map((row) => row.conversationId))]),
      ),
    )
    .groupBy(turns.conversationId);
  const lastSent = new Map(replied.map((row) => [row.conversationId, Number(row.seq)]));
  return rows
    .map((row) => ({ ...row, seq: Number(row.seq) }))
    .filter((row) => row.seq > (lastSent.get(row.conversationId) ?? -1));
}

/**
 * The latest of one conversation's unanswered turns that is a stall, with the intake's last word on
 * it; null when every one is carded or deliberately silent, the sender is not a customer by role, or
 * they have no open case and the router read none of the turns as not from a customer.
 */
async function latestStalled(
  scope: BusinessScope,
  pending: readonly Waiting[],
  visible: Visible,
  now: Date,
): Promise<(Waiting & { lastReason: string }) | null> {
  const partyId = pending[0]!.partyId;
  if (NOT_A_CUSTOMER_ROLES.has(await roleOf(scope, partyId))) return null;
  const files = await openCaseFilesOf(scope, partyId, true);
  const caseOpen = files.length > 0 || (await liveJobsOf(scope, partyId)).length > 0;
  if ((await optOutsOfParty(scope, partyId)).some((optOut) => optOut.scope === 'all')) return null;
  const [conversation] = await scope.tx
    .select({ control: conversations.control })
    .from(conversations)
    .where(
      and(eq(conversations.businessId, scope.businessId), eq(conversations.id, pending[0]!.conversationId)),
    );
  // Each turn's settlement first, so a burst's other messages take the word of the run that read
  // them whichever of them it settled on.
  const settlementsByRun = new Map<string, string>();
  const read: { turn: Waiting; settled: string | null; handledBy: string | undefined }[] = [];
  for (const turn of pending) {
    const settled = await settlementOf(scope, turn.id);
    const handledBy = files
      .flatMap((file) => file.file.turns)
      .find((saved) => saved.id === turn.id)?.handledBy;
    if (handledBy && !handledBy.startsWith('routed:') && settled && settled !== 'already_handled')
      settlementsByRun.set(handledBy, settled);
    read.push({ turn, settled, handledBy });
  }
  let latest: (Waiting & { lastReason: string }) | null = null;
  let nudged = false;
  for (const { turn, settled, handledBy } of read) {
    const reason = handledBy?.startsWith('routed:')
      ? 'routed'
      : settled === 'already_handled'
        ? (handledBy && settlementsByRun.get(handledBy)) || settled
        : settled;
    if (reason && NO_REPLY_ALLOWED.has(reason)) continue;
    // With nothing open, the model's word that they are no customer is all that stands between a
    // real first enquiry and silence, so a person checks it. The pre-filter's stops settle otherwise.
    if (!caseOpen && reason !== 'router_unattached') continue;
    if (await carded(scope, turn, visible)) continue;
    if (reason === 'routed') {
      if (!isWithinClock(now, DEFAULT_OFFER_CLOCK)) continue;
      const waited = workingMillisBetween(turn.occurredAt, now, DEFAULT_OFFER_CLOCK);
      if (waited < HANDYMAN_WAITING_MS) continue;
      const handyman = turn.jobId ? await handymanOf(scope, turn.jobId) : null;
      if (handyman && waited < HANDYMAN_FIRST_MINUTES * 60_000) {
        // Still his: one nudge for the oldest message he has not answered, then Ben at two hours.
        if (!nudged)
          await nudgeHandyman(
            scope,
            {
              jobId: turn.jobId!,
              contractorPartyId: handyman,
              kind: 'message_waiting',
              subjectId: turn.id,
              key: `customer_waiting:${turn.id}`,
            },
            now,
          );
        nudged = true;
        continue;
      }
      latest = { ...turn, lastReason: 'with_the_handyman' };
      continue;
    }
    const lastReason =
      conversation?.control === 'human' ? 'with_a_person' : (reason ?? (await queueState(scope, turn.id)));
    latest = { ...turn, lastReason };
  }
  return latest;
}

/** The intake's last settlement of the turn: its skip reason, the desk's decision, or the outcome. */
async function lastSettlement(scope: BusinessScope, turnId: string): Promise<string | null> {
  const [row] = await scope.tx
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, turnId),
        eq(events.type, 'turn.intake_settled'),
      ),
    )
    .orderBy(desc(events.seq))
    .limit(1);
  if (!row) return null;
  const payload = row.payload as { outcome: string; reason?: string };
  return payload.reason ?? payload.outcome;
}

/**
 * The settlement the watch judges the turn by: the intake's last word, or `acknowledgement` for a
 * turn the desk read and decided needed no reply (a thanks, an ok, a thumbs-up). That one settles as
 * `none`, which on its own is a stall; the desk's own `turn.acknowledgement` decision for the turn is
 * what makes it a silence the product allows.
 */
async function settlementOf(scope: BusinessScope, turnId: string): Promise<string | null> {
  const settled = await lastSettlement(scope, turnId);
  return settled === 'none' && (await acknowledgedByDesk(scope, turnId)) ? 'acknowledgement' : settled;
}

/** Whether the desk's decision log holds its choice to leave this turn, a plain thanks or ok, unanswered. */
async function acknowledgedByDesk(scope: BusinessScope, turnId: string): Promise<boolean> {
  const [row] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'agent.decided'),
        sql`${events.payload}->>'turnId' = ${turnId}`,
        sql`${events.payload}->>'action' = ${ACKNOWLEDGEMENT_DECISION}`,
      ),
    )
    .limit(1);
  return !!row;
}

/** A turn the queue has not settled: still being tried, or not read yet. */
async function queueState(scope: BusinessScope, turnId: string): Promise<string> {
  const [row] = await scope.tx
    .select({ attempts: eventOutbox.attempts, lastError: eventOutbox.lastError })
    .from(eventOutbox)
    .innerJoin(events, and(eq(events.businessId, eventOutbox.businessId), eq(events.id, eventOutbox.eventId)))
    .where(and(eq(eventOutbox.businessId, scope.businessId), eq(events.subjectId, turnId)))
    .orderBy(desc(events.seq))
    .limit(1);
  if (!row) return 'not_queued';
  if (!row.attempts) return 'not_settled';
  return /^[a-zA-Z][a-zA-Z0-9_]*$/.test(row.lastError ?? '') ? `retrying_${row.lastError}` : 'retrying';
}

/**
 * Whether Ben's desk shows the turn: a card on its conversation (or its job) raised since it arrived
 * (bar a stall card the watch itself cleared), an open one that names it, or the message held for
 * Ben to put on a job. Or whether a person has already closed it.
 */
async function carded(scope: BusinessScope, turn: Waiting, visible: Visible): Promise<boolean> {
  if (visible.held.has(turn.id) || visible.open.some((row) => !isStallCard(row) && names(row, turn.id)))
    return true;
  if (await closedByPersonSince(scope, turn)) return true;
  const about = turn.jobId
    ? or(eq(exceptions.conversationId, turn.conversationId), eq(exceptions.jobId, turn.jobId))
    : eq(exceptions.conversationId, turn.conversationId);
  const [since] = await scope.tx
    .select({ id: exceptions.id })
    .from(exceptions)
    .innerJoin(events, and(eq(events.businessId, exceptions.businessId), eq(events.subjectId, exceptions.id)))
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        about,
        eq(events.type, 'exception.raised'),
        gt(events.seq, turn.seq),
        // A late home visit's card hangs off a tenant's conversation and shows nothing they wrote.
        sql`${exceptions.context}->>'homeVisitId' is null`,
        // A stall card the watch itself took back showed Ben nothing that covers another turn.
        or(
          ne(exceptions.reason, 'communication_customer_waiting'),
          isNull(exceptions.resolvedBy),
          ne(exceptions.resolvedBy, STALL_WATCH),
        ),
      ),
    )
    .limit(1);
  return !!since;
}

/**
 * Whether a person closed the conversation's stall card after the turn arrived. There is one such card
 * a conversation, so a message that came while it was open never had its own: their close covers it
 * too, or the next pass puts the same card back. A message after the close is new.
 */
async function closedByPersonSince(scope: BusinessScope, turn: Waiting): Promise<boolean> {
  const [closed] = await scope.tx
    .select({ id: exceptions.id })
    .from(exceptions)
    .innerJoin(events, and(eq(events.businessId, exceptions.businessId), eq(events.subjectId, exceptions.id)))
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.conversationId, turn.conversationId),
        eq(exceptions.reason, 'communication_customer_waiting'),
        like(exceptions.resolvedBy, 'party:%'),
        eq(events.type, 'exception.resolved'),
        gt(events.seq, turn.seq),
      ),
    )
    .limit(1);
  return !!closed;
}

/**
 * An open stall card is closed once it is overtaken: the desk's reply went after all, another open
 * card names the same turn (the queue gave up on it and raised its own, with the failure on it), or
 * its turn is a thanks or ok the desk chose not to answer (a card raised before the watch read that
 * decision). A conversation's earlier turn still stalled is carded again on the same pass.
 */
async function clearAnswered(scope: BusinessScope, now: Date): Promise<string[]> {
  const cleared: string[] = [];
  const open = await listOpenExceptions(scope);
  for (const row of open) {
    if (row.kind !== 'held' || !isStallCard(row)) continue;
    const turnId = row.context.recovery?.turnId;
    if (!turnId || !row.conversationId) continue;
    const superseded = open.some(
      (other) => !isStallCard(other) && other.raisedAt >= row.raisedAt && names(other, turnId),
    );
    if (superseded) {
      await resolveException(scope, { key: row.key, resolution: 'cleared', by: STALL_WATCH, at: now });
      cleared.push(turnId);
      continue;
    }
    if ((await settlementOf(scope, turnId)) === 'acknowledgement') {
      await resolveException(scope, { key: row.key, resolution: 'cleared', by: STALL_WATCH, at: now });
      cleared.push(turnId);
      continue;
    }
    const [source] = await scope.tx
      .select({ seq: events.seq })
      .from(events)
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.subjectId, turnId),
          eq(events.type, 'turn.recorded'),
        ),
      )
      .limit(1);
    if (!source) continue;
    const [reply] = await scope.tx
      .select({ id: turns.id })
      .from(turns)
      .innerJoin(
        events,
        and(
          eq(events.businessId, turns.businessId),
          eq(events.subjectId, turns.id),
          eq(events.type, 'turn.recorded'),
        ),
      )
      .where(
        and(
          eq(turns.businessId, scope.businessId),
          eq(turns.conversationId, row.conversationId),
          eq(turns.direction, 'outbound'),
          inArray(turns.status, ['sent', 'delivered']),
          gt(events.seq, source.seq),
        ),
      )
      .limit(1);
    if (!reply) continue;
    await resolveException(scope, { key: row.key, resolution: 'cleared', by: STALL_WATCH, at: now });
    cleared.push(turnId);
  }
  return cleared;
}
