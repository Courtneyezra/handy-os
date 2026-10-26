/**
 * The call offer (rulings 250, 258, 259). Customer timing and emergency behavior are owned by
 * README.md, "Notification and message tone". The captain's
 * words, 28 Sep 2026: "Any new icoming traffic from sms, webform, whatsapp we need to offer them a
 * call first ... We recogise that the call is really what pushed conversions".
 *
 *   Who            a new job enquiry only (the conversation's intent is a quote request, no quote
 *                  sent to them and nothing booked on it yet), a returning customer's new job
 *                  included, since it is a new conversation; never a question about an existing job
 *                  or booking. WhatsApp and SMS, where they wrote. Not a customer who told us they
 *                  prefer text or asked for a price once basic job and location evidence exists,
 *                  unless safety unknowns or an explicit call request require the call path.
 *                  And not one who has already rung us (ruling 259): "Callers who have
 *                  rang first do not need the call as its simply for the human touch point and not
 *                  necessarily to ask scoping questions". The offer is for a lead who has not
 *                  spoken to a person yet; it is not a scoping tool.
 *   When           `notTheMoment` gates the ordinary offer. The desk handles explicit call
 *                  requests and emergencies before that gate; an existing offer must not block
 *                  emergency escalation. While an offer is still to come or unanswered, Scoping
 *                  mentions no photo and asks for none, so evidence intake cannot delay the call.
 *   What           the one question that turn: a soft call-only invitation, "now" only where a
 *                  call can ring. No clock menus or photo request. The fixed words are not the
 *                  composer's, so the commitment guard never refuses the offer itself.
 *   An answer      `readOfferAnswer`, in code: photos or a no is a decline, and the call is never
 *                  offered again in this job unless they ask; an explicit matching time can book
 *                  a checked slot; without a named day only today's hidden slots can match,
 *                  and bare numbers cannot select an unseen slot; "now",
 *                  or a plain yes to an offer that included now, rings where a call can ring; a yes
 *                  to a named morning books its first free morning slot, otherwise asks when suits.
 *                  A time that cannot be booked goes to Ben to arrange, so nobody is rung unexpectedly. The quote continues independently.
 *   No answer      one gentle call-only nudge, then nothing more. It goes after two quiet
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
import { asksForCall, bareQuoteRequest } from './lexicon';
import { recordedScope } from './scoping';
import { isWithinClock, OFFICE_HOURS, SOCIABLE_HOURS, ukParts } from './uk-clock';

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
  nextSlots(at: Date, requested?: boolean): Promise<NextCallSlots>;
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
    | 'ben_missed'
    | 'customer_missed';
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
  /** Whether ringing now was available when the standing offer was recorded. */
  nowOffered: boolean;
  /** Free callback times last checked, oldest first; the invitation never lists a menu. Older offers may have shown these. */
  slots: CallSlot[];
  /** False for call-only invitations: a bare number/ordinal cannot pick a time they never saw. Absent on older menu offers. */
  slotMenuShown?: boolean;
  /**
   * The UK day (YYYY-MM-DD) of the working morning an out-of-hours offer named ("Shall I give you a
   * ring on Monday morning?"): a plain yes books that morning's first free slot. Absent otherwise.
   */
  morningOf?: string;
  /** An emergency's offer (ruling 256): a yes rings Ben at any hour. Absent otherwise. */
  emergency?: boolean;
  /**
   * The emergency's reply pushed them to ring us instead of asking (ruling 279): only their next
   * message can take it, and only by asking us to ring them. Absent otherwise.
   */
  ringUs?: boolean;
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

export function offerLineText(nowOk: boolean, _slots: readonly CallSlot[]): string {
  return nowOk ? 'Fancy a quick call? We can ring you now if that suits.' : 'Fancy a quick call?';
}

export function realPersonLineText(nowOk: boolean, _slots: readonly CallSlot[]): string {
  return nowOk ? 'Want a quick call with Ben? He can ring now if that suits.' : 'Want a quick call with Ben?';
}

/** The one gentle call nudge. */
export const CALL_OFFER_NUDGE_LINE = 'Just checking, fancy a quick call?';
/** A call now, rung. */
export const CALL_NOW_LINE = "OK, we'll give you a ring now.";
/** The customer missed Ben's call and their WhatsApp window is open (ruling 250, the captain 23 Oct 2026). */
export const CUSTOMER_MISSED_LINE =
  'Sorry we missed you, when suits for a call? Or send us some photos or a quick video here.';
