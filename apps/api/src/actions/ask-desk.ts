/**
 * The Ask the desk bar: Ben types a line and the desk answers it from the record. It writes nothing and
 * reads no model; the captain chose answers only (28 Dec 2026), so a line asking it to act is refused
 * and points to the screen where Ben does that himself. Matched in this order:
 *
 *   an instruction (take over, hand back, note, price, refund, message, book, pay, close a card)  refused
 *   what is waiting                     the open desk-assigned stacks of cards, notes left out
 *   find <name>                         customers whose name matches
 *   tidy up / what the watch did        what the watch did in the last day (a read; it runs no pass)
 *   anything else                       what can be asked
 *
 * A line is a request when it opens with a verb, with or without a closing question mark; a question
 * opens with what, who, which, where, how or when and is answered, never refused for a word it contains.
 */
import { pileSize, type ExceptionsView } from '@handy-os/contracts';
import { schema, withBusiness, type Database } from '@handy-os/db';
import type { Principal } from '@handy-os/identity';
import { and, eq, gte, ilike, inArray, isNull, notExists, sql } from 'drizzle-orm';
import { exceptionsQueue } from '../views/desk';
import { NOT_CUSTOMER_ROLES } from '../views/email-log';
import type { ExceptionSource } from '../views/desk';

export type DeskAnswer = {
  kind: 'answer' | 'refused';
  text: string;
  rows: { label: string; partyId: string }[];
};

const DOES_SOMETHING =
  /^(?:please |can you |could you |would you )?(take|hand|give|release|note|price|re-?price|quote|discount|refund|pay|charge|invoice|send|reply|message|nudge|text|ring|call|book|move|cancel|assign|approve|decline|close|mark|erase|delete|change|set|vet)\b/i;
const HANDS_ON_A_CHAT =
  /^(?:please |can you |could you |would you )?(take over|hand\b.*\bback|release|note)\b/i;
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
  if (DOES_SOMETHING.test(line))
    return {
      kind: 'refused',
      rows: [],
      text: HANDS_ON_A_CHAT.test(line)
        ? 'Taking over, handing back and notes are done from the customer’s chat or record, not from here.'
        : 'That is yours to do on its own card, not from here.',
    };

  const find = FIND.exec(line);
  if (find) {
    const found = await customersNamed(db, principal, find[1]!.trim());
    const candidates = found.slice(0, MAX_CANDIDATES);
    const more = found.length > MAX_CANDIDATES;
    return {
      kind: 'answer',
      rows: candidates.map((c) => ({ label: c.name, partyId: c.partyId })),
      text: candidates.length
        ? more
          ? `More than ${MAX_CANDIDATES} customers match ${find[1]!.trim()}; these are the first ${MAX_CANDIDATES} by name.`
          : `${plural(candidates.length, 'customer matches', 'customers match')} ${find[1]!.trim()}.`
        : `I could not find a customer called ${find[1]!.trim()}.`,
    };
  }
  if (WATCH.test(line)) return watchAnswer(db, principal, now);
  if (WAITING.test(line)) {
    const view: ExceptionsView = await withBusiness(db, principal, (scope) =>
      exceptionsQueue(scope, now, exceptionSources),
    );
    // Stacks, not customers: a stack can belong to a handyman's chat or a job with no customer named.
    const n = pileSize(view.items.filter((item) => item.assignee === 'desk'));
    if (!n) return { kind: 'answer', rows: [], text: 'No desk card is open.' };
    return {
      kind: 'answer',
      rows: [],
      text: `${plural(n, 'stack of desk cards is', 'stacks of desk cards are')} open.`,
    };
  }
  return { kind: 'answer', rows: [], text: 'Ask what is waiting, find a customer, or what the watch did.' };
}

/** Customers by name: a person with a chat who holds no staff or handyman role. */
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
          notExists(
            scope.tx
              .select({ one: sql`1` })
              .from(schema.roleAssignments)
              .where(
                and(
                  eq(schema.roleAssignments.businessId, schema.parties.businessId),
                  eq(schema.roleAssignments.partyId, schema.parties.id),
                  isNull(schema.roleAssignments.revokedAt),
                  inArray(schema.roleAssignments.role, [...NOT_CUSTOMER_ROLES]),
                ),
              ),
          ),
        ),
      )
      .orderBy(schema.parties.displayName, schema.parties.id)
      .limit(MAX_CANDIDATES + 1),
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
