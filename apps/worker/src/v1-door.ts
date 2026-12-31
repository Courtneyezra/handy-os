import { jobFieldKey } from '@handy-os/domain';
/**
 * The door the V1 journeys are played through.
 *
 * Every beat calls the product function that already owns that step: the desk's queue, the price
 * writer, the quote link, customer picks' instant booking and the Feed's claim, the handyman's
 * message, Ben's reply through the one gate. The models are scripted and the providers are in memory. Nothing here calls a live model
 * or a live provider, and a beat the product cannot play from this door throws.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CASE_ROUTER_SYSTEM,
  COMMUNICATION_SYSTEM,
  EXTRACTION_SYSTEM,
  QUOTE_AGENT_SYSTEM,
  QUOTING_INTAKE_SYSTEM,
} from '@handy-os/agents';
import type { AgentMessage, QuoteAgentOutput } from '@handy-os/agents';
import {
  FakeModelClient,
  boundedScope,
  callRepliesRead,
  composerWrites,
  routerReading,
  scopingReading,
} from '@handy-os/agents/testing';
import {
  beginInboundCall,
  closeMaskedSession,
  createDeepgramCallTranscriber,
  openJobMaskedSession,
  onInboundDialEnded,
  placeAssignedCall,
  placeBenCall,
  ringWaitingCall,
  onAssigneeAnswered,
  onAssigneeStatus,
  onOfficeAnswered,
  onBridgeNotice,
  onBridgeWhisper,
  onCustomerAnswered,
  onCustomerDialEnded,
  recordCallRecording,
  noteBridgeRecording,
  receiveEmail,
  receiveForm,
  receiveMessage,
  conversationOf,
  ensureConversation,
  deliveryReported,
  sendHandymanMessage,
  sendMessage,
  setMaskedNumber,
  HANDYMAN_NOTICE_TEMPLATE,
  USE_THE_APP_CALL_LINE,
  USE_THE_APP_LINE,
  callbackFollowUpRun,
} from '@handy-os/comms';
import {
  createFakeProviders,
  createFakeVoiceProvider,
  createFakeTranscriber,
  setTestSetting,
  type FakeProviders,
} from '@handy-os/comms/testing';
import {
  APPROVED_TEMPLATE_SETTING,
  CLAIM_QUESTION,
  JOB_STAGES,
  PICKS_JOB_ALERT_TEMPLATE,
  WATCH_HELD_REASONS,
  partyActor,
  systemActor,
  quoteLinkPath,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting, type Database } from '@handy-os/db';
import type { TestDatabase, SeededBusiness } from '@handy-os/db/testing';
import {
  postcodeLocations,
  CaseFileConflictError,
  allContactStops,
  createCaseFile,
  liftStop,
  checkPersonMessage,
  landPersonMessage,
  listOpenExceptions,
  resolveException,
  markCaseScoped,
  openCaseFileOf,
  raiseAddressMissing,
  raiseAddressOutsideQuote,
  raiseNoBookableDates,
  openEnquiryJob,
  saveCaseFile,
  threadHolds,
  transitionJobStage,
} from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import {
  JOURNEY_MEDIA_DIR,
  V1_MEDIA_DIR,
  V1_RECORDED_DIR,
  type Beat,
  type Journey,
  type JourneyDoor,
  type BeatObservation,
  type ObservedFeedPost,
  type ObservedPricePage,
} from '@handy-os/evals';
import { addIdentifier, createParty, liftOptOut, loadPrincipal, recordOptOut } from '@handy-os/identity';
import {
  completeJob,
  createFakeDocumentStore,
  invoiceBalance,
  invoiceFeePence,
  issueInvoice,
  openCheckout,
  pricedLinesOfQuote,
  recordPaymentRequested,
  applyBalanceOutcome,
  settleCheckout,
  createFakePaymentProvider,
  memoryObjectStore,
} from '@handy-os/money';
import {
  addCompletionPhoto,
  addValidatedCompletion,
  newJob,
  pay,
  REPAIR_LINES,
} from '@handy-os/money/testing';
import {
  assignLead,
  attachClaimCheckout,
  claimJob,
  confirmCustomerCompletion,
  instantBookingPaid,
  instantDays,
  paidDayPicker,
  recordEarlyStartRequest,
  pickPaidDay,
  PicksRefusal,
  proposeExtraWork,
  quotePicksView,
  reportHandymanIll,
  reportProgress,
  requestReturnVisit,
  readFeed,
  startInstantBooking,
  vetHandyman,
  watchStuckWork,
} from '@handy-os/orchestration';
import { addTestHandyman, milesNorth } from '@handy-os/orchestration/testing';
import type { IntakeLine } from '@handy-os/quoting';
import {
  acceptedPriceOf,
  acceptOfferedQuote,
  loadQuoteVersion,
  loadQuoteVersions,
  QUOTE_LINK_RETRY_DELAY_MS,
  recordQuoteOpened,
  redraftAcceptedQuote,
  setQuotingSetting,
} from '@handy-os/quoting';
import { createFakeModel, createFakeRunner, priceTestJob } from '@handy-os/quoting/testing';
import { and, eq } from 'drizzle-orm';
import {
  addDays,
  ukDay,
  holdSlot,
  confirmBooking,
  setStandingDay,
  blockDate,
  dateChangePicker,
  holdDateChange,
  bookCallback,
  confirmDateChange,
  loadJobBooking,
  nextCallbackSlots,
  outOfCallHours,
} from '@handy-os/scheduling';
import { deskFor, workDeskQueue, PRODUCTION_DESK_FLAGS, type DeskWorkerDeps } from './desk-worker';
import type { LeadNudges } from './dbos/lead-nudges';
import { leadScopedTurn } from './lead-agent';
import { runAftercare } from './aftercare';
import { runDayOfJobAsks } from './booking-day-of-job';
import { sendBalanceNotices } from './balance-notice';
import { queueHandlers } from './handlers';
import { ringCallback } from './call-first';
import { draftScopedQuote } from './quote-draft';
import { createWorker, type Worker } from './queue';

const FIXTURE = systemActor('v1-journey');
/** The fake payment provider's webhook, as the quote page records it. */
const PAYMENT_PROVIDER = systemActor('payment-provider');
const TUESDAY = Date.parse('2026-10-06T09:00:00Z');
/** The business's own line in the plays, a pool number no handyman holds: a drama-range mobile, never a person's. */
const MASKED_POOL = '+447700900996';
/** The seeded handyman's masked number in the plays, a pool number: a drama-range mobile, never a person's. */
const HANDYMAN_LINE = '+447700900994';
/** The picks handyman's own masked number, from the same pool. */
const PICKS_LINE = '+447700900993';
/** The cover handyman's masked number of the booking plays, from the same pool. */
const COVER_LINE = '+447700900992';
/** Someone with no live job with the handyman, who has his number from long ago: an invented drama-range mobile. */
const STRANGER_PHONE = '+447700900991';

const PHONE: Record<string, string> = {
  complaint: '+447700900810',
  'aftercare-happy-check': '+447700900812',
  'aftercare-review-and-referral': '+447700900813',
  'aftercare-complaint-chased': '+447700900814',
  'aftercare-failed-completion': '+447700900815',
  'price-haggle': '+447700900811',
};

const INTAKE: IntakeLine[] = [
  {
    lineId: 'line_1',
    title: 'Fix the dripping kitchen tap',
    category: 'plumbing_minor',
    assumptions: ['isolation valve works'],
  },
  { lineId: 'line_2', title: 'Put up three shelves', category: 'shelving' },
];

interface DraftLine {
  lineKey: string;
  description: string;
}

interface Play {
  conversationId: string | null;
  phone: string;
  /** The address the customer emails from, one of their own per play as their phone is. */
  email: string;
  /** The subject of the customer's first email once it is sent, which their later emails answer as `Re:`. */
  emailSubject: string | null;
  partyId: string | null;
  jobId: string | null;
  quoteId: string | null;
  versionId: string | null;
  lines: DraftLine[];
  linkSent: boolean;
  messageText: string | null;
  /** The handyman's request on the last beat was refused, with the reasons he was given. */
  refused: string[] | null;
  /** When the callback the journey agreed starts, as the booking recorded it. */
  agreedCallbackAt: string | null;
  /** The last call the bridge placed in this play, whose outcome each beat reads. */
  lastCallId: string | null;
  /** The calls Ben placed in this play, by the run's name in the journey. */
  placedCalls: Record<
    string,
    {
      bridgeId: string;
      parentCallSid: string;
      placedAt: number;
      conversationId: string;
      jobId: string | null;
    }
  >;
  /** The next model calls that fail, as a gateway failure does: which calls, the status it answered with (none for an answer that did not parse), and how many are left. */
  modelFailure: { on: 'draft' | 'reading'; status: number | null; error: string; left: number } | null;
  /** The model calls the door has failed so far. */
  modelFailuresTaken: number;
  /** The quote versions the customer's jobs held when the case began, and the approved one among them. */
  seeded: { versionId: string; versionIds: string[]; scopeVersion: number } | null;
  /** Ben's redraft of the accepted quote, as far as the journey has taken it. */
  redraft: {
    decision: string | null;
    previewKey: string | null;
    offeredId: string | null;
    offeredPence: number | null;
  };
  /** The booked callback's card, which the worker rings at its time. */
  callbackId: string | null;
  /** How many callbacks the business had booked when the journey began: an earlier journey's, never this one's. */
  bookingsBefore: number;
  /** The provider ids a recorded call was given in this play, by run, so a recording played in parts stays one call. */
  replayedSids: Record<string, Map<string, string>>;
  /** What Ben's answer returned, by run: a recording played in parts dials the customer in its first part. */
  answered: Record<string, string>;
}

interface Wire {
  channel: 'whatsapp' | 'sms' | 'email';
  to: string;
  body: string;
  template: string | null;
}

/** What Ben's recorded call showed (`ben_call`). */
type CallSeen = Pick<
  BeatObservation,
  'recordingNotice' | 'pressOneToConnect' | 'briefSeeded' | 'afterCallSeconds'
>;

/** A recorded Twilio exchange (v1/recorded/<name>/twilio.json). */
interface RecordedTwilio {
  parentCallSid: string;
  callbacks: Array<{ at: number; route: string; fields: Record<string, string | undefined> }>;
  /** Absent when the customer never answered: there is no recording to read. */
  transcribedAt?: number;
  handedToDeskAt?: number;
}

/** Ben's handset in the plays: a drama-range landline, as the call settings hold it. */
const BEN_PHONE = '+441632960811';

const fresh = (): Play => ({
  phone: '',
  email: '',
  emailSubject: null,
  conversationId: null,
  partyId: null,
  jobId: null,
  quoteId: null,
  versionId: null,
  lines: [],
  linkSent: false,
  messageText: null,
  refused: null,
  agreedCallbackAt: null,
  lastCallId: null,
  placedCalls: {},
  modelFailure: null,
  modelFailuresTaken: 0,
  seeded: null,
  redraft: { decision: null, previewKey: null, offeredId: null, offeredPence: null },
  callbackId: null,
  bookingsBefore: 0,
  replayedSids: {},
  answered: {},
});

const scriptRouter = (text: string) => {
  // A plain-words stop (stop-and-opt-out): the classifier is sure it withdraws all contact.
  if (/stop messaging me/i.test(text))
    return routerReading({ communication: { kind: 'all_contact', confidence: 0.99 } });
  if (/It drips when closed/.test(text)) return routerReading({ turnKind: 'answer' });
  if (PRE_QUOTE_CORRECTION.test(text))
    return routerReading({ turnKind: 'answer', scopeAmendment: { words: text } });
  if (/It is the kitchen mixer|Now please/.test(text)) return routerReading({ turnKind: 'answer' });
  if (/\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i.test(text)) return routerReading({ turnKind: 'answer' });
  if (/move the booking|reschedule/i.test(text))
    return routerReading({
      intent: 'changing_booked_date',
      exception: 'date_change',
      turnKind: 'question',
      asks: [{ intent: 'changing_booked_date', words: text }],
    });
  if (/not happy|peeling|sealant|^yes, it has\.?$/i.test(text))
    return routerReading({
      intent: 'complaint_refund_trust',
      exception: 'complaint',
      turnKind: 'complaint',
      asks: [{ intent: 'complaint_refund_trust', words: text }],
    });
  if (/discount|cheaper|best you can|for less/i.test(text))
    return routerReading({
      intent: 'question',
      exception: 'money',
      turnKind: 'question',
      asks: [{ intent: 'question', words: text }],
    });
  return routerReading();
};

/** A customer asking for the price to come down (ruling 277). */
const HAGGLE = /best you can|discount|cheaper|for less/i;

/** Scoping detail before any quote that the live classifiers read as an amendment (the local messaging bench, 22 Oct 2026). */
const PRE_QUOTE_CORRECTION = /two shelves not three|bathroom basin tap as well/i;

/** The burst answering the scoping question on the bench (22 Oct 2026): what the shelves are and where they go. */
const SCOPING_BURST = /They're oak\nabout 90cm each/;

/** The bench's two small jobs in one message (two-small-jobs-one-visit). */
const TWO_SMALL_JOBS = /toilet seat that needs change and a picture/i;

/** The case router's reading of a message (WP1): where it belongs, as sure as a plain message lets it be. */
const scriptCaseReading = (text: string, user: string) => {
  const cases = [...user.split('\nMessage:\n')[0]!.matchAll(/^- (case:[^:\s]+): /gm)].map(
    (match) => match[1]!,
  );
  // After a finished job, as the live router reads a thank-you or a referral beside a case listed as
  // done: the post_job intent on that case, a confident reading.
  const finished = /^- (case:[^:\s]+): [^\n]*, done, finished, last message/m.exec(
    user.split('\nMessage:\n')[0]!,
  )?.[1];
  // A bare thanks names no job and reads below the floor, as the live router reads one: the desk knows
  // it answers the check we sent, from the record, not from the reading.
  if (/^\s*great, thanks\.?\s*$/i.test(text))
    return {
      intent: 'unclear',
      case_id: null,
      urgency: 'none',
      confidence: 0.3,
      entities: { job: null, location: null, when: null },
    };
  if (
    finished &&
    /everything is fine, thanks|finished the bath yesterday|neighbour|covered by your guarantee|workmanship claim|yes, it has/i.test(
      text,
    )
  )
    return {
      // A claim under the guarantee is read as post_job, which the router must still take as a complaint.
      intent: 'post_job',
      case_id: finished,
      urgency: 'none',
      confidence: 0.9,
      entities: { job: null, location: null, when: null },
    };
  // A greeting alone, as the live router read one: nothing to go on, at 0.3 (the local messaging bench, 22 Oct 2026).
  if (/^\s*(?:hi|hello)\s*$/i.test(text))
    return {
      intent: 'unclear',
      case_id: cases.length === 1 ? cases[0]! : null,
      urgency: 'none',
      confidence: 0.3,
      entities: { job: null, location: null, when: null },
    };
  // Follow-ups to the case still being scoped, as the live router read them: unsure between a new
  // enquiry and nothing to go on, naming no case, below the 0.7 floor (the local messaging bench, 22 Oct 2026).
  if (SCOPING_BURST.test(text) || PRE_QUOTE_CORRECTION.test(text))
    return {
      intent: SCOPING_BURST.test(text) ? 'unclear' : 'new_enquiry',
      case_id: null,
      urgency: 'none',
      confidence: SCOPING_BURST.test(text) ? 0.4 : 0.6,
      entities: { job: null, location: null, when: null },
    };
  // The bench's jobs after a vague first message (two-small-jobs-one-visit), as the live router read
  // them: a sure new enquiry naming no case; and "together", unsure, naming none.
  if (TWO_SMALL_JOBS.test(text))
    return {
      intent: 'new_enquiry',
      case_id: null,
      urgency: 'none',
      confidence: 0.9,
      entities: { job: 'toilet seat and picture hanging', location: null, when: null },
    };
  if (/I want them doing together/i.test(text))
    return {
      intent: 'unclear',
      case_id: null,
      urgency: 'none',
      confidence: 0.5,
      entities: { job: null, location: null, when: null },
    };
  const newWork = /\b(?:new|separate|different|another) (?:job|enquiry|work)\b|^Book again\b/i.test(text);
  return {
    intent: /not happy|peeling|sealant|^yes, it has\.?$/i.test(text)
      ? 'complaint'
      : /move the booking|reschedule/i.test(text)
        ? 'booked_job'
        : /discount|cheaper|best you can|for less/i.test(text)
          ? 'quote_followup'
          : cases.length && !newWork
            ? 'unclear'
            : 'new_enquiry',
    case_id: cases.length === 1 && !newWork ? cases[0]! : null,
    urgency: 'none',
    confidence: 0.9,
    entities: { job: null, location: null, when: null },
  };
};

const scriptComposer = (text: string): string => {
  if (/a few jobs to quote/.test(text)) return 'What jobs need doing?';
  if (/metal support bar.*partially snapped/.test(text))
    return 'Sorry to hear about the dip, that sounds annoying!';
  if (/Something is wrong with my kitchen tap/.test(text)) return 'What happens when the tap is shut?';
  if (/Something needs fixing/.test(text)) return 'What needs fixing?';
  if (/single kitchen mixer tap/.test(text)) return 'Thanks for the photo and the details.';
  if (/It keeps dripping when shut/.test(text)) return 'A photo or short video would help if easy.';
  if (/It drips when closed/.test(text)) return 'Thanks, that detail helps.';
  if (/It is the kitchen mixer|Now please/.test(text)) return 'Thanks for that.';
  if (/\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i.test(text)) return 'Thanks, that gives us the job location.';
  if (/fence/i.test(text)) return "Yes, we do fence repairs. What's the postcode for the job?";
  if (/Thursday morning is fine/i.test(text)) return 'Thank you.';
  if (/discount|cheaper|best you can|for less/i.test(text)) return "We can't change the price ourselves.";
  return "Thanks. What's the postcode for the job?";
};

/** The journeys whose scoped case the quote agent drafts (WP5), with the business switched to it. */
const QUOTE_AGENT_JOURNEYS = ['gate-reopens-on-quoter-questions'];

/** The lead agent's case when Ben marked it scoped and no customer message started the turn. */
const SCOPED_TRIGGER = 'Ben marked this case scoped; there is no new message from the customer';

/** The case put back on the gate by the quoter's questions, as the lead agent's case shows it. */
const REOPENED_CASE = "The quoter's questions reopened the gate";

/**
 * The quote agent's first draft of the supplied mixer tap: one question that could change the work
 * (the isolation valve, which reopens the gate) and one that only the handyman needs (the finish).
 */
const REOPENING_DRAFT: QuoteAgentOutput = {
  lines: [
    {
      line_key: null,
      description: 'Fit the customer-supplied kitchen mixer tap',
      hours: 1.5,
      materials: [{ ref: 'sku:MAT-TAP-CART-35', quantity: 1 }],
      confidence: 0.8,
      category: 'plumbing_minor',
      not_included: [],
      assumptions: ['The water can be isolated under the sink'],
    },
  ],
  open_questions: [
    { question: 'Is there an isolation valve under the sink?', impact: 'high', field: 'isolation_valve' },
    { question: 'Should the old tap be left for the customer?', impact: 'low', field: null },
  ],
  no_catalogue_match: [],
  explanation: 'We will take out your old kitchen mixer tap and fit the new one you have bought.',
};

/** The redraft once the customer has answered: the valve is there, and the handyman's question stays. */
const ANSWERED_DRAFT: QuoteAgentOutput = {
  ...REOPENING_DRAFT,
  lines: [
    { ...REOPENING_DRAFT.lines[0]!, line_key: 'line-1', assumptions: ['Isolation valves under the sink'] },
  ],
  open_questions: [REOPENING_DRAFT.open_questions[1]!],
};

/**
 * The quote agent's draft of the dripping mixer tap in the picks journeys: one clear line, nothing
 * left to ask, so its scope is confident and Handy's price is bookable at once.
 */
const CONFIDENT_TAP_DRAFT: QuoteAgentOutput = {
  lines: [
    {
      line_key: null,
      description: 'Repair dripping kitchen mixer tap',
      hours: 1,
      materials: [{ ref: 'sku:MAT-TAP-CART-35', quantity: 1 }],
      confidence: 0.9,
      category: 'plumbing_minor',
      not_included: [],
      assumptions: ['Clear access under the sink'],
    },
  ],
  open_questions: [],
  no_catalogue_match: [],
  explanation: 'We will stop your kitchen mixer tap dripping by fitting a new cartridge.',
  scope_confident: true,
  scope_confidence_reason: 'A dripping mixer tap with clear access is a standard cartridge swap.',
};

/**
 * The quote agent's draft of Gary's rotten decking boards (price-haggle): one clear line, bookable at once.
 * Seven hours is what makes the engine price it at £412, the figure the signed journey's later stages and
 * its old-figure check name.
 */
const CONFIDENT_DECKING_DRAFT: QuoteAgentOutput = {
  lines: [
    {
      line_key: null,
      description: 'Replace about six rotten decking boards',
      hours: 7,
      materials: [],
      confidence: 0.9,
      category: 'general_fixing',
      not_included: [],
      assumptions: ['Easy access from the garden'],
    },
  ],
  open_questions: [],
  no_catalogue_match: [],
  explanation: 'We will replace the six rotten boards on your decking.',
  scope_confident: true,
  scope_confidence_reason: 'Six boards with easy access is a standard decking repair.',
};

