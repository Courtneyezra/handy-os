import { jobFieldKey } from '@handy-os/domain';
/**
 * The door the V1 journeys are played through.
 *
 * Every beat calls the product function that already owns that step: the desk's queue, the offer
 * chain, the price writer, the quote link, the handyman's message, Ben's reply through the one
 * gate. The models are scripted and the providers are in memory. Nothing here calls a live model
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
  onAssigneeAnswered,
  onAssigneeStatus,
  onBridgeAccepted,
  onBridgeNotice,
  onBridgeWhisper,
  onCustomerAnswered,
  onCustomerDialEnded,
  recordCallRecording,
  noteBridgeRecording,
  receiveForm,
  receiveMessage,
  conversationOf,
  sendHandymanMessage,
  sendMessage,
  loadCallSettings,
  setMaskedNumber,
  USE_THE_APP_CALL_LINE,
  USE_THE_APP_LINE,
} from '@handy-os/comms';
import {
  createFakeProviders,
  createFakeVoiceProvider,
  createFakeTranscriber,
  setTestSetting,
  type FakeProviders,
} from '@handy-os/comms/testing';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting, type Database } from '@handy-os/db';
import type { TestDatabase, SeededBusiness } from '@handy-os/db/testing';
import {
  CaseFileConflictError,
  allContactStops,
  liftStop,
  checkPersonMessage,
  landPersonMessage,
  listOpenExceptions,
  markCaseScoped,
  openCaseFileOf,
  openEnquiryJob,
  saveCaseFile,
  serviceAddressOf,
  threadHolds,
} from '@handy-os/desk';
import {
  JOURNEY_MEDIA_DIR,
  V1_MEDIA_DIR,
  V1_RECORDED_DIR,
  type Beat,
  type Journey,
  type JourneyDoor,
  type BeatObservation,
} from '@handy-os/evals';
import { addIdentifier, createParty, loadPrincipal, recordOptOut } from '@handy-os/identity';
import {
  invoiceFeePence,
  openCheckout,
  pricedLinesOfQuote,
  recordPaymentRequested,
  settleCheckout,
  createFakePaymentProvider,
  memoryObjectStore,
} from '@handy-os/money';
import { jobNeeds, matchJob, respondToOffer, startOfferChain } from '@handy-os/orchestration';
import { addTestHandyman, addTestJob, createFakeNotifier, milesNorth } from '@handy-os/orchestration/testing';
import type { IntakeLine } from '@handy-os/quoting';
import {
  approveOrEditQuote,
  QuoteEditRejectedError,
  decideHeldQuote,
  deliverApprovedQuote,
  loadQuoteVersion,
  loadCurrentQuoteVersions,
  onSiteMinutes,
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
  dateChangePicker,
  holdDateChange,
  confirmDateChange,
  loadJobBooking,
  capacityOverDays,
  startDays,
} from '@handy-os/scheduling';
import { createHandymanNotifier } from './handyman-notifier';
import { deskFor, workDeskQueue, PRODUCTION_DESK_FLAGS, type DeskWorkerDeps } from './desk-worker';
import { leadScopedTurn } from './lead-agent';
import { queueHandlers } from './handlers';
import { postcodeLocations } from './postcode-locations';
import { draftScopedQuote } from './quote-draft';
import { createWorker, type Worker } from './queue';

const DESK = systemActor('desk');
const FIXTURE = systemActor('v1-journey');
const TUESDAY = Date.parse('2026-10-06T09:00:00Z');
/** The business's own line in the plays, a pool number no handyman holds: a drama-range mobile, never a person's. */
const MASKED_POOL = '+447700900996';
/** The seeded handyman's masked number in the plays, a pool number: a drama-range mobile, never a person's. */
const HANDYMAN_LINE = '+447700900994';
/** Someone with no live job with the handyman, who has his number from long ago: an invented drama-range mobile. */
const STRANGER_PHONE = '+447700900991';

const PHONE: Record<string, string> = {
  complaint: '+447700900810',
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
  partyId: string | null;
  jobId: string | null;
  quoteId: string | null;
  versionId: string | null;
  heldVersionId: string | null;
  lines: DraftLine[];
  linkSent: boolean;
  messageText: string | null;
  /** The handyman's request on the last beat was refused, with the reasons he was given. */
  refused: string[] | null;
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
  transcribedAt: number;
  handedToDeskAt: number;
}

/** Ben's handset in the plays: a drama-range landline, as the call settings hold it. */
const BEN_PHONE = '+441632960811';

