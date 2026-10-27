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

const CONSENT_WORDS = new Set(
  'yes yeah yep yup sure aye ok okay please do i you we us thanks thank ta cheers for confirming and so want to would like very much keep going carry on continue hearing from go ahead sorry apologies again the confusion that was a mistake my phone meant it is fine'.split(
    ' ',
  ),
);

export function isClearYes(text: string | null | undefined): boolean {
  const words = wordsOf(text);
  if ((text ?? '').includes('?') || !words.every((word) => CONSENT_WORDS.has(word))) return false;
  const opening = words.findIndex((word) => !BESIDE_YES.has(word));
  return (
    words.join(' ') === 'please do' ||
    (opening !== -1 && YES.has(words[opening]!)) ||
    CARRY_ON.test(words.join(' '))
  );
}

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
