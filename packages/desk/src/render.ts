/**
 * The bubble renderer: how one reply is laid out for the channel it travels on, and where a reply
 * goes. WhatsApp bubbles split at the breaks a person would use, SMS one message of at most two
 * segments, email a letter with a greeting and a sign-off.
 *
 * Lifted from handyservices-app `server/comms-v2/desk/sender.ts` (its `choose_channel`, `window`
 * and `render` sections) and the email letter from `channels/email-adapter.ts`. The rest of that
 * file was the old desk's own exit: delivery, the opt-out read, the template pick. Here a message
 * leaves only through the outbound gate (@handy-os/comms), which owns all three, so none of it came
 * across. What `chooseChannel` and `windowOf` say is what the composer and the guards are told
 * about the channel; the gate decides the send.
 */
import { greetingFirstName } from '@handy-os/contracts';
import type { Party, RenderedBubble, ReplyChannel, Turn } from './case-file';
import { bulletsAsProse, withoutDashPunctuation } from './dashes';
import { EMAIL_SIGN_OFF, RE_SIGN_OFF_PARAGRAPH, SIGN_OFF_LINES, splitTrailingSignOff } from './sign-off';
import {
  GSM7_MULTI,
  nonGsmChars,
  renderSms,
  SMS_MAX_SEGMENTS,
  smsCost,
  smsSegmentCount,
  UCS2_MULTI,
} from './sms';

export const WINDOW_HOURS = 24;
/**
 * What one bubble the desk writes may hold (behaviour.md answer 93, 16 Sep 2026: "About 160, 1-2
 * sentences"): a soft ceiling of about 160 characters, split at natural breaks, at most three bubbles
 * a reply (answers 82 and 93). Soft because a single sentence over it stays whole: a bubble is never
 * cut mid-sentence, at a comma or anywhere else. There is no wider fallback: the 200- and
 * 300-character re-splits are gone (the page's `§drift` row 125 and `§voice`, "the 200 and 300
 * fallbacks go"), and a reply that does not fit is held, never stretched (answer 160).
 */
export const BUBBLE_MAX_CHARS = 160;
export const BUBBLE_CEILING = 3;
/**
 * The pause before each bubble the desk writes, scaled to roughly the time a person takes to type it
 * (answer 91, 16 Sep 2026: "Longer gaps only"): about 30 ms a character, from 2.5 to 7 seconds, so a
 * 160-character bubble waits about five. The quiet window before the desk reads a turn is not this
 * (desk/turn-window.ts) and stays eight seconds.
 */
export const GAP_MIN_MS = 2500;
export const GAP_MAX_MS = 7000;
export const GAP_PER_CHAR_MS = 30;
/** A person's own words were typed before he pressed send: the short gaps they always had. */
export const TYPED_GAP_MIN_MS = 1000;
export const TYPED_GAP_MAX_MS = 3000;

// ---------------------------------------------------------------- choose_channel

export type ChannelChoice =
  { ok: true; channel: ReplyChannel; address: string } | { ok: false; reason: string };

/** What a reply answers: the turn, or the channel it came on where only that is known. */
export type ReplyTo = Pick<Turn, 'channel'> | Party['channels'][number]['kind'] | null;

/**
 * Where a reply goes (the page's `§channels`, "Reply goes where"): back on the channel the party
 * wrote on. An SMS is answered on SMS, except that a known customer whose WhatsApp window is open
 * may be answered there (`§drift` row 34, "Reply where they wrote; a known customer's open window
 * may be preferred, as the original said"): an unknown party who texts us is never moved to
 * WhatsApp. A form or a call cannot carry a reply, so it opens one in a fixed order: WhatsApp if the
 * number is on it, then SMS, then email (`§drift` row 38). The order is never bent by the window:
 * a WhatsApp record that has never opened is shut, so only an approved template true for the
 * thread goes on it, and with none nothing sends and the item is flagged (Contract 5; answers 34,
 * 185); it never falls to freeform SMS instead.
 */
