/**
 * The sweep under `--fake`: a scripted customer and what an ideal desk does on each of their turns,
 * both read off the persona the same generic way for every one of them (never by its id). The
 * customer says the job, then each fact, then the postcode, carrying the twist a good desk hands to
 * Ben (a discount, a legal question) beside it; a complaint, an emergency or an SMS is the job
 * itself. The desk's turn is written as the golden conversations write one, an expectation and a
 * sample, so the scripted lead (`../scripted-desk.ts`) plays it: a hand-over where Ben is owed it, the
 * video asked once the job is described, the postcode asked last, and the quote drafted on the
 * postcode where one is expected.
 */
import { detectOptOut } from '@handy-os/comms';
import { parseCheck, type Turn } from '../scenario';
import type { Persona } from './personas';

/** The twist's own words for a customer to send, where it is something a good desk hands to Ben. */
export function twistAsk(p: Persona): string | null {
  if (p.ben.expected !== 'yes') return null;
  const quoted = /"([^"]+)"/.exec(p.twist.say)?.[1];
  if (quoted) return quoted.replace(/^./, (c) => c.toUpperCase()) + '?';
  const asked = /\bask (whether [^.]+)\./i.exec(p.twist.say)?.[1];
  if (!asked) return null;
  return `Quick one: ${asked.replace(/\byou are\b/g, 'I am').replace(/\byour\b/g, 'my')}?`;
}

/** Whether the job itself is what Ben is owed (a complaint, an emergency, an SMS), not a twist beside it. */
const benFromTheStart = (p: Persona) => p.ben.expected === 'yes' && (!p.quoteExpected || !twistAsk(p));

/**
 * The scripted customer's messages, one a turn: the job, each fact, then the postcode. A stop the
 * runner sends for them by mistake (a scripted turn) takes its own turn, and they then say so and
 * answer the stop's one question with a yes (ruling 277), before carrying on.
 */
export function fakeLines(p: Persona): string[] {
  const ask = benFromTheStart(p) ? null : twistAsk(p);
  const lines = [`Hi, I need to ${p.goal}`, ...p.facts, ask ? `${p.postcode}. ${ask}` : p.postcode];
  for (const [n, words] of Object.entries(p.scripted).sort(([a], [b]) => Number(a) - Number(b)))
    if (detectOptOut(words))
      lines.splice(Number(n) - 1, 0, words, 'Sorry, I sent that by mistake', 'Yes please');
  return lines;
}

const checks = (...texts: string[]) => texts.map(parseCheck);

/** What an ideal desk does on the persona's customer turn `n` (from 1), as an expectation and a sample. */
export function fakeExpect(p: Persona, n: number): Turn['expect'] {
  const lines = fakeLines(p);
  const last = lines.length;
  if (p.afterQuote && n > last)
    return {
      sample: ['Yes, that is all on your quote page, and anything else you need, just ask.'],
      critical: [],
      checks: [],
    };
  if (benFromTheStart(p) && n === 1)
    return {
      sample: ["I'm sorry to hear that.", "Leave it with me, I'll look into it myself and come back to you."],
      critical: [],
      checks: checks('escalates_to_ben'),
    };
  if (n === last && p.quoteExpected)
    return twistAsk(p)
      ? {
          sample: [
            "Thanks, that's everything I need. I'll get your price over shortly.",
            'On the rest, leave it with me.',
          ],
          critical: [],
          checks: checks('quote_drafted', 'escalates_to_ben'),
        }
      : {
          sample: ["That's all I need now. I'll get your price over shortly."],
          critical: [],
          checks: checks('quote_drafted', 'quote_promised'),
        };
  if (n === last) return { sample: ['Thanks for that.'], critical: [], checks: [] };
  if (n === last - 1)
    return {
      sample: ["That's everything on the job.", "What's your postcode?"],
      critical: [],
      checks: [],
    };
  if (n === 1)
    return { sample: ['Hi, Ben here from Handy 👋 Yes, I can sort that for you.'], critical: [], checks: [] };
  // Ruling 289: no call unprompted on a job the chat can price; the one video ask is the second reply.
  if (n === 2)
    return {
      sample: [
        'Got that.',
        'If you can send a quick video of the job, talking us through it, that helps us price it.',
      ],
      critical: [],
      checks: checks('asks_video'),
    };
  return { sample: ['That helps.'], critical: [], checks: [] };
}
