import { questionAfterPostcode, scopingQuestionsIn, RE_MEDIA_ASK } from './tools/lead';
import { runawayIn } from './turn/runaway';
import { gateBriefOf, leadCaseOf } from './turn/desk-case';
import { gate as taxonomyGate } from '@handy-os/domain';
import { GATE_TAXONOMY, UNSURE_STOP_QUESTION, launchAutonomy } from '@handy-os/contracts';
import { communicationBlocks, communicationThreshold, withPreferenceEvidence } from './router/communication';
import { detectOptOut, isBareYes, qualifiedStop } from '@handy-os/comms';
/**
 * The desk: one pipeline per customer turn, with one exit.
 *
 *   route        the router names the intent and at most two lanes, with its deterministic belts
 *                under the reading (./router/).
 *   stop         an opt-out, a person in control, a turn that is not a customer's, or a reading
 *                that failed and named something only a person should read: nothing is composed.
 *   fixed lines  a complaint, a refund, a trust doubt, gas or asbestos get the business's own line,
 *                in its signed words, and the item waits for a person. Nothing stops the
 *                conversation whole (rulings 247, 254).
 *   gather       Scoping reads the turn and returns facts and a proposal, never prose
 *                (./scoping-specialist.ts). Quoting drafts when a drafter is handed in
 *                (DeskDeps.quoting). Scheduling and Service are not lanes yet. Neither returns prose.
 *   call offer   once the customer has described the job, to a lead who has not spoken to a person
 *                (rulings 250, 258, 259; @handy-os/desk call-offer.ts).
 *   compose      one composer call, with at most one retry (./composer.ts).
 *   guard        the eleven guards over every sentence (@handy-os/desk guards.ts). A reply that
 *                fails twice is held for a person and never sent.
 *   send         through the outbound gate and nowhere else (./gate.ts).
 *   record       the route, the run, its model calls and cost, the send and the ask ledger, on the
 *                conversation.
 *
 * Lifted from handyservices-app `server/comms-v2/desk/desk.ts`, whose `runTurn` this is with the
 * lanes that are not built here taken out. What that leaves different, on purpose:
 *
 *   - Quoting drafts when a drafter is handed in (DeskDeps.quoting). Scheduling and Service are not
 *     lanes yet. A subject the router gives to one of them is held for a person as its own item,
 *     named for the lane that would have answered it, and the rest of the turn is still answered.
 *     No subject is dropped in silence.
 *   - There is no live quote, so no figure may be read from one: the router's money hook is the
 *     Quoting lane's to hand in (`quotingRoute`), and until it does money is a person's.
 *   - The send is the gate's. A shut WhatsApp window is the gate's refusal; the template that may
 *     go in its place belongs to the channel layer, so here the turn is held with the reason.
 *   - A change of details, a quote reissue, the diary and the chase of an approver who has not
 *     acted are their lanes' and came across with none of them.
 *
 * Nothing here opens a table or names a provider. The store hands the conversation in; the model
 * client, the gate, the knowledge base, the fixed lines and the call's times are all handed in.
 */
import { randomUUID } from 'node:crypto';
import { rethrowObsoleteWork } from './currentness';
import { confirmsRequote, pendingSettled, pricesAtOnce } from './requote';
import {
  ANSWER_THE_REST,
  ANSWERED_BESIDE_BENS_LINE,
  BUBBLE_CEILING,
  BUBBLE_MAX_CHARS,
  CALL_HOLDING_LINE,
  EMERGENCY_HOLDING_LINE,
  EMERGENCY_OFFER_LINE,
  EMERGENCY_UNBRIDGED_LINE,
  CALL_IN_CHAT_LINE,
  CALL_OWED_LINE,
  recordCallbackOwed,
  CALL_ELSEWHERE_LINE,
  asksRingElsewhere,
  asksRingInstead,
  recordCallNowFailed,
  reopenedByMissedCall,
  CALL_UNCONNECTED_LINE,
  CALL_OFFER_NUDGE_LINE,
  FIXED_LINE_FOR,
  FIXED_LINE_ONLY,
  NOT_CONVERGING_CARD,
  NOT_A_CUSTOMER_CARD,
  OPT_OUT_HOLD,
  RAISED_AGAIN,
  RE_THANKS_MEDIA,
  SAME_ADDRESS_LINE,
  SENTIMENT_HOLDS,
  SIGN_OFF_LINES,
  THANKS_SUBJECTS,
  restrictedScopeReview,
  supersedePricedScopeRequests,
  applyCommunicationPreference,
  turnWords,
  registerRequests,
  appendTurn,
  SOCIABLE_HOURS,
  isWithinClock,
  approverFor,
  ask as ledgerAsk,
  answered as ledgerAnswered,
  askedAgain,
  askedPart,
  asksForCall,
  angerAtUsMatch,
  breakInAdvice,
  sentencesOf,
  isQuestion,
  isUnsureStopReply,
  asksProposed,
  callOfferLine,
  asksIfRealPerson,
  callOfferableParty,
  callFirstConversation,
  realPersonLineText,
  carriedAddressGuardOn,
  chooseChannel,
  complaintWithNewWorkReason,
  conversationItems,
  customerItems,
  customerTurnOf,
  dateChangeMatch,
  deferralOf,
  everAsked,
  pendingAsks,
  fixedLine,
  complaintWithHandymanLine,
  flagRefusedReply,
  holdItem,
  DRAFT_START_HOLD,
  draftSuperseded,
  isDraftRetry,
  isCallOfferLine,
  isModelRetry,
  markStaffSuggestions,
  isReady,
  newerMessageAnswered,
  questionsOf,
  scopedReady,
  quoteReadiness,
  scopingCallRoute,
  type ScopingCallSignals,
  recordedScope,
  isTurnOf,
  jobConfirmedOnConversation,
  lanesFor,
  lateMediaAckLine,
  LATE_MEDIA_MS,
  measureSend,
  messagesOf,
  MEDIA_RECEIPT_TEXT,
  CUSTOMER_MEDIA_REVIEW_TEXT,
  isMediaReceipt,
  coveredByReply,
  missingFor,
  moneyPart,
  moneyIsTermsOrHaggle,
  asksForDiscount,
  RE_FIGURE,
  asksAboutInvoice,
  noFixedLineSource,
  noReplyToCheck,
  noteOnItem,
  notTheMoment,
  nudgeNeverDue,
  nudgeNotDue,
  offerLineText,
  offersCall,
  priceBeforeCall,
  opensWithWaitAck,
  optOutItem,
  isClosed,
  partFor,
  partHeldBy,
  partyOf,
  photosWaitForOffer,
  offerAnswerOf,
  callOfferedAs,
  recordAskedAfterDecline,
  recordDeclined,
  recordFact,
  RECORD_READ_FIELD_PREFIX,
  recordNudge,
  recordOffer,
  recordRun,
  recordRungNow,
  recordSend,
  releaseItem,
  regulatedLineFor,
  regulatedMatch,
  refundMatch,
  regulatedWithoutLine,
  withoutGasRecordAsk,
  render,
  repeatedSentences,
  turnsDownGasWork,
  replyAsksWhere,
  emergencyDelivery,
  stopcockSentence,
  runGuards,
  safetyLine,
  SAFETY_LINES,
  statedComplaintMatch,
  serviceComplaintMatch,
  saidSinceLastQuestion,
  scopingQuestionCount,
  setStage,
  shortenBriefFor,
  span,
  splitTrailingSignOff,
  textAsks,
  textThanks,
  thanked as ledgerThanked,
  trimToBudget,
  windowOf,
  withTrace,
  withoutSentences,
  writtenWords,
  type CallOfferDeps,
  type CaseFile,
  type CaseFileDeps,
  type DeskLike,
  type DeskResult,
  type FixedLine,
  type FixedLineSource,
  type GuardOutcome,
  type HeldItem,
  type HeldKind,
  type SendProposal,
  type HoldException,
  type KbRow,
  type ModelCallRecord,
  type OfferAnswer,
  type CallOfferedAs,
  type CallReply,
  type Party,
  type Proposal,
  type RenderedBubble,
  type ReplyChannel,
  type ReplyShape,
  type RunFailure,
  type SentenceSource,
  type ShortenBrief,
  type SpecialistReturn,
  type TraceCollector,
  type Turn,
  type TurnMedia,
  type SafetyEmergencyKind,
  type TurnOptions,
  type WindowState,
} from '@handy-os/desk';
import { MOVE_TO_WHATSAPP_SUBJECT, channelFixedLines } from './channel-lines';
import type { RouterEscalation } from '@handy-os/contracts';
import {
  WAIT_ACK_LINE,
  WAIT_UNACKNOWLEDGED,
  appendedBubbles,
  appendedChars,
  appendedLines,
  compose,
  emptyOverFixedLine,
  emptyOverOwed,
  emptySentBack,
  lateReplyOf,
  mediaThanksOwedOnTurn,
  openQuestions,
  owedWords,
  owesANote,
  signedWordsOf,
  withLeadLine,
  type ComposeInput,
  type LateReply,
} from './composer';
import {
  BUBBLE_BREAK,
  DESK_APPROVER,
  DESK_SENDER,
  gateRefusal,
  type GateLine,
  type OutboundGate,
} from './gate';
import { modelLayer, type ModelClient } from './models/clients';
import { SENT_STAGES, jobListState, quote, type DraftedLines, type QuotingLane } from './quoting-specialist';
import {
  COMPLAINT_FAMILY,
  keepRoute,
  matchFor,
  noteNet,
  onlySalesMessages,
  route as routeTurn,
  type Exception,
  type QuotingRouteHook,
  type Route,
} from './router';
import { describeOnTurn, scope, type ScopingDeps } from './scoping-specialist';
import { jobsNamed } from './job-coverage';
import { SAME_ADDRESS_ASKED, mediaDeclined, mediaReceived, workBesideRegulated } from './scoping-tools';
import { toolCallsLine } from './tools/connection';
import { emptyKb, type KbReader } from './tools/knowledge';
import { TurnModelWatch, type TurnModelOutcome } from './turn-watch';
import { plainAcknowledgement, priceShock, safetyEmergencyIn } from './router/case/belts';
import { coveredByCall, emergencyIn, type Emergency } from './emergency';
import { readCallReply, type CallReplyRead } from './call-reply';
import { threadFor } from './router/prompt';
import { DraftModelError, leadDeskTurn, type LeadDeskDeps } from './turn/desk-turn';
import type { LeadTrigger } from './tools/lead/types';

/** What a page to a person carries: the conversation and what failed, never the customer's words. */
export interface DeskPage {
  caseId: string;
  itemId: string | null;
  title: string;
  message: string;
}

/** A notification beside a reply, never a hold: the customer is answered and a person is told. */
export interface DeskNotice {
  kind: 'regulated_work';
  caseId: string;
  /** The customer's turn that asked, which places the notice on its conversation and job. */
  turnId: string;
  /** The regulated words that matched, which is what a person needs to decide whether to refer someone. */
  match: string;
  /** Whether the business's own line on it went to the customer on this turn. */
  lineSent: boolean;
  at: string;
}

/** What one customer turn said about the desk's models, for whoever keeps that verdict. */
export interface TurnHealthReport {
  outcome: TurnModelOutcome;
  at: Date;
  runId: string;
  caseId: string;
  decision: DeskResult['decision'];
  /** The turn ended as a card on top of a person's desk. */
  onTop: boolean;
}

/** What the call offer needs done once a customer answers it. Ringing is the call bridge's, so it is handed in. */
export interface CallOfferActs {
  /** Rings the customer now, through the call bridge. `key` is the same for the same ring however often the turn is retried. */
  ringNow(
    file: CaseFile,
    key: string,
    /** An emergency rings at once, with no heads-up wait; the stored offer may not say so yet. */
    options?: { emergency?: boolean },
  ): Promise<{ ok: true; bridgeId: string } | { ok: false; detail: string }>;
  /** Whether a call-now still waits for Ready or rings the office, so the customer's next message can take it back. */
  callLive?(bridgeId: string): Promise<boolean>;
  /** Ends a call-now the customer took back, with no unconnected line; false when it is no longer live. */
  withdraw?(bridgeId: string): Promise<boolean>;
}

/** Twilio shows the indicator for 25 seconds; asking again every 20 keeps it up. */
const TYPING_REPEAT_MS = 20_000;

/** The ladder's actions that put words or an offer in front of the customer. */
const SPEAKING_ACTIONS: ReadonlySet<string> = new Set([
  'send_message',
  'offer_call',
  'business_facts',
  'nudge',
]);

export interface DeskDeps extends CaseFileDeps {
  /** THE ONE EXIT. Every word the desk sends goes through this and nowhere else. */
  gate: OutboundGate;
  /**
   * Shows the customer "typing" on WhatsApp against their message while the desk writes its reply
   * (comms' `showTyping`, which applies the gate's opt-out, switch and person-in-control checks).
   * Whoever supplies it reports its own failures; the desk never waits on it. Unset, no indicator
   * is shown.
   */
  typing?: (request: {
    toPartyId: string;
    messageId: string;
  }) => Promise<{ outcome: string; error?: string } | void>;
  /** The model client. Unset, the model layer's own (./models/layer.ts), which reads no key until a call is made. */
  client?: ModelClient;
  log?: (line: string) => void;
  /** The reviewed knowledge base. Unset, a reader with no rows. */
  kb?: KbReader;
  scoping?: ScopingDeps;
  /** V1 production: each undescribed customer attachment is explicitly held for Ben. */
  reviewCustomerMedia?: boolean;
  /** The business's own fixed lines as reviewed. Unset, the default wording of each. */
  fixedLines?: FixedLineSource;
  /** The call offer (rulings 250, 258, 259). Absent, no call is ever offered. */
  callOffer?: CallOfferDeps & { acts?: CallOfferActs };
  /** Pages a person when a turn could not be read (ruling 170). */
  page?: (page: DeskPage) => Promise<void>;
  /** Tells a person beside a reply (ruling 254: gas is answered, and a person is told). */
  notify?: (notice: DeskNotice) => Promise<void>;
  /**
   * The business's own number for calls (its sender identity), in E.164, or null when it has none:
   * an emergency's reply pushes the customer to ring it (ruling 279). Unset, no number is known.
   */
  ringUs?: () => Promise<string | null>;
  /**
   * Tells whoever else an emergency written to us concerns, such as the landlord of a tenant. Throwing,
   * it is held for Ben, so somebody knows they were not told.
   */
  emergencyHeard?: (file: CaseFile, turn: Turn) => Promise<void>;
  /**
   * Puts a note for Ben in his Activity list (the `lead_flag` reason): a flag from the lead agent, or
   * a matter the desk handles itself, a safety emergency among them. It holds nothing. Unset, or when
   * it fails, the note is held for him instead.
   */
  leadFlagCard?: (file: CaseFile, turn: Turn) => Promise<void>;
  /** The Quoting lane's part in a route, once that lane exists. */
  quotingRoute?: QuotingRouteHook;
  /**
   * The Quoting lane. Absent, a subject routed to quoting is held as a lane that is not built.
   * Present, a scoped job with no quote is drafted for the assigned handyman.
   */
  quoting?: QuotingLane;
  /**
   * Off by default. On, a case enters quoting only on a versioned readiness pass (per-line category
   * minima over current sourced scope), and the pass is checked again just before the draft is stored.
   */
  quoteReadiness?: boolean;
  /**
   * Off by default. On, scoping reads the evidence first and asks one price-bearing question inside
   * the signed limits (rulebook S16); bounded assumptions carry price and duration unknowns.
   */
  evidenceFirstAsks?: boolean;
  /**
   * Off by default. On, an explicit call request, an accepted call offer or an owed callback puts the
   * case on the staff-call route once, recording the one gap the quote gate names for whoever rings.
   */
  scopingCallRoute?: boolean;
  finishScopeRead?: (
    file: CaseFile,
    turn: Turn,
    route: Route,
  ) => Promise<{ holdId: string | null; handoff: boolean; pickerOnly?: boolean }>;
  holdScopeAmendment?: (file: CaseFile, turn: Turn) => Promise<string | null>;
  reviewScopeChange?: (
    file: CaseFile,
    turn: Turn,
    review?: { pendingOnly: boolean; item: HeldItem | null },
  ) => Promise<void>;
  /**
   * A possible scope change re-prices itself (the founder, 24 Nov 2026: stop handing Ben what the
   * system can cure; speed to a bookable price). When the router reads a customer's message as a
   * change to the work of a quote she already has, and it is not a restricted matter
   * (`restrictedScopeReview`: those are held for a person as before), the desk runs the quoting lane
   * again for the work as it now stands, before it replies:
   *
   * - `begin` names Handy's standing price to re-price from. Null when this change is a person's to
   *   review after all (no price of Handy's own stands, the job is booked, the message is not placed
   *   on one job): the hold follows. `settled` when an earlier attempt of this turn already re-priced.
   * - `settle` is told what the price writer did: it kept the standing version (`unchanged`), or
   *   wrote a new one. For a new one the host lapses the offers that stood on the old work and
   *   revises the job's Feed post, and says whether the new version is approved and going
   *   (`updated`) or still waits to be approved (`repricing`).
   *
   * A re-price that fails or cannot decide falls back to the hold, where Ben's `quote_frozen` card
   * says a customer is waiting to book (`raiseConversationHolds` in @handy-os/desk). Absent, every
   * possible scope change is held.
   */
  reprice?: {
    begin(
      file: CaseFile,
      turn: Turn,
    ): Promise<{ sourceVersionId: string; standing: readonly string[] } | { settled: RepriceOutcome } | null>;
    settle(
      file: CaseFile,
      turn: Turn,
      drafted: { sourceVersionId: string; versionId: string; unchanged: boolean },
    ): Promise<RepriceOutcome>;
    /**
     * Whether a change to this conversation's quote would be re-priced by the desk itself (Handy's own
     * price stands on an amendable job): only then is she asked to confirm it first (./requote.ts).
     * Absent, every change the desk can re-price is asked about.
     */
    repricesItself?(file: CaseFile): Promise<boolean>;
    /**
     * Whether the standing price is Handy's own. An outright ask for added work is re-priced at once
     * only then (X13); a price a handyman approved keeps the confirmation. Absent, the shortcut is off.
     */
    handyPriced?(file: CaseFile): Promise<boolean>;
    /**
     * Whether the approved price has yet to reach its customer. Then nobody is asked: the change is
     * re-priced on its turn. Absent, every quote is taken to have gone.
     */
    unsent?(file: CaseFile): Promise<boolean>;
  };
  /** Current quoted scope titles for quantity comparison only; never exposed as a model tool. */
  scopeReviewLineTitles?: (file: CaseFile) => Promise<readonly string[]>;
  /**
   * The approved or sent quote a change on this case would amend; null when there is none or its job
   * is done, since new work after a finished job is a new case, not an amendment Ben reviews.
   */
  quoteOf?: (file: CaseFile) => Promise<string | null>;
  /** Persist the price exception before telling the customer Ben has it. */
  recordPriceReview?: (file: CaseFile, item: HeldItem) => Promise<void>;
  /**
   * A complaint about work done goes to the handyman who did the job (the founder, 26 Nov 2026): her
   * message is put on his job's thread, he is told, and Ben is told on a card that holds nothing,
   * all before the reply says so. Null when no handyman did a job of hers, or a later job of hers is
   * booked or under way with one (`handymanWhoDidTheWork` in @handy-os/comms): the complaint is Ben's.
   */
  complaintToHandyman?: (file: CaseFile, turn: Turn) => Promise<{ firstName: string | null } | null>;
  /** Whether this turn is the customer's first answer to the check the aftercare skill sent on the finished job. */
  answersAftercareCheck?: (file: CaseFile, turn: Turn) => Promise<boolean>;
  /** Ruling 252: the booked job's picker, read from Scheduling. No move happens in chat. */
  dateChange?: (
    file: CaseFile,
    jobId: string | null,
    now: Date,
  ) => Promise<{ url: string; feePence: number } | null>;
  communicationThreshold?: number;
  readCommunication?: (
    file: CaseFile,
    turn: Turn,
  ) => Promise<{
    verdict: Route['communication'];
    sourceTurnIds: string[];
    threshold: number;
    scopeAmendment?: boolean;
    scopeReadPending?: boolean;
    /** The reading was a stop put off or made conditional ("for now", "until I've decided"): never a sure one (ruling 277). */
    unsure?: boolean;
  } | null>;
  commitCommunication?: (
    file: CaseFile,
    turn: Turn,
    kind: 'call_only' | 'all_contact' | 'calls_allowed' | null,
  ) => Promise<boolean | void>;
  /** Handed every customer turn's verdict on the models. */
  modelHealth?: (report: TurnHealthReport) => Promise<void> | void;
  /**
   * Whether a person holds this customer's thread (@handy-os/desk `takeThread`; PRD.md section 7,
   * non-negotiable 7). Held by Take over, no model is called and nothing is composed or sent until it
   * is released. Held by a staff message (`suggest`, the take's id), the lead only drafts a reply for Ben
   * (`suggestWhileHeld`). The gate refuses an automated send to a held thread besides. Unset, no thread
   * is ever held.
   */
  threadHold?: (
    file: CaseFile,
    partyId: string,
  ) => Promise<{ held: boolean; by: string | null; suggest?: string; returned?: string[] }>;
  /**
   * While a person holds the thread, the lead agent still reads a customer's message and writes the
   * reply it would send, which waits on Ben's desk as a proposed send and goes nowhere
   * (`suggestWhileHeld`). Off, a held thread's turn is read by nobody, as before.
   */
  suggestWhileHeld?: boolean;
  /**
   * The lead agent (docs/handover/WORK-PACKAGES.md WP3). Present, a customer's turn that passes the
   * deterministic stops is the lead agent's turn loop (./turn/), and the router's lanes, the
   * specialists and the composer do not run. Absent, the desk's own pipeline answers.
   */
  lead?: LeadDeskDeps;
  /** A trace collector for a journey being played; unset in production. */
  trace?: TraceCollector | null;
}

/** The fact that records a person was told of regulated work on this conversation. */
export const REGULATED_NOTICE_FACT = 'ben_notified:regulated_work';

/** The fact that records what the lead agent put on Ben's desk beside a reply, the card itself holding no words. */
export const LEAD_FLAG_FACT = 'ben_notified:lead_flag';
/**
 * How every note of an emergency begins. The landlord plan's booker reads a tenant's emergency by
 * this prefix on the case file's `LEAD_FLAG_FACT` words, so each writer builds them with `emergencyNote`.
 */
export const EMERGENCY_NOTE_PREFIX = 'emergency (';
export const emergencyNote = (kind: string, rest: string) => `${EMERGENCY_NOTE_PREFIX}${kind})${rest}`;
/** A router notice the conversation went on past: a marker on the case, not a card (the founder's decision of 18 Nov 2026). */
export const ROUTER_NOTICE_FACT = 'ben_notified:router_notice';

/**
 * Ben's note on a turn the model failed that the model-retry rule does not run again, because the
 * customer's newer message was answered first (`Desk.released`).
 */
const overtakenNote = (questions: readonly string[]): string =>
  `The desk could not answer this message and replied to the customer's next one, so check that reply answered what they asked here: ${questions.map((question) => `"${question}"`).join(', ')}`;

const OPT_OUT_HELD =
  'the opt-out hold stands: no specialist read this turn, no reply was composed and nothing was sent, until a person releases it';

/** The lanes this desk runs before a drafter is handed in. Quoting joins them when one is and the job is ready. */
const BUILT_LANES: ReadonlySet<string> = new Set(['scoping']);

/**
 * A question about what comes next that names a call as one way it might go ("Should I expect a
 * quote link or will someone ring me first?"): it asks how we work, never for a call (sweep s006).
 */
const RE_NEXT_STEP_CALL =
  /\b(?:expect|get|receive|send)\b.*\bor\b.*\b(?:ring|call|phone)|\b(?:ring|call|phone)\b.*\bor\b.*\b(?:link|text|message|email|quote)\b|\b(?:will|would|does|do)\s+(?:someone|somebody|anyone|you|ben|the handyman|he)\s+(?:ring|call|phone)(?:\s+me)?\s+(?:first|next|before)\b/i;

/** The words with any question about what comes next that names a call taken out (`RE_NEXT_STEP_CALL`). */
function withoutNextStepCallQuestions(text: string): string {
  return sentencesOf(text)
    .filter((sentence) => !(sentence.trimEnd().endsWith('?') && RE_NEXT_STEP_CALL.test(sentence)))
    .join(' ');
}

function reserveStopQuestion(text: string): string {
  return text
    .split(/\n\s*\n/)
    .map((paragraph) =>
      sentencesOf(paragraph)
        .filter(
          (sentence) =>
            sentence.trim() === UNSURE_STOP_QUESTION ||
            (!isQuestion(sentence) && !RE_MEDIA_ASK.test(sentence)),
        )
        .join(' '),
    )
    .filter((paragraph) => paragraph.trim())
    .join('\n\n');
}

/** Whether the desk's last message before the turn asked its one question about an unsure stop. */
function answersStopCheck(file: CaseFile, turn: Turn): boolean {
  const at = file.turns.findIndex((t) => t.id === turn.id);
  const before = at < 0 ? file.turns : file.turns.slice(0, at);
  return isUnsureStopReply(before.findLast((t) => t.direction === 'outbound')?.body ?? '');
}

/**
 * Whether the turn answers an offer a person wrote on the thread himself: the last message to them
 * before it is one Ben (or the handyman) wrote, not the desk's nor a draft of the desk's he approved,
 * and it names a figure (golden 144's Ben-steps-in branch).
 */
function answersPersonsOffer(file: CaseFile, turn: Turn): boolean {
  const burst = new Set(messagesOf(turn));
  const at = file.turns.findIndex((t) => burst.has(t.id));
  const before = at < 0 ? file.turns : file.turns.slice(0, at);
  const last = before.findLast((t) => t.direction === 'outbound');
  return (
    !!last?.approver?.startsWith('party:') &&
    !last.runId?.startsWith('approved:') &&
    RE_FIGURE.test(last.body)
  );
}

/** Turn kinds that ask the desk nothing: a thanks, a pause, a promise of more, not ready yet. */
const ASKS_NOTHING: ReadonlySet<string> = new Set([
  'acknowledgement',
  'short_pause',
  'promise_of_more',
  'not_ready',
]);

/** What a re-price of a customer's scope change came to (`DeskDeps.reprice`). */
export type RepriceOutcome = 'unchanged' | 'updated' | 'repricing';

interface RunContext {
  /**
   * The customer's WhatsApp message this run answers while the typing indicator is on: the gate asks
   * for it again between the reply's bubbles, and `typing.stop` ends the repeat as the send begins.
   */
  typing?: { messageId: string; stop: () => void };
  /**
   * The router read the customer's message as asking nothing (`ASKS_NOTHING`). On a turn the
   * model-retry rule runs again, it is the reading its failed run kept (`HoldRelease.asksNothing`).
   */
  asksNothing?: boolean;
  /** The customer changed the work on this turn: re-priced before the reply, or to confirm first. */
  repriced?: RepriceOutcome | 'confirm';
  /** She was asked whether to update her quote for work she added: her sent quote's link has no line for it. */
  updatePending?: boolean;
  /** The update question was asked on an earlier message and still waits: this reply does not ask it again. */
  updateAskedBefore?: boolean;
  /** This run only suggests: a person holds the thread, so every reply the lead writes waits for Ben. */
  suggest?: boolean;
  /** The chat was just handed back from a staff hold: staff's promise is saved on this answer. */
  returned?: boolean;
  /** This run starts the draft owed to the turn and nothing else (`DeskHooks.redraft`). */
  redraft?: boolean;
  runId: string;
  decisionStep: number;
  /** The turn the run answers: every send's key at the gate is made from it, so a retried turn sends nothing twice. */
  turnId: string;
  specialists: SpecialistReturn[];
  lateArrivals: (() => Turn[]) | null;
  /** The call offer's answer this turn (which time suits, the slot booked, the ring now) until it has gone: it goes alone wherever the turn ends without it. */
  offerAnswerLine: FixedLine | null;
  priceStatus?: FixedLine | null;
  voiceNoteLine?: FixedLine;
  /** Ben's gas line, to go once after the lead's reply to the work asked for beside gas (ruling 254). */
  gasLine?: FixedLine;
  /** A break-in's 999 advice (ruling 272), to go once after the lead's reply, which scopes the door or lock (ruling 283). */
  breakInLine?: FixedLine;
  /** The one question on a message that may be a stop (ruling 277), to go after the lead's reply to the rest. */
  stopCheckLine?: FixedLine;
  /** The job the intake already opened for this conversation. Null, and the quoting lane looks it up. */
  jobId: string | null;
  /** The turn is the assigned handyman's unless the date picker answers it: no other lane runs. */
  pickerOnly: boolean;
  /** Why the case router sent the message to Ben first (`TurnOptions.escalation`); empty when it did not. */
  escalation: readonly RouterEscalation[];
  /**
   * The danger now the case router read, its belts' or its model's (`TurnOptions.danger`, batch 5), the
   * words' own read here first; null when none.
   */
  danger?: SafetyEmergencyKind | null;
  /** The case router read anger aimed at us, its model or its words (`TurnOptions.angerAtUs`). */
  angerAtUs?: boolean;
  /**
   * A complaint already on Ben's desk for this turn, which the lead answers in its own warm words
   * rather than the cold fixed line (the founder, 26 Nov 2026).
   */
  complaintCarded?: boolean;
  /**
   * The complaint went to the handyman who did the job, not Ben's desk: the lead says so, by his
   * first name when she knows it from his acceptance (ruling 276).
   */
  complaintWithHandyman?: { firstName: string | null };
  /** The questions the case router's model read in the message (`TurnOptions.questions`). */
  questions?: readonly string[];
  /** The model-retry rule is running the turn again (`DeskHooks.rerun`). */
  rerun?: boolean;
  /** The customer's reply about a call as read this turn, once for each way a call stood (`Desk.callReply`). */
  callReplies?: Map<CallOfferedAs, Promise<CallReplyRead>>;
}

/** How a raise site holds an item beyond its kind and reason (`Desk.holdFor`). */
interface HoldOptions {
  requestId?: string;
  /** The exception it is filed under; by default the kind itself where it is one, else none. */
  exception?: HoldException | null;
  /** What was asked, in the customer's words where the raise site has them. */
  asked?: string;
  /** The row, tool or lane that would have answered it, more exactly than the kind says. */
  detail?: string | null;
  /** The opening of an item the desk raises on its own step, restated rather than raised twice. */
  ownCard?: string;
  failures?: string[];
  flag?: 'held' | 'refused_reply';
  /** The card goes on top of a person's desk (ruling 170). */
  onTop?: boolean;
  /** The send a `send_proposed` item holds for a person to approve. */
  proposal?: SendProposal;
  /** The turn failed at the model: the HTTP status the provider refused it with (`HeldItem.modelFailure`). */
  modelFailure?: HeldItem['modelFailure'];
}

type Composed = Awaited<ReturnType<typeof compose>>;

/** How a runaway guard's hold reads, so a loop that keeps going adds to it and is not answered again. */
const RUNAWAY_HOLD = 'runaway guard:';

/**
 * A safety emergency's fixed line for this conversation. A water emergency to a tenant whose own home
 * file holds a stopcock gets that sentence after the line, which goes without it, as `plain`, if the
 * guards refuse the longer text; the fixed line beside it keeps its exemptions.
 */
