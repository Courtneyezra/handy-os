/**
 * The SMS render: one message out of at most two segments (Contract 5, render).
 *
 * `renderSms` turns the composer's one reply into one message. Typographic quotes and dashes are
 * normalised to their ASCII forms first, because one non-GSM character halves the segment size
 * (UCS-2), and a reply over two segments is returned to the composer to shorten, never cut.
 * `asTyped` is a person's own words: their punctuation and line breaks go as typed, and only the
 * two-segment ceiling still refuses. `safety` is an emergency's fixed safety reply (rulings 256,
 * 279), which goes whole past the ceiling.
 *
 * Lifted from handyservices-app `server/comms-v2/channels/sms-adapter.ts`, the outbound half. The
 * inbound half (Twilio's webhook shape) is the channel layer's (@handy-os/comms).
 */
import type { RenderedBubble } from './case-file';
import type { RenderOptions, RenderResult } from './render';
import { RE_SIGN_OFF_PARAGRAPH, SIGN_OFF_LINES, splitTrailingSignOff } from './sign-off';

export const SMS_MAX_SEGMENTS = 2;
export const GSM7_SINGLE = 160;
export const GSM7_MULTI = 153;
export const UCS2_SINGLE = 70;
export const UCS2_MULTI = 67;

// The GSM 03.38 basic character set, and the extension characters that cost two.
const GSM7_BASIC = new Set(
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà'.split(
    '',
  ),
);
const GSM7_EXTENDED = new Set('^{}\\[~]|€'.split(''));

export type SmsEncoding = 'gsm7' | 'ucs2';

/** Which encoding the text needs, and how many septets or code units it costs. */
export function smsCost(text: string): { encoding: SmsEncoding; units: number } {
  let units = 0;
  for (const ch of text) {
    if (GSM7_BASIC.has(ch)) units += 1;
    else if (GSM7_EXTENDED.has(ch)) units += 2;
    else
      return {
        encoding: 'ucs2',
        units: Array.from(text).reduce((n, c) => n + (c.codePointAt(0)! > 0xffff ? 2 : 1), 0),
      };
  }
  return { encoding: 'gsm7', units };
}

/** The distinct characters outside GSM 03.38 (the ones that make a text UCS-2), in the order they first appear. */
export function nonGsmChars(text: string): string[] {
  return Array.from(new Set(Array.from(text).filter((ch) => !GSM7_BASIC.has(ch) && !GSM7_EXTENDED.has(ch))));
}

/** Segments the text goes as: filled character by character, since an extension character or a surrogate pair is never split across two. */
export function smsSegmentCount(text: string): number {
  if (!text) return 0;
  const { encoding, units } = smsCost(text);
  const single = encoding === 'gsm7' ? GSM7_SINGLE : UCS2_SINGLE;
  if (units <= single) return 1;
  const multi = encoding === 'gsm7' ? GSM7_MULTI : UCS2_MULTI;
  let segments = 1;
  let used = 0;
  for (const ch of text) {
    const cost = encoding === 'gsm7' ? (GSM7_EXTENDED.has(ch) ? 2 : 1) : ch.codePointAt(0)! > 0xffff ? 2 : 1;
    if (used + cost > multi) {
      segments += 1;
      used = 0;
    }
    used += cost;
  }
  return segments;
}

/** Typographic punctuation to the ASCII a text message carries cheaply. */
export function normaliseForSms(text: string): string {
  return text
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/…/g, '...')
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n/g, '\n');
}

function smsText(reply: string): string {
  const { body, signedOff } = splitTrailingSignOff(normaliseForSms(reply));
  const text = body
    .split(/\n\s*\n+/)
    .map((p) => (RE_SIGN_OFF_PARAGRAPH.test(p) ? SIGN_OFF_LINES : p.replace(/\s*\n\s*/g, ' ').trim()))
    .filter(Boolean)
    .join('\n');
  return signedOff && text ? `${text}\n${SIGN_OFF_LINES}` : text;
}

/** One message: the composer's bubbles joined on single line breaks, or a person's words as typed; empty or over two segments is refused. */
export function renderSms(reply: string, opts: RenderOptions = {}): RenderResult {
  const text = opts.asTyped
    ? reply
        .replace(/\r\n/g, '\n')
        .split('\n')
        .map((l) => l.trimEnd())
        .join('\n')
        .trim()
    : // The sign-off keeps its line break: folded, "Thanks Ben" reads as the customer thanking Ben.
      smsText(reply);
  if (!text) return { ok: false, reason: 'empty', bubbles: [] };
  const bubble: RenderedBubble = { text, gapMs: 0 };
  if (!opts.safety && smsSegmentCount(text) > SMS_MAX_SEGMENTS)
    return { ok: false, reason: 'ceiling', bubbles: [bubble] };
  return { ok: true, bubbles: [bubble] };
}