/** A missed inbound call from a customer whose WhatsApp window is open. */
export const INBOUND_MISSED_LINE =
  'Sorry we missed your call, when suits for a call back? Or send us some photos or a quick video here.';
/**
 * The call that rides on an emergency's safety advice (ruling 256): offered at once, at any hour, and
 * rung on a yes (the captain, 23 Oct 2026: "(a) Offer then ring"; the signed emergency-any-hour journey).
 * Where the business has a number of its own the reply pushes them to ring us instead (ruling 279,
 * `ringUsLineText`), so they are not asked two opposite things; this goes only where it has none.
 */
export const EMERGENCY_OFFER_LINE = 'We can ring you right now to talk you through it. Shall we?';
/** An emergency when Ben could not be rung: the advice stands and we pick it up (rulings 89, 269). */
export const EMERGENCY_UNBRIDGED_LINE = "We'll pick this up as soon as we can.";

/** Ask when suits after consent, without listing a clock menu. */
export function pickLineText(_slots: readonly CallSlot[], slotGone: boolean): string {
  return `${slotGone ? 'Sorry, that time has just gone. ' : ''}When would suit you for a quick call?`;
}

/** Ben missed the call and its one retry (ruling 250): he is on a job, and the customer picks a time. */
export function benOnAJobLineText(_slots: readonly CallSlot[]): string {
  return "Sorry, we're on a job right now. When would suit you for a quick call?";
}

/** The slot, booked. */
export function bookedLineText(slot: CallSlot): string {
  const { day, time } = slotParts(slot);
  return `OK, we'll ring you on ${day} about ${time}.`;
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
  return !file.callOffer && callFirstConversation(file, party, turn) && !priceBeforeCall(file, turn);
}

