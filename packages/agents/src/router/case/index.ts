/**
 * The case router (WORK-PACKAGES.md WP1; PRD.md section 6, requirements 1 to 3): one inbound message
 * in, the case it belongs to and what happens before any reply out. It runs before the desk, which
 * then runs the lane router (`../read.ts`) on the conversation this one chose.
 *
 *   1. pre-filter   a known handyman, supplier or staff number, or a system SMS, never reaches the
 *                   model (@handy-os/comms `prefilter`)
 *   2. read         Haiku 5.5 names the intent, the case, the urgency, its confidence and the
 *                   entities (`./reading.ts`)
 *   3. belts        a complaint, safety or legal content and an urgent job are read in code too, and
 *                   raise the reading; an urgent reading of ordinary fence damage is held at none; a
 *                   greeting and nothing else from someone with no open case is a first contact; a
 *                   message from the customer of the only case still being scoped can carry on
 *                   despite an unsure or non-customer reading, and so does more work read as a new
 *                   enquiry; a message from someone with an open case is never dropped as no one's
 *                   (`./belts.ts`)
 *   4. attach       contact, recency and content put the message on a case, or ask (`./attach.ts`)
 *                   A customer's WhatsApp message read below the confidence floor with nothing in
 *                   it a person must see first goes to the lead, or to their only open case, with
 *                   the low reading noted for Ben (ruling 238)
 *   5. escalate     low confidence no belt decided, a complaint, safety, legal and urgency go to
 *                   Ben's queue before any reply beyond an acknowledgement (`./escalate.ts`)
 *
 * The danger now a message reports, whether its anger is aimed at us and the questions it asks us
 * are the model's judgements (`./reading.ts`; batch 5, the captain, 29 Oct 2026). The word lists that
 * read the same things in code (`safetyEmergencyIn`, `emergencyCallNeeded`, @handy-os/desk
 * `angerAtUsMatch`, a question mark) stay beside them as a safety net that only adds: a danger, an
 * anger or a question either reads is one, and neither takes away what the other found.
 *
 * A reading that fails is a reading with no confidence: the message goes to Ben, never to an
 * ordinary reply on a guess. The rules each cite their proof in the package README.
 */
import { prefilter, type Prefiltered } from '@handy-os/comms';
import {
  DEFAULT_ROUTER_LOW_CONFIDENCE,
  type CaseAttachment,
  type ContactKind,
  type RouterEscalation,
  type RouterIntent,
  type UrgencyLevel,
} from '@handy-os/contracts';
import {
  angerAtUsMatch,
  angerMatch,
  emergencyCallNeeded,
  refundMatch,
  stressMatch,
  trustDoubtMatch,
  withoutGasRecordAsk,
  type ModelCallRecord,
  type SafetyEmergencyKind,
} from '@handy-os/desk';
import { span, tracing } from '@handy-os/telemetry';
import type { ModelClient } from '../../models/clients';
import { attachCase, NO_CASE_INTENTS } from './attach';
import {
  acknowledgementContinuation,
  asksUsToDoWork,
  caseBelts,
  safetyEmergencyIn,
  complaintStated,
  contentFreeGreeting,
  higherUrgency,
  ordinaryFenceDamage,
  plainAcknowledgement,
  ownCaseContinuation,
  pressingForPrice,
  priceShock,
  unquotedCase,
  isolatedElectricalFollowup,
  scopingContinuation,
  containedDrip,
  unfinishedCases,
  wantedSoon,
  type CaseBelts,
} from './belts';
import { escalationsOf } from './escalate';
import { readCase, type CaseReading, type CaseRouterInput, type OpenCase } from './reading';

export { attachCase, RECENCY_WINDOW_MS, type AttachInput, type Attached } from './attach';
export {
  acknowledgementContinuation,
  caseBelts,
  contentFreeGreeting,
  higherUrgency,
  ordinaryFenceDamage,
  plainAcknowledgement,
  ownCaseContinuation,
  pressingForPrice,
  safetyEmergencyIn,
  scopingContinuation,
  unquotedCase,
  type CaseBelts,
} from './belts';
export { escalationsOf, type EscalationInput } from './escalate';
export {
  CASE_ROUTER_SYSTEM,
  caseReadingSchema,
  DANGER_KINDS,
  caseRouterUser,
  readCase,
  type CaseReading,
  type CaseRouterInput,
  type OpenCase,
} from './reading';

/** The intents a message from a customer can carry; a belt may raise one of these to a complaint. */
const CUSTOMER_INTENTS: ReadonlySet<RouterIntent> = new Set<RouterIntent>([
  'new_enquiry',
  'quote_followup',
  'booked_job',
  'post_job',
  'complaint',
  'unclear',
  'landlord_account',
]);

/** A message from someone the business serves, whose reading its rails may lower. */
const servedKind = (kind: ContactKind) => kind === 'customer' || kind === 'landlord' || kind === 'unknown';

/**
 * A landlord's account conversation is no piece of work, so everything that places a job works without
 * it; the message goes to it only as read here.
 */
function onAccount(route: CaseRoute, given: CaseRouterInput): CaseRoute {
  const account = given.openCases.find((c) => c.account);
  if (route.attachment === 'none') return route;
  if (route.intent === 'landlord_account')
    return account
      ? { ...route, caseId: account.ref, attachment: 'by_content' }
      : { ...route, caseId: null, attachment: 'new' };
  const jobs = given.openCases.some((c) => !c.account);
  return account && !jobs && route.intent !== 'new_enquiry'
    ? { ...route, caseId: account.ref, attachment: 'only_open' }
    : route;
}