export function emergencyLineFor(file: CaseFile, kind: SafetyEmergencyKind, channel: string) {
  const stopcock = kind === 'water' ? stopcockSentence(file.homes, channel) : null;
  if (!stopcock) return { line: safetyLine(kind), beside: [] as FixedLine[], plain: undefined };
  return {
    line: { kind: 'emergency', text: `${SAFETY_LINES.water}\n\n${stopcock}`, kbId: null } as FixedLine,
    beside: [safetyLine(kind)],
    plain: safetyLine(kind),
  };
}

export class Desk implements DeskLike {
  private readonly receipts = new Map<
    string,
    { timer: ReturnType<typeof setTimeout> | null; pending?: Promise<void> }
  >();

  private readonly client: ModelClient;
  private readonly deps: DeskDeps;
  private readonly now: () => Date;
  /** Turns whose reading failed and took the fallback route, with why. */
  private readonly fallbackTurns = new Map<string, string>();

  constructor(deps: DeskDeps) {
    communicationThreshold(deps.communicationThreshold);
    this.deps = deps;
    this.client = deps.client ?? modelLayer();
    this.now = deps.now ?? (() => new Date());
  }

  private fileDeps(): CaseFileDeps {
    return { now: this.now, newId: this.deps.newId };
  }

  /** Scoping always. Quoting once a drafter is handed in. Anything else is held. */
  private builtLanes(file: CaseFile): ReadonlySet<string> {
    return this.deps.quoting && isReady(file) ? new Set(['scoping', 'quoting']) : BUILT_LANES;
  }

  private log(line: string): void {
    (this.deps.log ?? (() => undefined))(line);
  }

  private line(kind: Parameters<typeof fixedLine>[0]): Promise<FixedLine> {
    return fixedLine(kind, this.deps.fixedLines ?? noFixedLineSource);
  }

  // ---------------------------------------------------------------- the call offer

  /** The call offer's dependencies while call-first is on, else whether its own switch reads off. */
  private async callOfferSwitch(): Promise<{
    deps: (CallOfferDeps & { acts?: CallOfferActs }) | null;
    switchedOff: boolean;
  }> {
    const deps = this.deps.callOffer;
    if (!deps) return { deps: null, switchedOff: false };
    try {
      return (await deps.enabled()) === null
        ? { deps, switchedOff: false }
        : { deps: null, switchedOff: deps.switchedOff?.() === true };
    } catch (error) {
      rethrowObsoleteWork(error);
      this.log(`call offer: the switch could not be read, so no call is offered (${messageOf(error)})`);
      return { deps: null, switchedOff: false };
    }
  }

  /**
   * The customer's reply about a call, read by the model (`readCallReply`; the captain, 26 Oct 2026),
   * once a turn for each way a call stood. Its model call is the turn's.
   */
  private callReplyRead(
    file: CaseFile,
    turn: Turn,
    client: ModelClient,
    calls: ModelCallRecord[],
    ctx: RunContext,
    offered: CallOfferedAs,
  ): Promise<CallReplyRead> {
    ctx.callReplies ??= new Map();
    const known = ctx.callReplies.get(offered);
    if (known) return known;
    const read = readCallReply(client, {
      text: turn.body,
      thread: threadFor(file, turn),
      offered,
      media: turn.media.length > 0,
    }).then((r) => {
      if (r.call) calls.push(r.call);
      if (r.by === 'fallback')
        this.log('call reply: the model could not read it, so nobody is rung on a guess');
      return r;
    });
    ctx.callReplies.set(offered, read);
    return read;
  }

  private async callReply(
    file: CaseFile,
    turn: Turn,
    client: ModelClient,
    calls: ModelCallRecord[],
    ctx: RunContext,
    offered: CallOfferedAs,
  ): Promise<CallReply | null> {
    return (await this.callReplyRead(file, turn, client, calls, ctx, offered)).reply;
  }

  /**
   * A call-now still waiting for Ready or ringing the office is kept for a thanks, an ok or job
   * detail, and taken back only by a reply that defers, moves or declines it (the captain, HAO-717
   * review). The message is read once, here, before either turn path reads the offer: a take-back ends
   * the call through the comms writer and reopens the offer, and the reading it was taken back on is
   * returned so the standing-offer path answers it (a decline is the customer's no, a deferral is
   * answered in the chat, a move to another number gets the elsewhere line). `live` is whether the
   * conversation's own call-now still waits or rings after the read, so no second call is placed for it.
   */
  private async takeBackWaitingCall(
    file: CaseFile,
    turn: Turn,
    client: ModelClient,
    calls: ModelCallRecord[],
    ctx: RunContext,
    deps: (CallOfferDeps & { acts?: CallOfferActs }) | null | undefined,
  ): Promise<{ read: CallReply | null; live: boolean }> {
    const none = { read: null, live: false };
    const offer = file.callOffer;
    if (
      !deps?.acts?.callLive ||
      !deps.acts.withdraw ||
      offer?.state !== 'taken' ||
      offer.takenAs !== 'now' ||
      !offer.bridgeId ||
      !(await deps.acts.callLive(offer.bridgeId))
    )
      return none;
    const kept = { read: null, live: true };
    const elsewhere = asksRingInstead(turn.body);
    const read = elsewhere
      ? ({ kind: 'now', time: '' } as const)
      : ((await this.callReply(file, turn, client, calls, ctx, 'now')) ?? null);
    if (!elsewhere && (!read || read.kind === 'now' || read.kind === 'not_an_answer')) return kept;
    if (!(await deps.acts.withdraw(offer.bridgeId))) return kept;
    recordCallNowFailed(offer, this.now(), {
      bridgeId: offer.bridgeId,
      why: elsewhere
        ? 'the customer asked to be rung where we cannot ring'
        : 'the customer took the call back',
      turnId: turn.id,
    });
    return { read, live: false };
  }

  /** The staff-call route (`scopingCallRoute`), taken once a case and only while its switch is on. */
  private routeScopingCall(file: CaseFile, party: Party, turn: Turn, signals: ScopingCallSignals): void {
    if (!this.deps.scopingCallRoute) return;
    const decision = scopingCallRoute(file, party, turn, signals, this.now());
    if (decision.route === 'call') file.scopingCall = decision.record;
  }

  /**
   * A customer who asks us to ring them, with no offer standing, is rung (ruling 270: "a customer who
   * asks for a call is always rung"; golden conversation 129) where a call can ring now. A time they
   * state, or a deferral, is answered by carrying on in the chat, since no call time is booked. Null
   * when the turn asks for no call, or asks for one now when none can ring, which the lead answers.
   */
  private async askedCallTurn(
    file: CaseFile,
    turn: Turn,
    party: Party,
    ctx: RunContext,
    client: ModelClient,
    calls: ModelCallRecord[],
    deps: CallOfferDeps & { acts?: CallOfferActs },
    route: Route | null,
  ): Promise<{ answer: OfferAnswer; line: FixedLine; note: string | null } | null> {
    if (turn.channel !== 'whatsapp' && turn.channel !== 'sms') return null;
    if (party.prefersText || party.role === 'internal') return null;
    // A question about whether a call or a link comes next asks for neither: the lead answers it.
    const asked = withoutNextStepCallQuestions(turn.body);
    if (asked !== sentencesOf(turn.body).join(' ') && !asksForCall(asked)) return null;
    if (!asksForCall(turn.body) && !route?.exceptions.includes('callback')) return null;
    const reply = await this.callReply(file, turn, client, calls, ctx, 'none');
    if (!reply || reply.kind === 'declined' || reply.kind === 'not_an_answer') return null;
    // Asking for a call, now or at another time, withdraws an earlier no, however the ask is answered.
    if (file.callOffer) delete file.callOffer.refused;
    const at = this.now();
    const canRing = await deps.times.nowCanRing(at);
    // Out of hours, a request for a call waits for Ben's ring list (a quote over the line); the chat reply is unchanged.
    if (!canRing) {
      file.callAskedAt = at.toISOString();
      if (reply.kind !== 'at_time') recordCallbackOwed(file, at);
    }
    if (reply.kind === 'now' && !canRing) return null;
    const read = offerAnswerOf(reply, turn.body);
    if (!read || read.kind === 'declined') return null;
    const answer: OfferAnswer = read.kind === 'yes' ? { kind: 'now' } : read;
    const offer = file.callOffer ?? recordOffer(file, { at, turnId: turn.id, nowOffered: canRing });
    offer.state = 'offered';
    offer.nowOffered = canRing;
    const taken = await this.callOfferTurn(file, turn, party, deps, {
      answer,
      scoping: null,
      turnKind: 'question',
      stillListing: false,
      busy: false,
    });
    if (taken.line) this.routeScopingCall(file, party, turn, { explicitRequest: true, acceptedOffer: false });
    return taken.line ? { answer, line: taken.line, note: taken.note } : null;
  }

  /**
   * The call offer on one customer turn (rulings 250, 258, 259). An answer to a standing offer is
   * acted on: consent rings where a call can ring; anything else that takes the call, and a ring that
   * cannot be placed, is answered by carrying on in the chat, with no call time booked and no card.
   * With no offer yet, the offer is made where the moment is right (`notTheMoment`) and a call can
   * ring. Nothing is recorded as offered until the reply carrying it has gone.
   */
  private async callOfferTurn(
    file: CaseFile,
    turn: Turn,
    party: Party,
    deps: CallOfferDeps & { acts?: CallOfferActs },
    opts: {
      answer: OfferAnswer | null;
      scoping: SpecialistReturn | null;
      turnKind: string;
      stillListing: boolean;
      busy: boolean;
    },
  ): Promise<{
    line: FixedLine | null;
    pending: { nowOffered: boolean } | null;
    note: string | null;
  }> {
    const at = this.now();
    const offer = file.callOffer;
    if (party.prefersText) {
      if (offer?.state === 'offered') recordDeclined(offer, at, 'explicit text preference', turn.id);
      return { line: null, pending: null, note: null };
    }
    const a = opts.answer;
    // A time booked before the desk stopped booking them still rings: a plain yes takes it.
    if (offer?.state === 'offered' && offer.slotStartsAt && a?.kind === 'yes') {
      offer.state = 'taken';
      offer.takenAs = 'slot';
      return { line: null, pending: null, note: 'the booked callback time is confirmed' };
    }
    if (offer?.state === 'offered' && a && a.kind !== 'declined') {
      const inChat = (text: string | null, why: string, owes = false) => {
        recordDeclined(offer, at, `carried on in the chat: ${why}`, turn.id);
        // What they asked for and did not get is owed: Ben's callback list holds it until a call connects.
        if (owes) {
          recordCallbackOwed(file, at);
          this.routeScopingCall(file, party, turn, { explicitRequest: false, acceptedOffer: true });
        }
        return {
          line: text === null ? null : callOfferLine('call_offer_pick', text),
          pending: null,
          note: why,
        };
      };
      // A deferral or a stated time books nothing; the line is said once, then the chat just carries on.
      if (a.kind === 'later') {
        const told = file.turns.some((t) => t.direction === 'outbound' && t.body.includes(CALL_IN_CHAT_LINE));
        return inChat(told ? null : CALL_IN_CHAT_LINE, 'the call was asked for at another time');
      }
      if (reopenedByMissedCall(offer) && asksRingElsewhere(turn.body))
        return inChat(CALL_ELSEWHERE_LINE, 'after a missed call they asked to be rung where we cannot ring');
      const canRing = await deps.times.nowCanRing(at);
      // After a call that did not connect, a plain yes asks us to try again: the reopened offer clears
      // "ring now", so it is the missed call, not the words, that says what the yes means.
      const mayRing = a.kind === 'now' || offer.nowOffered || reopenedByMissedCall(offer);
      if (!mayRing || !canRing)
        return inChat(CALL_OWED_LINE, 'a yes to the call when no call can ring now', true);
      if (!deps.acts) return inChat(CALL_UNCONNECTED_LINE, 'nothing to ring now with', true);
      const rung = await deps.acts
        .ringNow(file, `desk:${file.id}:${turn.id}:call_now`)
        .catch((error: unknown) => {
          rethrowObsoleteWork(error);
          return { ok: false as const, detail: messageOf(error) };
        });
      if (!rung.ok) return inChat(CALL_UNCONNECTED_LINE, `a call now could not ring (${rung.detail})`, true);
      recordRungNow(offer, at, rung.bridgeId, turn.id);
      this.recordCallAction(file, turn, rung.bridgeId);
      this.routeScopingCall(file, party, turn, { explicitRequest: false, acceptedOffer: true });
      // No "now" until a person has accepted the leg (the founder, 19 Nov 2026): their phone
      // ringing is the confirmation.
      return {
        line: callOfferLine('call_offer_now', CALL_HOLDING_LINE),
        pending: null,
        note: `ringing Ben for a call now: bridge ${rung.bridgeId}`,
      };
    }
    if (offer) return { line: null, pending: null, note: null };
    const why = notTheMoment(file, party, turn, {
      jobDescribed: !!file.job.type && jobConfirmedOnConversation(file),
      locationKnown: !!file.job.location?.trim(),
      scoped: !!opts.scoping,
      stillListing: opts.stillListing,
      turnKind: opts.turnKind,
      busy: opts.busy,
    });
    if (why) return { line: null, pending: null, note: null };
    if (!(await deps.times.nowCanRing(at)))
      return { line: null, pending: null, note: 'the offer waits: no call can ring now' };
    return {
      line: callOfferLine('call_offer', offerLineText()),
      pending: { nowOffered: true },
      note: 'offered: a call now',
    };
  }

  /**
   * The one gentle nudge on a call offer nobody answered (ruling 250: "call or photos, then nothing
   * more"), from the clock: the one message a clock pass sends a customer. A fixed line, guarded
   * like any reply and sent through the gate. Whatever stops it is recorded, and it is never tried
   * again.
   */
  private async nudgeCallOffer(file: CaseFile): Promise<{
    note: string;
    sent: {
      runId: string;
      channel: ReplyChannel;
      window: WindowState;
      bubbles: RenderedBubble[];
      turnId: string | null;
      partyId: string;
    } | null;
  } | null> {
    const offer = file.callOffer;
    if (!offer || offer.state !== 'offered') return null;
    const at = this.now();
    const notSent = (why: string) => {
      recordNudge(offer, at, { notSent: why });
      return { note: `call offer: the one nudge did not go (${why}) and is not tried again`, sent: null };
    };
    const { deps, switchedOff } = await this.callOfferSwitch();
    if (!deps) return switchedOff && !nudgeNeverDue(file, at) ? notSent('call-first is off') : null;
    if (nudgeNotDue(file, at)) return null;
    const offerTurn = file.turns.find((t) => t.id === offer.offeredTurnId) ?? null;
    const party = partyOf(file, offerTurn?.partyId ?? file.parties[0]?.personId ?? '');
    const last = party
      ? (file.turns.findLast((t) => t.direction === 'inbound' && t.partyId === party.personId) ?? null)
      : null;
    if (!party || !last) return notSent('no customer turn on the conversation');
    const control = controlOn(file);
    if (control) return notSent(controlRefusal(control));
    if (optOutItem(file)) return notSent('the conversation is held because they asked us to stop');
    const choice = chooseChannel(party, last, at);
    if (!choice.ok) return notSent(choice.reason);
    const window = windowOf(party, choice.channel, at);
    if (window.state === 'shut') return notSent(`the ${choice.channel} window is shut`);
    const line = callOfferLine('call_offer_nudge', CALL_OFFER_NUDGE_LINE);
    const rendered = render(choice.channel, line.text, { name: party.name, verbatim: [line.text] });
    if (!rendered.ok) return notSent('the nudge rendered to nothing');
    const guards = runGuards({
      file,
      party,
      turn: last,
      reply: line.text,
      factIds: [],
      kbIds: [],
      kbRows: [],
      fixedLines: [line],
      proposedSubject: null,
      liveQuoteRefs: new Set<string>(),
      composed: null,
      shape: null,
      prompted: 'call_offer_nudge',
    });
    if (!guards.ok) return notSent(`the nudge failed the guards: ${guards.failures.join('; ')}`);
    const runId = `run_${randomUUID()}`;
    const sent = await this.send(file, party, {
      channel: choice.channel,
      window,
      bubbles: rendered.bubbles,
      runId,
      key: `${offer.offeredTurnId}:call_offer_nudge`,
      lines: [line],
      factIds: [],
      kbIds: [],
      calls: [],
    });
    if (!sent.ok) return notSent(`the gate refused it: ${sent.reason}`);
    recordNudge(offer, at, { turnId: sent.turnId });
    return {
      note: 'call offer: the one nudge went, call or photos',
      sent: {
        runId,
        channel: choice.channel,
        window,
        bubbles: rendered.bubbles,
        turnId: sent.turnId,
        partyId: party.personId,
      },
    };
  }

  // ---------------------------------------------------------------- the clock

  /** A clock pass with no new message: the desk never chases the customer, so nothing goes to them. The one exception is a call offer's one nudge (ruling 250). */
  clockPass(file: CaseFile): Promise<DeskResult> {
    return withTrace(this.deps.trace, () =>
      span(
        'clock',
        'clock pass',
        async (s) => {
          const r = await this.clockPassOnce(file);
          s.set({
            output: {
              decision: r.decision,
              delivered: r.delivered,
              bubbles: r.bubbles.map((b) => b.text),
              note: r.note,
            },
          });
          return r;
        },
        { metadata: { caseId: file.id, stage: file.stage } },
      ),
    );
  }

  private async clockPassOnce(file: CaseFile): Promise<DeskResult> {
    const party = file.parties[0];
    if (!party) throw new Error(`conversation ${file.id} has no party`);
    const hold = await this.deps.threadHold?.(file, party.personId);
    if (hold?.held)
      return this.nothing(
        file,
        party.personId,
        `run_${randomUUID()}`,
        [],
        `clock pass: ${threadHeldNote(hold.by)}`,
      );
    const waitingNote = (file.waits ?? []).some((w) => w.partyId === party.personId)
      ? 'a customer turn is waiting out its quiet window; the desk never chases, so it answers once quiet'
      : 'no customer turn, nothing to reply to; the desk never chases the customer';
    const nudge = await this.nudgeCallOffer(file).catch((error: unknown) => ({
      note: `call offer: the nudge failed (${messageOf(error)})`,
      sent: null,
    }));
    const aged = await this.draftAgedQuote(file).catch((error: unknown) => ({
      note: `quoting: the quiet draft failed (${messageOf(error)})`,
      calls: [] as ModelCallRecord[],
    }));
    const quietNote = nudge?.sent
      ? "the call offer's one nudge is the only message a clock pass sends a customer"
      : waitingNote;
    const nothingSent = this.nothing(
      file,
      party.personId,
      nudge?.sent?.runId ?? `run_${randomUUID()}`,
      aged?.calls ?? [],
      `clock pass: ${quietNote}${nudge ? `; ${nudge.note}` : ''}${aged ? `; ${aged.note}` : ''}`,
    );
    return nudge?.sent
      ? {
          ...nothingSent,
          decision: 'send',
          partyId: nudge.sent.partyId,
          channel: nudge.sent.channel,
          windowState: nudge.sent.window.state,
          bubbles: nudge.sent.bubbles,
          approver: DESK_APPROVER,
          delivered: true,
          landedTurnId: nudge.sent.turnId,
        }
      : nothingSent;
  }

  private readinessDeps(): { quoteReadiness?: true } {
    return this.deps.quoteReadiness ? { quoteReadiness: true } : {};
  }

  /** The case may enter quoting: the desk's own gate, and under `quoteReadiness` the per-line minima too. */
  private readyToQuote(file: CaseFile): boolean {
    return this.deps.quoteReadiness ? quoteReadiness(file).verdict === 'pass' : scopedReady(file);
  }

  /**
   * Two quiet hours after "is that everything?" with no reply, draft the quote and send nothing.
   * The worker does not run the clock; a pass that does is the only thing that reaches this.
   */
  private async draftAgedQuote(file: CaseFile): Promise<{ note: string; calls: ModelCallRecord[] } | null> {
    const lane = this.deps.quoting;
    if (!lane || file.job.quoteRef || !this.readyToQuote(file) || SENT_STAGES.has(file.stage)) return null;
    if (
      file.job.location &&
      this.deps.scoping?.serviceArea &&
      !(await this.deps.scoping.serviceArea(file.job.location))
    ) {
      this.holdFor(
        file,
        'not_serviceable_proposed',
        'This address is outside our service area; no quote is issued and Ben approves the close.',
      );
      return null;
    }
    if (jobListState(file, this.now()) !== 'aged') return null;
    const turn = file.turns.findLast((t) => t.direction === 'inbound' && t.kind !== 'call_transcript');
    const party = turn ? partyOf(file, turn.partyId) : undefined;
    if (!turn || !party) return { note: 'quoting: no customer turn to draft from', calls: [] };
    try {
      const result = await quote(
        file,
        turn,
        party,
        { intent: 'quote_request', turnKind: 'acknowledgement', asks: [] },
        this.client,
        { lane, now: this.now, file: this.fileDeps(), ...this.readinessDeps() },
      );
      const failed = result.proposal.holds.find((h) => h.reason === 'draft_failed');
      if (failed)
        this.holdFor(file, 'no_source', `quote_needs_review: draft_failed: ${failed.match}`, {
          turn,
          asked: failed.match,
          detail: 'the quoting lane',
          ownCard: 'quote_needs_review:',
        });
      return { note: result.note ?? 'quoting: the quiet draft ran', calls: result.calls };
    } catch (error) {
      rethrowObsoleteWork(error);
      this.holdFor(file, 'no_source', `quote_needs_review: ${messageOf(error)}`, {
        turn,
        ownCard: 'quote_needs_review:',
        detail: 'the quoting lane',
      });
      return { note: `quoting: the quiet draft failed (${messageOf(error)})`, calls: [] };
    }
  }

  // ---------------------------------------------------------------- one turn

  private nothing(
    file: CaseFile,
    partyId: string,
    runId: string,
    calls: ModelCallRecord[],
    note: string,
    decision: 'none' | 'hold' = 'none',
  ): DeskResult {
    const party = partyOf(file, partyId);
    const window = party ? windowOf(party, 'whatsapp', this.now()) : null;
    return {
      runId,
      decision,
      partyId,
      channel: null,
      windowState: window?.state ?? 'shut',
      templateId: null,
      bubbles: [],
      factIds: [],
      kbIds: [],
      guards: noReplyToCheck(),
      approver: null,
      held: heldNow(file),
      delivered: false,
      stageAfter: file.stage,
      calls,
      note,
      summary: null,
      error: null,
      landedTurnId: null,
      composerCalls: 0,
    };
  }

  private recordCallAction(file: CaseFile, turn: Turn, evidenceId: string): void {
    const offered = file.turns.find((candidate) => candidate.id === file.callOffer?.offeredTurnId);
    const sources = new Set([...messagesOf(turn), ...(offered?.answers ?? [])]);
    for (const request of file.requests ?? []) {
      if (
        request.intent !== 'asking_for_call' ||
        request.outcome === 'superseded' ||
        !request.sourceTurnIds.some((id) => sources.has(id))
      )
        continue;
      request.outcome = 'action';
      request.evidenceId = evidenceId;
    }
  }

  async handleTurn(file: CaseFile, turn: Turn, opts: TurnOptions = {}): Promise<DeskResult> {
    const runId = `run_${randomUUID()}`;
    // The turn's client: every model call on the turn is stamped with this conversation, turn and run (ruling 30), and watched.
    const watch = new TurnModelWatch(this.client, { caseId: file.id, turnId: turn.id, runId });
    const inputTurnIds = new Set(file.turns.map((t) => t.id));
    const ctx: RunContext = {
      runId,
      decisionStep: 0,
      turnId: turn.id,
      specialists: [],
      lateArrivals: () => {
        const arrivals = [
          ...(opts.lateArrivals?.() ?? []),
          ...file.turns.filter(
            (t) => t.direction === 'inbound' && t.partyId === turn.partyId && !inputTurnIds.has(t.id),
          ),
        ];
        return [...new Map(arrivals.map((t) => [t.id, t])).values()];
      },
      offerAnswerLine: null,
      jobId: opts.jobId ?? null,
      pickerOnly: opts.pickerOnly ?? false,
      escalation: opts.escalation ?? [],
      danger: opts.danger ?? null,
      angerAtUs: !!opts.angerAtUs,
      questions: opts.questions ?? [],
    };
    let result: DeskResult;
    try {
      result = await this.tracedTurn(file, turn, watch, ctx);
    } finally {
      const receipt = this.receipts.get(runId);
      if (receipt?.timer) clearTimeout(receipt.timer);
      await receipt?.pending;
      this.receipts.delete(runId);
      this.fallbackTurns.delete(turn.id);
    }
    if (!result.joined?.length) {
      for (const request of file.requests?.filter(
        (q) => q.turnId === turn.id && q.outcome === 'unresolved',
      ) ?? []) {
        const item = file.held.find((h) => h.requestId === request.id);
        if (item) {
          request.outcome = 'human';
          request.evidenceId = item.id;
          continue;
        }
        if (!result.delivered || !result.landedTurnId) continue;
        if (
          request.intent === 'quote_request' &&
          ctx.specialists.some((sp) => sp.notes?.some((n) => n.kind === 'quote_unpriced' && n.drafted))
        ) {
          request.outcome = 'action';
          request.evidenceId = file.job.quoteRef;
        } else if (
          request.intent === 'quote_request' &&
          ctx.specialists.some((sp) => sp.specialist === 'scoping' && sp.proposal.nextQuestion)
        ) {
          request.outcome = 'clarification';
          request.evidenceId = result.landedTurnId;
        }
      }
    }
    // The run is kept on the conversation whether or not anything went, so a held turn's cost is
    // counted, with the desk's own line about the run and every model call on it that came back
    // unusable: where a specialist's answer fails and the reply is still right, its hold is
    // correctly dropped with no card (ruling 215), so this is the only place a person can ever see
    // that part of the turn went unanswered.
    if (turn.direction === 'inbound') {
      const kept = recordRun(
        file,
        {
          runId: result.runId,
          turnId: turn.id,
          kind: 'turn',
          decision: result.decision,
          calls: result.calls,
          tools: toolsOf(ctx.specialists),
          summary: result.summary,
          failures: failuresWithLanes(watch, ctx.specialists),
        },
        this.fileDeps(),
      );
      if (!kept.ok) this.log(`run: not kept on the file (${kept.reason})`);
    }
    const report = this.deps.modelHealth;
    if (report && turn.direction === 'inbound') {
      try {
        await report({
          outcome: watch.outcome(),
          at: this.now(),
          runId: result.runId,
          caseId: file.id,
          decision: result.decision,
          onTop: result.held.some((i) => i.onTop && i.turnId === turn.id),
        });
      } catch (error) {
        rethrowObsoleteWork(error);
        this.log(`model health: could not record the turn (${messageOf(error)})`);
      }
    }
    return result;
  }

  /** The turn as one span of the desk's trace where one is being taken: what came in, and what the desk decided. Untraced, this is `runTurn`. */
  private tracedTurn(file: CaseFile, turn: Turn, client: ModelClient, ctx: RunContext): Promise<DeskResult> {
    return withTrace(this.deps.trace, () =>
      span(
        'turn',
        `turn: ${turn.kind} on ${turn.channel}`,
        async (s) => {
          const r = await this.withOfferAnswer(file, turn, ctx, await this.runTurn(file, turn, client, ctx));
          if (this.deps.lead && turn.direction === 'inbound' && ctx.decisionStep === 0) {
            await this.recordLeadDecisions(
              ctx,
              file,
              {
                turnId: turn.id,
                runId: ctx.runId,
                jobId: ctx.jobId ?? file.contactJobId ?? null,
                configVersion: 0,
              },
              [
                {
                  action: 'turn.deterministic',
                  tool: null,
                  arguments: {},
                  autonomy: 'auto',
                  rationale: r.note ?? r.summary ?? `deterministic desk exit: ${r.decision}`,
                  step: 1,
                },
              ],
            );
          }
          s.set({
            output: {
              decision: r.decision,
              delivered: r.delivered,
              channel: r.channel,
              windowState: r.windowState,
              bubbles: r.bubbles.map((b) => b.text),
              held: r.held.map((i) => i.reason),
              stageAfter: r.stageAfter,
              summary: r.summary,
              note: r.note,
            },
            error: r.error,
            flag: r.delivered ? null : `nothing was sent: ${r.note ?? r.decision}`,
          });
          return r;
        },
        {
          input: {
            body: turn.body,
            media: turn.media.map((m) => ({ id: m.id, kind: m.kind })),
            stage: file.stage,
          },
          metadata: { caseId: file.id, turnId: turn.id, runId: ctx.runId },
        },
      ),
    );
  }

  /**
   * Put the work her change added on the job list, as the facts the quote agent's job list is read from
   * (`jobsNamed`): without this a quote already sent never learns of a job added after it. The added
   * jobs join the list as one `job_type` value, as Scoping writes it. Work she withdrew is already read
   * by the re-price intake from the thread. Returns the jobs this added to the list: one that repeats a
   * listed job as written is left out, so the re-price never owes it a second line.
   */
  private recordAddedWork(file: CaseFile, changeTurn: Turn, change: { added: readonly string[] }): string[] {
    const listed = jobsNamed(file);
    // A job of the same kind as a listed one (a second tap) is still a job she named: only a repeat of
    // a listed job as written is already on the list.
    const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
    const added = change.added.filter((job) => !listed.some((title) => same(title, job)));
    if (!added.length) return [];
    const fact = recordFact(
      file,
      {
        key: 'job_type',
        value: [...listed, ...added].join('; '),
        source: { kind: 'thread', turnId: changeTurn.id },
        by: DESK_APPROVER,
      },
      this.fileDeps(),
    );
    if (!fact.ok) this.log(`re-price: the added work was not kept on the case file (${fact.reason})`);
    return added;
  }

  /**
   * Re-price the quote for the change the customer just made to its work (`DeskDeps.reprice`), through
   * the quoting lane and the one price writer. Null when the change is a person's to review or the
   * re-price could not be done: the caller holds it, and Ben's card says her quote is frozen.
   */
  private async repriceScopeChange(
    file: CaseFile,
    turn: Turn,
    party: Party,
    client: ModelClient,
    ctx: RunContext,
    calls: ModelCallRecord[],
    added: readonly string[] = [],
  ): Promise<RepriceOutcome | null> {
    const reprice = this.deps.reprice;
    const lane = this.deps.quoting;
    if (!reprice || !lane) return null;
    try {
      const begun = await reprice.begin(file, turn);
      if (!begun) return null;
      if ('settled' in begun) return begun.settled;
      let stored: DraftedLines | null = null;
      const drafted = await quote(
        file,
        turn,
        party,
        { intent: 'quote_request', turnKind: 'correction', asks: [] },
        client,
        {
          lane,
          jobId: ctx.jobId,
          now: this.now,
          file: this.fileDeps(),
          gatePassed: true,
          reprice: { ...begun, added },
          onDrafted: (d) => {
            stored = d;
          },
        },
      );
      calls.push(...drafted.calls);
      const draft = stored as DraftedLines | null;
      if (drafted.error || !draft) {
        this.log(
          `re-price: the quote for conversation ${file.id} was not re-priced (${drafted.error ?? drafted.note ?? 'no draft'}); the change is held for a person`,
        );
        return null;
      }
      // A draft that settles as unchanged when she added work is no answer to her yes: nothing was
      // written, so it goes to a person like any re-price that could not be done. A draft that charges
      // differently without the added job's line cannot arise: the intake's second ask and the quote
      // agent's dropped-job refusal require the line before anything is written.
      if (added.length && draft.unchanged) {
        this.log(
          `re-price: the quote for conversation ${file.id} came back unchanged for the work she added; the change is held for a person`,
        );
        return null;
      }
      return await reprice.settle(file, turn, {
        sourceVersionId: begun.sourceVersionId,
        versionId: draft.versionId,
        unchanged: !!draft.unchanged,
      });
    } catch (error) {
      rethrowObsoleteWork(error);
      this.log(
        `re-price: the quote for conversation ${file.id} was not re-priced (${messageOf(error)}); the change is held for a person`,
      );
      return null;
    }
  }

