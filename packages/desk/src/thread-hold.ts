/**
 * A person holding a customer's thread (PRD.md requirement 11, section 7 non-negotiable 7): Ben or a
 * handyman takes the thread and the lead agent is muted until they release it.
 *
 * The flag is `conversations.human_holds_thread`, with who holds it beside it, and these are its only
 * writers: each change is the row and its `human.took_thread` or `human.released_thread` event in
 * the caller's `withBusiness` transaction. Taking a thread already held by the same person, or
 * releasing one nobody holds, changes nothing and records nothing. Who may take a thread is the
 * caller's to ask `can` (`threads.hold`); nothing here decides access.
 *
 * The mute is enforced in code twice over: the worker's desk queue reads `threadHold` before a turn
 * and calls no model for a held thread, and the outbound gate refuses every automated send to a
 * thread a person holds (@handy-os/comms `sendMessage`), so a prompt can never be what keeps the
 * agent quiet. A thread held only by an open handyman application card (`threadHold` reports it held)
 * is muted by the desk queue alone: the gate reads the person's flag, not the card.
 */
import { randomUUID } from 'node:crypto';
import { lockContact, LIVE_JOB_STAGES, setConversationControl } from '@handy-os/comms';
import { listOpenExceptions, resolveException } from './exceptions';
import { systemActor, type Actor, type ConversationControl } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';

const { conversations, exceptions } = schema;

export interface ThreadHold {
  held: boolean;
  /** `party:<uuid>` while held; null when the lead agent has the thread. */
  by: Actor | null;
}

export interface ThreadHoldCommand {
  conversationId: string;
  /** The person taking or releasing the thread. */
  by: Actor;
  /** The case it was taken on, when there is one. */
  caseFileId?: string;
  jobId?: string;
  at?: Date;
  /** The same for a retried request, so a retry records the change once. */
  idempotencyKey: string;
}

export class ThreadHoldError extends Error {}

async function lockedHold(scope: BusinessScope, conversationId: string): Promise<ThreadHold> {
  const [contact] = await scope.tx
    .select({ partyId: conversations.partyId, jobId: conversations.jobId })
    .from(conversations)
    .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.id, conversationId)));
  if (!contact) throw new ThreadHoldError(`no conversation ${conversationId} in this business`);
  await lockContact(scope, contact.partyId, contact.jobId);
  const [row] = await scope.tx
    .select({ held: conversations.humanHoldsThread, by: conversations.threadHeldBy })
    .from(conversations)
    .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.id, conversationId)))
    .for('update');
  if (!row) throw new ThreadHoldError(`no conversation ${conversationId} in this business`);
  return { held: row.held, by: (row.by as Actor | null) ?? null };
}

/** The reason on the card an application raises; the lead stays silent on that conversation until Ben closes it. */
export const HANDYMAN_APPLICATION_REASON = 'handyman_application';

/**
 * Someone who applied to join as a handyman is not a customer: while their application card is open
 * the thread reads as held, so the desk drafts no customer-style reply to it. Ben answers and closes the card.
 */
async function applicationOpen(scope: BusinessScope, conversationId: string): Promise<boolean> {
  const [open] = await scope.tx
    .select({ id: exceptions.id })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.conversationId, conversationId),
        eq(exceptions.kind, 'held'),
        eq(exceptions.reason, HANDYMAN_APPLICATION_REASON),
        isNull(exceptions.resolvedAt),
      ),
    )
    .limit(1);
  return !!open;
}

const APPLICATION_HOLD: ThreadHold = { held: true, by: systemActor('desk') };

/** Whether a person holds the thread, and who. */
export async function threadHold(scope: BusinessScope, conversationId: string): Promise<ThreadHold> {
  const [row] = await scope.tx
    .select({ held: conversations.humanHoldsThread, by: conversations.threadHeldBy })
    .from(conversations)
    .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.id, conversationId)));
  if (!row) throw new ThreadHoldError(`no conversation ${conversationId} in this business`);
  if (!row.held && (await applicationOpen(scope, conversationId))) return APPLICATION_HOLD;
  return { held: row.held, by: (row.by as Actor | null) ?? null };
}

