/**
 * Whose place the job is at: the customer's own home, a property they let, one they manage for
 * someone else, or their business's premises. This is the one rule for it. The customer picture's
 * property fact, the said context signals the reading is made from, and the postcode ask's question
 * of whether to invite it all read whose place it is through here, so they cannot disagree.
 *
 * What the customer meant is the extraction model's to read: it understands "my bungalow", "at
 * mine" and "I've moved into a new house" as their own home without a list of phrases. Code checks
 * only what code can check:
 *
 *   their words   the quote is the customer's own words, verbatim, in the message it cites (on a
 *                 call, a line the customer or caller spoke)
 *   short         a phrase, at most `CONTEXT_QUOTE_MAX` characters
 *   no person     the quote says nothing about the person (`protectedDetailIn` and the words a
 *                 classification must never rest on)
 *   not a bare yes   a bare "yes" says nothing on its own: it counts only as agreement with what
 *                 Ben had just put to them on a call (the picture's agreed suggestion)
 *
 * Whether a nearby "not" turns a statement into a denial stays with the picture's review, which
 * applies to every dimension alike.
 */
import { CONTEXT_QUOTE_MAX, type ContextProperty, type SaidContextSignalKind } from '@handy-os/contracts';
import { protectedDetailIn } from '@handy-os/domain';
import type { CaseFile } from './case-file';
import { customerPictureWords } from './customer-picture';

/** The said signals that say whose place the job is at, and the places each can mean. */
export const WHOSE_PLACE_SIGNALS: Readonly<
  Partial<Record<SaidContextSignalKind, readonly Exclude<ContextProperty, 'unknown'>[]>>
> = {
  says_own_home: ['own_home'],
  says_lets_property: ['landlord'],
  says_manages_for_others: ['managing_agent'],
  says_business_premises: ['business_premises'],
  says_tenant_will_give_access: ['landlord', 'managing_agent'],
};

/** Whether a said signal kind is one that says whose place the job is at. */
export const isWhosePlaceSignal = (kind: string): boolean => kind in WHOSE_PLACE_SIGNALS;

const plain = (text: string) =>
  text
    .normalize('NFKC')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/** Words a classification of a person must never rest on, beside `protectedDetailIn`. */
const AboutThePerson =
  /\b(?:wealthy|affluent|poor|income|accent|postcode|nationality|gender|woman|female|male|ethnicity)\b/i;

/** The quote says something about the person, never kept as evidence of anything. */
export const quoteAboutThePerson = (quote: string): boolean =>
  !!protectedDetailIn(quote) || AboutThePerson.test(quote);

const BareYes = /^(?:yes(?: please)?|yes,? that['’]s right|that['’]s right|agreed|correct|exactly)[.!]?$/i;

/** A quote that is only a yes: it says nothing on its own. */
export const isBareYes = (quote: string): boolean => BareYes.test(quote.trim());

/**
 * Why a quote cannot stand as the customer saying whose place the job is at, or null when it can.
 * The meaning is the model's reading; this checks that the words are theirs and fit to keep.
 */
export function whosePlaceQuoteRefusal(file: CaseFile, turnId: string, quote: string): string | null {
  const words = quote.replace(/\s+/g, ' ').trim();
  if (!words || words.length > CONTEXT_QUOTE_MAX)
    return `a quote is a phrase of at most ${CONTEXT_QUOTE_MAX} characters`;
  if (!customerPictureWords(file, turnId).some((said) => plain(said).includes(plain(words))))
    return "the quote is not the customer's words in the message it cites";
  if (quoteAboutThePerson(words)) return 'the quote says something about the person, never kept';
  return null;
}

/**
 * Whether the case already says whose place the job is at: a said signal the extraction pass kept,
 * a context reading that is no longer unknown, or a property fact on the picture, whoever set it.
 * The postcode ask invites it only while this is false (the captain, 5 Nov 2026: a customer who had
 * said "I've moved into a new house" was still asked whether it was their own home).
 */
export function whosePlaceSaid(file: Pick<CaseFile, 'context'>): boolean {
  const block = file.context;
  if (!block) return false;
  return (
    block.signals.some((signal) => isWhosePlaceSignal(signal.kind)) ||
    (block.reading?.property.value ?? 'unknown') !== 'unknown' ||
    !!block.picture?.facts.some((fact) => fact.dimension === 'property' && fact.status !== 'unknown')
  );
}
