/**
 * ONE PHONE IDENTITY. A phone number is parsed to E.164 where it enters the system, or refused; an
 * email address is trimmed and lower-cased, or refused. Nothing else is ever stored or compared, so
 * one person is one key whatever spelling their number arrived in.
 *
 * Ported from handyservices-app `server/phone-utils.ts` (`normalizePhoneNumber`) and
 * `server/opt-out-detect.ts` (`optOutEmailKey`), where the rules were learned the hard way. What is
 * deliberately not ported is everything that existed to live with a second stored spelling: the
 * ten-digit national key, its legacy twin and the two-key probe. There is one spelling here, and the
 * database refuses any other (`party_identifiers_phone_check`).
 */
import { isCanonicalEmail, isE164 } from '@handy-os/contracts';
import { parsePhoneNumberFromString, type PhoneNumber } from 'libphonenumber-js';

/**
 * The default region, and the only one. A number typed with no country can only be read as a UK
 * number. Every other country is reachable by saying so ("+234...", "0084..."); nothing here ever
 * picks a country for the customer.
 */
const DEFAULT_REGION = 'GB' as const;

/**
 * Ofcom's drama ranges, in national form: numbers reserved by being left unallocated, so one can
 * never reach a person. Every test number in this repository is in one (AGENTS.md, Data protection).
 * A table of allocated ranges calls them invalid, which is why they are named here.
 */
const DRAMA_PREFIXES = ['07700900', '07700910', '07700920', '01632960', '01159960', '01332960'] as const;
const DRAMA_TAIL_DIGITS = 3;

/** Whether an E.164 number is in a reserved drama range, and so reaches nobody. */
export function isDramaNumber(e164: string): boolean {
  if (!e164.startsWith('+44')) return false;
  const national = `0${e164.slice(3)}`;
  return DRAMA_PREFIXES.some(
    (p) => national.startsWith(p) && national.length === p.length + DRAMA_TAIL_DIGITS,
  );
}

/**
 * Take the decoration off a number without touching the number: the invisible direction marks that
 * arrive with a copied contact card, a WhatsApp id's "@c.us" suffix, and a provider's "whatsapp:"
 * prefix. Spaces, brackets, dashes, a leading "00" and the "(0)" of a UK business card are left for
 * the parser, which understands every one of them.
 */
function undecorate(raw: string): string {
  return (raw.replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').split('@')[0] ?? '')
    .trim()
    .replace(/^whatsapp:/i, '')
    .trim();
}

/** Allocated, or reserved for drama: the bar a number must clear when we supplied its country. */
const allocatedOrReserved = (parsed: PhoneNumber): boolean =>
  parsed.isValid() || (parsed.isPossible() && isDramaNumber(parsed.number));

/**
 * A phone number as E.164, or null. One rule: never return a number the input did not mean.
 *
 * Three readings, in order, and each refuses rather than reaching for the next guess:
 *
 *   1. The input states its own country ("+...", "00..."): the stated country is trusted and a
 *      length-plausible number is returned as it stands.
 *   2. No country stated, so it is read as a UK number and must hold up as one: allocated, or
 *      reserved for drama. A foreign local form with a trunk zero dies here instead of becoming
 *      somebody else's +44 number.
 *   3. Digits that are not even a possible UK number are read as an international number on their
 *      own digits, and only if that is a valid one (a WhatsApp id is full international digits
 *      with no plus). Digits that are possible as UK but invalid are refused, never re-read: a
 *      ten-digit foreign local form and a ten-digit foreign key are the same shape, and guessing
 *      between them sends a customer's quote to a stranger.
 */
export function parsePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const candidate = undecorate(raw);
  if (!candidate) return null;
  const e164 = read(candidate);
  return e164 && isE164(e164) ? e164 : null;
}

function read(candidate: string): string | null {
  if (candidate.startsWith('+') || candidate.startsWith('00')) {
    const stated = parsePhoneNumberFromString(candidate, DEFAULT_REGION);
    return stated?.isPossible() ? stated.number : null;
  }
  const local = parsePhoneNumberFromString(candidate, DEFAULT_REGION);
  if (local && allocatedOrReserved(local)) return local.number;
  if (local?.isPossible()) return null;
  const digits = candidate.replace(/\D/g, '');
  if (!digits || digits.startsWith('0')) return null;
  const international = parsePhoneNumberFromString(`+${digits}`, DEFAULT_REGION);
  return international?.isValid() ? international.number : null;
}

/**
 * True when a number definitely cannot receive WhatsApp. Only decidable for UK numbers, where
 * mobiles are +447 and everything else under +44 is a landline or a non-mobile service. Other
 * countries are left alone: the split is not readable from the prefix.
 */
export function isUkNonMobile(e164: string): boolean {
  return e164.startsWith('+44') && !e164.startsWith('+447');
}

/**
 * An email address as its one stored form: trimmed and lower case, with a `mailto:` and invisible
 * marks dropped; null for anything not shaped like an address. Dots and plus tags are left alone:
 * two addresses that differ only there can be two people.
 */
export function parseEmail(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const address = raw
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim()
    .replace(/^mailto:/i, '')
    .toLowerCase();
  return isCanonicalEmail(address) ? address : null;
}

/** A contact point in its stored form: which kind of identifier it is, and its one spelling. */
export interface Address {
  kind: 'phone_e164' | 'email';
  value: string;
}

/** The address a raw string is, or null. Anything with an `@` that is not a WhatsApp id is an email. */
export function parseAddress(raw: string | null | undefined): Address | null {
  if (!raw) return null;
  if (raw.includes('@') && !/@[cg]\.us\s*$/i.test(raw)) {
    const email = parseEmail(raw);
    return email ? { kind: 'email', value: email } : null;
  }
  const phone = parsePhone(raw);
  return phone ? { kind: 'phone_e164', value: phone } : null;
}