/**
 * The quote agent's draft of the boxing-in the customer asks about after an old STOP: one clear line,
 * nothing left to ask, so Handy's price is bookable at once.
 */
const CONFIDENT_BOXING_DRAFT: QuoteAgentOutput = {
  lines: [
    {
      line_key: null,
      description: 'Box in about 1.5m of exposed bathroom pipework and paint it white',
      hours: 2,
      materials: [],
      confidence: 0.9,
      category: 'general_fixing',
      not_included: [],
      assumptions: ['The pipes run along the wall at floor level'],
    },
  ],
  open_questions: [],
  no_catalogue_match: [],
  explanation: 'We will box in the exposed pipework in your bathroom and paint the boxing white.',
  scope_confident: true,
  scope_confidence_reason: 'A short run of boxing-in with its length and finish given is everyday work.',
};

/**
 * The end-to-end journeys: one input type each (WhatsApp text, a photo, the web form, SMS, Ben's
 * call), then customer picks to a paid day booked straight into a handyman's diary.
 */
const E2E_DIARY_JOURNEYS = [
  'e2e-whatsapp-text-to-diary',
  'e2e-whatsapp-photo-to-diary',
  'e2e-web-form-to-diary',
  'e2e-sms-to-diary',
  'e2e-call-answered-by-ben-to-diary',
  'e2e-whatsapp-photo-only-to-diary',
];

/**
 * Customer picks (the founder's decision of 21 Nov 2026): the scoped job's price link goes with
 * nobody approving it, the job posts to the Feed, and a paid instant booking goes straight to the
 * handyman whose diary holds its day.
 * These play on the real clock (`preparePicks`), since the price writer queues the link at once.
 */
/** The booking skill's signed journeys: the price page books a paid day, as the customer picks journeys do. */
const BOOKING_JOURNEYS = [
  'booking-paid-without-date',
  'booking-day-of-job-questions',
  'booking-on-site-amendment',
  'booking-return-visit',
  'booking-handyman-ill',
];

const PICKS_JOURNEYS = [
  'fresh-enquiry-job-pack',
  'customer-asks-about-a-sent-quote',
  'price-haggle',
  'old-stop-new-enquiry',
  'quoted-chat-closes-after-30-days',
  'watch-clears-a-held-card',
  'email-enquiry-quoted-by-email',
  ...BOOKING_JOURNEYS,
  ...E2E_DIARY_JOURNEYS,
];

/**
 * The handymen of the picks journeys, invented: approved by Ben, insured, doing plumbing and general
 * fixing and living near NG1, so each is eligible for the tap job and the boxing-in.
 */
const PICKS_CAST: Record<string, string> = { Dev: 'Dev Example' };

/** A second handyman for the journey whose first one is ill and whose job another takes. */
const COVER_CAST: Record<string, string> = { Callum: 'Callum Example' };

/** Stand-in ContentSids: the door plays the handymen's templates as if Meta had approved them. */
const PICKS_ALERT_SID = `HX${'7'.repeat(32)}`;
const HANDYMAN_NOTICE_SID = `HX${'8'.repeat(32)}`;

type LeadStep = { tools: { name: string; input: Record<string, unknown> }[] } | { final: unknown };
const leadFinal: LeadStep = {
  final: { rationale: 'Answered the turn.', outcome: 'replied', declined: false },
};
const leadSend = (text: string) => ({ name: 'send_message', input: { text, template: null } });
const leadBrief = (n: number, fields: [string, string][]) => ({
  name: 'update_brief',
  input: {
    category: 'tap_replacement',
    fields: Object.fromEntries(
      fields
        .filter(([key]) => !['service_address', 'customer_timeframe'].includes(key))
        .map(([key, value]) => [key, { value, confidence: 0.9, evidence_message: n }]),
    ),
    ...Object.fromEntries(
      fields
        .filter(([key]) => ['service_address', 'customer_timeframe'].includes(key))
        .map(([key, value]) => [key, { value: JSON.parse(value), confidence: 0.9, evidence_message: n }]),
    ),
  },
});

const oddJobsBrief = (n: number, fields: Record<string, string | boolean>) => ({
  name: 'update_brief',
  input: {
    category: 'odd_jobs',
    fields: Object.fromEntries(
      Object.entries(fields).map(([key, value]) => [key, { value, confidence: 0.9, evidence_message: n }]),
    ),
  },
});