/** The thread of a party's conversation (the latest, as the gate reads it), when they have one. */
export async function threadHoldOfParty(scope: BusinessScope, partyId: string): Promise<ThreadHold | null> {
  const [row] = await scope.tx
    .select({ id: conversations.id, held: conversations.humanHoldsThread, by: conversations.threadHeldBy })
    .from(conversations)
    .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.partyId, partyId)))
    .orderBy(desc(conversations.createdAt), desc(conversations.id))
    .limit(1);
  if (!row) return null;
  if (!row.held && (await applicationOpen(scope, row.id))) return APPLICATION_HOLD;
  return { held: row.held, by: (row.by as Actor | null) ?? null };
}

/**
 * A person takes the thread. A thread another person holds passes to this one, recorded as taken by
 * them. Only a person takes a thread: an agent or a system actor is refused.
 */
export async function takeThread(
  scope: BusinessScope,
  change: ThreadHoldCommand,
): Promise<{ changed: boolean; from: Actor | null }> {
  if (!change.by.startsWith('party:')) throw new ThreadHoldError('only a person takes a thread');
  const current = await lockedHold(scope, change.conversationId);
  if (current.held && current.by === change.by) return { changed: false, from: current.by };
  await scope.tx
    .update(conversations)
    .set({ humanHoldsThread: true, threadHeldBy: change.by })
    .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.id, change.conversationId)));
  await setConversationControl(scope, {
    conversationId: change.conversationId,
    control: 'human',
    by: change.by,
    at: change.at,
    ...(change.jobId ? { jobId: change.jobId } : {}),
  });
  await appendEvent(scope, {
    type: 'human.took_thread',
    actor: change.by,
    subjectId: change.conversationId,
    payload: change.caseFileId ? { caseFileId: change.caseFileId } : {},
    idempotencyKey: `human.took_thread:${change.idempotencyKey}`,
    ...(change.jobId ? { jobId: change.jobId } : {}),
    ...(change.at ? { occurredAt: change.at } : {}),
  });
  return { changed: true, from: current.by };
}

/** A person releases the thread: the lead agent answers the customer's next turn. */
export async function releaseThread(
  scope: BusinessScope,
  change: ThreadHoldCommand,
): Promise<{ changed: boolean; from: Actor | null }> {
  if (!change.by.startsWith('party:')) throw new ThreadHoldError('only a person releases a thread');
  const current = await lockedHold(scope, change.conversationId);
  if (!current.held) return { changed: false, from: null };
  await scope.tx
    .update(conversations)
    .set({ humanHoldsThread: false, threadHeldBy: null })
    .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.id, change.conversationId)));
  for (const row of await listOpenExceptions(scope))
    if (row.kind === 'escalation' && row.conversationId === change.conversationId)
      await resolveException(scope, {
        key: row.key,
        resolution: 'cleared',
        by: change.by,
        at: change.at,
        note: 'Released thread',
      });
  const [contact] = await scope.tx
    .select({ partyId: conversations.partyId })
    .from(conversations)
    .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.id, change.conversationId)));
  const led = await scope.tx
    .selectDistinct({ jobId: schema.jobs.id })
    .from(schema.jobs)
    .innerJoin(
      schema.assignments,
      and(
        eq(schema.assignments.businessId, schema.jobs.businessId),
        eq(schema.assignments.jobId, schema.jobs.id),
        eq(schema.assignments.role, 'lead'),
        isNull(schema.assignments.releasedAt),
      ),
    )
    .where(
      and(
        eq(schema.jobs.businessId, scope.businessId),
        eq(schema.jobs.customerPartyId, contact!.partyId),
        inArray(schema.jobs.stage, [...LIVE_JOB_STAGES]),
      ),
    );
  const transfer = { conversationId: change.conversationId, by: change.by, at: change.at };
  if (!led.length) await setConversationControl(scope, { ...transfer, control: 'desk' });
  for (const { jobId } of led.sort((a, b) => a.jobId.localeCompare(b.jobId)))
    await setConversationControl(scope, { ...transfer, control: 'handyman', jobId });
  await appendEvent(scope, {
    type: 'human.released_thread',
    actor: change.by,
    subjectId: change.conversationId,
    payload: change.caseFileId ? { caseFileId: change.caseFileId } : {},
    idempotencyKey: `human.released_thread:${change.idempotencyKey}`,
    ...(change.jobId ? { jobId: change.jobId } : {}),
    ...(change.at ? { occurredAt: change.at } : {}),
  });
  return { changed: true, from: current.by };
}

