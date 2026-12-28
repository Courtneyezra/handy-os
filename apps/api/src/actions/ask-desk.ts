/**
 * The Ask the desk bar (the spec on HAO-1798): Ben types a line and the desk answers it from the
 * record, or proposes one of `ASK_ACTIONS` for one named customer. This writes nothing and reads no
 * model; Ben's click on the button's own route commits a proposal. A line is matched in this order:
 *
 *   an instruction naming a price, refund, message, booking, payment or card   refused, on the
 *                                                  instruction part only: a note's own words are not read
 *   take over / hand back / note on <one customer>   a proposal, or the candidates when several match
 *   what is waiting                                 Ben's pile, counted as Today counts it (`pileSize`)
 *   find <name>                                     customers whose name matches
 *   tidy up / what the watch did                    what the watch did today (a read; it runs no pass)
 *   anything else                                   what can be asked
 *
 * A question is answered, never refused for a word it contains.
 */
import {
  API_ROUTES,
  ASK_ACTION_ROUTES,
  pileSize,
  type AskProposal,
  type ExceptionsView,
} from '@handy-os/contracts';
import { schema, withBusiness, type Database } from '@handy-os/db';
import { listOpenExceptions } from '@handy-os/desk';
import { can, type Principal } from '@handy-os/identity';
import { and, desc, eq, gte, ilike, sql } from 'drizzle-orm';
import { exceptionsQueue } from '../views/desk';
import type { ExceptionSource } from '../views/desk';

export type DeskAnswer = {
  kind: 'answer' | 'proposal' | 'refused';
  text: string;
  rows: { label: string; partyId: string }[];
  proposal?: AskProposal;
};

const REFUSED =
  /\b(price|re-?price|quote|discount|refund|pay|payment|payout|charge|invoice|send|message|reply|nudge|text|ring|call|book|move|cancel|assign|offer|approve|decline|close|spam|erase|delete|setting|level|vet)\b/i;
