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
 *   An answer      read by the model (`readCallReply`, agents package) as now, later, a stated
 *                  time, a no, or not an answer, with code reading only a plain yes or no
 *                  (`plainCallReply`); `offerAnswerOf` turns it into what is done. A no or photos
 *                  is a decline, and the call is never offered again in this job unless they ask;
 *                  a stated time books the free slot it names, without a named day only today's
 *                  hidden slots, and bare numbers cannot select an unseen slot; "now", or a plain
 *                  yes to an offer that included now, rings where a call can ring; a yes to a
 *                  named morning books its first free morning slot, otherwise asks when suits.
 *                  A stated time that names no slot they were shown is looked up in Ben's whole
 *                  diary (`slotsNear`): free, on the day they meant, it is booked; otherwise they
 *                  are offered the nearest free times and pick one. It goes to Ben to arrange only
 *                  when the diary has no time to offer at all or the booking itself fails (the
 *                  founder's instruction of 23 Nov 2026), so nobody is rung unexpectedly. Job
 *                  information is not an answer. The quote continues independently.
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
    | 'customer_missed'
    | 'call_now_failed';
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
/**
 * A call now, while Ben's leg rings (the founder, 19 Nov 2026: never tell the customer "now" until a
 * person has accepted the leg). It promises no instant call; their phone ringing once Ben presses 1 is
 * the confirmation, and a call nobody takes becomes a booked callback (`callNowBookedLineText`).
 */
export const CALL_HOLDING_LINE = 'Lovely, just grabbing someone for you, give us a couple of minutes.';
/**
 * The same, for an emergency's yes (ruling 256): not "Lovely", and it still says the call is being
 * connected, as the signed emergency-any-hour journey asks, without promising it this instant.
 */
export const EMERGENCY_HOLDING_LINE = "We're getting you connected to someone, give us a couple of minutes.";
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

/**
 * The time they asked for is not free: the nearest free times, for them to pick from. `timed` false
 * when their words held no clock time to be sorry about ("the first one", "sometime Wednesday").
 */
export function nearLineText(slots: readonly CallSlot[], timed = true): string {
  return `${timed ? "Sorry, we can't ring you then. " : ''}We could ring you on ${slotsInWords(slots)}. Which suits?`;
}

/** Ben missed the call and its one retry (ruling 250): he is on a job, and the customer picks a time. */
export function benOnAJobLineText(_slots: readonly CallSlot[]): string {
  return "Sorry, we're on a job right now. When would suit you for a quick call?";
}

/** A call-now's fallback callback starts at least this far on, so it is never a second "now". */
export const CALL_NOW_FALLBACK_LEAD_MS = 15 * 60_000;

/**
 * A call-now nobody took (no answer, a voicemail, answered without a press of 1, refused, a bridge
 * error): the next free callback, booked, named in the one message the customer gets, with a reply to
 * change it (the founder, 19 Nov 2026, approved word for word).
 */
export function callNowBookedLineText(slot: CallSlot): string {
  // The founder's wording, approved verbatim on 19 Nov 2026; the time is the slot's customer label.
  return `Sorry, we couldn't get to the phone just then. We've booked you in for a call at ${slot.label}. Reply here if another time suits better.`;
}

/** A call-now nobody took, with no free callback to book: they are asked when suits, and Ben has the card. */
export function callNowNoSlotLineText(): string {
  return "Sorry, we couldn't get to the phone just then. When would suit you for a quick call?";
}

/**
 * Why a call-now became a booked callback, in the desk's own words, from the bridge's recorded error
 * (and the status it ended in). Read on Ben's desk and in the trace.
 */
export function callNowFailureWords(error: string | null, status?: string | null): string {
  switch (error) {
    case 'no_answer':
      return "Ben's phone rang out";
    case 'no_press':
      return "Ben's phone was answered (by him or his voicemail) but 1 was not pressed";
    case 'machine':
      return "a machine answered Ben's phone";
    case 'busy':
      return "Ben's phone was busy";
    case 'canceled':
      return "Ben's leg was cancelled";
    case 'failed':
    case 'dial_failed':
      return "the bridge could not ring Ben's phone";
    case 'stale':
      return 'the bridge never reported back';
    case 'superseded':
      return 'the customer wrote again before Ben pressed 1, so they were not rung';
    case 'no_pool_number':
      return 'no business line was free to ring the customer from';
    case 'switched_off':
      return 'calls were switched off';
    case 'not_allowed':
      return "the customer's number may not be dialled";
    case 'no_customer_phone':
      return 'the customer has no number to ring';
    default:
      return `the call did not connect (${[status, error].filter(Boolean).join(': ') || 'no reason recorded'})`;
  }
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

/** Ruling 256's emergency categories, as ruling 283 narrows them, and their short safety advice, never an arrival or price promise. */
export function emergencySafetyAdvice(text: string): string | null {
  return emergencyOf(text)?.advice ?? null;
}

/** Ruling 256's short advice, by what each is for: never an arrival or price promise. */
export const EMERGENCY_ADVICE = {
  water: 'If it is safe, turn off the water at the stopcock.',
  electrical: 'Keep clear of the electrical danger and call an electrician.',
  security:
    "If anyone's still around, ring 999 first. Stay somewhere secure and we'll talk you through the next steps.",
} as const;

/** Which of ruling 256's emergencies the words name, by what the advice for it is about: danger now only (ruling 283). */
export type EmergencyAdviceKind = 'water' | 'electrical';

/**
 * Whether the words state a hazard in any clause, rather than deny it. A negation reaches every hazard
 * it lists: "not hot or sparking" says neither (the sweep's s012).
 */
function affirmativeIn(text: string, pattern: RegExp): boolean {
  return text.split(/[.!?;,\n]|\b(?:but|and|however)\b/i).some((clause) =>
    [...clause.matchAll(new RegExp(pattern.source, 'gi'))].some((match) => {
      const hazard = match[1] ?? match[0];
      const start = match.index + (match[1] ? match[0].lastIndexOf(hazard) : 0);
      const before = clause.slice(0, start);
      const after = clause.slice(start + hazard.length);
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
}

/**
 * Ruling 256's emergency the words name, with its short safety advice, or null. Only danger now
 * stops a conversation's scoping (ruling 283, the captain, 28 Oct 2026): water that cannot be stopped
 * and dangerous electrics here, beside the safety emergencies of the case router's belts. A leak or a
 * drip, a lock-out, a door that will not lock, no water, the only toilet out of use, and the word
 * "emergency" are urgent at most; see the product emergency and Priority policy in README.md.
 */
export function emergencyOf(text: string): { kind: EmergencyAdviceKind; advice: string } | null {
  if (
    affirmativeIn(
      text,
      /\bflood(?:ing|ed)?\b|\bburst (?:water )?pipe\b|\bwater(?:['’]s| is)? (?:pouring|gushing)\b|\b(?:pouring|gushing) water\b|\b(?:water|leak\w*|dripping|pouring)\b[^.!?;\n]*\bthrough (?:the |my |our )?(?:\w+ )?ceiling\b/i,
    )
  )
    return { kind: 'water', advice: EMERGENCY_ADVICE.water };
  if (affirmativeIn(text, /\b(?:sparking|exposed (?:electrical )?wires|burning smell)\b/i))
    return { kind: 'electrical', advice: EMERGENCY_ADVICE.electrical };
  return null;
}

/**
 * A break-in the words state ("someone's tried to break in", "we've been burgled"): ruling 272's 999
 * advice goes beside the reply, which answers and scopes the door or lock as any urgent job (ruling
 * 283: a home that cannot be secured is no longer a stop). Null for anything else.
 */
export function breakInAdvice(text: string): string | null {
  return affirmativeIn(
    text,
    /\b(?:(?:had|been) (?:a )?break[- ]?in|broken into|burgled|tried to break in)\b/i,
  )
    ? EMERGENCY_ADVICE.security
    : null;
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
  | { kind: 'later'; needsCallback?: true }
  | { kind: 'another_time' }
  | { kind: 'yes' };

/**
 * How the customer's reply reads about a call (the captain, 26 Oct 2026, option (a)): ring now, later
 * with or without a time, at a time they state, a no, or not an answer at all. The model reads it
 * (`readCallReply` in the agents package); code reads only the unambiguous cases (`plainCallReply`).
 * The captain's accepted rules: a customer who asks for a call is always rung; job information alone
 * is never a callback request; only a stated time or a real deferral in the consenting sentence holds
 * the ring back.
 */
export const CALL_REPLY_KINDS = ['now', 'later', 'at_time', 'declined', 'not_an_answer'] as const;
export type CallReplyKind = (typeof CALL_REPLY_KINDS)[number];
export interface CallReply {
  kind: CallReplyKind;
  /** The customer's own words for when the call should be, on `later` and `at_time`; empty otherwise. */
  time: string;
  why?: string;
  needsCallback?: true;
}
/** What the reply answers: a call offered now or for a named morning, our push to ring us, or no offer at all. */
export type CallOfferedAs = 'now' | 'morning' | 'ring_us' | 'none';

export function callOfferedAs(
  offer: Pick<CallOffer, 'nowOffered' | 'ringUs'> | null | undefined,
): CallOfferedAs {
  if (!offer) return 'none';
  return offer.ringUs ? 'ring_us' : offer.nowOffered ? 'now' : 'morning';
}

const RE_DAY =
  /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tonight|tomorrow|weekend|(?:this|in the) (?:morning|afternoon|evening))\b/i;
/** A call asked of us in words addressed to us. Never a bare "a ring" or "the slot", which name things on the job. */
const RE_CALL_PHRASE =
  /\b(?:(?:call|ring|phone|bell) (?:me|us)|give (?:me|us) a (?:quick )?(?:call|ring|bell|buzz)|a ring back|call now|ring now)\b/;
/** The phrases of a yes to a call now, each an answer on its own. */
const RE_YES_PHRASE =
  /\b(?:go on|go ahead|right now|straight away|right away|that would be (?:great|good)|that'?d be (?:great|good)|sounds good|is good|is fine|i'?m free)\b/g;
/** Politeness that reads like a phrase: never a yes on its own. */
const RE_POLITE_PHRASE = /\bno (?:worries|problem)\b/g;
/** The only words a plain yes may carry besides a call phrase and the phrases above: a yes, "now", and politeness. */
const YES_WORDS = new Set(['yes', 'yeah', 'yep', 'yup', 'sure', 'please', 'now', 'asap']);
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
/** A plain no to the call, or text only, the whole message: "No thanks", "Text is fine", "No calls please". */
const RE_PLAIN_NO =
  /^(?:no|nah|nope|not really|no calls?|no need|text only|text is (?:fine|easier|better)|(?:just )?text (?:me|please)|(?:i'?d )?rather (?:just )?text)(?: (?:please|thanks|thank you|ta|cheers))*$/;
const RE_NOW = /\b(?:now|straight away|right away|asap)\b/;

const normalised = (body: string) =>
  body
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/[^a-z0-9' ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Whether the whole turn is an unambiguous yes to a call now: once one call phrase and the yes
 * phrases are taken out, every word left is a yes, "now" or politeness, and a yes is there. Anything
 * else in the turn, a time, a deferral or words about the job, and it is not plain.
 */
function plainYes(text: string, offered: boolean): boolean {
  let rest = normalised(text);
  const phrase = RE_CALL_PHRASE.test(rest);
  rest = rest.replace(RE_CALL_PHRASE, ' ').replace(RE_POLITE_PHRASE, ' ');
  const yesPhrase = new RegExp(RE_YES_PHRASE.source).test(rest);
  const words = rest.replace(RE_YES_PHRASE, ' ').split(' ').filter(Boolean);
  if (!words.every((w) => YES_WORDS.has(w) || POLITE_WORDS.has(w))) return false;
  // With no call offered, only words asking us to ring are a yes: a bare "yes" answers something else.
  if (!offered) return phrase;
  return phrase || yesPhrase || words.some((w) => YES_WORDS.has(w));
}

/**
 * The backstop the code keeps (the captain, 26 Oct 2026): an unambiguous "yes" or "ring me now" is
 * `now`, an unambiguous "no" or "text only" is `declined`, and photos sent with no words in answer to
 * an offer choose photos. Anything else is null, for the model to read.
 */
export function plainCallReply(
  text: string,
  opts: { offered: CallOfferedAs; media?: boolean },
): CallReply | null {
  const offered = opts.offered === 'now' || opts.offered === 'morning';
  const said = normalised(text);
  if (!said)
    return offered && opts.media ? { kind: 'declined', time: '', why: 'they sent photos instead' } : null;
  if (plainYes(text, offered)) return { kind: 'now', time: '' };
  if (RE_PLAIN_NO.test(said) && (offered || /\btext\b/.test(said)))
    return { kind: 'declined', time: '', why: 'they said no to the call' };
  return null;
}

/**
 * The reply as the call offer acts on it. A stated time books the one free slot it names, as a
 * customer's pick always has (`pickedSlot`); a stated time with no such slot goes to a person to
 * arrange, and a deferral with no time bookable asks when suits. A yes rings now where the turn says
 * "now", else takes the call as it was offered. Not an answer leaves the offer as it stands.
 */
export function offerAnswerOf(
  reply: CallReply | null,
  text: string,
  offer: Pick<CallOffer, 'slots' | 'nowOffered' | 'slotMenuShown'>,
  now: Date = new Date(),
): OfferAnswer | null {
  if (!reply || reply.kind === 'not_an_answer') return null;
  if (reply.kind === 'declined') return { kind: 'declined', why: reply.why ?? 'they turned the call down' };
  if (reply.kind === 'now') return RE_NOW.test(normalised(text)) ? { kind: 'now' } : { kind: 'yes' };
  const when = reply.time.trim();
  if (when) {
    // Without a slot menu shown, only today's free slots can match unless they name a day (hidden slots are never guessed).
    const candidates =
      offer.slotMenuShown === false ? slotsOnNamedDay(when, offer.slots, now, true) : offer.slots;
    const slot = pickedSlot(when, candidates, now);
    if (slot) return { kind: 'slot', slot };
  }
  return reply.kind === 'at_time' && when
    ? { kind: 'another_time' }
    : { kind: 'later', ...(reply.needsCallback ? { needsCallback: true } : {}) };
}

/** A time as a customer types one: "10:30", "10.30am", "11am", "at 2", "half 10". */
const RE_TIME =
  /\b(?:(half)\s+(\d{1,2})|(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)|(\d{1,2})[:.](\d{2})|at\s+(\d{1,2})(?![\d:.]))\b/gi;
function callTimeWords(text: string): string {
  return text.replace(/\babout\s+(?=\d)/gi, 'at ').replace(/^\s*(\d{1,2})\s*([.!]?)\s*$/, 'at $1$2');
}
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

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
  const relative = /\b(?:today|tonight|this (?:morning|afternoon|evening))\b/i.test(text)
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
  const rest = callTimeWords(text)
    .replace(RE_TIME, '')
    .replace(
      /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|this|morning|afternoon|evening|on|at)\b/gi,
      '',
    )
    .replace(/[\s,.!?]+/g, '');
  if (rest) return null;
  const period = /\b(morning|afternoon|evening)\b/i.exec(text)?.[1]?.toLowerCase();
  if (
    period &&
    !/\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|this)\b/i.test(text)
  )
    return null;
  if (period && /\b(?:today|this (?:morning|afternoon|evening))\b/i.test(text)) {
    const hour = ukParts(now).hour;
    if ((period === 'morning' && hour >= 12) || (period === 'afternoon' && hour >= 17)) return null;
  }
  const slots = slotsOnNamedDay(text, allSlots, now).filter((slot) => {
    const hour = ukParts(new Date(slot.startsAt)).hour;
    return (
      !period ||
      (period === 'morning' ? hour < 12 : period === 'afternoon' ? hour >= 12 && hour < 17 : hour >= 17)
    );
  });
  const times = timesIn(text);
  if (!times.length && RE_DAY.test(text)) return slots[0] ?? null;
  if (times.length) {
    const matching = slots.filter((s) => times.some((t) => slotAt(s, t)));
    return matching.length === 1 ? matching[0]! : null;
  }
  return null;
}

/** Words that make a stated time a range or a week we cannot see ("before 3pm", "Tuesday next week"): never booked on a guess. */
const RE_LOOSE_TIME =
  /\b(?:before|after|by|until|till|between|from|around|next|week|weekend|month|or|either|any ?time|sometime|later|earlier)\b|\dish\b/i;

/** A UK wall-clock instant as a number, so times are compared as the customer reads them. */
const wallClock = (d: Date) => {
  const p = ukParts(d);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
};

/**
 * The free times nearest the one the customer asked for, from Ben's whole diary (the founder's
 * instruction of 23 Nov 2026: the desk offers a time itself before it asks a person to arrange one).
 * `slots` are the resolver's free candidates, oldest first. The time is read as a customer types it
 * (a bare hour from 1 to 7 is the afternoon), on the day they name, else today, else tomorrow once
 * today's has passed. `exact` is the free slot at that very time, and only when the words leave no
 * doubt: one stated time, not a bare number or a range ("before 3pm"), on a day that did not have to
 * be guessed. `slots` are
 * the `limit` nearest, oldest first; with no time in the words (`timed` false), the first free ones
 * on the day named.
 */
export function slotsNear(
  text: string,
  slots: readonly CallSlot[],
  now: Date = new Date(),
  limit = 2,
): { exact: CallSlot | null; slots: CallSlot[]; timed: boolean } {
  const times = timesIn(text);
  const t = times[0];
  if (!slots.length) return { exact: null, slots: [], timed: !!t };
  if (!t) {
    const onDay = slotsOnNamedDay(text, slots, now);
    return { exact: null, slots: (onDay.length ? onDay : slots).slice(0, limit), timed: false };
  }
  const hour =
    t.meridiem === 'pm' && t.hour < 12
      ? t.hour + 12
      : t.meridiem === 'am' && t.hour === 12
        ? 0
        : !t.meridiem && t.hour >= 1 && t.hour <= 7
          ? t.hour + 12
          : t.hour;
  const today = ukParts(now);
  const weekday = WEEKDAYS.findIndex((d) => new RegExp(`\\b${d}\\b`, 'i').test(text));
  const ahead = /\b(?:today|tonight|this (?:morning|afternoon|evening))\b/i.test(text)
    ? 0
    : /\btomorrow\b/i.test(text)
      ? 1
      : weekday >= 0
        ? (weekday - today.weekday + 7) % 7
        : null;
  let target = Date.UTC(today.year, today.month - 1, today.day + (ahead ?? 0), hour, t.minute);
  const rolled = ahead === null && target <= wallClock(now);
  if (rolled) target += 86_400_000;
  const ranked = slots
    .map((slot) => ({ slot, away: Math.abs(wallClock(new Date(slot.startsAt)) - target) }))
    .sort((a, b) => a.away - b.away || a.slot.startsAt.localeCompare(b.slot.startsAt));
  const bare = /^\s*\d{1,2}\s*[.!]?\s*$/.test(text);
  return {
    exact:
      !rolled && !bare && !RE_LOOSE_TIME.test(text) && times.length === 1 && ranked[0]!.away === 0
        ? ranked[0]!.slot
        : null,
    slots: ranked
      .slice(0, limit)
      .map((r) => r.slot)
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt)),
    timed: true,
  };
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

/**
 * The nearest free times were put to the customer in place of the one they asked for: these are a
 * menu they saw, so the time they answer with picks from them.
 */
export function recordSlotsShown(
  offer: CallOffer,
  at: Date,
  slots: CallSlot[],
  why: string,
  turnId: string,
): void {
  offer.slots = slots;
  offer.slotMenuShown = true;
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
  offer.slotStartsAt = null;
  delete offer.morningOf;
  event(offer, at, 'ben_missed', 'Ben missed the call and its retry: which time suits', turnId);
}

/**
 * A call-now nobody took (the founder, 19 Nov 2026): why, and the callback booked in its place, or
 * none when no slot was free. The offer stands again with the fresh free times, so a better time they
 * reply with is read and booked as any callback time is; a plain yes to the booked time is taken as
 * it stands (`slotStartsAt`). Once a bridge.
 */
export function recordCallNowFailed(
  offer: CallOffer,
  at: Date,
  input: { bridgeId: string; why: string; slot: CallSlot | null; slots: CallSlot[]; turnId: string | null },
): boolean {
  if (
    offer.history.some(
      (h) => h.event === 'call_now_failed' && h.detail?.startsWith(`bridge ${input.bridgeId}:`),
    )
  )
    return false;
  offer.state = 'offered';
  offer.takenAs = null;
  offer.nowOffered = false;
  offer.slots = input.slots;
  offer.slotMenuShown = false;
  offer.slotStartsAt = input.slot?.startsAt ?? null;
  delete offer.morningOf;
  event(
    offer,
    at,
    'call_now_failed',
    `bridge ${input.bridgeId}: ${input.why}; ${input.slot ? `callback booked for ${input.slot.label}` : 'no free callback to book'}`,
    input.turnId,
  );
  return true;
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
  offer.slotStartsAt = null;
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