  /**
   * Once a slot is booked or a call rung, the customer is told on every road out of the turn: where
   * the reply did not carry it, the call offer's answer goes alone (ruling 247: a fixed line never
   * freezes), and where it cannot go, it is held for a person to tell them.
   */
  private async withOfferAnswer(
    file: CaseFile,
    turn: Turn,
    ctx: RunContext,
    r: DeskResult,
  ): Promise<DeskResult> {
    const party = partyOf(file, turn.partyId);
    if (!party) return r;
    if (ctx.offerAnswerLine) return this.offerLineAlone(file, party, turn, ctx, ctx.offerAnswerLine, r);
    if (ctx.priceStatus && !r.delivered && !r.joined?.length)
      return this.offerLineAlone(file, party, turn, ctx, ctx.priceStatus, r);
    // The one question about an unsure stop goes alone where no reply carried it: never a silent turn.
    const stopCheck = ctx.stopCheckLine;
    if (stopCheck && !r.joined?.length) return this.offerLineAlone(file, party, turn, ctx, stopCheck, r);
    return r;
  }

  private async runTurn(
    file: CaseFile,
    turn: Turn,
    client: ModelClient,
    ctx: RunContext,
  ): Promise<DeskResult> {
    const runId = ctx.runId;
    const pricedScope = JSON.stringify([file.job.type, recordedScope(file)?.assessment.lines]);
    const calls: ModelCallRecord[] = [];
    const party = partyOf(file, turn.partyId);
    if (!party)
      return this.nothing(
        file,
        file.parties[0]?.personId ?? turn.partyId,
        runId,
        calls,
        "the turn's party is not on the file",
      );
    if (turn.direction !== 'inbound')
      return this.nothing(file, party.personId, runId, calls, 'not a customer turn');
    await this.deps.lead?.nudges
      ?.replied(file)
      .catch((error: unknown) =>
        this.log(`lead agent: the nudge schedule was not cancelled (${messageOf(error)})`),
      );
    let scopeHoldId: string | null = null;
    let standingQuote: Promise<string | null> | undefined;
    const quoteToAmend = () => (standingQuote ??= this.deps.quoteOf?.(file) ?? Promise.resolve(null));
    const reviewAmendment = async (quoteRef: string, pendingOnly = false, clarify = false) => {
      scopeHoldId = (await this.deps.holdScopeAmendment?.(file, turn)) ?? null;
      if (scopeHoldId) {
        file.scopeReviewTurnId = turn.id;
        supersedePricedScopeRequests(file, turn);
        return null;
      }
      if (file.scopeReviewTurnId === turn.id) {
        supersedePricedScopeRequests(file, turn);
        return (
          file.held.find(
            (item) =>
              item.scopeReview?.sourceTurnId === turn.id ||
              item.reason.startsWith(`scope_changed:${turn.id}:`),
          ) ?? null
        );
      }
      const item = this.holdFor(
        file,
        'no_source',
        `scope_changed:${turn.id}: possible amendment to quote ${quoteRef}; ${clarify ? 'clarify which job or quoted work the customer means before deciding' : 'review the source against the current work before deciding'}`,
        {
          turn,
          asked: turn.body,
          ownCard: `scope_changed:${turn.id}:`,
          detail: 'the current scope and quote version',
        },
      );
      const owner = controlOn(file);
      if (owner && item) item.approver = { kind: 'human', id: owner.approver };
      await this.deps.reviewScopeChange?.(file, turn, { pendingOnly, item });
      file.scopeReviewTurnId = turn.id;
      supersedePricedScopeRequests(file, turn);
      return item;
    };
    const detectedOptOut = detectOptOut(turn.body);
    const priorCommunication = !detectedOptOut ? await this.deps.readCommunication?.(file, turn) : null;
    // A yes to the desk's one question about an unsure stop is the stop (ruling 277).
    let optOut =
      detectedOptOut ??
      (!priorCommunication && isBareYes(turn.body) && answersStopCheck(file, turn)
        ? { scope: 'all' as const, keyword: turn.body, rule: 'phrase' as const }
        : null);
    const controlled = controlOn(file);
    const optedOut = optOutItem(file);
    const sourceScopeEvidence = async () =>
      (!(file.job.quoteRef || recordedScope(file)) ? null : restrictedScopeReview(turn.body)) ??
      (file.job.quoteRef && this.deps.scopeReviewLineTitles
        ? restrictedScopeReview(turn.body, await this.deps.scopeReviewLineTitles(file))
        : null);
    let classifiedRoute: Route | null = null;
    const threadHeld = await this.deps.threadHold?.(file, party.personId);
    if (threadHeld?.returned?.includes(turn.id)) ctx.returned = true;
    if (!optOut) {
      try {
        if (
          !(controlled || threadHeld?.held) ||
          priorCommunication?.scopeAmendment === undefined ||
          priorCommunication.scopeReadPending
        )
          classifiedRoute = await routeTurn(file, turn, client, new Set<string>(), new Set<string>(), {
            quoting: this.deps.quotingRoute,
            communication: priorCommunication?.verdict,
          });
        if (classifiedRoute) calls.push(classifiedRoute.call);
      } catch (error) {
        rethrowObsoleteWork(error);
      }
      if (classifiedRoute) registerRequests(file, turn, classifiedRoute.asks);
      // Kept before any path returns, the lead agent's turn included: it marks a commercial customer
      // on Ben's desk (ruling 159).
      const company = classifiedRoute?.companyName?.trim();
      if (company) party.companyName = company;
      const threshold = priorCommunication?.threshold ?? this.deps.communicationThreshold ?? 0.9;
      // Only the desk's own reading is checked here. A recorded intake reading was checked against
      // the conversation, which can hold the message it answered when this case file does not.
      if (classifiedRoute?.communication && !priorCommunication) {
        const at = file.turns.findIndex((t) => t.id === turn.id);
        const ours = file.turns.slice(0, at).findLast((t) => t.direction === 'outbound');
        classifiedRoute.communication = withPreferenceEvidence(
          classifiedRoute.communication,
          turnWords(turn),
          ours?.body ?? null,
          threshold,
        );
      }
      const verdict = priorCommunication?.verdict ?? classifiedRoute?.communication;
      let preferenceCurrent = true;
      // A stop put off or made conditional is never a sure one, however sure the model (ruling 277).
      const unsureStop =
        verdict?.kind === 'all_contact' &&
        (priorCommunication ? priorCommunication.unsure === true : qualifiedStop(turn.body));
      const confident =
        verdict && Number.isFinite(verdict.confidence) && verdict.confidence >= threshold && !unsureStop;
      // An unsure wish not to be rung is honoured as read: less contact is the safe way to be wrong.
      // Any other unsure reading adds no contact and removes none.
      const quieter =
        !!verdict &&
        !confident &&
        verdict.kind === 'call_only' &&
        Number.isFinite(verdict.confidence) &&
        communicationBlocks(verdict, threshold, turn.body);
      if (!priorCommunication) {
        const current = await this.deps.commitCommunication?.(
          file,
          turn,
          quieter
            ? 'call_only'
            : confident &&
                (verdict.kind === 'call_only' ||
                  verdict.kind === 'calls_allowed' ||
                  verdict.kind === 'all_contact')
              ? verdict.kind
              : null,
        );
        if (current === false) preferenceCurrent = false;
      }
      if (!verdict || (!confident && communicationBlocks(verdict, threshold, turn.body))) {
        const evidence = await sourceScopeEvidence();
        const quoteRef =
          evidence || classifiedRoute?.scopeAmendment || priorCommunication?.scopeAmendment
            ? await quoteToAmend()
            : null;
        if (quoteRef) await reviewAmendment(quoteRef, evidence !== 'explicit', evidence === 'clarify');
        // A message that may be a stop and may not: the rest of it is answered and the desk asks
        // the one question about the stop after the reply, with no stop recorded and nothing for Ben
        // (ruling 277, the captain's Q16 b as aligned 26 Oct 2026). A yes to it is the stop.
        if (verdict?.kind === 'all_contact' || verdict?.kind === 'none')
          ctx.stopCheckLine = { kind: 'communication_preference', text: UNSURE_STOP_QUESTION, kbId: null };
        // A failed reading holds the whole turn for Ben. Any other unsure reading is the desk's.
        if (!verdict || (!ctx.stopCheckLine && !Number.isFinite(verdict.confidence))) {
          const item = this.holdFor(
            file,
            'opt_out',
            `confirm_opt_out:${turn.id}: ${OPT_OUT_HOLD}; confirm opt-out with Ben; no consent change recorded`,
            { turn, asked: turn.body, ownCard: `confirm_opt_out:${turn.id}`, onTop: true },
          );
          if (item)
            item.optOutReview = {
              sourceTurnIds: messagesOf(turn),
              // A refusal of reminders never holds anything (`communicationBlocks`), so no review proposes one.
              proposedKind: verdict?.kind === 'marketing_only' ? null : (verdict?.kind ?? null),
              confidence: verdict?.confidence ?? null,
              threshold,
            };
          return this.nothing(
            file,
            party.personId,
            runId,
            calls,
            'confirm opt-out: failed model reading; no consent change',
            'hold',
          );
        }
      }
      if (
        preferenceCurrent &&
        verdict &&
        (quieter || (confident && (verdict.kind === 'call_only' || verdict.kind === 'calls_allowed')))
      ) {
        if (priorCommunication) {
          for (const id of priorCommunication.sourceTurnIds) {
            const source = file.turns.find((candidate) => candidate.id === id);
            if (source) applyCommunicationPreference(file, source, verdict.kind === 'call_only');
          }
        } else applyCommunicationPreference(file, turn, verdict.kind === 'call_only');
        for (const request of file.requests?.filter(
          (request) =>
            request.turnId === turn.id &&
            request.intent === 'change_of_details' &&
            classifiedRoute?.asks[request.ordinal]?.preference === true,
        ) ?? []) {
          request.outcome = 'action';
          request.evidenceId = file.facts.findLast((fact) => fact.key === 'prefers_text')?.id ?? null;
        }
      }
      if (confident && verdict.kind === 'all_contact')
        optOut = { scope: 'all', keyword: turn.body, rule: 'phrase' };
    }
    if (classifiedRoute && this.deps.finishScopeRead) {
      const finished = await this.deps.finishScopeRead(file, turn, classifiedRoute);
      ctx.pickerOnly ||= finished.pickerOnly ?? false;
      if (finished.holdId) {
        file.scopeReviewTurnId = turn.id;
        supersedePricedScopeRequests(file, turn);
        for (const request of file.requests?.filter(
          (request) => request.turnId === turn.id && request.outcome === 'unresolved',
        ) ?? []) {
          request.outcome = 'human';
          request.evidenceId = finished.holdId;
        }
        return this.nothing(
          file,
          party.personId,
          runId,
          calls,
          'scope reading awaits Ben’s assignment or dismissal',
          'hold',
        );
      }
      if (finished.handoff)
        return this.nothing(
          file,
          party.personId,
          runId,
          calls,
          'scope reading complete; the job remains with its handyman',
        );
    }
    // The words' own evidence of a change (`restrictedScopeReview`) is a person's to review; the
    // router's reading alone is not.
    const restrictedEvidence = await sourceScopeEvidence();
    const scopeEvidence = restrictedEvidence ?? (priorCommunication?.scopeAmendment ? 'uncertain' : null);
    // Her yes to the desk's question about a change she asked about last turn (`./requote.ts`).
    // The re-price drafts from the words of the change itself, not from her yes.
    const confirmed = confirmsRequote(file, turn, classifiedRoute?.requoteAnswer);
    // A change that asks for a price for added work, or outright asks for it, is priced at once, with no
    // "shall we update?" first (the captain, HAO-846 and 17 Dec 2026, superseding the 26 Nov rule).
    let addedAtOnce = confirmed ? null : pricesAtOnce(classifiedRoute?.scopeAmendment);
    // An outright ask alone (no price asked) is re-priced at once only on a price Handy set itself.
    if (
      addedAtOnce &&
      !classifiedRoute?.scopeAmendment?.askedPrice &&
      !(await this.deps.reprice?.handyPriced?.(file).catch(() => false))
    )
      addedAtOnce = null;
    const priceNow = !!addedAtOnce;
    const changeTurn = confirmed ? file.turns.find((t) => t.id === file.requoteAskedTurnId) : undefined;
    const pendingChange = confirmed ? file.requoteChange : addedAtOnce ? { added: addedAtOnce } : undefined;
    // Her pending "shall we update?" waits for her yes or no, or two days (HAO-846): a message
    // that answers neither leaves it open, and the router reads her answer against it on the next.
    if (pendingSettled(file, turn, classifiedRoute?.requoteAnswer, confirmed, this.now())) {
      delete file.requoteAskedTurnId;
      delete file.requoteChange;
    }
    // Her yes puts the work the change added on the job list, so the re-price owes each job a line.
    const recorded =
      confirmed && pendingChange && changeTurn ? this.recordAddedWork(file, changeTurn, pendingChange) : [];
    const amendedQuote =
      scopeEvidence || classifiedRoute?.scopeAmendment || file.scopeReviewTurnId === turn.id || confirmed
        ? await quoteToAmend()
        : null;
    // A change that is not a restricted matter, read by the router alone, to a quote she has is
    // confirmed before it is re-priced (the founder, 26 Nov 2026) unless she asked its price or asked outright
    // for added work, which is priced at once (HAO-846, 17 Dec 2026): the reply answers her and asks once
    // whether to update her quote, and nothing is held, frozen or re-issued meanwhile. Her yes
    // re-prices it before the reply, and the updated quote is that reply. Ben is told by a note
    // that holds nothing when added work is priced at once or placed on her quote, and gets the change
    // itself only if the re-price cannot be done. A price that has not reached her is re-priced without asking: the
    // send waiting behind this turn would otherwise take the old one out while the question is open.
    const reprice = this.deps.reprice;
    let addedNoted = false;
    const repriceable =
      !!amendedQuote &&
      !restrictedEvidence &&
      file.scopeReviewTurnId !== turn.id &&
      !optOut &&
      !controlled &&
      !threadHeld?.held &&
      !optedOut &&
      // A desk that cannot re-price holds the change for a person, as before.
      !!reprice &&
      !!this.deps.quoting;
    if (
      repriceable &&
      (confirmed || !reprice?.repricesItself || (await reprice.repricesItself(file).catch(() => false)))
    ) {
      if (confirmed || priceNow || (await reprice?.unsent?.(file))) {
        const owed = priceNow && pendingChange ? this.recordAddedWork(file, turn, pendingChange) : recorded;
        ctx.repriced =
          (await this.repriceScopeChange(file, changeTurn ?? turn, party, client, ctx, calls, owed)) ??
          undefined;
        if (priceNow && ctx.repriced === 'updated') {
          addedNoted = true;
          await this.noteForBen(
            file,
            turn,
            `added work priced onto the open quote at once: ${pendingChange?.added.join('; ')}; what the customer did not say is stated as assumptions on its lines, for the handyman to check on arrival`,
          );
        }
      } else {
        file.requoteAskedTurnId = turn.id;
        const read = classifiedRoute?.scopeAmendment;
        file.requoteChange = { added: read?.added ?? [] };
        ctx.repriced = 'confirm';
        // Her quote has no line for the work she added until she says yes: the reply never offers its link unasked.
        if (file.requoteChange.added.length) ctx.updatePending = true;
      }
    }
    const amendmentItem =
      amendedQuote && !ctx.repriced
        ? await reviewAmendment(amendedQuote, scopeEvidence !== 'explicit', scopeEvidence === 'clarify')
        : null;
    // Her question about the change is still open on a later message of hers: the reply says so again.
    if (!ctx.repriced && file.requoteAskedTurnId && file.requoteAskedTurnId !== turn.id) {
      ctx.repriced = 'confirm';
      ctx.updateAskedBefore = true;
      if (file.requoteChange?.added.length) ctx.updatePending = true;
    }
    // New work read as a further job on a case holding her quote stays on that quote (the captain,
    // HAO-846: "Ben is told"): a note that holds nothing, once per turn.
    if (
      !addedNoted &&
      file.stage === 'quoted' &&
      classifiedRoute &&
      classifiedRoute.continuity === 'further_job'
    )
      await this.noteForBen(
        file,
        turn,
        'new work placed on the open quote instead of a second job; it is priced onto the quote at once only where the customer asked its price, or asked outright on a price Handy set, and otherwise waits for their yes or for a person to review',
      );
    if (file.scopeReviewTurnId === turn.id) {
      for (const request of file.requests?.filter((request) => request.turnId === turn.id) ?? []) {
        if (request.outcome === 'unresolved') {
          request.outcome = 'human';
          request.evidenceId = amendmentItem?.id ?? scopeHoldId;
        }
      }
    }
    if (optOut) {
      const asked = `the customer asked us to stop ("${optOut.keyword}")`;
      const where = optOutPlace(turn.channel);
      this.holdFor(
        file,
        'opt_out',
        `${OPT_OUT_HOLD} ${where}; check the opt-out is recorded on the address it arrived on: ${asked}`,
        { turn },
      );
      return this.nothing(
        file,
        party.personId,
        runId,
        calls,
        `${asked} ${where}: no reply, no model call, and nothing more on any channel or address they are known by until a person releases it`,
        'hold',
      );
    }
    // A staff message takes human control of the chat as well as the thread; the desk still drafts for them.
    const suggesting = !!(threadHeld?.held && threadHeld.suggest && this.deps.suggestWhileHeld);
    if (controlled && !suggesting) {
      return this.nothing(file, party.personId, runId, calls, controlRefusal(controlled));
    }
    // A person holds the thread: the agent sends nothing. The turn is on the file for them to read and its
    // photos described; after a staff message the lead also drafts a reply for Ben, and after Take over
    // it composes nothing, until the chat is released or handed back.
    const hold = threadHeld;
    if (hold?.held) {
      if (turn.media.length)
        calls.push(
          ...(await describeOnTurn(file, turn, party, { ...this.deps.scoping, now: this.now })).calls,
        );
      return this.suggestWhileHeld(file, turn, party, ctx, client, calls, runId, hold.by, hold.suggest);
    }

    // 0. Nothing stops a conversation whole (rulings 247, 254). A conversation held because the
    // customer asked us to stop is silent, exactly as on the turn they asked.
    if (optedOut) {
      noteOnItem(file, optedOut.id, { note: OPT_OUT_HELD });
      return this.nothing(file, party.personId, runId, calls, OPT_OUT_HELD, 'hold');
    }

    const capped = await this.authorizeLeadReply(file, turn, party, ctx, calls);
    if (capped) return capped;

    const emergencyAnswered = await this.emergencyTurn(file, turn, party, ctx, client, calls, runId);
    if (emergencyAnswered) return emergencyAnswered;

    // Gas is answered, never held (rulings 240, 254): the router reads gas words as safety, but with
    // no emergency in them Ben's fixed gas line goes and he is told, as a notification.
    // The danger now in the words, else the one the router read (batch 5: its model's judgement, with
    // the belts beside it adding only); the emergency turn above has already answered a fresh one.
    const dangerNow = safetyEmergencyIn(turn.body)?.kind ?? ctx.danger ?? null;
    // Shock at a price is the desk's to answer (ruling 277; the founder, 26 Nov 2026), whatever its words.
    const shocked = !!priceShock(turn.body);
    const owned =
      !shocked && (ctx.angerAtUs || angerAtUsMatch(turn.body))
        ? 'anger'
        : classifiedRoute?.exceptions.find((reason) => ['abuse', 'minor', 'identity'].includes(reason));

    if (
      (refundMatch(turn.body) || owned === 'anger' || (owned && statedComplaintMatch(turn.body))) &&
      !ctx.escalation.includes('complaint')
    )
      ctx.escalation = [...ctx.escalation, 'complaint'];
    const regulatedKind = regulatedLineFor(file.landlordAccount ? withoutGasRecordAsk(turn.body) : turn.body);
    const gasOnly =
      ctx.escalation.includes('safety') &&
      ctx.escalation.every((reason) => reason === 'safety' || reason === 'low_confidence') &&
      !dangerNow &&
      !!regulatedKind;
    const nonStopping = ctx.escalation.filter(
      (reason) => reason === 'low_confidence' || ((reason === 'safety' || reason === 'urgent') && !dangerNow),
    );
    if (nonStopping.length) {
      // Safety with no danger now is answered and scoped with a note for Ben; gas alone has his fixed
      // line instead. An urgent job or a low-confidence reading is a marker only (ruling 284): the
      // intake puts the Priority marker on an urgent job, and a low-confidence reading is on the case.
      if (nonStopping.includes('safety') && !regulatedKind)
        await this.noteForBen(file, turn, 'safety: read as a safety matter with no danger now; answered');
      const marked = nonStopping.filter((reason) => reason !== 'safety');
      if (marked.length) {
        const fact = recordFact(
          file,
          {
            key: ROUTER_NOTICE_FACT,
            value: marked.join(', '),
            source: { kind: 'thread', turnId: turn.id },
            by: DESK_APPROVER,
          },
          this.fileDeps(),
        );
        if (!fact.ok) this.log(`router notice: the marker was not kept on the case file (${fact.reason})`);
      }
      ctx.escalation = ctx.escalation.filter((reason) => !nonStopping.includes(reason));
    }
    // Ben's gas line goes once a case (ruling 254): a later turn naming the boiler again is answered as
    // the rest of the job is, with no second line (the sweep's s038 had it on all four of its turns).
    const gasLine = gasOnly ? sentencesOf((await this.line(regulatedKind!)).text)[0] : undefined;
    const gasSafety =
      gasOnly && !file.turns.some((t) => t.direction === 'outbound' && !!gasLine && t.body.includes(gasLine));

    // A complaint (anger at us among it) is put on Ben's desk and answered warmly in the lead's own
    // words, never the cold fixed line alone (the founder, 26 Nov 2026: "We're sorry to hear that.
    // We're looking at it." went, the thread was held and "What do you mean looking at it??" got
    // nothing). A refund, a safety emergency, abuse, a minor or an identity doubt keep Ben's line.
    const warmComplaint =
      !!this.deps.lead &&
      !ctx.pickerOnly &&
      !dangerNow &&
      ctx.escalation.length > 0 &&
      ctx.escalation.every((reason) => reason === 'complaint') &&
      !refundMatch(turn.body) &&
      (!owned || owned === 'anger');
    if (warmComplaint) {
      // A complaint about the work goes to the handyman who did the job, and Ben is told; one about
      // us, or with no handyman on a job of hers, is Ben's (the founder, 26 Nov 2026).
      const withHandyman =
        !serviceComplaintMatch(turn.body) && this.deps.complaintToHandyman
          ? await this.deps.complaintToHandyman(file, turn)
          : null;
      if (withHandyman) ctx.complaintWithHandyman = withHandyman;
      else
        this.holdFor(file, 'router_escalation', `router_escalation: ${ctx.escalation.join(', ')}`, {
          turn,
          onTop: true,
          exception: 'complaint',
        });
      ctx.complaintCarded = true;
      ctx.escalation = [];
    }
    // A safety emergency is the desk's: the safety line goes and Ben reads a note. Only what else is
    // read beside it can put the customer in front of him.
    const endangered = !!dangerNow && ctx.escalation.some((e) => e === 'safety' || e === 'urgent');
    if (endangered) ctx.escalation = ctx.escalation.filter((e) => e !== 'safety' && e !== 'urgent');
    if (endangered) await this.noteForBen(file, turn, `safety: ${dangerNow}: the safety line sent`);
    if (endangered && !ctx.escalation.length && !owned) {
      const said = emergencyLineFor(file, dangerNow!, turn.channel);
      return this.offerLineAlone(
        file,
        party,
        turn,
        ctx,
        said.line,
        this.nothing(file, party.personId, runId, calls, 'safety emergency: the safety line, noted for Ben'),
        said.beside,
        undefined,
        said.plain,
      );
    }
    if (ctx.escalation.length || (owned && !warmComplaint)) {
      const why = ctx.escalation.join(', ') || owned!;
      // Keep later messages on Ben's open item. His complaint, refund or owned-exception line is
      // sent once while it is open; the suppression below must also apply under anger or distress.
      const lastOut = file.turns.findLast((t) => t.direction === 'outbound');
      const benWriting = !!lastOut?.approver?.startsWith('party:');
      this.holdFor(file, 'router_escalation', `router_escalation: ${why}`, {
        turn,
        onTop: true,
        ...(ctx.escalation.includes('complaint')
          ? {
              exception:
                refundMatch(turn.body) && !statedComplaintMatch(turn.body)
                  ? ('refund' as const)
                  : ('complaint' as const),
            }
          : {}),
      });
      // A safety emergency beside it gets its fixed safety line in place of the acknowledgement. A
      // refund gets Ben's refund line, and a complaint his complaint line (answer 21).
      const emergency = dangerNow ? { kind: dangerNow } : null;
      const bensLine = ctx.escalation.includes('complaint')
        ? await this.line(refundMatch(turn.body) && !statedComplaintMatch(turn.body) ? 'refund' : 'complaint')
        : owned
          ? await this.line('escalation_ack')
          : null;
      // His line is said once while his item is open (ruling 247): a later message on it joins his card.
      const openSince = file.held
        .filter((item) => item.reason.startsWith('router_escalation:'))
        .map((item) => item.since)
        .sort()[0];
      const saidAlready =
        !!openSince &&
        !!bensLine &&
        file.turns.some(
          (t) => t.direction === 'outbound' && t.at >= openSince && t.body.includes(bensLine.text),
        );
      const said = emergency ? emergencyLineFor(file, emergency.kind, turn.channel) : null;
      if (!emergency && ((benWriting && !bensLine) || saidAlready))
        return this.nothing(
          file,
          party.personId,
          runId,
          calls,
          `to Ben first: ${why}; ${benWriting ? 'Ben is writing to them himself' : "Ben's line already went while his item is open"}`,
          'hold',
        );
      if (
        !emergency &&
        (turn.unopened?.length || ((turn.mediaFailed ?? 0) > 0 && !turn.media.some((media) => media.path)))
      )
        ctx.voiceNoteLine = await this.line(
          turn.unopened?.includes('voice note') ? 'voice_note_unavailable' : 'customer_media_unavailable',
        );
      return this.offerLineAlone(
        file,
        party,
        turn,
        ctx,
        said?.line ?? bensLine ?? (await this.line('escalation_ack')),
        this.nothing(file, party.personId, runId, calls, `to Ben first: ${why}`, 'hold'),
        said?.beside ?? [],
        undefined,
        said?.plain,
      );
    }

    if (this.deps.reviewCustomerMedia) {
      const descriptions = await Promise.all(
        file.turns
          .filter((t) => t.direction === 'inbound' && t.media.some((media) => !media.description))
          .map((pending) => describeOnTurn(file, pending, party, { ...this.deps.scoping, now: this.now })),
      );
      calls.push(...descriptions.flatMap((description) => description.calls));
    }
    if (this.deps.reviewCustomerMedia) {
      const incoming = new Set(messagesOf(turn));
      // A voice note that could not be transcribed is asked for typed instead (golden conversation 110).
      for (const source of file.turns.filter(
        (t) =>
          incoming.has(t.id) &&
          (t.media.some((media) => !media.description) || t.unopened?.some((what) => what !== 'voice note')),
      )) {
        this.holdFor(
          file,
          'no_source',
          `customer_media_review:${source.id}: review the customer’s attachments; no automated description is available`,
          {
            turn: source,
            detail: 'Ben’s review of the customer’s photos, videos or unsupported attachments',
            ownCard: `customer_media_review:${source.id}:`,
            onTop: true,
          },
        );
      }
    }

    if (file.scopeReviewTurnId === turn.id)
      return this.nothing(
        file,
        party.personId,
        runId,
        calls,
        'changed or withdrawn scope awaits review; the previous quote remains on record',
        'hold',
      );

    // With the lead agent, a haggle is its to answer from her own quote page (read_quote's
    // pageSentences: the founder, 26 Nov 2026), never a fixed line naming dates her page may not show.
    const discountAsk =
      !this.deps.lead &&
      (classifiedRoute?.asks.length
        ? classifiedRoute.turnKind === 'question' &&
          classifiedRoute.asks.every((ask) => ask.priceNegotiation === true)
        : asksForDiscount(turn.body)) &&
      !gasSafety &&
      !asksIfRealPerson(turn.body) &&
      !turn.media.length &&
      !turn.unopened?.length &&
      (classifiedRoute?.exceptions ?? []).every((exception) => exception === 'money') &&
      !(
        file.callOffer?.state === 'offered' &&
        offerAnswerOf(
          await this.callReply(file, turn, client, calls, ctx, callOfferedAs(file.callOffer)),
          turn.body,
        )
      );
    // A turn that answers an offer Ben wrote himself is his, never the discount line's: the line would
    // say the price cannot change over his own figure. Golden 144's Ben-steps-in branch, turn 3, in the
    // batch-5 live re-play (30 Oct 2026): Ben offered £385, "385 works, how do I book?" was read as a
    // price negotiation, and "We can't change the price, sorry" went over his offer. Repricing the
    // quote at his figure is his (ruling 261); the desk says nothing while he is writing to them, as
    // for any of his items (rulings 43, 145, 247).
    if (discountAsk && answersPersonsOffer(file, turn)) {
      const item = this.holdFor(
        file,
        'money',
        "money: answers Ben's own offer on the thread; the quote is his to reprice (ruling 261)",
        { turn, onTop: true },
      );
      // The whole turn is his: its booking ask waits on his repriced quote too.
      for (const request of file.requests?.filter((request) => request.turnId === turn.id) ?? []) {
        request.outcome = 'human';
        if (item) request.evidenceId = item.id;
      }
      return this.nothing(
        file,
        party.personId,
        runId,
        calls,
        "to Ben: the turn answers Ben's own offer; Ben is writing to them himself",
        'hold',
      );
    }
    if (discountAsk) {
      for (const request of file.requests?.filter(
        (request) => request.turnId === turn.id && request.intent === 'paying',
      ) ?? [])
        request.outcome = 'action';
      return this.offerLineAlone(
        file,
        party,
        turn,
        ctx,
        await this.line('discount'),
        this.nothing(
          file,
          party.personId,
          runId,
          calls,
          'the price holds; the saving on her quote page is named',
        ),
      );
    }

    // Gas beside work we do: the lead scopes the work, Ben's gas line goes once after its reply and
    // he is told, nothing held (rulings 240, 254). Gas alone keeps the gas line below.
    const gasBeside = gasSafety && !!this.deps.lead && !ctx.pickerOnly && asksBesideGas(classifiedRoute);
    if (gasBeside) ctx.gasLine = await this.line(regulatedKind!);
    const breakIn = this.deps.lead && !ctx.pickerOnly ? breakInAdvice(turn.body) : null;
    if (breakIn) ctx.breakInLine = { kind: 'emergency', text: breakIn, kbId: null };
    // The lead agent (WP3): past the deterministic stops, the turn is its turn loop's.
    if (this.deps.lead && (!gasSafety || gasBeside)) {
      if (turn.unopened?.length || ((turn.mediaFailed ?? 0) > 0 && !turn.media.some((media) => media.path)))
        ctx.voiceNoteLine = await this.line(
          turn.unopened?.includes('voice note') ? 'voice_note_unavailable' : 'customer_media_unavailable',
        );
      const withVoiceFallback = async (result: DeskResult): Promise<DeskResult> =>
        ctx.voiceNoteLine && !result.delivered
          ? this.offerLineAlone(file, party, turn, ctx, ctx.voiceNoteLine, result)
          : result;
      if (dateChangeMatch(turn.body)) {
        await this.recordLeadDecisions(
          ctx,
          file,
          { turnId: turn.id, runId, jobId: ctx.jobId ?? file.contactJobId ?? null, configVersion: 0 },
          [
            {
              action: 'turn.date_picker',
              tool: null,
              arguments: {},
              autonomy: 'auto',
              rationale: 'the customer requested a change of booked date',
              step: 1,
            },
          ],
        );
        const picked = await this.datePickerTurn(
          file,
          turn,
          party,
          ctx,
          calls,
          file.requests?.filter((request) => request.turnId === turn.id) ?? [],
        );
        if (picked) return withVoiceFallback(picked);
        if (ctx.pickerOnly)
          return withVoiceFallback(
            this.nothing(file, party.personId, runId, calls, 'no date picker is available'),
          );
      }
      const offerDeps = (await this.callOfferSwitch()).deps;
      const offer = file.callOffer;
      const recordAnswer = (answer: OfferAnswer, rationale: string) =>
        this.recordLeadDecisions(
          ctx,
          file,
          { turnId: turn.id, runId, jobId: ctx.jobId ?? file.contactJobId ?? null, configVersion: 0 },
          [
            {
              action: 'turn.call_answer',
              tool: null,
              arguments: { answer: answer.kind },
              autonomy: 'auto',
              rationale,
              step: 1,
            },
          ],
        );
      const wait = await this.takeBackWaitingCall(file, turn, client, calls, ctx, offerDeps);
      const takenBackRead = wait.read;
      // The call line a take-back is answered with goes after the lead's reply, so job words in the
      // same message are still answered.
      let takeBackLine: FixedLine | null = null;
      // A customer's own call-now still waiting or ringing is the call they asked for: no second one.
      if (offerDeps && offer?.state !== 'offered' && !wait.live) {
        const asked = await this.askedCallTurn(
          file,
          turn,
          party,
          ctx,
          client,
          calls,
          offerDeps,
          classifiedRoute,
        );
        if (asked) {
          await recordAnswer(asked.answer, 'the customer asked us to ring them');
          return withVoiceFallback(
            await this.offerLineAlone(
              file,
              party,
              turn,
              ctx,
              asked.line,
              this.nothing(file, party.personId, runId, calls, asked.note ?? 'call request answered'),
            ),
          );
        }
      }
      if (offerDeps && offer?.state === 'offered') {
        const answer = offerAnswerOf(
          takenBackRead ?? (await this.callReply(file, turn, client, calls, ctx, callOfferedAs(offer))),
          turn.body,
        );
        if (answer?.kind === 'declined') recordDeclined(offer, this.now(), answer.why, turn.id, true);
        // An offer is answered by the reply that follows it: a reply that does not take it leaves it
        // (ruling 266, "a no or no answer goes on to photos"), so a later "yes" to another question
        // never rings Ben (the final golden run, 24 Oct 2026). An emergency's offer too, now that the
        // conversation is scoped after it (ruling 279).
        else if (!answer)
          recordDeclined(offer, this.now(), 'left: the customer replied without taking the call', turn.id);
        else if (answer) {
          await recordAnswer(answer, 'the customer accepted the call offer');
          const taken = await this.callOfferTurn(file, turn, party, offerDeps, {
            answer,
            scoping: null,
            turnKind: 'acknowledgement',
            stillListing: false,
            busy: false,
          });
          if (taken.line && takenBackRead) takeBackLine = taken.line;
          else if (taken.line)
            return withVoiceFallback(
              await this.offerLineAlone(
                file,
                party,
                turn,
                ctx,
                taken.line,
                this.nothing(file, party.personId, runId, calls, taken.note ?? 'call offer answered'),
              ),
            );
        }
      }

      // A voice note alone that could not be transcribed (ruling 206; golden conversation 110): the
      // lead would read an empty message, so the customer is asked to type it, and nothing goes to Ben.
      if (turn.unopened?.includes('voice note') && !turn.body.trim() && !turn.media.length)
        return this.offerLineAlone(
          file,
          party,
          turn,
          ctx,
          await this.line('voice_note_unavailable'),
          this.nothing(file, party.personId, runId, calls, 'the voice note could not be transcribed'),
        );

      // A plain thanks or ok needs no reply: no model is asked, nothing is held for Ben, and an open
      // question is not put again, since it is still on their screen (the golden conversation's
      // live run, 23 Oct 2026: "Thanks" and "Cheers" each got the question again and a card). One the
      // router's model read a question in is answered, whatever its words look like (batch 5).
      // The first answer to the check the skill sent on a finished job ("Great, thanks") is the
      // answer to a question, so the desk thanks her and the review ask can follow.
      if (
        plainAcknowledgement(turn.body, turn.media.length) &&
        !turn.unopened?.length &&
        !ctx.questions?.length &&
        !(file.stage === 'done' && (await this.deps.answersAftercareCheck?.(file, turn)))
      ) {
        await this.recordLeadDecisions(
          ctx,
          file,
          { turnId: turn.id, runId, jobId: ctx.jobId ?? file.contactJobId ?? null, configVersion: 0 },
          [
            {
              action: 'turn.acknowledgement',
              tool: null,
              arguments: {},
              autonomy: 'auto',
              rationale: 'a plain thanks or ok needs no reply',
              step: 1,
            },
          ],
        );
        return this.nothing(file, party.personId, runId, calls, 'a plain acknowledgement needs no reply');
      }
      if (turn.media.some((m) => !m.description))
        calls.push(
          ...(await describeOnTurn(file, turn, party, { ...this.deps.scoping, now: this.now })).calls,
        );
      ctx.asksNothing = ASKS_NOTHING.has(classifiedRoute?.turnKind ?? '');
      const lead = await this.leadTurn(file, turn, party, client, ctx, calls);
      // A complaint on Ben's desk whose warm reply did not go: his complaint line goes alone, so the
      // customer is never left with nothing.
      const led =
        ctx.complaintCarded && !lead.delivered
          ? await this.offerLineAlone(
              file,
              party,
              turn,
              ctx,
              ctx.complaintWithHandyman
                ? complaintWithHandymanLine(ctx.complaintWithHandyman.firstName)
                : await this.line('complaint'),
              lead,
            )
          : lead;
      // A price pressed for while the job still has no category after we have asked about it:
      // scoping is not converging (PRD R12), so Ben has it whatever the lead made of the turn, and
      // the lead's reply stands (golden conversation 111; ruling 273).
      if (
        led.decision !== 'hold' &&
        !file.held.some((item) => item.reason.startsWith(NOT_CONVERGING_CARD)) &&
        pricePressedOnUnknownJob(file, turn, classifiedRoute)
      )
        this.holdFor(
          file,
          'not_converging',
          `${NOT_CONVERGING_CARD} a price asked for while the job is still not known`,
          { turn, onTop: true },
        );
      // The lead's reply did not carry the break-in advice: it goes alone, so the customer still has it.
      const advised = ctx.breakInLine
        ? await this.offerLineAlone(
            file,
            party,
            turn,
            { ...ctx, runId: `${ctx.runId}:break_in` },
            ctx.breakInLine,
            led,
            [],
            'emergency_beside',
          )
        : led;
      const answeredBack = takeBackLine
        ? await this.offerLineAlone(
            file,
            party,
            turn,
            { ...ctx, runId: `${ctx.runId}:take_back` },
            takeBackLine,
            advised,
            [],
            'call_take_back',
          )
        : advised;
      if (gasBeside) {
        const match = regulatedMatch(turn.body) ?? 'gas';
        // The lead's reply did not carry it: the gas line goes alone, so the customer still hears it.
        const answered = ctx.gasLine
          ? await this.offerLineAlone(
              file,
              party,
              turn,
              { ...ctx, runId: `${ctx.runId}:regulated` },
              ctx.gasLine,
              answeredBack,
              [],
              'emergency_beside',
            )
          : answeredBack;
        await this.tellOfRegulatedWork(file, turn, match, !ctx.gasLine || answered.delivered);
        return withVoiceFallback(answered);
      }
      return withVoiceFallback(answeredBack);
    }

    // A greeting carries no job intent, even if a model would infer an enquiry from it.
    if (
      !ctx.pickerOnly &&
      !file.job.quoteRef &&
      !file.job.bookingRef &&
      ['first_contact', 'scoping', 'ready'].includes(file.stage) &&
      !turn.media.length &&
      !turn.unopened?.length &&
      /^(?:hi|hello|hey|hiya|(?:good )?(?:morning|afternoon|evening))(?:\s+(?:there|ben))?[\s.!?,👋]*$/iu.test(
        turn.body.trim(),
      )
    ) {
      const result = await this.offerLineAlone(
        file,
        party,
        turn,
        ctx,
        {
          kind: 'neutral_open',
          text: lateReplyOf(turn, this.now())
            ? `${WAIT_ACK_LINE}\n\nHi! How can I help?`
            : 'Hi! How can I help?',
          kbId: null,
        },
        this.nothing(file, party.personId, runId, calls, 'greeting without a job request'),
      );
      return { ...result, decision: result.delivered ? 'send' : result.decision };
    }

    const answerIdentity = async (): Promise<DeskResult> => {
      const offerDeps = (await this.callOfferSwitch()).deps;
      const offering =
        !!offerDeps &&
        callOfferableParty(file, party, turn) &&
        (await offerDeps.times.nowCanRing(this.now()));
      this.holdFor(
        file,
        'callback',
        offering
          ? 'real_person_question: a call with Ben offered'
          : 'real_person_question: no call offered, yours to answer',
        { turn },
      );
      const held = this.nothing(
        file,
        party.personId,
        runId,
        calls,
        'real person question held for Ben',
        'hold',
      );
      if (!offering) return held;
      const result = await this.offerLineAlone(
        file,
        party,
        turn,
        ctx,
        callOfferLine('call_offer', realPersonLineText()),
        held,
      );
      if (result.delivered)
        recordOffer(file, { at: this.now(), turnId: result.landedTurnId ?? null, nowOffered: true });
      return result;
    };
    if (!file.job.quoteRef && asksIfRealPerson(turn.body)) return answerIdentity();

    // 1. Route. No quote is live until the Quoting lane exists, so no figure may be read from one.
    const liveQuoteRefs: ReadonlySet<string> = new Set<string>();
    const route = classifiedRoute!;
    const requests = registerRequests(file, turn, route.asks);
    for (const request of requests) {
      if (
        request.intent === 'change_of_details' &&
        (route.communication?.kind === 'call_only' || route.communication?.kind === 'calls_allowed') &&
        route.asks[request.ordinal]?.preference === true
      ) {
        request.outcome = 'action';
        request.evidenceId = file.facts.findLast((f) => f.key === 'prefers_text')?.id ?? null;
      }
    }
    const linkedHeldRequests = new Set<string>();
    const requestOf = (ask: { intent: string; asked: string }) => {
      const request = requests.find(
        (request) =>
          !linkedHeldRequests.has(request.id) && request.intent === ask.intent && request.words === ask.asked,
      );
      if (request) linkedHeldRequests.add(request.id);
      return request;
    };
    // The route and the intent are kept on the conversation, the intent changed only here.
    keepRoute(file, turn, route, this.fileDeps());

    if (asksIfRealPerson(turn.body)) return answerIdentity();

    // Not a customer: nothing sent, no specialist, no composer (rulings 147, 149).
    if (route.sendNothing) {
      if (route.intent === 'sales' && onlySalesMessages(file)) {
        return this.nothing(
          file,
          party.personId,
          runId,
          calls,
          'a sales pitch: no lane, no composer, nothing sent; the conversation is on the sales list for one-tap close (ruling 149)',
        );
      }
      this.holdFor(file, 'not_a_customer', `${NOT_A_CUSTOMER_CARD} ${turn.body.slice(0, 200)}`, {
        turn,
        ownCard: NOT_A_CUSTOMER_CARD,
      });
      return this.nothing(
        file,
        party.personId,
        runId,
        calls,
        route.intent === 'sales'
          ? 'a sales pitch the sales list would not take on its own: nothing sent, listed for a person'
          : 'not a customer (a supplier or a wrong number): nothing sent, listed for a person',
        'hold',
      );
    }
    if (file.stage === 'first_contact')
      setStage(file, 'scoping', 'first customer turn routed', this.fileDeps());
    if (route.fallback) {
      this.log(`router: ${route.error} (the fallback route runs)`);
      this.fallbackTurns.set(turn.id, route.error ?? 'no reading');
    }
    // The one failed reading the fallback route does not answer: its own output named an exception
    // nothing in code re-read (ruling 212). The name is read as a hint that a person should look
    // and for nothing else: no fixed line is chosen from it and none is sent.
    if (route.fallback && route.fallbackNamed.length) {
      const named = route.fallbackNamed.join(', ');
      this.log(`router: the failed reading named ${named}: nothing sent, held for a person with a page`);
      const item = this.holdFor(
        file,
        'router_failed',
        `router_failed: the desk could not read this message and its reading named ${named}, so nothing was sent and it is yours to read`,
        { turn, onTop: true },
      );
      await this.pageRouterFailed(
        file,
        turn,
        item,
        `its own output named ${named} where the reading should have been`,
        `output named ${named}`,
      );
      return this.nothing(
        file,
        party.personId,
        runId,
        calls,
        `the router's reading failed and named ${named}: nothing sent, the turn is on top of a person's desk with a page`,
        'hold',
      );
    }

    if (
      this.deps.reviewCustomerMedia &&
      turn.media.some((media) => media.path && !media.description) &&
      !file.turns.some((t) => isMediaReceipt(t) && t.answers?.includes(`media:${turn.id}`))
    ) {
      const choice = chooseChannel(party, turn, this.now());
      if (choice.ok)
        await this.send(file, party, {
          channel: choice.channel,
          window: windowOf(party, choice.channel, this.now()),
          bubbles: [{ text: CUSTOMER_MEDIA_REVIEW_TEXT, gapMs: 0 }],
          runId: `${runId}:media`,
          key: `${turn.id}:media-received`,
          lines: [],
          factIds: [],
          kbIds: [],
          calls: [],
          answers: [`media:${turn.id}`],
        });
    }

    if (
      turn.media.length &&
      !coveredByReply(file, turn) &&
      !file.turns.some((t) => isMediaReceipt(t) && t.answers?.includes(`media:${turn.id}`))
    ) {
      const receipt: { timer: ReturnType<typeof setTimeout> | null; pending?: Promise<void> } = {
        timer: null,
      };
      receipt.timer = setTimeout(() => {
        receipt.timer = null;
        receipt.pending = (async () => {
          if (controlOn(file) || optOutItem(file) || coveredByReply(file, turn)) return;
          const choice = chooseChannel(party, turn, this.now());
          if (!choice.ok) return;
          await this.send(file, party, {
            channel: choice.channel,
            window: windowOf(party, choice.channel, this.now()),
            bubbles: [{ text: MEDIA_RECEIPT_TEXT, gapMs: 0 }],
            runId: `${runId}:media`,
            key: `${turn.id}:media-received`,
            lines: [],
            factIds: [],
            kbIds: [],
            calls: [],
            answers: [`media:${turn.id}`],
          });
        })().catch((error) => this.log(`media receipt: ${messageOf(error)}`));
      }, 5_000);
      this.receipts.set(runId, receipt);
    }

    // Rulings 12, 136, 230, 252: a date request sends the diary picker, never moves it in chat.
    // Mixed or higher-priority requests retain the existing per-item route handling.
    if (
      this.deps.dateChange &&
      (!ctx.pickerOnly || (!route.fallback && route.asks.length > 0)) &&
      (dateChangeMatch(turn.body) || route.exceptions.includes('date_change')) &&
      route.exceptions.every((e) => e === 'date_change') &&
      route.asks.every((a) => a.intent === 'changing_booked_date' || a.intent === 'booking')
    ) {
      const picked = await this.datePickerTurn(file, turn, party, ctx, calls, requests);
      if (picked) return picked;
    }

    if (ctx.pickerOnly)
      return this.nothing(
        file,
        party.personId,
        runId,
        calls,
        'not a date change the picker answers: the turn stays with the assigned handyman',
      );

    const attachmentLine =
      turn.unopened?.length || ((turn.mediaFailed ?? 0) > 0 && !turn.media.some((media) => media.path))
        ? await this.line(
            turn.unopened?.includes('voice note') ? 'voice_note_unavailable' : 'customer_media_unavailable',
          )
        : (ctx.stopCheckLine ?? null);
    if (attachmentLine && !turn.body.trim())
      return this.offerLineAlone(
        file,
        party,
        turn,
        ctx,
        attachmentLine,
        this.nothing(file, party.personId, runId, calls, 'customer attachment could not be read', 'hold'),
      );

    // The call offer (rulings 250, 258, 259), only while call-first is switched on: an offer
    // standing on the conversation is read against this turn in code. A decline is recorded before
    // any lane runs, so Scoping scopes from photos on this very turn.
    const offerDeps = (await this.callOfferSwitch()).deps;
    const offerChannel = turn.channel === 'whatsapp' || turn.channel === 'sms';
    // A callback already owed is a commitment made; scoping takes it as the call route without waiting on an offer.
    if (offerDeps) this.routeScopingCall(file, party, turn, { explicitRequest: false, acceptedOffer: false });
    if (
      offerDeps &&
      callFirstConversation(file, party, turn) &&
      !route.exceptions.some((exception) => FIXED_LINE_ONLY.has(exception)) &&
      !file.callOffer &&
      asksForCall(turn.body)
    ) {
      if (await offerDeps.times.nowCanRing(this.now())) {
        const result = await this.offerLineAlone(
          file,
          party,
          turn,
          ctx,
          callOfferLine('call_offer', offerLineText()),
          this.nothing(file, party.personId, runId, calls, 'call requested before detailed scope'),
        );
        if (result.delivered)
          recordOffer(file, {
            at: this.now(),
            turnId: result.landedTurnId ?? null,
            nowOffered: true,
          });
        return result;
      }
    }
    const takenBackRead = (await this.takeBackWaitingCall(file, turn, client, calls, ctx, offerDeps)).read;
    const standingOffer =
      offerDeps && offerChannel && file.callOffer?.state === 'offered' ? file.callOffer : null;
    // A price request in place of an answer carries on in text; only the reply reader's no is a refusal.
    const pricedInstead = !!standingOffer && priceBeforeCall(file, turn);
    const offerAnswer: OfferAnswer | null = standingOffer
      ? pricedInstead
        ? { kind: 'declined', why: 'they asked for a price with the basic job and location supplied' }
        : offerAnswerOf(
            takenBackRead ??
              (await this.callReply(file, turn, client, calls, ctx, callOfferedAs(standingOffer))),
            turn.body,
          )
      : null;
    if (standingOffer && offerAnswer?.kind === 'declined')
      recordDeclined(standingOffer, this.now(), offerAnswer.why, turn.id, !pricedInstead);
    const offerTakesCall = !!offerAnswer && offerAnswer.kind !== 'declined';
    if (
      file.callOffer?.state === 'declined' &&
      (route.exceptions.includes('callback') || asksForCall(turn.body))
    )
      recordAskedAfterDecline(file.callOffer, this.now(), turn.id);

    // An offer this turn makes, recorded once the reply carrying it has gone.
    let pendingOffer: { nowOffered: boolean } | null = null;
    // Whether this turn held an item, so a question the reply puts off is held only where the turn put nothing on a person's card.
    let heldThisTurn = false;
    const requestsForException = (kind: HeldKind) =>
      requests.filter((request) => {
        switch (kind) {
          case 'money':
            return ['paying', 'after_quote', 'quote_request', 'chasing_quote', 'accepting_in_chat'].includes(
              request.intent,
            );
          case 'date_change':
            return request.intent === 'changing_booked_date';
          case 'callback':
            return request.intent === 'asking_for_call';
          case 'complaint':
          case 'refund':
          case 'trust_doubt':
          case 'anger':
          case 'stress':
            return request.intent === 'complaint_refund_trust';
          case 'regulated':
            return request.intent === 'regulated_work';
          default:
            return false;
        }
      });
    const holdFor = (kind: HeldKind, reason: string, opts: HoldOptions = {}) => {
      heldThisTurn = true;
      const related = opts.requestId ? [] : requestsForException(kind);
      const targets = related.length ? related : !opts.requestId && requests.length === 1 ? requests : [];
      if (!targets.length) return this.holdFor(file, kind, reason, { turn, ...opts });
      let first: HeldItem | null = null;
      for (const request of targets) {
        // Several requests are held under their own words; one keeps the raise site's words for it.
        const item = this.holdFor(file, kind, reason, {
          turn,
          ...opts,
          requestId: request.id,
          asked: targets.length > 1 ? request.words : (opts.asked ?? request.words),
        });
        first ??= item;
      }
      return first;
    };
    // A subject no lane answers this turn is its own held item: a third subject, one the registry
    // has no lane for, or a supplier's, a wrong number's or a sales pitch's part beside a customer subject.
    const holdRouted = (h: (typeof route.held)[number]) => {
      if (h.why === 'not_a_customer' || h.why === 'sales')
        this.holdFor(file, 'not_a_customer', `${NOT_A_CUSTOMER_CARD} ${h.asked}`, {
          turn,
          asked: h.asked,
          ownCard: NOT_A_CUSTOMER_CARD,
        });
      else {
        const request = requestOf(h);
        if (
          h.intent === 'change_of_details' &&
          (route.communication?.kind === 'call_only' || route.communication?.kind === 'calls_allowed') &&
          request &&
          route.asks[request.ordinal]?.preference === true
        ) {
          request.outcome = 'action';
          request.evidenceId = file.facts.findLast((f) => f.key === 'prefers_text')?.id ?? null;
          return;
        }
        holdFor(h.why, `${h.why}: ${h.intent}: ${h.asked}`, {
          requestId: request?.id,
          asked: h.asked,
          detail: h.intent,
        });
      }
    };
    // R12 reads an answer to the call offer as the job dropped for a call. It waits on the offer.
    const offerHeldR12 = route.held.filter((h) => h.why === 'not_routed' && offerTakesCall);
    for (const h of route.held) if (!offerHeldR12.includes(h)) holdRouted(h);
    const offerNotReached = () => {
      for (const h of offerHeldR12.splice(0)) holdRouted(h);
    };
    // A call asked for on a turn the offer may answer: kept here, and put on a person's list unless the offer's line answers it.
    let offerCallback: { match: string; speak: boolean } | null = null;

    // 2. Exceptions that Scoping does not scope: one fixed line, a hold, no composer.
    const fixedLines: FixedLine[] = [];
    const fixedLineKbIds: string[] = [];
    const exceptions: Exception[] = route.exceptions;
    let composerCalls = 0;
    let reply: string | null = null;
    let factIds: string[] = [];
    // Each sentence's own source, from the attempt that stands.
    let sources: SentenceSource[] = [];
    let citedKbIds: string[] = [];
    const specialists = ctx.specialists;
    let scoping: SpecialistReturn | null = null;
    /** The one job-list question is this turn's question, so the call offer waits. */
    let quotingQuestion: boolean;
    // Thanks owed for media that came in well before this turn: a line after the composed reply, never the composer's own words.
    let lateAck: ((apologised: boolean) => FixedLine) | null = null;
    // A question added after everything else as its own bubble: the same-address question in the line
    // the captain chose (rulings 224, 225), or the call offer.
    // Assigned inside `runScoping`, which the compiler's narrowing does not follow.
    let askLine = null as FixedLine | null;
    // The business's own line after the composed reply, in its reviewed words: the gas line when the same
    // message also asked for work we do, or the complaint, refund or trust line when it also asked for new work.
    let afterLine: FixedLine | null = null;
    let fixedLineOnly = false;
    let priceStatus: FixedLine | null = null;
    const withLateAck = (text: string) => {
      const { body, signedOff } = splitTrailingSignOff(text);
      const joined = [
        body,
        ...appendedLines({
          after: afterLine,
          lateAck: lateAck?.(opensWithWaitAck(body)) ?? null,
          ask: askLine,
        }).map((l) => l.text),
        attachmentLine?.text,
        priceStatus && !body.includes(priceStatus.text) ? priceStatus.text : null,
      ]
        .filter(Boolean)
        .join('\n\n');
      const checked = joined.includes(UNSURE_STOP_QUESTION) ? reserveStopQuestion(joined) : joined;
      return signedOff && !afterLine && !askLine && !attachmentLine
        ? `${checked}\n${SIGN_OFF_LINES}`
        : checked;
    };
    const sentLines = (own: string | null) => [
      ...fixedLines,
      ...(priceStatus && !fixedLines.includes(priceStatus) ? [priceStatus] : []),
      ...(attachmentLine ? [attachmentLine] : []),
      ...(afterLine ? [afterLine] : []),
      ...(lateAck ? [lateAck(own !== null && opensWithWaitAck(own))] : []),
      ...(askLine && !fixedLineOnly ? [askLine] : []),
    ];
    // The business's signed words in what goes out, which the renderer leaves as written (ruling 205).
    const signedWords = (own: string | null): string[] => [
      ...sentLines(own).map((l) => l.text),
      ...signedWordsOf({ specialists }),
    ];
    let composed: string | null = null;
    // Whether the reply is late for this turn, so it opens by acknowledging the wait (ruling 241).
    let late: LateReply | null = null;
    // Whether the composer may answer with nothing: some of the thread is held for a person.
    let held = false;
    // The composer's first reply came back empty over something still its to say and was sent back once: the turn's one retry is spent.
    let sentBackEmpty = false;
    // The brief named a lane's note as still the composer's to say, so the said-again check does not take it out.
    let noteOwed = false;
    const words = (text: string): string => withLeadLine(null, text, late);

    // A person told, once a conversation, that the customer asked about gas or other regulated
    // work (rulings 240, 254): a notification beside the answer, never a hold.
    const tellRegulated = (match: string, lineSent: boolean) =>
      this.tellOfRegulatedWork(file, turn, match, lineSent);
    // A fixed-line reply, whoever raised it: one line in the business's words as signed and no
    // composer on this turn. A complaint, a refund or a trust doubt holds its item. Gas holds
    // nothing (ruling 254): the gas line goes and the conversation carries on. Asbestos holds its
    // item, which stops nothing. A regulated turn that is neither, or names both, has no line: its
    // item is held with why, a person is told, and the turn sends nothing.
    const fixedLineHold = async (reason: HoldException, match: string): Promise<string | null> => {
      const noLine = regulatedWithoutLine(reason, turn.body);
      const kind = reason === 'regulated' ? regulatedLineFor(turn.body) : FIXED_LINE_FOR[reason];
      if (reason === 'regulated')
        noteNet(
          file,
          turn,
          route,
          'R1',
          noLine || !kind
            ? `regulated work that is neither gas alone nor asbestos alone ("${match}"): nothing sent, the item held for a person, a person told; the conversation carries on`
            : kind === 'gas'
              ? `gas alone ("${match}"): the gas line, a person told, nothing held; the desk keeps answering`
              : `${kind} alone ("${match}"): the ${kind} line, the item held for a person, a person told; the conversation carries on`,
        );
      if (noLine || !kind) {
        holdFor(reason, `${reason}: ${match}; ${noLine ?? 'no line is approved for it'}`, { asked: match });
        if (reason === 'regulated') await tellRegulated(match, false);
        return noLine ?? 'nothing sent: no line is approved for it';
      }
      const line = await this.line(kind);
      fixedLines.push(line);
      if (line.kbId) fixedLineKbIds.push(line.kbId);
      reply = line.text;
      if (kind === 'gas') {
        await tellRegulated(match, true);
        return null;
      }
      holdFor(reason, `${reason}: ${match}`, { asked: match });
      if (reason === 'regulated') {
        await tellRegulated(match, true);
        return null;
      }
      // Gas beside a graver reason: that reason's line and item stand, and the gas is still
      // answered with its own line after it and a person told (ruling 254).
      if (exceptions.includes('regulated')) {
        const gasMatch = matchFor(route, 'regulated', turn.body);
        if (regulatedWithoutLine('regulated', turn.body)) {
          await tellRegulated(gasMatch, false);
          return null;
        }
        const gas = await this.line(regulatedLineFor(turn.body)!);
        fixedLines.push(gas);
        if (gas.kbId) fixedLineKbIds.push(gas.kbId);
        // One sign-off, the gas line's: the first line's own is left to it.
        const first = { ...line, text: writtenWords(line.text) };
        fixedLines[fixedLines.indexOf(line)] = first;
        reply = `${first.text}\n\n${gas.text}`;
        await tellRegulated(gasMatch, true);
      }
      return null;
    };
    // The complaint, refund or trust line goes once for its item (ruling 247). Raised again while
    // that item is open, the item stands for the new words too, no second line goes and no second
    // item is raised.
    const standingLine = (e: HoldException): HeldItem | undefined =>
      (COMPLAINT_FAMILY as ReadonlySet<HoldException>).has(e)
        ? file.held.find((i) => i.exception === e)
        : undefined;
    const againThisTurn = new Set<string>();
    const raisedAgain = (item: HeldItem, said: string | null) => {
      if (againThisTurn.has(item.id)) return;
      againThisTurn.add(item.id);
      heldThisTurn = true;
      for (const request of item.exception ? requestsForException(item.exception) : []) {
        request.outcome = 'human';
        request.evidenceId = item.id;
      }
      if (said) askedAgain(file, item.id, askedPart(turn.body, said, said));
      noteOnItem(file, item.id, {
        note: `${RAISED_AGAIN} on ${turn.at}: the line has already gone, so it was not sent again`,
      });
    };
    const fixedRaised = exceptions.filter((e) => FIXED_LINE_ONLY.has(e));
    const standingRaised = fixedRaised.flatMap((e) => standingLine(e) ?? []);
    // Gravest first: a fixed-line-only exception on the turn with no item open takes the turn off
    // the composer, unless the rest is answered beside the line.
    const fixedOnlyException = gravestFixedLine(fixedRaised.filter((e) => !standingLine(e)));
    for (const standing of standingRaised) {
      const otherAsks = route.asks.filter((a) => a.intent !== 'complaint_refund_trust');
      raisedAgain(
        standing,
        route.asks.find((a) => a.intent === 'complaint_refund_trust')?.asked ??
          (otherAsks.length || fixedOnlyException ? null : turn.body),
      );
    }
    // Scoping also reads the first reply to its optional timeframe question, even if the job is already ready.
    const scopingRan =
      gasSafety ||
      route.subjects.includes('scoping') ||
      (!!this.deps.quoting &&
        (!!file.job.type ||
          route.intent === 'quote_request' ||
          route.asks.some((ask) => ask.intent === 'quote_request')) &&
        !file.job.quoteRef &&
        ['first_contact', 'scoping', 'ready'].includes(file.stage)) ||
      (['scoping', 'ready'].includes(file.stage) && pendingAsks(file, turn).includes('timeframe'));
    const runScoping = async (): Promise<SpecialistReturn> => {
      const s = await scope(
        file,
        turn,
        party,
        client,
        { kb: this.deps.kb, ...this.deps.scoping, now: this.now },
        // No Service lane answers a question about the business yet, so Scoping reads the reviewed rows.
        {
          knowledgeBase: true,
          ...(this.deps.evidenceFirstAsks ? { evidenceFirst: true } : {}),
          neutralOpening:
            !gasSafety && !route.fallback && !file.intent && !file.job.type && !turn.media.length,
        },
      );
      calls.push(...s.calls);
      specialists.push(s);
      if (s.error) this.log(`scoping: ${s.error}`);
      // The same-address confirmation goes in the line the captain chose, after the reply, never the composer's (rulings 224, 225).
      if (s.proposal.nextQuestion?.subject === 'same_address') {
        s.proposal.nextQuestion = null;
        // The line never shares a reply with a photo ask, so a yes to it can only mean the address.
        s.proposal.mentionPhotos = false;
        askLine = { kind: 'same_address', text: SAME_ADDRESS_LINE, kbId: null };
      }
      // No photo is asked for ahead of a call offer still to come or standing unanswered: the
      // offer's own "or photos" is that ask (ruling 250). Declined, they are scoped from photos.
      if (
        offerDeps &&
        photosWaitForOffer(file, party, turn) &&
        (file.callOffer?.state === 'offered' || (await offerDeps.times.nowCanRing(this.now())))
      ) {
        s.proposal.mentionPhotos = false;
        if (s.proposal.nextQuestion?.subject === 'media') s.proposal.nextQuestion = null;
      } else if (
        offerAnswer?.kind === 'declined' &&
        !mediaReceived(file) &&
        !mediaDeclined(file) &&
        !everAsked(file, 'media')
      ) {
        s.proposal.mentionPhotos = true;
        if (s.proposal.nextQuestion?.subject === 'media') s.proposal.nextQuestion = null;
      }
      return s;
    };
    // describe_media is called on the turn at any stage, including when Scoping itself does not
    // run: the composer writes its one light detail from the description, so it has to exist first.
    if (turn.media.length && !scopingRan)
      calls.push(...(await describeOnTurn(file, turn, party, { ...this.deps.scoping, now: this.now })).calls);
    // Gas beside work we do does not stop that work (ruling 254, "Fixed line, carry on"): Scoping
    // reads the turn first, and the work it finds is scoped with the gas line after the reply.
    const gasNothingGraver =
      (gasSafety || fixedOnlyException === 'regulated') &&
      !regulatedWithoutLine('regulated', turn.body) &&
      exceptions.every((e) => e === 'regulated' || !FIXED_LINE_ONLY.has(e));
    if (gasNothingGraver && scopingRan) scoping = await runScoping();
    const standingBeside =
      gasNothingGraver &&
      !!workBesideRegulated(
        regulatedMatch(turn.body) ?? matchFor(route, 'regulated', turn.body),
        file.job.type,
      );
    const askedForCall = asksForCall(turn.body);
    const otherRaised = [
      ...exceptions.filter((e) => e !== 'regulated'),
      ...(askedForCall && !exceptions.includes('callback') ? ['a call asked for'] : []),
    ];
    const workBeside =
      gasBesideWork(scoping, turn.body) ??
      (standingBeside
        ? {
            match: matchFor(route, 'regulated', turn.body),
            rest: file.job.type ?? 'the work already on this thread',
          }
        : null);
    const regulatedRest =
      workBeside ??
      (gasNothingGraver && otherRaised.length
        ? { match: matchFor(route, 'regulated', turn.body), rest: otherRaised.join(', ') }
        : null);
    // A complaint, a refund request or a trust doubt beside new work in the same message (ruling
    // 139, "Carry on quoting"): only where the router read a quote request as its own subject
    // beside the complaint does Scoping read the turn first, and only a job it records from this
    // very turn is new work.
    const complaintBeside =
      fixedOnlyException !== null &&
      COMPLAINT_FAMILY.has(fixedOnlyException) &&
      !exceptions.includes('regulated') &&
      scopingRan &&
      (fixedOnlyException === 'trust_doubt' ||
        route.asks.some((a) => a.intent === 'complaint_refund_trust')) &&
      route.asks.some((a) => a.intent === 'quote_request');
    if (complaintBeside && !scoping) scoping = await runScoping();
    const newWork = complaintBeside ? newWorkOnTurn(file, turn) : null;
    fixedLineOnly = !!fixedOnlyException && !regulatedRest && !newWork;
    if (fixedLineOnly) offerNotReached();
    if (fixedOnlyException && fixedLineOnly) {
      const noLine = await fixedLineHold(fixedOnlyException, matchFor(route, fixedOnlyException, turn.body));
      if (noLine) return this.nothing(file, party.personId, runId, calls, noLine, 'hold');
      // A question in the same message that another lane would have answered is not lost to the line: it is held on its own.
      this.holdUnbuiltLanes(file, turn, route, holdFor, (a) => ANSWERED_BESIDE_BENS_LINE.has(a.intent));
    } else {
      // 3. Gather: Scoping, where routed.
      if (scopingRan && !scoping) scoping = await runScoping();
      if (
        file.job.quoteRef &&
        scoping &&
        pricedScope !== JSON.stringify([file.job.type, recordedScope(file)?.assessment.lines])
      ) {
        scopeHoldId = (await this.deps.holdScopeAmendment?.(file, turn)) ?? null;
        if (!scopeHoldId) await this.deps.reviewScopeChange?.(file, turn);
        file.scopeReviewTurnId = turn.id;
        supersedePricedScopeRequests(file, turn);
        for (const request of requests.filter((q) => q.outcome === 'unresolved')) {
          if (scopeHoldId) {
            request.outcome = 'human';
            request.evidenceId = scopeHoldId;
            continue;
          }
          holdFor('no_source', 'scope_changed: changed scope needs review against the existing quote', {
            asked: request.words,
            requestId: request.id,
            detail: 'the current scope and quote version',
          });
        }
        return this.nothing(file, party.personId, runId, calls, 'changed scope awaits review', 'hold');
      }
      // A first-turn price request can name the job Scoping has just confirmed, even before
      // the postcode and remaining scope details arrive.
      if (
        exceptions.includes('money') &&
        !!file.job.type &&
        !file.job.quoteRef &&
        !moneyIsTermsOrHaggle(turn.body) &&
        !asksAboutInvoice(turn.body)
      ) {
        route.moneyBeforeQuote = true;
      }
      // Scoping's holds, in the one vocabulary a fixed line answers. One a lane raises again while
      // its item is open is that item's, and carries no second line (ruling 247).
      const raisedHolds = specialists.flatMap((s) =>
        s.proposal.holds.map((hold) => ({ ...hold, specialist: s.specialist })),
      );
      const laneHolds = raisedHolds.flatMap((h) =>
        isHoldException(h.reason) &&
        !(regulatedRest && h.reason === 'regulated') &&
        !(newWork && h.reason === fixedOnlyException)
          ? [{ reason: h.reason, match: h.match, specialist: h.specialist }]
          : [],
      );
      const holds = laneHolds.filter((h) => {
        const item = standingLine(h.reason);
        if (item) raisedAgain(item, null);
        return !item;
      });
      const gravest = holds.find((h) => h.reason === gravestFixedLine(holds.map((x) => x.reason)));
      // A specialist's gas hold beside anything else raised or held answers the rest too, the gas line after the reply.
      const otherHeld = [
        ...otherRaised,
        ...holds.filter((h) => h.reason !== 'regulated').map((h) => h.reason),
      ];
      const gasRest =
        regulatedRest ??
        (gravest?.reason === 'regulated' && !regulatedWithoutLine('regulated', turn.body) && otherHeld.length
          ? { match: gravest.match, rest: otherHeld.join(', ') }
          : null);
      const fixedOnly = gasRest && gravest?.reason === 'regulated' ? undefined : gravest;
      if (fixedOnly) {
        offerNotReached();
        fixedLineOnly = true;
        const noLine = await fixedLineHold(fixedOnly.reason, fixedOnly.match);
        if (noLine) return this.nothing(file, party.personId, runId, calls, noLine, 'hold');
      } else {
        // Gas beside work we do: the gas line goes after the reply and a person is told, nothing held (rulings 240, 254).
        if (gasRest) {
          noteNet(
            file,
            turn,
            route,
            'R1',
            `gas beside the rest of the turn (${gasRest.rest}): the gas line after the reply, the rest answered as ever, a person told, nothing held`,
          );
          afterLine = await this.line(regulatedLineFor(turn.body)!);
          if (afterLine.kbId) fixedLineKbIds.push(afterLine.kbId);
          await tellRegulated(gasRest.match, true);
        }
        // A complaint, a refund request or a trust doubt beside new work: the business's own line
        // goes after the reply to the rest, and only that item waits (rulings 21, 89, 139, 247).
        if (newWork && fixedOnlyException) {
          afterLine = await this.line(FIXED_LINE_FOR[fixedOnlyException]!);
          if (afterLine.kbId) fixedLineKbIds.push(afterLine.kbId);
          const otherAsks = route.asks
            .filter((a) => a.intent !== 'complaint_refund_trust')
            .map((a) => a.asked)
            .filter((a): a is string => !!a);
          const said =
            route.asks.find((a) => a.intent === 'complaint_refund_trust')?.asked ??
            (otherAsks.length ? partFor(turn.body, (p) => !otherAsks.some((q) => partHeldBy(p, q))) : null) ??
            matchFor(route, fixedOnlyException, turn.body);
          holdFor(fixedOnlyException, complaintWithNewWorkReason(fixedOnlyException, said, newWork), {
            asked: askedPart(turn.body, said, said),
          });
        }
        // Every exception the turn raised is its own held item; one whose reason has a fixed line carries it, the rest are left unsaid.
        const lineFor = async (reason: HoldException) => {
          const kind = FIXED_LINE_FOR[reason];
          if (kind) fixedLines.push(await this.line(kind));
        };
        // A hold names the part of the turn it stands for, never the whole turn: on a two-part turn
        // the composer and the held-part guard can then tell the held part from the part still answered.
        const askedOf = (e: HoldException, m: string): string =>
          e === 'money'
            ? (moneyPart(turn.body) ?? askedPart(turn.body, m))
            : e === 'date_change'
              ? askedPart(turn.body, dateChangeMatch(turn.body), m)
              : e === 'callback'
                ? askedPart(turn.body, (part) => asksForCall(part), m)
                : askedPart(turn.body, m);
        let callbackDone = false;
        const callbackAsked = async (match: string, speak = true) => {
          if (callbackDone) return;
          callbackDone = true;
          const open = file.held.find((i) => i.exception === 'callback');
          if (open) {
            heldThisTurn = true;
            for (const request of requestsForException('callback')) {
              request.outcome = 'human';
              request.evidenceId = open.id;
            }
            noteOnItem(file, open.id, { note: `they asked for a call again on ${turn.at}` });
            return;
          }
          if (speak) await lineFor('callback');
          holdFor('callback', `callback: ${match}`, { asked: match });
        };
        for (const e of exceptions.filter((x) => ANSWER_THE_REST.has(x) || x === 'date_change')) {
          const m = matchFor(route, e, turn.body);
          // A yes to the call offer is the offer's to act on below, and a call back on a person's list only if the offer says nothing.
          if (e === 'callback' && offerTakesCall) {
            offerCallback ??= { match: askedOf(e, m), speak: true };
            continue;
          }
          if (e === 'callback') {
            await callbackAsked(askedOf(e, m));
            continue;
          }
          // R2 before any quote: price words about the job hold nothing (ruling 164); the price comes with the quote.
          if (e === 'money' && route.moneyBeforeQuote) continue;
          // Anger or stress already open on this file (ruling 238; R13): the open item stands for
          // the new words too, and no second item is raised for one temper.
          const openSentiment = SENTIMENT_HOLDS.has(e) ? file.held.find((i) => i.exception === e) : undefined;
          if (openSentiment) {
            heldThisTurn = true;
            for (const request of requestsForException(e)) {
              request.outcome = 'human';
              request.evidenceId = openSentiment.id;
            }
            askedAgain(file, openSentiment.id, askedOf(e, m));
            noteOnItem(file, openSentiment.id, { note: `${e} again on ${turn.at}` });
            continue;
          }
          await lineFor(e);
          holdFor(e, `${e}: ${m}`, { asked: askedOf(e, m) });
        }
        for (const h of holds.filter((x) => ANSWER_THE_REST.has(x.reason))) {
          await lineFor(h.reason);
          const related = requestsForException(h.reason);
          const origin = related.length
            ? related
            : requests.filter((request) => lanesFor(request.intent, file.stage).includes(h.specialist));
          for (const request of origin.length ? origin : [null]) {
            // The request carries identity; the lane's own match is the held part's words.
            holdFor(h.reason, `${h.reason}: ${h.match}`, {
              requestId: request?.id,
              asked: h.match.trim() ? h.match : (request?.words ?? h.match),
              detail: h.reason === 'no_source' ? h.match : null,
            });
          }
        }
        // The belt under the router's callback exception: words that ask us to ring them put the
        // reminder on a person's list at once even where the reading missed it. The belt raises the
        // reminder only and never the callback line: one thing, one place.
        if (!callbackDone && askedForCall && offerTakesCall)
          offerCallback ??= { match: turn.body.trim().slice(0, 200), speak: false };
        else if (!callbackDone && askedForCall) {
          noteNet(
            file,
            turn,
            route,
            'belt',
            `a call asked for that the router did not read as a callback ("${turn.body.trim().slice(0, 60)}"): the reminder on a person's list, no line`,
          );
          await callbackAsked(turn.body.trim().slice(0, 200), false);
        }
        // Quoting, once a drafter is handed in: a scoped job is drafted here, before the stage moves to ready.
        // A human-touch invitation never delays a scoped quote or its visible failure hold.
        quotingQuestion = await this.gatherQuoting(
          file,
          turn,
          party,
          route,
          client,
          ctx,
          calls,
          specialists,
          scoping,
          holdFor,
        );
        // A subject routed to a lane that is not built is held for a person, unless an item this turn already stands for the same words.
        // A quote request waiting on the Quoting lane is held the same, and is no reason to withhold the call offer (ruling 258).
        const waitsForQuoting = (a: Route['asks'][number]) =>
          a.intent === 'quote_request' && lanesFor(a.intent, file.stage).includes('quoting');
        if (this.holdUnbuiltLanes(file, turn, route, holdFor, (a) => !waitsForQuoting(a)))
          heldThisTurn = true;
        const heldBesideQuoting = heldThisTurn;
        if (this.holdUnbuiltLanes(file, turn, route, holdFor, waitsForQuoting)) heldThisTurn = true;
        fixedLines.push(
          ...(await channelFixedLines(
            file,
            party,
            turn,
            this.deps.fixedLines ?? noFixedLineSource,
            this.now(),
          )),
        );
        // Pauses, promises and a not-ready customer get an acknowledgement and no question.
        if (
          scoping &&
          (route.turnKind === 'short_pause' ||
            route.turnKind === 'promise_of_more' ||
            route.turnKind === 'not_ready')
        ) {
          scoping.proposal.nextQuestion = null;
          scoping.proposal.mentionPhotos = false;
          if (askLine?.kind === 'same_address') askLine = null;
        }
        // Media that came in well before this turn is thanked for as late, after the reply to what
        // the customer has just said. Media a message has already followed is not thanked for at all.
        const owed = scoping?.proposal.thankForMedia ? mediaThanksOf(file, turn, this.now()) : 'on_time';
        late = lateReplyOf(turn, this.now());
        if (scoping && owed !== 'on_time') {
          scoping.proposal.thankForMedia = false;
          if (owed !== 'followed' && !afterLine) {
            const at = this.now();
            lateAck = (apologised) => lateMediaAckLine(owed.media, owed.at, at, apologised);
          }
        }
        // Act on a standing offer, or offer after basic what/where before detailed scope delays it.
        if (offerDeps) {
          // An unbounded pricing assessment is a reason to speak to Ben, not to delay his
          // early call offer. Other held subjects and fixed safety lines retain their priority.
          const scopeOnlyHold =
            scoping?.proposal.holds.length &&
            scoping.proposal.holds.every(
              (hold) => hold.reason === 'no_source' && hold.match.startsWith('Scoping needs Ben:'),
            ) &&
            !route.held.length &&
            !exceptions.length;
          const offered = await this.callOfferTurn(file, turn, party, offerDeps, {
            answer: offerTakesCall ? offerAnswer : null,
            scoping,
            turnKind: route.turnKind,
            stillListing: route.continuity === 'further_job',
            // The same-address question waits for the offer; everything else the reply already carries leaves the offer to a later turn.
            busy:
              quotingQuestion ||
              (heldBesideQuoting && !scopeOnlyHold) ||
              fixedLines.some((line) => line.kind !== 'move_to_whatsapp') ||
              !!afterLine ||
              !!lateAck ||
              (!!askLine && askLine.kind !== 'same_address') ||
              exceptions.length > 0,
          });
          if (offered.line) {
            // The early call is this turn's invitation. WhatsApp can open through the approved
            // post-call template, so its separate SMS invitation waits rather than deferring Ben.
            for (let index = fixedLines.length - 1; index >= 0; index--)
              if (fixedLines[index]!.kind === 'move_to_whatsapp') fixedLines.splice(index, 1);
            // The offer's line is this turn's one question or news: the same-address question is asked on a later turn, and the reply around the offer only acknowledges.
            askLine = offered.line;
            pendingOffer = offered.pending;
            if (offered.line.kind !== 'call_offer') ctx.offerAnswerLine = offered.line;
            if (scoping) {
              scoping.proposal.nextQuestion = null;
              scoping.proposal.mentionPhotos = false;
            }
          }
          if (offered.note) this.log(`call offer: ${offered.note}`);
          if (offered.line && offerTakesCall) {
            if (offerHeldR12.length)
              noteNet(
                file,
                turn,
                route,
                'belt',
                `the job half R12 held is the call offer's answer (${offerAnswer!.kind}): nothing left for a person`,
              );
            if (offerCallback)
              noteNet(
                file,
                turn,
                route,
                'belt',
                `the callback is an answer to the call offer (${offerAnswer!.kind}): the offer acts on it, nothing left for a person`,
              );
            offerHeldR12.length = 0;
            offerCallback = null;
          }
        }
        offerNotReached();
        if (offerCallback) {
          const cb: { match: string; speak: boolean } = offerCallback;
          await callbackAsked(cb.match, cb.speak);
        }
        // A price request with established facts cannot end as an acknowledgement. A draft
        // already queued its review/offer through the price writer; otherwise Ben owns the
        // blocker. These status words are code's, so a failed/empty composer cannot suppress them.
        const priceRequest =
          !ASKS_NOTHING.has(route.turnKind) &&
          ((!!this.deps.quoting &&
            (route.intent === 'quote_request' || route.asks.some((ask) => ask.intent === 'quote_request'))) ||
            /\b(?:price|quote|quotation|estimate|how much)\b/i.test(turn.body));
        const draftReady = specialists.some((s) =>
          s.notes?.some((note) => note.kind === 'quote_unpriced' && note.drafted),
        );
        const scopeBlocked = recordedScope(file)?.assessment.decision === 'needs_ben';
        const priceBlocked =
          priceRequest &&
          !file.job.quoteRef &&
          !!file.job.type &&
          (!!file.job.location || scopeBlocked) &&
          !quotingQuestion &&
          recordedScope(file)?.assessment.decision !== 'ask_one_question' &&
          (!scoping?.proposal.nextQuestion || scopeBlocked || scopedReady(file)) &&
          (!askLine || isCallOfferLine(askLine));
        if (priceBlocked) {
          const blockers = specialists.flatMap((s) => s.proposal.holds.map((h) => h.match));
          const item = holdFor(
            'no_source',
            `quote_needs_review: ${blockers.join('; ') || 'No draft was produced from the recorded scope'}`,
            {
              ownCard: 'quote_needs_review:',
              asked: turn.body,
              detail: 'Ben’s review of the price request and recorded scope',
            },
          );
          if (item) {
            await this.deps.recordPriceReview?.(file, item);
            heldThisTurn = true;
            priceStatus = {
              kind: 'quote_progress',
              text: 'We need a quick check before we can price this.',
              kbId: null,
            };
          }
        } else if (draftReady) {
          for (const item of file.held.filter((held) => held.reason.startsWith('quote_needs_review:')))
            releaseItem(
              file,
              item.id,
              item.approver,
              'the requested draft quote has been produced and its review queued',
              this.fileDeps(),
            );
          priceStatus = {
            kind: 'quote_progress',
            text: "We've put your quote together. It'll come over once it's been checked.",
            kbId: null,
          };
        }
        ctx.priceStatus = priceStatus;
        // 4. Compose, once; the guards, a repeat and the ceiling send it back once between them (step 5).
        // Where part of the thread is held for a person the composer says nothing of it, and a turn
        // with nothing else to answer gets no reply at all.
        held = heldThisTurn || conversationItems(file).length > 0;
        const input: ComposeInput = {
          file,
          party,
          turn,
          route,
          specialists,
          fixedLines,
          lateAck: lateAck?.(!!late) ?? null,
          after: afterLine,
          ask: askLine,
          held,
          now: this.now(),
          late,
        };
        noteOwed = held && owesANote(input);
        // Beside gas, a turn whose every other part is held with no line leaves the composer nothing to say: the gas line goes alone (ruling 254).
        if (
          priceStatus &&
          route.asks.every((ask) => ['quote_request', 'asking_for_call'].includes(ask.intent))
        ) {
          fixedLines.push(priceStatus);
          if (afterLine) fixedLines.push(afterLine);
          if (askLine) fixedLines.push(askLine);
          afterLine = null;
          askLine = null;
          if (scoping) {
            scoping.proposal.nextQuestion = null;
            scoping.proposal.mentionPhotos = false;
          }
          fixedLineOnly = true;
          reply = fixedLines.map((line) => line.text).join('\n\n');
        } else if (
          gasRest &&
          !workBeside &&
          afterLine &&
          !route.moneyBeforeQuote &&
          !owedWords({ ...input, after: null })
        ) {
          noteNet(
            file,
            turn,
            route,
            'R1',
            `gas beside only what is held (${gasRest.rest}): the gas line alone, the rest held, a person told`,
          );
          fixedLineOnly = true;
          reply = (afterLine as FixedLine).text;
        } else {
          const attempt = async (given: ComposeInput): Promise<Composed> => {
            const res = await compose(given, client);
            calls.push(res.record);
            composerCalls++;
            // Where R2 left the price words to the quote the turn is answered, so an empty reply is a failure for a person, never a meant silence.
            if (res.output?.reply === '' && route.moneyBeforeQuote)
              Object.assign(res, {
                output: null,
                error:
                  'the composer wrote an empty reply on a turn whose price words R2 left to the quote (ruling 164)',
              });
            return res;
          };
          // The business's line beside the rest still goes when every other part is held and the
          // composer has nothing to say: the line alone is the reply, never lost to that silence (ruling 247).
          const lineAloneOn = (res: Composed) =>
            !!newWork && !!afterLine && !askLine && emptyOverFixedLine(res);
          let first = await attempt(input);
          // An empty reply the desk did not foresee goes back once with what is still the composer's
          // to say named. It is the turn's one retry, so the guards below do not send the reply back again.
          const back = lineAloneOn(first) ? null : emptySentBack(first, input);
          if (back) {
            this.log(
              `composer: an empty reply sent back once (${
                first.error ??
                `nothing holds ${openQuestions(input)
                  .map((q) => `"${q.slice(0, 60)}"`)
                  .join(', ')}`
              })`,
            );
            sentBackEmpty = true;
            first = await attempt({ ...input, failures: [back] });
          }
          const lineAlone = lineAloneOn(first);
          if (!lineAlone && first.output?.reply === '') {
            // Empty twice over a question nothing holds: the composer had nothing it may say to it, so
            // the question is a person's, held under its own words. The silence is then the hold's,
            // with a card naming what was asked, never a turn that vanished with nobody told.
            const unanswered = sentBackEmpty ? openQuestions(input) : [];
            for (const q of unanswered) {
              noteNet(
                file,
                turn,
                route,
                'belt',
                `a question nothing held that the composer answered with nothing, twice ("${q.slice(0, 60)}"): held as no_source, nothing sent`,
              );
              holdFor(
                'no_source',
                `no_source: no lane held it and the composer had nothing it may say to it: ${q.slice(0, 80)}`,
                { asked: q, detail: q },
              );
            }
            if (unanswered.length) held = true;
            if (attachmentLine)
              return this.offerLineAlone(
                file,
                party,
                turn,
                ctx,
                attachmentLine,
                this.silentOnHold(
                  file,
                  party.personId,
                  runId,
                  calls,
                  composerCalls,
                  summarise(route, specialists),
                  held,
                ),
              );
            return this.silentOnHold(
              file,
              party.personId,
              runId,
              calls,
              composerCalls,
              summarise(route, specialists),
              held,
            );
          }
          if (lineAlone) {
            fixedLines.push(afterLine!);
            afterLine = null;
            fixedLineOnly = true;
            reply = fixedLines.map((l) => l.text).join('\n\n');
          } else if (first.output) {
            composed = first.output.reply;
            reply = withLateAck(composed);
            factIds = first.output.factIds;
            citedKbIds = first.output.kbIds;
            sources = first.output.sources;
            // A question the draft puts off ("I'll check and come back to you on that") reaches a
            // person: the draft's words are the only record of the question, so it holds here, unless
            // this turn already raised or noted a hold. The words themselves never go.
            const deferred = !heldThisTurn ? deferralOf(composed, turn.body) : null;
            if (deferred) {
              noteNet(
                file,
                turn,
                route,
                'R6',
                `the composer wrote "${deferred.words}": refused, the part held as no_source (${deferred.part.slice(0, 60)})`,
              );
              holdFor(
                'no_source',
                `no_source: the draft said "${deferred.words}" and no lane read the question: ${deferred.part.slice(0, 80)}`,
                { asked: deferred.part, detail: deferred.words },
              );
              held = true;
            }
          } else {
            this.log(`composer: ${first.refused ? 'refused' : first.error}`);
            return this.heldSilently(
              file,
              party.personId,
              turn,
              ctx,
              calls,
              `composer ${first.refused ? 'declined' : 'failed'}: ${first.error}${sentBackEmpty && emptyOverOwed(first) ? ', again after it was sent back once' : ''}`,
              'composer_failed',
              composerCalls,
              undefined,
              summarise(route, specialists),
            );
          }
        }
      }
    }

    if (fixedLineOnly && attachmentLine) {
      for (const line of fixedLines) line.text = writtenWords(line.text);
      reply = `${writtenWords(reply!)}\n\n${attachmentLine.text}`;
      if (reply.includes(UNSURE_STOP_QUESTION)) reply = reserveStopQuestion(reply);
    }

    const summary = summarise(route, specialists);
    // 5. Guards, the repeat check and the length, with one retry to the composer.
    const proposal = attachmentLine?.text === UNSURE_STOP_QUESTION ? null : scopingProposal(specialists);
    const proposedSubject = proposal?.nextQuestion?.subject ?? null;
    const proposedUnknowns = proposal?.nextQuestion?.subject === 'job' ? proposal.nextQuestion.unknowns : [];
    const lookedUp = specialists.flatMap((s) => s.factIds);
    const choice = chooseChannel(party, turn, this.now());
    const windowShut = choice.ok && windowOf(party, choice.channel, this.now()).state === 'shut';
    const quietKinds = ['acknowledgement', 'short_pause', 'promise_of_more', 'not_ready'];
    const answeredLanes = specialists.filter(
      (sp) =>
        route.subjects.includes(sp.specialist) && ((sp.notes?.length ?? 0) > 0 || !!sp.proposal.nextQuestion),
    ).length;
    // Which of ruling 160's budgets the reply is held to: an acknowledgement where the turn asked
    // nothing and nothing is to be asked back; three bubbles only where two lanes both answered;
    // otherwise one answer or one question. A fixed-line-only reply has no budget.
    const shape: ReplyShape | null =
      fixedLineOnly || windowShut
        ? null
        : quietKinds.includes(route.turnKind) && answeredLanes === 0 && !fixedLines.length
          ? 'acknowledgement'
          : answeredLanes >= 2
            ? 'two_things'
            : 'one_thing';
    const guardAttempt = async (
      text: string,
      ids: string[],
      cited: string[],
      own: string | null,
      perSentence: readonly SentenceSource[] = [],
    ): Promise<{ guards: GuardOutcome; kbIds: string[] }> => {
      const merged = Array.from(new Set([...fixedLineKbIds, ...cited]));
      const kbRows = await this.kbRows(merged, fixedLines);
      return {
        guards: runGuards({
          file,
          party,
          turn,
          reply: words(text),
          factIds: Array.from(new Set(ids)),
          kbIds: merged,
          kbRows,
          fixedLines: sentLines(own),
          lookedUp,
          proposedSubject,
          proposedUnknowns,
          liveQuoteRefs,
          composed: own,
          shape: own === null ? null : shape,
          sources: own === null ? null : [...perSentence],
        }),
        kbIds: merged,
      };
    };
    // One thing at a time is checked with the guards, so the one retry covers it too; so is a
    // composed reply that thanks for media the late line already thanks for, and one that offers a
    // call: the offer is the desk's own fixed line, made once and at its moment (rulings 250, 258),
    // never the composer's words. A call the customer asks for in this turn may be answered.
    const quietTurn =
      route.turnKind === 'promise_of_more' ||
      route.turnKind === 'not_ready' ||
      route.turnKind === 'short_pause';
    const quietWhy =
      route.turnKind === 'not_ready'
        ? 'said they are not ready yet'
        : route.turnKind === 'short_pause'
          ? 'asked for a moment and will be straight back'
          : 'promised to send more';
    const noCallOffer =
      exceptions.includes('callback') || asksForCall(turn.body)
        ? null
        : party.prefersText
          ? 'they prefer text'
          : party.alreadyRung
            ? 'they have already rung us'
            : 'a call is offered only by the desk’s own line, once the job is described';
    const withOneThing = (g: GuardOutcome, text: string): GuardOutcome => {
      const failures = [...g.failures];
      const own = sentLines(text).reduce((t, f) => t.split(f.text).join(' '), text);
      const n = scopingQuestionCount(attachmentLine ? text.split(attachmentLine.text).join(' ') : text);
      if (quietTurn && n > 0)
        failures.push(
          `an acknowledgement only, no question: they have ${quietWhy}, so ask them nothing and use no question mark`,
        );
      else if (n > 1)
        failures.push(
          `one thing at a time: ${n} questions about the job in one reply; ask one, with one question mark`,
        );
      const offer = noCallOffer ? offersCall(own) : null;
      if (offer) failures.push(`do not offer or mention a call ("${offer}"): ${noCallOffer}`);
      if (lateAck && RE_THANKS_MEDIA.test(text))
        failures.push(
          'the photo or video came in earlier and a line after your reply thanks for it: do not thank for it yourself',
        );
      return failures.length > g.failures.length ? { ok: false, guards: g.guards, failures } : g;
    };
    // A customer who asks a question is answered, even when the answer is the one they had, and so is one owed a lane's note.
    const previous =
      fixedLineOnly || route.turnKind === 'question' || noteOwed
        ? []
        : saidSinceLastQuestion(file, party.personId).map((t) => t.body);
    const repeatsOf = (text: string): string[] =>
      repeatedSentences(text, previous).filter((r) => !sentLines(composed).some((f) => f.text.includes(r)));
    // Measured on the composer's own words: the lines after them are not its to shorten, only the room they leave.
    const overLength = (own: string): ShortenBrief | null => {
      if (!choice.ok || fixedLineOnly || windowShut) return null;
      const whole = render(choice.channel, words(withLateAck(own)), {
        name: party.name,
        verbatim: signedWords(own),
      });
      if (whole.ok || whole.reason !== 'ceiling') return null;
      const brief = shortenBriefFor(
        choice.channel,
        own,
        render(choice.channel, own, { name: party.name, verbatim: signedWords(own) }).bubbles,
      );
      const appended = [
        ...appendedLines({
          after: afterLine,
          lateAck: lateAck?.(opensWithWaitAck(own)) ?? null,
          ask: askLine,
        }),
        ...(attachmentLine ? [attachmentLine] : []),
      ];
      if (!appended.length) return brief;
      if (brief.channel === 'sms')
        return { ...brief, charBudget: Math.max(0, brief.charBudget - appendedChars(appended)) };
      const room = appendedBubbles(appended);
      return { ...brief, measured: brief.measured + room, ceiling: Math.max(1, BUBBLE_CEILING - room) };
    };
    // Whether a reply fits the channel within the ceiling at the one bubble width. A reply still over the ceiling is held, not stretched.
    const rendersOk = (text: string): boolean =>
      !choice.ok ||
      render(choice.channel, words(text), { name: party.name, verbatim: signedWords(composed) }).ok;
    // A late reply opens by acknowledging the wait (ruling 241). A first reply that does not is
    // sent back with the one retry, but never held for it.
    const waitUnacknowledged = (own: string | null): string | null =>
      late && own && !windowShut && !opensWithWaitAck(own) ? WAIT_UNACKNOWLEDGED : null;
    // A reply the guards refused for its length alone, cut back to its budget; null where anything else refused it or nothing fits.
    const trimmedForLength = async (
      own: string,
      ids: string[],
      cited: string[],
      perSentence: readonly SentenceSource[],
      was: GuardOutcome,
    ): Promise<{
      own: string;
      factIds: string[];
      kbIds: string[];
      sources: SentenceSource[];
      guards: GuardOutcome;
      was: GuardOutcome;
    } | null> => {
      if (!shape || was.ok || !was.failures.every((f) => f.startsWith('length:'))) return null;
      const kept = trimToBudget(own, shape);
      if (!kept) return null;
      const t = await guardAttempt(withLateAck(kept), ids, cited, kept, perSentence);
      const g = withOneThing(t.guards, withLateAck(kept));
      if (!g.ok || !rendersOk(withLateAck(kept))) return null;
      return { own: kept, factIds: ids, kbIds: t.kbIds, sources: [...perSentence], guards: g, was };
    };
    if (fixedLineOnly && !windowShut && lateReplyOf(turn, this.now()))
      reply = `${WAIT_ACK_LINE}\n\n${reply!}`;
    const attempt = await guardAttempt(reply!, factIds, citedKbIds, fixedLineOnly ? null : composed, sources);
    let kbIds: string[] = attempt.kbIds;
    let guards: GuardOutcome = withOneThing(attempt.guards, reply!);
    let repeated = repeatsOf(reply!);
    const shorten = overLength(composed ?? reply!);
    const unacknowledged = fixedLineOnly ? null : waitUnacknowledged(composed);
    let retryNote: string | null = null;
    // A reply sent back for being empty has had the turn's one retry: refused by the guards, it holds for a person as a second refusal would.
    if (sentBackEmpty && !fixedLineOnly && !guards.ok)
      return this.heldSilently(
        file,
        party.personId,
        turn,
        ctx,
        calls,
        `guards failed on the reply sent back for being empty: ${guards.failures.join('; ')}`,
        'guards_refused',
        composerCalls,
        guards,
        summary,
      );
    if (!fixedLineOnly && !sentBackEmpty && (!guards.ok || repeated.length || shorten || unacknowledged)) {
      const said = repeated.length
        ? [
            `said again: you have already said ${repeated.map((r) => `"${r}"`).join(' and ')}. Do not say that again in any words. ${held ? 'If nothing new needs saying, reply with nothing' : 'If nothing new needs saying, write one short, warm acknowledgement of a few words and nothing else'}`,
          ]
        : [];
      const failures = [
        ...(guards.ok ? [] : guards.failures),
        ...said,
        ...(unacknowledged ? [unacknowledged] : []),
      ];
      // Sent back for the acknowledgement alone: the first reply is sendable, so an empty retry never silences it.
      const onlyForTheWait = guards.ok && !repeated.length && !shorten;
      const again = await compose(
        {
          file,
          party,
          turn,
          route,
          specialists,
          fixedLines,
          lateAck: lateAck?.(!!late) ?? null,
          after: afterLine,
          ask: askLine,
          held,
          failures: failures.length ? failures : undefined,
          saidAgain: repeated.length > 0,
          shorten,
          now: this.now(),
          late,
        },
        client,
      );
      calls.push(again.record);
      composerCalls++;
      if (again.output?.reply === '' && route.moneyBeforeQuote)
        Object.assign(again, {
          output: null,
          error:
            'the composer wrote an empty reply on a turn whose price words R2 left to the quote (ruling 164)',
        });
      const emptyRetry = again.output?.reply === '';
      if (emptyRetry && !onlyForTheWait) {
        // A reply the guards refused whose retry came back with nothing, on a thread holding nothing: the refused reply is a person's card.
        if (!held && !guards.ok)
          return this.heldSilently(
            file,
            party.personId,
            turn,
            ctx,
            calls,
            `guards failed and the composer's retry came back empty: ${guards.failures.join('; ')}`,
            'guards_refused',
            composerCalls,
            guards,
            summary,
          );
        return this.silentOnHold(file, party.personId, runId, calls, composerCalls, summary, held);
      }
      if (again.output && !emptyRetry) {
        const retryReply = withLateAck(again.output.reply);
        const retry = await guardAttempt(
          retryReply,
          again.output.factIds,
          again.output.kbIds,
          again.output.reply,
          again.output.sources,
        );
        const g2 = withOneThing(retry.guards, retryReply);
        // The retry stands where it passes the guards and fits the channel. Where it does not fit,
        // the first reply stands if that one passed the guards and fits.
        if (g2.ok && (rendersOk(retryReply) || !guards.ok || !rendersOk(reply!))) {
          composed = again.output.reply;
          reply = retryReply;
          factIds = again.output.factIds;
          kbIds = retry.kbIds;
          sources = again.output.sources;
          guards = g2;
          repeated = repeatsOf(reply);
        } else if (!guards.ok) {
          // Refused twice for its length and nothing else: the reply is cut back to its budget at a
          // sentence break and goes, rather than the customer hearing nothing about their own
          // question (ruling 4; the journey catalogue of 4 Oct 2026, ranked fix 9). The words kept
          // are the composer's own, in order, and pass every guard again; what was cut is on the
          // flag record. A reply refused for anything else is held as ever (ruling 185).
          const cut =
            (await trimmedForLength(
              again.output.reply,
              again.output.factIds,
              again.output.kbIds,
              again.output.sources,
              g2,
            )) ?? (await trimmedForLength(composed!, factIds, citedKbIds, sources, guards));
          if (!cut) {
            const refused = await this.heldSilently(
              file,
              party.personId,
              turn,
              ctx,
              calls,
              `guards failed twice: ${g2.failures.join('; ')}`,
              'guards_refused',
              composerCalls,
              g2,
              summary,
            );
            return attachmentLine
              ? this.offerLineAlone(file, party, turn, ctx, attachmentLine, refused)
              : refused;
          }
          flagRefusedReply(
            file,
            {
              asked: turn.body.trim().slice(0, 200) || 'the turn',
              reason: `length: the reply ran over its budget twice and was cut back to it at a sentence break before it went (${cut.was.failures.join('; ')})`,
              missing: missingFor('guards_refused'),
              turnId: turn.id,
            },
            this.fileDeps(),
          );
          this.log('length: the reply ran over its budget twice and was cut back to it before it went');
          composed = cut.own;
          reply = withLateAck(cut.own);
          factIds = cut.factIds;
          kbIds = cut.kbIds;
          sources = cut.sources;
          guards = cut.guards;
          repeated = repeatsOf(reply);
        } else
          retryNote = g2.ok
            ? 'the retry ran over the ceiling'
            : `the retry failed the guards (${g2.failures.join('; ')})`;
      } else if (emptyRetry) retryNote = "the retry for the late reply's acknowledgement came back empty";
      else if (!guards.ok)
        return this.heldSilently(
          file,
          party.personId,
          turn,
          ctx,
          calls,
          `guards failed and the composer ${again.refused ? 'declined' : 'failed'} the retry`,
          'guards_refused',
          composerCalls,
          guards,
          summary,
        );
      else retryNote = `the composer ${again.refused ? 'declined' : 'failed'} the retry`;
    }
    if (!guards.ok) {
      // A fixed line that fails a guard is a contract failure in the line itself: hold with it named, send nothing.
      return this.heldSilently(
        file,
        party.personId,
        turn,
        ctx,
        calls,
        `the fixed line failed the guards: ${guards.failures.join('; ')}`,
        'guards_refused',
        composerCalls,
        guards,
        summary,
      );
    }

    // 5b. What the reply still repeats after its one retry is taken out, and a reply left with nothing sends nothing.
    if (repeated.length) {
      const trimmed = withoutSentences(composed ?? reply!, repeated);
      const kept = trimmed.trim()
        ? withOneThing(
            (await guardAttempt(withLateAck(trimmed), factIds, kbIds, trimmed, sources)).guards,
            withLateAck(trimmed),
          )
        : null;
      const note = `the reply only wrapped up again, as already said (${repeated.join(' | ')}); nothing sent`;
      if ((!kept || !kept.ok) && sentBackEmpty)
        return this.heldSilently(
          file,
          party.personId,
          turn,
          ctx,
          calls,
          `composer failed: the reply sent back for being empty only said again what was already said (${repeated.join(' | ')})${kept ? `, and what was left failed the guards: ${kept.failures.join('; ')}` : ''}`,
          'composer_failed',
          composerCalls,
          guards,
          summary,
        );
      if (!kept || !kept.ok)
        return {
          ...this.nothing(
            file,
            party.personId,
            runId,
            calls,
            kept ? `${note}; what was left failed the guards: ${kept.failures.join('; ')}` : note,
          ),
          factIds: [],
          kbIds: [],
          guards: guards.guards,
          composerCalls,
          summary,
        };
      this.log(`repeat: dropped ${repeated.length} sentence(s) the last message already said`);
      composed = trimmed;
      reply = withLateAck(trimmed);
      guards = kept;
    }

    if (waitUnacknowledged(composed))
      this.log('late reply: it goes without acknowledging the wait after its one retry');

    // 6. Channel, window, render.
    if (!choice.ok) {
      // Nobody can be answered on a channel that carries no reply: the turn is a person's, with why.
      this.holdFor(file, 'no_channel', `no_channel: ${choice.reason}`, { turn });
      return { ...this.nothing(file, party.personId, runId, calls, choice.reason, 'hold'), summary };
    }
    const rendered = render(choice.channel, words(reply!), {
      name: party.name,
      verbatim: signedWords(composed),
    });
    if (retryNote) this.log(`render: ${retryNote}`);
    const window = windowOf(party, choice.channel, this.now());
    // A shut WhatsApp window carries no free text (ruling 34): the template that may go in its
    // place is the channel layer's, so the turn is held with the reason and nothing is sent.
    if (window.state === 'shut') {
      const why = `the ${choice.channel} window is shut, so the reply cannot go as written: ${window.reason}`;
      this.holdFor(file, 'window_shut', why, { turn });
      return {
        ...this.nothing(file, party.personId, runId, calls, why, 'hold'),
        factIds,
        kbIds,
        guards: guards.guards,
        composerCalls,
        windowState: 'shut',
        channel: choice.channel,
        summary,
      };
    }
    // A reply still over the ceiling after its one retry is held, never re-split wider (ruling 160).
    if (!rendered.ok)
      return this.heldSilently(
        file,
        party.personId,
        turn,
        ctx,
        calls,
        rendered.reason === 'ceiling'
          ? choice.channel === 'sms'
            ? 'the reply stayed over two SMS segments after its one retry'
            : `the reply stayed over the ceiling of ${BUBBLE_CEILING} bubbles at ${BUBBLE_MAX_CHARS} characters after its one retry`
          : 'the reply rendered to nothing',
        'reply_not_rendered',
        composerCalls,
        guards,
        summary,
      );

    // 7. The one exit, unless the customer has written again while this reply was being written:
    // their message joins this turn and one reply answers both (rulings 2, 27, 91).
    const joined = this.joinedLate(file, party.personId, ctx, calls);
    if (joined)
      return {
        ...joined,
        factIds,
        kbIds: Array.from(new Set(kbIds)),
        guards: guards.guards,
        composerCalls,
        summary,
      };
    const sent = await this.send(
      file,
      party,
      {
        channel: choice.channel,
        window,
        bubbles: rendered.bubbles,
        runId,
        key: `${ctx.turnId}:reply`,
        lines: sentLines(composed).map((l) =>
          l.kind === 'call_offer' && pendingOffer ? { ...l, offer: pendingOffer } : l,
        ),
        factIds,
        kbIds: Array.from(new Set(kbIds)),
        calls,
        answers: messagesOf(turn),
      },
      ctx,
    );
    if (!sent.ok)
      return this.heldSilently(
        file,
        party.personId,
        turn,
        ctx,
        calls,
        `send refused: ${sent.reason}`,
        'send_refused',
        composerCalls,
        undefined,
        summary,
      );
    // What went: on a redelivered turn, the words and lines an earlier attempt sent, as the gate recorded them.
    const went = sent.lines;
    for (const request of requests.filter((request) => request.outcome === 'unresolved')) {
      if (
        (['quote_request', 'chasing_quote'].includes(request.intent) &&
          went.some((line) => line.kind === 'quote_progress')) ||
        (request.intent === 'regulated_work' && went.some((line) => line.kind === 'gas'))
      ) {
        request.outcome = 'answered';
        request.evidenceId = sent.turnId;
      }
    }
    const answerLine = ctx.offerAnswerLine;
    if (answerLine && went.some((l) => l.kind === answerLine.kind)) ctx.offerAnswerLine = null;

    // 8. The ledger and the stage, from what the business itself said.
    this.afterSend(
      file,
      party.personId,
      sent.duplicate ? sent.bubbles.map((b) => b.text).join('\n') : words(reply!),
      proposal,
      went,
      !proposal && mediaThanksOwedOnTurn(file, turn),
    );
    // The offer is on the conversation only once the reply carrying it has gone, with the times it put to them.
    const offered = went.find((l) => l.kind === 'call_offer')?.offer;
    if (offered) recordOffer(file, { at: this.now(), turnId: sent.turnId, ...offered });
    return {
      runId,
      decision: 'send',
      partyId: party.personId,
      channel: sent.channel,
      windowState: window.state,
      templateId: null,
      bubbles: sent.bubbles,
      factIds,
      kbIds: Array.from(new Set(kbIds)),
      guards: guards.guards,
      approver: DESK_APPROVER,
      held: heldNow(file),
      delivered: true,
      stageAfter: file.stage,
      calls,
      note: null,
      summary,
      error: null,
      landedTurnId: sent.turnId,
      composerCalls,
    };
  }

