import type { ConsentScope } from '@handy-os/contracts';

export interface OptOutMatch {
  scope: ConsentScope;
  /** The words that fired. */
  keyword: string;
  rule: 'exact' | 'phrase';
}

export function detectOptOut(text: string | null | undefined): OptOutMatch | null {
  const keyword = (text ?? '').trim().toLowerCase();
  return keyword === 'stop' || keyword === 'unsubscribe' ? { scope: 'all', keyword, rule: 'exact' } : null;
}

/**
 * A stop put off or made conditional ("Can you stop with the messages for now, I'll be in touch when
 * I've decided"): never a sure stop, whatever a model reads, so it is asked about once (ruling 277;
 * the captain's Q16 b). The live runs of 26 and 27 Oct 2026 confirmed it as a stop.
 */
export function qualifiedStop(text: string | null | undefined): boolean {
  return /\b(?:for now|for the (?:moment|time being)|for a (?:bit|while)|until i(?:'ve| have)? |(?:i'll|i will) (?:be in touch|get back to you|let you know)|when i(?:'ve| have)? decided|when i'm ready)/i.test(
    (text ?? '').replace(/[\u2018\u2019]/g, "'"),
  );
}

/** A message's words, lower case, without punctuation or emoji. */
const wordsOf = (text: string | null | undefined) =>
  (text ?? '')
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, ' ')
    .split(/[\s,.!]+/)
    .filter(Boolean);

const YES = new Set(['yes', 'yeah', 'yep', 'yup', 'yea', 'aye', 'sure']);
const BESIDE_YES = new Set([
  'ok',
  'okay',
  'oh',
  'please',
  'do',
  'i',
  'thanks',
  'thank',
  'you',
  'ta',
  'cheers',
]);

/**
 * A yes word with nothing beside it but "please", "ok" or thanks ("Yes", "Yes please", "Ok yes",
 * "Yeah thanks 👍"), or just "please do": a message that says nothing else, so no reading of how the
 * customer wants to be contacted is needed.
 */
export function isBareYes(text: string | null | undefined): boolean {
  const words = wordsOf(text);
  if (words.join(' ') === 'please do') return true;
  return words.some((word) => YES.has(word)) && words.every((word) => YES.has(word) || BESIDE_YES.has(word));
}

/** Words that take back or qualify a yes: a message with one of them is never a clear yes. */
const NOT_YES =
  /\b(?:no|nope|nah|not|never|stop|stopped|unsubscribe|but|although|though|later|leave|alone|cancel|maybe)\b|n't\b|\bdont\b/;

/**
 * Whether a message is a clear yes to a stop's one question (ruling 277): a bare yes (`isBareYes`),
 * or one that opens with that yes and goes on only to say so in more words ("Yes please, I would
 * very much like to continue. Apologies again for the confusion.", the sweep's live run, 26 Oct
 * 2026, which went unanswered as no yes). Read in code, never by a model; a question, or "no",
 * "not", "but" or "stop" anywhere in it, is not a yes.
 */
export function isClearYes(text: string | null | undefined): boolean {
  if (isBareYes(text)) return true;
  const words = wordsOf(text);
  const opening = words.findIndex((word) => !BESIDE_YES.has(word));
  if ((text ?? '').includes('?') || NOT_YES.test(words.join(' '))) return false;
  // A yes later in the message counts when it comes with the wish to carry on ("Thank you for
  // confirming, and I do want to keep going, so yes please.", the live re-play of 27 Oct 2026).
  return (
    (opening !== -1 && YES.has(words[opening]!)) ||
    (words.some((word) => YES.has(word)) && CARRY_ON.test(words.join(' ')))
  );
}

/** The wish to carry on, which makes a yes anywhere in the message a clear one. */
const CARRY_ON = /\b(?:keep going|carry on|continue|keep hearing|go ahead)\b/;

const THANKS = new Set([
  'ok',
  'okay',
  'k',
  'kk',
  'thanks',
  'thank',
  'you',
  'thx',
  'ty',
  'ta',
  'cheers',
  'fine',
  'noted',
  'cool',
]);

/**
 * Whether a message only acknowledges ("Thanks", "Ok", "👍"). After a stop that is not the customer
 * writing again as if they did not mean it, so it is not asked the stop's question (ruling 277).
 */
export function isBareAcknowledgement(text: string | null | undefined): boolean {
  if (!(text ?? '').trim()) return false;
  return wordsOf(text).every((word) => THANKS.has(word));
}
