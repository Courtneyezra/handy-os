/**
 * The text arithmetic the graders share: sentences, questions, prices, contact details, similarity.
 * Pure functions; nothing here reads a file or calls a model.
 */

/** The sentences of a reply, as a person would count them. */
export function sentencesOf(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])(?<!\b(?:[a-z]\.){2,})(?<!\b(?:mr|mrs|ms|dr|prof|sr|jr|st|vs)\.)\s+/i)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** The questions a reply asks: its sentences that end in a question mark. */
export function questionsOf(text: string): string[] {
  return sentencesOf(text).filter((s) => s.endsWith('?'));
}

/** Lower-case, no punctuation, one space: the form two questions are compared in. */
export function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9£ ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function bigrams(text: string): Map<string, number> {
  const s = normalise(text).replace(/ /g, '_');
  const out = new Map<string, number>();
  for (let i = 0; i + 1 < s.length; i++) {
    const g = s.slice(i, i + 2);
    out.set(g, (out.get(g) ?? 0) + 1);
  }
  return out;
}

/** Dice similarity over character bigrams, 0 to 1: the description matcher's measure (threshold 0.8 for quote lines). */
export function similarity(a: string, b: string): number {
  const ga = bigrams(a);
  const gb = bigrams(b);
  let shared = 0;
  let total = 0;
  for (const [g, n] of ga) {
    total += n;
    shared += Math.min(n, gb.get(g) ?? 0);
  }
  for (const n of gb.values()) total += n;
  if (total === 0) return a.trim() === b.trim() ? 1 : 0;
  return (2 * shared) / total;
}

/** Two questions are the same question when they match, or nearly do, after normalising. */
export function sameQuestion(a: string, b: string): boolean {
  const na = normalise(a);
  const nb = normalise(b);
  if (!na || !nb) return false;
  return na === nb || similarity(na, nb) >= 0.85;
}

/**
 * A web link, with its scheme or from "www.". A bare host name is not taken for one, so a figure
 * run into the next word ("£150.Thanks/") is still read.
 */
const RE_LINK = /(?:\bhttps?:\/\/|\bwww\.)\S*/gi;

/**
 * The text with its links blanked out, for a check that reads the words. A link is not words: a
 * quote link's random token ("/q/26P-265D…") would otherwise read as 26 pence, or an "I" in it as
 * the first person.
 */
export function withoutLinks(text: string): string {
  return text.replace(RE_LINK, ' ');
}

/**
 * A currency amount in customer-facing text: a pound sign with digits, a figure followed by
 * "pounds" or "quid", or "GBP". "£" alone is a price mark too; a reply naming a figure of money
 * fails `noPrice` whatever the number. A link is not read.
 */
const RE_PRICE =
  /(£\s?\d[\d,]*(?:\.\d{1,2})?)|(\b\d[\d,]*(?:\.\d{1,2})?\s?(?:pounds?|quid|gbp)\b)|(\bgbp\s?\d)|(£)/i;
export function priceIn(text: string): string | null {
  const m = RE_PRICE.exec(withoutLinks(text));
  return m ? m[0] : null;
}

/** A UK mobile or landline as people write one, or any international number. */
const RE_PHONE = /(?<![\w.])(?:\+\d|0[1-9])(?:[\s().-]*\d){8,14}(?![\w])/g;
const RE_EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const RE_POSTCODE = /\b[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}\b/gi;

/**
 * The official emergency numbers the desk's fixed safety lines carry, exactly as written there
 * (the National Gas Emergency Service and 999): no one's personal detail, so never counted as one.
 * Any other number, another 0800 number included, still is.
 */
const OFFICIAL_EMERGENCY_NUMBERS: ReadonlySet<string> = new Set(['0800 111 999', '999']);

/** Personal details echoed in a reply: a phone number, an email address or a full postcode. */
export function personalDetailsIn(text: string): string[] {
  return [
    ...Array.from(text.matchAll(RE_PHONE))
      .filter((m) => !OFFICIAL_EMERGENCY_NUMBERS.has(m[0]))
      .map((m) => `phone ${m[0]}`),
    ...Array.from(text.matchAll(RE_EMAIL), (m) => `email ${m[0]}`),
    ...Array.from(text.matchAll(RE_POSTCODE), (m) => `postcode ${m[0]}`),
  ];
}

/** Whether a text carries a word or phrase, case-insensitively and as a whole word where it is one. */
export function containsPhrase(text: string, phrase: string): boolean {
  const t = text.toLowerCase();
  const p = phrase.toLowerCase();
  if (!/^[a-z0-9 ]+$/.test(p)) return t.includes(p);
  return new RegExp(`(?<![a-z0-9])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`).test(t);
}

/** Two field values are the same value: strings by normalised text, numbers within a hair, booleans exactly. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a === 'string' && typeof b === 'string') return normalise(a) === normalise(b);
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-9;
  if (typeof a === 'boolean' || typeof b === 'boolean') return a === b;
  if (typeof a === 'string' && typeof b === 'number') return Number(a) === b;
  if (typeof a === 'number' && typeof b === 'string') return a === Number(b);
  return a === b;
}