  // ---------------------------------------------------------------- the one exit

  /**
   * Hands the rendered reply to the gate and, once the gate says it went, lands it on the
   * conversation as an outbound turn with the send's record, so later turns see it. One run sends
   * once: the conversation refuses a second send under its run id. The send's key at the gate is
   * the turn it answers and the kind of words, so the same send retried on a redelivered turn is
   * never sent twice: such a retry comes back `duplicate` with the words that went, and those are
   * what is recorded as said. A send the gate refused goes under a fresh key the next time. Never
   * throws for a refusal: the reason comes back.
   */
  /**
   * A nudge falling due with no reply (WP3): the lead agent's turn with trigger `nudge`, under the
   * same stops as a customer's turn. Without the lead agent, or with the conversation closed, held by
   * a person or stopped, nothing goes.
   */
  async nudge(
    file: CaseFile,
    scheduled: { fromTurnId: string; nudge: number; workingHoursOnly: boolean },
  ): Promise<DeskResult> {
    const runId = `run_${randomUUID()}`;
    const party = file.parties[0];
    const turn = file.turns.find((t) => t.id === scheduled.fromTurnId);
    if (!party || !turn) throw new Error(`conversation ${file.id} has no party or no turn`);
    const quiet = (note: string) => this.nothing(file, party.personId, runId, [], `nudge: ${note}`);
    if (!this.deps.lead) return quiet('the lead agent is not running');
    if (isClosed(file.stage)) return quiet('the conversation is closed');
    if (controlOn(file) || optOutItem(file))
      return quiet('a person has the customer, or they asked us to stop');
    const hold = await this.deps.threadHold?.(file, party.personId);
    if (hold?.held) return quiet(threadHeldNote(hold.by));
    const watch = new TurnModelWatch(this.client, { caseId: file.id, turnId: null, runId });
    const ctx: RunContext = {
      runId,
      decisionStep: 0,
      turnId: turn.id,
      specialists: [],
      lateArrivals: null,
      offerAnswerLine: null,
      jobId: file.contactJobId ?? null,
      pickerOnly: false,
      escalation: [],
    };
    const capped = await this.authorizeLeadReply(file, turn, party, ctx, [], 'nudge');
    if (capped) return capped;
    return this.leadTurn(file, turn, party, watch, ctx, [], 'nudge', scheduled);
  }

