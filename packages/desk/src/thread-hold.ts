/**
 * A person holding a customer's thread (PRD.md requirement 11, section 7 non-negotiable 7): Ben or a
 * handyman takes the thread and the lead agent is muted until they release it. A hold a staff message
 * took (`via: staff_message`) is the exception: the agent drafts for them, and a rule hands the thread
 * back when the customer's wait runs out (`staff-return.ts`).
 *
 * The flag is `conversations.human_holds_thread`, with who holds it beside it, and these are its only
 * writers: each change is the row and its `human.took_thread` or `human.released_thread` event in
 * the caller's `withBusiness` transaction. Taking a thread already held by the same person, or
 * releasing one nobody holds, changes nothing and records nothing. Who may take a thread is the
 * caller's to ask `can` (`threads.hold`); nothing here decides access.
 *
 * The mute is enforced in code twice over: the worker's desk queue reads `threadHold` before a turn
 * and sends nothing for a held thread (it drafts only under a staff-message hold), and the outbound gate refuses every automated send to a
 * held thread (@handy-os/comms `sendMessage`), so a prompt can never be what keeps the agent quiet.
 */
import { randomUUID } from 'node:crypto';
import { lockContact, LIVE_JOB_STAGES, setConversationControl } from '@handy-os/comms';
import { listOpenExceptions, resolveException } from './exceptions';
import type { Actor, ConversationControl } from '@handy-os/contracts';
import { jobContactPartyId, appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, desc, eq, gte, inArray, isNull } from 'drizzle-orm';

const { conversations } = schema;

export interface ThreadHold {
  held: boolean;
  /** `party:<uuid>` while held; null when the lead agent has the thread. */
  by: Actor | null;
  /**
   * The hold is one a staff message took, as the id of its take event: the lead agent drafts for them
   * and the customer's wait hands it back. Jobs and suggestions bind to that id, so a later take is a different hold.
   */
  suggest?: string;
  /**
   * Not held, and the chat was last handed back from a hold a staff message took (by the customer's
   * wait or a person's Release): the ids of the customer messages written during the hold, one of which the return resumed. Only the AI's read of
   * that message is the return reply, on which staff's promise is saved.
   */
  returned?: string[];
}

export interface ThreadHoldCommand {
  /**
   * Set when a staff message took the thread: that hold is one the customer's wait can hand back
   * (`staff-return.ts`), where a person pressing Take over holds until they release it.
   */
  via?: 'staff_message';
  conversationId: string;
  /** The person taking or releasing the thread. */
  by: Actor;
  /** The case it was taken on, when there is one. */
  caseFileId?: string;
  jobId?: string;
  at?: Date;
  /** The take this one restores, after a failed send displaced its holder (`undoStaffTake`). */
  restores?: string;
  /** The same for a retried request, so a retry records the change once. */
  idempotencyKey: string;
}

export class ThreadHoldError extends Error {}

export async function lockedHold(scope: BusinessScope, conversationId: string): Promise<ThreadHold> {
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

/** Whether a person holds the thread, and who. */
export async function threadHold(scope: BusinessScope, conversationId: string): Promise<ThreadHold> {
  const [row] = await scope.tx
    .select({ held: conversations.humanHoldsThread, by: conversations.threadHeldBy })
    .from(conversations)
    .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.id, conversationId)));
  if (!row) throw new ThreadHoldError(`no conversation ${conversationId} in this business`);
  return {
    held: row.held,
    by: (row.by as Actor | null) ?? null,
    ...(row.held ? await suggestOf(scope, conversationId) : {}),
  };
}

/** The thread's latest take: its event id, and whether a staff message made it. Null if never taken. */
export async function latestTake(
  scope: BusinessScope,
  conversationId: string,
): Promise<{ id: string; staff: boolean; actor: Actor; at: Date } | null> {
  const [event] = await scope.tx
    .select({
      id: schema.events.id,
      payload: schema.events.payload,
      actor: schema.events.actor,
      at: schema.events.occurredAt,
    })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.subjectId, conversationId),
        eq(schema.events.type, 'human.took_thread'),
      ),
    )
    .orderBy(desc(schema.events.seq))
    .limit(1);
  if (!event) return null;
  const payload = event.payload as { via?: string; restores?: string };
  // A take that puts a displaced holder back is that holder's original hold: their timer and drafts still bind to it.
  const [original] = payload.restores
    ? await scope.tx
        .select({ at: schema.events.occurredAt })
        .from(schema.events)
        .where(and(eq(schema.events.businessId, scope.businessId), eq(schema.events.id, payload.restores)))
    : [];
  return {
    id: payload.restores ?? event.id,
    staff: payload.via === 'staff_message',
    actor: event.actor as Actor,
    at: original?.at ?? event.at,
  };
}

