/**
 * The Ask the desk bar: Ben types a line and the desk answers it from the record. It writes nothing and
 * reads no model; the captain chose answers only (28 Dec 2026), so a line asking it to act is refused
 * and points to the screen where Ben does that himself. Matched in this order:
 *
 *   an instruction (take over, hand back, note, price, refund, message, book, pay, close a card)  refused
 *   what is waiting                     the customers with desk cards open, from the queue Today reads
 *   find <name>                         customers whose name matches
 *   tidy up / what the watch did        what the watch did in the last day (a read; it runs no pass)
 *   anything else                       what can be asked
 *
 * A question is answered, never refused for a word it contains.
 */
import { pileSize, type ExceptionsView } from '@handy-os/contracts';
import { schema, withBusiness, type Database } from '@handy-os/db';
import type { Principal } from '@handy-os/identity';
import { and, eq, gte, ilike, sql } from 'drizzle-orm';
import { exceptionsQueue } from '../views/desk';
import type { ExceptionSource } from '../views/desk';

export type DeskAnswer = {
  kind: 'answer' | 'refused';
  text: string;
  rows: { label: string; partyId: string }[];
};

const QUESTION = /\?\s*$|^(what|which|who|where|how|when|find|show|list)\b/i;
const DOES_SOMETHING =
  /^(?:please |can you |could you )?(take|hand|give|release|note|price|re-?price|quote|discount|refund|pay|charge|invoice|send|reply|message|nudge|text|ring|call|book|move|cancel|assign|approve|decline|close|mark|erase|delete|change|set|vet)\b/i;
const HANDS_ON_A_CHAT = /^(?:please |can you |could you )?(take|hand|give|release|note)\b/i;
const WAITING = /\b(waiting|waits|need(?:s)? me|my pile|the pile)\b/i;
const WATCH = /\b(tidy|watch)\b/i;
const FIND = /^find (.+?)\??$/i;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const MAX_CANDIDATES = 5;

export async function askTheDesk(
  db: Database,
  principal: Principal,
  text: string,
  now: Date,
  exceptionSources: readonly ExceptionSource[] = [],
): Promise<DeskAnswer> {
  const line = text.trim();
  if (!QUESTION.test(line) && DOES_SOMETHING.test(line))
    return {
      kind: 'refused',
      rows: [],
      text: HANDS_ON_A_CHAT.test(line)
        ? 'Taking over, handing back and notes are done from the customer’s chat or record, not from here.'
        : 'That is yours to do on its own card, not from here.',
    };

  const find = FIND.exec(line);
  if (find) {
    const candidates = await customersNamed(db, principal, find[1]!.trim());
    return {
      kind: 'answer',
      rows: candidates.map((c) => ({ label: c.name, partyId: c.partyId })),
      text: candidates.length
        ? `${plural(candidates.length, 'customer matches', 'customers match')} ${find[1]!.trim()}.`
        : `I could not find a customer called ${find[1]!.trim()}.`,
    };
  }
  if (WATCH.test(line)) return watchAnswer(db, principal, now);
  if (WAITING.test(line)) {
    const view: ExceptionsView = await withBusiness(db, principal, (scope) =>
      exceptionsQueue(scope, now, exceptionSources),
    );
    // The open cards assigned to the desk, grouped by customer: not Today's put-aside count.
    const n = pileSize(view.items.filter((item) => item.assignee === 'desk'));
    if (!n) return { kind: 'answer', rows: [], text: 'No customer has a desk card open.' };
    return {
      kind: 'answer',
      rows: [],
      text: `${plural(n, 'customer has', 'customers have')} desk cards open.`,
    };
  }
  return { kind: 'answer', rows: [], text: 'Ask what is waiting, find a customer, or what the watch did.' };
}

/** Customers by name: a person with a chat is a customer, so staff records are not offered. */
async function customersNamed(db: Database, principal: Principal, name: string) {
  return withBusiness(db, principal, (scope) =>
    scope.tx
      .selectDistinct({ partyId: schema.parties.id, name: schema.parties.displayName })
      .from(schema.parties)
      .innerJoin(
        schema.conversations,
        and(
          eq(schema.conversations.businessId, schema.parties.businessId),
          eq(schema.conversations.partyId, schema.parties.id),
        ),
      )
      .where(
        and(
          eq(schema.parties.businessId, scope.businessId),
          ilike(schema.parties.displayName, `%${name.replace(/[%_\\]/g, '\\$&')}%`),
        ),
      )
      .limit(MAX_CANDIDATES),
  );
}

/** What the watch skill did in the last day, from the decision record. A read: it runs no pass. */
async function watchAnswer(db: Database, principal: Principal, now: Date): Promise<DeskAnswer> {
  const since = new Date(now.getTime() - 24 * 3_600_000);
  const rows = await withBusiness(db, principal, (scope) =>
    scope.tx
      .select({ tool: sql<string>`${schema.events.payload}->>'tool'`, n: sql<number>`count(*)::int` })
      .from(schema.events)
      .where(
        and(
          eq(schema.events.businessId, scope.businessId),
          eq(schema.events.type, 'agent.decided'),
          sql`${schema.events.payload}->>'skill' = 'watch'`,
          gte(schema.events.occurredAt, since),
        ),
      )
      .groupBy(sql`${schema.events.payload}->>'tool'`),
  );
  const count = (tool: string) => rows.find((row) => row.tool === tool)?.n ?? 0;
  const closed = count('close_quiet_chat');
  const cleared = count('clear_moot_hold');
  return {
    kind: 'answer',
    rows: [],
    text:
      closed + cleared === 0
        ? 'The watch has closed no chat and cleared no card in the last day.'
        : `In the last day the watch closed ${plural(closed, 'quiet chat', 'quiet chats')} and cleared ${plural(cleared, 'held card', 'held cards')}.`,
  };
}