export interface CaseRoute {
  intent: RouterIntent;
  /** The open case it attaches to; null for a new case or no case. */
  caseId: string | null;
  attachment: CaseAttachment;
  urgency: UrgencyLevel;
  /** The reading's confidence, 0 when it failed; 1 for a message the pre-filter stopped. */
  confidence: number;
  /** What the message names, in the sender's words. Never put on an event. */
  entities: Partial<Record<keyof CaseReading['entities'], string>>;
  /**
   * Below the confidence floor with no belt deciding it (a failed reading, a form, email or SMS, or
   * several open cases), or read as no customer's from someone with an open case and not carried on
   * with it: a person reads it, not the desk.
   */
  toHuman: boolean;
  /** Why it goes to Ben's queue before any reply beyond an acknowledgement; empty when it does not. */
  escalations: RouterEscalation[];
  /**
   * The danger now the message reports, from a customer: the belts' reading of the words first (gas
   * before any other), else the model's (`CaseReading.danger`). It gets the safety line for its kind and
   * the push to ring us, Ben's card on top, and the conversation carries on (rulings 256, 279). Null
   * when neither reads one.
   */
  danger: SafetyEmergencyKind | null;
  /** The customer is angry with us, as the model or the words read it: Ben's complaint routing (ruling 238). */
  angerAtUs: boolean;
  /** The questions the message asks us, as the model read them, in the sender's words. Never put on an event. */
  questions: string[];
  /** Several open cases and nothing says which: the sender is asked. */
  ask: boolean;
  /**
   * A greeting and nothing else from someone with no open case (`contentFreeGreeting`): a first
   * contact, read in code whatever the model's confidence. It gets the greeting line and opens no case.
   */
  greeting: boolean;
  /** A claim on the finished job it names that does not say whether the fault has happened: she is asked once, and nothing goes to the handyman until she says it has. */
  claimClarify?: true;
  /**
   * A message on WhatsApp or SMS from the customer of the only case still being scoped
   * (`scopingContinuation`), read below the floor or read as no customer's, or a plain thanks or ok
   * to the only open case at any stage (`acknowledgementContinuation`) read below the floor, with
   * nothing else in it for Ben: it carries on with that case, read in code whatever the model's
   * intent or confidence, and the desk answers it there.
   */
  continuation: boolean;
  /**
   * Read below the floor, from a customer on WhatsApp with nothing in it a person must see first: it
   * went to the lead (no open case) or to the only open case all the same (ruling 238), and the
   * routing record carries the low reading as a note for Ben that holds nothing.
   */
  unsure: boolean;
  /**
   * The model read a complaint, or anger at us, in words that only press for the price or remark on
   * the wait for it, on the sender's one case with no quote yet (`pressedForPrice`): the reading was
   * lowered to that case's own business, and the desk answers it.
   */
  pressedForPrice?: boolean;
  /** The pre-filter stopped it before the model; null when it reached the model. */
  prefiltered: Prefiltered | null;
  belts: CaseBelts;
  /** The model call, or null when none was made. */
  call: ModelCallRecord | null;
  error: string | null;
}

export interface CaseRouterOptions {
  /** The confidence floor (PRD.md requirement 2); the business's setting, else the default. */
  lowConfidence?: number;
}

/** What a message carrying on with a case is about, by the case's stage; before a quote, the enquiry. */
const STAGE_INTENT: Readonly<Record<string, RouterIntent>> = {
  quoted: 'quote_followup',
  accepted: 'quote_followup',
  booked: 'booked_job',
  done: 'post_job',
};

/**
 * Words saying the finished work has gone wrong. A question about what the guarantee covers carries
 * none of them and stays an ordinary post-job question (B14 covers claims, not information requests).
 */
const RE_FINISHED_WORK_FAULT =
  /\b(?:peel(?:ing|ed|s)?|leak(?:ing|ed|s)?|crack(?:ing|ed|s)?|loose|came (?:off|away|loose|apart)|come (?:off|away|loose|apart)|coming (?:off|away|loose|apart)|fall(?:ing|en|s)? (?:off|down|apart)|fell (?:off|down|apart)|broke(?:n)?|stopped working|not working|isn['’]?t working|doesn['’]?t work|damp|mou?ld|drip(?:ping|s)?)\b/i;

const RE_COVER_WORDS = /\b(?:warranty|guarantee[ds]?|cover(?:s|ed|age)?)\b/i;
const RE_QUESTION_START = /^(?:would|will|does|do|is|are|can|could|how|what|which|if|whether)\b/i;
const RE_CLAIM_ASKED =
  /\b(?:make|open|raise|start|submit|log|file|put in)\s+(?:a\s+|an\s+)?(?:\w+\s+){0,2}claim\b|\bclaim (?:under|on|for)\b/i;

/** Words that ask to know something rather than report it, wherever they sit in a clause. */
const RE_ASKS_TO_KNOW =
  /\bhow (?:do|can|would|should|to)\b|\b(?:i(?:['’]d| would) like to know|i want to know|i(?:['’]m| am| was) wondering|wondering|whether)\b/i;

/** Her yes to "has it already happened?": the first words of an answer saying it has. */
const RE_CLAIM_CONFIRMED = /^(?:yes|yeah|yep|yup|unfortunately|sadly|it (?:has|did|is|does|was)\b)/i;

/** A "yes" that only acknowledges ("Yes, I understand."): it says nothing about the fault. */
const RE_ACKNOWLEDGES =
  /^(?:yes|yeah|yep|yup)\b[,.!\s]*(?:i\s+)?(?:understand|see|know|get it|got it|thanks|thank you|ok|okay|cheers)\b/i;

