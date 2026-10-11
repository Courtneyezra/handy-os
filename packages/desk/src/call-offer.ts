/**
 * The call offer (rulings 250, 258, 259): a new job enquiry, once the customer has described the
 * job, is offered a call, now or one of the next free slots, or photos instead. The captain's
 * words, 28 Sep 2026: "Any new icoming traffic from sms, webform, whatsapp we need to offer them a
 * call first ... We recogise that the call is really what pushed conversions".
 *
 *   Who            a new job enquiry only (the conversation's intent is a quote request, no quote
 *                  sent to them and nothing booked on it yet), a returning customer's new job
 *                  included, since it is a new conversation; never a question about an existing job
 *                  or booking. WhatsApp and SMS, where they wrote. Not a customer who told us they
 *                  prefer text. And not one who has already rung us (ruling 259): "Callers who have
 *                  rang first do not need the call as its simply for the human touch point and not
 *                  necessarily to ask scoping questions". The offer is for a lead who has not
 *                  spoken to a person yet; it is not a scoping tool.
 *   When           once the customer has described the job, judged carefully (ruling 258): "When
 *                  to offer a call needs to be when the user has described the job(s) - but we
 *                  need to be careful when we gauge this is." The job is on the conversation in
 *                  the customer's own words and the basic location is known (founder lock 11 Oct
 *                  2026), including in the first reply. They are not still listing: not on a turn that adds a further job,
 *                  promises more, asks for a moment or says they are not ready. It does NOT wait
 *                  for Scoping to have nothing left to ask: that never happens live, so the offer
 *                  never fired. Remaining details are for the call, or later scoping, and are not a
 *                  reason to withhold it. While an offer is still to come or unanswered, Scoping
 *                  mentions no photo and asks for none.
 *   What           the one question that turn: "now" only where a call can ring, the next free
 *                  slots, or photos instead. The words are fixed lines, not the composer's, so the
 *                  commitment guard never refuses the offer itself; the days and times in them come
 *                  from the slot read on this run, so the date guard reads them as the desk's own.
 *   An answer      `readOfferAnswer`, in code: photos or a no is a decline, and the call is never
 *                  offered again in this job unless they ask; a time is that slot, booked; "now",
 *                  or a plain yes to an offer that included now, rings where a call can ring; any
 *                  other yes, or a time or day not among the slots, is asked which slot suits, so
 *                  nobody is rung unexpectedly. Anything else leaves the offer standing.
 *   No answer      one gentle nudge, call or photos, then nothing more. It goes after two quiet
 *                  hours and only between 8am and 8pm, from the clock pass: the one message the
 *                  clock sends a customer. Never on an offer more than a day old, and spent unsent
 *                  once call-first's own switch reads off.
 *
 * The state is kept on the conversation (`CaseFile.callOffer`), so the offer is made once a
 * conversation and a new job is a new conversation. With no `CallOfferDeps` handed to the desk
 * nothing here runs. When anybody is free for the call is the availability resolver's and ringing is
 * the call bridge's: both reach this file through `CallTimes` and the desk's own acts, never worked
 * out here.
 *
 * Lifted from handyservices-app `server/comms-v2/desk/call-offer.ts`. The moment the offer is made
 * was changed for ruling 258, which that file predates: it waited for Scoping's questions about the
 * job and the postcode to run out.
 */
import type { CaseFile, Party, Turn } from './case-file';
import { isCallOfferLine, type CallOfferLineKind, type FixedLine } from './fixed-lines';
import { isWithinClock, SOCIABLE_HOURS, ukParts } from './uk-clock';

export { isCallOfferLine, type CallOfferLineKind };

/** One time a call can be had, as the offer shows it. Read from the availability resolver, never worked out here. */
export interface CallSlot {
  startsAt: string;
  endsAt: string;
  /** The slot as a customer reads it, UK time: "Tuesday 30 September, 10:30am". */
  label: string;
}

/** What the free call times could be read as: the slots, or why they could not be read. */
export type NextCallSlots = { ok: true; slots: CallSlot[] } | { ok: false; reason: string };

/**
 * Where the call's times come from. The desk owns when the call is offered and what an answer to
 * the offer means; when anybody is free to take it is the availability resolver's
 * (@handy-os/scheduling), and ringing is the call bridge's. Both reach the desk through this.
 */
export interface CallTimes {
  /** Whether a call can ring at this instant: call hours, and nobody already on a bridged call. Never throws; a failed read is false. */
  nowCanRing(at: Date): Promise<boolean>;
  /** The next free slots after `at`, oldest first. */
  nextSlots(at: Date): Promise<NextCallSlots>;
}