export function chooseChannel(party: Party, replyTo: ReplyTo, now: Date = new Date()): ChannelChoice {
  const wroteOn = replyTo && typeof replyTo === 'object' ? replyTo.channel : replyTo;
  const carry = (kind: ReplyChannel) => party.channels.find((c) => c.kind === kind);
  const whatsapp = carry('whatsapp');
  if (
    wroteOn === 'sms' &&
    party.role === 'known_customer' &&
    whatsapp &&
    windowOf(party, 'whatsapp', now).state === 'open'
  )
    return { ok: true, channel: 'whatsapp', address: whatsapp.address };
  if (wroteOn === 'whatsapp' || wroteOn === 'sms' || wroteOn === 'email') {
    const c = carry(wroteOn);
    if (c) return { ok: true, channel: wroteOn, address: c.address };
  }
  for (const kind of ['whatsapp', 'sms', 'email'] as const) {
    const c = carry(kind);
    if (c) return { ok: true, channel: kind, address: c.address };
  }
  return { ok: false, reason: 'the party has no channel that can carry a reply' };
}

// ---------------------------------------------------------------- web form reach

/**
 * How a web form lead is first reached (the founder, 13 and 14 Nov 2026: a form enquiry is answered
 * automatically on WhatsApp and scoped there, and is not Ben's):
 *
 *   whatsapp  they left a number that may be on WhatsApp (a UK mobile, or a number outside the UK,
 *             whose kind the prefix does not say): the approved acknowledgement template goes there
 *             and the conversation carries on on WhatsApp.
 *   email     no such number, but an email address: the desk replies by email, which has no window.
 *   ben       a UK landline or other non-mobile and no email address: nothing can be sent
 *             automatically, so the lead is Ben's to ring.
 */
export type FormReach = 'whatsapp' | 'email' | 'ben';

/** Under +44 only +447 is a mobile; outside the UK the prefix does not say (identity's `isUkNonMobile`). */
const ukNonMobile = (e164: string) => e164.startsWith('+44') && !e164.startsWith('+447');

/**
 * `FormReach` from the addresses a form lead left: E.164 numbers and email addresses. A number in
 * `notOnWhatsApp` was refused by WhatsApp, so an email address stands in for it. With none it stays
 * `whatsapp`: the gate asks no provider and gives Ben the unsent-message card.
 */
export function formReachOf(addresses: readonly string[], notOnWhatsApp: readonly string[] = []): FormReach {
  const mobiles = addresses.filter((a) => a.startsWith('+') && !ukNonMobile(a));
  if (mobiles.some((a) => !notOnWhatsApp.includes(a))) return 'whatsapp';
  if (addresses.some((a) => a.includes('@'))) return 'email';
  return mobiles.length ? 'whatsapp' : 'ben';
}

/** `FormReach` for a party on the conversation, from every address its channels carry. */
export function formReach(party: Pick<Party, 'channels'>): FormReach {
  return formReachOf(
    party.channels.map((c) => c.address),
    party.channels.filter((c) => c.notOnWhatsApp).map((c) => c.address),
  );
}

/**
 * The channel the lead agent's reply goes on. A text or an email is answered where it came. A web
 * form cannot carry a reply: it opens on WhatsApp, or by email for a lead with no mobile
 * (`formReach`). Anything else (a call's follow-up) is WhatsApp.
 */
export function leadReplyChannel(wroteOn: Turn['channel'], party: Pick<Party, 'channels'>): ReplyChannel {
  if (wroteOn === 'sms' || wroteOn === 'email') return wroteOn;
  return wroteOn === 'form' && formReach(party) === 'email' ? 'email' : 'whatsapp';
}

// ---------------------------------------------------------------- window

export interface WindowState {
  state: 'open' | 'shut';
  reason: string;
  opensUntil: string | null;
}

/** For WhatsApp, open or shut with the reason, from the party's channel record. Never guessed: no recorded state is shut. */
export function windowOf(party: Party, channel: ReplyChannel, now: Date): WindowState {
  if (channel !== 'whatsapp') return { state: 'open', reason: `${channel} has no window`, opensUntil: null };
  const c = party.channels.find((x) => x.kind === 'whatsapp');
  if (!c || !c.lastInboundAt)
    return {
      state: 'shut',
      reason:
        "no inbound WhatsApp recorded on the party's channel; a channel with no recorded window state is shut",
      opensUntil: null,
    };
  const until = Date.parse(c.lastInboundAt) + WINDOW_HOURS * 3_600_000;
  if (now.getTime() < until)
    return {
      state: 'open',
      reason: `the customer wrote on WhatsApp at ${c.lastInboundAt}`,
      opensUntil: new Date(until).toISOString(),
    };
  return {
    state: 'shut',
    reason: `the customer last wrote on WhatsApp at ${c.lastInboundAt}, more than ${WINDOW_HOURS} hours ago`,
    opensUntil: null,
  };
}

