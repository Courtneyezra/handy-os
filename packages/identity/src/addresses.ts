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
import { isCanonicalEmail } from '@handy-os/contracts';
import { normalisePhoneCandidate as parsePhone } from '@handy-os/domain';
export { normalisePhoneCandidate as parsePhone, isDramaNumber } from '@handy-os/domain';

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