/** How long an unanswered offer waits before its one nudge (design choice: the same two quiet hours as R11's question). */
export const CALL_OFFER_NUDGE_AFTER_MS = 2 * 60 * 60_000;
/** An offer older than this is never nudged: a day, the WhatsApp service window. */
export const CALL_OFFER_NUDGE_WITHIN_MS = 24 * 60 * 60_000;

/** Where the offer stands. `offered` until the customer answers it; a decline and a call taken are final for this conversation. */
export type CallOfferState = 'offered' | 'declined' | 'taken';

export interface CallOfferEvent {
  at: string;
  event:
    | 'offered'
    | 'nudged'
    | 'nudge_not_sent'
    | 'declined'
    | 'times_again'
    | 'rung_now'
    | 'slot_booked'
    | 'asked_after_decline'
    | 'ben_missed';
  /** What happened, in the desk's own words: never the customer's. */
  detail: string | null;
  turnId: string | null;
}

/** The call offer on a conversation (answer 250; the page's "Remembers the call offer"). */
export interface CallOffer {
  state: CallOfferState;
  offeredAt: string;
  /** The outbound turn that carried the offer. */
  offeredTurnId: string | null;
  /** Whether "now" was in the offer the customer last saw. */
  nowOffered: boolean;
  /** The slots the customer was last shown, oldest first. */
  slots: CallSlot[];
  /** When the one nudge went; null until it does. */
  nudgedAt: string | null;
  /** Why the one nudge could not go, once it was due; it is never tried again. */
  nudgeNotSent: string | null;
  /** How the call was taken: rung now, or a slot booked. */
  takenAs: 'now' | 'slot' | null;
  /** The bridge that rang Ben for a call now. */
  bridgeId: string | null;
  /** The slot booked for the call. */
  slotStartsAt: string | null;
  history: CallOfferEvent[];
}

/** What the desk is given to offer a call with; absent, no offer is made. */
export interface CallOfferDeps {
  /** Null while the offer may be made, else why not (call-first's own switch). */
  enabled(): Promise<string | null>;
  /** True only when call-first's own switch reads off, never on a failed read: a standing offer's nudge is then spent unsent. */
  switchedOff?(): boolean;
  /** The times a call can be had. */
  times: CallTimes;
}

// ---------------------------------------------------------------- the words

/** "Tuesday 30 September" and "10:30am" of a slot, on the UK clock; a time on the hour loses its ":00". */
function slotParts(slot: CallSlot): { day: string; time: string } {
  const [day, time] = slot.label.split(', ');
  return { day: day!, time: time!.replace(':00', '') };
}

function joinOr(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`;
}

/**
 * The slots as a customer reads them, a day named once: "Tuesday 30 September at 10:30am, 11am or
 * 11:30am", or across two days "Friday 2 October at 5pm or 5:30pm, or Monday 5 October at 8am".
 */
export function slotsInWords(slots: readonly CallSlot[]): string {
  const days: Array<{ day: string; times: string[] }> = [];
  for (const s of slots) {
    const { day, time } = slotParts(s);
    const last = days[days.length - 1];
    if (last && last.day === day) last.times.push(time);
    else days.push({ day, times: [time] });
  }
  const each = days.map((d) => `${d.day} about ${joinOr(d.times)}`);
  return each.length <= 1 ? (each[0] ?? '') : `${each.slice(0, -1).join(', ')}, or ${each[each.length - 1]}`;
}

/** The photos alternative every offer carries. */
export const PHOTOS_INSTEAD = "Or if it's easier, send a few photos here instead.";

function callWhen(nowOk: boolean, slots: readonly CallSlot[]): string {
  const times = slotsInWords(slots);
  return nowOk ? (times ? `${times}, or now if that suits` : 'now if that suits') : `${times}`;
}

/** The offer (answer 250): the call now where it can ring, the three slots, or photos. */
export function offerLineText(nowOk: boolean, slots: readonly CallSlot[]): string {
  return `Want me to give you a call? I could ring ${callWhen(nowOk, slots)}. ${PHOTOS_INSTEAD}`;
}

/** A question about whether we are a real person, answered with a call with Ben: now where it can ring, else the slots. */
export function realPersonLineText(nowOk: boolean, slots: readonly CallSlot[]): string {
  return `Want me to give you a call ${callWhen(nowOk, slots)}?`;
}

/** The one gentle nudge (answer 250: "call or photos"). */
export const CALL_OFFER_NUDGE_LINE = 'Just checking, fancy a quick call, or would photos be easier?';
/** A call now, rung. */
export const CALL_NOW_LINE = "Great, I'll give you a ring now.";

/** Which time suits, when "now" cannot ring or they said yes without one. */
export function pickLineText(slots: readonly CallSlot[], slotGone: boolean): string {
  return `${slotGone ? 'Sorry, that time has just gone. ' : ''}Which time suits you: ${slotsInWords(slots)}?`;
}

/** Ben missed the call and its one retry (ruling 250): he is on a job, and the customer picks a time. */
export function benOnAJobLineText(slots: readonly CallSlot[]): string {
  return `Sorry, I'm on a job right now. ${pickLineText(slots, false)} ${PHOTOS_INSTEAD}`;
}