// ---------------------------------------------------------------- render

export type RenderResult =
  | { ok: true; bubbles: RenderedBubble[] }
  | { ok: false; reason: 'ceiling' | 'empty'; bubbles: RenderedBubble[] };

/** The pause before a bubble the desk wrote: roughly its typing time. */
export function typingGap(text: string): number {
  return Math.max(GAP_MIN_MS, Math.min(GAP_MAX_MS, Math.round(text.length * GAP_PER_CHAR_MS)));
}

function typedGap(text: string): number {
  return Math.max(
    TYPED_GAP_MIN_MS,
    Math.min(TYPED_GAP_MAX_MS, Math.round(TYPED_GAP_MIN_MS + text.length * 8)),
  );
}

/** A title before a name: the full stop never ends the sentence. */
const RE_TITLE_END = /\b(?:Mr|Mrs|Ms|Dr)\.$/;
/** A short form whose full stop ends the sentence only when a capital follows: "e.g. two or three", "approx. 2 hrs", "8 a.m. to 5 p.m.". */
const RE_ABBREVIATION_END = /(?:\b(?:e\.g|i\.e|approx|incl|etc|vs|no|St|hrs?|mins?)|\b[ap]\.m)\.$/i;
/** A composer line that starts a numbered list item: "1. Is the tap a mixer?" or "2) A photo". */
const RE_LIST_ITEM = /^\d{1,2}[.)]\s/;

/**
 * The sentences of one paragraph, cut after a full stop, question or exclamation mark, except the
 * full stop of a short form a sentence carries on past, so a bubble never ends on "e.g.". A numbered
 * list item keeps the line break it came on and starts its own sentence, so its number is never left
 * on the end of the sentence before it ("Two quick things: 1.").
 */
function sentencesIn(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    let first = true;
    for (const piece of line
      .split(/(?<=[.?!])\s+/)
      .map((s) => s.trim())
      .filter(Boolean)) {
      const prev = first ? undefined : out[out.length - 1];
      first = false;
      if (
        prev !== undefined &&
        (RE_TITLE_END.test(prev) || (RE_ABBREVIATION_END.test(prev) && /^[a-z0-9£(]/.test(piece)))
      )
        out[out.length - 1] = `${prev} ${piece}`;
      else out.push(piece);
    }
  }
  return out;
}

/** Two sentences in one bubble: a list item stays on its own line. */
function joinSentences(a: string, b: string): string {
  return `${a}${RE_LIST_ITEM.test(b) ? '\n' : ' '}${b}`;
}

/**
 * One bubble over the soft ceiling split the way a person would: at sentence boundaries, one or two
 * sentences a bubble. Never mid-sentence: a sentence longer than the ceiling stays whole in a bubble
 * of its own (`§drift` row 125, "Bubbles split at commas" reversed to natural breaks).
 */
function splitLong(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const sentences = sentencesIn(text);
  const out: string[] = [];
  let cur = '';
  let inCur = 0;
  for (const s of sentences) {
    if (!cur) {
      cur = s;
      inCur = 1;
      continue;
    }
    if (inCur < 2 && joinSentences(cur, s).length <= max) {
      cur = joinSentences(cur, s);
      inCur++;
    } else {
      out.push(cur);
      cur = s;
      inCur = 1;
    }
  }
  if (cur) out.push(cur);
  return out;
}

export interface RenderOptions {
  /**
   * A person's own words (behaviour.md answer 43): a blank line still starts a new bubble, and
   * inside one his line breaks stay as he typed them, with nothing re-split at a sentence.
   */
  asTyped?: boolean;
  /**
   * Ben's signed words inside a reply the desk wrote (his fixed lines, a reviewed knowledge-base row
   * the composer quoted): the reply around them keeps the house rule on dashes, and his words go as
   * he wrote them (answer 205; dashes.ts).
   */
  verbatim?: readonly string[];
  /**
   * An emergency's fixed safety reply (rulings 256, 279): it goes whole by SMS and WhatsApp, past the two-segment
   * and three-bubble ceilings, since safety advice is never shortened or cut.
   */
  safety?: boolean;
}

