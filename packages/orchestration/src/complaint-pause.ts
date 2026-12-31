/**
 * A chat held for a complaint is quiet until Ben acts: while a complaint card is open on a chat, the
 * desk sends it nothing (the gate refuses an automated reply while a person is in control), and when the
 * card closes the chat goes back to the desk. Only a pause this sweep made is ever lifted: a chat Ben or a
 * handyman took over by hand stays theirs.
 */
import { conversationControl, setConversationControl } from '@handy-os/comms';
import { isNoteItem } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq, isNull } from 'drizzle-orm';
import { COMMITMENTS_ACTOR } from './commitments';

const { conversations, exceptions } = schema;

type CardRow = typeof exceptions.$inferSelect;

/** The chat a complaint card is about: its own, or the one on its job. */
export async function chatOf(scope: BusinessScope, card: CardRow): Promise<string | null> {
  if (card.conversationId) return card.conversationId;
  if (!card.jobId) return null;
  const [chat] = await scope.tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.jobId, card.jobId)));
  return chat?.id ?? null;
}

export async function openComplaintChats(scope: BusinessScope): Promise<Set<string>> {
  const open = await scope.tx
    .select()
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.kind, 'complaint'),
        isNull(exceptions.resolvedAt),
      ),
    );
  const chats = new Set<string>();
  for (const card of open) {
    if (
      isNoteItem({
        kind: card.kind,
        reason: card.reason,
        recovery: (card.context as { recovery?: unknown }).recovery,
        turnId: (card.context as { turnId?: unknown }).turnId,
      })
    )
      continue;
    const chat = await chatOf(scope, card);
    if (chat) chats.add(chat);
  }
  return chats;
}

/** Pause every chat a complaint is open on, and give back the chats whose complaint has closed. */
export async function syncComplaintPauses(
  scope: BusinessScope,
  at: Date,
): Promise<{ paused: number; released: number }> {
  const result = { paused: 0, released: 0 };
  const held = await openComplaintChats(scope);
  for (const chatId of [...held].sort()) {
    const { control } = await conversationControl(scope, chatId);
    if (control !== 'desk') continue;
    await setConversationControl(scope, {
      conversationId: chatId,
      control: 'human',
      by: COMMITMENTS_ACTOR,
      at,
    });
    result.paused += 1;
  }
  const paused = await scope.tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.control, 'human')));
  for (const { id } of paused) {
    if (held.has(id)) continue;
    const { by, humanHoldsThread } = await conversationControl(scope, id);
    if (by !== COMMITMENTS_ACTOR || humanHoldsThread) continue;
    await setConversationControl(scope, { conversationId: id, control: 'desk', by: COMMITMENTS_ACTOR, at });
    result.released += 1;
  }
  return result;
}

/** Whether a chat is quiet for an open complaint. */
export async function chatPausedForComplaint(scope: BusinessScope, chatId: string): Promise<boolean> {
  return (await openComplaintChats(scope)).has(chatId);
}
