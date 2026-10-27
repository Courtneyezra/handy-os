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
  return (
    opening !== -1 &&
    YES.has(words[opening]!) &&
    !(text ?? '').includes('?') &&
    !NOT_YES.test(words.join(' '))
  );
}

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
