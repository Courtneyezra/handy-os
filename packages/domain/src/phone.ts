import { parsePhoneNumberFromString, type PhoneNumber } from 'libphonenumber-js';

const DEFAULT_REGION = 'GB' as const;

const DRAMA_PREFIXES = ['07700900', '07700910', '07700920', '01632960', '01159960', '01332960'] as const;
const DRAMA_TAIL_DIGITS = 3;

export function isDramaNumber(e164: string): boolean {
  if (!e164.startsWith('+44')) return false;
  const national = `0${e164.slice(3)}`;
  return DRAMA_PREFIXES.some(
    (p) => national.startsWith(p) && national.length === p.length + DRAMA_TAIL_DIGITS,
  );
}

const PHONE_FORMATTING =
  /\s|\p{White_Space}|\u{00ad}|\u{034f}|\u{061c}|\u{180e}|\u{200b}|\u{200c}|\u{200d}|\u{200e}|\u{200f}|\u{202a}|\u{202b}|\u{202c}|\u{202d}|\u{202e}|\u{2060}|\u{2061}|\u{2062}|\u{2063}|\u{2064}|\u{2065}|\u{2066}|\u{2067}|\u{2068}|\u{2069}|\u{206a}|\u{206b}|\u{206c}|\u{206d}|\u{206e}|\u{206f}|\u{feff}/u;

export function normalisePhoneText(raw: string): { value: string; offsets: number[] } {
  let value = '';
  const offsets: number[] = [];
  for (let index = 0; index < raw.length; index++) {
    value += PHONE_FORMATTING.test(raw[index]!) ? ' ' : raw[index]!;
    offsets.push(index);
  }
  return { value, offsets };
}

function undecorate(raw: string): string {
  return (normalisePhoneText(raw).value.split('@')[0] ?? '')
    .trim()
    .replace(/^whatsapp:/i, '')
    .trim();
}

const allocatedOrReserved = (parsed: PhoneNumber): boolean =>
  parsed.isValid() || (parsed.isPossible() && isDramaNumber(parsed.number));

export function normalisePhoneCandidate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const candidate = undecorate(raw);
  if (!candidate) return null;
  const e164 = read(candidate);
  return e164 && /^\+[1-9][0-9]{7,14}$/.test(e164) ? e164 : null;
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
