/**
 * THE CHAT SO FAR, for the call that is starting: what the customer and the desk wrote before the
 * phone rang, so Ben is not on a call blind (HAO-503 H6). Read by the call alert's push, and by the
 * desk card raised as a call starts (`call_thread`), so both show the same lines.
 *
 * Only written messages: a call's own turn is a transcript of a call, not part of the chat. A message
 * that did not go, or whose words were erased, is left out.
 */
import { and, desc, eq, isNull, lte, ne } from 'drizzle-orm';
import { schema, type BusinessScope } from '@handy-os/db';

const { turns } = schema;

/** How many messages the card and the push look back over. */
export const CALL_THREAD_MESSAGES = 8;

export interface ThreadLine {
  from: 'customer' | 'us';
  at: string;
  text: string;
}

/** The newest messages of a conversation up to `until`, oldest first. */
export async function chatSoFar(
  scope: BusinessScope,
  conversationId: string,
  until: Date,
  limit = CALL_THREAD_MESSAGES,
): Promise<ThreadLine[]> {
  const rows = await scope.tx
    .select({
      direction: turns.direction,
      body: turns.body,
      at: turns.occurredAt,
      status: turns.status,
    })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.conversationId, conversationId),
        ne(turns.channel, 'call'),
        ne(turns.body, ''),
        ne(turns.status, 'failed'),
        isNull(turns.redactedAt),
        lte(turns.occurredAt, until),
      ),
    )
    .orderBy(desc(turns.occurredAt), desc(turns.id))
    .limit(limit);
  return rows.reverse().map((row) => ({
    from: row.direction === 'inbound' ? 'customer' : 'us',
    at: row.at.toISOString(),
    text: row.body.trim(),
  }));
}