  /**
   * Ben marked the case scoped (PRD.md requirement 12): the lead agent's turn with trigger `scoped`,
   * on the customer's latest message, under the same stops as a customer's turn. The gate passes on
   * the mark, so the agent moves the case to ready and the draft starts. Without the lead agent, with
   * no mark or the case past the gate, or with the conversation closed, held by a person or stopped,
   * nothing goes; the mark stays for the next turn.
   */
  async scoped(file: CaseFile): Promise<DeskResult> {
    const runId = `run_${randomUUID()}`;
    const party = file.parties[0];
    const turn = file.turns.findLast((t) => t.direction === 'inbound' && t.partyId === party?.personId);
    if (!party || !turn) throw new Error(`conversation ${file.id} has no party or no customer turn`);
    const quiet = (note: string) => this.nothing(file, party.personId, runId, [], `scoped: ${note}`);
    if (!this.deps.lead) return quiet('the lead agent is not running');
    if (!file.benMarkedScoped) return quiet('the case is not marked scoped');
    if (file.stage !== 'first_contact' && file.stage !== 'scoping') return quiet('the case is past the gate');
    if (controlOn(file) || optOutItem(file))
      return quiet('a person has the customer, or they asked us to stop');
    const hold = await this.deps.threadHold?.(file, party.personId);
    if (hold?.held) return quiet(threadHeldNote(hold.by));
    const watch = new TurnModelWatch(this.client, { caseId: file.id, turnId: null, runId });
    const ctx: RunContext = {
      runId,
      decisionStep: 0,
      turnId: turn.id,
      specialists: [],
      lateArrivals: null,
      offerAnswerLine: null,
      jobId: file.contactJobId ?? null,
      pickerOnly: false,
      escalation: [],
    };
    const capped = await this.authorizeLeadReply(file, turn, party, ctx, [], 'scoped');
    if (capped) return capped;
    return this.leadTurn(file, turn, party, watch, ctx, [], 'scoped');
  }

