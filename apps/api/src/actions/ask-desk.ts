/**
 * The Ask the desk bar: Ben types a line and the desk answers it or does one of two things. It
 * reads no model; a line is matched by its words, in this order:
 *
 *   a request for a price, discount, refund, payment, message or booking   refused, with where to do it
 *   tidy up / run the watch                                               the watch skill's pass
 *   what is waiting on me                                                 a count of his open cards
 *   anything else                                                         what can be asked
 *
 * The tidy is the watch skill's own pass (`watchStuckWork`): it closes a quoted chat nobody took up in
 * 30 days and clears a held card whose job ended, each recorded as the agent's decision at its level, so
 * Ben's line moves nothing the watch could not move itself.
 */
import type { BusinessContext, Database } from '@handy-os/db';
import { withBusiness } from '@handy-os/db';
import { listOpenExceptions } from '@handy-os/desk';
import { watchStuckWork } from '@handy-os/orchestration';

export type DeskAnswer = { kind: 'answer' | 'done' | 'refused'; text: string };

const NEVER_FROM_HERE =
  /\b(price|quote|discount|refund|pay|payment|payout|charge|invoice|send|message|text|reply|book|accept)\b/i;
const TIDY = /\b(tidy|clean up|clear up|sweep|run the watch)\b/i;
const WAITING = /\b(waiting|waits|need(s)? me|my pile|the pile|queue)\b/i;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export async function askTheDesk(
  db: Database,
  context: BusinessContext,
  text: string,
  now: Date,
): Promise<DeskAnswer> {
  if (TIDY.test(text)) {
    const { closed, cleared } = await watchStuckWork(db, context, { now });
    return closed + cleared === 0
      ? {
          kind: 'done',
          text: 'Nothing to tidy: no quoted chat is 30 days unaccepted and no held card sits on a finished job.',
        }
      : {
          kind: 'done',
          text: `Closed ${plural(closed, 'quiet chat', 'quiet chats')} and cleared ${plural(cleared, 'held card', 'held cards')}.`,
        };
  }
  if (NEVER_FROM_HERE.test(text))
    return {
      kind: 'refused',
      text: 'That is yours to do on the card, not from here. Ask what is waiting, or ask me to tidy up.',
    };
  if (WAITING.test(text)) {
    const open = await withBusiness(db, context, (scope) => listOpenExceptions(scope));
    if (!open.length) return { kind: 'answer', text: 'Nothing is waiting on you.' };
    const byKind = new Map<string, number>();
    for (const card of open) byKind.set(card.kind, (byKind.get(card.kind) ?? 0) + 1);
    const top = [...byKind].sort((a, b) => b[1] - a[1]).slice(0, 3);
    return {
      kind: 'answer',
      text: `${plural(open.length, 'card is', 'cards are')} waiting on you: ${top.map(([kind, n]) => `${n} ${kind.replace(/_/g, ' ')}`).join(', ')}.`,
    };
  }
  return {
    kind: 'answer',
    text: 'I can say what is waiting on you, and tidy up quiet chats and finished holds.',
  };
}
