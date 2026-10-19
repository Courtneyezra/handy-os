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
import { CASE_ROUTER_SYSTEM } from '@handy-os/agents';
import type { AgentMessage } from '@handy-os/agents';
import {
  FakeModelClient,
  boundedScope,
  composerWrites,
  routerReading,
  scopingReading,
} from '@handy-os/agents/testing';
import {
  beginInboundCall,
  createDeepgramCallTranscriber,
  conversationOf,
  conversationThreadHolds,
  onInboundDialEnded,
  placeAssignedCall,
  placeBenCall,
  onAssigneeAnswered,
  onAssigneeStatus,
  onBridgeAccepted,
  onBridgeNotice,
  onCustomerAnswered,
  onCustomerDialEnded,
  recordCallRecording,
  noteBridgeRecording,
  receiveForm,
  receiveMessage,
  conversationOf,
  sendHandymanMessage,
  sendMessage,
} from '@handy-os/comms';
import {
  createFakeProviders,
  createFakeVoiceProvider,
  createFakeTranscriber,
  setTestSetting,
  type FakeProviders,
} from '@handy-os/comms/testing';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type Database } from '@handy-os/db';
import type { TestDatabase, SeededBusiness } from '@handy-os/db/testing';
import {
  CaseFileConflictError,
  checkPersonMessage,
  landPersonMessage,
  listOpenExceptions,
  openCaseFileOf,
  openEnquiryJob,
  releaseThread,
  saveCaseFile,
  serviceAddressOf,
  takeThread,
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
import { addIdentifier, createParty, loadPrincipal } from '@handy-os/identity';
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
  decideHeldQuote,
  deliverApprovedQuote,
  loadQuoteVersion,
  loadCurrentQuoteVersions,
  onSiteMinutes,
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
import { workDeskQueue } from './desk-worker';
import { queueHandlers } from './handlers';
import { postcodeLocations } from './postcode-locations';
import { draftScopedQuote } from './quote-draft';
import { createWorker, type Worker } from './queue';

const DESK = systemActor('desk');
const FIXTURE = systemActor('v1-journey');
const TUESDAY = Date.parse('2026-10-06T09:00:00Z');
/** The job's masked pool number in the plays that need one: a drama-range mobile, never a person's. */
const MASKED_POOL = '+447700900996';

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
});

