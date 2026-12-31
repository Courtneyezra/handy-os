/**
 * A reply that sounds like the ones before it (the captain, 4 Dec 2026: "make the agents
 * conversational with less repeatition"): it opens as either of our last two replies opened, or it
 * sends a short message again that we have already sent. `send_message` refuses such a reply once in
 * a turn and then lets it go: a style check never holds a reply.
 *
 * Pure: words in, a reason or null out.
 */
import { DEFAULT_FIXED_LINES, sentencesOf, writtenWords } from '@handy-os/desk';
import { QUOTE_MESSAGE_SIGN_OFF, quoteLinkLine } from '../../quote-message';
import type { LeadMessage } from './types';

/** What the customer is told when code moves the case to ready: the prompt's own line once it is ready. */
export const READY_LINE = "We'll get your price over shortly.";
/** The prompt's answer to how their quote reaches them. */
const QUOTE_LINK_LINE = "It'll come as a link on here once it's priced up.";
/** What the prompt and the guards have the lead say word for word, so they can never be asked for afresh. */
const REQUIRED_LINES = [
  "We don't have that detail to hand.",
  "We don't want to tell you wrong on that one",
  'We can check for a sooner option',
];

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

/**
 * The message that took her quote to her, by the framework every one is written to (its link line and
 * its sign-off): the record keeps it as the desk's, but it is the quote's own words, never a reply.
 */
function isQuoteMessage(text: string): boolean {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.at(-1) === QUOTE_MESSAGE_SIGN_OFF && lines.some((line) => line.startsWith(quoteLinkLine('')));
}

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
 * Why this reply repeats ours, or null. `fixed` are words said as written whoever writes the reply
 * (the business's approved words, a quote page's own). A bubble that starts with them, with any one
 * sentence of them (an approved entry may be quoted a sentence at a time) or with a fixed line is no
 * choice of phrasing and is never refused.
 */
export function repeatedPhrasing(
  thread: readonly Pick<LeadMessage, 'from' | 'text'>[],
  text: string,
  fixed: readonly string[],
): string | null {
  const ours = thread.filter((m) => m.from === 'agent' && m.text.trim());
  if (!ours.length) return null;
  const plain = (words: string) => wordsOf(words).join(' ');
  const set = [
    ...Object.values(DEFAULT_FIXED_LINES),
    READY_LINE,
    QUOTE_LINK_LINE,
    ...REQUIRED_LINES,
    ...fixed,
  ]
    .flatMap((words) => [
      plain(words),
      // A one-word sentence ("Yes.") opens anybody's reply, so it exempts nothing on its own.
      ...sentencesOf(words)
        .map(plain)
        .filter((sentence) => sentence.includes(' ')),
    ])
    .filter(Boolean);
  const isFixed = (bubble: string) => set.some((line) => `${plain(bubble)} `.startsWith(`${line} `));
  const bubbles = bubblesIn(text);
  // The record keeps a sent reply's bubbles on single line breaks, so each line of ours is a message
  // sent (a live run of scenario 204, 6 Dec 2026: the quote link sent again as a bubble of its own).
  // Ben's "Thanks / Ben" sign-off is no message: its "Thanks" is not ours to avoid (golden scenario
  // 151, where a later "Thanks." was refused as sent already).
  const sent = new Set(
    ours
      .flatMap((m) => bubblesIn(m.text).map(writtenWords).filter(Boolean))
      .flatMap((bubble) => [bubble, ...bubble.split('\n')])
      .map(plain),
  );
  const again = bubbles.find(
    (bubble) => bubble.length <= SHORT_MESSAGE_CHARS && !isFixed(bubble) && sent.has(plain(bubble)),
  );
  if (again) return `"${again}" is a message you have sent already in this conversation`;
  const opening = openingOf(text);
  if (!opening || isFixed(bubbles[0]!)) return null;
  // Our last two replies are the last two written as replies: a quote message between them opens with
  // its greeting whoever asked (a live run of scenario 220, 6 Dec 2026, opened "Yes" twice across one).
  const replies = ours.filter((m) => !isQuoteMessage(m.text));
  return replies.slice(-2).some((m) => openingOf(m.text) === opening)
    ? `this reply opens "${opening}", as one of your last two replies did`
    : null;
}

/** The fewest words a sentence of an approved entry needs to count as that entry said: shorter ones are everyday words. */
const ONCE_MIN_WORDS = 4;
const RE_NO_DETAIL = /we don['’]t have that detail to hand/i;

/**
 * Why this reply says again what the chat has been told once, or null (K5, the desk design audit,
 * HAO-952 part 6): an approved answer is volunteered once per chat and the no-detail line goes once
 * per chat. `cited` are the words of the entries the reply cites. Judged on what we sent, so a
 * customer's own question never makes it the first time.
 */
export function saidOnceAlready(
  thread: readonly Pick<LeadMessage, 'from' | 'text'>[],
  text: string,
  cited: readonly string[],
): string | null {
  const ours = thread
    .filter((m) => m.from === 'agent' && !isQuoteMessage(m.text))
    .map((m) => ` ${wordsOf(m.text).join(' ')} `);
  if (!ours.length) return null;
  const reply = ` ${wordsOf(text).join(' ')} `;
  for (const words of cited) {
    const again = sentencesOf(words).find((sentence) => {
      const plain = wordsOf(sentence);
      const joined = ` ${plain.join(' ')} `;
      return (
        plain.length >= ONCE_MIN_WORDS && reply.includes(joined) && ours.some((said) => said.includes(joined))
      );
    });
    if (again)
      return `"${again}" is an approved answer the customer has been given already in this conversation, and one goes once: leave it out and say only what is new, or, when nothing is, one short sentence pointing back to it (for example "as we said above")`;
  }
  if (RE_NO_DETAIL.test(text) && thread.some((m) => m.from === 'agent' && RE_NO_DETAIL.test(m.text)))
    return 'the "We don\'t have that detail to hand" line has gone in this conversation already and goes once: do not say it again, in a few words of your own say this is not something you can say for sure on here; flag_human with fact_not_approved still puts the question on Ben\'s list';
  return null;
}
