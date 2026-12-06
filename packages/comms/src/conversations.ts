import { randomBytes, randomUUID } from 'node:crypto';
import type { Actor, ConversationControl } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, desc, eq, sql } from 'drizzle-orm';
import { senderIdentityFor } from './sender-identities';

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
  // Merged in the statement, not read and written back: the reply key beside it is never lost to a
  // turn that read the state before the key was made.
  await scope.tx
    .update(conversations)
    .set({
      channelState: sql`${conversations.channelState} || jsonb_build_object('email', ${JSON.stringify(note.thread)}::jsonb)`,
    })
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
 * A reply key: eight of these, a 40-bit secret. Lower case, so the lower-casing every address gets on
 * arrival (`parseEmail`) leaves it whole; no i, l, o or u, so one read off a text and typed is not
 * misread.
 */
const REPLY_KEY_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
const REPLY_KEY = /^[0-9a-hjkmnp-tv-z]{8}$/;

/**
 * The desk's own email address for this conversation: the business's mailbox with the
 * conversation's reply key after a plus, `hello+k3f8q2rm@example.invalid`. What arrives there is
 * filed on this conversation whichever mailbox it comes from (`receiveEmail`), so a customer who
 * texts can email the photos a text cannot carry. The key is made the first time it is asked for
 * and kept. Null when the business has no mailbox.
 */
export async function deskEmailFor(
  scope: BusinessScope,
  conversation: { conversationId: string; by: Actor },
): Promise<string | null> {
  const own = await senderIdentityFor(scope, 'email');
  if (!own) return null;
  const mine = and(
    eq(conversations.businessId, scope.businessId),
    eq(conversations.id, conversation.conversationId),
  );
  const held = async () => {
    const [row] = await scope.tx
      .select({ key: sql<string | null>`${conversations.channelState}->>'replyKey'` })
      .from(conversations)
      .where(mine);
    if (!row) throw new Error(`no conversation ${conversation.conversationId} in this business`);
    return row.key;
  };
  let key = await held();
  if (!key) {
    const made = Array.from(randomBytes(8), (byte) => REPLY_KEY_ALPHABET[byte & 31]).join('');
    // Only where no key is held yet: a turn that made one first, and committed, keeps its key.
    const [issued] = await scope.tx
      .update(conversations)
      .set({
        channelState: sql`${conversations.channelState} || jsonb_build_object('replyKey', ${made}::text)`,
      })
      .where(and(mine, sql`${conversations.channelState}->>'replyKey' is null`))
      .returning({ id: conversations.id });
    if (issued)
      await appendEvent(scope, {
        type: 'conversation.channel_state_changed',
        actor: conversation.by,
        subjectId: conversation.conversationId,
        payload: { channel: 'email' },
        idempotencyKey: `conversation.channel_state_changed:reply_key:${conversation.conversationId}`,
        channel: 'email',
      });
    key = issued ? made : await held();
  }
  const at = own.address.lastIndexOf('@');
  return `${own.address.slice(0, at)}+${key}${own.address.slice(at)}`;
}

/**
 * Whether a recipient is the business's mailbox, and the reply key it carries: `''` for the plain
 * mailbox or a tag that is no key, the key for `local+key@domain`, null for any other mailbox.
 */
export function deskMailboxKey(own: string, recipient: string | null | undefined): string | null {
  if (!recipient) return null;
  if (recipient === own) return '';
  const at = own.lastIndexOf('@');
  const local = `${own.slice(0, at)}+`;
  const domain = own.slice(at);
  if (!recipient.startsWith(local) || !recipient.endsWith(domain)) return null;
  const tag = recipient.slice(local.length, recipient.length - domain.length);
  return REPLY_KEY.test(tag) ? tag : '';
}

/** The conversation a reply key was made for, with its party; null for a key no conversation holds. */
export async function conversationOfReplyKey(
  scope: BusinessScope,
  key: string,
): Promise<{ conversationId: string; partyId: string } | null> {
  if (!REPLY_KEY.test(key)) return null;
  const [row] = await scope.tx
    .select({ conversationId: conversations.id, partyId: conversations.partyId })
    .from(conversations)
    .where(
      and(
        eq(conversations.businessId, scope.businessId),
        sql`${conversations.channelState}->>'replyKey' = ${key}`,
      ),
    )
    .limit(1);
  return row ?? null;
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