const scriptRouter = (text: string) => {
  if (/It drips when closed/.test(text)) return routerReading({ turnKind: 'answer' });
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

/** The case router's reading of a message (WP1): where it belongs, as sure as a plain message lets it be. */
const scriptCaseReading = (text: string, user: string) => {
  const cases = [...user.split('\nMessage:\n')[0]!.matchAll(/^- (case:[^:\s]+): /gm)].map(
    (match) => match[1]!,
  );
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
  if (/Something is wrong with my kitchen tap/.test(text))
    return 'A photo or short video would help if easy. What happens when the tap is shut?';
  if (/Something needs fixing/.test(text))
    return 'A photo or short video would help if easy. What needs fixing?';
  if (/single kitchen mixer tap/.test(text)) return 'Thanks for the photo and the details.';
  if (/It keeps dripping when shut/.test(text)) return 'Thanks, that clarifies the work.';
  if (/It drips when closed/.test(text)) return 'Thanks, that detail helps. A photo would help if easy.';
  if (/It is the kitchen mixer|Now please/.test(text)) return 'Thanks for that.';
  if (/\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i.test(text)) return 'Thanks, that gives us the job location.';
  if (/fence/i.test(text)) return "Yes, we do fence repairs. What's the postcode for the job?";
  if (/Thursday morning is fine/i.test(text)) return 'Thank you.';
  if (/discount|cheaper|best you can|for less/i.test(text)) return "I can't change the price myself.";
  return "Thanks. What's the postcode for the job?";
};

/**
 * The journeys the lead agent answers (WP3): from the first message, or once the quote is out, the
 * desk's own pipeline having scoped and quoted the job as that journey's first half was written for.
 */
/** The journeys whose lead is matched and offered on the door's own clock (`prepareLeadOffer`). */
const LEAD_OFFER_JOURNEYS = [
  'lead-to-handyman-approved-quote',
  'fresh-enquiry-job-pack',
  'customer-asks-about-a-sent-quote',
];

const LEAD_FROM: Record<string, 'first_message' | 'quote_sent'> = {
  'scoping-to-gate-pass': 'first_message',
  'customer-asks-about-a-sent-quote': 'quote_sent',
  'ben-takes-thread-agent-muted': 'first_message',
};

type LeadStep = { tools: { name: string; input: Record<string, unknown> }[] } | { final: unknown };
const leadFinal: LeadStep = {
  final: { rationale: 'Answered the turn.', outcome: 'replied', declined: false },
};
const leadSend = (text: string) => ({ name: 'send_message', input: { text, template: null } });
const leadBrief = (n: number, fields: [string, string][]) => ({
  name: 'update_brief',
  input: {
    category: 'tap_replacement',
    fields: fields.map(([key, value]) => ({ key, value, confidence: 0.9, evidence_message: n })),
  },
});

/** The lead agent's scripted rounds: what it calls on a customer's words, then its closing answer. */
const scriptLead = (text: string, messages: AgentMessage[]): LeadStep => {
  const last = messages.at(-1);
  const opening = messages[0]?.role === 'user' ? messages[0].text : '';
  const n = (opening.match(/^\d+\. /gm) ?? []).length;
  if (last?.role === 'tool_results') {
    const quote = last.results
      .map((r) => {
        try {
          return JSON.parse(r.content) as { lines?: { label: string; pence: number }[] };
        } catch {
          return null;
        }
      })
      .find((q) => q?.lines);
    if (quote?.lines && messages.length === 3) {
      const line = quote.lines[1] ?? quote.lines[0]!;
      return {
        tools: [leadSend(`That line is ${line.label}, at £${(line.pence / 100).toFixed(2)} on your quote.`)],
      };
    }
    return leadFinal;
  }
  if (/second line/i.test(text)) return { tools: [{ name: 'read_quote', input: { quote_ref: null } }] };
  if (/single-lever mixer/i.test(text))
    return {
      tools: [
        leadBrief(n, [
          ['postcode', 'NG9 2AB'],
          ['tap_type', 'mixer'],
        ]),
        { name: 'transition', input: { to_stage: 'ready' } },
        leadSend(
          'Thanks, that is everything we need. The handyman will price it and your quote will follow.',
        ),
      ],
    };
  if (/kitchen tap drips/i.test(text))
    return {
      tools: [
        leadBrief(n, [['job_type', 'replace kitchen tap']]),
        leadSend("Thanks. What's the postcode, and is it a mixer tap with one lever?"),
      ],
    };
  return { tools: [leadSend('Thanks, noted.')] };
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
  /** The lead agent answers this beat's customer turns (`LEAD_FROM`). */
  let leadOn = false;
  let benReplies = 0;
  let phones = 820;
  let play = fresh();
  /** What Ben's call on this beat showed, for the beat's checkpoints. */
  let lastCall: CallSeen | null = null;
  const client = new FakeModelClient({
    router: (call) =>
      call.system === CASE_ROUTER_SYSTEM
        ? scriptCaseReading(currentText, call.user)
        : scriptRouter(currentText),
    specialist: (call) => {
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
  const worker: Worker = createWorker({
    db,
    handlers: queueHandlers({
      db,
      notifier: {
        offerMade: (notice) =>
          handymanPhones.has(notice.contractorPartyId)
            ? gateNotifier.offerMade(notice)
            : notifier.offerMade(notice),
        jobUnassigned: (notice) => notifier.jobUnassigned(notice),
      },
      providers,
      payments: createFakePaymentProvider(),
      bridge,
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

  const customer = async (
    text: string,
    channel: 'whatsapp' | 'sms' | 'email' | 'form',
    attachments: string[] = [],
  ): Promise<void> => {
    if (channel === 'email') throw new Error('the door does not play email');
    currentText = text;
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
    for (let pass = 0; pass < 3; pass++) {
      const done = await workDeskQueue(db, business, {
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
        locatePostcode: postcodeLocations(JSON.stringify({ 'NG1 1AA': milesNorth(0) })),
        // As the production worker runs it: each burst is put on a case first, and SMS and email are not conversational (WP1).
        caseRouter: true,
        holdingReply: true,
        leadAgent: leadOn,
      });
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

  const prepareOffers = async (): Promise<void> => {
    await admin(`update queue.jobs set status = 'done' where status = 'pending'`);
    const skill = `v1_${randomUUID().slice(0, 8)}`;
    const at = now();
    await addTestHandyman(db, business, { skills: [skill], base: milesNorth(1), now: at });
    await addTestHandyman(db, business, { skills: [skill], base: milesNorth(3), now: at });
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
            : {},
      })) {
        const [existing] = await scope.tx
          .select({ id: schema.settings.id })
          .from(schema.settings)
          .where(and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, key)));
        const id = existing?.id ?? randomUUID();
        if (existing)
          await scope.tx
            .update(schema.settings)
            .set({ value, changedBy: FIXTURE })
            .where(and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.id, id)));
        else
          await scope.tx
            .insert(schema.settings)
            .values({ id, businessId: scope.businessId, key, value, changedBy: FIXTURE });
        await appendEvent(scope, {
          type: 'setting.changed',
          actor: FIXTURE,
          subjectId: id,
          payload: { key },
          idempotencyKey: `v1:setting:${randomUUID()}`,
        });
      }
      return partyId;
    });
    play.phone = phone;
    const skill = `v1_${randomUUID().slice(0, 8)}`;
    const handyman = await addTestHandyman(db, business, { skills: [skill], now: now() });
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

  const prepareMessage = async (journey: Journey): Promise<void> => {
    if (journey.id === 'inbound-call-routed-to-assignee-then-missed-call-text') {
      await setTestSetting(
        db,
        business,
        'comms.approved_templates',
        { missed_call_utility_v1: { approved: true, id: `HX${'a'.repeat(32)}` } },
        now(),
      );
      await withBusiness(db, business, async (scope) => {
        const id = randomUUID();
        await scope.tx.insert(schema.settings).values({
          id,
          businessId: scope.businessId,
          key: 'call.business_fallback_e164',
          kind: 'value',
          value: '+441632960810',
          changedBy: FIXTURE,
        });
        await appendEvent(scope, {
          type: 'setting.changed',
          actor: FIXTURE,
          subjectId: id,
          payload: { key: 'call.business_fallback_e164' },
          idempotencyKey: `v1:setting:${id}`,
        });
      });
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
      if (journey.id === 'inbound-call-routed-to-assignee-then-missed-call-text') {
        await priceTestJob(scope, jobId);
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
          payload: { jobId, contractorPartyId: business.parties.contractor, rank: 1 },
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
        await customer(beat.text ?? '', beat.channel ?? 'whatsapp', beat.media);
        return;
      case 'ben_reply':
        await replyAsBen(journey.id, beat.text);
        return;
      case 'ben_take_thread':
      case 'ben_release_thread': {
