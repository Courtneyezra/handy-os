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
 *   What           the one question that turn: a soft call-only invitation, made only where a call
 *                  can ring now. No time is offered or booked (the captain unticked callbacks as a
 *                  reason for Ben, 5 Dec 2026), and no photo request. The fixed words are not the
 *                  composer's, so the commitment guard never refuses the offer itself.
 *   An answer      read by the model (`readCallReply`, agents package) as now, later, a stated
 *                  time, a no, or not an answer, with code reading only a plain yes or no
 *                  (`plainCallReply`); `offerAnswerOf` turns it into what is done. A no or photos
 *                  is a decline, and the call is never offered again in this job unless they ask;
 *                  "now", or a plain yes to an offer of a call now, rings where a call can ring.
 *                  A time, "later", a yes when no call can ring, and a ring that cannot be placed
 *                  are answered by carrying on in the chat, with no card for Ben. Job information
 *                  is not an answer. The quote continues independently.
 *   No answer      one gentle call-only nudge, then nothing more. It goes after two quiet
 *                  hours and only between 8am and 8pm, from the clock pass: the one message the
 *                  clock sends a customer. Never on an offer more than a day old, and spent unsent
 *                  once call-first's own switch reads off.
 *
 * The state is kept on the conversation (`CaseFile.callOffer`), so the offer is made once a
 * conversation and a new job is a new conversation. With no `CallOfferDeps` handed to the desk
 * nothing here runs. Whether a call can ring, and ringing, are the call bridge's: both reach this
 * file through `CallTimes` and the desk's own acts, never worked out here.
 *
 * Lifted from handyservices-app `server/comms-v2/desk/call-offer.ts`. The moment the offer is made
 * was changed for ruling 258, which that file predates: it waited for Scoping's questions about the
 * job and the postcode to run out.
 */
import type { CaseFile, Party, Turn } from './case-file';
import { isCallOfferLine, type CallOfferLineKind, type FixedLine } from './fixed-lines';
import { asksForCall, bareQuoteRequest } from './lexicon';
import { recordedScope } from './scoping';
import { isWithinClock, SOCIABLE_HOURS } from './uk-clock';

export { isCallOfferLine, type CallOfferLineKind };

/** A call time on a record from before the desk stopped booking them. */
export interface CallSlot {
  startsAt: string;
  endsAt: string;
  /** The slot as a customer reads it, UK time: "Tuesday 30 September, 10:30am". */
  label: string;
}

/**
 * Whether a call can ring. The desk owns when the call is offered and what an answer to the offer
 * means; ringing is the call bridge's, and reaches the desk through this.
 */
