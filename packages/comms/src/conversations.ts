import { randomUUID } from 'node:crypto';
import type { Actor, ConversationControl } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, desc, eq } from 'drizzle-orm';

const { conversations, parties } = schema;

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
  /** Who holds it: the desk's automatic replies, or a person who has taken it over. */
  control: ConversationControl;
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
  return { conversationId, jobId: null, control: 'desk', emailThread: null };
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
 * Hand a conversation to a person, or back to the desk. While a person holds it the outbound gate
 * sends nothing automated to that customer (rulings 115, 152); a person's own send always goes.
 */
export async function setConversationControl(
  scope: BusinessScope,
  change: { conversationId: string; control: ConversationControl; by: Actor },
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
  if (row.control === change.control) return { changed: false };
  await scope.tx.update(conversations).set({ control: change.control }).where(mine);
  await appendEvent(scope, {
    type: 'conversation.control_changed',
    actor: change.by,
    subjectId: change.conversationId,
    payload: { from: row.control, to: change.control },
    idempotencyKey: `conversation.control_changed:${change.conversationId}:${randomUUID()}`,
  });
  return { changed: true };
}