  async released(file: CaseFile, itemId: string): Promise<DeskResult> {
    const release = file.releases.find((r) => r.itemId === itemId);
    const flag = file.flags.find((f) => f.itemId === itemId);
    const redraft = !!release && isDraftRetry(release);
    const original = file.turns.find((t) => t.id === (release?.turnId ?? flag?.turnId));
    const party = file.parties.find((p) => p.personId === original?.partyId) ?? file.parties[0];
    const runId = `released_${itemId}`;
    if (!party || !release) throw new Error('the held item has no release or customer');
    const quiet = (note: string) => this.nothing(file, party.personId, runId, [], note);
    if (file.sentRunIds.includes(runId)) return quiet('the released item was already answered');
    // A draft the desk cannot run again is held again as one no retry cures, so Ben has its card.
    const undrafted = (note: string) => {
      if (redraft && !isClosed(file.stage))
        holdItem(
          file,
          {
            asked: release.asked ?? original?.body ?? '',
            reason: `${DRAFT_START_HOLD}(it could not be run again: ${note})`,
            approver: release.approver.kind === 'rules' ? release.approver.then : release.approver,
            missing: { kind: 'tool', name: 'the quote draft' },
            turnId: original?.id ?? null,
            onTop: true,
          },
          this.fileDeps(),
        );
      return quiet(note);
    };
    if (!this.deps.lead || isClosed(file.stage) || controlOn(file) || optOutItem(file))
      return undrafted('the desk cannot answer this release');
    const hold = await this.deps.threadHold?.(file, party.personId);
    if (hold?.held) return undrafted(threadHeldNote(hold.by));
    if (redraft && (file.stage !== 'ready' || !original || draftSuperseded(file, original.id)))
      return undrafted('the case moved on before the draft could run');
    // A turn the model failed has had no answer from anyone: it is run again as the customer's own,
    // where a person's release asks only what was held.
    const rerun = isModelRetry(release);
    // Unless the customer wrote again and was answered, with this message in the thread: a reply to it
    // now would be a second reply to a message the conversation has moved past. What they asked in it
    // is Ben's to check against that reply.
    if (rerun && original && newerMessageAnswered(file, original.id)) {
      const questions = questionsOf(file, original.id);
      let decision: 'none' | 'hold' = 'none';
      if (questions.length) {
        const why = overtakenNote(questions);
        if (!(await this.leadFlag(file, original, why))) {
          this.holdFor(file, 'lead_flag', why, { turn: original });
          decision = 'hold';
        }
      }
      const note = 'not run again: the customer has written since and been answered';
      return this.nothing(file, party.personId, runId, [], note, decision);
    }
    const source = original ?? file.turns.findLast((t) => t.direction === 'inbound');
    if (!source) throw new Error('the released question has no customer turn');
    // The messages the failed run read as one turn carry its run id. A `routed:` mark is shared by
    // every message passed to that handyman, so it names no one run.
    const together =
      rerun && source.handledBy?.startsWith('run_')
        ? file.turns.filter((t) => t.direction === 'inbound' && t.handledBy === source.handledBy)
        : [];
    const read = together.length ? customerTurnOf(together) : source;
    const turn: Turn = {
      ...read,
      id: source.id,
      partyId: party.personId,
      // A turn run again, or its draft, reads what the customer wrote; a released question asks
      // what was held.
      body: rerun || redraft ? read.body : (release.asked ?? original?.body ?? ''),
    };
    const watch = new TurnModelWatch(this.client, { caseId: file.id, turnId: null, runId });
    const ctx: RunContext = {
      runId,
      decisionStep: 0,
      turnId: turn.id,
      specialists: [],
      lateArrivals: null,
      offerAnswerLine: null,
      jobId: file.contactJobId ?? null,
      pickerOnly: false,
      escalation: [],
      ...(redraft ? { redraft: true } : {}),
      ...(rerun ? { rerun, questions: questionsOf(file, turn.id) } : {}),
      ...(rerun && release.asksNothing ? { asksNothing: true } : {}),
    };
    const capped = await this.authorizeLeadReply(file, turn, party, ctx, [], 'released');
    if (capped) return capped;
    const result = await this.leadTurn(file, turn, party, watch, ctx, [], rerun ? 'inbound' : 'released');
    // A released turn is a customer's turn run again, so what it says of the models is reported as
    // an inbound turn's is: the run that answers after an outage is what ends the outage's alert.
    const report = this.deps.modelHealth;
    if (report) {
      try {
        await report({
          outcome: watch.outcome(),
          at: this.now(),
          runId: result.runId,
          caseId: file.id,
          decision: result.decision,
          onTop: result.held.some((i) => i.onTop && i.turnId === turn.id),
        });
      } catch (error) {
        rethrowObsoleteWork(error);
        this.log(`model health: could not record the released turn (${messageOf(error)})`);
      }
    }
    return result;
  }

  /** One customer turn answered by the lead agent: its outcome as the desk reports a run. */
  private async datePickerTurn(
    file: CaseFile,
    turn: Turn,
    party: Party,
    ctx: RunContext,
    calls: ModelCallRecord[],
    requests: ReturnType<typeof registerRequests>,
  ): Promise<DeskResult | null> {
    const runId = ctx.runId;
    if (!this.deps.dateChange) return null;
    const picker = await this.deps.dateChange(file, ctx.jobId, this.now());
    if (picker) {
      const choice = chooseChannel(party, turn, this.now());
      if (!choice.ok) return this.nothing(file, party.personId, runId, calls, choice.reason, 'hold');
      const window = windowOf(party, choice.channel, this.now());
      const text = `Choose a new date from your handyman's diary: ${picker.url}\n\n${picker.feePence ? 'Moving inside 24 hours adds £15 to your invoice.' : ''}\n\nYour booking stays until you confirm.`;
      const factIds: string[] = [];
      for (const [key, value] of [
        ['date_change_fee', picker.feePence ? '£15' : '£0'],
        ['date_change_window', '24 hours'],
      ] as const) {
        const fact = recordFact(
          file,
          {
            key,
            value,
            source: {
              kind: 'customer_record',
              customerId: party.personId,
              field: `${RECORD_READ_FIELD_PREFIX}${key}`,
            },
            by: DESK_APPROVER,
          },
          this.fileDeps(),
        );
        if (fact.ok) factIds.push(fact.value.id);
      }
      const guards = runGuards({
        file,
        party,
        turn,
        // The link is ours, not words: its random token can read as a figure or a day ("-6p").
        reply: text.replace(picker.url, ''),
        factIds,
        lookedUp: factIds,
        kbIds: [],
        kbRows: [],
        fixedLines: [],
        proposedSubject: null,
        liveQuoteRefs: new Set(),
        composed: null,
        shape: null,
      });
      if (!guards.ok)
        return this.heldSilently(
          file,
          party.personId,
          turn,
          ctx,
          calls,
          `date picker failed guards: ${guards.failures.join('; ')}`,
          'send_refused',
          0,
          guards,
        );
      const rendered = render(choice.channel, text, { name: party.name });
      if (!rendered.ok)
        return this.nothing(file, party.personId, runId, calls, 'date picker could not be rendered', 'hold');
      const sent = await this.send(
        file,
        party,
        {
          channel: choice.channel,
          window,
          bubbles: rendered.bubbles,
          runId,
          key: `${ctx.turnId}:date-change`,
          attachmentLine: ctx.voiceNoteLine,
          datePicker: true,
          lines: [],
          factIds,
          kbIds: [],
          calls,
          answers: messagesOf(turn),
        },
        ctx,
      );
      if (sent.ok) {
        for (const request of requests.filter(
          (request) => request.intent === 'changing_booked_date' || request.intent === 'booking',
        )) {
          request.outcome = 'answered';
          request.evidenceId = sent.turnId;
        }
      }
      const result = this.nothing(
        file,
        party.personId,
        runId,
        calls,
        'date change answered with the diary picker (rulings 136, 230, 252)',
      );
      return sent.ok
        ? {
            ...result,
            decision: 'send',
            factIds,
            guards: guards.guards,
            channel: sent.channel,
            windowState: window.state,
            bubbles: sent.bubbles,
            approver: DESK_APPROVER,
            delivered: true,
            landedTurnId: sent.turnId,
          }
        : { ...result, decision: 'hold', note: sent.reason };
    }

    return null;
  }

  private async authorizeLeadReply(
    file: CaseFile,
    turn: Turn,
    party: Party,
    ctx: RunContext,
    calls: ModelCallRecord[],
    trigger: LeadTrigger = 'inbound',
  ): Promise<DeskResult | null> {
    const lead = this.deps.lead;
    if (!lead) return null;
    const read = leadCaseOf(file, turn, party, {
      now: this.now(),
      jobId: ctx.jobId ?? file.contactJobId ?? null,
    });
    // No cap on a genuine conversation (the captain, 26 Oct 2026): only a loop or abuse stops it.
    // Read on a customer's message only: a nudge, a release or Ben's mark is ours, and has its own limits.
    const runaway = trigger === 'inbound' ? runawayIn(file, turn, this.now()) : null;
    if (!runaway) return null;
    const current = lead.enrich ? await lead.enrich(file, read) : read;
    await lead.nudges?.replied(file);
    await this.recordLeadDecisions(
      ctx,
      file,
      {
        turnId: turn.id,
        runId: ctx.runId,
        jobId: current.jobId,
        configVersion: 0,
      },
      [
        {
          action: 'turn.runaway_guard',
          tool: null,
          arguments: {},
          autonomy: 'auto',
          rationale: `the runaway guard tripped: ${runaway}`,
          step: 1,
        },
      ],
    );
    const held = this.nothing(file, party.personId, ctx.runId, calls, `runaway guard: ${runaway}`, 'hold');
    // Once tripped, the loop gets nothing more while Ben's card is open: one line, never a reply to each echo.
    const open = file.held.find((item) => item.reason.startsWith(RUNAWAY_HOLD));
    if (open) {
      noteOnItem(file, open.id, { note: `${runaway} again on ${turn.at}` });
      return held;
    }
    this.holdFor(file, 'lead_flag', `${RUNAWAY_HOLD} ${runaway}`, { turn });
    // Never a silent hold: the customer gets one short holding line, Ben the card.
    return this.offerLineAlone(file, party, turn, ctx, await this.line('escalation_ack'), held);
  }

  private recordLeadDecisions(
    ctx: RunContext,
    ...[file, turn, decisions]: Parameters<LeadDeskDeps['recordDecisions']>
  ): Promise<void> {
    return this.deps.lead!.recordDecisions(
      file,
      turn,
      decisions.map((decision) => ({
        ...decision,
        step: ++ctx.decisionStep,
      })),
    );
  }

  /**
   * A person holds the thread: the lead agent reads the customer's message and writes what it would
   * say, and the ladder holds that reply for Ben at approve, so nothing goes to the customer. The
   * hold stands, so the gate refuses an automated send besides. Where no suggestion can be made (the
   * lead agent is not running, the case is closed) the turn is left unread as before.
   */
  private async suggestWhileHeld(
    file: CaseFile,
    turn: Turn,
    party: Party,
    ctx: RunContext,
    client: ModelClient,
    calls: ModelCallRecord[],
    runId: string,
    by: string | null,
    holdId?: string,
  ): Promise<DeskResult> {
    if (!holdId || !this.deps.suggestWhileHeld || !this.deps.lead || isClosed(file.stage))
      return this.nothing(file, party.personId, runId, calls, threadHeldNote(by));
    ctx.suggest = true;
    const before = new Set(file.held.map((item) => item.id));
    const result = await this.leadTurn(file, turn, party, client, ctx, calls);
    markStaffSuggestions(file, before, holdId);
    return { ...result, note: `${threadHeldNote(by)}; a suggested reply is on the desk: ${result.note}` };
  }