export interface CallTimes {
  /** Whether a call can ring at this instant: call hours, and nobody already on a bridged call. Never throws; a failed read is false. */
  nowCanRing(at: Date): Promise<boolean>;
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
  /** Call times an older offer checked or showed. The desk books none. */
  slots?: CallSlot[];
  slotMenuShown?: boolean;
  /** The UK day (YYYY-MM-DD) of the working morning an older out-of-hours offer named. */
  morningOf?: string;
  /** An emergency's offer (ruling 256): a yes rings Ben at any hour. Absent otherwise. */
  emergency?: boolean;
  /**
   * The emergency's reply pushed them to ring us instead of asking (ruling 279): only their next
   * message can take it, and only by asking us to ring them. Absent otherwise.
   */
  ringUs?: boolean;
  /**
   * They said no to the call: set only when the offer was declined by the customer's own answer, not
   * when they carried on in the chat or asked for a call at another time (both also read `declined`).
   * A later request for a call clears it. Absent on older records.
   */
  refused?: boolean;
  /** When the one nudge went; null until it does. */
  nudgedAt: string | null;
  /** Why the one nudge could not go, once it was due; it is never tried again. */
  nudgeNotSent: string | null;
  /** How the call was taken: rung now, or (on an older record) a slot booked. */
  takenAs: 'now' | 'slot' | null;
  /** The bridge that rang Ben for a call now. */
  bridgeId: string | null;
  /** The slot booked for the call, on an older record: that booking still rings. */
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

export function offerLineText(): string {
  return 'Fancy a quick call? We can ring you now if that suits.';
}

export function realPersonLineText(): string {
  return 'Want a quick call with Ben? He can ring now if that suits.';
}

/** The one gentle call nudge. */
export const CALL_OFFER_NUDGE_LINE = 'Just checking, fancy a quick call?';
/**
 * A call now, while Ben's leg rings (the founder, 19 Nov 2026: never tell the customer "now" until a
 * person has accepted the leg). It promises no instant call; their phone ringing once Ben answers is
 * the confirmation, and a call nobody takes is carried on in the chat (`CALL_UNCONNECTED_LINE`).
 */
export const CALL_HOLDING_LINE = 'Lovely, just grabbing someone for you, give us a couple of minutes.';
/**
 * The same, for an emergency's yes (ruling 256): not "Lovely", and it still says the call is being
 * connected, as the signed emergency-any-hour journey asks, without promising it this instant.
 */
export const EMERGENCY_HOLDING_LINE = "We're getting you connected to someone, give us a couple of minutes.";
/** The customer missed Ben's call and their WhatsApp window is open (ruling 250, the captain 23 Oct 2026). */
export const CUSTOMER_MISSED_LINE =
  "Ben here from Handy Services. I tried to give you a ring just now. Reply here with what needs doing, or send me a few photos or a quick video of the job and I'll get it priced up.";
/**
 * The same, once they have sent photos or a video: it asks for nothing more of the kind, since they
 * already did (HAO-658: the line asked Anubhav for a video he had just sent).
 */
export const CUSTOMER_MISSED_WITH_MEDIA_LINE =
  "Ben here from Handy Services. I tried to give you a ring just now. Reply here with anything else about the job and I'll get it priced up.";
export function customerMissedLine(hasMedia: boolean): string {
  return hasMedia ? CUSTOMER_MISSED_WITH_MEDIA_LINE : CUSTOMER_MISSED_LINE;
}
/** A missed inbound call from a customer whose WhatsApp window is open. */
export const INBOUND_MISSED_LINE =
  "Handy Services here. Sorry we missed your call just now. Reply here with what needs doing and we'll take it from there.";
/**
 * The call that rides on an emergency's safety advice (ruling 256): offered at once, at any hour, and
 * rung on a yes (the captain, 23 Oct 2026: "(a) Offer then ring"; the signed emergency-any-hour journey).
 * Where the business has a number of its own the reply pushes them to ring us instead (ruling 279,
 * `ringUsLineText`), so they are not asked two opposite things; this goes only where it has none.
 */
export const EMERGENCY_OFFER_LINE = 'We can ring you right now to talk you through it. Shall we?';
/** An emergency when Ben could not be rung: the advice stands and the chat carries on (rulings 89, 269). */
export const EMERGENCY_UNBRIDGED_LINE =
  "We couldn't connect a call just then. Tell us what's happening here, with a photo if it's safe.";
/** A call asked for at a time, later, or when none can ring: no time is booked. */
export const CALL_IN_CHAT_LINE =
  "We don't book times for calls. Ask us to ring when you're free, or tell us what needs doing here and send a few photos.";
/**
 * A call asked for with no time named, when none can ring now or after one that did not connect:
 * they are owed a ring back, which Ben's list holds (HAO-952 part 7). It books no time and says none.
 */
export const CALL_OWED_LINE =
  "No problem, we've noted that you'd like a call and Ben will ring you back when he can. You can carry on telling us about the job here meanwhile.";
/**
 * The times line, said at most once: a second time they name a time, the chat just carries on.
 */
export const CALL_TIME_NOTED_LINE =
  "Thanks, we can't promise a time for a call, but we've noted it. Tell us a bit more about the job here and we'll carry on.";
/**
 * A request to be rung somewhere we cannot ring (WhatsApp, another number) after a call that did not
 * connect. It says so plainly and keeps scoping, instead of the generic no-times line.
 */
export const CALL_ELSEWHERE_LINE =
  "Sorry, we can only ring the number you're messaging from, and not on WhatsApp. Tell us a bit more about the job here and we'll carry on from there.";
/** A call we promised has waited two minutes in the office's line: the one line that says why. */
export const CALL_LINE_WAIT_LINE =
  "Thanks for waiting. We're just finishing another call and will ring you as soon as we can. You can keep telling us about the job here meanwhile.";
/** A call nobody took, or that could not be placed. */
export const CALL_UNCONNECTED_LINE =
  "Sorry, we couldn't get to the phone just then. We can carry on here: tell us what needs doing, or send a few photos.";

/**
 * Why a call-now did not connect, in the desk's own words, from the bridge's recorded error
 * (and the status it ended in). Read on Ben's desk and in the trace.
 */
export function callNowFailureWords(error: string | null, status?: string | null): string {
  switch (error) {
    case 'no_answer':
      return "Ben's phone rang out";
    case 'no_press':
      return "Ben's phone was answered but the customer was never rung";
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
      return 'the customer wrote again before Ben answered, so they were not rung';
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

// ---------------------------------------------------------------- the answer

/** `timed` on a later answer: they named a time ("at five"), the only case "we don't book times" is true of. */
export type OfferAnswer =
  { kind: 'declined'; why: string } | { kind: 'now' } | { kind: 'later'; timed: boolean } | { kind: 'yes' };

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
}
/** What the reply answers: a call offered now or for a named morning, our push to ring us, or no offer at all. */
export type CallOfferedAs = 'now' | 'morning' | 'ring_us' | 'none';

export function callOfferedAs(
  offer: Pick<CallOffer, 'nowOffered' | 'ringUs'> | null | undefined,
): CallOfferedAs {
  if (!offer) return 'none';
  return offer.ringUs ? 'ring_us' : offer.nowOffered ? 'now' : 'morning';
}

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
/** A day, a part of a day or a clock time the customer wrote: the only thing "we don't book times" is true of. */
const RE_NAMED_TIME =
  /\b(?:\d{1,2}(?::\d{2})?\s?(?:am|pm)|\d{1,2}:\d{2}|at \d{1,2}|tomorrow|tonight|today|monday|tuesday|wednesday|thursday|friday|saturday|sunday|morning|afternoon|evening|(?:in|after) (?:\d+|an?|a few|one|two|three|four|five|ten|fifteen|twenty|thirty) (?:minutes?|mins?|hours?|days?))\b/i;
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
 * The reply as the call offer acts on it. A yes rings now where the turn says "now", else takes the
 * call as it was offered; a time or a deferral is `later`, since no time is booked. Not an answer
 * leaves the offer as it stands.
 */
export function offerAnswerOf(reply: CallReply | null, text: string): OfferAnswer | null {
  if (!reply || reply.kind === 'not_an_answer') return null;
  if (reply.kind === 'declined') return { kind: 'declined', why: reply.why ?? 'they turned the call down' };
  if (reply.kind === 'now') return RE_NOW.test(normalised(text)) ? { kind: 'now' } : { kind: 'yes' };
  return { kind: 'later', timed: reply.kind === 'at_time' || RE_NAMED_TIME.test(text) };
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
  input: { at: Date; turnId: string | null; nowOffered: boolean },
): CallOffer {
  const offer: CallOffer = {
    state: 'offered',
    offeredAt: input.at.toISOString(),
    offeredTurnId: input.turnId,
    nowOffered: input.nowOffered,
    nudgedAt: null,
    nudgeNotSent: null,
    takenAs: null,
    bridgeId: null,
    slotStartsAt: null,
    history: [],
  };
  event(offer, input.at, 'offered', `${input.nowOffered ? 'now, ' : ''}call-only invitation`, input.turnId);
  file.callOffer = offer;
  return offer;
}

export function recordDeclined(
  offer: CallOffer,
  at: Date,
  why: string,
  turnId: string,
  refused = false,
): void {
  offer.state = 'declined';
  if (refused) offer.refused = true;
  event(offer, at, 'declined', why, turnId);
}

export function recordRungNow(offer: CallOffer, at: Date, bridgeId: string, turnId: string): void {
  offer.state = 'taken';
  offer.takenAs = 'now';
  offer.bridgeId = bridgeId;
  event(offer, at, 'rung_now', `bridge ${bridgeId}`, turnId);
}

/** A call asked for after they declined the offer: noted once a turn, and the callback path answers it as ever. */
export function recordAskedAfterDecline(offer: CallOffer, at: Date, turnId: string): void {
  // They changed their mind, so the refusal no longer keeps them off Ben's ring list.
  delete offer.refused;
  if (offer.history.some((h) => h.event === 'asked_after_decline' && h.turnId === turnId)) return;
  event(offer, at, 'asked_after_decline', 'they asked for a call after choosing photos', turnId);
}

/** Whether the offer stands again because a call did not connect, not because it was freshly made. */
export function reopenedByMissedCall(offer: CallOffer): boolean {
  const last = offer.history.at(-1)?.event;
  return last === 'customer_missed' || last === 'ben_missed' || last === 'call_now_failed';
}

/** Words that ask to be rung on WhatsApp or on some other number than the one we hold. */
export function asksRingElsewhere(text: string): boolean {
  return /\b(?:whats\s?app|another number|different number|other number|(?:uk |my )?mobile|landline|this number)\b/i.test(
    text,
  );
}

/**
 * A direct ask to be rung on another number, a landline or WhatsApp ("Ring me on WhatsApp please",
 * "Call my other number 0770…"), which takes a call-now back from the number we hold. A mere mention of
 * a number or app ("I'll send photos on WhatsApp") is not one, and neither is a refusal to be rung,
 * which the reply reader's decline answers.
 */
export function asksRingInstead(text: string): boolean {
  if (!asksRingElsewhere(text)) return false;
  const asks = text.matchAll(RE_RING_ELSEWHERE_ASK);
  // A negation right before the ask governs it ("don't call me on WhatsApp"); one elsewhere in the
  // message does not ("don't call this number, ring my other number"). Only a filler such as "please"
  // or "ever" may sit between: "don't worry, ring my other number" is a move, not a refusal.
  return [...asks].some(
    (ask) =>
      !/\b(?:don['’]?t|do not|never|no need to)\s+(?:(?:please|ever|even|you)\s+)?$/i.test(
        text.slice(0, ask.index),
      ),
  );
}

const RE_RING_ELSEWHERE_ASK =
  /\b(?:ring|call|phone|dial)\s+(?:me\s+|us\s+)?(?:on|at|via|through)\s+(?:my\s+|the\s+)?(?:whats\s?app|landline|(?:other|another|different)\s+number)\b|\b(?:ring|call|phone|dial)\s+my\s+(?:whats\s?app|landline|(?:other|another|different)\s+(?:number|phone))\b/gi;

/** The offer stands again after a call that did not connect, so "ring me now" is still read. */
function reopen(offer: CallOffer): void {
  offer.state = 'offered';
  offer.takenAs = null;
  offer.nowOffered = false;
  offer.slotStartsAt = null;
  delete offer.morningOf;
}

/** Ben missed the call and its retry. */
export function recordBenMissed(offer: CallOffer, at: Date, turnId: string): void {
  if (offer.history.some((h) => h.event === 'ben_missed' && h.turnId === turnId)) return;
  reopen(offer);
  event(offer, at, 'ben_missed', 'Ben missed the call and its retry', turnId);
}

/** A call-now nobody took (the founder, 19 Nov 2026), and why. Once a bridge. */
export function recordCallNowFailed(
  offer: CallOffer,
  at: Date,
  input: { bridgeId: string; why: string; turnId: string | null },
): boolean {
  if (
    offer.history.some(
      (h) => h.event === 'call_now_failed' && h.detail?.startsWith(`bridge ${input.bridgeId}:`),
    )
  )
    return false;
  reopen(offer);
  event(offer, at, 'call_now_failed', `bridge ${input.bridgeId}: ${input.why}`, input.turnId);
  return true;
}

/** The customer missed the call Ben placed. Once a bridge; false when the offer is not that call's. */
export function recordCustomerMissed(offer: CallOffer, at: Date, bridgeId: string): boolean {
  if (offer.state !== 'taken' || (offer.takenAs === 'now' && offer.bridgeId !== bridgeId)) return false;
  if (offer.history.some((h) => h.event === 'customer_missed' && h.detail === `bridge ${bridgeId}`))
    return false;
  reopen(offer);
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