/**
 * A paragraph's line breaks folded into spaces, except around a numbered list item: the break
 * before an item, and the break after the last one, so a sign-off never joins the list.
 */
function foldLines(paragraph: string): string {
  const lines = paragraph.trim().split(/\s*\n\s*/);
  return lines.reduce(
    (acc, line, i) =>
      !acc ? line : RE_LIST_ITEM.test(lines[i - 1]!) ? `${acc}\n${line}` : joinSentences(acc, line),
    '',
  );
}

/**
 * WhatsApp: the one reply split into bubbles at the breaks a person would use: the composer's
 * blank lines first, then sentence boundaries (one or two sentences a bubble) for anything over
 * about 160 characters, never mid-sentence. Typing gaps of roughly each bubble's typing time. A
 * ceiling reached returns the reply to the composer to shorten rather than sending a wall, and one
 * still over it is held. `asTyped` is the human path: blank lines
 * still break bubbles, nothing inside one is reflowed. Anything else the desk wrote leaves with no
 * dash used as punctuation, checked after the reflow; a bulleted list is first written as one
 * sentence of comma-joined items (`bulletsAsProse`, dashes.ts).
 */
export function renderWhatsApp(reply: string, opts: RenderOptions = {}): RenderResult {
  // A composed reply's sign-off rides on its last bubble and is measured with none of the words: only what the desk says counts (answers 160, 190).
  const { body, signedOff } = opts.asTyped ? { body: reply, signedOff: false } : splitTrailingSignOff(reply);
  const paragraphs = body
    .replace(/\r\n/g, '\n')
    .split(/\n\s*\n+/)
    // Ben's "Thanks / Ben" keeps its line break: folded, it reads as the customer thanking Ben.
    .map((p) =>
      opts.asTyped
        ? p
            .split('\n')
            .map((l) => l.trimEnd())
            .join('\n')
            .trim()
        : RE_SIGN_OFF_PARAGRAPH.test(p)
          ? SIGN_OFF_LINES
          : withoutDashPunctuation(foldLines(bulletsAsProse(p)), keptParagraphs(opts.verbatim)),
    )
    .filter(Boolean);
  const texts = opts.asTyped ? paragraphs : paragraphs.flatMap((p) => splitLong(p, BUBBLE_MAX_CHARS));
  if (signedOff && texts.length) texts[texts.length - 1] = `${texts[texts.length - 1]}\n${SIGN_OFF_LINES}`;
  const bubbles = texts.map((text) => ({ text, gapMs: opts.asTyped ? typedGap(text) : typingGap(text) }));
  if (!bubbles.length) return { ok: false, reason: 'empty', bubbles };
  // An emergency's fixed reply is never cut to the ceiling: the water line, the home's stopcock and the push to ring us run to four.
  if (!opts.safety && countedBubbles(bubbles) > BUBBLE_CEILING)
    return { ok: false, reason: 'ceiling', bubbles };
  return { ok: true, bubbles };
}

/** The bubbles a reply is measured by: a fixed line's "Thanks / Ben" bubble of its own is not one of them. */
export function countedBubbles(bubbles: readonly RenderedBubble[]): number {
  return bubbles.filter((b) => !RE_SIGN_OFF_PARAGRAPH.test(b.text)).length;
}

/** Ben's signed words as a WhatsApp paragraph carries them: split at its blank lines, each folded the way the paragraph is. */
function keptParagraphs(verbatim: readonly string[] | undefined): string[] {
  return (verbatim ?? [])
    .flatMap((v) => v.replace(/\r\n/g, '\n').split(/\n\s*\n+/))
    .map((p) => foldLines(bulletsAsProse(p)).trim())
    .filter(Boolean);
}

/** Per channel: WhatsApp bubbles; SMS one message of at most two segments; email a letter with a greeting and a sign-off (channels/). Every one of them honours `asTyped`: a person's own words are never reflowed, rewritten or wrapped. Whatever else goes out carries no dash used as punctuation, except Ben's signed words (`verbatim`). */
export function render(
  channel: ReplyChannel,
  reply: string,
  opts: RenderOptions & { name?: string | null } = {},
): RenderResult {
  const keep = opts.verbatim ?? [];
  if (channel === 'sms')
    return renderSms(opts.asTyped ? reply : withoutDashPunctuation(bulletsAsProse(reply), keep), opts);
  if (channel === 'email')
    return renderEmail(opts.asTyped ? reply : withoutDashPunctuation(reply, keep), opts);
  return renderWhatsApp(reply, opts);
}