  /** The lead agent's ports as this run reads them: a run that only suggests holds every way of speaking for Ben. */
  private leadDepsFor(ctx: RunContext): LeadDeskDeps {
    const lead = this.deps.lead!;
    if (!ctx.suggest) return lead;
    return {
      ...lead,
      ports: (file, leadCase) => {
        const ports = lead.ports(file, leadCase);
        return {
          ...ports,
          autonomy: async (action) => {
            const level = (await ports.autonomy?.(action)) ?? launchAutonomy(action);
            return SPEAKING_ACTIONS.has(action) && level === 'auto' ? 'approve' : level;
          },
        };
      },
    };
  }

  /**
   * The typing indicator while the lead writes the reply to a customer's WhatsApp message: shown now
   * and again every 20 seconds (Twilio ends it after 25) until the reply's send begins, where the
   * gate takes over between bubbles. It starts on the customer's inbound turn only, after the held,
   * opted-out, person-held and runaway returns. It is skipped when the router read the message as
   * asking nothing (a pause, a promise of more), where the lead often stays silent and typing would
   * leave read ticks with no reply (the captain's choice), and when `send_message` is not at auto on
   * the ladder, since every reply is then held. A hold decided mid-run (a business fact or a call
   * offer at approve) still lets the indicator lapse by itself.
   */
  private async leadTurn(
    file: CaseFile,
    turn: Turn,
    party: Party,
    client: ModelClient,
    ctx: RunContext,
    calls: ModelCallRecord[],
    trigger: LeadTrigger = 'inbound',
    nudge?: { fromTurnId: string; nudge: number; workingHoursOnly: boolean },
  ): Promise<DeskResult> {
    const messageId =
      trigger === 'inbound' && !ctx.asksNothing && turn.direction === 'inbound' && turn.channel === 'whatsapp'
        ? turn.deliveryId?.replace(/^whatsapp:/, '')
        : undefined;
    const typing = this.deps.typing;
    if (!messageId || !typing)
      return this.leadTurnWriting(file, turn, party, client, ctx, calls, trigger, nudge);
    // A reply the ladder holds for Ben or hands to a person is not one the desk will send.
    const lead = this.leadDepsFor(ctx);
    const leadCase = leadCaseOf(file, turn, party, {
      now: this.now(),
      jobId: ctx.jobId ?? file.contactJobId ?? null,
    });
    const level =
      (await lead.ports(file, leadCase).autonomy?.('send_message')) ?? launchAutonomy('send_message');
    if (level !== 'auto') return this.leadTurnWriting(file, turn, party, client, ctx, calls, trigger, nudge);
    const show = () =>
      void Promise.resolve(typing({ toPartyId: party.personId, messageId })).catch(() => undefined);
    show();
    const again = setInterval(show, TYPING_REPEAT_MS);
    ctx.typing = { messageId, stop: () => clearInterval(again) };
    try {
      return await this.leadTurnWriting(file, turn, party, client, ctx, calls, trigger, nudge);
    } finally {
      clearInterval(again);
    }
  }

  private async leadTurnWriting(
    file: CaseFile,
    turn: Turn,
    party: Party,
    client: ModelClient,
    ctx: RunContext,
    calls: ModelCallRecord[],
    trigger: LeadTrigger = 'inbound',
    nudge?: { fromTurnId: string; nudge: number; workingHoursOnly: boolean },
  ): Promise<DeskResult> {
    const requests =
      file.requests?.filter((request) => request.turnId === turn.id && request.outcome === 'unresolved') ??
      [];
    const holds: HeldItem[] = [];
    const lead = this.leadDepsFor(ctx);
    const quoteBefore = file.job.quoteRef;
    const outcome = await leadDeskTurn(
      file,
      turn,
      party,
      {
        ...lead,
        recordDecisions: (...args) => this.recordLeadDecisions(ctx, ...args),
        ...(lead.recordTurn
          ? {
              recordTurn: (file, turn, entries) =>
                lead.recordTurn!(
                  file,
                  turn,
                  entries.map((entry) =>
                    entry.kind === 'decisions'
                      ? {
                          ...entry,
                          decisions: entry.decisions.map((d) => ({ ...d, step: ++ctx.decisionStep })),
                        }
                      : entry,
                  ),
                ),
            }
          : {}),
        ...(lead.onReady || !this.deps.quoting
          ? {}
          : {
              onReady: async (_file, leadCase) => {
                const verdict = taxonomyGate(GATE_TAXONOMY, gateBriefOf(leadCase));
                if (verdict.verdict !== 'pass')
                  throw new Error(
                    `the taxonomy gate is incomplete: ${verdict.missing.map((field) => field.key).join(', ')}`,
                  );
                let stored: DraftedLines | null = null;
                const drafted = await quote(
                  file,
                  turn,
                  party,
                  { intent: 'quote_request', turnKind: 'acknowledgement', asks: [] },
                  client,
                  {
                    lane: this.deps.quoting!,
                    jobId: ctx.jobId,
                    now: this.now,
                    file: this.fileDeps(),
                    gatePassed: true,
                    ...(questionAfterPostcode(leadCase) ? { questionAfterPostcode: true } : {}),
                    onDrafted: (d) => {
                      stored = d;
                    },
                  },
                );
                calls.push(...drafted.calls);
                if (drafted.error)
                  throw drafted.modelFailure
                    ? new DraftModelError(drafted.error, drafted.modelFailure)
                    : new Error(drafted.error);
                if (!file.job.quoteRef)
                  throw new Error(drafted.note ?? 'quote drafting was deferred and needs review');
                const draft = stored as DraftedLines | null;
                return draft
                  ? {
                      versionId: draft.versionId,
                      openQuestions: draft.openQuestions ?? [],
                      awaitingAnswers: draft.awaitingAnswers ?? false,
                    }
                  : undefined;
              },
            }),
      },
      {
        now: this.now(),
        nudge,
        runId: ctx.runId,
        jobId: ctx.jobId ?? file.contactJobId ?? null,
        ...(ctx.repriced ? { repriced: ctx.repriced } : {}),
        ...(ctx.updatePending ? { updatePending: true } : {}),
        ...(ctx.updateAskedBefore ? { updateAskedBefore: true } : {}),
        ...(ctx.redraft ? { redraft: true } : {}),
        ...(ctx.complaintCarded ? { complaintCarded: true } : {}),
        ...(ctx.complaintWithHandyman ? { complaintWithHandyman: ctx.complaintWithHandyman } : {}),
        ...(ctx.questions?.length ? { questions: ctx.questions } : {}),
        ...(ctx.asksNothing ? { asksNothing: true } : {}),
        ...(ctx.rerun ? { rerun: true } : {}),
        ...(ctx.suggest ? { suggest: true } : {}),
        ...(ctx.returned ? { returned: true } : {}),
        ...(this.deps.callOffer ? { callFirst: !!(await this.callOfferSwitch()).deps } : {}),
        client,
        fileDeps: this.fileDeps(),
        send: (input) =>
          nudge?.workingHoursOnly && !isWithinClock(this.now(), SOCIABLE_HOURS)
            ? Promise.resolve({ ok: false as const, reason: 'outside working hours' })
            : this.send(
                file,
                party,
                {
                  ...input,
                  runId: ctx.runId,
                  attachmentLine: ctx.voiceNoteLine,
                  lines: [],
                  factIds: [],
                  kbIds: [],
                  calls,
                  answers: messagesOf(turn),
                },
                ctx,
              ),
        hold: (kind, why, onTop, proposal, modelFailure) => {
          const item = this.holdFor(file, kind, why, {
            turn,
            ...(onTop ? { onTop: true } : {}),
            ...(proposal ? { proposal } : {}),
            // The router's reading goes with the failure, so a run of the turn again is judged as this one.
            ...(modelFailure
              ? {
                  modelFailure: ctx.asksNothing
                    ? { ...modelFailure, asksNothing: true as const }
                    : modelFailure,
                }
              : {}),
          });
          if (item) {
            if (requests.length === 1) item.requestId = requests[0]!.id;
            holds.push(item);
          }
        },
        card: (why) => this.leadFlag(file, turn, why),
        log: (line) => this.log(line),
      },
      trigger,
    );
    const dispositions = outcome.result?.requestOutcomes ?? [];
    if (!dispositions.length && requests.length === 1 && requests[0]!.intent === 'quote_request') {
      if (file.job.quoteRef && file.job.quoteRef !== quoteBefore)
        dispositions.push({ requestId: requests[0]!.id, outcome: 'action' });
      else if (
        outcome.sent &&
        scopingQuestionsIn(outcome.sent.bubbles.map((bubble) => bubble.text).join(' ')).length
      )
        dispositions.push({ requestId: requests[0]!.id, outcome: 'clarification' });
    }
    for (const disposition of dispositions) {
      const request = requests.find((request) => request.id === disposition.requestId);
      if (!request || request.outcome !== 'unresolved') continue;
      if (disposition.outcome === 'human') {
        let item = holds.find((item) => !item.requestId || item.requestId === request.id);
        if (!item && holds[0]) {
          const source = holds[0];
          const kept = holdItem(
            file,
            {
              requestId: request.id,
              asked: request.words,
              reason: source.reason,
              approver: source.approver,
              missing: source.missing,
              exception: source.exception,
              turnId: turn.id,
            },
            this.fileDeps(),
          );
          if (kept.ok) item = kept.value;
        }
        if (!item) continue;
        item.requestId = request.id;
        request.outcome = 'human';
        request.evidenceId = item.id;
      } else if (disposition.outcome === 'action') {
        if (
          !outcome.result?.effects.some((effect) => effect.kind === 'transition') ||
          !file.job.quoteRef ||
          file.job.quoteRef === quoteBefore
        )
          continue;
        request.outcome = 'action';
        request.evidenceId = file.job.quoteRef;
      } else if (outcome.sent) {
        request.outcome = disposition.outcome;
        request.evidenceId = outcome.sent.turnId;
        const outbound = file.turns.find((turn) => turn.id === outcome.sent!.turnId);
        if (outbound) outbound.requestIds = [...new Set([...(outbound.requestIds ?? []), request.id])];
      }
    }
    calls.push(...(outcome.result?.calls ?? []));
    const summary = outcome.result
      ? `lead agent: ${outcome.result.toolCalls.map((c) => `${c.name}${c.refused ? ' (refused)' : ''}`).join(', ') || 'no tools'}`
      : null;
    if (!outcome.sent) {
      const r = this.nothing(
        file,
        party.personId,
        ctx.runId,
        calls,
        outcome.note,
        outcome.held ? 'hold' : 'none',
      );
      return { ...r, summary };
    }
    return {
      ...this.nothing(file, party.personId, ctx.runId, calls, outcome.note),
      decision: 'send',
      channel: outcome.sent.channel,
      windowState: outcome.sent.window.state,
      templateId: outcome.result?.reply?.template ?? null,
      bubbles: outcome.sent.bubbles,
      approver: DESK_APPROVER,
      delivered: true,
      landedTurnId: outcome.sent.turnId,
      summary,
    };
  }

  private async send(
    file: CaseFile,
    party: Party,
    input: {
      channel: ReplyChannel;
      window: WindowState;
      bubbles: RenderedBubble[];
      runId: string;
      /** What the send is, for its key at the gate: the turn or offer it answers and the kind of words, the same however often it is retried. */
      key: string;
      /** The business's fixed lines the words carry. */
      lines: GateLine[];
      attachmentLine?: FixedLine;
      factIds: string[];
      kbIds: string[];
      calls: ModelCallRecord[];
      answers?: string[];
      datePicker?: boolean;
      unansweredSince?: string;
      /** The web form enquiry turn this send acknowledges. */
      answersEnquiry?: string;
      /** An approved template in place of free words, when the window is shut (the lead agent's). */
      template?: { id: string; variables: Record<string, string> } | null;
    },
    ctx?: RunContext,
  ): Promise<
    | {
        ok: true;
        turnId: string;
        channel: ReplyChannel;
        /** What went and was recorded: on a retry of a send that already went, the earlier attempt's words. */
        bubbles: RenderedBubble[];
        lines: GateLine[];
        duplicate?: true;
      }
    | { ok: false; reason: string }
  > {
    for (const attachment of [
      input.attachmentLine,
      ctx?.voiceNoteLine,
      ctx?.stopCheckLine,
      ctx?.breakInLine,
      ctx?.gasLine,
    ]) {
      if (!attachment) continue;
      // Ben's gas line says it once: a sentence of the lead's own turning the gas down goes (golden 120).
      if (
        attachment === ctx?.gasLine &&
        !input.bubbles.some((bubble) => bubble.text.includes(attachment.text))
      )
        input = { ...input, bubbles: withoutOwnGasRefusal(input.bubbles, attachment.text) };
      if (!input.bubbles.some((bubble) => bubble.text.includes(attachment.text)))
        input = { ...input, bubbles: [...input.bubbles, { text: attachment.text, gapMs: 0 }] };
      if (!input.lines.some((line) => line.kind === attachment.kind && line.text === attachment.text))
        input = { ...input, lines: [...input.lines, attachment] };
    }
    if (input.bubbles.some((bubble) => bubble.text.includes(UNSURE_STOP_QUESTION)))
      input = {
        ...input,
        bubbles: input.bubbles
          .map((bubble) => ({ ...bubble, text: reserveStopQuestion(bubble.text) }))
          .filter((bubble) => bubble.text.trim()),
        lines: input.lines.filter(
          (line) =>
            line.text === UNSURE_STOP_QUESTION ||
            (!sentencesOf(line.text).some(isQuestion) && !RE_MEDIA_ASK.test(line.text)),
        ),
      };
    const receipt = this.receipts.get(input.runId);
    if (receipt?.timer) {
      clearTimeout(receipt.timer);
      receipt.timer = null;
    }
    await receipt?.pending;
    return span(
      'sender',
      'gate',
      async (s) => {
        // The gate asks for the indicator between bubbles from here, so the repeat ends.
        ctx?.typing?.stop();
        const out = await this.sendOnce(
          file,
          party,
          ctx?.typing && input.channel === 'whatsapp' ? { ...input, typingFor: ctx.typing.messageId } : input,
        );
        if (out.ok && ctx) {
          for (const key of ['voiceNoteLine', 'stopCheckLine', 'breakInLine', 'gasLine'] as const) {
            const line = ctx[key];
            if (line && out.bubbles.some((bubble) => bubble.text.includes(line.text))) ctx[key] = undefined;
          }
        }
        s.set({
          output: out.ok ? { delivered: true, turnId: out.turnId } : { delivered: false },
          error: out.ok ? null : `send refused: ${out.reason}`,
        });
        return out;
      },
      { input: { channel: input.channel, bubbles: input.bubbles.map((b) => b.text) } },
    );
  }

  private async sendOnce(
    file: CaseFile,
    party: Party,
    input: {
      channel: ReplyChannel;
      window: WindowState;
      bubbles: RenderedBubble[];
      runId: string;
      /** What the send is, for its key at the gate: the turn or offer it answers and the kind of words, the same however often it is retried. */
      key: string;
      /** The business's fixed lines the words carry. */
      lines: GateLine[];
      factIds: string[];
      kbIds: string[];
      calls: ModelCallRecord[];
      answers?: string[];
      datePicker?: boolean;
      unansweredSince?: string;
      answersEnquiry?: string;
      /** An approved template in place of free words, when the window is shut (the lead agent's). */
      template?: { id: string; variables: Record<string, string> } | null;
      /** The customer's WhatsApp message this reply answers: the gate shows typing against it between bubbles. */
      typingFor?: string;
    },
  ): Promise<
    | {
        ok: true;
        turnId: string;
        channel: ReplyChannel;
        /** What went and was recorded: on a retry of a send that already went, the earlier attempt's words. */
        bubbles: RenderedBubble[];
        lines: GateLine[];
        duplicate?: true;
      }
    | { ok: false; reason: string }
  > {
    if (!input.bubbles.length) return { ok: false, reason: 'nothing to send' };
    if (file.sentRunIds.includes(input.runId))
      return { ok: false, reason: `run ${input.runId} has already sent` };
    const control = controlOn(file);
    if (control) return { ok: false, reason: controlRefusal(control) };
    const key = `desk:${file.id}:${input.key}`;
    const refusals = (file.refusedSends ?? []).filter((k) => k === key).length;
    let result;
    try {
      result = await this.deps.gate.send({
        sender: DESK_SENDER,
        preparedThrough: file.turns
          .filter((source) => source.direction === 'inbound' && source.partyId === party.personId)
          .map((source) => source.id),
        ...(input.datePicker ? { datePicker: true } : {}),
        ...(input.unansweredSince ? { unansweredSince: input.unansweredSince } : {}),
        ...(input.answersEnquiry ? { answersEnquiry: input.answersEnquiry } : {}),
        ...(input.typingFor ? { typingFor: input.typingFor } : {}),
        approver: DESK_APPROVER,
        toPartyId: party.personId,
        ...(file.contactRevision ? { contactRevision: file.contactRevision } : {}),
        ...(file.contactJobId ? { jobId: file.contactJobId } : {}),
        channel: input.channel,
        body: input.bubbles.map((b) => b.text).join(BUBBLE_BREAK),
        lines: input.lines,
        idempotencyKey: refusals && !input.unansweredSince ? `${key}:after-refusal-${refusals}` : key,
        runId: input.runId,
        ...(input.template ? { template: input.template } : {}),
      });
    } catch (error) {
      rethrowObsoleteWork(error);
      return { ok: false, reason: `the gate could not be reached (${messageOf(error)})` };
    }
    if (result.outcome === 'refused' && result.reason === 'superseded')
      throw Object.assign(new Error('new customer input superseded this desk reply'), {
        code: 'stale_desk_input',
      });
    const refused = gateRefusal(result);
    if (refused !== null || result.outcome !== 'sent') {
      // A send the gate turned down goes under a fresh key next time, whether or not the gate remembers the refusal.
      if (result.outcome !== 'pending' && result.outcome !== 'unknown') (file.refusedSends ??= []).push(key);
      return { ok: false, reason: refused ?? 'not sent' };
    }
    // An earlier attempt of this send went: what is recorded as said is what went, never the words written this time.
    // A gate that keeps no words or lines leaves the reply recorded as gone with none, and the offer as made where this send carries it.
    // The gate's offer to refuse quote reminders went at the end of the words: it is recorded as said.
    const offer = !result.duplicate ? result.offer : undefined;
    const bubbles: RenderedBubble[] = !result.duplicate
      ? [...input.bubbles, ...(offer ? [{ text: offer.text, gapMs: 0 }] : [])]
      : result.body
        ? result.body.split(BUBBLE_BREAK).map((text) => ({ text, gapMs: 0 }))
        : [];
    const lines = !result.duplicate
      ? [...input.lines, ...(offer ? [offer] : [])]
      : (result.lines ?? input.lines.filter((l) => l.kind === 'call_offer'));
    if (result.duplicate && file.turns.some((t) => t.id === result.turnId))
      return { ok: true, turnId: result.turnId, channel: result.channel, bubbles, lines, duplicate: true };
    // A reply is never dated before the turn it answers: a provider's own timestamp can run ahead of this clock.
    const last = file.turns[file.turns.length - 1];
    const at = new Date(Math.max(this.now().getTime(), last ? Date.parse(last.at) + 1 : 0)).toISOString();
    const landed = appendTurn(
      file,
      {
        id: result.turnId,
        at,
        channel: result.channel,
        direction: 'outbound',
        partyId: party.personId,
        kind: 'text',
        body: bubbles.map((b) => b.text).join('\n'),
        media: [],
        runId: input.runId,
        approver: DESK_APPROVER,
        ...(input.answers ? { answers: input.answers } : {}),
      },
      this.fileDeps(),
    );
    if (!landed.ok)
      return {
        ok: false,
        reason: `the send went and could not be kept on the conversation: ${landed.reason}`,
      };
    const kept = recordSend(file, {
      runId: input.runId,
      approver: DESK_APPROVER,
      partyId: party.personId,
      channel: result.channel,
      windowState: input.window.state,
      templateId: input.template?.id ?? null,
      bubbles,
      factIds: input.factIds,
      kbIds: input.kbIds,
      calls: input.calls,
      at: landed.value.at,
      mode: 'live',
      partial: false,
      turnId: landed.value.id,
      measure: measureSend(bubbles),
    });
    if (!kept.ok) return { ok: false, reason: `the send went and its record was refused: ${kept.reason}` };
    return {
      ok: true,
      turnId: landed.value.id,
      channel: result.channel,
      bubbles,
      lines,
      ...(result.duplicate ? { duplicate: true as const } : {}),
    };
  }

  // ---------------------------------------------------------------- holds

  /** A note for Ben that holds nothing; held for him instead when it cannot be written, so it is never lost. */
  private async noteForBen(file: CaseFile, turn: Turn, why: string): Promise<void> {
    if (!(await this.leadFlag(file, turn, why))) this.holdFor(file, 'lead_flag', why, { turn, onTop: true });
  }

  /**
   * Puts a note for Ben on his desk as a card that holds nothing, the note kept on the case file under
   * the turn. False when no card could go or the note could not be kept: the caller holds it instead.
   */
  private async leadFlag(file: CaseFile, turn: Turn, why: string): Promise<boolean> {
    if (!this.deps.leadFlagCard) return false;
    try {
      await this.deps.leadFlagCard(file, turn);
    } catch (error) {
      rethrowObsoleteWork(error);
      this.log(`lead flag: no card for conversation ${file.id} (${messageOf(error)}); held instead`);
      return false;
    }
    const fact = recordFact(
      file,
      {
        key: LEAD_FLAG_FACT,
        value: why,
        source: { kind: 'thread', turnId: turn.id },
        by: DESK_APPROVER,
      },
      this.fileDeps(),
    );
    if (!fact.ok) {
      this.log(`lead flag: the note was not kept on the case file (${fact.reason})`);
      return false;
    }
    return true;
  }

  /**
   * Holds one item for a person: the approver for its exception, what was asked (the raise site's
   * match, else the turn's words), and what would have answered it. The same part raised again
   * while open is that item. `ownCard` names the opening of an item the desk raises on its own
   * step: where one is open it is restated with what is true now rather than a second one raised.
   */
  private holdFor(
    file: CaseFile,
    kind: HeldKind,
    why: string,
    opts: HoldOptions & { turn?: Turn } = {},
  ): HeldItem | null {
    if (opts.ownCard) {
      const own = file.held.find((i) => i.reason.startsWith(opts.ownCard!));
      if (own) {
        noteOnItem(file, own.id, { replace: why });
        if (opts.flag === 'refused_reply')
          flagRefusedReply(
            file,
            {
              asked: own.asked,
              reason: why,
              missing: missingFor(kind, opts.detail),
              turnId: opts.turn?.id ?? null,
              itemId: own.id,
            },
            this.fileDeps(),
          );
        return own;
      }
    }
    const exception = opts.exception !== undefined ? opts.exception : isHoldException(kind) ? kind : null;
    const asked = opts.asked?.trim() || opts.turn?.body.trim().slice(0, 200) || why;
    const r = holdItem(
      file,
      {
        approver: approverFor(file, exception),
        asked,
        reason: why,
        missing: missingFor(kind, opts.detail),
        exception,
        turnId: opts.turn?.id ?? null,
        requestId: opts.requestId,
        failures: opts.failures,
        flag: opts.flag,
        onTop: opts.onTop,
        ...(opts.proposal ? { proposal: opts.proposal } : {}),
        ...(opts.modelFailure ? { modelFailure: opts.modelFailure } : {}),
      },
      this.fileDeps(),
    );
    if (r.ok && opts.requestId) {
      const request = file.requests?.find((q) => q.id === opts.requestId);
      if (request) {
        request.outcome = 'human';
        request.evidenceId = r.value.id;
      }
    }
    return r.ok ? r.value : null;
  }

  /**
   * The Quoting lane, when a drafter is handed in. A scoped job with no quote is drafted on this
   * turn. A quoting subject after the quote has gone out is held, not answered with a figure. A
   * draft that fails is held as no source. Returns whether this turn owes the one job-list question.
   */
  private async gatherQuoting(
    file: CaseFile,
    turn: Turn,
    party: Party,
    route: Route,
    client: ModelClient,
    ctx: RunContext,
    calls: ModelCallRecord[],
    specialists: SpecialistReturn[],
    scoping: SpecialistReturn | null,
    holdFor: (kind: HeldKind, reason: string, opts?: HoldOptions) => HeldItem | null,
  ): Promise<boolean> {
    const lane = this.deps.quoting;
    if (!lane) return false;
    const sent = SENT_STAGES.has(file.stage);
    if (file.held.some((item) => item.scopeReview || item.reason.startsWith('scope_changed:'))) return false;
    if (
      file.job.location &&
      this.deps.scoping?.serviceArea &&
      !(await this.deps.scoping.serviceArea(file.job.location))
    ) {
      holdFor(
        'not_serviceable_proposed',
        'This address is outside our service area; no quote is issued and Ben approves the close.',
      );
      return false;
    }
    const wanted = this.readyToQuote(file) && (route.subjects.includes('quoting') || !file.job.quoteRef);
    if (!wanted || (sent && !route.subjects.includes('quoting'))) return false;
    const result = await quote(file, turn, party, route, client, {
      lane,
      jobId: ctx.jobId,
      now: this.now,
      file: this.fileDeps(),
      ...this.readinessDeps(),
    });
    calls.push(...result.calls);
    specialists.push(result);
    if (result.error) this.log(`quoting: ${result.error}`);
    const failed = result.proposal.holds.find((h) => h.reason === 'draft_failed');
    if (failed)
      holdFor('no_source', `draft_failed: ${failed.match}`, {
        asked: failed.match,
        detail: 'the quoting lane',
      });
    if (result.notes?.some((n) => n.kind === 'quote_unreadable') && route.subjects.includes('quoting')) {
      for (const ask of route.asks) {
        if (!lanesFor(ask.intent, file.stage).includes('quoting')) continue;
        const asked = ask.asked?.trim() || turn.body.trim().slice(0, 200);
        holdFor('no_source', `quote_unreadable: ${ask.intent}: ${asked.slice(0, 120)}`, {
          asked,
          detail: 'the quoting lane',
          requestId: file.requests?.find((q) => q.id === `request:${turn.id}:${route.asks.indexOf(ask)}`)?.id,
        });
      }
    }
    if (!result.notes?.some((n) => n.kind === 'job_list_check')) return false;
    if (scoping) {
      scoping.proposal.nextQuestion = null;
      scoping.proposal.mentionPhotos = false;
    }
    return true;
  }

  /**
   * A subject the router gave to a lane this desk does not run yet (Scheduling, Service, and
   * Quoting when no drafter is handed in or the job is not ready):
   * it is held for a person, named for the lane that would have answered it, so the reply answers
   * the rest and says nothing of that part. Each part of one message is its own item (ruling 155);
   * a later message for the same lane is noted onto the card that stands and its words join what
   * the card stands for, so a conversation waiting on a lane is never one more item a message. A turn that asked nothing (a thanks, a
   * pause) raises none. Returns whether anything was held or noted. `only` narrows it to some subjects.
   */
  private holdUnbuiltLanes(
    file: CaseFile,
    turn: Turn,
    route: Route,
    holdFor: (kind: HeldKind, reason: string, opts?: HoldOptions) => HeldItem | null,
    only: (ask: Route['asks'][number]) => boolean = () => true,
  ): boolean {
    if (ASKS_NOTHING.has(route.turnKind)) return false;
    let held = false;
    for (const ask of route.asks.filter(only)) {
      const lanes = lanesFor(ask.intent, file.stage);
      if (!lanes.length || lanes.some((l) => this.builtLanes(file).has(l))) continue;
      // A lane the route did not carry is already a held ask of its own (`route.held`).
      if (!lanes.some((l) => route.subjects.includes(l))) continue;
      const lane = lanes.find((l) => route.subjects.includes(l)) ?? lanes[0]!;
      const request = file.requests?.find((q) => q.id === `request:${turn.id}:${route.asks.indexOf(ask)}`);
      if (request?.outcome === 'action' || request?.outcome === 'answered') continue;
      if (request?.outcome === 'human' && file.held.some((item) => item.id === request.evidenceId)) continue;
      const asked = ask.asked || turn.body.trim().slice(0, 200);
      if (request && file.held.some((item) => item.requestId === request.id)) continue;
      held = true;
      const card = `no_lane: the ${lane} lane is not built yet`;
      const standing = file.held.find((item) => item.reason.startsWith(card) && item.turnId !== turn.id);
      if (standing) {
        askedAgain(file, standing.id, asked);
        noteOnItem(file, standing.id, { note: `${ask.intent} again on ${turn.at}` });
        if (request) {
          request.outcome = 'human';
          request.evidenceId = standing.id;
        }
        continue;
      }
      holdFor('no_lane', `${card}: ${ask.intent}: ${asked.slice(0, 120)}`, {
        requestId: request?.id,
        asked,
        detail: `the ${lane} lane`,
      });
    }
    return held;
  }

  /** Ruling 170's page: recorded on the turn's route and sent to a person. It names the conversation and what failed, never the customer's words. */
  private async pageRouterFailed(
    file: CaseFile,
    turn: Turn,
    item: HeldItem | null,
    what: string,
    failed: string,
  ): Promise<void> {
    const at = this.now().toISOString();
    const kept = (file.routes ?? []).find((r) => r.turnId === turn.id);
    if (kept?.fallback) {
      kept.fallback.failed = failed;
      kept.fallback.pagedAt = at;
    }
    const page: DeskPage = {
      caseId: file.id,
      itemId: item?.id ?? null,
      title: 'Desk: a turn could not be routed',
      message: `Conversation ${file.id}: the router failed on a customer turn and ${what}. Nothing was sent; the card is on top of the desk.`,
    };
    if (!this.deps.page) {
      this.log(`page: nobody is wired to be paged for conversation ${file.id}; the card is on top`);
      return;
    }
    try {
      await this.deps.page(page);
    } catch (error) {
      rethrowObsoleteWork(error);
      this.log(`page: could not page for conversation ${file.id} (${messageOf(error)})`);
    }
  }

  /** Tell a person once per conversation that the customer asked about regulated work. Never throws, and never touches the reply. */
  private async tellOfRegulatedWork(
    file: CaseFile,
    turn: Turn,
    match: string,
    lineSent: boolean,
  ): Promise<void> {
    if (file.facts.some((f) => f.key === REGULATED_NOTICE_FACT && !f.value.endsWith('not told'))) return;
    let note = 'no notifier wired: not told';
    if (this.deps.notify) {
      try {
        await this.deps.notify({
          kind: 'regulated_work',
          caseId: file.id,
          turnId: turn.id,
          match,
          lineSent,
          at: this.now().toISOString(),
        });
        note = 'told';
      } catch (error) {
        rethrowObsoleteWork(error);
        note = `the notification failed (${messageOf(error)}): not told`;
        this.log(`regulated work: nobody could be told about conversation ${file.id} (${messageOf(error)})`);
      }
    }
    recordFact(
      file,
      {
        key: REGULATED_NOTICE_FACT,
        value: `${match} | ${lineSent ? 'the line went' : 'no line went'} | ${note}`,
        source: { kind: 'thread', turnId: turn.id },
        by: DESK_APPROVER,
      },
      this.fileDeps(),
    );
  }