const fresh = (): Play => ({
  phone: '',
  conversationId: null,
  partyId: null,
  jobId: null,
  quoteId: null,
  versionId: null,
  heldVersionId: null,
  lines: [],
  linkSent: false,
  messageText: null,
  refused: null,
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
  if (/not happy|peeling|sealant/i.test(text))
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

/** Scoping detail before any quote that the live classifiers read as an amendment (the local messaging bench, 22 Oct 2026). */
const PRE_QUOTE_CORRECTION = /two shelves not three/i;

/** The burst answering the scoping question on the bench (22 Oct 2026): what the shelves are and where they go. */
const SCOPING_BURST = /They're oak\nabout 90cm each/;

/** The bench's two small jobs in one message (two-small-jobs-one-visit). */
const TWO_SMALL_JOBS = /toilet seat that needs change and a picture/i;

/** The case router's reading of a message (WP1): where it belongs, as sure as a plain message lets it be. */
const scriptCaseReading = (text: string, user: string) => {
  const cases = [...user.split('\nMessage:\n')[0]!.matchAll(/^- (case:[^:\s]+): /gm)].map(
    (match) => match[1]!,
  );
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
    intent: /not happy|peeling|sealant/i.test(text)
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
 * The end-to-end journeys: one input type each (WhatsApp text, a photo, the web form, SMS), then the
 * whole chain to a booked day in the handyman's diary. They run as `fresh-enquiry-job-pack` does.
 */
const E2E_DIARY_JOURNEYS = [
  'e2e-whatsapp-text-to-diary',
  'e2e-whatsapp-photo-to-diary',
  'e2e-web-form-to-diary',
  'e2e-sms-to-diary',
  'e2e-call-answered-by-ben-to-diary',
  'e2e-whatsapp-photo-only-to-diary',
];
/** The journeys that run as `fresh-enquiry-job-pack`: the run waits for a ready offer pack. */
const FRESH_ENQUIRY_JOURNEYS = ['fresh-enquiry-job-pack', ...E2E_DIARY_JOURNEYS];

/** The journeys whose lead is matched and offered on the door's own clock (`prepareLeadOffer`). */
const LEAD_OFFER_JOURNEYS = [
  'lead-to-handyman-approved-quote',
  'fresh-enquiry-job-pack',
  'customer-asks-about-a-sent-quote',
  ...E2E_DIARY_JOURNEYS,
];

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
const scriptLead = (text: string, messages: AgentMessage[]): LeadStep => {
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
            link?: string;
          };
        } catch {
          return null;
        }
      })
      .find((r) => r?.lines);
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
            'Happy to do both on one visit. Have you got the new toilet seat already?\n\nFancy a quick call?',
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
        { name: 'offer_call', input: { when: 'now' } },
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
          name: 'escalate',
          input: { target: 'ben', reason: 'other', note: 'the customer cannot say what kind of tap it is' },
        },
        leadSend('No problem. Ben will pick this up.'),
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
  if (/best you can|discount|cheaper|give a price/i.test(text))
    return {
      tools: [
        {
          name: 'escalate',
          input: { target: 'ben', reason: 'pricing', note: 'customer asks Ben about pricing' },
        },
        leadSend('Ben will pick this up.'),
      ],
    };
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
        leadSend('Thanks Karen. Is it a two-storey house, and is the downpipe blocked too?'),
      ],
    };
  if (/boxing in some exposed pipes/i.test(text))
    return {
      tools: [
        leadBrief(n, [
          ['job_type', 'box in exposed bathroom pipework'],
          ['postcode', 'NG11 8DR'],
        ]),
        leadSend(
          'Thanks Nadia. Roughly how long is the run of pipe, and would you like it painted to match?',
        ),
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
        leadSend('Thanks Fiona. Roughly what size is the shed, and is the boarding underneath still sound?'),
      ],
    };
  if (/about 8 by 6/i.test(text))
    return {
      tools: [leadBrief(n, [['shed_size', '8x6 ft, boarding sound']]), leadSend('Thanks, that helps.')],
    };
  if (/come back to you next month/i.test(text))
    return { tools: [leadSend('No problem Fiona, whenever suits.')] };
  if (/ready to go ahead with the shed roof/i.test(text))
    return { tools: [leadSend("Great, thanks Fiona. We'll get the shed roof quote ready for you.")] };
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
  options: { receive?: typeof receiveMessage } = {},
): JourneyDoor {
  const recordInbound = options.receive ?? receiveMessage;
  const providers: FakeProviders = createFakeProviders();
  const notifier = createFakeNotifier();
  const handymanPhones = new Map<string, string>();
  const voice = createFakeVoiceProvider();
  const clock = { ms: TUESDAY };
  const now = () => new Date(clock.ms);
  const gateNotifier = createHandymanNotifier(db, providers, now);
  const bridge = { publicBaseUrl: 'https://api.handy.example.invalid', voice, providers };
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
  // Unknown until the first journey sets it: the business starts on the default drafter.
  let quoteAgentOn: boolean | null = null;
  let benReplies = 0;
  let phones = 820;
  let play = fresh();
  /** What Ben's call on this beat showed, for the beat's checkpoints. */
  let lastCall: CallSeen | null = null;
  /** What a text or a call to the handyman's masked number on this beat did (WP6). */
  let masked: Pick<BeatObservation, 'relayedTo' | 'maskedCall' | 'toldToUseApp'> | null = null;
  const client = new FakeModelClient({
    router: callRepliesRead({}, (call) =>
      call.system === CASE_ROUTER_SYSTEM
        ? scriptCaseReading(currentText, call.user)
        : call.system === COMMUNICATION_SYSTEM && PRE_QUOTE_CORRECTION.test(currentText)
          ? { communication: { kind: 'none', confidence: 1 }, scopeAmendment: true }
          : scriptRouter(currentText),
    ),
    specialist: (call) => {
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
      if (call.system.startsWith(QUOTE_AGENT_SYSTEM))
        return call.user.includes('customer_answers') ? ANSWERED_DRAFT : REOPENING_DRAFT;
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
    lead: ({ messages }) => scriptLead(currentText, messages ?? []),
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
    // The gate journeys' NG9 address is placed, so a passed gate tells the customer the quote will
    // follow (an unplaced postcode is Ben's to come back on); fresh-enquiry-unplaced-location's is not.
    locatePostcode: postcodeLocations(JSON.stringify({ 'NG1 1AA': milesNorth(0), 'NG9 2AB': milesNorth(0) })),
    // As the production worker runs it: each burst is put on a case first, SMS and email included (the founder's decision of 18 Nov 2026).
    ...PRODUCTION_DESK_FLAGS,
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
      notifier: {
        offerMade: (notice) =>
          handymanPhones.has(notice.contractorPartyId)
            ? gateNotifier.offerMade(notice)
            : notifier.offerMade(notice),
        jobUnassigned: (notice) => notifier.jobUnassigned(notice),
      },
      providers,
      comms: { providers },
      payments: createFakePaymentProvider(),
      bridge,
    }),
    clock: now,
  });

  const nextPhone = () => `+447700900${phones++}`;
  let extraLines = 0;
  /**
   * Give a handyman the door makes his own masked number, as Ben would: a drama-range mobile added to
   * the business's numbers, taken back from whoever held it in an earlier journey.
   */
  const giveLine = (partyId: string) =>
    withBusiness(db, business, async (scope) => {
      const number = `+447700900${700 + (extraLines++ % 80)}`;
      const { poolNumbers } = await loadCallSettings(scope);
      if (!poolNumbers.includes(number))
        await writeSetting(scope, { key: 'call.pool_numbers', value: [...poolNumbers, number], by: FIXTURE });
      const holders = await scope.tx
        .select({ partyId: schema.contractorProfiles.partyId })
        .from(schema.contractorProfiles)
        .where(
          and(
            eq(schema.contractorProfiles.businessId, scope.businessId),
            eq(schema.contractorProfiles.maskedNumber, number),
          ),
        );
      for (const holder of holders)
        if (holder.partyId !== partyId)
          await setMaskedNumber(scope, { partyId: holder.partyId, maskedNumber: null, by: FIXTURE }, now());
      await setMaskedNumber(scope, { partyId, maskedNumber: number, by: FIXTURE }, now());
    });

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

  const customer = async (
    text: string,
    channel: 'whatsapp' | 'sms' | 'email' | 'form',
    attachments: string[] = [],
    burst: string[] = [],
  ): Promise<void> => {
    if (channel === 'email') throw new Error('the door does not play email');
    if (burst.length && channel !== 'whatsapp') throw new Error('a burst is WhatsApp messages');
    // A burst is read as one: the scripted readings see its messages as the router and the desk join them.
    currentText = [text, ...burst].join('\n');
    const inbound = attachments.map((name) => {
      const contentType = name.endsWith('.jpg')
        ? 'image/jpeg'
        : name.endsWith('.mp4')
          ? 'video/mp4'
          : name.endsWith('.ogg')
            ? 'audio/ogg'
            : 'image/png';
      const ref = `scripted/${randomUUID()}/${name}`;
      providerMedia.set(ref, {
        bytes: new Uint8Array(
          readFileSync(join(existsSync(join(V1_MEDIA_DIR, name)) ? V1_MEDIA_DIR : JOURNEY_MEDIA_DIR, name)),
        ),
        contentType,
      });
      return { contentType, ref };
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
        : await recordInbound(
            db,
            business,
            {
              channel,
              from: `${prefix}${play.phone}`,
              to: `${prefix}${business.businessPhone}`,
              body: text,
              media: inbound,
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
   * A priced job only these handymen fit, going north, put to the nearest. With `reachable`, each has
   * a drama-range phone and an open thread, so what he is sent arrives as it would for a real handyman.
   */
  const prepareOffers = async (miles: readonly number[] = [1, 3], reachable = false): Promise<void> => {
    await admin(`update queue.jobs set status = 'done' where status = 'pending'`);
    const skill = `v1_${randomUUID().slice(0, 8)}`;
    const at = now();
    for (const distance of miles) {
      const partyId = await addTestHandyman(db, business, {
        skills: [skill],
        base: milesNorth(distance),
        now: at,
      });
      await giveLine(partyId);
      if (!reachable) continue;
      const phone = nextPhone();
      await withBusiness(db, business, (scope) =>
        addIdentifier(scope, {
          partyId,
          address: { kind: 'phone_e164', value: phone },
          source: 'staff',
          by: FIXTURE,
        }),
      );
      handymanPhones.set(partyId, phone);
      await openHandymanSession(phone);
    }
    const jobId = await addTestJob(db, business, {
      priced: true,
      skills: [skill],
      customerPartyId: business.parties.customer,
    });
    play.jobId = jobId;
    await withBusiness(db, business, (scope) => startOfferChain(scope, { jobId, by: DESK }, at));
  };

  const prepareLeadOffer = async (): Promise<void> => {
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
    handymanPhones.set(business.parties.contractor, business.contractorPhone);
    clock.ms = Date.now();
    const at = now();
    for (const miles of [40, 1, 3]) {
      const partyId = await addTestHandyman(db, business, {
        skills: ['plumbing'],
        base: milesNorth(miles),
        radiusMiles: 5,
        now: at,
      });
      await giveLine(partyId);
      const phone = nextPhone();
      await withBusiness(db, business, (scope) =>
        addIdentifier(scope, {
          partyId,
          address: { kind: 'phone_e164', value: phone },
          source: 'staff',
          by: FIXTURE,
        }),
      );
      handymanPhones.set(partyId, phone);
    }
    for (const phone of handymanPhones.values()) await openHandymanSession(phone);
  };

  /** Step-8 seam journeys use an actual offer and the production notifier, with fake approval only in the fixture. */
  const prepareAcceptedContact = async (journey: Journey): Promise<void> => {
    await admin(`update queue.jobs set status = 'done' where status = 'pending'`);
    handymanPhones.clear();
    const phone = nextPhone();
    play.partyId = await withBusiness(db, business, async (scope) => {
      const partyId = await createParty(scope, {
        displayName: journey.persona.name,
        createdFrom: 'staff',
        by: FIXTURE,
      });
      await addIdentifier(scope, {
        partyId,
        address: { kind: 'phone_e164', value: phone },
        source: 'test',
        by: FIXTURE,
      });
      for (const [key, value] of Object.entries({
        'app.public_origin': 'https://app.example.invalid',
        'comms.approved_templates':
          journey.fixture === 'cold-offer-approved'
            ? { handy_handyman_notice: { id: `HX${'8'.repeat(32)}`, approved: true } }
            : journey.fixture === 'accepted-contact'
              ? // Her window has shut: she hears his name by the approved template (ruling 276).
                { handyman_assigned_v1: { id: `HX${'6'.repeat(32)}`, approved: true } }
              : {},
      })) {
        await writeSetting(scope, { key, value, by: FIXTURE });
      }
      return partyId;
    });
    play.phone = phone;
    const skill = `v1_${randomUUID().slice(0, 8)}`;
    const handyman = await addTestHandyman(db, business, {
      skills: [skill],
      now: now(),
      ...(journey.fixture === 'accepted-contact' ? { displayName: 'Dave Example' } : {}),
    });
    await giveLine(handyman);
    const workerPhone = nextPhone();
    await withBusiness(db, business, (scope) =>
      addIdentifier(scope, {
        partyId: handyman,
        address: { kind: 'phone_e164', value: workerPhone },
        source: 'test',
        by: FIXTURE,
      }),
    );
    handymanPhones.set(handyman, workerPhone);
    if (journey.fixture === 'accepted-contact') await openHandymanSession(workerPhone);
    play.jobId = await addTestJob(db, business, {
      customerPartyId: play.partyId,
      skills: [skill],
      priced: true,
    });
    await withBusiness(db, business, (scope) =>
      startOfferChain(scope, { jobId: play.jobId!, by: DESK }, now()),
    );
  };

  const prepareDraft = async (existingJobId?: string): Promise<void> => {
    const jobId =
      existingJobId ??
      (await withBusiness(db, business, async (scope) => {
        const objectiveId = randomUUID();
        await scope.tx.insert(schema.objectives).values({
          id: objectiveId,
          businessId: scope.businessId,
          title: 'Tap and shelves',
          requestedByPartyId: business.parties.customer,
        });
        await appendEvent(scope, {
          type: 'objective.created',
          actor: FIXTURE,
          subjectId: objectiveId,
          payload: {},
          idempotencyKey: `v1:objective:${objectiveId}`,
        });
        const created = randomUUID();
        await scope.tx.insert(schema.jobs).values({
          id: created,
          businessId: scope.businessId,
          objectiveId,
          customerPartyId: business.parties.customer,
          stage: 'scoping',
        });
        await appendEvent(scope, {
          type: 'job.created',
          actor: FIXTURE,
          subjectId: created,
          payload: { objectiveId, stage: 'scoping' },
          idempotencyKey: `v1:job:${created}`,
          jobId: created,
        });
        const assignmentId = randomUUID();
        await scope.tx.insert(schema.assignments).values({
          id: assignmentId,
          businessId: scope.businessId,
          jobId: created,
          contractorPartyId: business.parties.contractor,
          role: 'lead',
        });
        await appendEvent(scope, {
          type: 'assignment.made',
          actor: FIXTURE,
          subjectId: assignmentId,
          payload: { jobId: created, contractorPartyId: business.parties.contractor, role: 'lead' },
          idempotencyKey: `v1:assignment:${assignmentId}`,
          jobId: created,
        });
        return created;
      }));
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
    if (!existingJobId) {
      play.partyId = business.parties.customer;
      play.phone = business.customerPhone;
    }
    play.quoteId = drafted.quoteId;
    play.versionId = drafted.versionId;
    play.lines = view.lines.map((line) => ({ lineKey: line.lineKey, description: line.description }));
  };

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

  /** The enquiry's job given the seeded handyman and a draft quote, for a journey that opened with no quote. */
  const draftOnEnquiry = async (): Promise<void> => {
    if (!play.jobId) throw new Error('the enquiry has no job to quote');
    await withBusiness(db, business, async (scope) => {
      const assignmentId = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id: assignmentId,
        businessId: scope.businessId,
        jobId: play.jobId!,
        contractorPartyId: business.parties.contractor,
        role: 'lead',
      });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: FIXTURE,
        subjectId: assignmentId,
        payload: { jobId: play.jobId!, contractorPartyId: business.parties.contractor, role: 'lead' },
        idempotencyKey: `v1:assignment:${assignmentId}`,
        jobId: play.jobId!,
      });
    });
    await prepareDraft(play.jobId);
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
        { missed_call_utility_v2: { approved: true, id: `HX${'a'.repeat(32)}` } },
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
      // Placed through the offer chain, so the job's masked session opens as it does live.
      if (
        journey.id === 'inbound-call-routed-to-assignee-then-missed-call-text' ||
        journey.id === 'customer-reaches-handyman-on-his-number'
      ) {
        await priceTestJob(scope, jobId);
        const version = (await loadCurrentQuoteVersions(scope, [jobId])).get(jobId);
        if (!version) throw new Error('the fixture job has no current quote');
        const offerId = randomUUID();
        const at = now();
        await scope.tx.insert(schema.offers).values({
          id: offerId,
          businessId: scope.businessId,
          jobId,
          contractorPartyId: business.parties.contractor,
          rank: 1,
          offeredAt: at,
          expiresAt: new Date(at.getTime() + 30 * 60_000),
        });
        await appendEvent(scope, {
          type: 'offer.made',
          actor: FIXTURE,
          subjectId: offerId,
          payload: {
            jobId,
            contractorPartyId: business.parties.contractor,
            rank: 1,
            quoteVersionId: version.id,
          },
          idempotencyKey: `v1:offer:${offerId}`,
          jobId,
        });
        const by = await loadPrincipal(scope, business.parties.contractor);
        if (!by) throw new Error('the handyman has no principal');
        await respondToOffer(scope, { offerId, response: 'accepted', by }, at);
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
    await approveOrEditQuote(
      db,
      business,
      { versionId: play.versionId!, byPartyId: business.parties.contractor },
      now(),
    );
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
  };

  const requireHandymanDelivery = (partyId: string, lead: string): void => {
    const phone = handymanPhones.get(partyId);
    if (
      !phone ||
      !providers.messaging.sent.some(
        (message) =>
          message.to.replaceAll(/\D/g, '') === phone.replaceAll(/\D/g, '') &&
          message.body.includes(lead) &&
          message.body.includes(`/jobs/${play.jobId}`),
      )
    )
      throw new Error('the selected handyman did not receive the notice');
  };

  const act = async (beat: Beat, journey: Journey): Promise<void> => {
    switch (beat.do) {
      case 'book': {
        if (!play.jobId || !play.versionId) throw new Error('no approved quote to book');
        await withBusiness(db, business, async (scope) => {
          const view = await loadQuoteVersion(scope, play.versionId!);
          if (!view || view.status !== 'approved') throw new Error('the quote is not approved');
          const [lead] = await scope.tx
            .select()
            .from(schema.assignments)
            .where(
              and(
                eq(schema.assignments.businessId, scope.businessId),
                eq(schema.assignments.jobId, play.jobId!),
              ),
            );
          if (!lead) throw new Error('no handyman');
          const days = await capacityOverDays(
            scope,
            { contractorPartyId: lead.contractorPartyId, from: addDays(ukDay(now()), 1), days: 30 },
            now(),
          );
          const day = startDays(days, onSiteMinutes(view.lines))[0];
          if (!day) throw new Error('no available visit day');
          const held = await holdSlot(
            scope,
            {
              jobId: play.jobId!,
              contractorPartyId: lead.contractorPartyId,
              day,
              slot: 'am',
              minutes: onSiteMinutes(view.lines),
              by: FIXTURE,
            },
            now(),
          );
          const { checkout } = await openCheckout(
            scope,
            {
              jobId: play.jobId!,
              quoteVersionId: view.id,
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
              payUrl: 'https://pay.example.invalid',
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
        });
        return;
      }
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
      case 'customer':
        await customer(beat.text ?? '', beat.channel ?? 'whatsapp', beat.media, beat.burst);
        return;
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
      case 'handyman_respond': {
        const open = (
          await admin<{ id: string; contractor_party_id: string }>(
            `select id, contractor_party_id from offers
             where business_id = $1 and job_id = $2 and response is null
             order by rank`,
            [business.businessId, play.jobId],
          )
        )[0];
        if (!open) {
          const debug = await withBusiness(db, business, async (scope) => ({
            needs: await jobNeeds(scope, play.jobId!),
            fits: await matchJob(scope, { jobId: play.jobId! }, now()),
          }));
          throw new Error(`there is no open offer to answer for ${journey.id}: ${JSON.stringify(debug)}`);
        }
        if (journey.id === 'lead-to-handyman-approved-quote') {
          const [timed] = await admin<{ customer_timeframe: { urgency: string; label: string } | null }>(
            'select customer_timeframe from jobs where id = $1',
            [play.jobId],
          );
          if (timed?.customer_timeframe?.urgency !== 'next_two_weeks')
            throw new Error('the offer job lost the customer timeframe');
        }
        if (journey.id === 'lead-to-handyman-approved-quote')
          requireHandymanDelivery(open.contractor_party_id, 'A job has been offered to you.');
        const by = await withBusiness(db, business, (scope) =>
          loadPrincipal(scope, open.contractor_party_id),
        );
        if (!by) throw new Error('the handyman has no principal');
        await withBusiness(db, business, (scope) =>
          respondToOffer(scope, { offerId: open.id, response: beat.response, by }, now()),
        );
        return;
      }
      case 'handyman_approve': {
        if (!play.versionId && journey.id === 'old-stop-new-enquiry') await draftOnEnquiry();
        if (!play.versionId) throw new Error('there is no quote to approve');
        const [assignment] = await admin<{ contractor_party_id: string }>(
          `select contractor_party_id from assignments
           where business_id = $1 and job_id = $2 and role = 'lead'`,
          [business.businessId, play.jobId],
        );
        if (!assignment) throw new Error('the job has no assigned handyman');
        if (journey.id === 'lead-to-handyman-approved-quote')
          requireHandymanDelivery(assignment.contractor_party_id, 'A quote is ready for you to approve.');
        const standing = await withBusiness(db, business, (scope) =>
          loadQuoteVersion(scope, play.versionId!),
        );
        const sentToOperator = new Set<string>();
        const lines = (beat.lines ?? []).flatMap((change) => {
          const re = new RegExp(change.line, 'i');
          const line = play.lines.find((item) => re.test(item.description));
          if (!line) throw new Error(`no quote line matches /${change.line}/`);
          // Materials go in full, as they should now stand: what the line has, and what he adds.
          const held = standing?.lines.find((item) => item.lineKey === line.lineKey)?.materials ?? [];
          const materials = change.addMaterials
            ? [
                ...held.flatMap((material) =>
                  material.skuCode ? [{ skuCode: material.skuCode, quantity: material.quantity }] : [],
                ),
                ...change.addMaterials.map((added) => ({ skuCode: added.sku, quantity: added.quantity })),
              ]
            : undefined;
          if (change.sendToBen) sentToOperator.add(line.lineKey);
          // A line he only sends to Ben changes nothing on the quote itself.
          if (!change.minutes && !materials && !change.remove && !change.assumptions) return [];
          return [
            {
              lineKey: line.lineKey,
              ...(change.minutes !== undefined ? { minutes: change.minutes } : {}),
              ...(materials ? { materials } : {}),
              ...(change.remove ? { remove: true as const } : {}),
              ...(change.assumptions ? { assumptions: change.assumptions } : {}),
            },
          ];
        });
        let decision;
        try {
          decision = await approveOrEditQuote(
            db,
            business,
            {
              versionId: play.versionId,
              byPartyId: assignment.contractor_party_id,
              ...(lines.length ? { edit: { lines } } : {}),
              ...(sentToOperator.size ? { sentToOperator: [...sentToOperator] } : {}),
            },
            now(),
          );
        } catch (error) {
          // Refused with the reasons he is shown, and nothing is written (PRD requirement 17).
          if (!(error instanceof QuoteEditRejectedError)) throw error;
          play.refused = [...error.errors];
          return;
        }
        play.quoteId = decision.quoteId;
        play.jobId = decision.jobId;
        if (decision.status === 'held') play.heldVersionId = decision.versionId;
        if (decision.status === 'approved') {
          // An edit writes a new version: the customer books against it, not the draft it replaced.
          play.versionId = decision.versionId;
          const delivered = await deliverApprovedQuote(db, business, {
            publicSiteOrigin: 'https://quotes.example.invalid',
            providers,
            now: now(),
            quoteId: decision.quoteId,
            versionId: decision.versionId,
            jobId: decision.jobId,
          });
          if (!delivered) throw new Error('the approved quote was not delivered');
          play.linkSent = true;
        }
        return;
      }
      case 'ben_decide': {
        if (!play.heldVersionId) throw new Error('there is no held quote to decide');
        const decision = await decideHeldQuote(db, business, {
          versionId: play.heldVersionId,
          byPartyId: business.parties.operator,
          decision: beat.decision,
        });
        play.quoteId = decision.quoteId;
        play.jobId = decision.jobId;
        if (beat.decision === 'approve' && decision.status === 'approved') {
          const delivered = await deliverApprovedQuote(db, business, {
            publicSiteOrigin: 'https://quotes.example.invalid',
            providers,
            now: now(),
            quoteId: decision.quoteId,
            versionId: decision.versionId,
            jobId: decision.jobId,
          });
          if (!delivered) throw new Error('the approved quote was not delivered');
          play.linkSent = true;
        }
        return;
      }
      case 'handyman_message': {
        if (!play.jobId) throw new Error('there is no job to write about');
        play.messageText = beat.text;
        const result = await sendHandymanMessage(
          db,
          business,
          {
            jobId: play.jobId,
            contractorPartyId: business.parties.contractor,
            text: beat.text,
            idempotencyKey: `v1:${journey.id}:message`,
          },
          { providers, now },
        );
        if (result.outcome !== 'sent') throw new Error(`the handyman's message was ${result.outcome}`);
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
        // He hears a whisper naming the job before he is joined; unanswered, Ben's phone rings next.
        const whisper = await onBridgeWhisper(db, business, bridge.id, deps);
        const [title] = await admin<{ title: string }>(
          `select o.title from jobs j join objectives o on o.business_id = j.business_id and o.id = j.objective_id
           where j.business_id = $1 and j.id = $2`,
          [business.businessId, play.jobId],
        );
        const ended = { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: 0 };
        const fallback = await onInboundDialEnded(db, business, bridge.id, 'assignee', ended, deps);
        await onInboundDialEnded(db, business, bridge.id, 'business', ended, deps);
        masked = {
          maskedCall:
            !twiml.includes(from) &&
            twiml.includes('record="record-from-answer-dual"') &&
            twiml.includes('<Say') &&
            !!title &&
            whisper.toLowerCase().includes(title.title.trim().slice(0, 60).toLowerCase()) &&
            /\+44163296081[01]/.test(fallback) &&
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
          // Ben hears who is calling and presses 1 (his inbound screen), then the call ends.
          await onBridgeAccepted(db, business, call.id, '1', deps);
          await onInboundDialEnded(
            db,
            business,
            call.id,
            'business',
            { dialStatus: 'completed', dialCallSid: null, durationSeconds: 60 },
            deps,
          );
          // Play the empty call turn first: the ready transcript must wake it after this skip.
          await workDeskQueue(db, business, { providers, now, desk: { client }, leadAgent: true });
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
        const fallback = await onInboundDialEnded(db, business, bridge.id, 'assignee', ended, deps);
        if (!fallback.includes('+441632960810'))
          throw new Error('the inbound call did not ring the business fallback');
        await onInboundDialEnded(db, business, bridge.id, 'business', ended, deps);
        return;
      }
      case 'ben_call':
        lastCall = await benCall(beat.recording, journey);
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
      case 'clock':
        clock.ms += ((beat.days ?? 0) * 24 * 60 + (beat.hours ?? 0) * 60 + (beat.minutes ?? 0)) * 60_000;
        return;
      case 'run': {
        const awaitedState = FRESH_ENQUIRY_JOURNEYS.includes(journey.id)
          ? 'offerPackReady'
          : journey.id === 'lead-to-handyman-approved-quote'
            ? 'job with next_two_weeks timeframe and pending or accepted offer'
            : null;
        const deadline = Date.now() + 60_000;
        do {
          if (awaitedState) clock.ms = Math.max(clock.ms, Date.now());
          const ran = await worker.runDue();
          if (ran.dead) throw new Error(`the worker left ${ran.dead} jobs dead`);
          if (!awaitedState) break;
          if (!play.jobId && play.partyId) {
            const stored = await withBusiness(db, business, (scope) => openCaseFileOf(scope, play.partyId!));
            play.jobId = stored?.jobId ?? null;
          }
          if (FRESH_ENQUIRY_JOURNEYS.includes(journey.id)) {
            if (await offerPackIsReady()) break;
          } else {
            const [ready] = await admin<{ id: string }>(
              `select j.id from jobs j
               join offers o on o.business_id = j.business_id and o.job_id = j.id
               where j.business_id = $1 and j.id = $2
                 and j.customer_timeframe->>'urgency' = 'next_two_weeks'
                 and (o.response is null or o.response = 'accepted') limit 1`,
              [business.businessId, play.jobId],
            );
            if (ready) break;
          }
          if (Date.now() >= deadline)
            throw new Error(`Timed out after 60 seconds waiting for ${awaitedState} in ${journey.id}`);
          await new Promise((resolve) => setTimeout(resolve, 25));
        } while (awaitedState);
        if (LEAD_OFFER_JOURNEYS.includes(journey.id) && play.jobId) {
          const [quote] = await admin<{ id: string }>(
            `select id from quotes where business_id = $1 and job_id = $2`,
            [business.businessId, play.jobId],
          );
          if (quote) {
            const [version] = await admin<{ id: string }>(
              `select id from quote_versions where business_id = $1 and quote_id = $2 order by version_no desc limit 1`,
              [business.businessId, quote.id],
            );
            if (version) {
              play.quoteId = quote.id;
              play.versionId = version.id;
              const view = await withBusiness(db, business, (scope) => loadQuoteVersion(scope, version.id));
              play.lines =
                view?.lines.map((line) => ({ lineKey: line.lineKey, description: line.description })) ?? [];
            }
          }
        }
        return;
      }
      default:
        throw new Error(`the door does not play ${beat.do}`);
    }
  };

  /**
   * Ben's call to the lead, played back from a recorded exchange (v1/recorded/<name>): the bridge's own
   * handlers are called with Twilio's recorded fields, each at its recorded second on the door's clock,
   * and the recording is read through the Deepgram adapter answering with Deepgram's recorded body.
   */
  const benCall = async (name: string, journey: Journey): Promise<CallSeen> => {
    const twilio = JSON.parse(
      readFileSync(join(V1_RECORDED_DIR, name, 'twilio.json'), 'utf8'),
    ) as RecordedTwilio;
    const deepgram = JSON.parse(readFileSync(join(V1_RECORDED_DIR, name, 'deepgram.json'), 'utf8')) as {
      response: unknown;
    };
    if (!play.partyId) throw new Error('there is no lead for Ben to call');
    const stored = await withBusiness(db, business, (scope) => openCaseFileOf(scope, play.partyId!));
    if (!stored) throw new Error('the lead has no open case');
    const deps = { ...bridge, now };
    const placedAt = clock.ms;
    const placed = await placeBenCall(
      db,
      business,
      {
        conversationId: stored.conversationId,
        runId: `v1:${journey.id}:${randomUUID()}`,
        jobId: stored.jobId,
      },
      deps,
    );
    if (!placed.ok || placed.duplicate)
      throw new Error(`Ben's call was not placed: ${JSON.stringify(placed)}`);
    const benLeg = voice.placed.at(-1);
    if (!benLeg || benLeg.to !== BEN_PHONE || !benLeg.machineDetection)
      throw new Error('Ben was not rung first, with answering-machine detection');
    const [row] = await admin<{ parent_call_sid: string }>(
      'select parent_call_sid from bridge_calls where business_id = $1 and id = $2',
      [business.businessId, placed.bridgeId],
    );
    // The recorded parent call stands for the call the fake provider placed, and each other recorded
    // id for a fresh one, so a second play on the same database is a second call.
    const replayed = new Map<string, string>();
    const sid = (value: string | undefined) =>
      value === undefined
        ? null
        : value === twilio.parentCallSid
          ? row!.parent_call_sid
          : (replayed.get(value) ??
            replayed.set(value, `${value.slice(0, 2)}${randomUUID().replaceAll('-', '')}`).get(value)!);
    let screen = '';
    let dial = '';
    let notice = '';
    for (const callback of twilio.callbacks) {
      clock.ms = placedAt + callback.at * 1000;
      const f = callback.fields;
      if (callback.route === 'answer')
        screen = await onAssigneeAnswered(
          db,
          business,
          placed.bridgeId,
          { answeredBy: f.AnsweredBy ?? null, callSid: sid(f.CallSid) },
          deps,
        );
      else if (callback.route === 'accept')
        dial = await onBridgeAccepted(db, business, placed.bridgeId, f.Digits ?? '', deps);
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
    clock.ms = placedAt + twilio.transcribedAt * 1000;
    await noteBridgeRecording(db, business, row!.parent_call_sid, {
      ...deps,
      transcriber: createDeepgramCallTranscriber({
        apiKey: 'invented-replay-key',
        fetch: async () => Response.json(deepgram.response),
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
    const noticeWords = 'This call is recorded so it can be kept on the job.';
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
      recordingNotice:
        screen.includes(noticeWords) && dial.includes(noticeWords) && notice.includes(noticeWords),
      pressOneToConnect:
        /<Gather input="dtmf" numDigits="1"/.test(screen) &&
        screen.includes('Press 1 to connect.') &&
        !screen.includes(customerPhone) &&
        dial.includes(customerPhone) &&
        dial.includes('record="record-from-answer-dual"') &&
        dial.includes('recordingStatusCallback='),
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
  const caseState = async (): Promise<{ caseId: string | null; decisions: number }> => ({
    caseId: play.partyId
      ? ((await withBusiness(db, business, (scope) => openCaseFileOf(scope, play.partyId!)))?.file.id ?? null)
      : null,
    decisions: await routerDecisions(),
  });

  const offerPackIsReady = async (): Promise<boolean> => {
    const pack = play.jobId
      ? (
          await admin<{
            title: string;
            property_id: string | null;
            address: { line1?: string };
            scope: { summary?: string };
          }>(
            `select o.title, j.property_id, p.address, j.scope from jobs j
       join objectives o on o.business_id = j.business_id and o.id = j.objective_id
       left join properties p on p.business_id = j.business_id and p.id = j.property_id
       where j.business_id = $1 and j.id = $2`,
            [business.businessId, play.jobId],
          )
        )[0]
      : null;
    const ready = play.jobId
      ? await withBusiness(db, business, async (scope) => {
          const quote = (await loadCurrentQuoteVersions(scope, [play.jobId!])).get(play.jobId!);
          const needs = await jobNeeds(scope, play.jobId!);
          const fits = await matchJob(scope, { jobId: play.jobId! }, now());
          const [offer] = await scope.tx
            .select()
            .from(schema.offers)
            .where(and(eq(schema.offers.businessId, scope.businessId), eq(schema.offers.jobId, play.jobId!)));
          return (
            !!quote &&
            onSiteMinutes(quote.lines) > 0 &&
            quote.lines.some((line) =>
              line.materials.some(
                (material) => material.name && material.unitCostPence > 0 && material.quantity > 0,
              ),
            ) &&
            !!needs.location &&
            !!offer &&
            fits.some(
              (fit) =>
                fit.contractorPartyId === offer.contractorPartyId &&
                fit.distanceMiles !== null &&
                fit.distanceMiles <= 5,
            ) &&
            !!(await serviceAddressOf(scope, play.jobId!))
          );
        })
      : false;
    return (
      ready &&
      !!pack &&
      pack.title !== 'New enquiry' &&
      !!pack.property_id &&
      !!pack.address?.line1 &&
      !!pack.scope.summary
    );
  };

  const observe = async (
    journey: Journey,
    started: number,
    sentAt: number,
    emailAt: number,
    noticeAt: number,
    before: { caseId: string | null; decisions: number },
  ): Promise<BeatObservation> => {
    const digits = play.phone.replaceAll(/\D/g, '');
    const mine = digits
      ? wiresSince(sentAt, emailAt).filter((wire) => wire.to.replaceAll(/\D/g, '').endsWith(digits))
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
    const quotes = play.jobId
      ? await admin<{
          status: string;
          total_pence: number;
          deposit_pence: number;
          description: string | null;
          labour_pence: number | null;
          materials_pence: number | null;
          adjustment_pence: number | null;
        }>(
          `select v.status, v.total_pence, v.deposit_pence, l.description,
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
    const quote = quotes.length === 0 ? 'none' : approved && play.linkSent ? 'sent' : 'draft';
    const booked = play.jobId
      ? ((
          await admin<{ n: number }>(
            `select count(*)::int as n from bookings
             where business_id = $1 and job_id = $2 and status = 'confirmed'`,
            [business.businessId, play.jobId],
          )
        )[0]?.n ?? 0)
      : 0;
    const kept = play.jobId
      ? await admin<{ body: string }>(
          `select body from turns
           where business_id = $1 and job_id = $2 `,
          [business.businessId, play.jobId],
        )
      : [];
    const recordedOnJob = play.messageText
      ? kept.some((turn) => turn.body.toLowerCase().includes(play.messageText!.toLowerCase()))
      : false;
    const template = mine.find((wire) => wire.template)?.template;
    const fees = play.jobId
      ? await withBusiness(db, business, (scope) => invoiceFeePence(scope, play.jobId!))
      : 0;
    const handymanNotified = wiresSince(sentAt, emailAt).some((wire) =>
      journey.fixture === 'cold-offer-approved' ||
      journey.fixture === 'cold-offer-held' ||
      journey.fixture === 'accepted-contact'
        ? [...handymanPhones.values()].some((phone) =>
            wire.to.replaceAll(/\D/g, '').endsWith(phone.replaceAll(/\D/g, '')),
          )
        : wire.to.replaceAll(/\D/g, '').endsWith(business.contractorPhone.replaceAll(/\D/g, '')) &&
          /now booked for/i.test(wire.body),
    );
    const offerPackReady = await offerPackIsReady();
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
    const offerRows = play.jobId
      ? await admin<{ response: string | null; expires_at: Date }>(
          `select response, expires_at from offers where business_id = $1 and job_id = $2`,
          [business.businessId, play.jobId],
        )
      : [];
    const [lead] = play.jobId
      ? await admin<{ contractor_party_id: string }>(
          `select contractor_party_id from assignments
           where business_id = $1 and job_id = $2 and role = 'lead' and released_at is null`,
          [business.businessId, play.jobId],
        )
      : [];
    const [standing] = play.jobId
      ? await admin<{ approved_by: string | null }>(
          `select v.approved_by from quotes q
           join quote_versions v on v.business_id = q.business_id and v.quote_id = q.id
           where q.business_id = $1 and q.job_id = $2 and v.status = 'approved'`,
          [business.businessId, play.jobId],
        )
      : [];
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
      offersMade: offerRows.length,
      offerOpen: offerRows.some((row) => row.response === null && row.expires_at.getTime() > now().getTime()),
      handymanHolds: !!lead,
      approvedByHandyman: !!lead && standing?.approved_by === `party:${lead.contractor_party_id}`,
      refusedWithReason: !!play.refused?.length && play.refused.every((reason) => reason.trim().length > 0),
      storedCustomerMedia,
      offerPackReady,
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
      notices: notifier.notices.slice(noticeAt).map((notice) => notice.kind),
      quoteLines,
      quoteAmounts,
      hasQuoteLink: mine.some((wire) => /\/q\/|handy\.example\.invalid/i.test(wire.body)),
      recordedOnJob,
    };
  };

  return {
    prepare: async (journey) => {
      play = fresh();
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
      if (journey.fixture === 'offer-chain') await prepareOffers();
      else if (journey.fixture === 'offer-sequence') await prepareOffers([1, 2, 3, 4], true);
      else if (
        journey.fixture === 'cold-offer-approved' ||
        journey.fixture === 'cold-offer-held' ||
        journey.fixture === 'accepted-contact'
      )
        await prepareAcceptedContact(journey);
      else if (journey.fixture === 'draft-quote') await prepareDraft();
      else if (journey.fixture === 'booked-job') await prepareBooked(journey);
      else if (journey.fixture === 'assigned-message') await prepareMessage(journey);
      else play.phone = PHONE[journey.id] ?? nextPhone();
      if (journey.start?.seed?.optOut === 'marketing') await prepareMarketingStop(journey);
      if (LEAD_OFFER_JOURNEYS.includes(journey.id)) await prepareLeadOffer();
      // The call reaches Ben only inside working hours: play it at 10:00 on the next weekday, whatever
      // the time the test runs (10:00 UTC is 10:00 or 11:00 in the UK, both inside the day).
      if (journey.id === 'e2e-call-answered-by-ben-to-diary') {
        const day = new Date(Math.max(clock.ms, Date.now()));
        day.setUTCHours(10, 0, 0, 0);
        if (day.getTime() <= Math.max(clock.ms, Date.now())) day.setUTCDate(day.getUTCDate() + 1);
        while (day.getUTCDay() === 0 || day.getUTCDay() === 6) day.setUTCDate(day.getUTCDate() + 1);
        clock.ms = day.getTime();
      }
      if (journey.id === 'two-small-jobs-one-visit')
        await addTestHandyman(db, business, { skills: ['general_fixing'], now: now() });
      // The business drafts with the quote agent for its journeys only, and with the engine for every
      // other: the quote agent is the default drafter, so the engine is named, not assumed.
      const quoteAgent = QUOTE_AGENT_JOURNEYS.includes(journey.id);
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
        ].includes(journey.id)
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
      const sentAt = providers.messaging.sent.length;
      const emailAt = providers.email.sent.length;
      const noticeAt = notifier.notices.length;
      const started = Date.now();
      const voiceAt = voice.placed.length;
      const before = await caseState();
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
        const call = voice.placed.slice(voiceAt)[0];
        if (!call || call.to !== '+441632960811' || call.from !== MASKED_POOL)
          throw new Error('the requested call did not ring Ben from the pool number');
      }
      return observe(journey, started, sentAt, emailAt, noticeAt, before);
    },
  };
}
