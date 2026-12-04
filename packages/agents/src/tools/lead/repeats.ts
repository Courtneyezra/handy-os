/**
 * A reply that sounds like the ones before it (the captain, 4 Dec 2026: "make the agents
 * conversational with less repeatition"): it opens as either of our last two replies opened, or it
 * sends a short message again that we have already sent. `send_message` refuses such a reply once in
 * a turn and then lets it go: a style check never holds a reply.
 *
 * Pure: words in, a reason or null out.
 */
import { DEFAULT_FIXED_LINES } from '@handy-os/desk';
import type { LeadMessage } from './types';

/** What the customer is told when code moves the case to ready: the prompt's own line once it is ready. */
export const READY_LINE = "We'll get your price over shortly.";
/** The prompt's answer to how their quote reaches them. */
const QUOTE_LINK_LINE = "It'll come as a link on here once it's priced up.";

/** The longest bubble read as a short message: a stock line, not an explanation. */
export const SHORT_MESSAGE_CHARS = 80;

/** A first word that only acknowledges: a reply that starts with it twice sounds the same, whatever follows. */
const ACKNOWLEDGEMENTS = new Set([
  'ace',
  'alright',
  'brilliant',
  'cheers',
  'cool',
  'fab',
  'fine',
  'good',
  'great',
  'hello',
  'hey',
  'hi',
  'lovely',
  'nice',
  'noted',
  'ok',
  'okay',
  'perfect',
  'right',
  'smashing',
  'sorry',
  'sound',
  'sure',
  'super',
  'thanks',
  'understood',
  'wonderful',
  'yep',
  'yes',
]);
/** The words of an opening that is not an acknowledgement. */
const OPENING_WORDS = 3;

const wordsOf = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/\bthank you\b/g, 'thanks')
    .match(/[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*/gu) ?? [];

const bubblesIn = (text: string): string[] =>
  text
    .split(/\n\s*\n/)
    .map((bubble) => bubble.trim())
    .filter(Boolean);

/** How a reply opens: its one word of acknowledgement, "no worries" and its like, or its first three words. */
export function openingOf(text: string): string {
  const words = wordsOf(bubblesIn(text)[0] ?? '');
  const first = words[0] ?? '';
  if (ACKNOWLEDGEMENTS.has(first)) return first;
  if (first === 'no') return words.slice(0, 2).join(' ');
  return words.slice(0, OPENING_WORDS).join(' ');
}

/**
 * Why this reply repeats ours, or null. `fixed` are sentences that are said word for word whoever
 * writes the reply (the business's approved words, a quote page's own): a bubble that starts with
 * one, or with a fixed line, is no choice of phrasing and is never refused.
 */
export function repeatedPhrasing(
  thread: readonly Pick<LeadMessage, 'from' | 'text'>[],
  text: string,
  fixed: readonly string[],
): string | null {
  const ours = thread.filter((m) => m.from === 'agent' && m.text.trim());
  if (!ours.length) return null;
  const plain = (words: string) => wordsOf(words).join(' ');
  const set = [...Object.values(DEFAULT_FIXED_LINES), READY_LINE, QUOTE_LINK_LINE, ...fixed]
    .map(plain)
    .filter(Boolean);
  const isFixed = (bubble: string) => set.some((line) => `${plain(bubble)} `.startsWith(`${line} `));
  const bubbles = bubblesIn(text);
  const sent = new Set(ours.flatMap((m) => bubblesIn(m.text)).map(plain));
  const again = bubbles.find(
    (bubble) => bubble.length <= SHORT_MESSAGE_CHARS && !isFixed(bubble) && sent.has(plain(bubble)),
  );
  if (again) return `"${again}" is a message you have sent already in this conversation`;
  const opening = openingOf(text);
  if (!opening || isFixed(bubbles[0]!)) return null;
  return ours.slice(-2).some((m) => openingOf(m.text) === opening)
    ? `this reply opens "${opening}", as one of your last two replies did`
    : null;
}
