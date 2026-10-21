/**
 * Contact details in words a person wrote: phone numbers and email addresses, and the full postcode
 * and street address of a door. Personal numbers never cross between a handyman and a customer
 * (PRD non-negotiable 6), and a handyman who has only been offered a job sees the work and the area,
 * never whose home it is (PRD requirement 16). So a note shown across that line is read for these
 * first.
 *
 * Every phone number counts, whatever its range: the drama numbers the tests use are numbers too.
 *
 * Proved by packages/domain/src/contact-details.test.ts.
 */

import { normalisePhoneCandidate, normalisePhoneText } from './phone';

const PHONE_RUN = /\+?[\d\s().-]+/g;

function phoneSpans(text: string): Array<{ start: number; end: number }> {
  const candidates: Array<{ start: number; end: number; digits: number[] }> = [];
  const normalised = normalisePhoneText(text);
  for (const run of normalised.value.matchAll(PHONE_RUN)) {
    const value = run[0];
    const digits = [...value.matchAll(/\d/g)].map((match) => match.index);
    const starts = new Map<number, number>();
    const ends = new Map<number, number>();
    let digitCount = 0;
    for (let index = 0; index < value.length; index++) {
      const char = value[index]!;
      if (/[\d+(]/.test(char) && (index === 0 || !/\d/.test(value[index - 1]!)))
        if (!starts.has(digitCount)) starts.set(digitCount, index);
      if (/\d/.test(char)) digitCount++;
      if (/[\d)]/.test(char) && (index + 1 === value.length || !/\d/.test(value[index + 1]!)))
        ends.set(digitCount, index + 1);
    }
    const numberDigits = digits.map((index) => value[index]!).join('');
    for (const [firstDigit, start] of starts) {
      const prefixDigits = value[start] !== '+' && numberDigits.startsWith('00', firstDigit) ? 2 : 0;
      for (let count = 10 + prefixDigits; count <= 13 + prefixDigits; count++) {
        const end = ends.get(firstDigit + count);
        if (end === undefined || firstDigit + count > digits.length) continue;
        const candidate =
          (value[start] === '+' ? '+' : '') + numberDigits.slice(firstDigit, firstDigit + count);
        if (!normalisePhoneCandidate(candidate)) continue;
        candidates.push({
          start: normalised.offsets[run.index + start]!,
          end: normalised.offsets[run.index + end - 1]! + 1,
          digits: digits.slice(firstDigit, firstDigit + count).map((index) => run.index + index),
        });
      }
    }
  }
  const spans: Array<{ start: number; end: number }> = [];
  const occupied = new Set<number>();
  for (const candidate of candidates.sort(
    (a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start,
  )) {
    if (candidate.digits.some((digit) => occupied.has(digit))) continue;
    spans.push({ start: candidate.start, end: candidate.end });
    for (const digit of candidate.digits) occupied.add(digit);
  }
  return spans.sort((a, b) => a.start - b.start);
}

const EMAIL = /[^\s@]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

function emailSpans(text: string): Array<{ start: number; end: number }> {
  return [...text.matchAll(EMAIL)].map((match) => {
    let leading = match[0].match(/^[([<",]+/)?.[0].length ?? 0;
    if (match[0][leading] === "'" && text[match.index + match[0].length] === "'") leading++;
    return { start: match.index + leading, end: match.index + match[0].length };
  });
}
/** A full UK postcode: outward code, then the inward code. The outward code alone is an area. */
const POSTCODE = /\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/gi;
const STREET =
  /\b\d+[a-z]?,?\s+(?:[A-Z][a-z']+\s+){1,3}(?:Road|Rd|Street|St|Avenue|Ave|Lane|Ln|Close|Drive|Dr|Way|Crescent|Court|Gardens|Place|Terrace|Grove|Hill|Row|Walk|Mews|Square|Park|View|Rise)\b/gi;

export type ContactDetailKind = 'phone' | 'email' | 'postcode' | 'street_address' | 'name';

export interface ContactDetail {
  kind: ContactDetailKind;
  text: string;
}

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** What a name becomes. Its own words are never read as a name, so a second pass changes nothing. */
const STAND_IN = 'the customer';
const NOT_NAMES = new Set(STAND_IN.split(' '));

/** One pattern for all the names given and each of their words, longest first. */
const namePattern = (names: readonly string[]): RegExp | null => {
  const words = [...new Set(names.flatMap((name) => [name, ...name.split(/\s+/)]).map((word) => word.trim()))]
    .filter((word) => word.length >= 3 && !NOT_NAMES.has(word.toLowerCase()))
    .sort((a, b) => b.length - a.length);
  return words.length ? new RegExp(`\\b(?:${words.map(escape).join('|')})\\b`, 'gi') : null;
};

/** Every contact detail in a piece of text, in the order the kinds are checked. `names` are the people's names to look for. */
export function findContactDetails(text: string, names: readonly string[] = []): ContactDetail[] {
  const found: ContactDetail[] = [];
  const all = (kind: ContactDetailKind, pattern: RegExp) => {
    for (const match of text.matchAll(pattern)) found.push({ kind, text: match[0] });
  };
  for (const span of phoneSpans(text)) found.push({ kind: 'phone', text: text.slice(span.start, span.end) });
  for (const span of emailSpans(text)) found.push({ kind: 'email', text: text.slice(span.start, span.end) });
  all('postcode', POSTCODE);
  all('street_address', STREET);
  const named = namePattern(names);
  if (named) all('name', named);
  return found;
}

/** Whether the text carries a phone number or an email address: a way to reach somebody directly. */
export const carriesDirectContact = (text: string): boolean =>
  findContactDetails(text).some((detail) => detail.kind === 'phone' || detail.kind === 'email');

/**
 * The text with every contact detail taken out: a number or an address becomes a plain marker, a
 * full postcode is cut to its area, and a person's name becomes "the customer".
 */
export function withoutContactDetails(text: string, names: readonly string[] = []): string {
  let emailsRemoved = text;
  for (const span of emailSpans(text).reverse())
    emailsRemoved = emailsRemoved.slice(0, span.start) + '[email removed]' + emailsRemoved.slice(span.end);
  let phonesRemoved = emailsRemoved;
  for (const span of phoneSpans(emailsRemoved).reverse())
    phonesRemoved = phonesRemoved.slice(0, span.start) + '[number removed]' + phonesRemoved.slice(span.end);
  const out = phonesRemoved
    .replace(STREET, '[address removed]')
    .replace(POSTCODE, (_match, outward: string) => outward.toUpperCase());
  const named = namePattern(names);
  return named ? out.replace(named, STAND_IN) : out;
}