/** Who holds one customer's thread, and since when a person took it. */
export interface ThreadHoldState {
  conversationId: string;
  /** The job the conversation is on, when it is on one. */
  jobId: string | null;
  /** The customer whose thread it is. */
  partyId: string;
  /** The desk (the agent), the assigned handyman, or a person who took it over. */
  control: ConversationControl;
  /** A person holds the thread: the agent is muted until it is released. */
  held: boolean;
  /** Who made the last change of control; null for a thread nobody has ever taken over. */
  by: Actor | null;
  since: Date | null;
}

export interface ThreadHoldChange {
  conversationId: string;
  /** The person taking or releasing it: `party:<uuid>`. */
  by: Actor;
  at: Date;
}

export interface ThreadHoldResult {
  /** False when it was already so: a second take, or a release of a thread nobody holds. */
  changed: boolean;
  state: ThreadHoldState;
}

export interface ThreadHolds {
  /** Null when the business has no such conversation. */
  state(scope: BusinessScope, conversationId: string): Promise<ThreadHoldState | null>;
  /** A person takes the thread. Taking one already held changes nothing. */
  take(scope: BusinessScope, change: ThreadHoldChange): Promise<ThreadHoldResult | null>;
  /** Hand the thread back. Releasing one nobody holds changes nothing. */
  release(scope: BusinessScope, change: ThreadHoldChange): Promise<ThreadHoldResult | null>;
}

async function holdState(scope: BusinessScope, conversationId: string): Promise<ThreadHoldState | null> {
  const [row] = await scope.tx
    .select()
    .from(conversations)
    .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.id, conversationId)));
  if (!row) return null;
  const [event] = await scope.tx
    .select({ by: schema.events.actor, since: schema.events.occurredAt })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.subjectId, conversationId),
        inArray(schema.events.type, [
          'human.took_thread',
          'human.released_thread',
          'conversation.control_changed',
        ]),
      ),
    )
    .orderBy(desc(schema.events.seq))
    .limit(1);
  return {
    conversationId,
    jobId: row.jobId,
    partyId: row.partyId,
    control: row.control,
    held: row.humanHoldsThread,
    by:
      (row.humanHoldsThread ? (row.threadHeldBy as Actor | null) : (event?.by as Actor | undefined)) ?? null,
    since: event?.since ?? null,
  };
}

export const threadHolds: ThreadHolds = {
  state: holdState,
  async take(scope, change) {
    if (!change.by.startsWith('party:')) throw new ThreadHoldError('only a person takes a thread');
    if (!(await holdState(scope, change.conversationId))) return null;
    const before = await lockedHold(scope, change.conversationId);
    if (before.held) return { changed: false, state: (await holdState(scope, change.conversationId))! };
    const result = await takeThread(scope, { ...change, idempotencyKey: randomUUID() });
    return { changed: result.changed, state: (await holdState(scope, change.conversationId))! };
  },
  async release(scope, change) {
    if (!(await holdState(scope, change.conversationId))) return null;
    const result = await releaseThread(scope, { ...change, idempotencyKey: randomUUID() });
    return { changed: result.changed, state: (await holdState(scope, change.conversationId))! };
  },
};