async function suggestOf(scope: BusinessScope, conversationId: string): Promise<{ suggest?: string }> {
  const take = await latestTake(scope, conversationId);
  return take?.staff ? { suggest: take.id } : {};
}

/** The chat's latest release was the rollback of a failed staff send (`undo:`), not a person's or the clock's. */
export async function lastReleaseWasRollback(scope: BusinessScope, conversationId: string): Promise<boolean> {
  const [latest] = await scope.tx
    .select({ key: schema.events.idempotencyKey })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.subjectId, conversationId),
        eq(schema.events.type, 'human.released_thread'),
      ),
    )
    .orderBy(desc(schema.events.seq))
    .limit(1);
  return !!latest?.key.startsWith('human.released_thread:undo:');
}

/**
 * The customer messages the chat's return put back on the desk's queue that its intake has not settled
 * since (`turn.returned_to_desk`): the AI's read of one is the return reply, on which staff's promise is
 * saved. The settlement spends it, so a later ordinary message or a skipped one never inherits it.
 */
async function handedBack(scope: BusinessScope, conversationId: string): Promise<string[] | null> {
  const returned = await scope.tx
    .select({ id: schema.events.subjectId, seq: schema.events.seq, payload: schema.events.payload })
    .from(schema.events)
    .innerJoin(
      schema.turns,
      and(
        eq(schema.turns.businessId, schema.events.businessId),
        eq(schema.turns.id, schema.events.subjectId),
      ),
    )
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.type, 'turn.returned_to_desk'),
        eq(schema.turns.conversationId, conversationId),
      ),
    );
  // A failed Send's rollback pickup is no handback: it carries no promise to save.
  const real = returned.filter((row) => !(row.payload as { rollback?: true }).rollback);
  if (!real.length) return null;
  const settled = await scope.tx
    .select({ id: schema.events.subjectId, seq: schema.events.seq })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.type, 'turn.intake_settled'),
        inArray(
          schema.events.subjectId,
          real.map((row) => row.id),
        ),
      ),
    );
  const open = real.filter((row) => !settled.some((s) => s.id === row.id && s.seq > row.seq));
  return open.length ? [...new Set(open.map((row) => row.id))] : null;
}

async function returnedOf(scope: BusinessScope, conversationId: string): Promise<{ returned?: string[] }> {
  const turnIds = await handedBack(scope, conversationId);
  return turnIds ? { returned: turnIds } : {};
}

/** The thread of a party's conversation (the latest, as the gate reads it), when they have one. */
export async function threadHoldOfParty(scope: BusinessScope, partyId: string): Promise<ThreadHold | null> {
  const [row] = await scope.tx
    .select({
      id: conversations.id,
      held: conversations.humanHoldsThread,
      by: conversations.threadHeldBy,
    })
    .from(conversations)
    .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.partyId, partyId)))
    .orderBy(desc(conversations.createdAt), desc(conversations.id))
    .limit(1);
  return row
    ? {
        held: row.held,
        by: (row.by as Actor | null) ?? null,
        ...(row.held ? await suggestOf(scope, row.id) : await returnedOf(scope, row.id)),
      }
    : null;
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
    payload: {
      ...(change.caseFileId ? { caseFileId: change.caseFileId } : {}),
      ...(change.via ? { via: change.via } : {}),
      ...(change.restores ? { restores: change.restores } : {}),
    },
    idempotencyKey: `human.took_thread:${change.idempotencyKey}`,
    ...(change.jobId ? { jobId: change.jobId } : {}),
    ...(change.at ? { occurredAt: change.at } : {}),
  });
  return { changed: true, from: current.by };
}

/** A person releases the thread: the lead agent answers the customer's next turn. */
export function releaseThread(
  scope: BusinessScope,
  change: ThreadHoldCommand,
): Promise<{ changed: boolean; from: Actor | null }> {
  if (!change.by.startsWith('party:')) throw new ThreadHoldError('only a person releases a thread');
  return release(scope, change);
}

/**
 * The customer's wait on a chat a staff message took has run out (`staff-return.ts`): the thread goes
 * back to the AI. The one release a system actor makes; `system:` names the rule that did it.
 */
export function handBackThread(
  scope: BusinessScope,
  change: ThreadHoldCommand,
): Promise<{ changed: boolean; from: Actor | null }> {
  if (!change.by.startsWith('system:')) throw new ThreadHoldError('only a rule hands a thread back');
  return release(scope, change);
}

/**
 * The hold a failed take displaced: the nearest earlier take, with no release between, that still
 * stands. A staff take stands while a send of that person's since it began has not failed.
 */