const QUESTION = /\?\s*$|^(what|which|who|where|how|when|find|show|list)\b/i;
const TWO_VERBS = /\b(and|then)\b.*\b(take over|hand back|release|note)\b/i;
const NOTE = /^note (?:on|for) ([^:]+):\s*(.+)$/is;
const TAKE = /^(?:please )?take (?:over )?(?:the )?(.+?)(?: chat| thread| conversation)?$/i;
const RELEASE =
  /^(?:please )?(?:(?:hand back|give back|release)(?: to the desk)? (?:the )?(.+?)|hand (.+?) back)(?: chat| thread| conversation)?$/i;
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
  const note = NOTE.exec(text);
  const instruction = note ? `note on ${note[1]!.trim()}` : text;
  const refused = (what: string): DeskAnswer => ({
    kind: 'refused',
    rows: [],
    text: `${what} is yours to do on its own card, not from here. I can say what is waiting, find a customer, take over a chat, hand it back, or add a note.`,
  });
  if (!QUESTION.test(text) && REFUSED.test(instruction)) {
    if (!/^(take|hand|give|release|please|note)\b/i.test(instruction.trim())) return refused('That');
    if (!TAKE.test(instruction.trim()) && !RELEASE.test(instruction.trim()) && !note) return refused('That');
    // A take over or hand back whose words name a refused act ("take over and refund") is not split here.
    if (
      REFUSED.test(
        instruction.replace(/^(?:please )?(?:take over|take|hand back|give back|release|note on)\b/i, ''),
      )
    )
      return refused('Part of that');
  }
  if (TWO_VERBS.test(instruction))
    return {
      kind: 'answer',
      rows: [],
      text: 'Please ask one thing at a time: I act on one customer per line.',
    };

  const take = TAKE.exec(instruction.trim());
  const release = RELEASE.exec(instruction.trim());
  // A question is answered, never acted on, whichever verb it holds.
  const asking = QUESTION.test(text);
  const verb =
    note && !asking
      ? 'note_customer'
      : release && !asking
        ? 'release_thread'
        : take && !asking
          ? 'take_thread'
          : null;
  if (verb) {
    const name = (note ? note[1] : release ? (release[1] ?? release[2]) : take![1])!.trim();
    const candidates = await customersNamed(db, principal, name);
    if (!candidates.length)
      return { kind: 'answer', rows: [], text: `I could not find a customer called ${name}.` };
    if (candidates.length > 1)
      return {
        kind: 'answer',
        rows: candidates.map((c) => ({ label: c.name, partyId: c.partyId })),
        text: `${candidates.length} customers match ${name}. Say which one.`,
      };
    const [who] = candidates;
    const route = API_ROUTES[ASK_ACTION_ROUTES[verb]];
    if (!route.anyOf.some((capability) => can(principal, capability)))
      return { kind: 'refused', rows: [], text: 'You may not do that.' };
    const rows = [{ label: who!.name, partyId: who!.partyId }];
    if (verb === 'note_customer')
      return {
        kind: 'proposal',
        rows,
        text: `Add this note on ${who!.name}?`,
        proposal: {
          action: verb,
          subjectName: who!.name,
          params: { partyId: who!.partyId },
          body: { text: note![2]!.trim() },
          words: `Add an office-only note to ${who!.name}'s record. Nothing is sent.`,
        },
      };
    if (!who!.conversationId)
      return {
        kind: 'answer',
        rows,
        text: `${who!.name} has no chat to ${verb === 'take_thread' ? 'take over' : 'hand back'}.`,
      };
    // Handing a chat back clears its open escalation cards, and clearing the last one on a job queues
    // that job's invoice. That is an effect outside this bar's boundary, so Ben hands such a chat back
    // from its own thread, where he sees the card first.
    if (verb === 'release_thread' && (await hasOpenEscalation(db, principal, who!.conversationId)))
      return {
        kind: 'answer',
        rows,
        text: `${who!.name}'s chat has a card waiting on you. Hand it back from the chat itself.`,
      };
    return {
      kind: 'proposal',
      rows,
      text:
        verb === 'take_thread'
          ? `Take over ${who!.name}'s chat?`
          : `Hand ${who!.name}'s chat back to the desk?`,
      proposal: {
        action: verb,
        subjectName: who!.name,
        params: { conversationId: who!.conversationId },
        words:
          verb === 'take_thread'
            ? `Take over ${who!.name}'s chat: the desk stops replying until you hand it back. Nothing is sent.`
            : `Hand ${who!.name}'s chat back: the desk answers their next message. Nothing is sent now.`,
      },
    };
  }

  const find = FIND.exec(text.trim());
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
  if (WATCH.test(text)) return watchAnswer(db, principal, now);
  if (WAITING.test(text)) {
    const view: ExceptionsView = await withBusiness(db, principal, (scope) =>
      exceptionsQueue(scope, now, exceptionSources),
    );
    // Today shows what is the desk's: a founder's card is not on Ben's pile.
    const mine = view.items.filter((item) => item.assignee === 'desk');
    const n = pileSize(mine);
    if (!n) return { kind: 'answer', rows: [], text: 'Nothing is waiting on you.' };
    return { kind: 'answer', rows: [], text: `${plural(n, 'customer is', 'customers are')} waiting on you.` };
  }
  return {
    kind: 'answer',
    rows: [],
    text: 'Ask what is waiting, find a customer, take over a chat, hand it back, or add a note.',
  };
}

async function hasOpenEscalation(db: Database, principal: Principal, conversationId: string) {
  const open = await withBusiness(db, principal, (scope) => listOpenExceptions(scope));
  return open.some((card) => card.kind === 'escalation' && card.conversationId === conversationId);
}

async function customersNamed(db: Database, principal: Principal, name: string) {
  return withBusiness(db, principal, async (scope) => {
    const parties = await scope.tx
      .select({ partyId: schema.parties.id, name: schema.parties.displayName })
      .from(schema.parties)
      .where(
        and(
          eq(schema.parties.businessId, scope.businessId),
          ilike(schema.parties.displayName, `%${name.replace(/[%_\\]/g, '\\$&')}%`),
        ),
      )
      .limit(MAX_CANDIDATES + 1);
    const out: { partyId: string; name: string; conversationId: string | null }[] = [];
    for (const party of parties.slice(0, MAX_CANDIDATES)) {
      const [conversation] = await scope.tx
        .select({ id: schema.conversations.id })
        .from(schema.conversations)
        .where(
          and(
            eq(schema.conversations.businessId, scope.businessId),
            eq(schema.conversations.partyId, party.partyId),
          ),
        )
        .orderBy(desc(schema.conversations.createdAt), desc(schema.conversations.id))
        .limit(1);
      out.push({ ...party, conversationId: conversation?.id ?? null });
    }
    return out;
  });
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
