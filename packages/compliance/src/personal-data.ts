/**
 * What personal data looks like in text, for the fixture pipeline and its gate.
 *
 * Phone numbers outside Ofcom's drama ranges, email addresses outside `.invalid`, full UK postcodes
 * and street addresses are found by pattern. A name is not: the pipeline replaces the names it is
 * given and a person reads the rest (the review step), which is why a production fixture carries
 * the reviewer's name.
 */

/** A UK number in national or +44 form, or any other international number. */
const PHONE = /(?:\+\d[\d\s().-]{7,17}\d|\b0\d(?:[\s-]?\d){8,9}\b)/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/** A full UK postcode: outward code, then the inward code. */
const POSTCODE = /\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/gi;
const STREET =
  /\b\d+[a-z]?,?\s+(?:[A-Z][a-z']+\s+){1,3}(?:Road|Rd|Street|St|Avenue|Ave|Lane|Ln|Close|Drive|Dr|Way|Crescent|Court|Gardens|Place|Terrace|Grove|Hill|Row|Walk|Mews|Square|Park|View|Rise)\b/g;

/** Ofcom's drama ranges as AGENTS.md allows them: 07700 900xxx and 01632 960xxx. */
const DRAMA = [/^\+447700900\d{3}$/, /^\+441632960\d{3}$/];

/** A number as E.164 where it can be read as one: a UK national number gains +44. */
export function phoneDigits(raw: string): string {
  const digits = raw.replace(/[^\d+]/g, '');
  if (digits.startsWith('+')) return digits;
  if (digits.startsWith('0')) return `+44${digits.slice(1)}`;
  return digits;
}

export const isDramaNumber = (raw: string): boolean => DRAMA.some((range) => range.test(phoneDigits(raw)));
export const isReservedEmail = (raw: string): boolean => /\.invalid$/i.test(raw.trim());

export interface PersonalFinding {
  kind: 'phone' | 'email' | 'postcode' | 'street_address';
  text: string;
}

const all = (pattern: RegExp, text: string): string[] =>
  Array.from(text.matchAll(pattern), (match) => match[0]);

/**
 * The personal data a string carries by pattern. `allowPlaces`: postcodes and street addresses are
 * not findings (an invented fixture may name a place; a production one may not).
 */
export function findPersonalData(text: string, options: { allowPlaces?: boolean } = {}): PersonalFinding[] {
  const found: PersonalFinding[] = [];
  for (const phone of all(PHONE, text)) if (!isDramaNumber(phone)) found.push({ kind: 'phone', text: phone });
  for (const email of all(EMAIL, text))
    if (!isReservedEmail(email)) found.push({ kind: 'email', text: email });
  if (!options.allowPlaces) {
    for (const postcode of all(POSTCODE, text)) found.push({ kind: 'postcode', text: postcode });
    for (const street of all(STREET, text)) found.push({ kind: 'street_address', text: street });
  }
  return found;
}

export const PATTERNS = { PHONE, EMAIL, POSTCODE, STREET } as const;

/** Every string in a JSON value, with where it is. */
export function* stringsOf(value: unknown, path = '$'): Generator<{ path: string; text: string }> {
  if (typeof value === 'string') yield { path, text: value };
  else if (Array.isArray(value))
    for (const [i, item] of value.entries()) yield* stringsOf(item, `${path}[${i}]`);
  else if (value && typeof value === 'object')
    for (const [key, item] of Object.entries(value)) yield* stringsOf(item, `${path}.${key}`);
}

/** Every personal-data finding in a JSON value, as `path: kind "text"`. */
export function personalDataProblems(value: unknown, options: { allowPlaces?: boolean } = {}): string[] {
  const problems: string[] = [];
  for (const { path, text } of stringsOf(value))
    for (const finding of findPersonalData(text, options))
      problems.push(`${path}: ${finding.kind} ${JSON.stringify(finding.text)}`);
  return problems;
}