/** The slot, booked. */
export function bookedLineText(slot: CallSlot): string {
  const { day, time } = slotParts(slot);
  return `Great, I'll ring you on ${day} about ${time}.`;
}

export function callOfferLine(kind: CallOfferLineKind, text: string): FixedLine {
  return { kind, text, kbId: null };
}

// ---------------------------------------------------------------- who is offered, and when

/** Turn kinds that ask us to wait: an offer then would ask them for something they have just put off. */
const QUIET_KINDS = new Set(['short_pause', 'promise_of_more', 'not_ready']);

/**
 * Whether this conversation is one the call is offered on at all: a new job enquiry by WhatsApp or
 * SMS, nothing sent to them as a quote nor booked, to a customer the desk may offer a call. Read before Scoping's photo
 * mention is decided, so no photo is asked for ahead of an offer still to come (CF13).
 */
export function offerableConversation(file: CaseFile, party: Party, turn: Turn): boolean {
  return !file.callOffer && callFirstConversation(file, party, turn);
}

export function callFirstConversation(file: CaseFile, party: Party, turn: Turn): boolean {
  if (file.intent !== 'quote_request') return false;
  // Nothing sent, accepted or booked on it: a quote Quoting has drafted for Ben to price is not one the customer has.
  if (file.stage !== 'first_contact' && file.stage !== 'scoping' && file.stage !== 'ready') return false;
  if (file.job.bookingRef) return false;
  return callFirstParty(file, party, turn);
}

/** Whether this customer may be offered a call on this turn at all: no offer yet, WhatsApp or SMS, and none of 259's or the text preference's bars. */
export function callOfferableParty(file: CaseFile, party: Party, turn: Turn): boolean {
  return !file.callOffer && callFirstParty(file, party, turn);
}

function callFirstParty(file: CaseFile, party: Party, turn: Turn): boolean {
  if (turn.channel !== 'whatsapp' && turn.channel !== 'sms') return false;
  return !party.prefersText && !hasRung(file, party) && party.role !== 'internal';
}

/**
 * Whether this customer has already rung us (ruling 259): they said so, the conversation opened on
 * their call, or a call of theirs is on it. Such a lead has had the human touch point the offer is
 * for, so it is never made.
 */
export function hasRung(file: CaseFile, party: Party): boolean {
  return (
    party.alreadyRung ||
    file.turns.some(
      (t) =>
        t.partyId === party.personId &&
        t.direction === 'inbound' &&
        (t.channel === 'call' || t.kind === 'call_transcript'),
    )
  );
}

/** Whether a photo ask waits for the offer: one is still to come on this conversation, or stands unanswered. */
export function photosWaitForOffer(file: CaseFile, party: Party, turn: Turn): boolean {
  return file.callOffer ? file.callOffer.state === 'offered' : offerableConversation(file, party, turn);
}

export interface OfferMoment {
  /** The job is described and confirmed on the conversation. */
  jobDescribed: boolean;
  /** Basic where is known; detailed address, photos and price scope may still be outstanding. */
  locationKnown: boolean;
  /** Scoping read this turn, so the job on the conversation is as this turn left it. Not asked at `ready`, where the job is already described and Scoping reads only an answer, a photo or a further job. */
  scoped: boolean;
  /** The customer is still listing what they want done: this turn added a further job (ruling 258, "not while they are mid-description"). */
  stillListing: boolean;
  /** The router's turn kind. */
  turnKind: string;
  /** Anything else that turn already carries after the reply, or held: the offer is then left to a later turn. */
  busy: boolean;
}