/**
 * What the composer is told when a render refuses for length, in the refusing channel's own
 * measure. Only SMS carries a character budget: the WhatsApp brief counts bubbles, and a character
 * number there is read by nobody.
 */
export type ShortenBrief =
  | {
      previous: string;
      channel: 'sms';
      measured: number;
      ceiling: number;
      charBudget: number;
      wideChars: string[];
    }
  | { previous: string; channel: Exclude<ReplyChannel, 'sms'>; measured: number; ceiling: number };

/**
 * A reply too long for its channel, described the way that channel counts: WhatsApp counts bubbles
 * against the ceiling, SMS counts segments against the two a single text message may use. Telling
 * the composer the other channel's numbers gives it no reason to shorten, so the retry fails too.
 * The SMS budget is the refusing text's own encoding: one character outside GSM 03.38 halves what
 * two segments hold, so a GSM7 number would send the shortened reply back over the ceiling again.
 * `wideChars` names those characters (an emoji, a ×), so the retry can drop them and get the room back.
 */
export function shortenBriefFor(
  channel: ReplyChannel,
  previous: string,
  rendered: RenderedBubble[],
): ShortenBrief {
  if (channel === 'sms') {
    const text = rendered[0]?.text ?? '';
    const multi = smsCost(text).encoding === 'ucs2' ? UCS2_MULTI : GSM7_MULTI;
    return {
      previous,
      channel,
      measured: smsSegmentCount(text),
      ceiling: SMS_MAX_SEGMENTS,
      charBudget: multi * SMS_MAX_SEGMENTS,
      wideChars: nonGsmChars(text),
    };
  }
  return { previous, channel, measured: countedBubbles(rendered), ceiling: BUBBLE_CEILING };
}

// ---------------------------------------------------------------- email

/** A reply's own closing "Thanks / Ben", once its line break is folded into a paragraph. */
const RE_REPLY_SIGN_OFF = /^thanks,?\s+ben\.?$/i;

/** The first name from a full name, for a greeting. Null when there is none, or only a placeholder such as "Unknown". */
export function firstNameOf(name: string | null | undefined): string | null {
  return greetingFirstName(name);
}

/**
 * A mark counts only where it hugs the words and no letter or digit sits outside it, so the
 * asterisks of a size such as 4*2 stay.
 */
const RE_BOLD_MARKS = /(?<![\w*])\*([^\s*](?:[^*\n]*[^\s*])?)\*(?![\w*])/g;

/** WhatsApp's bold marks taken off words that go as an email, where they would show as asterisks. */
export function withoutBoldMarks(text: string): string {
  return text.replace(RE_BOLD_MARKS, '$1');
}

/**
 * Email: the one reply as a letter, "Hi <first name>," the paragraphs, then the sign-off. One
 * bubble, because an email is one message. `asTyped` is a person's own words: the letter is what
 * they typed, line breaks and all, with no greeting and no sign-off put around it.
 */
export function renderEmail(
  reply: string,
  opts: RenderOptions & { name?: string | null } = {},
): RenderResult {
  if (opts.asTyped) {
    const typed = reply
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((l) => l.trimEnd())
      .join('\n')
      .trim();
    if (!typed) return { ok: false, reason: 'empty', bubbles: [] };
    return { ok: true, bubbles: [{ text: typed, gapMs: 0 }] };
  }
  const paragraphs = splitTrailingSignOff(reply)
    .body.split(/\n\s*\n+/)
    .map((p) => withoutBoldMarks(p.replace(/\s*\n\s*/g, ' ').trim()))
    .filter(Boolean);
  // A fixed line already closes with Ben's "Thanks / Ben"; the letter's own sign-off replaces it rather than doubling it.
  if (paragraphs.length > 1 && RE_REPLY_SIGN_OFF.test(paragraphs[paragraphs.length - 1]!)) paragraphs.pop();
  if (!paragraphs.length) return { ok: false, reason: 'empty', bubbles: [] };
  const first = firstNameOf(opts.name);
  const text = [`Hi ${first ?? 'there'},`, ...paragraphs, EMAIL_SIGN_OFF].join('\n\n');
  return { ok: true, bubbles: [{ text, gapMs: 0 }] };
}