/** The lead agent's scripted rounds: what it calls on a customer's words, then its closing answer. */
const scriptLead = (text: string, messages: AgentMessage[], system = ''): LeadStep => {
  const last = messages.at(-1);
  const opening = messages[0]?.role === 'user' ? messages[0].text : '';
  const n = (opening.match(/^\d+\. /gm) ?? []).length;
  const settle = {
    name: 'update_brief',
    input: {
      category: null,
      fields: [],
      settled_questions: [
        ...(/questions the customer has not answered yet: (.*)/.exec(opening)?.[1] ?? '').matchAll(
          /\b(q\d+\.\d+[b-z]?) \(/g,
        ),
      ].map((m) => m[1]!),
    },
  };

  if (last?.role === 'tool_results') {
    const quote = last.results
      .map((r) => {
        try {
          return JSON.parse(r.content) as {
            lines?: { label: string }[];
            paymentSentence?: string | null;
            pageSentences?: { payInFull?: string };
            link?: string;
          };
        } catch {
          return null;
        }
      })
      .find((r) => r?.lines);
    // She takes the price Ben agreed by hand: the desk points at her link (Ben reprices it).
    if (quote && /385 works/i.test(text))
      return { tools: [leadSend(`You can pick a date on your quote link: ${quote.link}`)] };
    // A haggle (ruling 277; the founder, 26 Nov 2026): the price holds, and the only saving named is
    // the one her own page shows, in its own sentence.
    if (quote && HAGGLE.test(text))
      return {
        tools: [
          leadSend(
            ["We can't change the price, it's what the job comes to.", quote.pageSentences?.payInFull ?? '']
              .join(' ')
              .trim(),
          ),
        ],
      };
    if (quote)
      return {
        tools: [
          leadSend(
            `The quote covers ${quote.lines!.map((l) => l.label).join(', ')}. ${quote.paymentSentence} You can accept and pay here: ${quote.link}`,
          ),
        ],
      };
    // A postcode asked before the job is scoped is refused (ruling 264): ask what the gate names first.
    const scopeFirst = last.results
      .map((r) => /the brief still needs \w+ \(([^)]+)\)/.exec(r.content)?.[1])
      .find(Boolean);
    if (scopeFirst)
      return { tools: [leadSend(`Thanks. Just checking, could you tell us: ${scopeFirst.toLowerCase()}?`)] };
    // The bench's reply was refused for its mechanics: the turn is played again on the one case.
    if (TWO_SMALL_JOBS.test(text) && last.results.some((r) => /desk's own mechanics/.test(r.content)))
      return {
        tools: [
          oddJobsBrief(n, { job_type: 'replace toilet seat; hang picture' }),
          leadSend(
            "Happy to do both on one visit. If you can send a quick video of the wall the picture's going on, talking us through it, that helps us price it.",
          ),
        ],
      };
    return leadFinal;
  }
  if (/quote for some jobs I have/i.test(text))
    return { tools: [leadSend("Yes, we can get your jobs quoted. What's the first job you need doing?")] };
  // The bench's own moves (two-small-jobs-one-visit): a split, a services check and the reply that said both.
  if (TWO_SMALL_JOBS.test(text))
    return {
      tools: [
        { name: 'business_facts', input: { topic: 'services' } },
        { name: 'flag_human', input: { reason: 'new_job', note: 'Hang a picture on the wall' } },
        { name: 'offer_call', input: { when: 'now' } },
        leadSend(
          "Thanks for that. I've opened the picture hanging as a separate job, and Ben will confirm whether we can do the toilet seat. Fancy a quick call?",
        ),
      ],
    };
  if (/I want them doing together/i.test(text))
    return {
      tools: [
        { name: 'flag_human', input: { reason: 'new_job', note: 'Hang a picture' } },
        // The seat is still unanswered: asked again, as a reminder. The postcode waits for scoping.
        leadSend(
          'Yes, both on one visit and one quote. Just checking, have you got the new toilet seat already?',
        ),
      ],
    };
  if (/got the new toilet seat/i.test(text))
    return {
      tools: [
        // The customer answered the seat question and gave the postcode and the picture's size: it is settled.
        {
          ...oddJobsBrief(n, {
            postcode: 'NG9 2AB',
            customer_supplies_materials: true,
            [jobFieldKey('job_details', 'replace toilet seat')]: 'a standard toilet seat swap',
            [jobFieldKey('job_details', 'hang picture')]: 'one small frame for the hallway',
          }),
          input: {
            ...oddJobsBrief(n, {
              postcode: 'NG9 2AB',
              customer_supplies_materials: true,
              [jobFieldKey('job_details', 'replace toilet seat')]: 'a standard toilet seat swap',
              [jobFieldKey('job_details', 'hang picture')]: 'one small frame for the hallway',
            }).input,
            settled_questions: [
              ...(/questions the customer has not answered yet: (.*)/.exec(opening)?.[1] ?? '').matchAll(
                /\b(q\d+\.\d+[b-z]?) \(/g,
              ),
            ].map((m) => m[1]!),
          },
        },
        settle,
        { name: 'transition', input: { to_stage: 'ready' } },
        leadSend('Thanks, that gives us the details for your quote.'),
      ],
    };
  if (opening.includes(SCOPED_TRIGGER))
    return {
      tools: [
        settle,
        { name: 'transition', input: { to_stage: 'ready' } },
        leadSend('Thanks for bearing with us. Your quote will follow.'),
      ],
    };
  if (/leaks at the base and I have no idea what kind/i.test(text))
    return {
      tools: [
        leadBrief(n, [
          ['job_type', 'kitchen tap leak'],
          ['postcode', 'NG9 2AB'],
        ]),
        leadSend('Thanks. Is it a mixer with one lever, or two separate taps?'),
      ],
    };
  if (/cannot tell what kind of tap it is/i.test(text))
    return {
      tools: [
        {
          name: 'flag_human',
          input: { reason: 'question_for_ben', note: 'the customer cannot say what kind of tap it is' },
        },
        leadSend('No problem. Could you send a photo of the tap?'),
      ],
    };
  if (/what.*(?:quote|deposit)|how much.*deposit/i.test(text))
    return { tools: [{ name: 'read_quote', input: { quote_ref: null } }] };
  if (/Could you call me/i.test(text))
    return { tools: [{ name: 'offer_call', input: { when: 'now' } }, leadSend('Fancy a quick call?')] };
  if (/voice note/i.test(text))
    return {
      tools: [leadSend("We can't listen to voice notes here. Could you type it out for us?")],
    };
  // A price pressed for before the job is scoped: the scope has stopped converging, so Ben reads a note.
  if (/give a price/i.test(text))
    return {
      tools: [
        {
          name: 'flag_human',
          input: { reason: 'question_for_ben', note: 'a price pressed for on a job that is not clear yet' },
        },
        leadSend("We'd rather not guess at a price without knowing what it is."),
      ],
    };
  // A haggle is the desk's (ruling 277): it reads her own page for what it shows, and nothing goes to Ben.
  if (HAGGLE.test(text)) return { tools: [{ name: 'read_quote', input: { quote_ref: null } }] };
  if (/385 works/i.test(text))
    return {
      tools: [
        {
          name: 'flag_human',
          input: { reason: 'customer_request', note: 'Agreed £385 with Ben by hand: he reprices the quote' },
        },
        { name: 'read_quote', input: { quote_ref: null } },
      ],
    };
  // The aftercare journeys' customer, after a finished job: thanked, with nothing promised and no
  // review asked for (that is the skill's own one message, never the desk's).
  // They answer only in the post_job state, which the system prompt names: a reply that reached any
  // other stage (a scoping enquiry) gets no scripted answer and so fails its checkpoint.
  const afterJob = /^State: post_job /m.test(system);
  if (/looks great, thank you/i.test(text))
    return { tools: [leadSend("That's lovely to hear, thank you for letting us know.")] };
  if (afterJob && /everything is fine, thanks/i.test(text))
    return { tools: [leadSend('Brilliant, thank you for telling us.')] };
  if (afterJob && /neighbour/i.test(text))
    return {
      tools: [leadSend("That's kind of you. She can message us here on WhatsApp and we'll price her job.")],
    };
  // A complaint about work done (the founder, 26 Nov 2026): warm, and with the handyman who did the
  // job when the case says he has it; no time, refund, redo or price.
  if (/not happy|peeling|sealant|^yes, it has\.?$/i.test(text)) {
    const handyman = /has been passed to (\w+), the handyman who did the job/.exec(opening)?.[1];
    return {
      tools: [
        leadSend(
          handyman
            ? `I'm so sorry the sealant hasn't held up. We've passed this to ${handyman}, who did the job and will be in touch.`
            : /passed to the handyman who did the job/.test(opening)
              ? "I'm so sorry the sealant hasn't held up. We've passed this to the handyman who did the job, who will be in touch."
              : "I'm so sorry the sealant hasn't held up. We're looking into it properly.",
        ),
      ],
    };
  }
  if (/Something is wrong with my kitchen tap|Something needs fixing/i.test(text))
    return {
      tools: [
        leadBrief(n, [
          ['job_type', 'kitchen tap repair'],
          ['postcode', 'NG1 1AA'],
        ]),
        leadSend(scriptComposer(text)),
      ],
    };
  if (/swap my kitchen mixer tap/i.test(text))
    return opening.includes(REOPENED_CASE)
      ? {
          tools: [
            leadSend('Thanks. One thing before the quote: is there an isolation valve under the sink?'),
          ],
        }
      : {
          tools: [
            leadBrief(n, [
              ['job_type', 'replace kitchen mixer tap'],
              ['postcode', 'NG9 2AB'],
              ['tap_type', 'mixer'],
              ['under_sink_access', 'yes'],
            ]),
            settle,
            { name: 'transition', input: { to_stage: 'ready' } },
            leadSend('Thanks, that is everything we need. Your quote will follow.'),
          ],
        };
  if (/little valve with a screw slot/i.test(text) && opening.includes(REOPENED_CASE))
    return {
      tools: [
        {
          name: 'update_brief',
          input: {
            category: 'tap_replacement',
            fields: { isolation_valve: { value: true, confidence: 0.9, evidence_message: n } },
          },
        },
        settle,
        { name: 'transition', input: { to_stage: 'ready' } },
        leadSend('Thanks, that settles it. Your quote will follow.'),
      ],
    };
  if (/a few jobs to quote/i.test(text)) return { tools: [leadSend('What jobs need doing?')] };
  // The signed messaging journeys' customers (stop-and-opt-out, old-stop-new-enquiry, emergency-any-hour, goes-quiet-then-returns).
  if (/gutters are overflowing/i.test(text))
    return {
      tools: [
        leadBrief(n, [
          ['job_type', 'clear overflowing front gutters'],
          ['postcode', 'NG10 3PQ'],
        ]),
        leadSend('Thanks Karen. Is it a two-storey house?'),
      ],
    };
  // Gary's decking (price-haggle): everyday work no other category names, scoped in two messages.
  if (/boards on my decking have rotted/i.test(text))
    return {
      tools: [
        oddJobsBrief(n, { job_type: 'replace rotten decking boards', postcode: 'NG6 8PL' }),
        leadSend('Thanks. Roughly how many boards need replacing?'),
      ],
    };
  if (/about six boards/i.test(text))
    return {
      tools: [
        oddJobsBrief(n, {
          job_details__1: 'replace about six rotten decking boards, easy access from the garden',
          // The scoping question the lead was told to ask for this job: how many boards.
          board_count__ae00c9dbc33a3a7: 'six',
          customer_supplies_materials: false,
        }),
        leadSend(
          'Thanks. If you can send a quick video of the decking, talking us through it, that helps us price it.',
        ),
      ],
    };
  if (/can't film it/i.test(text))
    return {
      tools: [
        settle,
        { name: 'transition', input: { to_stage: 'ready' } },
        leadSend('No problem, that is everything we need. Your quote will follow.'),
      ],
    };
  // Boxing in pipework is everyday work no other category names (odd_jobs), never a tap job.
  if (/boxing in some exposed pipes/i.test(text))
    return {
      tools: [
        oddJobsBrief(n, { job_type: 'box in exposed bathroom pipework', postcode: 'NG11 8DR' }),
        leadSend('Thanks Nadia. Roughly how long is the run of pipe?'),
      ],
    };
  // Her answer to the one question (ruling 268): the brief is settled, the case ready, the quote to follow.
  if (/metre and a half.*painted white/i.test(text))
    return {
      tools: [
        // What the job involves, and her "painted white please" read as ours to supply and finish.
        oddJobsBrief(n, {
          job_details__1: 'box in about 1.5 metres of exposed bathroom pipework, painted white',
          customer_supplies_materials: false,
        }),
        settle,
        { name: 'transition', input: { to_stage: 'ready' } },
        // No first name: her last reply used it (never in two replies in a row, the founder, 26 Nov 2026).
        leadSend('Thanks, that is everything we need. Your quote will follow.'),
      ],
    };
  if (/back gate is hanging off/i.test(text))
    return {
      tools: [
        leadBrief(n, [['job_type', 'rehang back gate']]),
        leadSend('Sorry to hear about the gate. Is it the hinges that have gone, or the post?'),
      ],
    };
  if (/felt on my shed roof is torn/i.test(text))
    return {
      tools: [
        leadBrief(n, [
          ['job_type', 'refelt shed roof'],
          ['postcode', 'NG12 5GH'],
        ]),
        leadSend('Thanks Fiona. Roughly what size is the shed?'),
      ],
    };
  if (/about 8 by 6/i.test(text))
    return {
      tools: [leadBrief(n, [['shed_size', '8x6 ft, boarding sound']]), leadSend('Thanks, that helps.')],
    };
  if (/come back to you next month/i.test(text))
    return { tools: [leadSend('No problem Fiona, whenever suits.')] };
  if (/ready to go ahead with the shed roof/i.test(text))
    // No first name: the last reply used it (never in two replies in a row, the founder, 26 Nov 2026).
    return { tools: [leadSend("Great, thanks. We'll get the shed roof quote ready for you.")] };
  if (/my son sent that/i.test(text))
    return {
      tools: [
        leadSend(
          'No problem at all, thanks for letting us know. Does it drip from the spout or round the base?',
        ),
      ],
    };
  if (/metal support bar.*partially snapped/i.test(text))
    return {
      tools: [
        leadBrief(n, [['job_type', 'bed frame repair and dripping tap']]),
        // The postcode waits until the jobs are scoped (ruling 264).
        leadSend('Sorry to hear about the dip. Is the kitchen tap a mixer, a pillar or a monobloc?'),
      ],
    };
  if (/single-lever mixer/i.test(text))
    return {
      tools: [
        leadBrief(n, [
          ['postcode', 'NG9 2AB'],
          ['tap_type', 'mixer'],
          ['under_sink_access', 'yes'],
        ]),
        settle,
        { name: 'transition', input: { to_stage: 'ready' } },
        {
          name: 'flag_human',
          input: {
            reason: 'question_for_ben',
            note: 'Confirm placement of the NG9 service postcode before offering the work',
          },
        },
        leadSend('Thanks, that is everything we need. Your quote will follow.'),
      ],
    };
  if (/kitchen tap drips/i.test(text))
    return {
      tools: [
        leadBrief(n, [['job_type', 'replace kitchen tap']]),
        leadSend('Thanks. Is it a mixer tap with one lever?'),
      ],
    };
  if (/fence/i.test(text))
    return {
      tools: [
        { name: 'business_facts', input: { topic: 'services' } },
        leadSend("Yes, we do fence repairs. What's the postcode for the job?"),
      ],
    };
  if (/Here you go.*side gate/i.test(text)) return { tools: [leadSend('Thanks, that helps with access.')] };
  if (/Thursday morning is fine/i.test(text)) return { tools: [leadSend('Thank you.')] };
  if (/floating shelves/i.test(text))
    return { tools: [leadSend("Happy to help with the shelves. What's the postcode for the job?")] };
  if (PRE_QUOTE_CORRECTION.test(text))
    return { tools: [leadSend('Got it, two shelves on a brick wall. Are you supplying the shelves?')] };
  if (SCOPING_BURST.test(text))
    return {
      tools: [
        leadSend(
          'Thanks, oak shelves about 90cm each on the chimney breast. Is that wall plasterboard, brick or block?',
        ),
      ],
    };
  const postcode = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i.exec(text)?.[0];
  const fields: [string, string][] = [];
  if (postcode) fields.push(['postcode', postcode]);
  if (/mixer/i.test(text)) fields.push(['tap_type', 'mixer']);
  if (/access under the sink|can get under the sink/i.test(text)) fields.push(['under_sink_access', 'yes']);
  if (/tap|kitchen mixer/i.test(text)) fields.push(['job_type', 'dripping kitchen tap']);
  if (/single kitchen mixer tap/i.test(text)) fields.push(['job_type', 'replace supplied kitchen mixer tap']);
  if (/24 Fiction Lane/.test(text))
    fields.push([
      'service_address',
      JSON.stringify({ line1: '24 Fiction Lane', town: 'Nottingham', postcode: 'NG1 1AA' }),
    ]);
  if (/No rush, any time in the next couple of weeks/.test(text))
    fields.push([
      'customer_timeframe',
      JSON.stringify({
        urgency: 'next_two_weeks',
        byDate: null,
        label: 'No rush, any time in the next couple of weeks.',
      }),
    ]);
  const ready =
    /single kitchen mixer tap|It keeps dripping when shut|It is the kitchen mixer|The job is at|clip-on kind/i.test(
      text,
    );
  return {
    tools: [
      ...(fields.length ? [leadBrief(n, fields)] : []),
      ...(ready ? [settle, { name: 'transition', input: { to_stage: 'ready' } }] : []),
      leadSend(
        ready
          ? /It keeps dripping when shut/.test(text)
            ? 'A photo or short video would help if easy.'
            : 'Thanks, that gives us the details for your quote.'
          : /It drips when closed/i.test(text)
            ? 'Thanks, that detail helps.'
            : /^(?:hi|hello)$/i.test(text)
              ? 'Hi, what work do you need doing?'
              : "Thanks. What's the postcode for the job?",
      ),
    ],
  };
};

/** A door on one seeded business. `admin` reads past row-level security, so every query names the business. */
export function createV1Door(
  db: Database,
  business: SeededBusiness,
  admin: TestDatabase['admin'],
  options: {
    receive?: typeof receiveMessage;
    /** The quote goes as the desk's own reply on the turn it is approved, as in production (founder, 26 Nov 2026). */
    quoteAsReply?: boolean;
  } = {},
): JourneyDoor {
  const recordInbound = options.receive ?? receiveMessage;
  const quoteAsReply = options.quoteAsReply ?? false;
  const providers: FakeProviders = createFakeProviders();
  /** The picks journey's handymen, by first name, to their party ids; and back. */
  const cast = new Map<string, string>();
  const castNames = new Map<string, string>();
  const voice = createFakeVoiceProvider();
  const clock = { ms: TUESDAY };
  const now = () => new Date(clock.ms);
  const bridge = { publicBaseUrl: 'https://api.handy.example.invalid', voice, providers };
  /** One provider for the queue's work and the payment beats, so a balance asked for is the one paid. */
  const payments = createFakePaymentProvider({ now });
  const mediaStore = memoryObjectStore({ durability: 'stored' });
  const providerMedia = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const media = {
    store: mediaStore,
    provider: {
      read: async (ref: string) => {
        const object = providerMedia.get(ref);
        if (!object) throw new Error('scripted customer media unavailable');
        return object;
      },
    },
  };
  let currentText = '';
  let journeyId = '';
  // Unknown until the first journey sets it: the business starts on the default drafter.
  let quoteAgentOn: boolean | null = null;
  let benReplies = 0;
  let phones = 820;
  let play = fresh();
  /** How the journey's customer opens an email: their name and the first email's subject. */
  const opening: { name: string; subject: string | null } = { name: '', subject: null };
  /** What Ben's call on this beat showed, for the beat's checkpoints. */
  let lastCall: CallSeen | null = null;
  /** What a text or a call to the handyman's masked number on this beat did (WP6). */
  let masked: Pick<BeatObservation, 'relayedTo' | 'maskedCall' | 'toldToUseApp'> | null = null;
  /** The finished job whose handyman a complaint goes to, in the complaint journey. */
  let finishedJobId: string | null = null;
  let finishedPartyId: string | null = null;
  let completionConfirmed = false;
  let handymanMessages = 0;
  /**
   * Whether this model call is one the journey armed to fail: the quoting specialist's calls for a
   * `draft`, or the desk's reading of what the customer's message asks for `reading`.
   */
  const failsHere = (on: 'draft' | 'reading', system: string) =>
    !!play.modelFailure &&
    play.modelFailure.left > 0 &&
    play.modelFailure.on === on &&
    (on === 'reading'
      ? system === COMMUNICATION_SYSTEM
      : system.startsWith(QUOTING_INTAKE_SYSTEM.slice(0, 40)) || system.startsWith(QUOTE_AGENT_SYSTEM));
  /** The armed call fails as the model gateway's do: with its HTTP status, or none for an answer that did not parse. */
  const takeFailure = () => {
    const failure = play.modelFailure!;
    failure.left -= 1;
    play.modelFailuresTaken += 1;
    return { error: failure.error, status: failure.status };
  };
  const client = new FakeModelClient({
    router: callRepliesRead({}, (call) =>
      failsHere('reading', call.system)
        ? takeFailure()
        : call.system === CASE_ROUTER_SYSTEM
          ? scriptCaseReading(currentText, call.user)
          : call.system === COMMUNICATION_SYSTEM && PRE_QUOTE_CORRECTION.test(currentText)
            ? { communication: { kind: 'none', confidence: 1 }, scopeAmendment: true }
            : scriptRouter(currentText),
    ),
    specialist: (call) => {
      if (failsHere('draft', call.system)) return takeFailure();
      // The mistaken-STOP fixture must answer the brief extraction separately from scoping.
      if (call.system === EXTRACTION_SYSTEM && call.user.includes('Hi, my kitchen tap drips all the time.')) {
        if (call.user.startsWith('Choose the job category')) return { category: 'tap_replacement' };
        return {
          statements: [
            { message: 1, fact: 'kitchen tap drips', kind: 'job_detail', recorded_as: 'job_type' },
            { message: 1, fact: 'NG9 1AB', kind: 'job_detail', recorded_as: 'postcode' },
          ],
          fields: [
            { key: 'postcode', value: 'NG9 1AB', basis: 'said', message: 1 },
            { key: 'job_type', value: 'repair dripping tap', basis: 'said', message: 1 },
          ],
          flags: [],
          counts: [],
          terms: [{ fact: 'room', value: 'kitchen', basis: 'said', message: 1 }],
        };
      }
      // Her answer to the one question (old-stop-new-enquiry): what the boxing-in involves, ours to supply.
      if (call.system === EXTRACTION_SYSTEM && /metre and a half.*painted white/i.test(call.user)) {
        if (call.user.startsWith('Choose the job category')) return { category: 'odd_jobs' };
        return {
          statements: [
            {
              message: 2,
              fact: 'about 1.5 metres, painted white',
              kind: 'job_detail',
              recorded_as: 'job_details__1',
            },
          ],
          fields: [
            {
              key: 'job_details__1',
              value: 'box in about 1.5 metres of exposed bathroom pipework, painted white',
              basis: 'said',
              message: 2,
            },
            { key: 'customer_supplies_materials', value: false, basis: 'hedged', message: 2 },
          ],
          flags: [],
          counts: [],
          terms: [],
        };
      }
      // Gary's decking (price-haggle): the extractor reads the second message as the job's details.
      if (call.system === EXTRACTION_SYSTEM && /about six boards/i.test(call.user)) {
        if (call.user.startsWith('Choose the job category')) return { category: 'odd_jobs' };
        return {
          statements: [
            {
              message: 2,
              fact: 'about six rotten boards',
              kind: 'job_detail',
              recorded_as: 'job_details__1',
            },
          ],
          fields: [
            {
              key: 'job_details__1',
              value: 'replace about six rotten decking boards, easy access from the garden',
              basis: 'said',
              message: 2,
            },
            { key: 'customer_supplies_materials', value: false, basis: 'hedged', message: 2 },
          ],
          flags: [],
          counts: [],
          terms: [],
        };
      }
      if (call.system.startsWith(QUOTE_AGENT_SYSTEM)) {
        if (/bathroom pipework/i.test(call.user)) return CONFIDENT_BOXING_DRAFT;
        if (/decking/i.test(call.user)) return CONFIDENT_DECKING_DRAFT;
        if (PICKS_JOURNEYS.includes(journeyId)) return CONFIDENT_TAP_DRAFT;
        return call.user.includes('customer_answers') ? ANSWERED_DRAFT : REOPENING_DRAFT;
      }
      // The recorded call-first lead (v1/recorded/call-first-lead): the customer's own words.
      if (call.system.includes('completed call with Ben') && call.user.includes("I'm Priya"))
        return {
          facts: { name: 'Priya', postcode: 'NG9 3QF', job: 'Two fence panels came down', fit: 'clear' },
          evidence: {
            name: "I'm Priya.",
            postcode: "It's NG9 3QF.",
            job: 'Two fence panels came down',
          },
          fitEvidence: 'we can do that in NG9 3QF',
        };
      if (call.system.includes('completed call with Ben'))
        return {
          facts: { name: 'Alex', postcode: 'NG9 2AB', job: 'leaking kitchen tap', fit: 'clear' },
          evidence: { name: 'I am Alex.', postcode: 'The postcode is NG9 2AB.', job: 'leaking kitchen tap' },
          fitEvidence: 'Yes, we can take that tap job in NG9 2AB.',
        };
      if (call.tools?.some((tool) => tool.name === 'submit_build'))
        return {
          tool: 'submit_build',
          input: {
            lines: [
              {
                lineIndex: 0,
                time: { minutes: 60, confidence: 'high', rangeMinutes: [45, 80] },
                materials: [{ skuCode: 'MAT-TAP-CART-35', quantity: 1 }],
              },
            ],
          },
        };
      if (call.user.startsWith('Customer:') && /got the new toilet seat/i.test(currentText))
        return {
          lines: ['Replace toilet seat', 'Hang picture'].map((title) => ({
            title,
            category: 'general_fixing',
            qty: 1,
            detail: null,
            assumptions: [],
            notIncluded: [],
          })),
          missing: [],
        };
      if (call.user.startsWith('Customer:') && /bathroom pipework/i.test(call.user))
        return {
          lines: [
            {
              title: 'Box in exposed bathroom pipework',
              category: 'general_fixing',
              qty: 1,
              detail: 'About 1.5m, painted white',
              assumptions: [],
              notIncluded: [],
            },
          ],
          missing: [],
        };
      if (call.user.startsWith('Customer:') && /decking/i.test(call.user))
        return {
          lines: [
            {
              title: 'Replace rotten decking boards',
              category: 'general_fixing',
              qty: 1,
              detail: 'About six boards',
              assumptions: [],
              notIncluded: [],
            },
          ],
          missing: [],
        };
      if (call.user.startsWith('Customer:'))
        return {
          lines: [
            {
              title: /single kitchen mixer tap/.test(currentText)
                ? 'Replace supplied kitchen mixer tap'
                : 'Fix the dripping kitchen tap',
              category: 'plumbing_minor',
              qty: 1,
              detail: null,
              assumptions: ['isolation valve works'],
              notIncluded: [],
            },
          ],
          missing: [],
        };
      if (/a few jobs to quote|metal support bar.*partially snapped/.test(currentText)) {
        const described = /partially snapped/.test(currentText);
        return scopingReading({
          facts: described
            ? [
                { key: 'job_type', value: 'bed frame repair and dripping tap' },
                {
                  key: 'job_detail',
                  value: 'Metal support bar partially snapped, causing a dip; tap dripping',
                },
              ]
            : [],
          assessment: {
            ...boundedScope,
            decision: 'ask_one_question',
            unknowns: [
              {
                key: described ? 'postcode' : 'requested-work',
                detail: described ? 'full postcode' : 'what work is needed',
                affects: ['price'],
              },
            ],
          },
          answeredSubjects: described ? ['job'] : [],
        });
      }
      if (
        /Something (?:is wrong with my kitchen tap|needs fixing)|Can you just give a price/.test(currentText)
      ) {
        const unidentified = /Something needs fixing|Can you just give a price/.test(currentText);
        return scopingReading({
          assessment: {
            ...boundedScope,
            decision: 'ask_one_question',
            reasons: ['A material detail is missing before estimating the work'],
            lines: [],
            unknowns: [
              {
                key: unidentified ? 'requested-work' : 'tap-symptom',
                detail: unidentified ? 'what needs fixing' : 'what happens when the tap is shut',
                affects: ['duration', 'skills'],
              },
            ],
          },
          facts: [
            ...(/Text only please\./.test(currentText) ? [{ key: 'prefers_text', value: 'true' }] : []),
            { key: 'job_type', value: unidentified ? 'unspecified repair' : 'kitchen tap repair' },
            ...(/NG1 1AA/.test(currentText) ? [{ key: 'location', value: 'NG1 1AA' }] : []),
          ],
          answeredSubjects: ['job'],
        });
      }
      return scopingReading({
        ...(/No rush, any time in the next couple of weeks\./.test(currentText)
          ? {
              customerTimeframe: {
                urgency: 'next_two_weeks',
                byDate: null,
                label: 'No rush, any time in the next couple of weeks.',
              },
            }
          : {}),
        facts: [
          ...(/Text only please\./.test(currentText) ? [{ key: 'prefers_text', value: 'true' }] : []),
          {
            key: 'job_type',
            value: /fence/i.test(currentText)
              ? 'fence panel'
              : /single kitchen mixer tap/.test(currentText)
                ? 'replace supplied kitchen mixer tap'
                : 'dripping kitchen tap',
          },
          ...(/\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i.test(currentText)
            ? [{ key: 'location', value: currentText.match(/\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i)![0] }]
            : []),
        ],
        ...(currentText.includes('24 Fiction Lane')
          ? {
              facts: [
                { key: 'job_type', value: 'dripping kitchen tap' },
                { key: 'location', value: 'NG1 1AA' },
                {
                  key: 'service_address',
                  value: JSON.stringify({
                    line1: '24 Fiction Lane',
                    town: 'Nottingham',
                    postcode: 'NG1 1AA',
                  }),
                },
              ],
            }
          : {}),
        answeredSubjects: /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i.test(currentText)
          ? ['job', 'postcode']
          : ['job'],
      });
    },
    composer: (call) =>
      composerWrites(
        /metal support bar.*partially snapped/.test(currentText) &&
          call.user.includes('required scoping question missing')
          ? "Sorry to hear about the dip. What's the full postcode for the job?"
          : scriptComposer(currentText),
      ),
    lead: ({ messages, system }) => scriptLead(currentText, messages ?? [], system),
  });
  const deskDeps: DeskWorkerDeps = {
    publicBaseUrl: 'https://quotes.example.invalid',
    media,
    providers,
    now,
    bridge,
    desk: {
      client,
      scoping: {
        describe: async () =>
          /single kitchen mixer tap/.test(currentText)
            ? {
                ok: true,
                description: 'A single kitchen mixer tap with the supplied replacement',
                confidence: 'high',
                model: 'scripted-vision',
                usage: null,
                durationMs: 0,
              }
            : { ok: false, reason: 'No scripted description for this attachment' },
      },
    },
    // The gate journeys' NG9 address and old-stop-new-enquiry's NG11 one are placed, so a passed gate
    // tells the customer the quote will follow; fresh-enquiry-unplaced-location's is not placed, and its
    // quote goes all the same.
    locatePostcode: postcodeLocations(
      JSON.stringify(
        Object.fromEntries(
          ['NG1 1AA', 'NG6 8PL', 'NG9 1AB', 'NG9 2AB', 'NG10 3PQ', 'NG11 8DR'].map((code) => [
            code,
            milesNorth(0),
          ]),
        ),
      ),
    ),
    // As the production worker runs it: each burst is put on a case first, SMS and email included (the founder's decision of 18 Nov 2026).
    ...PRODUCTION_DESK_FLAGS,
    // The V1 copies send the link at a beat of their own; the signed journeys are played with it on (`DeskWorkerDeps.quoteAsReply`).
    quoteAsReply: quoteAsReply,
  };
  const worker: Worker = createWorker({
    db,
    handlers: queueHandlers({
      db,
      // Ben's mark runs the lead agent's scoped turn, as the production worker does.
      scopedCase: () => (context, caseFileId, releasedItemId) =>
        leadScopedTurn(
          db,
          context,
          (assertCurrent) => deskFor(db, context, { ...deskDeps, assertCurrent }),
          now,
        )(caseFileId, releasedItemId),
      providers,
      comms: { providers },
      payments,
      bridge,
      // The plays run no reminder clock: a schedule a follow-up asks for starts and never falls due.
      leadNudges: () => ({
        start: async () => ({}) as Awaited<ReturnType<LeadNudges['start']>>,
        cancel: async () => {},
        handle: () => {
          throw new Error('the plays keep no reminder schedule');
        },
      }),
    }),
    clock: now,
  });

  const nextPhone = () => `+447700900${phones++}`;
  // Delivery fixtures need a session because no handyman template is approved.
  const openHandymanSession = (phone: string) =>
    receiveMessage(
      db,
      business,
      {
        channel: 'whatsapp',
        from: `whatsapp:${phone}`,
        to: `whatsapp:${business.businessPhone}`,
        body: 'Ready for job updates.',
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now },
    );

  /**
   * The customer's email as the provider keeps it, then taken in by its id as Resend's webhook has it
   * taken in: the first opens the thread under the journey's subject, and each later one answers it.
   */
  const emailFromCustomer = (
    emailId: string,
    text: string,
    attachments: ReadonlyArray<{ contentType: string; name: string; size: number }>,
  ) => {
    const subject = play.emailSubject ? `Re: ${play.emailSubject}` : (opening.subject ?? 'Enquiry');
    play.emailSubject ??= subject;
    providers.email.inbox.set(emailId, {
      id: emailId,
      from: `${opening.name} <${play.email}>`,
      to: [business.businessEmail],
      subject,
      text,
      html: null,
      headers: {},
      messageId: `<${emailId}@mail.example.invalid>`,
      attachments: attachments.map((a, index) => ({
        id: `a${index + 1}`,
        filename: a.name,
        contentType: a.contentType,
        size: a.size,
        inline: false,
      })),
    });
    return receiveEmail(db, business, { emailId }, { email: providers.email, now });
  };

  const customer = async (
    text: string,
    channel: 'whatsapp' | 'sms' | 'email' | 'form',
    attachments: string[] = [],
    burst: string[] = [],
  ): Promise<void> => {
    if (burst.length && channel !== 'whatsapp') throw new Error('a burst is WhatsApp messages');
    // A burst is read as one: the scripted readings see its messages as the router and the desk join them.
    currentText = [text, ...burst].join('\n');
    // An email is read back from the provider by its id, attachments included, as Resend's webhook is.
    const emailId = `em_${randomUUID()}`;
    const inbound = attachments.map((name, index) => {
      const contentType = name.endsWith('.jpg')
        ? 'image/jpeg'
        : name.endsWith('.mp4')
          ? 'video/mp4'
          : name.endsWith('.ogg')
            ? 'audio/ogg'
            : 'image/png';
      const ref =
        channel === 'email'
          ? `resend/emails/${emailId}/attachments/a${index + 1}`
          : `scripted/${randomUUID()}/${name}`;
      const bytes = new Uint8Array(
        readFileSync(join(existsSync(join(V1_MEDIA_DIR, name)) ? V1_MEDIA_DIR : JOURNEY_MEDIA_DIR, name)),
      );
      providerMedia.set(ref, { bytes, contentType });
      return { contentType, ref, name, size: bytes.length };
    });
    const prefix = channel === 'whatsapp' ? 'whatsapp:' : '';
    const arrived =
      channel === 'form'
        ? await receiveForm(
            db,
            business,
            { submissionId: randomUUID(), phone: play.phone, message: text },
            { now },
          )
        : channel === 'email'
          ? await emailFromCustomer(emailId, text, inbound)
          : await recordInbound(
              db,
              business,
              {
                channel,
                from: `${prefix}${play.phone}`,
                to: `${prefix}${business.businessPhone}`,
                body: text,
                media: inbound.map(({ contentType, ref }) => ({ contentType, ref })),
                providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
              },
              { now },
            );
    if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
    play.partyId = arrived.partyId;
    // The rest of a burst lands a few seconds apart, before the quiet window lets anything read it.
    for (const more of burst) {
      clock.ms += 2_500;
      const next = await recordInbound(
        db,
        business,
        {
          channel: 'whatsapp',
          from: `whatsapp:${play.phone}`,
          to: `whatsapp:${business.businessPhone}`,
          body: more,
          media: [],
          providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
        },
        { now },
      );
      if (next.outcome !== 'recorded') throw new Error(`the message was ${next.outcome}`);
    }
    for (let pass = 0; pass < 3; pass++) {
      const done = await workDeskQueue(db, business, deskDeps);
      const failed = done.turns.find((turn) => turn.outcome.outcome === 'failed');
      if (failed) throw new Error('the desk failed the turn');
      if (!done.turns.some((turn) => turn.outcome.outcome === 'waiting')) {
        const held = await withBusiness(db, business, (scope) => openCaseFileOf(scope, arrived.partyId));
        if (held?.jobId) play.jobId = held.jobId;
        return;
      }
      clock.ms += 10_000;
    }
    throw new Error('the desk was still waiting after three passes');
  };

  const replyAsBen = async (journeyId: string, text: string): Promise<void> => {
    const partyId = play.partyId;
    if (!partyId) throw new Error('Ben has nobody to reply to');
    const approver = partyActor(business.parties.operator);
    const held = await withBusiness(db, business, (scope) => openCaseFileOf(scope, partyId));
    if (!held) throw new Error('Ben has no open conversation to reply on');
    const checked = checkPersonMessage({
      file: held.file,
      partyId,
      words: text,
      sender: 'desk.human_reply',
      approver,
      now: now(),
    });
    if (!checked.ok) throw new Error(checked.failures.join('; '));
    benReplies += 1;
    const idempotencyKey = `v1:ben:${journeyId}:${benReplies}`;
    const sent = await sendMessage(
      db,
      business,
      {
        sender: 'desk.human_reply',
        approver,
        toPartyId: partyId,
        body: text,
        idempotencyKey,
        ...(held.jobId ? { jobId: held.jobId } : {}),
      },
      { providers, now },
    );
    if (sent.outcome !== 'sent') throw new Error(`Ben's reply was ${sent.outcome}`);
    const channel =
      sent.channel === 'whatsapp' || sent.channel === 'sms' || sent.channel === 'email'
        ? sent.channel
        : checked.channel;
    for (let attempt = 0; attempt < 2; attempt++) {
      const current =
        attempt === 0 ? held : await withBusiness(db, business, (scope) => openCaseFileOf(scope, partyId));
      if (!current) throw new Error('the conversation closed before the reply was recorded');
      const landed = landPersonMessage(
        {
          file: current.file,
          partyId,
          approver,
          channel,
          window: checked.window,
          bubbles: checked.bubbles,
          turnId: sent.turnId,
          sendId: idempotencyKey,
        },
        { now },
      );
      if (!landed.ok) throw new Error(landed.reason);
      try {
        await withBusiness(db, business, (scope) =>
          saveCaseFile(scope, current, { by: approver, now: now() }),
        );
        return;
      } catch (error) {
        if (!(error instanceof CaseFileConflictError) || attempt === 1) throw error;
      }
    }
  };

  /**
   * Customer picks: the price link and the Feed post go out on the real clock, as the price writer
   * queues them, and the journey's handymen are added and vetted by Ben, each with a phone for the
   * Feed's alerts.
   */
  const preparePicks = async (journey: Journey): Promise<void> => {
    await admin(`update queue.jobs set status = 'done' where status = 'pending'`);
    await withBusiness(db, business, async (scope) => {
      const [origin] = await scope.tx
        .select({ id: schema.settings.id })
        .from(schema.settings)
        .where(
          and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, 'app.public_origin')),
        );
      if (origin) return;
      await writeSetting(scope, {
        key: 'app.public_origin',
        value: 'https://quotes.example.invalid',
        by: FIXTURE,
      });
    });
    clock.ms = Date.now();
    const at = now();
    // Without the handyman notice, the one a paid booking sends him outside his WhatsApp window is
    // held for Ben.
    await setTestSetting(
      db,
      business,
      APPROVED_TEMPLATE_SETTING,
      {
        [PICKS_JOB_ALERT_TEMPLATE]: { approved: true, id: PICKS_ALERT_SID },
        [HANDYMAN_NOTICE_TEMPLATE]: { approved: true, id: HANDYMAN_NOTICE_SID },
      },
      at,
    );
    // The picks handyman's masked number joins the pool with him, so it is never a spare business line.
    await setTestSetting(
      db,
      business,
      'call.pool_numbers',
      [MASKED_POOL, HANDYMAN_LINE, PICKS_LINE, COVER_LINE],
      at,
    );
    // An earlier picks journey's handyman on this database gives the number back first.
    const [holder] = await admin<{ party_id: string }>(
      'select party_id from contractor_profiles where business_id = $1 and masked_number = $2',
      [business.businessId, PICKS_LINE],
    );
    if (holder)
      await withBusiness(db, business, (scope) =>
        setMaskedNumber(scope, { partyId: holder.party_id, maskedNumber: null, by: FIXTURE }, at),
      );
    cast.clear();
    for (const [first, displayName] of Object.entries({
      ...PICKS_CAST,
      ...(journey.id === 'booking-handyman-ill' ? COVER_CAST : {}),
    })) {
      const partyId = await addTestHandyman(db, business, {
        skills: ['plumbing', 'general_fixing'],
        base: milesNorth(1),
        radiusMiles: 10,
        days: [0, 1, 2, 3, 4, 5, 6],
        displayName,
        now: at,
      });
      await withBusiness(db, business, async (scope) => {
        // A year from the day the play starts: a fixed date lapses once the real clock passes it.
        await vetHandyman(
          scope,
          { partyId, approved: true, insuredUntil: addDays(ukDay(at), 365), by: FIXTURE },
          at,
        );
        // Ben gave him his masked number when he joined, as every handyman has.
        if (first in PICKS_CAST)
          await setMaskedNumber(scope, { partyId, maskedNumber: PICKS_LINE, by: FIXTURE }, at);
        else if (first in COVER_CAST)
          await setMaskedNumber(scope, { partyId, maskedNumber: COVER_LINE, by: FIXTURE }, at);
        await addIdentifier(scope, {
          partyId,
          address: { kind: 'phone_e164', value: nextPhone() },
          source: 'staff',
          by: FIXTURE,
        });
      });
      cast.set(first, partyId);
      castNames.set(partyId, first);
    }
  };

  /** The booked job's quote, drafted from the fixture's intake for the handyman who holds it. */
  const prepareDraft = async (jobId: string): Promise<void> => {
    const drafted = await draftScopedQuote(
      db,
      business,
      { jobId, lines: INTAKE },
      {
        llm: createFakeModel({ priceFor: (id) => (id === 'line_1' ? 9_000 : 12_000) }),
        runner: createFakeRunner(async (call) => {
          await call('submit_build', {
            lines: [
              {
                lineIndex: 0,
                time: { minutes: 60, confidence: 'high', rangeMinutes: [45, 80] },
                materials: [{ skuCode: 'MAT-TAP-CART-35', quantity: 1 }],
              },
              { lineIndex: 1, time: { minutes: 90, confidence: 'medium' } },
            ],
          });
        }),
        retryDelayMs: 0,
      },
    );
    const view = await withBusiness(db, business, (scope) => loadQuoteVersion(scope, drafted.versionId));
    if (!view) throw new Error('the draft was not stored');
    play.jobId = jobId;
    play.quoteId = drafted.quoteId;
    play.versionId = drafted.versionId;
    play.lines = view.lines.map((line) => ({ lineKey: line.lineKey, description: line.description }));
  };

  /** How the bridge's own row ends the call: its status and end time, as the table holds them. */
  const bridgeOutcome = async (bridgeId: string) => {
    const [row] = await admin<{ status: string; ended_at: Date | null }>(
      'select status, ended_at from bridge_calls where business_id = $1 and id = $2',
      [business.businessId, bridgeId],
    );
    return row ? { status: row.status, endedAt: row.ended_at ? row.ended_at.toISOString() : null } : null;
  };

  /** The quote versions the customer's jobs hold that the case did not begin with, and the seeded one as it stands. */
  const quoteReading = async () => {
    const versions = play.partyId ? await customerVersions() : [];
    const mine = play.seeded ? versions.find((row) => row.id === play.seeded?.versionId) : undefined;
    return {
      seededQuote:
        play.seeded && mine
          ? { versionNo: mine.version_no, status: mine.status, totalPence: mine.total_pence }
          : null,
      quoteVersionsWritten: versions.filter((row) => !(play.seeded?.versionIds ?? []).includes(row.id))
        .length,
    };
  };

  /**
   * A case that begins with an approved quote (Revision 15's Q01 to Q05 begin with an earlier accepted
   * price). The customer's scope and their answer to the quoter's one question go through the desk as they
   * do live, so the quote is the one the desk priced and approved on the customer's case; the journey's
   * own beats then carry on that case.
   */
  const prepareApprovedQuote = async (accepted: boolean): Promise<void> => {
    await customer(
      'It is the kitchen mixer tap, dripping even when closed. The job is at NG9 2AB. There is clear access under the sink.',
      'whatsapp',
    );
    await customer("Yes, there's a little valve with a screw slot on each pipe under the sink.", 'whatsapp');
    const ran = await worker.runDue();
    if (ran.dead) throw new Error(`the worker left ${ran.dead} jobs dead`);
    if (!play.jobId || !play.partyId) throw new Error('the earlier scope opened no case');
    const versions = await customerVersions();
    const approved = versions.find((row) => row.status === 'approved' && row.job_id === play.jobId);
    if (!approved) throw new Error('the earlier scope left no approved quote to begin the case with');
    // The customer's acceptance is the job's stage, on the evidence of the version they accepted.
    if (accepted)
      await withBusiness(db, business, (scope) =>
        transitionJobStage(scope, {
          jobId: play.jobId!,
          to: 'accepted',
          by: FIXTURE,
          evidence: `quote.version_accepted:${approved.id}`,
          at: now(),
        }),
      );
    const [job] = await admin<{ scope_version: number }>(
      'select scope_version from jobs where business_id = $1 and id = $2',
      [business.businessId, play.jobId],
    );
    play.seeded = {
      versionId: approved.id,
      versionIds: versions.map((row) => row.id),
      scopeVersion: Number(job!.scope_version),
    };
  };

  /** Every quote version on the customer's jobs, by the table's own rows. */
  const customerVersions = async () =>
    admin<{ id: string; job_id: string; status: string; version_no: number; total_pence: number }>(
      `select v.id, q.job_id, v.status, v.version_no, v.total_pence
         from quotes q join quote_versions v on v.business_id = q.business_id and v.quote_id = q.id
         join jobs j on j.business_id = q.business_id and j.id = q.job_id
        where q.business_id = $1 and j.customer_party_id = $2`,
      [business.businessId, play.partyId],
    );

  /** A person who sent STOP to a campaign long ago (old-stop-new-enquiry): her number carries a marketing stop. */
  const prepareMarketingStop = async (journey: Journey): Promise<void> => {
    play.partyId = await withBusiness(db, business, async (scope) => {
      const partyId = await createParty(scope, {
        displayName: journey.persona.name,
        createdFrom: 'staff',
        by: FIXTURE,
      });
      const identifierId = await addIdentifier(scope, {
        partyId,
        address: { kind: 'phone_e164', value: play.phone },
        source: 'staff',
        by: FIXTURE,
      });
      await recordOptOut(scope, { identifierId, partyId, scope: 'marketing', channel: 'sms', by: FIXTURE });
      return partyId;
    });
  };

  const prepareMessage = async (journey: Journey): Promise<void> => {
    if (journey.id === 'customer-reaches-handyman-on-his-number') {
      // This journey models one live job; earlier plays and number recovery leave sessions behind.
      await withBusiness(db, business, async (scope) => {
        const sessions = await scope.tx
          .select({ jobId: schema.maskedSessions.jobId })
          .from(schema.maskedSessions)
          .where(
            and(
              eq(schema.maskedSessions.businessId, scope.businessId),
              eq(schema.maskedSessions.contractorPartyId, business.parties.contractor),
              eq(schema.maskedSessions.state, 'open'),
            ),
          );
        for (const session of sessions)
          await closeMaskedSession(scope, { jobId: session.jobId, reason: 'released', by: FIXTURE }, now());
      });
    }
    if (journey.id === 'inbound-call-routed-to-assignee-then-missed-call-text') {
      await setTestSetting(
        db,
        business,
        'comms.approved_templates',
        {
          missed_call_utility_v2: { approved: true, id: `HX${'a'.repeat(32)}` },
          // The call is her handyman's, so his miss is told in its own words (the founder, 24 Nov 2026).
          handyman_missed_call_v1: { approved: true, id: `HX${'c'.repeat(32)}` },
        },
        now(),
      );
      await withBusiness(db, business, (scope) =>
        writeSetting(scope, { key: 'call.business_fallback_e164', value: '+441632960810', by: FIXTURE }),
      );
    }
    const phone = nextPhone();
    const opened = await withBusiness(db, business, async (scope) => {
      const partyId = await createParty(scope, {
        displayName: journey.persona.name,
        createdFrom: 'staff',
        by: FIXTURE,
      });
      await addIdentifier(scope, {
        partyId,
        address: { kind: 'phone_e164', value: phone },
        source: 'staff',
        by: FIXTURE,
      });
      const { jobId } = await openEnquiryJob(scope, { customerPartyId: partyId, by: FIXTURE });
      // Placed as the lead, so the job's masked session opens as it does live.
      if (
        journey.id === 'inbound-call-routed-to-assignee-then-missed-call-text' ||
        journey.id === 'customer-reaches-handyman-on-his-number'
      ) {
        await priceTestJob(scope, jobId);
        await assignLead(
          scope,
          {
            jobId,
            contractorPartyId: business.parties.contractor,
            by: partyActor(business.parties.contractor),
          },
          now(),
          { tellCustomer: false },
        );
        return { partyId, jobId };
      }
      const assignmentId = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id: assignmentId,
        businessId: scope.businessId,
        jobId,
        contractorPartyId: business.parties.contractor,
        role: 'lead',
      });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: FIXTURE,
        subjectId: assignmentId,
        payload: { jobId, contractorPartyId: business.parties.contractor, role: 'lead' },
        idempotencyKey: `v1:assignment:${assignmentId}`,
        jobId,
      });
      if (
        journey.id === 'handyman-calls-through-bridge' ||
        journey.id === 'handyman-messages-through-business-number'
      )
        await openJobMaskedSession(
          scope,
          { jobId, contractorPartyId: business.parties.contractor, by: FIXTURE },
          now(),
        );
      return { partyId, jobId };
    });
    if (journey.id === 'inbound-call-routed-to-assignee-then-missed-call-text')
      providers.messaging.failNext('whatsapp', phone, 63003);
    play.phone = phone;
    play.partyId = opened.partyId;
    play.jobId = opened.jobId;
    if (journey.id === 'customer-reaches-handyman-on-his-number') {
      // His WhatsApp window is open: he wrote in on the real clock. The journey's notice to him is a
      // free-form service message. (It had this state from an earlier play on the shared database, the
      // chain's offer to him, before that play was retired; an earlier journey's template setting has
      // also replaced the approved notice template by then.)
      const fixtureClock = clock.ms;
      clock.ms = Math.max(clock.ms, Date.now());
      await openHandymanSession(business.contractorPhone);
      clock.ms = fixtureClock;
    }
  };

  /**
   * The complaint's customer (the founder, 26 Nov 2026): a finished job the seeded handyman did,
   * resealing her bath two weeks before, so a complaint about that work is his to deal with.
   */
  const prepareFinished = async (journey: Journey): Promise<void> => {
    const earlier = journey.start?.seed?.earlier as { doneHoursAgo?: number } | undefined;
    const doneHoursAgo = earlier?.doneHoursAgo ?? 0;
    finishedJobId = await withBusiness(db, business, async (scope) => {
      const partyId = await createParty(scope, {
        displayName: journey.persona.name,
        createdFrom: 'staff',
        by: FIXTURE,
      });
      await addIdentifier(scope, {
        partyId,
        address: { kind: 'phone_e164', value: play.phone },
        source: 'staff',
        by: FIXTURE,
      });
      const { jobId, objectiveId } = await openEnquiryJob(scope, { customerPartyId: partyId, by: FIXTURE });
      await scope.tx
        .update(schema.objectives)
        .set({ title: 'Reseal the bath' })
        .where(
          and(eq(schema.objectives.businessId, scope.businessId), eq(schema.objectives.id, objectiveId)),
        );
      await appendEvent(scope, {
        type: 'objective.enquiry_projected',
        actor: FIXTURE,
        subjectId: objectiveId,
        payload: {},
        idempotencyKey: `v1:finished-title:${objectiveId}`,
        jobId,
      });
      const assignmentId = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id: assignmentId,
        businessId: scope.businessId,
        jobId,
        contractorPartyId: business.parties.contractor,
        role: 'lead',
      });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: FIXTURE,
        subjectId: assignmentId,
        payload: { jobId, contractorPartyId: business.parties.contractor, role: 'lead' },
        idempotencyKey: `v1:assignment:${assignmentId}`,
        jobId,
      });
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'done' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: FIXTURE,
        subjectId: jobId,
        payload: { from: 'enquiry', to: 'done' },
        idempotencyKey: `v1:finished:${jobId}`,
        jobId,
        occurredAt: new Date(now().getTime() - doneHoursAgo * 3_600_000),
      });
      // A finished job's conversation is closed, as the desk leaves one at done (CLOSED_STAGES); the
      // aftercare skill reads the job's case file for its autonomy level and its decision record.
      if (journey.tags?.includes('aftercare')) {
        const { conversationId } = await ensureConversation(scope, partyId, FIXTURE);
        const { file } = openConversation(
          { personId: partyId, text: 'Reseal the bath', at: now().toISOString() },
          { now, newId: () => randomUUID() },
        );
        // The opening message is a fixture's invention: no turn row stands behind it, and the finished
        // job's conversation keeps only the turns the desk really took.
        file.turns = [];
        file.stage = 'done';
        await createCaseFile(scope, { file, conversationId, partyId, jobId, by: FIXTURE });
      }
      // The handyman signed the job off with no photo of the finished work, so the completion check
      // will fail on what only he can put right.
      if (journey.start?.seed?.completionFailed === true) {
        const completionId = randomUUID();
        await scope.tx.insert(schema.jobCompletions).values({
          id: completionId,
          businessId: scope.businessId,
          jobId,
          verdict: 'happy',
          nothingToReport: true,
          completedBy: partyActor(business.parties.contractor),
          completedAt: now(),
        });
        await appendEvent(scope, {
          type: 'job.handyman_signed_off',
          actor: partyActor(business.parties.contractor),
          subjectId: completionId,
          payload: { jobId },
          idempotencyKey: `v1:handyman-signed-off:${jobId}`,
          jobId,
        });
        await scope.tx
          .update(schema.jobs)
          .set({ progressStep: 'complete' })
          .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      }
      // She has newer work booked with the same handyman, so the claim must still reach the finished job's own handler.
      if (journey.start?.seed?.newerBooked === true) {
        const newer = await openEnquiryJob(scope, { customerPartyId: partyId, by: FIXTURE });
        const newerAssignment = randomUUID();
        await scope.tx.insert(schema.assignments).values({
          id: newerAssignment,
          businessId: scope.businessId,
          jobId: newer.jobId,
          contractorPartyId: business.parties.contractor,
          role: 'lead',
        });
        await appendEvent(scope, {
          type: 'assignment.made',
          actor: FIXTURE,
          subjectId: newerAssignment,
          payload: { jobId: newer.jobId, contractorPartyId: business.parties.contractor, role: 'lead' },
          idempotencyKey: `v1:assignment:${newerAssignment}`,
          jobId: newer.jobId,
        });
        await scope.tx
          .update(schema.jobs)
          .set({ stage: 'scheduled' })
          .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, newer.jobId)));
        await appendEvent(scope, {
          type: 'job.stage_changed',
          actor: FIXTURE,
          subjectId: newer.jobId,
          payload: { from: 'enquiry', to: 'scheduled' },
          idempotencyKey: `v1:newer-booked:${newer.jobId}`,
          jobId: newer.jobId,
        });
      }
      finishedPartyId = partyId;
      return jobId;
    });
    // His WhatsApp window is open, so the complaint's notice to him is a free-form service message.
    const fixtureClock = clock.ms;
    clock.ms = Math.max(clock.ms, Date.now());
    await openHandymanSession(business.contractorPhone);
    clock.ms = fixtureClock;
  };

  /**
   * The balance-due fixture: the seeded customer's finished job, deposit paid, whose balance invoice
   * the completion check has just sent with its link to pay, through the door's gate. The desk's chat
   * with them is on the job, as it is for every customer who came through the desk.
   */
  const prepareBalanceDue = async (): Promise<void> => {
    play.phone = business.customerPhone;
    play.partyId = business.parties.customer;
    play.conversationId = business.conversationId;
    const at = now();
    play.jobId = await withBusiness(db, business, async (scope) => {
      // The seed's customer stopped marketing, and after a stop the invoice goes by email alone
      // (ruling 227), where no beat of the customer's phone sees it.
      await liftOptOut(scope, { consentId: business.consentId, by: FIXTURE, at });
      const jobId = await newJob(scope, business);
      const invoice = await issueInvoice(scope, {
        jobId,
        lines: REPAIR_LINES,
        paymentOption: 'deposit_then_balance',
        by: FIXTURE,
      });
      await pay(scope, invoice.invoiceId, invoice.dueOnAcceptancePence, at);
      await addCompletionPhoto(scope, jobId);
      await addValidatedCompletion(scope, jobId);
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'done', progressStep: 'complete' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await appendEvent(scope, {
        type: 'job.progress_reported',
        actor: FIXTURE,
        subjectId: jobId,
        payload: { step: 'complete' },
        idempotencyKey: `v1:balance-due:complete:${jobId}`,
        jobId,
      });
      const { file } = openConversation(
        { personId: business.parties.customer, text: 'Thanks, all done', at: at.toISOString() },
        { now, newId: () => randomUUID() },
      );
      // The opening message is a fixture's invention: no turn row stands behind it.
      file.turns = [];
      file.stage = 'done';
      await createCaseFile(scope, {
        file,
        conversationId: business.conversationId,
        partyId: business.parties.customer,
        jobId,
        by: FIXTURE,
      });
      return jobId;
    });
    await completeJob(
      db,
      business,
      { jobId: play.jobId, by: FIXTURE },
      {
        provider: payments,
        pdf: { documents: createFakeDocumentStore(), publicBaseUrl: 'https://api.example.invalid' },
        at,
        deliver: (notices) => sendBalanceNotices(db, business, notices, { providers, now }),
      },
    );
  };

  /**
   * The job's live invoice (a job has one that is not void) as the payment beats and checkpoints read
   * it: its id, the provider's reference for its balance, and its link to pay.
   */
  const invoiceOfJob = async (jobId: string) => {
    const [invoice] = await admin<{ id: string; reference: string | null; pay_url: string | null }>(
      `select id, balance_provider_reference as reference, balance_pay_url as pay_url
       from invoices where business_id = $1 and job_id = $2 and status <> 'void'`,
      [business.businessId, jobId],
    );
    return invoice ?? null;
  };

  const prepareBooked = async (journey: Journey): Promise<void> => {
    clock.ms = TUESDAY;
    await openHandymanSession(business.contractorPhone);
    await prepareMessage(journey);
    // This journey starts booked, so its fixture supplies the visit address before payment.
    await withBusiness(db, business, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ propertyId: business.propertyId })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, play.jobId!)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: FIXTURE,
        subjectId: play.jobId!,
        payload: { scopeVersion: 1 },
        idempotencyKey: `v1:booked-property:${play.jobId}`,
        jobId: play.jobId!,
      });
    });
    await prepareDraft(play.jobId!);
    await withBusiness(db, business, async (scope) => {
      for (let dayOfWeek = 1; dayOfWeek <= 5; dayOfWeek++)
        await setStandingDay(
          scope,
          {
            partyId: business.parties.contractor,
            dayOfWeek,
            startTime: '09:00',
            endTime: '18:00',
            isActive: true,
            by: FIXTURE,
          },
          now(),
        );
      const view = await loadQuoteVersion(scope, play.versionId!);
      if (!view) throw new Error('no approved quote');
      const held = await holdSlot(
        scope,
        {
          jobId: play.jobId!,
          contractorPartyId: business.parties.contractor,
          day: '2026-10-09',
          slot: 'am',
          minutes: 150,
          by: FIXTURE,
        },
        now(),
      );
      const { checkout } = await openCheckout(
        scope,
        {
          jobId: play.jobId!,
          quoteVersionId: play.versionId!,
          lines: pricedLinesOfQuote(view.lines),
          bookingId: held.bookingId,
          paymentOption: 'deposit_then_balance',
          expiresAt: held.holdExpiresAt,
          by: FIXTURE,
        },
        now(),
      );
      const providerReference = randomUUID();
      await recordPaymentRequested(
        scope,
        {
          checkoutId: checkout.id,
          provider: 'fake',
          providerReference,
          payUrl: `https://pay.example.invalid/${providerReference}`,
          by: FIXTURE,
        },
        now(),
      );
      await settleCheckout(scope, {
        provider: 'fake',
        providerReference,
        amountPence: checkout.amountPence,
        receivedAt: now(),
        by: FIXTURE,
      });
      await confirmBooking(scope, { bookingId: held.bookingId, by: FIXTURE }, now());
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'scheduled' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, play.jobId!)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: FIXTURE,
        subjectId: play.jobId!,
        payload: { from: 'quoted', to: 'scheduled' },
        idempotencyKey: `v1:scheduled:${play.jobId}`,
        jobId: play.jobId!,
        occurredAt: now(),
      });
    });
    // His WhatsApp window stays open across the journey's six days: he last wrote in on the real
    // clock, after the door's. The second move's notice is a free-form service message, and there is
    // no approved template for it once his window shuts. (date-change had this state from an earlier
    // play on the shared database, the chain's lead offer, before that play was retired.)
    const fixtureClock = clock.ms;
    clock.ms = Math.max(clock.ms, Date.now());
    await openHandymanSession(business.contractorPhone);
    clock.ms = fixtureClock;
  };

  /** The price link has gone to the customer and the job is up on the Feed (customer picks). */
  const priceLinkSent = async (): Promise<boolean> => {
    if (!play.jobId) return false;
    const [state] = await admin<{ approved: boolean; waiting: number; posted: boolean }>(
      `select exists(
                select 1 from quotes q
                join quote_versions v on v.business_id = q.business_id and v.quote_id = q.id
                where q.business_id = $1 and q.job_id = $2 and v.status = 'approved') as approved,
              (select count(*)::int from queue.jobs
                where business_id = $1 and status = 'pending' and payload->>'jobId' = $2::text
                  and type in ('quote.send_link', 'feed.post_job')) as waiting,
              exists(select 1 from feed_posts where business_id = $1 and job_id = $2) as posted`,
      [business.businessId, play.jobId],
    );
    return !!state?.approved && state.waiting === 0 && state.posted;
  };

  /** The price the customer accepted, the redraft Ben offered beside it, and what Ben's last redraft decided. */
  const acceptedReading = async () => {
    if (!play.jobId || !play.seeded) return {};
    const accepted = await withBusiness(db, business, (scope) => acceptedPriceOf(scope, play.jobId!));
    const offered = (await customerVersions()).filter((row) => row.status === 'offered');
    return {
      acceptedPrice: accepted
        ? { versionNo: accepted.versionNo, totalPence: accepted.totalPence, versionId: accepted.versionId }
        : null,
      offeredVersions: offered.length,
      redraftDecision: play.redraft.decision,
      redraftOffered: play.redraft.offeredId
        ? { versionId: play.redraft.offeredId, totalPence: play.redraft.offeredPence ?? 0 }
        : null,
    };
  };

  /** Every callback the business has booked, whoever for: a stranger's missed call must add none. */
  const bookingsMade = async () => {
    const [row] = await admin<{ n: number }>(
      `select count(*)::int as n from exceptions where business_id = $1 and reason = 'callback_booked'`,
      [business.businessId],
    );
    return Number(row?.n ?? 0);
  };

  /**
   * The booked callback as the desk's booking, the queue and the bridge hold it: whether the booking is
   * open, the time it holds, who closed it and when, its one follow-up, and every call placed for it.
   */
  const callbackReading = async () => {
    const id = play.callbackId;
    if (!id || !play.agreedCallbackAt) return {};
    const [card] = await admin<{
      starts_at: string | null;
      resolved_at: Date | null;
      resolved_by: string | null;
      follow: { dueAt: string; afterBridgeId: string } | null;
    }>(
      `select context->'callback'->>'startsAt' as starts_at, resolved_at, resolved_by,
              context->'callback'->'followUp' as follow
         from exceptions where business_id = $1 and id = $2`,
      [business.businessId, id],
    );
    const [queued] = await admin<{ n: number }>(
      `select count(*)::int as n from queue.jobs where business_id = $1 and type = 'call.follow_up'
          and dedupe_key = $2`,
      [business.businessId, `call.follow_up:${id}`],
    );
    const calls = await admin<{ id: string; run_id: string; occurred_at: Date }>(
      `select id, run_id, occurred_at from bridge_calls where business_id = $1 and run_id like $2`,
      [business.businessId, `ben:callback:${id}%`],
    );
    const booked = await bookingsMade();
    const first = play.placedCalls['callback'];
    const followUpCall = calls.find((row) => row.run_id === `ben:${callbackFollowUpRun(id)}`);
    const last = play.lastCallId ? await bridgeOutcome(play.lastCallId) : null;
    const follow = card?.follow ?? null;
    const sinceFirst = (at: number) => (first ? (at - first.placedAt) / 1000 : null);
    return {
      callback: {
        open: !!card && !card.resolved_at,
        startsAt: card?.starts_at ? new Date(card.starts_at).toISOString() : null,
        agreedAt: play.agreedCallbackAt,
        closedBy: card?.resolved_by ?? null,
        closedAt: card?.resolved_at ? card.resolved_at.toISOString() : null,
        lastCallEndedAt: last?.endedAt ?? null,
        followUpDueSeconds: follow ? sinceFirst(Date.parse(follow.dueAt)) : null,
        followUpAfterFirstCall: !!first && follow?.afterBridgeId === first.bridgeId,
        followUpRangSeconds: followUpCall ? sinceFirst(followUpCall.occurred_at.getTime()) : null,
        followUpsQueued: Number(queued?.n ?? 0),
        callsPlaced: calls.length,
        bookedInJourney: booked - play.bookingsBefore,
      },
    };
  };

  /**
   * The version that stands on the job, read through the quote reader: a draft or approved version of
   * the job's current scope, the newest. Not `loadCurrentQuoteVersions`, which also withholds a version
   * while a customer's message waits on it: that hold is for what a screen shows, and a call that
   * brings new facts raises it without touching the price.
   */
  const standingQuote = async (jobId: string) =>
    withBusiness(db, business, async (scope) => {
      const [job] = await scope.tx
        .select({ scopeVersion: schema.jobs.scopeVersion })
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      const ids = await scope.tx
        .select({ id: schema.quoteVersions.id })
        .from(schema.quoteVersions)
        .innerJoin(
          schema.quotes,
          and(
            eq(schema.quotes.businessId, schema.quoteVersions.businessId),
            eq(schema.quotes.id, schema.quoteVersions.quoteId),
          ),
        )
        .where(and(eq(schema.quoteVersions.businessId, scope.businessId), eq(schema.quotes.jobId, jobId)));
      const stands = [
        ...(
          await loadQuoteVersions(
            scope,
            ids.map((row) => row.id),
          )
        ).values(),
      ]
        .filter(
          (view) =>
            (view.status === 'draft' || view.status === 'approved') &&
            view.scopeVersion === job?.scopeVersion,
        )
        .sort((a, b) => b.versionNo - a.versionNo)[0];
      return stands ? { versionNo: stands.versionNo, totalPence: stands.totalPence } : null;
    });

  /**
   * The customer books Handy's price on their price page as the first available handyman and pays the
   * deposit, as the page's instant route and the payment webhook do: the claim waits for the payment
   * with its day held, and once paid that day is booked to the handyman holding it.
   */
  const bookInstant = async (
    daysAhead: number,
    options: { shutDiariesBeforePayment?: boolean } = {},
  ): Promise<void> => {
    const jobId = play.jobId;
    if (!jobId) throw new Error('there is no price to book');
    const reference = randomUUID();
    await withBusiness(db, business, async (scope) => {
      const [standing] = await scope.tx
        .select({ id: schema.quoteVersions.id })
        .from(schema.quoteVersions)
        .innerJoin(
          schema.quotes,
          and(
            eq(schema.quotes.businessId, schema.quoteVersions.businessId),
            eq(schema.quotes.id, schema.quoteVersions.quoteId),
          ),
        )
        .where(
          and(
            eq(schema.quoteVersions.businessId, scope.businessId),
            eq(schema.quotes.jobId, jobId),
            eq(schema.quoteVersions.status, 'approved'),
          ),
        );
      const version = standing ? await loadQuoteVersion(scope, standing.id) : null;
      if (!version) throw new Error('the job has no price the customer can book');
      const [job] = await scope.tx
        .select({ customerPartyId: schema.jobs.customerPartyId })
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      const by = partyActor(job!.customerPartyId);
      await recordQuoteOpened(scope, version, now());
      // She picks from the days her page offers, as the API's doors do: the day exactly `daysAhead`
      // out can be a bank holiday or a day the business closed, and then no diary offers it.
      const earliest = addDays(ukDay(now()), daysAhead);
      const choice = (await instantDays(scope, jobId, now())).find((date) => date.day >= earliest);
      if (!choice) throw new Error(`the price page offers no day from ${earliest}`);
      const { claimId } = await startInstantBooking(
        scope,
        { jobId, day: choice.day, slot: choice.slots[0]!, by, holdMinutes: 30 },
        now(),
      );
      const { checkout } = await openCheckout(
        scope,
        {
          jobId,
          quoteVersionId: version.id,
          lines: pricedLinesOfQuote(version.lines.filter((line) => line.status !== 'declined')),
          bookingId: null,
          paymentOption: 'deposit_then_balance',
          expiresAt: new Date(clock.ms + 30 * 60_000),
          by,
        },
        now(),
      );
      await attachClaimCheckout(scope, { claimId, checkoutId: checkout.id, by }, now());
      await recordPaymentRequested(
        scope,
        {
          checkoutId: checkout.id,
          provider: 'fake',
          providerReference: reference,
          payUrl: `https://pay.example.invalid/${reference}`,
          by,
        },
        now(),
      );
    });
    if (options.shutDiariesBeforePayment)
      await withBusiness(db, business, async (scope) => {
        const [claim] = await scope.tx
          .select({ day: schema.jobClaims.day })
          .from(schema.jobClaims)
          .where(
            and(
              eq(schema.jobClaims.businessId, scope.businessId),
              eq(schema.jobClaims.jobId, jobId),
              eq(schema.jobClaims.status, 'awaiting_payment'),
            ),
          );
        if (!claim) throw new Error('the job has no day waiting for payment');
        await blockDate(scope, { day: claim.day, reason: 'journey', by: FIXTURE }, now());
      });
    // The payment webhook, in a transaction of its own.
    await withBusiness(db, business, async (scope) => {
      const [checkout] = await scope.tx
        .select({ amountPence: schema.checkouts.amountPence })
        .from(schema.checkouts)
        .where(
          and(
            eq(schema.checkouts.businessId, scope.businessId),
            eq(schema.checkouts.providerReference, reference),
          ),
        );
      const settled = await settleCheckout(scope, {
        provider: 'fake',
        providerReference: reference,
        amountPence: checkout!.amountPence,
        receivedAt: now(),
        by: PAYMENT_PROVIDER,
      });
      if (!settled || settled.outcome === 'unallocated' || settled.bookingId !== null)
        throw new Error('the instant booking was not paid as one');
      const [row] = await scope.tx
        .select({ stage: schema.jobs.stage })
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      if (JOB_STAGES.indexOf(row!.stage) < JOB_STAGES.indexOf('accepted'))
        await transitionJobStage(scope, {
          jobId,
          to: 'accepted',
          by: PAYMENT_PROVIDER,
          evidence: `payment.received:${settled.paymentId}`,
          at: now(),
        });
      await instantBookingPaid(scope, { jobId, checkoutId: settled.checkoutId }, now());
    });
    const ran = await worker.runDue();
    if (ran.dead) throw new Error(`the worker left ${ran.dead} jobs dead`);
  };

  /** The handyman a Feed beat names: the beat's checkpoints read his Feed and the job as he sees it. */
  let feedReader: string | null = null;
  /** The handyman who told the door he was ill, so the job's next handyman is the other one. */
  let illHandyman: string | null = null;
  /** The handyman who leads the job now. */
  const leadOf = async (jobId: string): Promise<string> => {
    const [lead] = await admin<{ id: string }>(
      `select contractor_party_id as id from assignments where business_id = $1 and job_id = $2
         and role = 'lead' and released_at is null`,
      [business.businessId, jobId],
    );
    if (!lead) throw new Error('nobody leads the job');
    return lead.id;
  };

  /** The customer's yes to the visit starting inside the 14 days, as she says it on her page after paying. */
  const sayYesAtDoor = async (jobId: string): Promise<void> => {
    const [job] = await admin<{ id: string }>(
      'select customer_party_id as id from jobs where business_id = $1 and id = $2',
      [business.businessId, jobId],
    );
    await withBusiness(db, business, (scope) =>
      recordEarlyStartRequest(scope, { jobId, how: 'older_page', by: partyActor(job!.id) }, now()),
    );
  };

  /** Time passes to the morning of the job's booked day, where the handyman's taps for today read the clock. */
  const walkToVisitDay = async (jobId: string): Promise<void> => {
    const [booking] = await admin<{ day: string }>(
      `select first_day::text as day from bookings where business_id = $1 and job_id = $2 and status = 'confirmed'`,
      [business.businessId, jobId],
    );
    if (!booking) throw new Error('the job has no booked day to wait for');
    clock.ms = Math.max(clock.ms, new Date(`${booking.day}T08:00:00Z`).getTime());
  };

  const feedHandyman = (name: string): string => {
    const partyId = cast.get(name);
    if (!partyId) throw new Error(`the door has no handyman called ${name}`);
    feedReader = name;
    return partyId;
  };

  /** The job's post as this handyman's Feed shows it, every page; null when it is not in his Feed. */
  const feedPostOf = async (name: string): Promise<ObservedFeedPost | null> => {
    const partyId = cast.get(name)!;
    const [row] = play.jobId
      ? await admin<{ id: string }>('select id from feed_posts where business_id = $1 and job_id = $2', [
          business.businessId,
          play.jobId,
        ])
      : [];
    if (!row) return null;
    let before: string | undefined;
    for (;;) {
      const page = await withBusiness(db, business, (scope) =>
        readFeed(
          scope,
          { partyId, plays: true },
          { limit: 20, ...(before ? { before } : {}) },
          { store: mediaStore },
        ),
      );
      const post = page.posts.find((p) => p.id === row.id);
      if (post) {
        const picks = post.picks ?? null;
        const shown = [
          post.title,
          post.district,
          ...post.parts.map((p) => p.title),
          // A job up for grabs, or booked for him, shows his pay; an unbooked one, nothing of it.
          picks && picks.action !== 'none' ? `£${(picks.handyPayPence / 100).toFixed(0)} for you` : null,
          picks?.urgent ? 'URGENT' : null,
          picks?.day ?? null,
        ]
          .filter((line): line is string => typeof line === 'string')
          .join('\n');
        return {
          shown,
          media: post.media.length,
          parts: post.parts.length,
          realMinutes: post.actualMinutes,
          action: picks?.action ?? 'none',
        };
      }
      if (!page.next) return null;
      before = page.next;
    }
  };

  /** The customer's price page as they see it, every word on its own line (customer picks). */
  const pricePageOf = async (): Promise<ObservedPricePage | undefined> => {
    if (!play.jobId) return undefined;
    const view = await withBusiness(db, business, (scope) => quotePicksView(scope, play.jobId!, now()));
    if (!view) return undefined;
    const pounds = (pence: number) => `£${(pence / 100).toFixed(0)}`;
    const lines: string[] = [];
    if (view.instant)
      lines.push(`Book now with the first available handyman: ${pounds(view.instant.totalPence)}`);
    if (view.guide)
      lines.push(`Guide price ${pounds(view.guide.lowPence)} to ${pounds(view.guide.highPence)}`);
    return {
      offers: view.instant ? 'instant' : view.mode === 'guide' ? 'guide' : null,
      namedOffers: [],
      shown: lines.join('\n'),
    };
  };

  const act = async (beat: Beat, journey: Journey): Promise<void> => {
    switch (beat.do) {
      case 'book':
        if ('with' in beat && beat.with) throw new Error('the door does not book a named offer');
        await bookInstant(beat.daysAhead ?? 1);
        return;
      case 'change_date': {
        if (!play.jobId) throw new Error('no booked job');
        await withBusiness(db, business, async (scope) => {
          const picker = await dateChangePicker(scope, play.jobId!, now());
          const choice = picker.dates.find((d) => d.day >= addDays(ukDay(now()), beat.daysAhead));
          if (!choice) throw new Error('no new diary slot');
          const old = await loadJobBooking(scope, play.jobId!);
          const held = await holdDateChange(
            scope,
            { jobId: play.jobId!, day: choice.day, slot: choice.slots[0]!, by: FIXTURE },
            now(),
          );
          const still = await loadJobBooking(scope, play.jobId!);
          if (old?.firstDay !== still?.firstDay) throw new Error('hold moved original');
          await confirmDateChange(
            scope,
            { jobId: play.jobId!, changeId: held.changeId, acceptedFeePence: held.feePence, by: FIXTURE },
            now(),
          );
          const moved = await loadJobBooking(scope, play.jobId!);
          if (moved?.firstDay !== choice.day) throw new Error('move not stored');
        });
        return;
      }
      case 'customer': {
        // The armed calls fail as the gateway's do (model-retry.test.ts), so the desk's and the worker's own
        // failure paths run on the real lanes.
        if (beat.modelFails)
          play.modelFailure = {
            on: beat.modelFails.on ?? 'draft',
            status: beat.modelFails.status,
            error: beat.modelFails.error,
            left: beat.modelFails.calls,
          };
        // The first customer beat opens on the journey's start door, which the schema keeps off the beat.
        const opens = beat === journey.stages[0]?.beats[0] ? journey.start?.door : undefined;
        await customer(beat.text ?? '', beat.channel ?? opens ?? 'whatsapp', beat.media, beat.burst);
        // The booking skill's answer to a routed message is a queued job of its own.
        if (journey.tags?.includes('booking')) {
          const ran = await worker.runDue();
          if (ran.dead) throw new Error(`the worker left ${ran.dead} jobs dead`);
        }
        return;
      }
      case 'stranger_missed_call': {
        const deps = { publicBaseUrl: 'https://api.handy.example.invalid', now, providers };
        const callSid = `CA${randomUUID().replaceAll('-', '')}`;
        await beginInboundCall(
          db,
          business,
          { callSid, from: STRANGER_PHONE, to: business.businessPhone },
          deps,
        );
        const [call] = await admin<{ id: string; conversation_id: string }>(
          'select id, conversation_id from bridge_calls where business_id = $1 and parent_call_sid = $2',
          [business.businessId, callSid],
        );
        if (!call) throw new Error('the stranger’s call was not stored');
        await onInboundDialEnded(
          db,
          business,
          call.id,
          'business',
          { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: 0 },
          deps,
        );
        const pass = await workDeskQueue(db, business, deskDeps);
        if (pass.turns.some((turn) => turn.outcome.outcome === 'failed'))
          throw new Error('the stranger’s call failed the desk');
        return;
      }
      case 'handyman_extra': {
        // On site, the handyman proposes a priced extra line; the customer is asked on her quote link.
        if (!play.jobId) throw new Error('there is no booked job for extra work');
        await sayYesAtDoor(play.jobId);
        const input = { jobId: play.jobId, byPartyId: await leadOf(play.jobId) };
        const notices = {
          providers,
          now,
          quoteLinkUrl: (token: string) => `https://web.example.invalid${quoteLinkPath(token)}`,
        };
        await reportProgress(db, business, { ...input, step: 'on_my_way' }, { providers, now });
        await reportProgress(db, business, { ...input, step: 'arrived' }, { providers, now });
        await proposeExtraWork(
          db,
          business,
          {
            ...input,
            line: { title: 'Board over the hole behind the unit', category: 'general_fixing', minutes: 20 },
          },
          notices,
        );
        return;
      }
      case 'ben_reply':
        await replyAsBen(journey.id, beat.text);
        return;
      case 'ben_mark_scoped': {
        const jobId = play.jobId;
        if (!jobId) throw new Error('Ben has no case to mark scoped');
        const marked = await withBusiness(db, business, (scope) =>
          markCaseScoped(scope, { jobId, by: partyActor(business.parties.operator), at: now() }),
        );
        if (!marked?.ok) throw new Error(`the mark was refused: ${marked ? marked.reason : 'no case'}`);
        const ran = await worker.runDue();
        if (ran.dead) throw new Error(`the worker left ${ran.dead} jobs dead`);
        return;
      }
      case 'book_callback': {
        const partyId = play.partyId;
        if (!partyId) throw new Error('there is nobody to agree a callback with');
        const at = now();
        const booked = await withBusiness(db, business, async (scope) => {
          const conversation = await conversationOf(scope, partyId);
          if (!conversation) throw new Error('the customer has no conversation');
          const [slot] = await nextCallbackSlots(
            scope,
            new Date(at.getTime() + (beat.afterMinutes ?? 30) * 60_000),
            1,
          );
          if (!slot) throw new Error('no callback time is free');
          return bookCallback(scope, conversation.conversationId, slot, at, play.jobId);
        });
        if (!booked.ok) throw new Error(`the callback was refused: ${booked.reason}`);
        play.agreedCallbackAt = new Date(booked.slot.startsAt).toISOString();
        play.callbackId = booked.exceptionId;
        return;
      }
      case 'ben_decides_change': {
        // The change to the accepted work waits on a card for Ben: his close of it is his decision that the
        // quote opens again as it stands, and only then can he price the new work.
        const partyId = play.partyId;
        if (!partyId) throw new Error('there is no customer whose change Ben decides');
        const held = await withBusiness(db, business, async (scope) => {
          const conversation = await conversationOf(scope, partyId);
          return (await listOpenExceptions(scope)).find(
            (item) =>
              item.kind === 'held' &&
              item.conversationId === conversation?.conversationId &&
              item.reason === 'communication_unresolved_hold',
          );
        });
        if (!held) throw new Error('no card waits on Ben to decide the change');
        const closed = await withBusiness(db, business, (scope) =>
          resolveException(scope, {
            key: held.key,
            resolution: 'cleared',
            by: partyActor(business.parties.operator),
            at: now(),
            note: 'The second tap is part of the work now',
          }),
        );
        if (!closed) throw new Error('the card was not closed');
        return;
      }
      case 'ben_redraft': {
        // Ben prices the change by hand from the price list on the scope his screen read: the stale one
        // is refused, the current one previewed, and the preview he approves is offered beside the
        // accepted price.
        const jobId = play.jobId;
        const was = play.seeded;
        if (!jobId || !was) throw new Error('there is no accepted quote for Ben to redraft');
        const [accepted] = await admin<{ total_pence: number }>(
          'select total_pence from quote_versions where business_id = $1 and id = $2',
          [business.businessId, was.versionId],
        );
        const [job] = await admin<{ scope_version: number }>(
          'select scope_version from jobs where business_id = $1 and id = $2',
          [business.businessId, jobId],
        );
        const request = {
          jobs: [
            {
              lineKey: 'tap',
              title: 'Replace the kitchen mixer tap',
              category: 'plumbing_minor' as const,
              minutes: 60,
              materials: [],
              steps: [],
              assumptions: ['There is clear access under the sink'],
              notIncluded: [],
              typedPricePence: Number(accepted!.total_pence) + beat.morePence,
            },
          ],
        };
        const redraft = await redraftAcceptedQuote(db, business, {
          jobId,
          byPartyId: business.parties.operator,
          request,
          scopeVersion: beat.phase === 'stale' ? was.scopeVersion : Number(job!.scope_version),
          ...(beat.phase === 'offer' && play.redraft.previewKey
            ? { previewKey: play.redraft.previewKey }
            : {}),
        });
        play.redraft.decision = redraft.decision;
        if (redraft.decision === 'previewed') {
          if (!redraft.preview.canSend)
            throw new Error(`the redraft cannot be sent: ${redraft.preview.held ?? 'it is under the floor'}`);
          play.redraft.previewKey = redraft.preview.previewKey;
        }
        if (redraft.decision === 'offered') {
          play.redraft.offeredId = redraft.versionId;
          play.redraft.offeredPence = redraft.totalPence;
        }
        return;
      }
      case 'customer_accepts_offer': {
        const versionId = play.redraft.offeredId;
        if (!versionId || !play.partyId) throw new Error('no redraft was offered to the customer');
        const customerId = play.partyId;
        await acceptOfferedQuote(db, business, { versionId, byPartyId: customerId });
        return;
      }
      case 'callback_rings':
      case 'callback_follow_up_rings': {
        // The worker's own job for the booked callback rings Ben at its time, then once more a minute
        // after a call the customer did not answer: the clock walks to each due time as a worker's would.
        const followUp = beat.do === 'callback_follow_up_rings';
        const callbackId = play.callbackId;
        if (!callbackId) throw new Error('no callback was booked for Ben to ring');
        if (beat.do === 'callback_rings' && beat.again) {
          const ringsThen = voice.placed.length;
          await ringCallback(db, business, callbackId, { ...bridge, now }, now);
          if (voice.placed.length !== ringsThen)
            throw new Error('the call asked for again rang a second time');
          return;
        }
        const runId = followUp ? `ben:${callbackFollowUpRun(callbackId)}` : `ben:callback:${callbackId}`;
        const [due] = await admin<{ at: string }>(
          followUp
            ? `select context->'callback'->'followUp'->>'dueAt' as at from exceptions where business_id = $1 and id = $2`
            : `select context->'callback'->>'startsAt' as at from exceptions where business_id = $1 and id = $2`,
          [business.businessId, callbackId],
        );
        if (!due?.at) throw new Error(`the booked callback has no ${followUp ? 'follow-up' : 'time'} due`);
        clock.ms = Math.max(clock.ms, Date.parse(due.at));
        const ringsBefore = voice.placed.length;
        for (let waited = 0; waited < 120; waited += 5) {
          const ran = await worker.runDue();
          if (ran.dead) throw new Error(`the worker left ${ran.dead} jobs dead`);
          if (voice.placed.slice(ringsBefore).some((call) => call.to === BEN_PHONE && call.machineDetection))
            break;
          clock.ms += 5_000;
        }
        const [recorded] = await admin<{
          id: string;
          parent_call_sid: string;
          occurred_at: Date;
          conversation_id: string;
          job_id: string | null;
        }>(
          `select id, parent_call_sid, occurred_at, conversation_id, job_id from bridge_calls
            where business_id = $1 and run_id = $2`,
          [business.businessId, runId],
        );
        if (followUp && !recorded) return;
        if (!recorded?.parent_call_sid) throw new Error(`the worker rang Ben for no call of run ${runId}`);
        const name = followUp ? 'follow-up' : 'callback';
        play.placedCalls[name] = {
          bridgeId: recorded.id,
          parentCallSid: recorded.parent_call_sid,
          placedAt: recorded.occurred_at.getTime(),
          conversationId: recorded.conversation_id,
          jobId: recorded.job_id,
        };
        play.lastCallId = recorded.id;
        return;
      }
      case 'ben_take_thread':
      case 'ben_release_thread': {
        const partyId = play.partyId;
        if (!partyId) throw new Error('Ben has no thread to take');
        await withBusiness(db, business, async (scope) => {
          const conversation = await conversationOf(scope, partyId);
          if (!conversation) throw new Error('the customer has no conversation');
          const change = {
            conversationId: conversation.conversationId,
            by: partyActor(business.parties.operator),
            at: now(),
          };
          await (beat.do === 'ben_take_thread'
            ? threadHolds.take(scope, change)
            : threadHolds.release(scope, change));
        });
        return;
      }
      case 'handyman_feed':
        feedHandyman(beat.handyman);
        return;
      case 'handyman_claim': {
        const partyId = feedHandyman(
          beat.handyman === 'the other one'
            ? illHandyman === cast.get('Dev')
              ? 'Callum'
              : 'Dev'
            : beat.handyman,
        );
        if (!play.jobId) throw new Error('there is no job to claim');
        try {
          await withBusiness(db, business, (scope) =>
            claimJob(scope, { jobId: play.jobId!, contractorPartyId: partyId }, now()),
          );
        } catch (error) {
          // Refused with the reason he is shown on the Feed.
          if (!(error instanceof PicksRefusal)) throw error;
          play.refused = [error.message];
          return;
        }
        const ran = await worker.runDue();
        if (ran.dead) throw new Error(`the worker left ${ran.dead} jobs dead`);
        return;
      }
      case 'handyman_message': {
        // A complaint's handyman answers on the finished job it was passed to.
        const jobId = finishedJobId ?? play.jobId;
        if (!jobId) throw new Error('there is no job to write about');
        play.messageText = beat.text;
        // The complaint passed to him: the first message of its burst, which carries the handoff card.
        const [complaint] = beat.answers
          ? await admin<{ id: string }>(
              `select subject_id as id from events where business_id = $1 and job_id = $2
                 and type = 'turn.complaint_passed' order by seq limit 1`,
              [business.businessId, jobId],
            )
          : [];
        if (beat.answers && !complaint) throw new Error('no complaint was passed to the handyman');
        // Free text goes only inside her 24 hours: the play walks the door's own clock, so she has just written.
        const result = await sendHandymanMessage(
          db,
          business,
          {
            jobId,
            contractorPartyId: business.parties.contractor,
            text: beat.text,
            idempotencyKey: `v1:${journey.id}:message:${handymanMessages++}`,
            ...(complaint ? { answersComplaint: complaint.id } : {}),
          },
          { providers, now },
        );
        if (result.outcome !== 'sent')
          throw new Error(`the handyman's message was ${result.outcome}: ${JSON.stringify(result)}`);
        if (beat.fails)
          await deliveryReported(
            db,
            business,
            { deliveryId: providers.messaging.sent.at(-1)!.id, status: 'failed', code: 131049 },
            { providers, now },
          );
        return;
      }
      case 'masked_text': {
        if (!play.jobId) throw new Error('there is no job to text about');
        const from =
          beat.from === 'customer'
            ? play.phone
            : beat.from === 'handyman'
              ? business.contractorPhone
              : STRANGER_PHONE;
        const sentBefore = providers.messaging.sent.length;
        play.messageText = beat.text;
        const received = await receiveMessage(
          db,
          business,
          {
            channel: 'sms',
            from,
            to: HANDYMAN_LINE,
            body: beat.text,
            providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
          },
          { now },
        );
        if (received.outcome !== 'recorded') throw new Error(`the text was ${received.outcome}`);
        const ran = await worker.runDue();
        if (ran.dead) throw new Error(`the worker left ${ran.dead} jobs dead`);
        if (beat.from === 'stranger') {
          // A stranger's text is the business's, and the desk answers an SMS as it does a WhatsApp
          // message (the founder's decision of 18 Nov 2026), so it is read here as production reads it:
          // left unread, a later journey's desk pass would find it behind the stranger's call and wait.
          currentText = beat.text;
          for (let pass = 0; ; pass++) {
            const done = await workDeskQueue(db, business, deskDeps);
            if (done.turns.some((turn) => turn.outcome.outcome === 'failed'))
              throw new Error("the desk failed the stranger's text");
            if (!done.turns.some((turn) => turn.outcome.outcome === 'waiting')) break;
            if (pass === 2) throw new Error("the desk was still waiting on the stranger's text");
            clock.ms += 10_000;
          }
        }
        const wires = providers.messaging.sent.slice(sentBefore);
        const digits = (phone: string) => phone.replaceAll(/\D/g, '').slice(-10);
        const clean = (body: string) =>
          !body.includes(beat.text) &&
          ![play.phone, business.contractorPhone, STRANGER_PHONE].some((own) =>
            body.replaceAll(/\D/g, '').includes(digits(own)),
          );
        const toHim = wires.filter((wire) => wire.to === business.contractorPhone && clean(wire.body));
        const notified = toHim.some(
          (wire) =>
            /sent you a message/.test(wire.body) && wire.body.includes(`/jobs/${play.jobId}/messages`),
        );
        const reachedCustomer = wires.some((wire) => wire.to === play.phone);
        masked = {
          ...(reachedCustomer ? {} : { relayedTo: notified ? 'handyman' : 'nobody' }),
          toldToUseApp: toHim.some(
            (wire) =>
              wire.channel === 'sms' && wire.from === HANDYMAN_LINE && wire.body.startsWith(USE_THE_APP_LINE),
          ),
        };
        return;
      }
      case 'masked_call': {
        if (!play.jobId) throw new Error('there is no job to ring about');
        const from =
          beat.from === 'customer'
            ? play.phone
            : beat.from === 'handyman'
              ? business.contractorPhone
              : STRANGER_PHONE;
        const deps = { publicBaseUrl: 'https://api.handy.example.invalid', now, providers };
        const callSid = `CA${randomUUID().replaceAll('-', '')}`;
        const twiml = await beginInboundCall(db, business, { callSid, from, to: HANDYMAN_LINE }, deps);
        const [bridge] = await admin<{
          id: string;
          job_id: string | null;
          contractor_party_id: string | null;
        }>(
          'select id, job_id, contractor_party_id from bridge_calls where business_id = $1 and parent_call_sid = $2',
          [business.businessId, callSid],
        );
        const ringsHim = twiml.includes(`>${business.contractorPhone}</Number>`);
        const toldToUseApp = twiml.includes(USE_THE_APP_CALL_LINE) && !twiml.includes('<Dial');
        if (!ringsHim || !bridge) {
          masked = { maskedCall: false, toldToUseApp };
          if (bridge) {
            // A call that is the business's ends at the desk, as any other: Ben's leg, then a miss.
            const ended = { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: 0 };
            await onInboundDialEnded(db, business, bridge.id, 'business', ended, deps);
          }
          return;
        }
        // He hears a screen naming the job before he is joined; unanswered, nobody is rung after him.
        const whisper = await onBridgeWhisper(db, business, bridge.id, deps);
        const [title] = await admin<{ title: string }>(
          `select o.title from jobs j join objectives o on o.business_id = j.business_id and o.id = j.objective_id
           where j.business_id = $1 and j.id = $2`,
          [business.businessId, play.jobId],
        );
        const ended = { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: 0 };
        const afterHim = await onInboundDialEnded(db, business, bridge.id, 'assignee', ended, deps);
        masked = {
          maskedCall:
            !twiml.includes(from) &&
            twiml.includes('record="record-from-answer-dual"') &&
            // Nothing is said to her before his phone rings.
            !twiml.includes('<Say') &&
            !!title &&
            whisper.toLowerCase().includes(title.title.trim().slice(0, 60).toLowerCase()) &&
            // No bounce to the office: his miss ends the call.
            !afterHim.includes('<Dial') &&
            bridge.job_id === play.jobId &&
            bridge.contractor_party_id === business.parties.contractor,
          toldToUseApp,
        };
        return;
      }
      case 'handyman_call': {
        if (!play.jobId) throw new Error('there is no assigned job to call about');
        const principal = await withBusiness(db, business, (scope) =>
          loadPrincipal(scope, business.parties.contractor),
        );
        if (!principal) throw new Error('the handyman has no principal');
        const text = '[Handyman]: The tap is done.';
        const deps = {
          publicBaseUrl: 'https://api.handy.example.invalid',
          now,
          providers,
          voice,
          transcriber: createFakeTranscriber(text),
        };
        const placedBefore = voice.placed.length;
        const call = await placeAssignedCall(db, principal, { jobId: play.jobId }, deps);
        if (!call.ok) throw new Error(`the call was refused: ${call.reason}`);
        const legs = voice.placed.slice(placedBefore);
        const [bridge] = await admin<{ parent_call_sid: string }>(
          'select parent_call_sid from bridge_calls where business_id = $1 and id = $2',
          [business.businessId, call.bridgeId],
        );
        if (!bridge) throw new Error('the bridge was not stored');
        if (legs.length !== 1 || legs[0]?.from !== HANDYMAN_LINE || legs[0]?.to !== business.contractorPhone)
          throw new Error('the assignee leg did not leave through his masked number');
        const dial = await onAssigneeAnswered(
          db,
          business,
          call.bridgeId,
          { answeredBy: 'human', callSid: bridge.parent_call_sid },
          deps,
        );
        if (!dial.includes(play.phone) || !dial.includes(`callerId="${HANDYMAN_LINE}"`))
          throw new Error('the customer leg did not leave through his masked number');
        await onCustomerDialEnded(
          db,
          business,
          call.bridgeId,
          {
            dialStatus: 'completed',
            dialCallSid: `CA${randomUUID().replaceAll('-', '')}`,
            durationSeconds: 8,
          },
          deps,
        );
        await recordCallRecording(db, business, {
          providerCallId: bridge.parent_call_sid,
          recordingId: `RE${randomUUID().replaceAll('-', '')}`,
        });
        await noteBridgeRecording(db, business, bridge.parent_call_sid, deps);
        play.messageText = text;
        return;
      }
      case 'inbound_call': {
        const deps = { publicBaseUrl: 'https://api.handy.example.invalid', now, providers };
        const callSid = `CA${randomUUID().replaceAll('-', '')}`;
        const first = await beginInboundCall(
          db,
          business,
          { callSid, from: play.phone, to: business.businessPhone },
          deps,
        );
        if (beat.transcript !== undefined) {
          if (!first.includes('+441632960811')) throw new Error('the new enquiry did not ring Ben');
          const [call] = await admin<{ id: string; customer_party_id: string; conversation_id: string }>(
            'select id, customer_party_id, conversation_id from bridge_calls where business_id=$1 and parent_call_sid=$2',
            [business.businessId, callSid],
          );
          if (!call) throw new Error('the inbound bridge was not stored');
          play.partyId = call.customer_party_id;
          play.conversationId = call.conversation_id;
          // The office answers, which is its acceptance, then the call ends.
          await onOfficeAnswered(db, business, call.id, deps);
          await onInboundDialEnded(
            db,
            business,
            call.id,
            'business',
            { dialStatus: 'completed', dialCallSid: null, durationSeconds: 60 },
            deps,
          );
          // Play the empty call turn first: the ready transcript must wake it after this skip.
          await workDeskQueue(db, business, {
            providers,
            now,
            desk: { client },
            leadAgent: true,
            quoteAsReply: quoteAsReply,
          });
          await recordCallRecording(db, business, {
            providerCallId: callSid,
            recordingId: `RE${randomUUID().replaceAll('-', '')}`,
          });
          await noteBridgeRecording(db, business, callSid, {
            ...deps,
            transcriber: createFakeTranscriber(beat.transcript),
          });
          const pass = await workDeskQueue(db, business, {
            providers,
            now,
            desk: { client },
            leadAgent: true,
            quoteAsReply: quoteAsReply,
          });
          if (pass.turns.some((turn) => turn.outcome.outcome === 'failed'))
            throw new Error('call handoff failed');
          const held = await withBusiness(db, business, (scope) => openCaseFileOf(scope, play.partyId!));
          play.jobId = held?.jobId ?? null;
          play.messageText = beat.transcript;
          return;
        }
        if (!first.includes(business.contractorPhone))
          throw new Error('the inbound call did not ring the assignee');
        const [bridge] = await admin<{ id: string }>(
          'select id from bridge_calls where business_id = $1 and parent_call_sid = $2',
          [business.businessId, callSid],
        );
        if (!bridge) throw new Error('the inbound bridge was not stored');
        const ended = { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: 0 };
        // He does not take it: nobody is rung after him (the founder, 23 Nov 2026), and the caller is
        // told and texted.
        const afterHim = await onInboundDialEnded(db, business, bridge.id, 'assignee', ended, deps);
        if (afterHim.includes('<Dial')) throw new Error('the inbound call rang someone after the assignee');
        return;
      }
      case 'ben_call': {
        const run = `call-${randomUUID()}`;
        await placeCall(run, journey);
        lastCall = await recordCall(beat.recording, run);
        return;
      }
      case 'ben_place_call':
        await placeCall(beat.run, journey);
        return;
      case 'ben_record_call':
        lastCall = await recordCall(beat.recording, beat.run, {
          ...(beat.from !== undefined ? { from: beat.from } : {}),
          ...(beat.until !== undefined ? { until: beat.until } : {}),
        });
        return;
      case 'ben_lift_stop': {
        // Ben lifts the stop from her thread, naming every address it shows (ruling 131).
        if (!play.partyId) throw new Error('there is nobody whose stop to lift');
        const lifted = await withBusiness(db, business, async (scope) => {
          const principal = await loadPrincipal(scope, business.parties.operator);
          if (!principal) throw new Error('Ben has no principal');
          const stops = await allContactStops(scope, play.partyId!);
          return liftStop(scope, {
            principal,
            partyId: play.partyId!,
            identifierIds: stops.map((stop) => stop.identifierId),
            reason: beat.reason,
            at: now(),
          });
        });
        if (lifted.outcome !== 'lifted') throw new Error(`the stop was not lifted: ${lifted.outcome}`);
        return;
      }
      case 'diaries_shut': {
        // She books and pays on a day every diary then shuts, so no handyman can keep it.
        await bookInstant(3, { shutDiariesBeforePayment: true });
        return;
      }
      case 'handyman_ill': {
        if (!play.jobId) throw new Error('there is no booked job for him to be ill for');
        await walkToVisitDay(play.jobId);
        illHandyman = await leadOf(play.jobId);
        await reportHandymanIll(db, business, { jobId: play.jobId, byPartyId: illHandyman }, now());
        const ran = await worker.runDue();
        if (ran.dead) throw new Error(`the worker left ${ran.dead} jobs dead`);
        return;
      }
      case 'handyman_return_visit': {
        if (!play.jobId) throw new Error('there is no booked job to arrive at');
        await walkToVisitDay(play.jobId);
        await sayYesAtDoor(play.jobId);
        const input = { jobId: play.jobId, byPartyId: await leadOf(play.jobId) };
        await reportProgress(db, business, { ...input, step: 'on_my_way' }, { providers, now });
        await reportProgress(db, business, { ...input, step: 'arrived' }, { providers, now });
        await requestReturnVisit(db, business, input, now());
        const ran = await worker.runDue();
        if (ran.dead) throw new Error(`the worker left ${ran.dead} jobs dead`);
        return;
      }
      case 'pick_paid_day': {
        if (!play.jobId) throw new Error('there is no job waiting for a day');
        const jobId = play.jobId;
        await withBusiness(db, business, async (scope) => {
          const picker = await paidDayPicker(scope, jobId, now());
          const choice = picker?.dates[0];
          if (!choice) throw new Error('the price page offers no day to a paid customer');
          const [job] = await scope.tx
            .select({ customerPartyId: schema.jobs.customerPartyId })
            .from(schema.jobs)
            .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
          await pickPaidDay(
            scope,
            {
              jobId,
              day: choice.day,
              slot: choice.slots[0]!,
              by: partyActor(job!.customerPartyId),
            },
            now(),
          );
        });
        const ran = await worker.runDue();
        if (ran.dead) throw new Error(`the worker left ${ran.dead} jobs dead`);
        return;
      }
      case 'clock':
        clock.ms += ((beat.days ?? 0) * 24 * 60 + (beat.hours ?? 0) * 60 + (beat.minutes ?? 0)) * 60_000;
        return;
      case 'hold_raised': {
        const jobId = play.jobId;
        if (!jobId) throw new Error('there is no job to hold a card on');
        await withBusiness(db, business, async (scope) => {
          const at = now();
          if (beat.reason === 'address_missing')
            return raiseAddressMissing(scope, { jobId, by: FIXTURE, at });
          if (beat.reason === 'address_outside_quote')
            return raiseAddressOutsideQuote(scope, { jobId, by: FIXTURE, at });
          const [version] = await scope.tx
            .select({ id: schema.quoteVersions.id })
            .from(schema.quoteVersions)
            .innerJoin(
              schema.quotes,
              and(
                eq(schema.quotes.businessId, schema.quoteVersions.businessId),
                eq(schema.quotes.id, schema.quoteVersions.quoteId),
              ),
            )
            .where(and(eq(schema.quoteVersions.businessId, scope.businessId), eq(schema.quotes.jobId, jobId)))
            .limit(1);
          if (!version) throw new Error('the job has no quote to find no day for');
          return raiseNoBookableDates(scope, { jobId, versionId: version.id, by: FIXTURE, at });
        });
        return;
      }
      case 'job_ends': {
        const jobId = play.jobId;
        if (!jobId) throw new Error('there is no job to end');
        // A quoted job reaches done only by being booked and worked, so these moves are the plain
        // stage changes, not Ben's cancel, which clears its own placement cards by itself.
        const routes = {
          cancelled: ['cancelled'],
          done: ['scheduled', 'done'],
          closed: ['scheduled', 'done', 'closed'],
        } as const;
        const route: readonly ('scheduled' | 'done' | 'closed' | 'cancelled')[] =
          routes[beat.stage ?? 'cancelled'];
        await withBusiness(db, business, async (scope) => {
          for (const to of route)
            await transitionJobStage(scope, { jobId, to, by: FIXTURE, evidence: 'journey', at: now() });
        });
        return;
      }
      case 'pay_balance': {
        const jobId = play.jobId;
        const invoice = jobId ? await invoiceOfJob(jobId) : null;
        if (!jobId || !invoice?.reference)
          throw new Error('there is no balance asked of the provider to pay');
        const reference = invoice.reference;
        // The provider's webhook route in apps/api records what it reports; an app cannot import
        // another, so the door calls the same money and desk services that route calls.
        if (beat.fails) {
          // The provider's payment stays pending, as Stripe's does after a declined try, so the same
          // link can still be paid: only the report of the failure arrives.
          await withBusiness(db, business, async (scope) => {
            const result = await applyBalanceOutcome(scope, {
              invoiceId: invoice.id,
              by: PAYMENT_PROVIDER,
              at: now(),
              event: { kind: 'failed' },
            });
            if (result.outcome === 'failed' && result.card === 'cleared')
              throw new Error('nothing is owed on the invoice to fail to pay');
          });
          return;
        }
        payments.settlePayment(reference, now());
        const payment = await payments.getPayment(reference);
        await withBusiness(db, business, async (scope) => {
          const result = await applyBalanceOutcome(scope, {
            invoiceId: invoice.id,
            by: PAYMENT_PROVIDER,
            at: now(),
            event: { kind: 'succeeded', provider: payments.name, payment },
          });
          if (result.outcome !== 'settled' || result.settlement.outcome !== 'recorded')
            throw new Error(
              `the balance was ${result.outcome === 'settled' ? result.settlement.outcome : result.outcome}`,
            );
        });
        return;
      }
      case 'run': {
        // Customer picks: the price writer queues the link and the Feed post on the real clock.
        const picks = PICKS_JOURNEYS.includes(journey.id);
        const deadline = Date.now() + 60_000;
        for (;;) {
          if (picks) clock.ms = Math.max(clock.ms, Date.now());
          // A queued quote link waits behind the desk's own reply (HAO-746), which these journeys do not
          // send: the clock walks to its time, as a running worker's would.
          const [link] = await admin<{ at: Date | null }>(
            `select min(run_at) as at from queue.jobs where business_id = $1 and status = 'pending'
               and type = 'quote.send_link' and run_at <= $2`,
            [business.businessId, new Date(clock.ms + QUOTE_LINK_RETRY_DELAY_MS)],
          );
          if (link?.at) clock.ms = Math.max(clock.ms, new Date(link.at).getTime());
          const ran = await worker.runDue();
          if (ran.dead) throw new Error(`the worker left ${ran.dead} jobs dead`);
          // The watch skill is a clock beside the queue, so a clock pass runs it on the door's time.
          if (journey.tags?.includes('watch')) {
            const failures: unknown[] = [];
            await watchStuckWork(db, business, { now: new Date(clock.ms), onError: (e) => failures.push(e) });
            if (failures.length) throw failures[0];
          }
          // The aftercare skill is a clock beside the queue too; its sends go through the door's one gate.
          // Her sign-off of the job is the completion check: the first run after it fails on the photo.
          if (journey.start?.seed?.completionFailed === true && !completionConfirmed) {
            completionConfirmed = true;
            await confirmCustomerCompletion(
              db,
              business,
              { jobId: finishedJobId!, byPartyId: finishedPartyId!, verdict: 'happy' },
              mediaStore,
              new Date(clock.ms),
            );
          }
          if (journey.tags?.includes('booking')) {
            const failures: unknown[] = [];
            await runDayOfJobAsks(
              db,
              business,
              { gate: { providers } },
              { now: new Date(clock.ms), onError: (e) => failures.push(e) },
            );
            if (failures.length) throw failures[0];
            const queued = await worker.runDue();
            if (queued.dead) throw new Error(`the worker left ${queued.dead} jobs dead`);
          }
          if (journey.tags?.includes('aftercare')) {
            const failures: unknown[] = [];
            await runAftercare(
              db,
              business,
              { gate: { providers } },
              { now: new Date(clock.ms), onError: (e) => failures.push(e) },
            );
            if (failures.length) throw failures[0];
            const queued = await worker.runDue();
            if (queued.dead) throw new Error(`the worker left ${queued.dead} jobs dead`);
          }
          if (!picks) break;
          if (!play.jobId && play.partyId) {
            const stored = await withBusiness(db, business, (scope) => openCaseFileOf(scope, play.partyId!));
            play.jobId = stored?.jobId ?? null;
          }
          if (await priceLinkSent()) break;
          if (Date.now() >= deadline)
            throw new Error(`Timed out after 60 seconds waiting for the price link in ${journey.id}`);
          // The queued link waits behind the desk's own reply (HAO-746), which these journeys do not send.
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        return;
      }
      case 'open_quote':
        // The customer opening her page is no turn for the desk; the signed journeys name it for the reader.
        return;
      default:
        throw new Error(`the door does not play ${beat.do}`);
    }
  };

  /**
   * Ben places a call to the lead: the bridge rings his handset first. The run id is the journey's and
   * the run's name, so a run named again is the same run and the bridge answers it as the one call it
   * already has; nothing is recorded of how the call went (`recordCall` does that).
   */
  const placeCall = async (run: string, journey: Journey) => {
    if (!play.partyId) throw new Error('there is no lead for Ben to call');
    const stored = await withBusiness(db, business, (scope) => openCaseFileOf(scope, play.partyId!));
    if (!stored) throw new Error('the lead has no open case');
    const deps = { ...bridge, now };
    const placedAt = clock.ms;
    const runId = `v1:${journey.id}:${run}`;
    const ringsBefore = voice.placed.length;
    const placed = await placeBenCall(
      db,
      business,
      {
        conversationId: stored.conversationId,
        runId,
        jobId: stored.jobId,
        // Ben rings from the conversation by his own click: no heads-up wait.
        immediate: true,
      },
      deps,
    );
    if (!placed.ok) throw new Error(`Ben's call was not placed: ${JSON.stringify(placed)}`);
    if (play.placedCalls[run] && !placed.duplicate)
      throw new Error('a run named again was placed as a new call');
    if (placed.duplicate) {
      if (voice.placed.length !== ringsBefore) throw new Error('a run named again rang a second time');
      const known = play.placedCalls[run];
      if (!known) throw new Error(`run ${run} is the bridge's, but this play never placed it`);
      return known;
    }
    // Each beat reads this call's outcome from the bridge's own row for the run, so that row is the one
    // kept, read back rather than taken from the placing call's answer.
    const [recorded] = await admin<{ id: string; parent_call_sid: string }>(
      'select id, parent_call_sid from bridge_calls where business_id = $1 and run_id = $2',
      [business.businessId, `ben:${runId}`],
    );
    const benLeg = voice.placed.at(-1);
    // A handset may have a voicemail and there is no key to press: its leg carries detection, and
    // only a person's answer dials the customer.
    if (!benLeg || benLeg.to !== BEN_PHONE || !benLeg.machineDetection)
      throw new Error('Ben was not rung first, with answering-machine detection on his handset');
    const call = {
      bridgeId: recorded!.id,
      parentCallSid: recorded!.parent_call_sid,
      placedAt,
      conversationId: stored.conversationId,
      jobId: stored.jobId,
    };
    play.placedCalls[run] = call;
    play.lastCallId = call.bridgeId;
    return call;
  };

  /**
   * How a placed call went, played back from a recorded exchange (v1/recorded/<name>): the bridge's own
   * handlers are called with Twilio's recorded fields, each at its recorded second on the door's clock,
   * and the recording is read through the Deepgram adapter answering with Deepgram's recorded body.
   */
  const recordCall = async (
    name: string,
    run: string,
    window: { from?: number; until?: number } = {},
  ): Promise<CallSeen> => {
    const twilio = JSON.parse(
      readFileSync(join(V1_RECORDED_DIR, name, 'twilio.json'), 'utf8'),
    ) as RecordedTwilio;
    const deepgramFile = join(V1_RECORDED_DIR, name, 'deepgram.json');
    const deepgram = existsSync(deepgramFile)
      ? (JSON.parse(readFileSync(deepgramFile, 'utf8')) as { response: unknown })
      : null;
    const call = play.placedCalls[run];
    if (!call) throw new Error(`no call was placed for run ${run}`);
    const deps = { ...bridge, now };
    const placed = { bridgeId: call.bridgeId };
    const stored = { conversationId: call.conversationId, jobId: call.jobId };
    const placedAt = call.placedAt;
    const row = { parent_call_sid: call.parentCallSid };
    play.lastCallId = call.bridgeId;
    // The recorded parent call stands for the call the fake provider placed, and each other recorded
    // id for a fresh one, so a second play on the same database is a second call.
    const replayed = (play.replayedSids[run] ??= new Map<string, string>());
    const sid = (value: string | undefined) =>
      value === undefined
        ? null
        : value === twilio.parentCallSid
          ? row!.parent_call_sid
          : (replayed.get(value) ??
            replayed.set(value, `${value.slice(0, 2)}${randomUUID().replaceAll('-', '')}`).get(value)!);
    let dial = play.answered[run] ?? '';
    let notice = '';
    for (const callback of twilio.callbacks) {
      // A recording may be played in parts: the second part carries on from the second the first reached.
      if (window.from !== undefined && callback.at <= window.from) continue;
      if (window.until !== undefined && callback.at > window.until) continue;
      clock.ms = placedAt + callback.at * 1000;
      const f = callback.fields;
      if (callback.route === 'answer')
        dial = play.answered[run] = await onAssigneeAnswered(
          db,
          business,
          placed.bridgeId,
          { answeredBy: f.AnsweredBy ?? null, callSid: sid(f.CallSid) },
          deps,
        );
      else if (callback.route === 'customer')
        await onCustomerAnswered(
          db,
          business,
          placed.bridgeId,
          { callStatus: f.CallStatus ?? '', callSid: sid(f.CallSid), durationSeconds: null },
          deps,
        );
      else if (callback.route === 'notice') notice = await onBridgeNotice(db, business, placed.bridgeId);
      else if (callback.route === 'dialled')
        await onCustomerDialEnded(
          db,
          business,
          placed.bridgeId,
          {
            dialStatus: f.DialCallStatus ?? '',
            callStatus: f.CallStatus ?? null,
            dialCallSid: sid(f.DialCallSid),
            durationSeconds: f.DialCallDuration ? Number(f.DialCallDuration) : null,
          },
          deps,
        );
      else if (callback.route === 'status')
        await onAssigneeStatus(
          db,
          business,
          placed.bridgeId,
          {
            callStatus: f.CallStatus ?? '',
            callSid: sid(f.CallSid),
            durationSeconds: f.CallDuration ? Number(f.CallDuration) : null,
          },
          deps,
        );
      else if (callback.route === 'recording-status')
        await recordCallRecording(db, business, {
          providerCallId: sid(f.CallSid)!,
          recordingId: sid(f.RecordingSid) ?? '',
        });
    }
    if (
      window.until !== undefined ||
      twilio.transcribedAt === undefined ||
      twilio.handedToDeskAt === undefined
    ) {
      play.jobId = stored.jobId;
      return { recordingNotice: false, pressOneToConnect: false, briefSeeded: false, afterCallSeconds: null };
    }
    clock.ms = placedAt + twilio.transcribedAt * 1000;
    await noteBridgeRecording(db, business, row!.parent_call_sid, {
      ...deps,
      transcriber: createDeepgramCallTranscriber({
        apiKey: 'invented-replay-key',
        fetch: async () => Response.json(deepgram?.response),
        readAudio: async () => ({
          bytes: new Uint8Array([0x52, 0x49, 0x46, 0x46]),
          contentType: 'audio/wav',
        }),
      }),
    });
    clock.ms = placedAt + twilio.handedToDeskAt * 1000;
    const pass = await workDeskQueue(db, business, { providers, now, desk: { client } });
    if (pass.turns.some((turn) => turn.outcome.outcome === 'failed')) throw new Error('call handoff failed');
    play.jobId = stored.jobId;

    const customerPhone = play.phone;
    // Ben's answer is his acceptance: it must have dialled the customer, recorded, or nothing below
    // is worth reading.
    if (
      !dial.includes(customerPhone) ||
      !dial.includes('record="record-from-answer-dual"') ||
      !dial.includes('recordingStatusCallback=')
    )
      throw new Error("Ben's answer did not dial the customer on a recorded call");
    const [ended] = await admin<{ occurred_at: Date }>(
      `select occurred_at from events where business_id = $1 and subject_id = $2 and type = 'call.ended'`,
      [business.businessId, placed.bridgeId],
    );
    const [bridgeRow] = await admin<{ turn_id: string | null }>(
      'select turn_id from bridge_calls where business_id = $1 and id = $2',
      [business.businessId, placed.bridgeId],
    );
    const file = await withBusiness(db, business, (scope) => openCaseFileOf(scope, play.partyId!));
    const fromCall = ['customer_name', 'location', 'job_type'].map((key) =>
      file?.file.facts.findLast(
        (fact) =>
          fact.key === key &&
          fact.source.kind === 'thread' &&
          fact.source.turnId === bridgeRow?.turn_id &&
          fact.source.callConfirmed,
      ),
    );
    const briefSeeded = fromCall.every(Boolean);
    const [sent] = ended
      ? await admin<{ occurred_at: Date }>(
          `select occurred_at from turns where business_id = $1 and conversation_id = $2
             and direction = 'outbound' and status in ('sent', 'delivered')
             and occurred_at >= $3 order by occurred_at limit 1`,
          [business.businessId, stored.conversationId, ended.occurred_at],
        )
      : [];
    const seededAt = briefSeeded ? Math.max(...fromCall.map((fact) => Date.parse(fact!.at))) : null;
    return {
      // Whether anything was said to either of them before they were joined: a recording notice, or
      // any other words. Nothing is, since the founder's instruction of 23 Nov 2026.
      recordingNotice: /<Say/.test(dial) || /<Say/.test(notice),
      // Whether Ben was asked for a key before the customer was dialled. He is not: his answer is it.
      pressOneToConnect: /<Gather/.test(dial),
      briefSeeded,
      afterCallSeconds:
        ended && sent && seededAt !== null
          ? Math.max(seededAt, sent.occurred_at.getTime()) / 1000 - ended.occurred_at.getTime() / 1000
          : null,
    };
  };

  const wiresSince = (sentAt: number, emailAt: number): Wire[] => {
    const messaging: Wire[] = providers.messaging.sent.slice(sentAt).map((message) => ({
      channel: message.channel,
      to: message.to,
      body: message.body,
      template: message.channel === 'whatsapp' ? (message.template?.id ?? null) : null,
    }));
    const email: Wire[] = providers.email.sent.slice(emailAt).map((message) => ({
      channel: 'email',
      to: message.to,
      body: message.text,
      template: null,
    }));
    return [...messaging, ...email];
  };

  /** The router's decisions on the record, each with its confidence (PRD.md requirement 1). */
  const routerDecisions = async (): Promise<number> =>
    (
      await admin<{ n: number }>(
        `select count(*)::int as n from events
         where business_id = $1 and type in ('agent.decided', 'router.decided') and payload->>'agent' = 'router'
           and jsonb_typeof(payload->'arguments'->'confidence') = 'number'`,
        [business.businessId],
      )
    )[0]?.n ?? 0;

  /** The customer's open case, and how many routing decisions were on the record, before a beat. */
  const caseState = async (
    journey?: Journey,
  ): Promise<{ caseId: string | null; decisions: number; opened: Set<string> }> => ({
    caseId: play.partyId
      ? ((await withBusiness(db, business, (scope) => openCaseFileOf(scope, play.partyId!)))?.file.id ??
        // A watch journey closes a conversation: a later one is new only against that closed one.
        (journey?.tags?.includes('watch')
          ? ((
              await admin<{ id: string }>(
                `select id from case_files where business_id = $1 and party_id = $2 order by opened_at desc, id desc limit 1`,
                [business.businessId, play.partyId],
              )
            )[0]?.id ?? null)
          : null))
      : null,
    decisions: await routerDecisions(),
    opened: new Set(
      (await withBusiness(db, business, (scope) => listOpenExceptions(scope))).map((item) => item.id),
    ),
  });

  /**
   * What the beat left on the record beyond what the customer saw: Ben's last call as the bridge holds
   * it, the model calls the door failed, the quote versions and the accepted price, and the booked
   * callback. Each is read from its own table, apart from the others.
   */
  const withReadings = async (observed: BeatObservation): Promise<BeatObservation> => ({
    ...observed,
    lastCallBridge: play.lastCallId ? await bridgeOutcome(play.lastCallId) : null,
    modelCallsFailed: play.modelFailuresTaken,
    ...(await quoteReading()),
    ...(await acceptedReading()),
    ...(await callbackReading()),
  });

  const observe = async (
    journey: Journey,
    started: number,
    sentAt: number,
    emailAt: number,
    before: { caseId: string | null; decisions: number; opened: Set<string> },
  ): Promise<BeatObservation> => {
    const digits = play.phone.replaceAll(/\D/g, '');
    const mine = digits
      ? wiresSince(sentAt, emailAt).filter((wire) =>
          wire.channel === 'email' ? wire.to === play.email : wire.to.replaceAll(/\D/g, '').endsWith(digits),
        )
      : [];
    if (mine.some((wire) => /\/q\/|handy\.example\.invalid/i.test(wire.body))) play.linkSent = true;
    const stored = play.partyId
      ? await withBusiness(db, business, (scope) => openCaseFileOf(scope, play.partyId!))
      : null;
    if (stored?.jobId && !play.jobId) play.jobId = stored.jobId;
    const open = await withBusiness(db, business, (scope) => listOpenExceptions(scope));
    // Ben's call to every new lead (WP2) is routine, not the desk handing something to him: it has
    // its own checkpoints (`callTaskDueWithinMinutes`, `callTaskWaiting`).
    const forBen =
      (stored?.file.held.length ?? 0) > 0 ||
      open.some(
        (item) =>
          item.reason !== 'call_task' &&
          ((!!play.jobId && item.jobId === play.jobId) ||
            (!!(stored?.conversationId ?? play.conversationId) &&
              item.conversationId === (stored?.conversationId ?? play.conversationId))),
      );
    // The job's invoice and Ben's cards on the job, for the payment beats' checkpoints.
    const invoice = play.jobId ? await invoiceOfJob(play.jobId) : null;
    const owed = invoice
      ? await withBusiness(
          db,
          business,
          async (scope) => (await invoiceBalance(scope, invoice.id)).outstandingPence,
        )
      : null;
    const openCards = [
      ...new Set(open.filter((item) => !!play.jobId && item.jobId === play.jobId).map((item) => item.kind)),
    ]
      .sort()
      .join(',');
    const quotes = play.jobId
      ? await admin<{
          status: string;
          version_no: number;
          total_pence: number;
          deposit_pence: number;
          description: string | null;
          labour_pence: number | null;
          materials_pence: number | null;
          adjustment_pence: number | null;
        }>(
          `select v.status, v.version_no, v.total_pence, v.deposit_pence, l.description,
                  l.labour_pence, l.materials_pence, l.adjustment_pence
           from quotes q
           join quote_versions v on v.business_id = q.business_id and v.quote_id = q.id
           left join quote_lines l on l.business_id = v.business_id and l.quote_version_id = v.id
           where q.business_id = $1 and q.job_id = $2`,
          [business.businessId, play.jobId],
        )
      : [];
    const quoteLines = quotes.flatMap((row) =>
      row.description
        ? [
            {
              label: row.description,
              amountPence:
                Number(row.labour_pence ?? 0) +
                Number(row.materials_pence ?? 0) +
                Number(row.adjustment_pence ?? 0),
            },
          ]
        : [],
    );
    const quoteAmounts = [
      ...quoteLines.map((line) => line.amountPence),
      ...quotes.flatMap((row) => [
        Number(row.total_pence),
        Number(row.deposit_pence),
        Number(row.total_pence) - Number(row.deposit_pence),
      ]),
    ];
    const approved = quotes.some((row) => row.status === 'approved');
    const [job] = play.jobId
      ? await admin<{ stage: string }>('select stage from jobs where business_id = $1 and id = $2', [
          business.businessId,
          play.jobId,
        ])
      : [];
    const accepted = !!job && ['accepted', 'scheduled', 'in_progress', 'done'].includes(job.stage);
    const quote =
      quotes.length === 0
        ? 'none'
        : approved && accepted
          ? 'accepted'
          : approved && play.linkSent
            ? 'sent'
            : 'draft';
    // Booked: a confirmed day in a diary, or an instant booking paid and waiting on the Feed to be claimed.
    const booked = play.jobId
      ? ((
          await admin<{ n: number }>(
            `select (select count(*)::int from bookings
                      where business_id = $1 and job_id = $2 and status = 'confirmed')
                  + (select count(*)::int from job_claims
                      where business_id = $1 and job_id = $2 and status in ('open', 'claimed')) as n`,
            [business.businessId, play.jobId],
          )
        )[0]?.n ?? 0)
      : 0;
    const keptOn = finishedJobId ?? play.jobId;
    const kept = keptOn
      ? await admin<{ body: string }>(
          `select body from turns
           where business_id = $1 and job_id = $2 `,
          [business.businessId, keptOn],
        )
      : [];
    const recordedOnJob = play.messageText
      ? kept.some((turn) => turn.body.toLowerCase().includes(play.messageText!.toLowerCase()))
      : false;
    const template = mine.find((wire) => wire.template)?.template;
    const fees = play.jobId
      ? await withBusiness(db, business, (scope) => invoiceFeePence(scope, play.jobId!))
      : 0;
    // A complaint about the work he did is with him: her words are on that job's thread and he was
    // told, with a link and never her words (the founder, 26 Nov 2026).
    const toHandyman = wiresSince(sentAt, emailAt).filter((wire) =>
      wire.to.replaceAll(/\D/g, '').endsWith(business.contractorPhone.replaceAll(/\D/g, '')),
    );
    const complaintWithHandyman = finishedJobId
      ? toHandyman.some(
          (wire) =>
            /not happy with the work/i.test(wire.body) &&
            wire.body.includes(`/jobs/${finishedJobId}/messages`) &&
            !(currentText && wire.body.includes(currentText)),
        ) &&
        (
          await admin<{ n: number }>(
            `select count(*)::int as n from turns t
             where t.business_id = $1 and t.job_id = $2 and t.direction = 'inbound'
               and exists (select 1 from events e where e.business_id = t.business_id
                           and e.subject_id = t.id and e.type = 'turn.complaint_passed')`,
            [business.businessId, finishedJobId],
          )
        )[0]!.n > 0
      : false;
    // What Ben was told on this beat: the reasons of the cards it opened on her conversation or jobs.
    const notices = open
      .filter(
        (item) =>
          !before.opened.has(item.id) &&
          ((!!item.jobId && (item.jobId === play.jobId || item.jobId === finishedJobId)) ||
            (!!item.conversationId &&
              item.conversationId === (stored?.conversationId ?? play.conversationId))),
      )
      .map((item) => item.reason);
    const handymanNotified = wiresSince(sentAt, emailAt).some(
      (wire) =>
        wire.to.replaceAll(/\D/g, '').endsWith(business.contractorPhone.replaceAll(/\D/g, '')) &&
        /now booked for/i.test(wire.body),
    );
    const storedCustomerMedia: ('photo' | 'video')[] = [];
    if (play.jobId) {
      const docs = await withBusiness(db, business, (scope) =>
        scope.tx
          .select()
          .from(schema.documents)
          .where(
            and(eq(schema.documents.businessId, scope.businessId), eq(schema.documents.jobId, play.jobId!)),
          ),
      );
      for (const doc of docs) {
        if (
          (doc.kind === 'customer_photo' || doc.kind === 'customer_video') &&
          doc.durability === 'stored' &&
          (await mediaStore.get(doc.storageKey))
        )
          storedCustomerMedia.push(doc.kind === 'customer_photo' ? 'photo' : 'video');
      }
    }
    const [lead] = play.jobId
      ? await admin<{ contractor_party_id: string }>(
          `select contractor_party_id from assignments
           where business_id = $1 and job_id = $2 and role = 'lead' and released_at is null`,
          [business.businessId, play.jobId],
        )
      : [];
    // What the lead's pay is a share of: his own price when the customer picked his offer.
    const [standing] = play.jobId
      ? await admin<{ own: boolean }>(
          `select (v.pricing ? 'ownPrice') as own from quotes q
           join quote_versions v on v.business_id = q.business_id and v.quote_id = q.id
           where q.business_id = $1 and q.job_id = $2 and v.status = 'approved'
           order by v.version_no desc limit 1`,
          [business.businessId, play.jobId],
        )
      : [];
    const heldBy = lead ? (castNames.get(lead.contractor_party_id) ?? 'someone else') : null;
    const picks = PICKS_JOURNEYS.includes(journey.id)
      ? {
          heldBy,
          pricePage: await pricePageOf(),
          ...(feedReader
            ? {
                feed: await feedPostOf(feedReader),
                payShareOf:
                  heldBy === feedReader
                    ? standing?.own
                      ? ('own_price' as const)
                      : ('handy_price' as const)
                    : null,
              }
            : {}),
        }
      : {};
    const caseId = stored?.file.id ?? null;
    const openCases = play.partyId
      ? ((
          await admin<{ n: number }>(
            `select count(*)::int as n from case_files where business_id = $1 and party_id = $2 and is_open`,
            [business.businessId, play.partyId],
          )
        )[0]?.n ?? 0)
      : 0;
    const [task] = stored
      ? await admin<{ raised_at: Date; due_at: string }>(
          `select raised_at, context->'callTask'->>'dueAt' as due_at from exceptions
            where business_id = $1 and conversation_id = $2 and reason = 'call_task' and resolved_at is null`,
          [business.businessId, stored.conversationId],
        )
      : [];
    return {
      threadHeld: stored
        ? ((await withBusiness(db, business, (scope) => threadHolds.state(scope, stored.conversationId)))
            ?.held ?? false)
        : false,
      callTaskDueMinutes: task ? (Date.parse(task.due_at) - task.raised_at.getTime()) / 60_000 : null,
      ...(lastCall ?? {}),
      ...(masked ?? {}),
      caseOpened: !!caseId && caseId !== before.caseId,
      sameCase: !!caseId && caseId === before.caseId,
      openCases,
      decisionRecorded: (await routerDecisions()) > before.decisions,
      handymanHolds: !!lead,
      ...picks,
      refusedWithReason: !!play.refused?.length && play.refused.every((reason) => reason.trim().length > 0),
      storedCustomerMedia,
      invoiceIssued: play.jobId
        ? (
            await admin<{ n: number }>(
              `select count(*)::int n from invoices where business_id=$1 and job_id=$2`,
              [business.businessId, play.jobId],
            )
          )[0]!.n > 0
        : false,
      invoiceFeePence: fees,
      handymanNotified,
      received: mine.map((wire) => wire.body),
      channel: mine.at(-1)?.channel ?? null,
      template: template ?? (mine.length ? false : null),
      elapsedMs: Date.now() - started,
      quote,
      booked: booked > 0,
      forBen,
      openHold:
        open.find(
          (item) =>
            item.kind === 'held' &&
            !!play.jobId &&
            item.jobId === play.jobId &&
            (WATCH_HELD_REASONS as readonly string[]).includes(item.reason ?? ''),
        )?.reason ?? 'none',
      watchCleared: (
        await admin<{ n: number }>(
          `select count(*)::int as n from events where business_id = $1 and type = 'agent.decided'
             and payload->>'skill' = 'watch' and payload->>'tool' = 'clear_moot_hold'`,
          [business.businessId],
        )
      )[0]!.n,
      aftercareActed:
        (
          await admin<{ acted: string | null }>(
            `select string_agg(distinct payload->>'action', ',' order by payload->>'action') as acted
               from events where business_id = $1 and type = 'agent.decided' and payload->>'skill' = 'aftercare'
                and payload->>'tool' in ('check_in_after_job', 'ask_for_review', 'chase_complaint')`,
            [business.businessId],
          )
        )[0]?.acted ?? 'none',
      bookingActed:
        (
          await admin<{ acted: string | null }>(
            `select string_agg(distinct payload->>'tool', ',' order by payload->>'tool') as acted
               from events where business_id = $1 and type = 'agent.decided' and payload->>'skill' = 'booking'`,
            [business.businessId],
          )
        )[0]?.acted ?? 'none',
      handymanSends: providers.messaging.sent.filter((message) =>
        message.to.includes(business.contractorPhone),
      ).length,
      // The one question as its own gate record has it: a sent turn on the finished job, with the fixed words,
      // whose recorded inbound sequence is that of the customer message it names, with no message of hers
      // recorded between that one and the question (order is the event record's sequence, never timestamps).
      guaranteeQuestions: finishedJobId
        ? (
            await admin<{ n: number }>(
              `select count(*)::int as n from events e
                 join turns q on q.business_id = e.business_id and q.id = e.subject_id
                 join events ea on ea.business_id = e.business_id and ea.type = 'turn.recorded'
                   and ea.subject_id = (e.payload->>'claimQuestionFor')::uuid
                 join turns a on a.business_id = ea.business_id and a.id = ea.subject_id
                where e.business_id = $1 and e.type = 'turn.recorded' and q.job_id = $2
                  and q.direction = 'outbound' and q.status in ('sent', 'delivered') and q.body = $3
                  and a.direction = 'inbound' and a.conversation_id = q.conversation_id
                  and (e.payload->>'inboundSequence')::bigint = ea.seq and ea.seq < e.seq
                  and not exists (select 1 from events ei join turns i on i.business_id = ei.business_id and i.id = ei.subject_id
                                   where ei.business_id = e.business_id and ei.type = 'turn.recorded'
                                     and i.conversation_id = q.conversation_id and i.direction = 'inbound'
                                     and ei.seq > ea.seq and ei.seq < e.seq)`,
              [business.businessId, finishedJobId, CLAIM_QUESTION],
            )
          )[0]!.n
        : 0,
      // What the provider was asked to send: one question reaches her, however many records say so.
      guaranteeQuestionSends: providers.messaging.sent.filter((wire) => wire.body === CLAIM_QUESTION).length,
      complaintWithHandyman,
      notices,
      quoteLines,
      quoteAmounts,
      currentQuote: play.jobId ? await standingQuote(play.jobId) : null,
      quoteVersions: [...new Map(quotes.map((row) => [row.version_no, row])).values()].map((row) => ({
        versionNo: Number(row.version_no),
        status: row.status,
        totalPence: Number(row.total_pence),
      })),
      hasQuoteLink: mine.some((wire) => /\/q\/|handy\.example\.invalid/i.test(wire.body)),
      recordedOnJob,
      ...(play.jobId ? { openCards: openCards || 'none', payUrl: invoice?.pay_url ?? null } : {}),
      ...(owed === null ? {} : { balance: owed > 0 ? ('due' as const) : ('paid' as const) }),
    };
  };

  return {
    standing: async () => (play.jobId ? standingQuote(play.jobId) : null),
    prepare: async (journey) => {
      play = fresh();
      play.bookingsBefore = await bookingsMade();
      journeyId = journey.id;
      // This recovery scenario exercises messaging without the optional routine call-first task.
      await setTestSetting(
        db,
        business,
        'call.first_enabled',
        journey.id !== 'ben-lifts-a-stop-messages-flow-again',
        now(),
      );
      // The business holds two numbers: its own line, which Ben calls from, and the handyman's
      // masked number, which every customer of his sees for him.
      await setTestSetting(db, business, 'call.pool_numbers', [MASKED_POOL, HANDYMAN_LINE], now());
      await withBusiness(db, business, (scope) =>
        setMaskedNumber(
          scope,
          { partyId: business.parties.contractor, maskedNumber: HANDYMAN_LINE, by: FIXTURE },
          now(),
        ),
      );
      clock.ms = TUESDAY;
      currentText = '';
      if (journey.id === 'fresh-enquiry-unplaced-location') clock.ms = Date.now();
      if (journey.fixture === 'booked-job') await prepareBooked(journey);
      else if (journey.fixture === 'assigned-message') await prepareMessage(journey);
      else if (journey.fixture === 'balance-due') await prepareBalanceDue();
      else play.phone = PHONE[journey.id] ?? nextPhone();
      play.email = `customer-${play.phone.replaceAll(/\D/g, '')}@example.invalid`;
      opening.name = journey.persona.name;
      opening.subject = journey.start?.subject ?? null;
      finishedJobId = null;
      finishedPartyId = null;
      completionConfirmed = false;
      if (journey.id === 'complaint' || journey.tags?.includes('aftercare')) await prepareFinished(journey);
      if (journey.start?.seed?.reviewUrl === true)
        await setTestSetting(
          db,
          business,
          'aftercare.review_url',
          'https://reviews.example.invalid/handy-services',
          now(),
        );
      if (journey.start?.seed?.optOut === 'marketing') await prepareMarketingStop(journey);
      if (journey.start?.seed?.standingQuote)
        await prepareApprovedQuote(journey.start.seed.standingQuote === 'accepted');
      if (PICKS_JOURNEYS.includes(journey.id)) await preparePicks(journey);
      // The call reaches Ben only while his line is open, a weekday that is no bank holiday: play it
      // at 10:00 on the next such day, whatever the time the test runs (10:00 UTC is 10:00 or 11:00
      // in the UK, both inside the day).
      if (journey.id === 'e2e-call-answered-by-ben-to-diary') {
        const day = new Date(Math.max(clock.ms, Date.now()));
        day.setUTCHours(10, 0, 0, 0);
        if (day.getTime() <= Math.max(clock.ms, Date.now())) day.setUTCDate(day.getUTCDate() + 1);
        while (outOfCallHours(day)) day.setUTCDate(day.getUTCDate() + 1);
        clock.ms = day.getTime();
      }
      // Ben has vetted a general fixer near the job, so the one quote for both jobs has someone to go to.
      if (journey.id === 'two-small-jobs-one-visit') {
        const partyId = await addTestHandyman(db, business, { skills: ['general_fixing'], now: now() });
        await withBusiness(db, business, (scope) =>
          vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-11-01', by: FIXTURE }, now()),
        );
      }
      // A job nobody can take has a card of its own; with a fixer near, a stop's "nothing waiting for
      // Ben" reads the stop alone.
      if (['stop-and-opt-out', 'ben-lifts-a-stop-messages-flow-again'].includes(journey.id)) {
        const partyId = await addTestHandyman(db, business, {
          skills: ['general_fixing', 'plumbing'],
          now: now(),
        });
        await withBusiness(db, business, (scope) =>
          vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-11-01', by: FIXTURE }, now()),
        );
      }
      // The business drafts with the quote agent for its journeys and the picks journeys (whose instant
      // price is the quote agent's verdict on the scope), and with the engine for every other: the
      // quote agent is the default drafter, so the engine is named, not assumed.
      const quoteAgent = QUOTE_AGENT_JOURNEYS.includes(journey.id) || PICKS_JOURNEYS.includes(journey.id);
      if (quoteAgent !== quoteAgentOn)
        await withBusiness(db, business, (scope) =>
          setQuotingSetting(scope, 'quoting.drafter', quoteAgent ? 'quote_agent' : 'engine', FIXTURE),
        );
      quoteAgentOn = quoteAgent;
      if (
        [
          'web-form-lead',
          'call-first-lead-reaches-chat-scoping',
          'ben-call-facts-to-scoping',
          'e2e-call-answered-by-ben-to-diary',
          'ben-call-missing-transcript',
          'inbound-call-routed-to-assignee-then-missed-call-text',
        ].includes(journey.id) ||
        journey.id.startsWith('r15-')
      )
        await withBusiness(db, business, async (scope) => {
          const benPhone =
            journey.id === 'inbound-call-routed-to-assignee-then-missed-call-text'
              ? '+441632960810'
              : '+441632960811';
          await writeSetting(scope, { key: 'call.ben_e164', value: benPhone, by: FIXTURE });
        });
    },
    play: async (beat, journey) => {
      lastCall = null;
      masked = null;
      feedReader = null;
      const sentAt = providers.messaging.sent.length;
      const emailAt = providers.email.sent.length;
      const started = Date.now();
      const voiceAt = voice.placed.length;
      const before = await caseState(journey);
      play.refused = null;
      await act(beat, journey);
      // An emergency is pushed at once to ring us on the business's own number, at any hour, and Ben
      // is rung only when the customer asks us to ring them (rulings 256, 279). This partial play has
      // no such ask, so nothing rings.
      // A stop's one confirming line (the captain's Q15) is queued work, as the production worker runs it.
      if (
        journey.id === 'stop-and-opt-out' &&
        beat.do === 'customer' &&
        /stop messaging/i.test(beat.text ?? '')
      ) {
        const ran = await worker.runDue();
        if (ran.dead) throw new Error(`the worker left ${ran.dead} jobs dead`);
      }
      // The complaint's notice to the handyman who did the job is queued work, as the production worker runs it.
      if ((journey.id === 'complaint' || journey.tags?.includes('aftercare')) && beat.do === 'customer') {
        const ran = await worker.runDue();
        if (ran.dead) throw new Error(`the worker left ${ran.dead} jobs dead`);
      }
      if (journey.id === 'emergency-any-hour' && beat.do === 'customer' && /pouring/.test(beat.text ?? '')) {
        if (voice.placed.length > voiceAt)
          throw new Error('the emergency rang Ben before the customer asked us to ring');
        const pushed = providers.messaging.sent.slice(sentAt).some((m) => /give us a ring on/.test(m.body));
        if (!pushed) throw new Error('the emergency was not pushed to ring us now');
      }
      if (
        journey.id === 'web-form-lead' &&
        beat.do === 'customer' &&
        beat.text === 'Could you call me?' &&
        beat.channel !== 'sms'
      ) {
        // The customer's ask queues Ben's call behind a heads-up; the door taps Ready as Ben would.
        const waiting = await admin<{ id: string }>(
          `select id from bridge_calls where business_id = $1 and status = 'ringing_assignee'
             and parent_call_sid is null and run_id like 'ben:%'`,
          [business.businessId],
        );
        for (const row of waiting)
          await ringWaitingCall(
            db,
            business,
            { bridgeId: row.id, via: 'ready', attempt: 0 },
            { ...bridge, now },
          );
        const call = voice.placed.slice(voiceAt)[0];
        if (!call || call.to !== '+441632960811' || call.from !== MASKED_POOL)
          throw new Error(
            `the requested call did not ring Ben from the pool number: ${JSON.stringify(voice.placed.slice(voiceAt))}`,
          );
      }
      return withReadings(await observe(journey, started, sentAt, emailAt, before));
    },
  };
}