  /**
   * The composer found nothing on the turn to answer beside what is held: nothing goes, and the
   * newest item notes that the customer wrote again, so the silence is a person's to break rather
   * than nobody's. With nothing held and nothing owed, the silence was meant.
   */
  private silentOnHold(
    file: CaseFile,
    partyId: string,
    runId: string,
    calls: ModelCallRecord[],
    composerCalls: number,
    summary: string,
    held: boolean,
  ): DeskResult {
    if (!held)
      return {
        ...this.nothing(
          file,
          partyId,
          runId,
          calls,
          'the turn was answered with silence: the composer found nothing on it the desk may answer; nothing sent',
        ),
        composerCalls,
        summary,
      };
    const why =
      "the customer wrote again and nothing on the turn is the desk's to answer beside what is held for a person; nothing sent";
    const item = customerItems(file).at(-1);
    if (item) noteOnItem(file, item.id, { note: why });
    else this.holdFor(file, 'composer_failed', why);
    return { ...this.nothing(file, partyId, runId, calls, why, 'hold'), composerCalls, summary };
  }

  /**
   * Contract 4's second failure and the composer's fallback route: send nothing, and hold an item
   * of `kind` saying why; a reply the guards refused is flagged as refused (ruling 185) and never
   * kept as a draft. A turn that is positively gas, or positively asbestos, still gets the
   * business's line for it, which answers it rather than promising anything.
   */
  private async heldSilently(
    file: CaseFile,
    partyId: string,
    turn: Turn,
    ctx: RunContext,
    calls: ModelCallRecord[],
    why: string,
    kind: HeldKind,
    composerCalls: number,
    failed?: GuardOutcome,
    summary: string | null = null,
  ): Promise<DeskResult> {
    const party = partyOf(file, partyId)!;
    const runId = ctx.runId;
    // A regulated turn that is neither gas alone nor asbestos alone: neither line would be true, so nothing goes.
    const regulatedTurn = !!regulatedMatch(turn.body);
    const noLine = regulatedTurn ? regulatedWithoutLine('regulated', turn.body) : null;
    const joined = regulatedTurn && !noLine ? this.joinedLate(file, partyId, ctx, calls) : null;
    if (joined) return { ...joined, summary, composerCalls };
    const reason = noLine ? `${why}; ${noLine}` : why;
    const routerFailed = this.fallbackTurns.get(turn.id);
    const refused = kind === 'guards_refused' ? { flag: 'refused_reply' as const } : {};
    if (routerFailed !== undefined) {
      // Ruling 170: the router failed and the fallback route failed too. Held silently, on top, with a page.
      const item = this.holdFor(
        file,
        'router_failed',
        `router_failed: the router could not read this turn (${routerFailed}) and the fallback route failed too (${kind}): ${reason}`,
        { turn, failures: failed?.failures, onTop: true, ...refused },
      );
      await this.pageRouterFailed(file, turn, item, `the fallback route failed too (${kind})`, kind);
    } else this.holdFor(file, kind, reason, { turn, failures: failed?.failures, ...refused });
    // The failed attempt's verdicts stay on the result, so the run shows why nothing went.
    const base = {
      ...this.nothing(file, partyId, runId, calls, reason, 'hold' as const),
      summary,
      composerCalls,
      ...(failed ? { guards: failed.guards } : {}),
    };
    if (!regulatedTurn || noLine) return base;
    const line = await this.line(regulatedLineFor(turn.body) ?? 'gas');
    const kbIds = line.kbId ? [line.kbId] : [];
    const guards = runGuards({
      file,
      party,
      turn,
      reply: line.text,
      factIds: [],
      kbIds,
      kbRows: await this.kbRows(kbIds, [line]),
      fixedLines: [line],
      proposedSubject: null,
      liveQuoteRefs: new Set(),
    });
    const sentLine = await this.sendLine(file, party, turn, line, guards, ctx, calls, kbIds);
    if (!sentLine.ok)
      return { ...base, guards: guards.guards, note: `${why}; gas line not sent: ${sentLine.reason}` };
    this.afterSend(file, partyId, line.text, null, [line]);
    return {
      ...base,
      decision: 'hold',
      channel: sentLine.channel,
      windowState: 'open',
      bubbles: sentLine.bubbles,
      kbIds,
      guards: guards.guards,
      approver: DESK_APPROVER,
      held: heldNow(file),
      delivered: true,
      stageAfter: file.stage,
      landedTurnId: sentLine.turnId,
      note: why,
    };
  }

  /** One fixed line on its own, guarded already, through the gate; the reason when it cannot go. */
  private async sendLine(
    file: CaseFile,
    party: Party,
    turn: Turn,
    line: FixedLine,
    guards: GuardOutcome,
    ctx: RunContext,
    calls: ModelCallRecord[],
    kbIds: string[] = [],
  ): Promise<
    | { ok: true; turnId: string; channel: ReplyChannel; bubbles: RenderedBubble[] }
    | { ok: false; reason: string }
  > {
    const formEmergency = turn.channel === 'form' && !!emergencyIn(turn.body);
    const emergencyChannel = formEmergency
      ? emergencyDelivery({ channel: turn.channel, advice: emergencyIn(turn.body)!.advice }).channel
      : null;
    const sms = party.channels.find((channel) => channel.kind === 'sms');
    const choice = formEmergency
      ? sms
        ? { ok: true as const, channel: emergencyChannel!, address: sms.address }
        : { ok: false as const, reason: 'no SMS address for the form emergency' }
      : chooseChannel(party, turn, this.now());
    if (!choice.ok) return { ok: false, reason: choice.reason };
    const window = windowOf(party, choice.channel, this.now());
    if (window.state === 'shut') return { ok: false, reason: 'window shut' };
    const rendered = render(choice.channel, line.text, {
      name: party.name,
      verbatim: [line.text],
      safety: line.kind === 'emergency' || line.kind === 'safety',
    });
    if (!rendered.ok) return { ok: false, reason: `no render for ${choice.channel}` };
    if (!guards.ok) return { ok: false, reason: guards.failures.join('; ') };
    const sent = await this.send(
      file,
      party,
      {
        channel: choice.channel,
        window,
        bubbles: rendered.bubbles,
        runId: ctx.runId,
        key: `${ctx.turnId}:${line.kind}`,
        attachmentLine: ctx.voiceNoteLine,
        lines: [line],
        factIds: [],
        kbIds,
        calls,
        answers: messagesOf(turn),
      },
      ctx,
    );
    if (!sent.ok) return { ok: false, reason: `refused: ${sent.reason}` };
    return { ok: true, turnId: sent.turnId, channel: sent.channel, bubbles: sent.bubbles };
  }

  /**
   * The call offer's answer (which time suits, the slot booked, the ring now) goes alone after the
   * words composed around it failed and were held: a fixed line never freezes the conversation
   * (ruling 247), and the slot or the ring it reports has already happened.
   */
  /**
   * An emergency written to us (rulings 256, 279): by WhatsApp, SMS or the web form, a leak or flood,
   * a gas smell, electrical danger, a home that cannot be secured, read in code (`emergencyIn`) or by
   * the case router's model as danger now (`judgedDanger`, batch 5). The
   * reply goes at once and alone, with no model writing it: the safety line for it (gas's first), and
   * the push to ring us now on the business's own number (the captain, 26 Oct 2026: "push user to
   * call us just incase ... but still rpoceed with messaging"). With no number of its own, the reply
   * offers to ring them instead where a call can be offered (ruling 256's "Offer then ring"), else it
   * is the safety line alone. Ben is told on a card at the top of his desk that holds nothing: the
   * conversation carries on, and the customer's next message is scoped as any other.
   *
   * Ben's leg is still placed on the customer's yes (the captain, 23 Oct 2026, "(a) Offer then ring"):
   * to the offer, at any hour; after the push to ring us, only when their next message asks us to ring
   * them. A reply that does not take it leaves it, so a later yes to a scoping question never rings.
   *
   * An emergency the call that began the conversation already covered is no emergency (the captain,
   * 26 Oct 2026, `coveredByCall`): the case router's safety and urgency read for it are dropped, and
   * the turn goes on as any other. Null when nothing here applies, or when Ben could not be rung: the
   * turn then goes on as it would have.
   */
  private async emergencyTurn(
    file: CaseFile,
    turn: Turn,
    party: Party,
    ctx: RunContext,
    client: ModelClient,
    calls: ModelCallRecord[],
    runId: string,
  ): Promise<DeskResult | null> {
    if (turn.channel !== 'whatsapp' && turn.channel !== 'sms' && turn.channel !== 'form') return null;
    if (party.role === 'internal') return null;
    const emergency = emergencyIn(turn.body) ?? this.judgedDanger(ctx);
    const covered = !!emergency && coveredByCall(file, emergency, turn.body);
    if (covered) {
      ctx.escalation = ctx.escalation.filter((e) => e !== 'safety' && e !== 'urgent');
      this.log(
        `emergency (${emergency.kind}): the call that began this conversation covered it, so it is scoped`,
      );
    }
    const fresh = covered ? null : emergency;
    const standing =
      turn.channel !== 'form' && file.callOffer?.state === 'offered' && file.callOffer.emergency
        ? file.callOffer
        : null;
    // After the push to ring us, only a turn asking us to ring them takes it: the reading is told no
    // call was offered (`callOfferedAs`), so a yes to something else never rings.
    const answer = standing
      ? offerAnswerOf(
          await this.callReply(file, turn, client, calls, ctx, callOfferedAs(standing)),
          turn.body,
        )
      : null;
    const accepted = !!answer && answer.kind !== 'declined';
    if (!accepted && standing?.ringUs)
      recordDeclined(standing, this.now(), 'left: they did not ask us to ring them', turn.id);
    if (!accepted && !fresh) return null;
    const offerDeps = (await this.callOfferSwitch()).deps;
    const at = this.now();
    const bridgeEmergency = async (): Promise<DeskResult | null> => {
      if (!offerDeps) return null;
      const callbackContext = fresh ? { ...ctx, runId: `${ctx.runId}:emergency_callback` } : ctx;
      const finish = (line: FixedLine, result: DeskResult) =>
        this.offerLineAlone(
          file,
          party,
          turn,
          callbackContext,
          line,
          result,
          [],
          fresh ? 'emergency_callback' : undefined,
        );
      const read = await this.callReplyRead(
        file,
        turn,
        client,
        calls,
        ctx,
        standing ? callOfferedAs(standing) : 'none',
      );
      const requested = offerAnswerOf(read.reply, turn.body);
      if (requested?.kind === 'later') {
        const offer = file.callOffer ?? recordOffer(file, { at, turnId: turn.id, nowOffered: true });
        offer.state = 'offered';
        const taken = await this.callOfferTurn(file, turn, party, offerDeps, {
          answer: requested,
          scoping: null,
          turnKind: 'question',
          stillListing: false,
          busy: false,
        });
        return taken.line
          ? finish(
              taken.line,
              this.nothing(file, party.personId, runId, calls, taken.note ?? 'emergency callback handled'),
            )
          : null;
      }
      this.holdBesideEmergency(file, turn, ctx);
      const rung = offerDeps.acts
        ? await offerDeps.acts
            .ringNow(file, `desk:${file.id}:${turn.id}:call_now`, { emergency: true })
            .catch((error: unknown) => {
              rethrowObsoleteWork(error);
              return { ok: false as const, detail: messageOf(error) };
            })
        : { ok: false as const, detail: 'No call bridge' };
      // A call that does not connect books nothing and raises no card: the chat carries on.
      if (!rung.ok)
        return finish(
          callOfferLine('call_offer_now', EMERGENCY_UNBRIDGED_LINE),
          this.nothing(
            file,
            party.personId,
            runId,
            calls,
            `emergency: Ben could not be rung (${rung.detail})`,
          ),
        );
      const offer = file.callOffer ?? recordOffer(file, { at, turnId: turn.id, nowOffered: true });
      recordRungNow(offer, at, rung.bridgeId, turn.id);
      this.recordCallAction(file, turn, rung.bridgeId);
      return finish(
        callOfferLine('call_offer_now', EMERGENCY_HOLDING_LINE),
        this.nothing(file, party.personId, runId, calls, `emergency bridged to Ben: bridge ${rung.bridgeId}`),
      );
    };
    if (accepted && !fresh) return bridgeEmergency();
    const written = fresh!;
    // Anything graver beside it (a complaint, a legal question) is still Ben's, with no second line.
    this.holdBesideEmergency(file, turn, ctx);
    const number = await this.ringUsNumber();
    const offered = !number && !!offerDeps && turn.channel !== 'form' && !asksForCall(turn.body);
    const stopcock = written.kind === 'water' ? stopcockSentence(file.homes, turn.channel) : null;
    const deliver = (words: string | null): FixedLine => ({
      kind: number || words || !written.safety ? 'emergency' : 'safety',
      text: emergencyDelivery({ channel: turn.channel, advice: written.advice, stopcock: words, number })
        .body,
      kbId: null,
    });
    const line = deliver(stopcock);
    const told = number
      ? 'the safety advice and the push to ring us sent'
      : offered
        ? 'a call with Ben offered now'
        : 'the safety advice sent';
    await this.noteForBen(file, turn, emergencyNote(written.kind, `: ${told}`));
    try {
      await this.deps.emergencyHeard?.(file, turn);
    } catch (error) {
      rethrowObsoleteWork(error);
      this.log(`emergency: others it concerns were not told (${messageOf(error)}); held for Ben`);
      this.holdFor(file, 'callback', emergencyNote(written.kind, ': the landlord could not be told'), {
        turn,
        onTop: true,
      });
    }
    const result = await this.offerLineAlone(
      file,
      party,
      turn,
      ctx,
      line,
      this.nothing(
        file,
        party.personId,
        runId,
        calls,
        `emergency (${written.kind}): ${told}; noted for Ben, and the conversation carries on`,
        ctx.escalation.length ? 'hold' : 'none',
      ),
      written.safety ? [safetyLine(written.safety)] : [],
      undefined,
      stopcock ? deliver(null) : undefined,
    );
    // Gas or asbestos work the turn names beside the emergency gets Ben's line too (ruling 254), on its
    // own after the safety step and never in its place; a gas smell's own line is the safety step itself.
    const regulated =
      written.kind === 'gas' || written.kind === 'carbon_monoxide' ? null : regulatedLineFor(turn.body);
    if (result.delivered && regulated)
      await this.offerLineAlone(
        file,
        party,
        turn,
        { ...ctx, runId: `${ctx.runId}:emergency_regulated` },
        await this.line(regulated),
        result,
        [],
        'emergency_beside',
      );
    if (result.delivered && offerDeps && (offered || number) && turn.channel !== 'form') {
      // An offer already standing is made again for the emergency, its history kept.
      const offer =
        file.callOffer ?? recordOffer(file, { at, turnId: result.landedTurnId ?? null, nowOffered: true });
      offer.state = 'offered';
      offer.offeredAt = at.toISOString();
      offer.offeredTurnId = result.landedTurnId ?? offer.offeredTurnId;
      offer.nowOffered = true;
      offer.emergency = true;
      if (number) offer.ringUs = true;
      else delete offer.ringUs;
    }
    if (asksForCall(turn.body)) {
      const called = await bridgeEmergency();
      if (called) return called;
      this.holdFor(file, 'callback', 'emergency: the customer asked Ben to ring', { turn });
    }
    if (offered)
      return this.offerLineAlone(
        file,
        party,
        turn,
        { ...ctx, runId: `${ctx.runId}:emergency_offer` },
        callOfferLine('call_offer', EMERGENCY_OFFER_LINE),
        result,
        [],
        'emergency_callback',
      );
    return result;
  }

  /** The business's own number for calls, or null when it has none or it could not be read. Never throws. */
  private async ringUsNumber(): Promise<string | null> {
    try {
      return (await this.deps.ringUs?.()) ?? null;
    } catch (error) {
      rethrowObsoleteWork(error);
      this.log(`emergency: the business's own number could not be read (${messageOf(error)})`);
      return null;
    }
  }

  private judgedDanger(ctx: RunContext): Emergency | null {
    const kind = ctx.danger;
    if (!kind) return null;
    return { kind, advice: SAFETY_LINES[kind], safety: kind };
  }

  /** The router's safety and urgency are the emergency path's own; what else it read is held. */
  private holdBesideEmergency(file: CaseFile, turn: Turn, ctx: RunContext): void {
    ctx.escalation = ctx.escalation.filter((e) => e !== 'safety' && e !== 'urgent' && e !== 'low_confidence');
    if (ctx.escalation.length)
      this.holdFor(file, 'router_escalation', `router_escalation: ${ctx.escalation.join(', ')}`, {
        turn,
        onTop: true,
      });
  }

  private async offerLineAlone(
    file: CaseFile,
    party: Party,
    turn: Turn,
    ctx: RunContext,
    line: FixedLine,
    held: DeskResult,
    beside: FixedLine[] = [],
    prompted?: 'emergency_callback' | 'emergency_beside' | 'call_take_back',
    plain?: FixedLine,
  ): Promise<DeskResult> {
    const check = (checked: FixedLine) =>
      runGuards({
        prompted,
        file,
        party,
        turn,
        reply: checked.text,
        factIds: [],
        kbIds: [],
        kbRows: [],
        fixedLines: [checked, ...beside],
        proposedSubject: null,
        liveQuoteRefs: new Set<string>(),
        composed: null,
        shape: null,
      });
    // A line with words of the home's own beside the fixed safety line goes without them rather than
    // not at all, when the guards refuse them.
    if (plain && !check(line).ok) line = plain;
    const guards = check(line);
    const sent = await this.sendLine(file, party, turn, line, guards, ctx, held.calls);
    if (!sent.ok) {
      const what =
        line.kind === 'quote_progress'
          ? 'price status'
          : line.kind === 'escalation_ack'
            ? 'acknowledgement'
            : line.kind === 'safety'
              ? 'safety'
              : 'call offer';
      const why = `the ${what} line did not go alone (${sent.reason})`;
      this.holdFor(file, 'send_refused', `send_refused: ${why}; tell them: ${line.text}`, { turn });
      return {
        ...held,
        decision: 'hold',
        held: heldNow(file),
        note: `${held.note ? `${held.note}; ` : ''}${why}`,
      };
    }
    this.afterSend(file, party.personId, line.text, null, [line, ...beside]);
    return {
      ...held,
      channel: sent.channel,
      windowState: 'open',
      bubbles: sent.bubbles,
      guards: guards.guards,
      approver: DESK_APPROVER,
      held: heldNow(file),
      delivered: true,
      stageAfter: file.stage,
      landedTurnId: sent.turnId,
    };
  }

  /**
   * The customer's messages that landed while this turn's reply was being written, as the result
   * that sends nothing and hands them back as `joined`; null where there are none.
   */
  private joinedLate(
    file: CaseFile,
    partyId: string,
    ctx: RunContext,
    calls: ModelCallRecord[],
  ): DeskResult | null {
    const joined = ctx.lateArrivals?.() ?? [];
    if (!joined.length) return null;
    const note = `${joined.length === 1 ? 'a message' : `${joined.length} messages`} from them landed while this reply was being written, so nothing went: the turn goes to the desk again with ${joined.length === 1 ? 'it' : 'them'} joined, for one reply`;
    return { ...this.nothing(file, partyId, ctx.runId, calls, note), joined: joined.map((t) => t.id) };
  }

  /**
   * The ledger records what the reply asked and thanked for, written from what the business itself
   * said: the composed reply, not the greeting and sign-off the renderer wraps it in. A fixed line
   * that went is recorded by its kind, not by its wording.
   */
  private afterSend(
    file: CaseFile,
    partyId: string,
    said: string,
    proposal: Proposal | null,
    lines: FixedLine[],
    thanksOwed = false,
  ): void {
    const deps = this.fileDeps();
    const party = partyOf(file, partyId)!;
    // The ledger records the question the desk chose to ask (the proposal's subject), never a
    // subject whose word list the sent words happened to match. The call offer's "or photos" is the
    // other road it offers, not a photo asked for: Scoping asks once if they take it (ruling 250).
    const offerLines = lines.filter(isCallOfferLine);
    if (offerLines.length) said = offerLines.reduce((t, l) => t.split(l.text).join('\n'), said);
    if (textAsks(said, 'media')) ledgerAsk(file, 'media', deps);
    const chosen = proposal?.nextQuestion?.subject ?? null;
    // While the carried-address guard stands, a postcode ask is read as the guard reads it.
    const asks = (subject: 'postcode') =>
      carriedAddressGuardOn(file, chosen) ? replyAsksWhere(said) : textAsks(said, subject);
    if (chosen && asksProposed(said, chosen)) {
      ledgerAsk(file, chosen, deps);
      if (proposal?.nextQuestion?.key) ledgerAsk(file, `scope:${proposal.nextQuestion.key}`, deps);
    } else if (asks('postcode')) ledgerAsk(file, 'postcode', deps);
    if (
      proposal?.mentionPhotos &&
      /\b(?:photo|photos|picture|pictures|pic|pics|video|snap|image)s?\b/i.test(said)
    )
      ledgerAsk(file, 'media', deps);
    // The thanks is spent only where the words that went carried one.
    if (
      ((proposal?.thankForMedia || thanksOwed) && /\b(?:thanks?|thank you|cheers|ta)\b/i.test(said)) ||
      lines.some((l) => RE_THANKS_MEDIA.test(l.text))
    ) {
      ledgerAnswered(file, 'media', deps);
      ledgerThanked(file, 'media', deps);
    }
    for (const subject of THANKS_SUBJECTS)
      if (subject !== 'media' && textThanks(said, subject)) ledgerThanked(file, subject, deps);
    if (offerLines.length || offersCall(said)) party.callOffered = true;
    if (lines.some((l) => l.kind === 'move_to_whatsapp')) ledgerAsk(file, MOVE_TO_WHATSAPP_SUBJECT, deps);
    if (lines.some((l) => l.kind === 'same_address')) {
      ledgerAsk(file, 'postcode', deps);
      ledgerAsk(file, SAME_ADDRESS_ASKED, deps);
    }
    if (this.readyToQuote(file) && file.stage === 'scoping')
      setStage(
        file,
        'ready',
        'supported tasks, categories and bounded time assessed with a full postcode',
        deps,
      );
  }

  /**
   * The reviewed rows behind the cited ids. A fixed line resolves from itself: its words came from
   * the reviewed row `fixedLine` read, and the guards' verbatim rail must see the same words either way.
   */
  private async kbRows(ids: string[], fixedLines: FixedLine[] = []): Promise<KbRow[]> {
    if (!ids.length) return [];
    const own = fixedLines
      .filter((f) => f.kbId && ids.includes(f.kbId))
      .map((f) => ({ id: f.kbId!, approvedWords: f.text, reviewed: true }));
    const rest = ids.filter((id) => !own.some((r) => r.id === id));
    if (!rest.length) return own;
    const rows = await (this.deps.kb ?? emptyKb).list();
    return [
      ...own,
      ...rows
        .filter((r) => rest.includes(r.id))
        .map((r) => ({ id: r.id, approvedWords: r.approvedWords, reviewed: true })),
    ];
  }
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The party a person is in control of, when one is: the conversation's copy of who the customer is with. */
function controlOn(file: CaseFile): NonNullable<Party['control']> | null {
  for (const party of file.parties) if (party.control) return party.control;
  return null;
}

function controlRefusal(control: NonNullable<Party['control']>): string {
  return `${control.approver} is in control of this customer since ${control.since} (${control.reason}); nothing automated goes to them until a person switches it back`;
}

/** Why a turn on a held thread went unanswered. */
export function threadHeldNote(by: string | null): string {
  return `${by ?? 'a person'} holds the thread; the agent is muted and nothing automated goes to the customer until it is released`;
}

/** Where a stop arrived, as the hold says it. */
function optOutPlace(channel: Turn['channel']): string {
  return channel === 'call' ? 'on a call' : channel === 'form' ? 'on the web form' : `by ${channel}`;
}

/** The Scoping proposal, the one a reply's ledger and summary are written from; null when Scoping did not run on this turn. */
function scopingProposal(specialists: SpecialistReturn[]): Proposal | null {
  return specialists.find((s) => s.specialist === 'scoping')?.proposal ?? null;
}

/**
 * How a thanks owed now stands against the newest photo or video from this party. `on_time` when
 * the turn itself brought media or the media came in within LATE_MEDIA_MS. `followed` when any
 * message has already gone to the party since it came in. Otherwise the media and when it came, for
 * a thanks that says it is late.
 */
function mediaThanksOf(
  file: CaseFile,
  turn: Turn,
  now: Date,
): 'on_time' | 'followed' | { media: TurnMedia[]; at: Date } {
  if (turn.media.length) return 'on_time';
  const i = file.turns.findLastIndex(
    (t) => t.direction === 'inbound' && t.partyId === turn.partyId && t.media.length > 0,
  );
  const last = file.turns[i];
  if (!last || isTurnOf(last, turn)) return 'on_time';
  if (file.turns.slice(i + 1).some((t) => t.direction === 'outbound' && t.partyId === turn.partyId))
    return 'followed';
  const at = new Date(last.at);
  return now.getTime() - at.getTime() > LATE_MEDIA_MS ? { media: last.media, at } : 'on_time';
}

/** The new work a complaint, refund or trust-doubt message also asked for (ruling 139): a job type Scoping recorded from this very turn. */
function newWorkOnTurn(file: CaseFile, turn: Turn): string | null {
  const job = file.facts.find(
    (f) => f.key === 'job_type' && f.source.kind === 'thread' && f.source.turnId === turn.id,
  );
  return job?.value ?? null;
}

/**
 * The fixed-line-only reason a turn's line is taken from, gravest first: a complaint, a refund or a
 * trust doubt before regulated work, which never stops the conversation (ruling 254).
 */
function gravestFixedLine<T extends HoldException>(raised: readonly T[]): T | null {
  return (
    raised.find((e) => FIXED_LINE_ONLY.has(e) && e !== 'regulated') ??
    raised.find((e) => e === 'regulated') ??
    null
  );
}

/** A price or a cost asked for in the customer's own words. */
const RE_PRICE_ASKED = /\b(?:how much|price|cost|ballpark|rough (?:idea|figure))\b/i;

/**
 * A price asked for on a case with no quote whose job still has no category, after we have already
 * asked about it at least twice: what the job is has not been settled, and the customer is pressing.
 */
function pricePressedOnUnknownJob(file: CaseFile, turn: Turn, route: Route | null): boolean {
  if (file.job.quoteRef || file.facts.some((f) => f.key === 'category' && f.value.trim())) return false;
  if (!route?.exceptions.includes('money') && !RE_PRICE_ASKED.test(turn.body)) return false;
  const asked = file.turns.filter(
    (t) => t.direction === 'outbound' && t.id !== turn.id && /\?/.test(t.body),
  ).length;
  return asked >= 2;
}

/**
 * The reply's bubbles with Ben's gas line in place of the first sentence of its own that turns the gas
 * work down, and any other such sentence gone: the line is said once, where the lead said it, so the
 * reply keeps its bubbles (batch 5's live re-play, 30 Oct 2026: golden 120's line went as a fourth
 * bubble after the lead's three). A reply that never turned the gas down is as it was, and the line
 * goes after it.
 */
function withoutOwnGasRefusal(bubbles: RenderedBubble[], line: string): RenderedBubble[] {
  let placed = false;
  return bubbles
    .map((bubble) => {
      const sentences = sentencesOf(bubble.text);
      if (!sentences.some((sentence) => turnsDownGasWork(sentence))) return bubble;
      const kept = sentences.flatMap((sentence) => {
        if (!turnsDownGasWork(sentence)) return [sentence];
        if (placed) return [];
        placed = true;
        return [line];
      });
      return { ...bubble, text: kept.join(' ') };
    })
    .filter((bubble) => bubble.text.trim());
}

/**
 * Whether a gas turn also asks for work we do, as the router read its asks: an ask that is not the
 * regulated work and names none ("the kitchen worktop replacing" beside "my gas hob disconnecting").
 * That work is the lead's to scope, with Ben's gas line after its reply (ruling 254).
 */
function asksBesideGas(route: Route | null): boolean {
  return !!route?.asks.some(
    (ask) => ask.intent !== 'regulated_work' && !!ask.asked.trim() && !regulatedMatch(ask.asked),
  );
}

/** The work we do that a gas turn also asked for, as Scoping read it, or null. Only where the gas line may go. */
function gasBesideWork(
  scoping: SpecialistReturn | null,
  body: string,
): { match: string; rest: string } | null {
  const h = scoping?.proposal.holds.find((x) => x.reason === 'regulated');
  if (!h?.rest || regulatedWithoutLine('regulated', body)) return null;
  return { match: h.match, rest: h.rest };
}

/** The open held items as a result carries them: a copy, so a later change to the file does not rewrite a result already returned. */
function heldNow(file: CaseFile): HeldItem[] {
  return file.held.map((i) => ({
    ...i,
    approver: { ...i.approver },
    missing: { ...i.missing },
    notes: [...i.notes],
    failures: [...i.failures],
  }));
}

/** A hold reason a fixed line answers. */
function isHoldException(reason: string): reason is HoldException {
  return Object.prototype.hasOwnProperty.call(FIXED_LINE_FOR, reason);
}

/** The turn's failed calls, each carrying the lane whose `calls` hold that very record. */
function failuresWithLanes(watch: TurnModelWatch, specialists: readonly SpecialistReturn[]): RunFailure[] {
  return watch.failedCalls().map(({ failure, record }) => {
    const owner = specialists.find((s) => s.calls.includes(record));
    return owner ? { ...failure, lane: owner.specialist } : failure;
  });
}

/** Every tool call the lanes made on a run, `server.tool` in order, a refused one marked `refused`; empty when none ran. */
function toolsOf(specialists: readonly SpecialistReturn[]): string[] {
  return specialists.flatMap((s) =>
    (s.toolCalls ?? []).map(
      (c) => `${c.server ?? 'none'}.${c.tool}${c.outcome === 'refused' ? ' refused' : ''}`,
    ),
  );
}

/** One line of evidence: the route and the proposal behind a reply. */
function summarise(route: Route, specialists: SpecialistReturn[]): string {
  const p = scopingProposal(specialists);
  const bits = [
    `turn ${route.turnKind}`,
    `intent ${route.intent ?? 'none'} (${route.continuity})`,
    `subjects ${route.subjects.join('+') || 'none'}`,
    `exception ${route.exceptions.join('+') || 'none'}`,
  ];
  if (route.held.length) bits.push(`held ${route.held.map((h) => `${h.intent} (${h.why})`).join('+')}`);
  if (p)
    bits.push(
      `ask ${p.nextQuestion ? `${p.nextQuestion.subject}${p.nextQuestion.unknowns.length ? ' (' + p.nextQuestion.unknowns.join(', ') + ')' : ''}` : 'none'}`,
      `photos ${p.mentionPhotos ? 'mention' : p.thankForMedia ? 'thank' : 'no'}`,
      `ready ${p.ready ? 'yes' : 'no'}`,
    );
  for (const s of specialists) {
    if (s.toolCalls?.length) bits.push(`${s.specialist} tools ${toolCallsLine(s.toolCalls)}`);
    if (s.note) bits.push(s.note);
    if (s.error) bits.push(`${s.specialist} error: ${s.error}`);
  }
  if (route.error) bits.push(`router error: ${route.error}${route.fallback ? ', fallback route' : ''}`);
  return bits.join('; ');
}