const RE_PRICE_REQUEST =
  /\b(?:(?:need|want|after|looking for|like|give me|send me|get me|have|get)\s+(?:just\s+|only\s+)?(?:an?\s+|the\s+|some\s+)?(?:rough\s+|quick\s+|ballpark\s+)?(?:price|quote|quotation|estimate|pricing)\b|(?:can|could|would|will) you\s+(?:please\s+)?quote\b|please quote\b|(?:price|quote|quotation|estimate)\s+(?:for\b|to\b|please\b)|how much(?:\s+(?:would|will|does|is|for|to|roughly|please)\b|(?=\s*[?!.]|\s*$))|what(?:['’]s| is| would| will| does)\b[^.!?\n]{0,40}\b(?:cost|price)\b)/gi;

function requestsPrice(text: string): boolean {
  if (bareQuoteRequest(text)) return true;
  return [...text.matchAll(RE_PRICE_REQUEST)].some(
    (match) => !/\b(?:don['’]?t|do not|not|never|no longer|already)\s*$/i.test(text.slice(0, match.index)),
  );
}

const RE_TALK_REQUEST =
  /\b(?:can|could|may) (?:i|we) (?:talk|speak|chat)\b|\b(?:talk|speak|chat) (?:to|with) (?:you|ben|someone)\b/i;

/** A customer's explicit price request takes priority once the job and basic where are known. */
export function priceBeforeCall(file: CaseFile, turn: Turn): boolean {
  if (asksForCall(turn.body) || RE_TALK_REQUEST.test(turn.body) || emergencyCallNeeded(turn.body))
    return false;
  if (!file.job.location?.trim()) return false;
  const inbound = [...file.turns, turn].filter(
    (t) => t.direction === 'inbound' && t.partyId === turn.partyId,
  );
  if (!file.job.type?.trim() && !inbound.some((t) => t.media.length > 0)) return false;
  if (recordedScope(file)?.assessment.unknowns.some((unknown) => unknown.affects.includes('safety')))
    return false;
  for (const previous of inbound.toReversed()) {
    if (asksForCall(previous.body) || RE_TALK_REQUEST.test(previous.body)) return false;
    if (requestsPrice(previous.body)) return true;
  }
  return false;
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
 * for, so it is never made. A voicemail is not that touch point: nobody spoke to them on it.
 */
export function hasRung(file: CaseFile, party: Party): boolean {
  return (
    party.alreadyRung ||
    file.turns.some(
      (t) =>
        t.partyId === party.personId &&
        t.direction === 'inbound' &&
        !t.voicemail &&
        (t.channel === 'call' || t.kind === 'call_transcript'),
    )
  );
}

/** Whether a photo ask waits for the offer: one is still to come on this conversation, or stands unanswered. */
export function photosWaitForOffer(file: CaseFile, party: Party, turn: Turn): boolean {
  if (priceBeforeCall(file, turn)) return false;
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
  return emergencyOf(text)?.advice ?? null;
}

/** Ruling 256's short advice, by what each is for: never an arrival or price promise. */
export const EMERGENCY_ADVICE = {
  water: 'If it is safe, turn off the water at the stopcock.',
  electrical: 'Keep clear of the electrical danger and call an electrician.',
  security:
    "If anyone's still around, ring 999 first. Stay somewhere secure and we'll talk you through the next steps.",
  call: 'We can talk you through the next steps on the phone.',
} as const;

/** Which of ruling 256's emergencies the words name, by what the advice for it is about. */
export type EmergencyAdviceKind = 'water' | 'electrical' | 'security' | 'no_water' | 'locked_out' | 'other';

/** Ruling 256's emergency the words name, with its short safety advice, or null. */
export function emergencyOf(text: string): { kind: EmergencyAdviceKind; advice: string } | null {
  const clauses = text.split(/[.!?;,\n]|\b(?:but|and|however)\b/i);
  const affirmative = (pattern: RegExp): boolean =>
    clauses.some((clause) =>
      [...clause.matchAll(new RegExp(pattern.source, 'gi'))].some((match) => {
        const hazard = match[1] ?? match[0];
        const start = match.index + (match[1] ? match[0].lastIndexOf(hazard) : 0);
        const before = clause.slice(0, start);
        const after = clause.slice(start + hazard.length);
        // A negation reaches every hazard it lists: "not hot or sparking" says neither (the sweep's s012).
        return (
          !/\b(?:no|not|never|nothing|without|\w+n['’]t)\s+(?:(?:an?|any|currently|actually|really|longer|true|that|I|we|have|has|there|is|are)\s+)*(?:[\w'’-]+\s+(?:or|nor)\s+(?:an?\s+|any\s+)?)*$/i.test(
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
      /\bflood(?:ing|ed)?\b|\bburst (?:water )?pipe\b|\bwater(?:['’]s| is)? (?:leak(?:ing)?|pouring|gushing)\b|\b(?:leaking|pouring|gushing) water\b|\b(?:water|leak\w*|dripping|pouring)\b[^.!?;\n]*\bthrough (?:the |my |our )?(?:\w+ )?ceiling\b/i,
    )
  )
    return { kind: 'water', advice: EMERGENCY_ADVICE.water };
  if (affirmative(/\b(?:sparking|exposed (?:electrical )?wires|burning smell)\b/i))
    return { kind: 'electrical', advice: EMERGENCY_ADVICE.electrical };
  if (
    affirmative(/\b(?:cannot|can't|can’t) (?:secure|lock) (?:my |the |our )?(?:home|house|front door)\b/i) ||
    affirmative(/\b(?:(?:had|been) (?:a )?break[- ]?in|broken into|burgled|tried to break in)\b/i) ||
    affirmative(
      /\b(?:front|back|outside|external) door\b[^.!?;\n]*\b(?:won['’]?t|will not|doesn['’]?t|does not|can['’]?t|cannot) (?:lock|shut|close)\b/i,
    )
  )
    return { kind: 'security', advice: EMERGENCY_ADVICE.security };
  const onThePhone = EMERGENCY_ADVICE.call;
  if (
    affirmative(
      /\bno (?:running )?water\b(?!\s+(?:(?:is|was)\s+)?(?:leak|drip|spill|pour|gush|flood)\w*)/i,
    ) ||
    affirmative(
      /\bonly toilet\b[^.!?;,]*?\b(broken|blocked|out of (?:use|order)|not working|(?:won['’]?t|will not|doesn['’]?t|does not) flush|not flushing)\b/i,
    )
  )
    return { kind: 'no_water', advice: onThePhone };
  // A lock-out is an emergency with a call (the captain, 23 Oct 2026: "(b) Treat a lock-out as an emergency with a call").
  if (
    affirmative(
      /\blocked (?:myself |ourselves |us )?out\b|\b(?:can['’]?t|cannot) get (?:back )?in(?:to)? (?:the |my |our )?(?:house|home|flat)\b/i,
    )
  )
    return { kind: 'locked_out', advice: onThePhone };
  return affirmative(/\bemergency\b/i) ? { kind: 'other', advice: onThePhone } : null;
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
  /\b(?:not (?:right )?now|now (?:is(?:n'?t| not)|does(?:n'?t| not)|won'?t|would(?:n'?t| not))|can'?t (?:talk|speak|do) (?:right )?now|another time|busy (?:right )?now|at work)\b/;
const RE_CALL_DELAY =
  /\b(?:later|after work|when (?:i|we) (?:get|am|are|arrive) home|when i['’]?m home|in (?:[a-z0-9-]+\s+){1,5}(?:hours?|minutes?|mins?))\b/i;
const RE_ROUTINE_TIMING =
  /\b(?:today|tomorrow|later|tonight|morning|afternoon|evening|hours?|minutes?|mins?|ago|monday|tuesday|wednesday|thursday|friday|saturday|sunday|after|when|since|until|not (?:right )?now|another time)\b/i;
const RE_TIMING_START =
  /^(?:(?:yes|yeah|yep|sure|ok|okay|maybe)(?: please)?[, ]+)?(?:but )?(?:(?:can|could) we do )?(?:in\b|at\b|later\b|tonight\b|tomorrow\b|monday\b|tuesday\b|wednesday\b|thursday\b|friday\b|saturday\b|sunday\b|this\b|after work\b|when (?:i|we)\b)/i;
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
/** A time as a customer types one: "10:30", "10.30am", "11am", "at 2", "half 10". */
const RE_TIME =
  /\b(?:(half)\s+(\d{1,2})|(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)|(\d{1,2})[:.](\d{2})|at\s+(\d{1,2})(?![\d:.]))\b/gi;
function callTimeWords(text: string): string {
  return text.replace(/\babout\s+(?=\d)/gi, 'at ').replace(/^\s*(\d{1,2})\s*([.!]?)\s*$/, 'at $1$2');
}
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
/** Day and ordinal words recognised as callback answers, never as numbered booking choices. */
const RE_SLOT_NAMING = new RegExp(
  `\\b(?:${WEEKDAYS.join('|')}|today|tomorrow|first|1st|earliest|second|2nd|middle|third|3rd|last|latest)\\b`,
  'gi',
);
/** The words allowed around a requested clock time besides a yes and politeness. */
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
  'better',
  'be',
  'good',
  'do',
  'take',
  'speak',
  'morning',
  'afternoon',
  'evening',
  "i'll",
]);

/** Whether removing the call phrase, clock time and day leaves only consent, politeness or callback words. Bare hours are clock times, never menu positions. */
function slotPickOnly(text: string): boolean {
  text = callTimeWords(text);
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
function slotsOnNamedDay(
  text: string,
  slots: readonly CallSlot[],
  now: Date,
  defaultToday = false,
): readonly CallSlot[] {
  const weekday = WEEKDAYS.findIndex((d) => new RegExp(`\\b${d}\\b`, 'i').test(text));
  const relative = /\btoday\b/i.test(text)
    ? 0
    : /\btomorrow\b/i.test(text)
      ? 1
      : defaultToday && weekday < 0
        ? 0
        : null;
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

/** Match a requested clock time to exactly one resolver candidate, restricted to the named day when present. Ordinal menu choices are not accepted. */
export function pickedSlot(
  text: string,
  allSlots: readonly CallSlot[],
  now: Date = new Date(),
): CallSlot | null {
  if (!allSlots.length) return null;
  const slots = slotsOnNamedDay(text, allSlots, now);
  const times = timesIn(text);
  if (!times.length && /\b(?:morning|afternoon|evening)\b/i.test(text) && RE_DAY.test(text)) {
    const period = slots.filter((slot) => {
      const hour = ukParts(new Date(slot.startsAt)).hour;
      return /\bmorning\b/i.test(text)
        ? hour < 12
        : /\bafternoon\b/i.test(text)
          ? hour >= 12 && hour < 17
          : hour >= 17;
    });
    return period[0] ?? null;
  }
  if (!times.length && RE_DAY.test(text)) return slots[0] ?? null;
  if (times.length) {
    const matching = slots.filter((s) => times.some((t) => slotAt(s, t)));
    return matching.length === 1 ? matching[0]! : null;
  }
  return null;
}

/**
 * Read consent or a requested clock time against the standing offer's resolver candidates.
 * A short time answer books only one unambiguous match; bare hours are clock times, never menu
 * positions. Hidden future slots require a customer-selected day.
 * Photos or a no decline. Only unambiguous consent can ring now (`ringsNow`). Other callback
 * requests ask when suits; an unmatched time is returned for Ben to arrange. Anything else
 * leaves the offer standing, so nobody is rung unexpectedly.
 */
export function readOfferAnswer(
  text: string,
  offer: Pick<CallOffer, 'slots' | 'nowOffered' | 'slotMenuShown'>,
  opts: { callRead?: boolean; media?: boolean; now?: Date; emergency?: boolean } = {},
): OfferAnswer | null {
  const sentences = text.split(/(?<=[.!?])\s+|\n+/).filter((sentence) => sentence.trim());
  const explicitYes = sentences.some((sentence) => /^\s*(?:yes|yeah|yep|yup|sure)\b/i.test(sentence));
  const photosInstead =
    opts.media &&
    !opts.callRead &&
    !explicitYes &&
    !sentences.some((sentence) => RE_CALL_PHRASE.test(normalised(sentence)) || ringsNow(sentence, false));
  const answers = sentences.map((sentence) =>
    readOfferSentence(sentence, offer, {
      now: opts.now,
      callRead: sentences.length === 1 ? opts.callRead : RE_CALL_PHRASE.test(normalised(sentence)),
    }),
  );
  const declined = answers.find((answer) => answer?.kind === 'declined');
  if (declined) return declined;
  if (photosInstead) return { kind: 'declined', why: 'they sent photos instead' };
  const consent =
    answers.find((answer) => answer?.kind === 'now' || answer?.kind === 'yes') ??
    (explicitYes ? { kind: 'yes' as const } : null);
  if (consent) {
    const timed = answers.find(
      (answer) => answer?.kind === 'slot' || answer?.kind === 'another_time' || answer?.kind === 'later',
    );
    if (timed) return timed;
    if (
      !opts.emergency &&
      (RE_ROUTINE_TIMING.test(text) || RE_CALL_DELAY.test(text) || timesIn(text).length > 0)
    )
      return { kind: 'later' };
    return consent;
  }
  return (
    answers.find((answer) => answer?.kind === 'later' || answer?.kind === 'another_time') ??
    answers.find((answer) => answer?.kind === 'slot') ??
    null
  );
}

function readOfferSentence(
  text: string,
  offer: Pick<CallOffer, 'slots' | 'nowOffered' | 'slotMenuShown'>,
  opts: { callRead?: boolean; now?: Date },
): OfferAnswer | null {
  const body = text.trim();
  if (RE_DECLINED.test(body)) return { kind: 'declined', why: 'they chose photos or turned the call down' };
  const namesTheCall = !!opts.callRead || RE_CALL_PHRASE.test(normalised(body));
  const pickOnly = slotPickOnly(body);
  const namesTime = timesIn(body).length > 0;
  const now = opts.now ?? new Date();
  const candidates =
    offer.slotMenuShown === false ? slotsOnNamedDay(body, offer.slots, now, true) : offer.slots;
  const slot =
    pickOnly && (offer.slotMenuShown !== false || namesTime || RE_DAY.test(body))
      ? pickedSlot(body, candidates, now)
      : null;
  if (slot) return { kind: 'slot', slot };
  if (RE_BARE_NO.test(body)) return { kind: 'declined', why: 'they said no to the call' };
  const timingAnswer =
    RE_TIMING_START.test(body) &&
    !/\b(?:started|began|broke|happened|found|dripping)\b/i.test(
      body.split(/[,;]|\b(?:because|since)\b/i)[0]!,
    );
  if ((namesTime || RE_DAY.test(body) || RE_CALL_DELAY.test(body)) && (namesTheCall || timingAnswer))
    return { kind: namesTime || RE_DAY.test(body) ? 'another_time' : 'later' };
  if (ringsNow(body, !!opts.callRead))
    return { kind: /\b(?:now|straight away|right away)\b/.test(normalised(body)) ? 'now' : 'yes' };
  const said = normalised(body);
  const otherTime =
    timesIn(body).length > 0 ||
    RE_DAY.test(body) ||
    (pickOnly && /\b(?:first|1st|earliest|second|2nd|middle|third|3rd|last|latest)\b/i.test(body));
  const short = said.split(' ').length <= SHORT_ANSWER_WORDS;
  const shortAnswer = short && (RE_PUT_OFF.test(said) || (otherTime && RE_YES.test(body)));
  // Saying when they are free is an answer to the offer, never a time for a visit: "I'm free this evening" names a
  // time for the call rather than a visit, so it receives the callback fallback (the journey catalogue of 4 Oct 2026,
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

const ukDayKey = (d: Date) => {
  const p = ukParts(d);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
};

/**
 * The next working morning from `at`, on the UK office clock: this morning before opening on a
 * working day, else the next working day. How many days ahead, its weekday and its UK day; the
 * out-of-hours call offer names it and a yes to that offer books it.
 */
export function nextCallMorning(at: Date): { ahead: number; weekday: number; day: string } {
  const today = ukParts(at);
  if (OFFICE_HOURS.days.includes(today.weekday) && today.hour < OFFICE_HOURS.startHour)
    return { ahead: 0, weekday: today.weekday, day: ukDayKey(at) };
  let ahead = 1;
  while (!OFFICE_HOURS.days.includes((today.weekday + ahead) % 7)) ahead++;
  return {
    ahead,
    weekday: (today.weekday + ahead) % 7,
    day: ukDayKey(new Date(Date.UTC(today.year, today.month - 1, today.day + ahead, 12))),
  };
}

/** The first free slot on the named morning, before midday, or null when that morning has none. */
export function morningSlot(slots: readonly CallSlot[], day: string): CallSlot | null {
  return (
    slots.find((s) => ukDayKey(new Date(s.startsAt)) === day && ukParts(new Date(s.startsAt)).hour < 12) ??
    null
  );
}

/** The offer, recorded once the reply carrying it has gone. */
export function recordOffer(
  file: CaseFile,
  input: { at: Date; turnId: string | null; nowOffered: boolean; slots: CallSlot[]; morningOf?: string },
): CallOffer {
  const offer: CallOffer = {
    state: 'offered',
    offeredAt: input.at.toISOString(),
    offeredTurnId: input.turnId,
    nowOffered: input.nowOffered,
    slots: input.slots,
    slotMenuShown: false,
    ...(input.morningOf ? { morningOf: input.morningOf } : {}),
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
    `${input.nowOffered ? 'now, ' : ''}call-only invitation; ${input.slots.length} free callback times checked`,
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
  offer.slotMenuShown = false;
  offer.nowOffered = false;
  delete offer.morningOf;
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

/** Ben missed the call and its retry: retain fresh resolver candidates for the next callback answer. */
export function recordBenMissed(offer: CallOffer, at: Date, slots: CallSlot[], turnId: string): void {
  if (offer.history.some((h) => h.event === 'ben_missed' && h.turnId === turnId)) return;
  offer.state = 'offered';
  offer.takenAs = null;
  offer.nowOffered = false;
  offer.slots = slots;
  offer.slotMenuShown = false;
  delete offer.morningOf;
  event(offer, at, 'ben_missed', 'Ben missed the call and its retry: which time suits', turnId);
}

/**
 * The customer missed the call Ben placed (ruling 250: "sorry we missed you, when suits for a
 * call?"): the offer stands again, so the time they reply with is read as a callback time, as after
 * Ben missed it. Once a bridge; false when the offer is not that call's.
 */
export function recordCustomerMissed(
  offer: CallOffer,
  at: Date,
  bridgeId: string,
  slots: CallSlot[],
): boolean {
  if (offer.state !== 'taken' || (offer.takenAs === 'now' && offer.bridgeId !== bridgeId)) return false;
  if (offer.history.some((h) => h.event === 'customer_missed' && h.detail === `bridge ${bridgeId}`))
    return false;
  offer.state = 'offered';
  offer.takenAs = null;
  offer.nowOffered = false;
  offer.slots = slots;
  offer.slotMenuShown = false;
  delete offer.morningOf;
  event(offer, at, 'customer_missed', `bridge ${bridgeId}`, null);
  return true;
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