/** Why the offer is not made on this turn, or null when it is. */
export function notTheMoment(file: CaseFile, party: Party, turn: Turn, m: OfferMoment): string | null {
  if (!offerableConversation(file, party, turn)) return 'not a new job enquiry the call is offered on';
  if (!m.jobDescribed) return 'the job is not yet described';
  if (!m.locationKnown) return 'the basic location is not yet known';
  if (!m.scoped && file.stage !== 'ready') return 'Scoping did not read this turn';
  if (m.stillListing) return 'the customer is still listing what they want done (ruling 258)';
  if (QUIET_KINDS.has(m.turnKind)) return 'the customer asked us to wait';
  if (m.busy) return 'the reply already carries something else';
  return null;
}

/** Explicit emergencies get Ben immediately, rather than another scope question. Urgent timing alone is not an emergency. */
export function emergencyCallNeeded(text: string): boolean {
  return emergencySafetyAdvice(text) !== null;
}

/** Ruling 256's emergency categories and short safety advice, never an arrival or price promise. */
export function emergencySafetyAdvice(text: string): string | null {
  const clauses = text.split(/[.!?;,\n]|\b(?:but|and|however)\b/i);
  const affirmative = (pattern: RegExp): boolean =>
    clauses.some((clause) =>
      [...clause.matchAll(new RegExp(pattern.source, 'gi'))].some((match) => {
        const hazard = match[1] ?? match[0];
        const start = match.index + (match[1] ? match[0].lastIndexOf(hazard) : 0);
        const before = clause.slice(0, start);
        const after = clause.slice(start + hazard.length);
        return (
          !/\b(?:no|not|never|without|\w+n['’]t)\s+(?:(?:an?|any|currently|actually|really|longer|true|that|I|we|have|has|there|is|are)\s+)*$/i.test(
            before,
          ) &&
          !/^\s+(?:(?:is|are|was|were)\s+(?:not|never)|(?:isn|aren|wasn|weren)['’]t)\s+(?:happening|occurring|present|real|true|there)\b/i.test(
            after,
          )
        );
      }),
    );
  if (
    affirmative(
      /\bflood(?:ing|ed)?\b|\bburst (?:water )?pipe\b|\bwater (?:is )?(?:leak(?:ing)?|pouring|gushing)\b|\b(?:leaking|pouring|gushing) water\b/i,
    )
  )
    return 'If it is safe, turn off the water at the stopcock.';
  if (affirmative(/\b(?:sparking|exposed (?:electrical )?wires|burning smell)\b/i))
    return 'Keep clear of the electrical danger and call an electrician.';
  if (affirmative(/\b(?:cannot|can't|can’t) (?:secure|lock) (?:my |the |our )?(?:home|house|front door)\b/i))
    return 'Stay somewhere secure while Ben talks through the next steps.';
  if (
    affirmative(
      /\bno (?:running )?water\b(?!\s+(?:(?:is|was)\s+)?(?:leak|drip|spill|pour|gush|flood)\w*)/i,
    ) ||
    affirmative(/\bonly toilet\b[^.!?;,]*?\b(broken|blocked|out of (?:use|order)|not working)\b/i)
  )
    return 'Ben can talk through the next steps on the phone.';
  return affirmative(/\bemergency\b/i) ? 'Ben can talk through the next steps on the phone.' : null;
}

export interface OfferTimes {
  /** "Now" may be offered: call hours, and Ben not already on a bridged call. */
  nowOk: boolean;
  slots: CallSlot[];
  /** Why the slots could not be read, when they could not. */
  slotsUnread: string | null;
}

/** What an offer may put to the customer now. */
export async function offerTimes(at: Date, deps: CallOfferDeps): Promise<OfferTimes> {
  const read = await deps.times.nextSlots(at);
  return {
    nowOk: await deps.times.nowCanRing(at),
    slots: read.ok ? read.slots : [],
    slotsUnread: read.ok ? null : read.reason,
  };
}

// ---------------------------------------------------------------- the answer

export type OfferAnswer =
  | { kind: 'declined'; why: string }
  | { kind: 'slot'; slot: CallSlot }
  | { kind: 'now' }
  | { kind: 'later' }
  | { kind: 'another_time' }
  | { kind: 'yes' };

const RE_MEDIA_WORD = String.raw`(?:photos?|pics?|pictures?|images?|videos?|snaps?)`;
/** Photos chosen over the call, or the call turned down in words. A bare "no" is read last, after a time or "now". */
const RE_DECLINED = new RegExp(
  [
    String.raw`\b${RE_MEDIA_WORD}\b[^.?!\n]{0,40}\b(?:easier|better|instead|rather|prefer|simpler|quicker|fine)\b`,
    String.raw`\b(?:rather|prefer|easier|instead)\b[^.?!\n]{0,30}\b(?:${RE_MEDIA_WORD}|send|text|message|whats ?app)\b`,
    String.raw`\b(?:i'?ll|i will|will|can|let me|gonna|going to)\s+(?:just\s+)?(?:send|take|get)\b[^.?!\n]{0,20}\b${RE_MEDIA_WORD}\b`,
    String.raw`\b(?:no|not|don'?t|do not|rather not|no need (?:for|to))\s+(?:a\s+|to\s+|for\s+a\s+)?(?:call|ring|phone)(?![\s-]*(?:out|round))`,
  ].join('|'),
  'i',
);
const RE_BARE_NO = /^\s*(?:no|nah|nope|not really)(?:[\s,.!]*(?:thanks|thank you|ta|cheers))?[\s.!]*$/i;
const RE_YES =
  /^\s*(?:yes|yeah|yep|yup|ye|sure|ok|okay|please|go on|go for it|sounds good|that would be (?:great|good|helpful|lovely)|that'?d be (?:great|good|helpful|lovely)|great|perfect|lovely|brilliant|fine)\b/i;
const RE_DAY =
  /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tonight|tomorrow|weekend|(?:this|in the) (?:morning|afternoon|evening))\b/i;
/** A call asked of us in words addressed to us. Never a bare "a ring" or "the slot", which name things on the job. */
const RE_CALL_PHRASE =
  /\b(?:(?:call|ring|phone|bell) (?:me|us)|give (?:me|us) a (?:quick )?(?:call|ring|bell)|a ring back|call now|ring now)\b/;
/** The phrases of a yes to a call now, each an answer on its own. */
const RE_YES_PHRASE =
  /\b(?:go on|go ahead|right now|straight away|right away|that would be (?:great|good)|that'?d be (?:great|good)|sounds good|is good|is fine|i'?m free)\b/g;
/** Politeness that reads like a phrase: never a yes on its own. */
const RE_POLITE_PHRASE = /\bno (?:worries|problem)\b/g;
/** The only words a turn that rings may carry besides a call phrase and the phrases above: a yes, "now", and politeness. */
const YES_WORDS = new Set(['yes', 'yeah', 'yep', 'yup', 'sure', 'please', 'now', 'asap', 'works']);
const POLITE_WORDS = new Set([
  'ok',
  'okay',
  'can',
  'could',
  'you',
  'thanks',
  'thank',
  'ta',
  'cheers',
  'great',
  'perfect',
  'lovely',
  'brilliant',
  'fine',
]);
/** A short answer to the offer that puts the call off. */
const RE_PUT_OFF =
  /\b(?:not (?:right )?now|now (?:is(?:n'?t| not)|does(?:n'?t| not)|won'?t|would(?:n'?t| not))|can'?t (?:talk|speak|do) (?:right )?now|later|another time|busy (?:right )?now|at work)\b/;
const RE_NOT_A_GOOD_TIME = /\b(?:not|isn'?t|is not) (?:a )?(?:good|great) time\b/;
const SHORT_ANSWER_WORDS = 6;
/** Saying when they are free, in answer to a standing offer: "I'm free this evening", "tomorrow morning works for me", "any time after 5 is good". */
const RE_FREE_WHEN =
  /\b(?:free|around|available|about)\b|\b(?:works?|suits?|is (?:good|fine|best|better|ok|okay)|would be (?:good|fine|best|better))\b/;
const FREE_WHEN_WORDS = 9;

const normalised = (body: string) =>
  body
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/[^a-z0-9' ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Whether the turn is an unambiguous yes to a call now, the one reading that may ring Ben: once one
 * call phrase and the yes phrases are taken out, every word left is a yes, "now" or politeness, and a
 * yes is there (a call phrase, the router's callback read, or a yes word). Anything else in the turn,
 * a time, a day, a deferral or words about the job, and it does not ring. Thanks alone is not a yes.
 */
function ringsNow(text: string, callRead: boolean): boolean {
  let rest = normalised(text);
  const phrase = RE_CALL_PHRASE.test(rest);
  rest = rest.replace(RE_CALL_PHRASE, ' ').replace(RE_POLITE_PHRASE, ' ');
  const yesPhrase = new RegExp(RE_YES_PHRASE.source).test(rest);
  const words = rest.replace(RE_YES_PHRASE, ' ').split(' ').filter(Boolean);
  if (!words.every((w) => YES_WORDS.has(w) || POLITE_WORDS.has(w))) return false;
  return phrase || callRead || yesPhrase || words.some((w) => YES_WORDS.has(w));
}
const RE_ORDINAL: Array<[RegExp, number | 'last']> = [
  [/\b(?:first|1st|earliest)\b/i, 0],
  [/\b(?:second|2nd|middle)\b/i, 1],
  [/\b(?:third|3rd)\b/i, 2],
  [/\b(?:last|latest)\b/i, 'last'],
];
const RE_BARE_NUMBER = /^\s*(?:option\s*|number\s*)?([1-3])\s*[.!]?\s*(?:please)?\s*[.!]?\s*$/i;
/** A time as a customer types one: "10:30", "10.30am", "11am", "at 2", "half 10". */
const RE_TIME =
  /\b(?:(half)\s+(\d{1,2})|(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)|(\d{1,2})[:.](\d{2})|at\s+(\d{1,2})(?![\d:.]))\b/gi;
function callTimeWords(text: string): string {
  return text.replace(/\babout\s+(?=\d)/gi, 'at ').replace(/^\s*(\d{1,2})\s*([.!]?)\s*$/, 'at $1$2');
}
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
/** What a slot pick names: a time, a day or an ordinal, taken out before `slotPickOnly` reads the rest. */
const RE_SLOT_NAMING = new RegExp(
  `\\b(?:${WEEKDAYS.join('|')}|today|tomorrow|first|1st|earliest|second|2nd|middle|third|3rd|last|latest)\\b`,
  'gi',
);
/** The words around a slot pick besides a yes and politeness: "the first one", "11am works for me", "can you do 11am?". */
const SLOT_WORDS = new Set([
  'the',
  'one',
  'at',
  'on',
  'for',
  'me',
  'suits',
  'that',
  'option',
  'number',
  'would',
  'be',
  'good',
  'do',
  'take',
  'speak',
  "i'll",
]);

/** Whether the turn is only a slot picked: a bare 1, 2 or 3, or once one call phrase and the time, day or ordinal is out, every word left is a yes, politeness or a slot word. */
function slotPickOnly(text: string): boolean {
  text = callTimeWords(text);
  if (RE_BARE_NUMBER.test(text)) return true;
  const rest = normalised(text.replace(RE_TIME, ' ').replace(RE_SLOT_NAMING, ' '))
    .replace(RE_CALL_PHRASE, ' ')
    .replace(RE_POLITE_PHRASE, ' ')
    .replace(RE_YES_PHRASE, ' ');
  return rest
    .split(' ')
    .filter(Boolean)
    .every((w) => YES_WORDS.has(w) || POLITE_WORDS.has(w) || SLOT_WORDS.has(w));
}

/** Every hour and minute the text names, each with whether it said am or pm. */
function timesIn(text: string): Array<{ hour: number; minute: number; meridiem: 'am' | 'pm' | null }> {
  text = callTimeWords(text);
  const out: Array<{ hour: number; minute: number; meridiem: 'am' | 'pm' | null }> = [];
  for (const m of Array.from(text.matchAll(RE_TIME))) {
    if (m[1]) out.push({ hour: Number(m[2]), minute: 30, meridiem: null });
    else if (m[3])
      out.push({
        hour: Number(m[3]),
        minute: Number(m[4] ?? 0),
        meridiem: m[5]!.toLowerCase().startsWith('a') ? 'am' : 'pm',
      });
    else if (m[6]) out.push({ hour: Number(m[6]), minute: Number(m[7]), meridiem: null });
    else if (m[8]) out.push({ hour: Number(m[8]), minute: 0, meridiem: null });
  }
  return out.filter((t) => t.hour >= 0 && t.hour <= 23 && t.minute >= 0 && t.minute < 60);
}

/** Whether a slot starts at the time named: am and pm as said, else the working-day reading of a bare hour (2 is 2pm). */
function slotAt(slot: CallSlot, t: { hour: number; minute: number; meridiem: 'am' | 'pm' | null }): boolean {
  const p = ukParts(new Date(slot.startsAt));
  if (p.minute !== t.minute) return false;
  const hour =
    t.meridiem === 'pm' && t.hour < 12 ? t.hour + 12 : t.meridiem === 'am' && t.hour === 12 ? 0 : t.hour;
  if (t.meridiem) return p.hour === hour;
  return p.hour === hour || (hour >= 1 && hour <= 7 && p.hour === hour + 12);
}

/** The offered slots on the UK day the words name (a weekday, today or tomorrow), every one when they name none. */
function slotsOnNamedDay(text: string, slots: readonly CallSlot[], now: Date): readonly CallSlot[] {
  const weekday = WEEKDAYS.findIndex((d) => new RegExp(`\\b${d}\\b`, 'i').test(text));
  const relative = /\btoday\b/i.test(text) ? 0 : /\btomorrow\b/i.test(text) ? 1 : null;
  if (weekday < 0 && relative === null) return slots;
  const dayOf = (d: Date) => {
    const p = ukParts(d);
    return `${p.year}-${p.month}-${p.day}`;
  };
  const named = relative === null ? null : dayOf(new Date(now.getTime() + relative * 86_400_000));
  return slots.filter((s) => {
    const at = new Date(s.startsAt);
    return (weekday < 0 || ukParts(at).weekday === weekday) && (named === null || dayOf(at) === named);
  });
}

/** The one slot of those offered the words pick, or null: a time or an ordinal, only ever on the day they name if they name one, or a bare 1, 2 or 3. */
export function pickedSlot(
  text: string,
  allSlots: readonly CallSlot[],
  now: Date = new Date(),
): CallSlot | null {
  if (!allSlots.length) return null;
  const bare = RE_BARE_NUMBER.exec(text);
  if (bare) return allSlots[Number(bare[1]) - 1] ?? null;
  const slots = slotsOnNamedDay(text, allSlots, now);
  const times = timesIn(text);
  if (times.length) {
    const matching = slots.filter((s) => times.some((t) => slotAt(s, t)));
    return matching.length === 1 ? matching[0]! : null;
  }
  for (const [re, index] of RE_ORDINAL) {
    if (re.test(text)) return (index === 'last' ? slots[slots.length - 1] : slots[index]) ?? null;
  }
  return null;
}

/**
 * What the customer's turn says to an offer that stands, read in code: a time among the slots they
 * were shown, picked in a short answer (`slotPickOnly`), "now", photos or a no, a time or day not among those shown, a yes, or nothing about the
 * call at all (null). `callRead` is the router reading a call asked for or accepted on the turn; a
 * photo sent without the call named is photos chosen. A no declines only standing alone or with thanks.
 * "now" and a yes, the two answers that can ring Ben, are read only from an unambiguous yes to a call
 * now (`ringsNow`); any other turn naming a call to us, or a short answer putting it off, is not now or
 * another time, answered with the slots, as is a short pick of a time or day none of them fall on; anything else leaves the offer standing, so nobody is rung
 * unexpectedly.
 */
export function readOfferAnswer(
  text: string,
  offer: Pick<CallOffer, 'slots' | 'nowOffered'>,
  opts: { callRead?: boolean; media?: boolean; now?: Date } = {},
): OfferAnswer | null {
  const body = text.trim();
  if (RE_DECLINED.test(body)) return { kind: 'declined', why: 'they chose photos or turned the call down' };
  const namesTheCall = !!opts.callRead || RE_CALL_PHRASE.test(normalised(body));
  const pickOnly = slotPickOnly(body);
  const slot = pickOnly ? pickedSlot(body, offer.slots, opts.now) : null;
  if (slot) return { kind: 'slot', slot };
  if (opts.media && !namesTheCall) return { kind: 'declined', why: 'they sent photos instead' };
  if (RE_BARE_NO.test(body)) return { kind: 'declined', why: 'they said no to the call' };
  if (ringsNow(body, !!opts.callRead))
    return { kind: /\b(?:now|straight away|right away)\b/.test(normalised(body)) ? 'now' : 'yes' };
  const said = normalised(body);
  const otherTime = timesIn(body).length > 0 || RE_DAY.test(body);
  const short = said.split(' ').length <= SHORT_ANSWER_WORDS;
  const shortAnswer = short && (RE_PUT_OFF.test(said) || (otherTime && RE_YES.test(body)));
  // Saying when they are free is an answer to the offer, never a time for a visit: "I'm free this evening" names a
  // time for the call that is not among the slots, so they are shown the slots (the journey catalogue of 4 Oct 2026,
  // ranked fix 7, where it was read as a visit time and the reply about it refused).
  const freeThen = otherTime && said.split(' ').length <= FREE_WHEN_WORDS && RE_FREE_WHEN.test(said);
  if (namesTheCall || shortAnswer || freeThen || (pickOnly && otherTime) || RE_NOT_A_GOOD_TIME.test(said))
    return { kind: otherTime ? 'another_time' : 'later' };
  return null;
}

// ---------------------------------------------------------------- the record

function event(
  offer: CallOffer,
  at: Date,
  e: CallOfferEvent['event'],
  detail: string | null,
  turnId: string | null,
): void {
  offer.history.push({ at: at.toISOString(), event: e, detail, turnId });
}

/** The offer, recorded once the reply carrying it has gone. */
export function recordOffer(
  file: CaseFile,
  input: { at: Date; turnId: string | null; nowOffered: boolean; slots: CallSlot[] },
): CallOffer {
  const offer: CallOffer = {
    state: 'offered',
    offeredAt: input.at.toISOString(),
    offeredTurnId: input.turnId,
    nowOffered: input.nowOffered,
    slots: input.slots,
    nudgedAt: null,
    nudgeNotSent: null,
    takenAs: null,
    bridgeId: null,
    slotStartsAt: null,
    history: [],
  };
  event(
    offer,
    input.at,
    'offered',
    `${input.nowOffered ? 'now, ' : ''}${input.slots.length} slot${input.slots.length === 1 ? '' : 's'}, or photos`,
    input.turnId,
  );
  file.callOffer = offer;
  return offer;
}

export function recordDeclined(offer: CallOffer, at: Date, why: string, turnId: string): void {
  offer.state = 'declined';
  event(offer, at, 'declined', why, turnId);
}

export function recordTimesAgain(
  offer: CallOffer,
  at: Date,
  slots: CallSlot[],
  why: string,
  turnId: string,
): void {
  offer.slots = slots;
  offer.nowOffered = false;
  event(offer, at, 'times_again', why, turnId);
}

export function recordRungNow(offer: CallOffer, at: Date, bridgeId: string, turnId: string): void {
  offer.state = 'taken';
  offer.takenAs = 'now';
  offer.bridgeId = bridgeId;
  event(offer, at, 'rung_now', `bridge ${bridgeId}`, turnId);
}

export function recordSlotBooked(offer: CallOffer, at: Date, slot: CallSlot, turnId: string): void {
  offer.state = 'taken';
  offer.takenAs = 'slot';
  offer.slotStartsAt = slot.startsAt;
  event(offer, at, 'slot_booked', slot.label, turnId);
}

/** A call asked for after they declined the offer: noted once a turn, and the callback path answers it as ever. */
export function recordAskedAfterDecline(offer: CallOffer, at: Date, turnId: string): void {
  if (offer.history.some((h) => h.event === 'asked_after_decline' && h.turnId === turnId)) return;
  event(offer, at, 'asked_after_decline', 'they asked for a call after choosing photos', turnId);
}

/** Ben missed the call and its retry: the offer stands again on the slots the customer was just shown. */
export function recordBenMissed(offer: CallOffer, at: Date, slots: CallSlot[], turnId: string): void {
  if (offer.history.some((h) => h.event === 'ben_missed' && h.turnId === turnId)) return;
  offer.state = 'offered';
  offer.takenAs = null;
  offer.nowOffered = false;
  offer.slots = slots;
  event(offer, at, 'ben_missed', 'Ben missed the call and its retry: which time suits', turnId);
}

export function recordNudge(
  offer: CallOffer,
  at: Date,
  sent: { turnId: string | null } | { notSent: string },
): void {
  if ('notSent' in sent) {
    offer.nudgeNotSent = sent.notSent;
    event(offer, at, 'nudge_not_sent', sent.notSent, null);
    return;
  }
  offer.nudgedAt = at.toISOString();
  event(offer, at, 'nudged', null, sent.turnId);
}

// ---------------------------------------------------------------- the nudge

/** Why the one nudge can never be due on this file however long it waits, or null while it still can be. */
export function nudgeNeverDue(file: CaseFile, now: Date): string | null {
  const offer = file.callOffer;
  if (!offer || offer.state !== 'offered') return 'no offer stands unanswered';
  if (offer.nudgedAt || offer.nudgeNotSent) return 'the one nudge has already been spent';
  const since = Date.parse(offer.offeredAt);
  if (file.turns.some((t) => t.direction === 'inbound' && Date.parse(t.at) > since))
    return 'the customer has written since the offer';
  if (now.getTime() - since > CALL_OFFER_NUDGE_WITHIN_MS) return 'the offer is more than a day old';
  return null;
}

/**
 * Why the one nudge is not due at `now`, or null when it is: an offer standing unanswered, never
 * nudged, no word from the customer since it went, two quiet hours gone, and a sociable hour.
 */
export function nudgeNotDue(file: CaseFile, now: Date): string | null {
  const never = nudgeNeverDue(file, now);
  if (never) return never;
  const since = Date.parse(file.callOffer!.offeredAt);
  if (now.getTime() - since < CALL_OFFER_NUDGE_AFTER_MS) return 'two quiet hours have not passed';
  if (!isWithinClock(now, SOCIABLE_HOURS)) return 'outside 8am to 8pm';
  return null;
}