async function displacedHold(
  scope: BusinessScope,
  conversationId: string,
  events: Array<{ id: string; type: string; actor: string; payload: unknown; recordedAt: Date }>,
): Promise<(typeof events)[number] | null> {
  const byId = new Map(events.map((event) => [event.id, event]));
  for (const event of events.slice(1)) {
    if (event.type !== 'human.took_thread') return null;
    const was = event.payload as { via?: string; restores?: string };
    if (was.via !== 'staff_message') return event;
    const since = (was.restores ? byId.get(was.restores) : event)?.recordedAt ?? event.recordedAt;
    const sends = await scope.tx
      .select({ status: schema.turns.status })
      .from(schema.turns)
      .where(
        and(
          eq(schema.turns.businessId, scope.businessId),
          eq(schema.turns.conversationId, conversationId),
          eq(schema.turns.direction, 'outbound'),
          eq(schema.turns.approver, event.actor),
          gte(schema.turns.createdAt, since),
        ),
      );
    if (sends.some((send) => send.status !== 'failed')) return event;
  }
  return null;
}

/**
 * A staff message's send failed for good: the take it made goes back, so the AI is not left muted
 * after the desk told them nothing was sent. The chat is released, or goes back to the person that
 * send displaced, as the same hold they had (`restores`), so their customer's wait still runs.
 *
 * Correlated with the send's own turn, under the contact lock: nothing happens when the latest take
 * is not this person's, when it was made before this send, or when another message of theirs since
 * that take has not failed (it keeps the chat, and a failure of it undoes the take in its turn).
 */
export async function undoStaffTake(
  scope: BusinessScope,
  input: { conversationId: string; turnId: string; at: Date },
): Promise<{ changed: boolean }> {
  const current = await lockedHold(scope, input.conversationId);
  if (!current.held) return { changed: false };
  const events = await scope.tx
    .select({
      id: schema.events.id,
      type: schema.events.type,
      actor: schema.events.actor,
      payload: schema.events.payload,
      recordedAt: schema.events.recordedAt,
    })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.subjectId, input.conversationId),
        inArray(schema.events.type, ['human.took_thread', 'human.released_thread']),
      ),
    )
    .orderBy(desc(schema.events.seq))
    .limit(12);
  const [latest] = events;
  // Only a take a staff message made goes back with its send: Take over is a person's own choice.
  if (latest?.type !== 'human.took_thread' || (latest.payload as { via?: string }).via !== 'staff_message')
    return { changed: false };
  const sends = await scope.tx
    .select({
      id: schema.turns.id,
      status: schema.turns.status,
      approver: schema.turns.approver,
      createdAt: schema.turns.createdAt,
    })
    .from(schema.turns)
    .where(
      and(
        eq(schema.turns.businessId, scope.businessId),
        eq(schema.turns.conversationId, input.conversationId),
        eq(schema.turns.direction, 'outbound'),
        eq(schema.turns.approver, latest.actor),
      ),
    );
  // A restored take is the original hold: its sends count from when that hold began.
  const restored = (latest.payload as { restores?: string }).restores;
  const since =
    (restored ? events.find((event) => event.id === restored)?.recordedAt : null) ?? latest.recordedAt;
  const failed = sends.find((turn) => turn.id === input.turnId);
  if (!failed || failed.createdAt < since) return { changed: false };
  const stillStands = sends.some(
    (turn) => turn.id !== input.turnId && turn.createdAt >= since && turn.status !== 'failed',
  );
  if (stillStands) return { changed: false };
  const by = latest.actor as Actor;
  const previous = await displacedHold(scope, input.conversationId, events);
  const { changed } = await release(scope, {
    conversationId: input.conversationId,
    by,
    at: input.at,
    idempotencyKey: `undo:${input.turnId}`,
    keepExceptions: true,
  });
  if (previous) {
    const was = previous.payload as { via?: 'staff_message'; restores?: string };
    await takeThread(scope, {
      conversationId: input.conversationId,
      by: previous.actor as Actor,
      at: input.at,
      ...(was.via ? { via: was.via } : {}),
      restores: was.restores ?? previous.id,
      idempotencyKey: `restore:${input.turnId}`,
    });
  }
  return { changed };
}

async function release(
  scope: BusinessScope,
  change: ThreadHoldCommand & { keepExceptions?: boolean },
): Promise<{ changed: boolean; from: Actor | null }> {
  const current = await lockedHold(scope, change.conversationId);
  if (!current.held) return { changed: false, from: null };
  await scope.tx
    .update(conversations)
    .set({ humanHoldsThread: false, threadHeldBy: null })
    .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.id, change.conversationId)));
  // A person clearing the thread has dealt with what it was held for; a rule handing it back has not.
  if (change.by.startsWith('party:') && !change.keepExceptions)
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
        eq(jobContactPartyId, contact!.partyId),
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
