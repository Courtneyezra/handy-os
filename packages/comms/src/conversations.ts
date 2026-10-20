import { randomUUID } from 'node:crypto';
import type { Actor, ConversationControl } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, desc, eq } from 'drizzle-orm';

const { conversations, events, parties } = schema;

/** The thread an email conversation is on, so a reply stays on it. */
export interface EmailThread {
  subject: string | null;
  /** The Message-ID of the last email received. */
  messageId: string | null;
  references: string[];
}

export interface Conversation {
  conversationId: string;
  jobId: string | null;
  /** The automatic desk, the assigned handyman, or Ben's explicit takeover. */
  control: ConversationControl;
  /** A person holds the thread and the lead agent is muted (@handy-os/desk `takeThread`). */
  humanHoldsThread: boolean;
  emailThread: EmailThread | null;
}

function emailThreadOf(channelState: unknown): EmailThread | null {
  const email = (channelState as { email?: Partial<EmailThread> } | null)?.email;
  if (!email || typeof email !== 'object') return null;
  return {
    subject: typeof email.subject === 'string' ? email.subject : null,
    messageId: typeof email.messageId === 'string' ? email.messageId : null,
    references: Array.isArray(email.references) ? email.references.filter((r) => typeof r === 'string') : [],
  };
}

/** The party's conversation, the latest when there are several; null when they have none yet. */
export async function conversationOf(scope: BusinessScope, partyId: string): Promise<Conversation | null> {
  const [row] = await scope.tx
    .select({
      conversationId: conversations.id,
      jobId: conversations.jobId,
      control: conversations.control,
      humanHoldsThread: conversations.humanHoldsThread,
      channelState: conversations.channelState,
    })
    .from(conversations)
    .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.partyId, partyId)))
    .orderBy(desc(conversations.createdAt), desc(conversations.id))
    .limit(1);
  if (!row) return null;
  const { channelState, ...conversation } = row;
  return { ...conversation, emailThread: emailThreadOf(channelState) };
}

/**
 * The party's conversation, opened if they have none: one case file per person across channels.
 * The party's row is locked first, so two turns arriving at once open one conversation, not two.
 */
export async function ensureConversation(
  scope: BusinessScope,
  partyId: string,
  by: Actor,
): Promise<Conversation> {
  const [party] = await scope.tx
    .select({ id: parties.id })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)))
    .for('update');
  if (!party) throw new Error(`no party ${partyId} in this business`);
  const existing = await conversationOf(scope, partyId);
  if (existing) return existing;
  const conversationId = randomUUID();
  await scope.tx.insert(conversations).values({ id: conversationId, businessId: scope.businessId, partyId });
  await appendEvent(scope, {
    type: 'conversation.opened',
    actor: by,
    subjectId: conversationId,
    payload: { partyId },
    idempotencyKey: `conversation.opened:${conversationId}`,
    partyId,
  });
  return { conversationId, jobId: null, control: 'desk', humanHoldsThread: false, emailThread: null };
}

/** Keep the thread an email arrived on, so the reply stays on it. `eventKey` is the turn it came with. */
export async function noteEmailThread(
  scope: BusinessScope,
  note: { conversationId: string; thread: EmailThread; by: Actor; eventKey: string },
): Promise<void> {
  const [row] = await scope.tx
    .select({ channelState: conversations.channelState })
    .from(conversations)
    .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.id, note.conversationId)));
  await scope.tx
    .update(conversations)
    .set({ channelState: { ...((row?.channelState as object | null) ?? {}), email: note.thread } })
    .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.id, note.conversationId)));
  await appendEvent(scope, {
    type: 'conversation.channel_state_changed',
    actor: note.by,
    subjectId: note.conversationId,
    payload: { channel: 'email' },
    idempotencyKey: `conversation.channel_state_changed:${note.eventKey}`,
    channel: 'email',
  });
}

/**
 * Hand contact to the assigned handyman, Ben, or back to the desk. Assigned contact permits the
 * deterministic quote/booking notices; Ben's takeover also pauses those (rulings 115, 152).
 */
export async function setConversationControl(
  scope: BusinessScope,
  change: { conversationId: string; control: ConversationControl; by: Actor; at?: Date; jobId?: string },
): Promise<{ changed: boolean }> {
  const mine = and(
    eq(conversations.businessId, scope.businessId),
    eq(conversations.id, change.conversationId),
  );
  const [row] = await scope.tx
    .select({ control: conversations.control })
    .from(conversations)
    .where(mine)
    .for('update');
  if (!row) throw new Error(`no conversation ${change.conversationId} in this business`);
  if (row.control === change.control && !change.jobId) return { changed: false };
  await scope.tx.update(conversations).set({ control: change.control }).where(mine);
  await appendEvent(scope, {
    type: 'conversation.control_changed',
    actor: change.by,
    subjectId: change.conversationId,
    payload: { from: row.control, to: change.control },
    idempotencyKey: `conversation.control_changed:${change.conversationId}:${randomUUID()}`,
    ...(change.at ? { occurredAt: change.at } : {}),
    ...(change.jobId ? { jobId: change.jobId } : {}),
  });
  return { changed: true };
}

/**
 * Who holds a conversation, and when a person took it. `by` and `since` are the latest change of
 * control on the event record: null for a conversation nobody has ever taken over.
 */
export async function conversationControl(
  scope: BusinessScope,
  conversationId: string,
): Promise<{
  control: ConversationControl;
  humanHoldsThread: boolean;
  by: Actor | null;
  since: Date | null;
  revision: string;
}> {
  const [row] = await scope.tx
    .select({ control: conversations.control, humanHoldsThread: conversations.humanHoldsThread })
    .from(conversations)
    .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.id, conversationId)));
  if (!row) throw new Error(`no conversation ${conversationId} in this business`);
  const [changed] = await scope.tx
    .select({ actor: events.actor, occurredAt: events.occurredAt, id: events.id })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectTable, 'conversations'),
        eq(events.subjectId, conversationId),
        eq(events.type, 'conversation.control_changed'),
      ),
    )
    .orderBy(desc(events.seq))
    .limit(1);
  return {
    control: row.control,
    humanHoldsThread: row.humanHoldsThread,
    by: (changed?.actor as Actor | undefined) ?? null,
    since: changed?.occurredAt ?? null,
    revision: changed?.id ?? 'contact.initial',
  };
}

/**
 * Tie a conversation to the job it is about: every later turn's event then names the job. A person
 * has one conversation and it is on one job at a time, so an enquiry after a finished job moves it
 * to the new one; a conversation already on the job is left alone and nothing is recorded.
 */
export async function linkConversationJob(
  scope: BusinessScope,
  link: { conversationId: string; jobId: string; by: Actor },
): Promise<{ linked: boolean }> {
  const mine = and(eq(conversations.businessId, scope.businessId), eq(conversations.id, link.conversationId));
  const [row] = await scope.tx
    .select({ jobId: conversations.jobId })
    .from(conversations)
    .where(mine)
    .for('update');
  if (!row) throw new Error(`no conversation ${link.conversationId} in this business`);
  if (row.jobId === link.jobId) return { linked: false };
  await scope.tx.update(conversations).set({ jobId: link.jobId }).where(mine);
  await appendEvent(scope, {
    type: 'conversation.job_linked',
    actor: link.by,
    subjectId: link.conversationId,
    payload: { jobId: link.jobId },
    idempotencyKey: `conversation.job_linked:${link.conversationId}:${link.jobId}`,
    jobId: link.jobId,
  });
  return { linked: true };
}