/** Her answer's first sentence says it has not happened, or is only asked about in case it does. */
const RE_CLAIM_DENIED =
  /^(?:no\b|nope|not\b|nothing\b)|\b(?:(?:has|had|have|did|does|is|was)(?:n['’]t| not)|never|not yet|just (?:asking|wondering|checking)|only (?:asking|wondering|checking)|in case|if it (?:ever|does|happens|starts))\b/i;

/** A sentence that says a fault has not happened. */
const RE_FAULT_NOT_HAPPENED = /\b(?:(?:has|had|have|did|does|is|was)(?:n['’]t| not)|never|not yet)\b/i;

/** Wording that ends a fault's recurrence ("hasn't leaked since"): it says the fault did happen. */
const RE_RECURRENCE_ENDED = /\b(?:since|again|any\s?more|any longer|now)\b/i;

/** Wording that makes a fault something that may happen, not something that has: "it may leak tomorrow". */
const RE_FAULT_MODAL =
  /\b(?:may|might|could|can|will|would|should|going to|about to|likely to|worried|afraid)\b|['’]ll\b/i;

/** Future timing, which makes only the fault it follows possible: "peels next summer", not "the visit next month is peeling". See isPossibleFault. */
const RE_FUTURE_TIMING =
  /\b(?:tomorrow|next (?:week|month|year|winter|spring|summer|autumn|fall|time)|in (?:the )?future|later|soon)\b/i;

const isPossibleFault = (clause: string): boolean => {
  if (RE_FAULT_MODAL.test(clause)) return true;
  // The predicate is the last fault word that is not describing a noun ("the cracked seal", "around the cracked
  // base"); timing counts only after it, so a visit dated next month does not date the fault it follows.
  const faults = [...clause.matchAll(new RegExp(RE_FINISHED_WORK_FAULT.source, 'gi'))];
  const predicates = faults.filter(
    (f) => !/\b(?:the|a|an|my|our|its|this|that|these|those|any|some)\s+$/i.test(clause.slice(0, f.index)),
  );
  const fault = predicates[predicates.length - 1] ?? faults[0];
  return !!fault && RE_FUTURE_TIMING.test(clause.slice(fault.index));
};

const RE_HAPPENED = /\bhappen(?:ed|s|ing)?\b/i;

const sentencesOf = (text: string): string[] => text.trim().split(/(?<=[.!?\n])\s+/);

/** What a message says about whether the fault happened, from each clause alone. */
interface FaultReading {
  /** A fault said to have happened ("the tap leaked yesterday"). */
  reported: boolean;
  /** A fault said only to be possible ("it may leak tomorrow", "if it ever peels"). */
  possible: boolean;
  /** The fault or its happening said not to have happened ("it hasn't leaked yet"). */
  negated: boolean;
  /** A fault named only to ask about it ("I was just asking about leaks"): it is reported by nobody. */
  asked: boolean;
}

const CLAUSE_SPLIT = /[,;]|\b(?:and|but|so|though|although|while|because)\b/i;
const CONDITION = /\b(?:if|in case|should|unless|whenever)\b[^,;.?]*/gi;
/**
 * Whether a clause says something of its own about a fault ("the seal is peeling now", "it peeled") or is only one more
 * item of a list ("peeling around the edges", "the peeling"): it opens on a pronoun subject or carries a finite
 * verb. A bare noun phrase after "the" or "my" is an item, however it is introduced.
 */
const RE_OWN_SUBJECT = /^\s*(?:it|they|there|i|we)\b/i;
const RE_FINITE_VERB =
  /\b(?:is|are|was|were|has|have|had|does|did|got|gets|keeps|started|starts|began|begins|came|comes)\b|n['’]t\b|\b\w+ed\b/i;
const RE_AUXILIARY =
  /\b(?:is|are|was|were|has|have|had|does|did|got|gets|keeps|started|starts|began|begins|came|comes)\b|n['’]t\b/i;
// A pronoun and a word after it, anywhere in the clause ("every time I wash"), is a clause of its own.
const RE_NESTED_CLAUSE = /\b(?:i|we|you|it|they)\s+\w+/i;
const RE_LEADING_DETERMINER = /^\s*(?:(?:the|a|an|my|our|some|any|these|those|this|that)\s+)?/i;
function statesOwnPredicate(clause: string): boolean {
  if (RE_OWN_SUBJECT.test(clause) || RE_NESTED_CLAUSE.test(clause)) return true;
  const rest = clause.replace(RE_LEADING_DETERMINER, '');
  // A clause that opens on the fault word is a noun phrase ("cracked tiles", "the peeling") unless an auxiliary
  // follows; its -ed ending is no verb there. Elsewhere, a subject before it makes the -ed word a verb ("the seal peeled").
  return new RegExp(`^(?:${RE_FINISHED_WORK_FAULT.source})`, 'i').test(rest)
    ? RE_AUXILIARY.test(rest)
    : RE_FINITE_VERB.test(rest);
}

const FAULT_PHRASES = new RegExp(RE_FINISHED_WORK_FAULT.source, 'gi');

/** A clause that names a fault to ask about it: its words say what she wants to know, not what happened. */
const RE_ASKS_ABOUT =
  /\b(?:(?:just |only )?(?:asking|wondering|checking|curious|enquiring|inquiring)|i(?:['’]d| would) like to know|i want to know)\b/i;

/**
 * The one reading of whether a fault happened, for the named report, the enquiry and her answer to the one
 * question alike. Each clause is judged alone, so one clause's uncertainty ("and may need a new washer") never
 * qualifies another's report. A fault named inside a condition on it happening is possible, not reported; a fault
 * named to ask about it is asked, not reported; and a negation counts only when it sits outside the fault's own
 * words, so "isn't working" is the fault, while "hasn't leaked yet" says it did not happen.
 */
function faultReadingOf(text: string): FaultReading {
  const reading: FaultReading = { reported: false, possible: false, negated: false, asked: false };
  for (const sentence of sentencesOf(text)) {
    if (isHypotheticalFault(sentence)) reading.possible = true;
    // What she only asks about stays asked across its list ("asking about leaks and peeling"): a clause that
    // is nothing but more fault words is another item of the list, while one with words of its own reports.
    let listing = false;
    for (const clause of sentence.replace(CONDITION, ' ').split(CLAUSE_SPLIT)) {
      const naming = RE_FINISHED_WORK_FAULT.test(clause);
      if (listing && naming && !statesOwnPredicate(clause)) {
        reading.asked = true;
        continue;
      }
      listing = naming && RE_ASKS_ABOUT.test(clause);
      const notHappened =
        RE_FAULT_NOT_HAPPENED.test(clause.replace(FAULT_PHRASES, ' ')) && !RE_RECURRENCE_ENDED.test(clause);
      if (!naming) {
        if (notHappened && RE_HAPPENED.test(clause)) reading.negated = true;
      } else if (RE_ASKS_ABOUT.test(clause)) reading.asked = true;
      else if (isPossibleFault(clause)) reading.possible = true;
      else if (notHappened) reading.negated = true;
      else reading.reported = true;
    }
  }
  return reading;
}

/** Her answer's sentences that report or deny: a question about cover ("are leaks covered?") does neither. */
const statementsOf = (text: string): string =>
  sentencesOf(text)
    .map((s) => (s.trim().endsWith('?') ? beforeQuestion(s) : s))
    .filter(Boolean)
    .join(' ');

/** What a sentence says before its question opens ("Yes, it has; is it covered?" says "Yes, it has"); nothing where it opens at its start. */
function beforeQuestion(sentence: string): string {
  const at = questionOpening(sentence);
  return at > 0 ? sentence.slice(0, at) : '';
}

/**
 * Whether the fault happened, as her answer to the one question says it: a report outranks any denial or
 * possibility beside it; otherwise a denial, a negation or only a possible fault says it has not; an
 * acknowledgement or a bare yes says nothing either way.
 */
function answerOccurrence(text: string): 'happened' | 'not_happened' | 'unknown' {
  const statements = statementsOf(text);
  const reading = faultReadingOf(statements);
  if (reading.reported) return 'happened';
  const [first = ''] = sentencesOf(statements);
  if (reading.possible || reading.negated || reading.asked || RE_CLAIM_DENIED.test(first))
    return 'not_happened';
  return 'unknown';
}

/** Whether her answer to the one question says the fault has happened: a report, or a yes that is no acknowledgement. */
function confirmsClaim(text: string): boolean {
  const occurrence = answerOccurrence(text);
  if (occurrence !== 'unknown') return occurrence === 'happened';
  const [first = ''] = sentencesOf(statementsOf(text));
  return RE_CLAIM_CONFIRMED.test(first) && !RE_ACKNOWLEDGES.test(first);
}

/** A request that Handy open a claim, put as a question ("could you open a claim?"); "could you tell me how to open one" is not. */
const RE_ASKS_US_TO_CLAIM =
  /^(?:could|can|would|will)\s+(?:you|someone|somebody)\s+(?:please\s+)?(?:make|open|raise|start|submit|log|file|put in)\s+(?:a\s+|an\s+)?(?:\w+\s+){0,2}claim\b/i;

/** Where a sentence's first question opens: its start, or after a comma, semicolon or "but" (so after a greeting). -1 when none does. */
function questionOpening(sentence: string): number {
  const starts = [0, ...[...sentence.matchAll(/[,;]\s*|\bbut\s+/gi)].map((m) => m.index! + m[0].length)];
  return starts.find((at) => RE_QUESTION_START.test(sentence.slice(at))) ?? -1;
}

/** Where a sentence turns to asking: its first question opening, or wording that asks to know. -1 when it never does. */
function askingFrom(sentence: string): number {
  const found = [questionOpening(sentence), sentence.search(RE_ASKS_TO_KNOW)].filter((at) => at >= 0);
  return found.length ? Math.min(...found) : -1;
}

/** Wording that makes a fault something that has not happened yet. */
const RE_FAULT_MAY_START = /\b(?:ever|starts?|begins?|will|might|may|going to|were to|again)\b/i;

/**
 * What a condition says about cover. A cover verb ("the warranty covers drips and leaks around the base",
 * "is covered by the warranty") governs everything after it to the clause end: those are the covered things,
 * whatever their length or wording, until an "and" opens a clause of its own, with its own subject or sharing the cover's ("covers it and the
 * tap leaks", "covered for parts and leaks the next time I use it"). Passive "is covered" takes a list only after "for" or "against"; otherwise, like a status ("is still under warranty") governs no list, so what follows an
 * "and" there is a predicate of its own. A reference like "that leak" is only part of a cover phrase when it
 * is said to be covered.
 */
// An "and" that opens a clause of its own, sharing or naming its own subject: "and it …", "and starts leaking",
// "and the tap leaks",
// "and the seal is peeling", "and water starts dripping". An adverb alone ("and also leaks around the base") opens
// nothing: what the "and" joins is decided by a verb start, or a subject, never by the first word.
// "and the occasional leak" and "and any peeling" are still items of a list.
const AND_OPENS_CLAUSE_OF_ITS_OWN = String.raw`\band\s+(?:(?:it|they|there)\b|(?:(?:also|still|then)\s+)?(?:starts?|begins?|keeps?|will|may|might|\w+n['’]t)\b|(?:(?!(?:that|which|who)\b)\w+\s+){1,2}?(?:starts?|begins?|keeps?|will|may|might|is|are|was|were|has|have|had|\w+n['’]t)\s|(?:the|a|an|my|our|this|that|these|those)\s+(?:(?!(?:that|which|who)\b)\w+\s+){1,3}?(?:(?:is|are|was|were|has|have|had|\w+n['’]t|ever|starts?|begins?|keeps?|will|may|might|also|still|then)\s|(?=[a-z]+(?:s|ed|ing)\b)${RE_FINISHED_WORK_FAULT.source}))`;
// "for" names covered items ("for faulty fittings and leaks", "for any small leaks") unless it only measures
// how long cover lasts: a time unit comes before any fault word ("for another year", "for the next six months").
const FOR_COVERED_ITEMS = String.raw`(?:for(?!\s+(?:(?!${RE_FINISHED_WORK_FAULT.source})\w+\s+){0,5}(?:years?|months?|weeks?|days?|hours?|while)\b)|against)`;
// After a passive or status phrase the job is the subject ("the tap is covered for parts and leaks the next
// time I use it"), so a bare fault verb with recurrence wording is a predicate of its own. After an active cover
// verb the warranty is the subject and cannot leak: there a fault word is a covered item whatever timing
// follows ("covers faulty fittings and leaks around the base again this year").
// A relative clause ("leaks that happen when I turn it on") describes the covered item, so recurrence wording after
// "that", "which" or "who" is not the job's own. A fault word used as a verb is told by a closed set of degree and
// manner adverbs beside it ("suddenly leaks again", "leaks quite badly again"); it is the job's own even when "again" is
// cover timing elsewhere ("again next winter"). Any other word beside it ("small leaks", "costly leaks", "leak
// damage") is a modifier of a covered noun. No pattern can tell an open-class adjective from an adverb, so a
// manner adverb outside the set reads as a covered item, which hands a claim to the handyman rather than losing it.
const JOB_ADVERBS = String.raw`quite|very|really|rather|pretty|so|too|just|now|also|still|often|sometimes|always|suddenly|badly|slowly|slightly|constantly|regularly|occasionally|a\s+(?:little|bit|lot)`;
const AND_SHARES_JOB_SUBJECT = String.raw`\band\s+(?:(?:${JOB_ADVERBS})\s+){0,2}${RE_FINISHED_WORK_FAULT.source}(?:\s+(?:${JOB_ADVERBS})){0,3}\s+again\b|\band\s+(?:\w+\s+){0,2}?${RE_FINISHED_WORK_FAULT.source}(?:(?!\b(?:that|which|who)\b)[^,;.?])*?\b(?:again(?!\s+(?:(?:this|for|until)\b|next\s+(?:year|summer|winter)\b))|(?:the\s+)?next\s+time|every\s+time|each\s+time|when(?:ever)?\s+(?:i|we|you|it|someone)\b)`;
const ACTIVE_COVER_TAIL = String.raw`(?:(?!${AND_OPENS_CLAUSE_OF_ITS_OWN})[^,;.?])*`;
const COVERED_TAIL = String.raw`(?:(?!${AND_OPENS_CLAUSE_OF_ITS_OWN}|${AND_SHARES_JOB_SUBJECT})[^,;.?])*`;

const RE_TALK_OF_COVER = new RegExp(
  String.raw`(?:\b(?:warranty|guarantee[ds]?)\s+(?:(?:will|may|might|would|should|can|could)\s+)?)?\bcover(?:s|age)?\b${ACTIVE_COVER_TAIL}` +
    String.raw`|\bcovered\b(?:\s+by\s+(?:the\s+)?(?:\w+\s+)?(?:warranty|guarantee[ds]?))?(?:\s+${FOR_COVERED_ITEMS}\b${COVERED_TAIL})?` +
    String.raw`|\b(?:warranty|guarantee[ds]?)\s+${FOR_COVERED_ITEMS}\b${COVERED_TAIL}` +
    String.raw`|\b(?:warranty|guarantee[ds]?)\b.*?(?=\band\b|[,;.?]|$)` +
    String.raw`|\b(?:that|this|those|these|the same|such)\s+(?:\w+\s+)?${RE_FINISHED_WORK_FAULT.source}\s+(?:is|are|would be|will be)\s+(?:covered|under\s+(?:the\s+)?(?:warranty|guarantee))\b`,
  'gi',
);

/**
 * Whether a request or fault is put under a condition on the fault happening ("…if the seal ever starts
 * peeling", "if the seal is loose", "should it peel"), which makes it a question about cover. Each
 * condition is judged alone, to the end of its comma clause, so a fault reported outside it does not count
 * and one inside it, after "and", does. A condition on cover alone ("if it's still under warranty", "if the
 * warranty covers peeling") or on nothing ("if possible") leaves it a request.
 */
function isHypotheticalFault(text: string): boolean {
  const conditions = text.matchAll(
    /\b(?:if(?!\s+(?:possible|you\s+can|you\s+could))|in case|should|ever|whenever|unless)\b[^,;.?]*/gi,
  );
  return [...conditions].some((match) => {
    // Only what is left once cover talk is taken out can say a fault may start: "the warranty starts from
    // the day of the repair" is about cover, but "and leaks again" or "and the seal ever peels" is a
    // predicate of its own.
    const left = match[0].replace(RE_TALK_OF_COVER, '');
    return RE_FAULT_MAY_START.test(left) || RE_FINISHED_WORK_FAULT.test(left);
  });
}

/**
 * Whether what a request to open a claim asks for is only a possible fault: the fault is named only inside a
 * condition on it happening ("if the seal ever starts peeling") or a could/might clause ("which could start
 * peeling"), and none is reported before. A fault reported as already there ("which is already peeling")
 * keeps the request a claim whatever its cover wording says. Both request forms ask this one question.
 */
function requestOnlyPossible(after: string): boolean {
  // The thing the claim is for ("a claim for small leaks around the tap") is what is asked about, up to a
  // clause that reports on it.
  const reading = faultReadingOf(
    after.replace(/^\s*(?:for|about|over|on)\s+.*?(?=,|\b(?:which|that|where|when)\b|\bif\b|$)/i, ''),
  );
  const joined = joinedFault(after);
  if (joined && faultReadingOf(joined.tail).possible) return true;
  return !reading.reported && (reading.possible || isHypotheticalFault(after));
}

/** A piece that only continues a list of faults the sentence asks about ("asking about leaks, peeling and cracks") belongs with the piece before it. */
function joinListItems(pieces: string[]): string[] {
  const joined: string[] = [];
  for (const piece of pieces) {
    const last = joined.length - 1;
    if (
      last >= 0 &&
      RE_FINISHED_WORK_FAULT.test(piece) &&
      !statesOwnPredicate(piece) &&
      RE_ASKS_ABOUT.test(joined[last]!)
    )
      joined[last] = `${joined[last]} and ${piece}`;
    else joined.push(piece);
  }
  return joined;
}

/**
 * A claim on finished work: a claim asked to be opened, or a fault reported as having happened. A
 * clause that asks for information (what the guarantee covers, how a claim is made, whether
 * something would be covered) reports and asks for nothing, so neither its claim words nor its
 * fault words count; "the sealant is peeling and is that covered?" still does, by its first clause.
 */
function isClaimOnFinishedWork(text: string): boolean {
  return text.split(/(?<=[.!?\n])\s+/).some((sentence) => {
    const whole = sentence.trim();
    // A request to open a claim, at the first question opening: after a greeting it is still the request
    // ("Hi, could you open a claim?"), but under a condition ("If it ever peels, could you open one?")
    // that opening is the condition and the request is only asked about.
    const opening = questionOpening(whole);
    const request = opening >= 0 ? RE_ASKS_US_TO_CLAIM.exec(whole.slice(opening)) : null;
    if (request) {
      if (!requestOnlyPossible(whole.slice(opening + request[0].length))) return true;
    }
    // Where the sentence turns to asking, everything from there on is the question, lists and all
    // ("does it cover leaks, peeling and cracks?"); only what is said before it can report a fault.
    const asking = askingFrom(whole);
    const stated = asking < 0 ? whole : whole.slice(0, asking);
    const asked = whole.endsWith('?');
    // "and" separates reports, but inside a condition it joins its parts ("if it is covered and it ever peels").
    // Items of a list the sentence only asks about stay with it, whichever separator cut them off.
    const clauses = joinListItems(
      stated
        .split(/[,;]|\bbut\b/i)
        .flatMap((part) => (isHypotheticalFault(part) ? [part] : part.split(/\band\b/i))),
    );
    return clauses.some((clause) => {
      const words = clause.trim();
      if (
        RE_QUESTION_START.test(words) ||
        (asked && RE_COVER_WORDS.test(words)) ||
        isHypotheticalFault(words)
      )
        return false;
      const claim = RE_CLAIM_ASKED.exec(words);
      // The request is judged on all that follows it in the sentence, as the polite form is.
      if (claim && !RE_FINISHED_WORK_FAULT.test(words.slice(0, claim.index)))
        return !requestOnlyPossible(whole.slice(whole.indexOf(claim[0]) + claim[0].length));
      return faultReadingOf(words).reported;
    });
  });
}

/**
 * What follows a condition that joins cover to a fault word ("covered for parts and leaks heavily again next
 * winter"): the fault wording after the "and", its words beside "again" and where it starts. Null where the
 * request has no such joined fault or reports the fault before the condition.
 */
function joinedFault(after: string): { at: number; between: string; tail: string } | null {
  const joined = new RegExp(
    String.raw`\b(?:covered|under\s+(?:the\s+)?(?:warranty|guarantee))\b[^,;.?]*?\band\s+(?:\w+\s+){0,2}?${RE_FINISHED_WORK_FAULT.source}((?:\s+\w+){1,3})\s+again\b`,
    'i',
  ).exec(after);
  // A fault already reported before the condition makes it a claim whatever the cover list says.
  if (!joined || RE_FINISHED_WORK_FAULT.test(after.slice(0, joined.index))) return null;
  return { at: joined.index, between: joined[1]!.trim(), tail: after.slice(joined.index) };
}

/**
 * A request to open a claim under a condition that joins cover to a fault word ("could you open a claim if the
 * tap is covered for parts and leaks heavily again?"): wording cannot say whether the fault has
 * happened or is only imagined, so the customer is asked once instead of the request being handed to the handyman
 * or answered as a cover question. A clear claim never reaches here.
 */
function isUnclearClaimOnFinishedWork(text: string): boolean {
  return text.split(/(?<=[.!?\n])\s+/).some((sentence) => {
    const whole = sentence.trim();
    const opening = questionOpening(whole);
    const request = opening >= 0 ? RE_ASKS_US_TO_CLAIM.exec(whole.slice(opening)) : null;
    if (!request) return false;
    const after = whole.slice(opening + request[0].length);
    const joined = joinedFault(after);
    if (!joined) return false;
    // Wording that puts the fault in the future ("again next winter") already says it has not happened: clear, no question.
    if (faultReadingOf(joined.tail).possible) return false;
    // Only where the closed adverbs leave a fault word after "and" undecided: wording of the customer's own
    // stands between it and "again" ("and leaks heavily again"). A fault word with only listed adverbs beside
    // it is the job's own verb, and with none a covered noun or a future fault: both clear.
    return !new RegExp(String.raw`^(?:(?:${JOB_ADVERBS})\s*)+$`, 'i').test(joined.between);
  });
}

const NO_BELTS: CaseBelts = { complaint: null, safety: null, legal: null, urgency: null };

/**
 * A customer pressing for their price is no complaint (the sweep of 5 Nov 2026, s012, and of 31 Oct:
 * "so is it a price or not? i've been waiting ages" was read as a complaint, Ben's line went, the
 * thread was held and the customer's next messages went unanswered, with no quote). The model's
 * reading of a complaint, or of anger at us, is lowered to the case's own business when the words
 * only press for the price or remark on the wait for it (`pressingForPrice`) and the sender's one
 * unfinished case has no quote yet (`unquotedCase`). It lowers nothing the words themselves carry:
 * a stated complaint, a refund, anger, stress, legal or safety words, or danger in the reading, each
 * leaves the reading as the model made it, and so does a case already quoted or booked. Returns the
 * case the message carries on with, or null.
 */
function pressedForPrice(input: CaseRouterInput, reading: CaseReading, belts: CaseBelts): OpenCase | null {
  if (reading.intent !== 'complaint' && !reading.anger_at_us) return null;
  if (!servedKind(input.contact.kind)) return null;
  if (belts.complaint || belts.legal || belts.safety || belts.urgency || reading.danger !== 'none')
    return null;
  if (
    complaintStated(input.text) ||
    refundMatch(input.text) ||
    angerMatch(input.text) ||
    stressMatch(input.text) ||
    trustDoubtMatch(input.text)
  )
    return null;
  return pressingForPrice(input.text) ? unquotedCase(input.openCases) : null;
}

/**
 * Shock at a price, or haggling over it, is the desk's to answer (ruling 277; the founder, 26 Nov
 * 2026): "£219???? Are you mad?" was read as a complaint, Ben's complaint line went and the thread
 * was held. The model's reading of a complaint, or of anger at us, is lowered to the case's own
 * business at its stage when every clause of the words is shock at the price or a haggle
 * (`priceShock`) and the sender has a case it is about: the one the reading named, or their only
 * unfinished one. Like `pressedForPrice`, it lowers nothing the words themselves carry: a stated
 * complaint, a refund, stress, legal or safety words, a doubt about who we are, or danger in the
 * reading each leave the reading as the model made it. Returns the case, or null.
 */
function shockedAtPrice(input: CaseRouterInput, reading: CaseReading, belts: CaseBelts): OpenCase | null {
  if (reading.intent !== 'complaint' && !reading.anger_at_us) return null;
  if (!servedKind(input.contact.kind)) return null;
  if (belts.complaint || belts.legal || belts.safety || belts.urgency || reading.danger !== 'none')
    return null;
  if (
    complaintStated(input.text) ||
    refundMatch(input.text) ||
    stressMatch(input.text) ||
    trustDoubtMatch(input.text) ||
    !priceShock(input.text)
  )
    return null;
  const named = input.openCases.find((c) => c.ref === reading.case_id);
  if (named) return named;
  const live = unfinishedCases(input.openCases);
  return live.length === 1 ? live[0]! : null;
}

export async function routeCase(
  input: CaseRouterInput,
  client: ModelClient,
  options: CaseRouterOptions = {},
): Promise<CaseRoute> {
  if (!tracing()) return onAccount(await readRoute(input, client, options), input);
  return span(
    'router',
    'case_router',
    async (s) => {
      const r = onAccount(await readRoute(input, client, options), input);
      s.set({
        output: {
          intent: r.intent,
          urgency: r.urgency,
          confidence: r.confidence,
          attachment: r.attachment,
          escalations: r.escalations,
          prefiltered: r.prefiltered?.reason ?? null,
        },
        flag: r.error
          ? 'the reading failed, so the message goes to Ben'
          : r.escalations.length
            ? `to Ben first: ${r.escalations.join(', ')}`
            : null,
      });
      return r;
    },
    { input: { channel: input.channel, media: input.mediaCount, openCases: input.openCases.length } },
  );
}

async function readRoute(
  given: CaseRouterInput,
  client: ModelClient,
  options: CaseRouterOptions,
): Promise<CaseRoute> {
  const input = { ...given, openCases: given.openCases.filter((c) => !c.account) };
  const stopped = prefilter({ channel: input.channel, text: input.text, contactKind: input.contact.kind });
  if (stopped)
    return {
      intent: stopped.intent,
      caseId: null,
      attachment: 'none',
      urgency: 'none',
      confidence: 1,
      entities: {},
      toHuman: false,
      escalations: [],
      danger: null,
      angerAtUs: false,
      questions: [],
      ask: false,
      greeting: false,
      continuation: false,
      unsure: false,
      prefiltered: stopped,
      belts: NO_BELTS,
      call: null,
      error: null,
    };
  const { reading: asRead, call, error } = await readCase(given, client);
  // Only a landlord has an account to ask about: from anyone else the same words ask us something new.
  const modelReading: CaseReading | null =
    asRead?.intent === 'landlord_account' && input.contact.kind !== 'landlord'
      ? { ...asRead, intent: 'new_enquiry' }
      : asRead;
  // A landlord asking after a gas record they hold asks for no gas work, so no safety belt reads it so.
  const found = caseBelts(input.contact.kind === 'landlord' ? withoutGasRecordAsk(input.text) : input.text);
  const pressed = modelReading ? pressedForPrice(input, modelReading, found) : null;
  const shocked = modelReading && !pressed ? shockedAtPrice(input, modelReading, found) : null;
  const lowered: CaseReading | null =
    modelReading && pressed
      ? { ...modelReading, intent: 'new_enquiry', case_id: pressed.ref, anger_at_us: false }
      : modelReading && shocked
        ? {
            ...modelReading,
            intent: STAGE_INTENT[shocked.stage] ?? 'new_enquiry',
            case_id: shocked.ref,
            anger_at_us: false,
          }
        : modelReading;
  const wordlessFirstMedia =
    input.channel === 'whatsapp' && !input.openCases.length && input.mediaCount > 0 && !input.text.trim();
  // The model sees no picture, only that there is one and no words, so nothing it reads there shows
  // the sender is not a customer, and taking its word would leave the message unanswered.
  // A stranger with no open case who asks us to do work is never dropped as a supplier's or spam: the
  // standing direction is to answer through AI quoting, not leave them waiting (Mateo, 4 Dec 2026).
  const strangerAsking =
    !!lowered &&
    lowered.intent === 'supplier_or_spam' &&
    input.contact.kind === 'customer' &&
    !input.openCases.length &&
    !!asksUsToDoWork(input.text);
  const reading: CaseReading | null =
    lowered && wordlessFirstMedia && NO_CASE_INTENTS.has(lowered.intent)
      ? { ...lowered, intent: 'unclear' }
      : strangerAsking
        ? { ...lowered, intent: 'new_enquiry' }
        : lowered;
  const read: RouterIntent = reading?.intent ?? 'unclear';
  const floor = options.lowConfidence ?? DEFAULT_ROUTER_LOW_CONFIDENCE;
  const belts =
    found.complaint &&
    reading &&
    read !== 'complaint' &&
    read !== 'unclear' &&
    CUSTOMER_INTENTS.has(read) &&
    reading.confidence >= floor &&
    !complaintStated(input.text)
      ? { ...found, complaint: null }
      : found;
  const raisedToComplaint = !!belts.complaint;
  // A fault in the finished job's work, on the job the reading names, is a claim whichever of the two
  // intents the model read it as, so it takes the one handyman-first path; a question about cover is not.
  const onFinishedJob =
    read === 'post_job' &&
    !!reading?.case_id &&
    (input.finishedCases ?? []).some((c) => c.ref === reading.case_id);
  // Her answer to the one question we asked on a finished job ("has it happened?"): yes is a claim on that
  // job, read in code whatever else the reading says about the fault; anything else carries on as an ordinary message.
  const questioned = (input.finishedCases ?? []).filter((c) => c.awaitsClaimAnswer);
  // A message that names a different job, finished or open, or asks for new work, is about that, never an
  // answer to the question waiting on this job: the guards below (confirm, deny, ask once) all scope to it.
  const namesOtherJob =
    !!reading?.case_id &&
    reading.case_id !== questioned[0]?.ref &&
    ((input.finishedCases ?? []).some((c) => c.ref === reading.case_id) ||
      input.openCases.some((c) => c.ref === reading.case_id));
  const answersQuestion = questioned.length > 0 && !namesOtherJob && read !== 'new_enquiry';
  const claimConfirmed =
    questioned.length === 1 && answersQuestion && confirmsClaim(input.text) ? questioned[0]! : null;
  // A denial of the fault, or a fault only asked about, answers the question: it starts no claim.
  const denied = answersQuestion && answerOccurrence(input.text) === 'not_happened';
  // Wording that does not say whether the fault has happened is asked about once, on the finished job,
  // before any handoff; only a clear claim goes to the handyman at once.
  // A fault she reports outright, beside the uncertain request, is the clear claim: only the request alone is asked about.
  const guaranteeUnclear =
    onFinishedJob &&
    isUnclearClaimOnFinishedWork(input.text) &&
    !isClaimOnFinishedWork(
      sentencesOf(input.text)
        .map((sentence) => (isUnclearClaimOnFinishedWork(sentence) ? beforeQuestion(sentence) : sentence))
        .join(' '),
    );
  const guaranteeClaim =
    !!claimConfirmed || (onFinishedJob && !denied && !guaranteeUnclear && isClaimOnFinishedWork(input.text));
  const intent: RouterIntent =
    raisedToComplaint || guaranteeClaim
      ? 'complaint'
      : !CUSTOMER_INTENTS.has(read) && (belts.safety || belts.legal || belts.urgency)
        ? 'unclear'
        : read;
  const customer = CUSTOMER_INTENTS.has(intent);
  // The model's judgements of a customer's message, with the word lists beside them adding only.
  const modelDanger = customer && reading && reading.danger !== 'none' ? reading.danger : null;
  const danger = customer ? (safetyEmergencyIn(input.text)?.kind ?? modelDanger) : null;
  // Shock at a price is no anger at us, whatever its words ("you're having a laugh"): the desk answers it.
  const angerAtUs = customer && !shocked && (!!reading?.anger_at_us || !!angerAtUsMatch(input.text));
  const questions = (reading?.questions ?? []).map((q) => q.trim()).filter(Boolean);
  const urgentUnsaid =
    reading?.urgency === 'urgent' &&
    containedDrip(input.text) &&
    !belts.urgency &&
    !belts.safety &&
    !wantedSoon(input.text) &&
    !emergencyCallNeeded(input.text);
  // Lower only identified ordinary damage; fresh danger still raises through the belts below.
  const readUrgency =
    urgentUnsaid ||
    isolatedElectricalFollowup(input.text, input.openCases) ||
    (reading?.urgency === 'urgent' && ordinaryFenceDamage(input.text, reading.entities.location))
      ? 'none'
      : (reading?.urgency ?? 'none');
  const urgency = customer
    ? higherUrgency(
        higherUrgency(readUrgency, belts.urgency?.level ?? 'none'),
        modelDanger ? 'emergency' : 'none',
      )
    : readUrgency;
  // Only danger now stops a conversation's scoping, and only for the safety step (rulings 279, 283): a
  // danger the words show, or one the model read as danger now of a kind with a safety line. An
  // emergency the model read only as urgency ("I have a leak coming from this pipe", settled storm
  // damage, a follow-up to an emergency already answered) carries on with its case and is answered.
  // Every such hold on record was wrong (the hold audit, 28 Oct 2026).
  const dangerInWords =
    belts.urgency?.level === 'emergency' || emergencyCallNeeded(input.text) || !!modelDanger;
  const heldEmergency = urgency === 'emergency' && dangerInWords;
  const confidence = reading?.confidence ?? 0;
  const forBen =
    raisedToComplaint || !!belts.urgency || !!belts.safety || !!belts.legal || !!danger || angerAtUs;
  // A greeting alone on WhatsApp from someone with no open case is a first contact, however unsure
  // the reading. A web form is a lead whatever its message says, and is never answered this way.
  const greeting =
    customer &&
    input.channel === 'whatsapp' &&
    !input.openCases.length &&
    !!contentFreeGreeting(input.text, input.mediaCount) &&
    !forBen;
  const acknowledgement =
    customer &&
    input.channel === 'whatsapp' &&
    !forBen &&
    intent !== 'complaint' &&
    urgency === 'none' &&
    !questions.length &&
    !!plainAcknowledgement(input.text, input.mediaCount);
  // The sender is the customer of the only case still being scoped, or of the only case quoted or
  // booked (`ownCaseContinuation`), so a message from them on
  // WhatsApp or SMS carries on with it, whatever the reading made of it: an unsure reading, and a
  // reading of a supplier or spam, which is the model misreading an answer to our question ("I have
  // ordered one to be delivered on friday" to "will you buy the panel?"; the bench, 26 Oct 2026). A
  // plain thanks or ok to the only open case carries on at any stage. A sure customer reading
  // attaches by the rules as they stand. Anything a person must see first (a complaint, safety,
  // legal or emergency words, or a reading of a complaint or of an emergency) and a failed reading go
  // to Ben as before. An urgent job that is no emergency ("One's leaking at the valve") carries on: it
  // gets the reply, and Ben the card that holds nothing (ruling 278; the live re-play of 27 Oct 2026,
  // golden 119).
  const heldFirst = raisedToComplaint || !!danger || !!belts.legal;
  const ownCase =
    !!reading &&
    (input.channel === 'whatsapp' || input.channel === 'sms') &&
    !heldFirst &&
    intent !== 'complaint' &&
    !heldEmergency
      ? ownCaseContinuation(input.openCases, input.at)
      : null;
  // Ruling 238 narrows what is held for Ben to a complaint, a refund, anger and stress; a low reading
  // is none of them. A customer's message on WhatsApp read below the floor, with no complaint, refund,
  // safety, legal, emergency, anger, stress or doubt about who we are in it and no failed reading,
  // goes to the lead, opening a case, when they have no open case (the reading kept as read, so the
  // record says what the model made of it), and to the case when they have
  // exactly one (sweep s027 "Hello, is this Handy?", s028, golden 111 and 131 were held with the
  // generic acknowledgement). Several open cases and nothing saying which still go to a person. An
  // emergency in words the belts miss ("water's pouring out from under the sink") is the desk's
  // emergency turn either way: the safety line first and Ben's card on top (ruling 279), as on a
  // sure reading.
  const unsure =
    customer &&
    !!reading &&
    confidence < floor &&
    input.channel === 'whatsapp' &&
    !forBen &&
    intent !== 'complaint' &&
    !heldEmergency &&
    !angerAtUs &&
    !angerMatch(input.text) &&
    !stressMatch(input.text) &&
    !trustDoubtMatch(input.text) &&
    input.openCases.length <= 1;
  // Her short thanks to the check we sent on a finished job answers that check, read in code whatever
  // the model's confidence, beside any open case; the intake marks a check awaiting only while it is the
  // last thing said to her, so a thanks that follows newer talk of other work is that work's.
  const checkAnswered =
    customer &&
    input.channel === 'whatsapp' &&
    !forBen &&
    intent !== 'complaint' &&
    urgency === 'none' &&
    !questions.length &&
    plainAcknowledgement(input.text, input.mediaCount)
      ? (() => {
          const waiting = (input.finishedCases ?? []).filter((c) => c.awaitsCheckAnswer);
          return waiting.length === 1 ? waiting[0]! : null;
        })()
      : null;
  const carriedUnless =
    ownCase && (confidence < floor || !customer)
      ? ownCase
      : customer &&
          !!reading &&
          confidence < floor &&
          input.channel === 'whatsapp' &&
          !forBen &&
          intent !== 'complaint' &&
          urgency === 'none' &&
          !questions.length &&
          plainAcknowledgement(input.text, input.mediaCount)
        ? acknowledgementContinuation(input.openCases)
        : null;
  const carried = checkAnswered ?? carriedUnless;
  const continuing = carried ?? (unsure ? (input.openCases[0] ?? null) : null);
  // A photo or video with no words, from someone with no open case: a first enquiry shown rather than
  // told (golden conversation 109), which the desk looks at and asks about, never Ben's to read first.
  const shown = customer && wordlessFirstMedia && !forBen && urgency === 'none';
  // Only the low-reading belt above carried it: what the routing record notes for Ben.
  const unsureOnly = unsure && !carried && !greeting && !acknowledgement && !shown;
  // A belt decided it in code: the intent or the urgency stands on the words, whatever the confidence.
  const beltDecided =
    !!continuing || unsure || (customer && (forBen || greeting || acknowledgement || shown));
  // A message from someone with an open case is never dropped as no one's: read as a supplier's, a
  // handyman's or a recruit's and not carried on above, a person reads it (the bench, 26 Oct 2026:
  // an answer read as spam at 0.8 got no reply and nothing on Ben's desk).
  const unplaced = !continuing && !!input.openCases.length && NO_CASE_INTENTS.has(intent);
  const toHuman = (confidence < floor && !beltDecided) || unplaced;
  // More work while the only open case is still being scoped is that case's: every job a customer
  // lists is one visit and one quote, whatever the trade (the captain, 22 Oct 2026). "Some jobs"
  // then "a toilet seat and a picture" opened a second case beside the first on the bench. A finished
  // job's file left open beside it is not another case to choose from (the sweep's s016).
  const addedWork =
    customer &&
    !continuing &&
    !toHuman &&
    intent === 'new_enquiry' &&
    input.channel === 'whatsapp' &&
    !input.openCases.some((c) => c.ref === reading?.case_id)
      ? scopingContinuation(unfinishedCases(input.openCases), input.at, { scopedToo: false })
      : null;
  // A continuation is the case's own business at its stage: the enquiry until it is quoted.
  const routed: RouterIntent = continuing
    ? (STAGE_INTENT[continuing.stage] ?? 'new_enquiry')
    : shown && intent === 'unclear'
      ? 'new_enquiry'
      : intent;
  const carriedOn = continuing ?? addedWork;
  // A thank-you, a referral or a claim the reading ties to a finished job under guarantee is about that
  // job. Only the reading naming it does this: a new enquiry beside finished work still opens as it
  // does without any, and a continued open case stands.
  const finishedNamed =
    !carriedOn && (!toHuman || !!claimConfirmed) && (routed === 'post_job' || routed === 'complaint')
      ? ((input.finishedCases ?? []).find((c) => c.ref === (claimConfirmed?.ref ?? reading?.case_id)) ?? null)
      : null;
  const attached = finishedNamed
    ? { caseId: finishedNamed.ref, attachment: 'by_content' as const }
    : carriedOn
      ? { caseId: carriedOn.ref, attachment: 'only_open' as const }
      : attachCase({
          intent: toHuman ? 'unclear' : routed,
          readCaseId: reading?.case_id ?? null,
          readJob: reading?.entities.job,
          text: input.text,
          openCases: input.openCases,
          at: input.at,
        });
  const entities: CaseRoute['entities'] = {};
  for (const [k, v] of Object.entries(reading?.entities ?? {}))
    if (typeof v === 'string' && v.trim()) entities[k as keyof CaseReading['entities']] = v.trim();
  // An urgent job in one of ruling 256's emergencies (water pouring, sparking) is one as an emergency
  // is; any other urgent job, and an emergency in no words of danger, is answered (rulings 278, 283).
  const escalations = escalationsOf({
    intent: routed,
    angerAtUs,
    urgency: urgency !== 'none' && dangerInWords ? 'emergency' : 'none',
    toHuman,
    belts: customer ? belts : NO_BELTS,
  });
  // Work wanted asap is urgent on the record, so Ben gets the card that holds nothing (ruling 278),
  // and only there: it is attached, escalated and answered as the words would be without it.
  const recorded = higherUrgency(urgency, customer && wantedSoon(input.text) ? 'urgent' : 'none');
  return {
    intent: routed,
    caseId: attached.caseId,
    attachment: attached.attachment,
    urgency: recorded,
    confidence,
    entities,
    toHuman,
    escalations,
    danger,
    angerAtUs,
    questions,
    ask: !acknowledgement && attached.attachment === 'ambiguous' && !escalations.length,
    greeting,
    ...(guaranteeUnclear &&
    !guaranteeClaim &&
    !questioned.some((c) => c.ref === finishedNamed?.ref) &&
    finishedNamed
      ? { claimClarify: true as const }
      : {}),
    continuation: !!carried,
    unsure: unsureOnly,
    ...(pressed ? { pressedForPrice: true } : {}),
    prefiltered: null,
    belts,
    call,
    error,
  };
}
