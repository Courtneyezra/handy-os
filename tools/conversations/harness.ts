/**
 * One play of a golden conversation through the production desk path, as the local messaging bench
 * runs it: a signed Twilio webhook into the real API, the worker's desk with the production flags
 * (case router, holding reply, lead agent), the queue's handlers (the quote agent among them), the
 * eleven guards and the one outbound gate, on a private real PostgreSQL with the production
 * migrations. Only the outside world is fake: Twilio send and media, Stripe, documents, object
 * storage, voice, the vision model (each photo's description comes from the scenario) and the clock,
 * which starts at the scenario's `setup.clock` and moves only as the conversation does.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  cannotSearch,
  productLinkReader,
  quoteMessageComposer,
  type DescribeCall,
  type DescribeResult,
  type ModelClient,
} from '@handy-os/agents';
import { createApp } from '@handy-os/api';
import { TraceCollector, span, withTrace, withTraceAttributes } from '@handy-os/telemetry';
import { tracedQueue } from '../bench/traced-queue';
import { captureInspection, emptyInspection, type JourneyInspection } from './inspection';
import {
  beginInboundCall,
  createTwilioCustomerMediaProvider,
  onAssigneeAnswered,
  onAssigneeStatus,
  onOfficeAnswered,
  onCustomerAnswered,
  onCustomerDialEnded,
  onCustomerMachine,
  onInboundDialEnded,
  deliveryReported,
  recordCallRecording,
  sendMessage,
  setMaskedNumber,
} from '@handy-os/comms';
import {
  createFakeProviders,
  createFakeTranscriber,
  createFakeVoiceNoteTranscriber,
  createFakeVoiceProvider,
  signTwilio,
  setTestSetting,
} from '@handy-os/comms/testing';
import {
  API_ROUTES,
  APPROVED_TEMPLATES,
  APPROVED_TEMPLATE_SETTING,
  PROPOSED_TEMPLATES,
  BUSINESS_HEADER,
  DESK_INBOUND_TOPIC,
  HOUSE_RULE_SETTINGS,
  houseRulesFrom,
  JOB_CATEGORIES,
  OPS_THREAD_ROUTES,
  partyActor,
  systemActor,
} from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type RealPostgres,
  type SeededBusiness,
} from '@handy-os/db/testing';
import {
  CUSTOMER_TURN_QUIET_MS,
  allContactStops,
  approvedKnowledge,
  approveKnowledgeEntry,
  listKnowledgeBase,
  markKnowledgeFactChecked,
  checkPersonMessage,
  landPersonMessage,
  openCaseFileOf,
  saveCaseFile,
  type CustomerContextBlock,
} from '@handy-os/desk';
import { JOURNEY_MEDIA_DIR } from '@handy-os/evals';
import {
  addHome,
  addIdentifier,
  addLandlord,
  createStubAuthProvider,
  linkLogin,
  partyForTypedPhone,
} from '@handy-os/identity';
import { createFakeDocumentStore, createFakePaymentProvider, memoryObjectStore } from '@handy-os/money';
import { joinedPlan } from '@handy-os/money/testing';
import { assignLead, configuredVroom, setContractorProfile, vetHandyman } from '@handy-os/orchestration';
import { quoteLinkStandingOf, setQuotingSetting } from '@handy-os/quoting';
import { setStandingDay } from '@handy-os/scheduling';
import {
  createWorker,
  queueHandlers,
  workDeskQueue,
  deskFor,
  leadScopedTurn,
  PRODUCTION_DESK_FLAGS,
  type DeskWorkerDeps,
  type Worker,
} from '@handy-os/worker';
import { operationalCard, type Reply, type TurnObservation } from './checks';
import { historyStart, seedClient, seedHistory, WebForm, type SeedStep } from './history';
import { PAGES_DIR, type BenLeg, type Party, type Scenario, type Turn, type Writer } from './scenario';

type Media = { kind: 'photo' | 'video' | 'voice_note'; describe: string };

const ORIGIN = 'https://conversations.example.invalid';
const TWILIO_TOKEN = 'conversations-local-twilio-token';
const TWILIO_ACCOUNT = 'AC' + '0'.repeat(32);
const HANDYMAN_LOGIN = 'conversations_handyman';
/** Ben's line for calls (drama range): a new caller's call rings it. */
const BEN_LINE = '+441632960811';
/** A call recording's bytes: the transcriber hears the event's transcript, never these. */
const CALL_AUDIO = new TextEncoder().encode('RIFF conversations call recording');
const PAYMENT_SECRET = 'conversations-local-payment-secret';
/** The messages of a burst arrive this far apart: inside the quiet window, so the desk reads one burst. */
const BURST_GAP_MS = 2_000;
/** The customer's next turn starts this long after the last reply. */
const TURN_GAP_MS = 60_000;
/** A desk retry or a queued job due within this long is waited for; later ones are not part of the turn. */
const SETTLE_HORIZON_MS = 5 * 60_000;
const MAX_SETTLE_ROUNDS = 40;

/**
 * Trusted postcode coordinates, as a production `HANDY_POSTCODE_LOCATIONS` supplies them: the
 * approximate middle of each Nottingham postcode district, and the two Derbyshire districts nearby the
 * scenarios use. Any other postcode is unplaced and goes to Ben, as production does with no entry.
 */
const DISTRICTS: Record<string, { latitude: number; longitude: number }> = {
  NG1: { latitude: 52.9536, longitude: -1.1505 },
  NG2: { latitude: 52.9376, longitude: -1.1319 },
  NG3: { latitude: 52.9653, longitude: -1.1317 },
  NG4: { latitude: 52.9711, longitude: -1.0845 },
  NG5: { latitude: 52.987, longitude: -1.1563 },
  NG6: { latitude: 53.0021, longitude: -1.1976 },
  NG7: { latitude: 52.9449, longitude: -1.1858 },
  NG8: { latitude: 52.9601, longitude: -1.2118 },
  NG9: { latitude: 52.9257, longitude: -1.2185 },
  NG10: { latitude: 52.8994, longitude: -1.2713 },
  NG11: { latitude: 52.8998, longitude: -1.1675 },
  NG12: { latitude: 52.9132, longitude: -1.0714 },
  NG13: { latitude: 52.9531, longitude: -0.9504 },
  NG14: { latitude: 53.0124, longitude: -1.0662 },
  NG15: { latitude: 53.0402, longitude: -1.2051 },
  NG16: { latitude: 53.0109, longitude: -1.2696 },
  DE7: { latitude: 52.9706, longitude: -1.3094 },
  DE72: { latitude: 52.8879, longitude: -1.3659 },
};
const locatePostcode = (postcode: string) =>
  DISTRICTS[postcode.toUpperCase().replace(/\s+/g, ' ').trim().split(' ')[0] ?? ''] ?? null;

/** The licensed tap photograph, made unique per attachment so its description can be found again. */
const PHOTO = new Uint8Array(readFileSync(join(JOURNEY_MEDIA_DIR, 'dripping-tap.jpg')));
/**
 * A video's bytes: an MP4 file-type box, so intake's signature check stores it as the customer's video
 * (`validCustomerMedia`). Photo bytes sent as `video/mp4` were refused, so every video went unread to
 * Ben's media review (the live re-play of 27 Oct 2026, the first with video asked for first).
 */
const VIDEO = new Uint8Array([
  ...[0, 0, 0, 24],
  ...new TextEncoder().encode('ftypmp42'),
  ...[0, 0, 0, 0],
  ...new TextEncoder().encode('mp42isom'),
]);
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
/** A voice note's `describe` that makes its transcription fail, as Deepgram unreachable or silence would. */
const TRANSCRIPTION_FAILS = 'transcription fails';
const hex = (n: number) => randomBytes(n).toString('hex');

/**
 * An approved template by its name in `APPROVED_TEMPLATES`, from the provider's content id a send
 * records; a name is answered as it stands. Two names can share one content id
 * (`web_enquiry_ack_context` reuses the no-call acknowledgement's approved copy), and this answers
 * the first, so a send the desk kept on its case file by name is named from that record instead
 * (`newReplies`).
 */
const templateName = (contentId: string): string =>
  Object.entries(APPROVED_TEMPLATES).find(([, t]) => t.id === contentId)?.[0] ??
  Object.keys(PROPOSED_TEMPLATES).find((name) => proposedSid(name) === contentId) ??
  contentId;

/** The stand-in content id a scenario's configured proposed template is sent under. */
const proposedSid = (name: string): string =>
  `HX${createHash('sha256').update(name).digest('hex').slice(0, 32)}`;

export interface TranscriptLine {
  at: string;
  from: 'customer' | 'ben' | 'handyman' | 'event';
  text: string;
  /** Before the scenario's clock: what the setup put on record. */
  history?: true;
}

export interface Play {
  /** Play one turn and observe what it produced. `next` is the turn after it, for `after_seconds`. Throws `UnplayableTurn`. */
  turn(
    turn: Turn,
    next?: Turn,
  ): Promise<{ observation: Omit<TurnObservation, 'judge'>; error: string | null }>;
  transcript: TranscriptLine[];
  inspection: JourneyInspection;
  /** What the setup put on record before the scenario's clock, in words. */
  setupNotes: string[];
  /** For the sweep's reading of a turn: a read on the play's database, and the customer's party. */
  peek<T extends Record<string, unknown>>(sql: string, params: unknown[]): Promise<T[]>;
  businessId: string;
  partyId(): string | null;
  close(): Promise<void>;
}

export async function openPlay(scenario: Scenario, client: ModelClient): Promise<Play> {
  let clock = historyStart(scenario);
  const now = () => new Date(clock);
  const phone = scenario.setup.customer.phone;
  const database: RealPostgres = await realPostgres('handy_conversations');
  try {
    return await preparePlay(scenario, client, database, now, (ms) => (clock += ms), phone);
  } catch (error) {
    await database.close();
    throw error;
  }
}

async function preparePlay(
  scenario: Scenario,
  client: ModelClient,
  database: RealPostgres,
  now: () => Date,
  advance: (ms: number) => void,
  phone: string,
): Promise<Play> {
  const trace = new TraceCollector(Infinity);
  const inspection = emptyInspection(phone);
  const business: SeededBusiness = (await seedTestBusinesses(database.db)).first;
  const context = { businessId: business.businessId };
  // The seed's own outbox is fixture setup, not a customer action (as tools/v1/comms-baseline.ts).
  await database.admin(
    "update event_outbox set status='delivered', delivered_at=now() where business_id=$1",
    [business.businessId],
  );
  // The seed's handyman, given every job category as a skill (the matcher reads a quote's line
  // categories as the skills it needs), the staging demo handyman's Nottingham radius and weekday
  // hours, so a scoped enquiry is offered to someone who can approve its quote. These scenarios test
  // the messaging, not the matching.
  await withBusiness(database.db, context, async (scope) => {
    const by = systemActor('conversations');
    // Before matching, draft economics forecasts pay from the business card.
    await setQuotingSetting(scope, 'quoting.rate_card', { hourlyPence: 1200, minimumChargePence: 1200 }, by);
    const partyId = business.parties.contractor;
    await setContractorProfile(
      scope,
      {
        partyId,
        // A property scenario's handyman has the skills it names, not every one.
        skills: scenario.setup.property?.handyman.skills ?? [
          ...new Set(JOB_CATEGORIES.map((c) => c.replace(/_minor$/, ''))),
        ],
        base: { latitude: 52.9548, longitude: -1.1581 },
        radiusMiles: 30,
        by,
      },
      now(),
    );
    for (const dayOfWeek of [1, 2, 3, 4, 5])
      await setStandingDay(
        scope,
        { partyId, dayOfWeek, startTime: '09:00', endTime: '17:00', isActive: true, by },
        now(),
      );
    await linkLogin(scope, { partyId, provider: 'clerk', subject: HANDYMAN_LOGIN, by }, now());
  });

  // ---- the outside world: recorded, never reached ------------------------------------------------
  const providers = createFakeProviders(hex(3));
  const voice = createFakeVoiceProvider();
  const photos = memoryObjectStore({ durability: 'stored' });
  const documents = createFakeDocumentStore();
  const payments = createFakePaymentProvider({ now });
  const uploaded = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const descriptions = new Map<string, string>();
  const media = {
    store: photos,
    provider: createTwilioCustomerMediaProvider({
      accountSid: TWILIO_ACCOUNT,
      authToken: TWILIO_TOKEN,
      fetch: (async (input: string | URL | Request) => {
        const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
        const sid = /\/Media\/(ME[0-9a-f]{32})$/.exec(url.pathname)?.[1];
        const found = sid ? uploaded.get(sid) : undefined;
        if (url.origin !== 'https://api.twilio.com' || !found)
          return new Response('not found', { status: 404 });
        return new Response(found.bytes, { headers: { 'content-type': found.contentType } });
      }) as typeof fetch,
    }),
  };
  /** The vision model: what the scenario says each attachment shows. */
  const describe = async (call: DescribeCall): Promise<DescribeResult> => {
    const stored = await photos.get(call.path);
    const description = stored ? descriptions.get(sha(stored.bytes)) : undefined;
    return description
      ? { ok: true, description, confidence: 'high', model: 'scenario-vision', usage: null, durationMs: 0 }
      : { ok: false, reason: 'stored_media_unavailable' };
  };
  /**
   * The voice-note transcriber: a voice note's words are the scenario's `describe`, and one described
   * as `transcription fails` cannot be transcribed, so the desk asks for it typed.
   */
  const voiceNotes = {
    provider: media.provider,
    transcribe: createFakeVoiceNoteTranscriber((audio) => {
      const words = descriptions.get(sha(audio.bytes));
      return words && words !== TRANSCRIPTION_FAILS ? words : null;
    }).transcribe,
  };
  /** The call recordings' transcriber: it hears what an inbound call event's transcript says. */
  const transcriber = createFakeTranscriber(null);
  const bridge = { publicBaseUrl: ORIGIN, voice, providers, transcriber };
  /** Where the queue copies a call recording before it is transcribed, as production's worker does. */
  const recordings = {
    store: memoryObjectStore({ durability: 'stored' }),
    provider: { read: async () => ({ bytes: CALL_AUDIO, contentType: 'audio/wav' }) },
    bridge: { ...bridge, now },
  };
  // The site the quote links are on, as production's settings carry it: read_quote reads it back.
  await setTestSetting(database.db, business, 'app.public_origin', ORIGIN, now());
  // Keep a business line for Ben's call-first bridge alongside the handyman's masked number
  // (drama ranges), so a customer's yes rings Ben on the fake voice provider (ruling 266).
  await setTestSetting(database.db, business, 'call.ben_e164', BEN_LINE, now());
  await setTestSetting(database.db, business, 'call.pool_numbers', ['+447700900996', '+447700900997'], now());
  await withBusiness(database.db, context, (scope) =>
    setMaskedNumber(
      scope,
      {
        partyId: business.parties.contractor,
        maskedNumber: '+447700900996',
        by: systemActor('conversation-harness'),
      },
      now(),
    ),
  );

  // ---- the API: the customer's webhook, the quote page, and the handyman's and Ben's routes --------
  const farOff = new Date(now().getTime() + 3 * 365 * 86_400_000);
  const app = createApp({
    auth: {
      db: database.db,
      provider: createStubAuthProvider({
        handyman: { provider: 'clerk', subject: HANDYMAN_LOGIN, expiresAt: farOff },
        operator: { provider: 'clerk', subject: business.operatorLogin.subject, expiresAt: farOff },
      }),
      clerkWebhookSigningSecret: null,
      now,
    },
    photos,
    payments,
    providers,
    notices: { providers, now },
    // The quote message is written on the run's own models, as the desk's turn and the queue write it.
    delivery: {
      providers,
      publicSiteOrigin: ORIGIN,
      now,
      compose: (facts) => quoteMessageComposer(routed)(facts),
    },
    calls: { voice, publicBaseUrl: ORIGIN },
    quotePage: {
      payments,
      documents,
      paymentWebhookSecretFor: (id) => (id === business.businessId ? PAYMENT_SECRET : null),
      publicBaseUrl: ORIGIN,
      webBaseUrl: ORIGIN,
      notices: { providers, now },
    },
    channels: {
      publicBaseUrl: ORIGIN,
      webBaseUrl: ORIGIN,
      secretsFor: (id) => (id === business.businessId ? { twilioAuthToken: TWILIO_TOKEN } : null),
      providersFor: () => providers,
      now,
    },
  });

  // ---- the worker: the desk as production runs it, and the queue's handlers ----------------------
  // The models: scripted while the customer's history is seeded, then the run's own client.
  let models: ModelClient = client;
  let searchesMade = 0;
  let seenSearches = 0;
  const routed: ModelClient = {
    structured: (call) => models.structured(call),
    step: (call) => {
      if (!models.step) throw new Error('this model client cannot run the lead agent');
      return models.step(call);
    },
    search: async (call) => {
      const found = models.search ? await models.search(call) : cannotSearch(call);
      if (found.answer) searchesMade += 1;
      return found;
    },
  };
  // A link the customer sends reads as the scenario's invented page, through the real extractor; any
  // other link is not found, and nothing reaches the network.
  const pages = scenario.setup.pages ?? {};
  let linksRead = 0;
  let seenLinks = 0;
  const readLink = productLinkReader(async (url) => {
    linksRead += 1;
    const file = pages[url];
    return file
      ? { ok: true, url, contentType: 'text/html', body: readFileSync(join(PAGES_DIR, file), 'utf8') }
      : { ok: false, reason: 'the retailer answered 404' };
  });
  const errors: string[] = [];
  const deskDeps: DeskWorkerDeps = {
    providers,
    locatePostcode,
    media,
    voiceNotes,
    desk: { client: routed, scoping: { describe } },
    readProductLink: readLink,
    publicBaseUrl: ORIGIN,
    bridge,
    now,
    ...PRODUCTION_DESK_FLAGS,
    reminderOffer: true,
    onError: (error, about) =>
      errors.push(`desk turn ${about.turnId} attempt ${about.attempts}: ${String(error)}`),
  };
  const worker: Worker = createWorker({
    db: database.db,
    clock: now,
    handlers: tracedQueue(
      queueHandlers({
        db: database.db,
        scopedCase: () => (context, caseFileId, releasedItemId) =>
          leadScopedTurn(
            database.db,
            context,
            (assertCurrent) => deskFor(database.db, context, { ...deskDeps, assertCurrent }),
            now,
          )(caseFileId, releasedItemId),
        providers,
        payments,
        comms: { providers, now },
        invoicePdf: { documents, publicBaseUrl: ORIGIN },
        webBaseUrl: ORIGIN,
        completionEvidence: documents,
        bridge,
        recordings,
        quoteAgent: { client: routed, vroom: configuredVroom() },
        quoteMessage: quoteMessageComposer(routed),
      }),
      database.db,
      trace,
    ),
    onError: (error) => errors.push(`queue: ${String(error)}`),
    onDead: (job) => errors.push(`queue job dead: ${job.type}: ${job.error}`),
  });

  /** A number that writes: the customer's, or a property scenario's landlord or tenant. */
  interface Voice {
    name: string;
    phone: string;
    /** Whether its WhatsApp carries a profile name the desk can read. */
    named: boolean;
  }
  const customer: Voice = { ...scenario.setup.customer, named: scenario.setup.customer.whatsapp_name };
  const property = scenario.setup.property;
  /** The numbers of the property's people, by the part they play, as built before the first turn. */
  const parties: Partial<Record<Party, Voice>> = {};
  if (property) {
    parties.landlord = { ...property.landlord, named: true };
    const tenant = property.homes.find((h) => h.tenant)?.tenant;
    if (tenant) parties.tenant = { ...tenant, named: true };
  }
  /** Whose number a `customer`, `tenant` or `landlord` writes from; a tenant may be named by their home. */
  const voiceOf = (who: Writer): Voice => {
    if (who === 'customer') return customer;
    const found =
      typeof who === 'object'
        ? property?.homes.find((h) => h.address === who.tenant)?.tenant && {
            ...property.homes.find((h) => h.address === who.tenant)!.tenant!,
            named: true,
          }
        : parties[who];
    if (!found)
      throw new Error(`the scenario has no ${typeof who === 'object' ? 'tenant' : who} to write as`);
    return found;
  };

  let writing: Voice = voiceOf(scenario.setup.as ?? 'customer');
  /** What each other party was sent on the last look, for a check aimed with `to:`. */
  let sentTo: Partial<Record<Party, Reply[]>> = {};

  const transcript: TranscriptLine[] = [];
  /** Every send to the customer so far, for the checks that read a reply against the earlier ones. */
  const received: Reply[] = [];
  let partyId: string | null = null;
  let seenSends = 0;
  let seenRefusedSends = 0;
  let seenDecisions = 0;
  let seenCalls = 0;
  /** Inbound turns the desk passed to the handyman who holds the job. */
  const routedToHandyman = new Set<string>();

  /**
   * The provider reports each message it took as delivered, as it does for a real customer's phone: the
   * reminder opt-out counts as offered only once its message is.
   */
  async function reportDelivered(): Promise<void> {
    const taken = await database.admin<{ delivery_id: string }>(
      `select r->>'deliveryId' as delivery_id
         from turns t, jsonb_array_elements(t.delivery_receipts) r
        where t.business_id=$1 and t.direction='outbound' and r->>'status'='accepted'`,
      [business.businessId],
    );
    for (const { delivery_id } of taken)
      await deliveryReported(
        database.db,
        context,
        { deliveryId: delivery_id, status: 'delivered' },
        { providers, now },
      );
  }

  /** Work the desk and the queue until nothing is due within the horizon, moving the clock to each next due item. */
  async function settle(): Promise<void> {
    for (let round = 0; round < MAX_SETTLE_ROUNDS; round++) {
      // A job queued for "now" by code that reads the wall clock (`enqueueJob` with no time given) is
      // due now on this clock; a timer keeps its own time, from either clock.
      await database.admin(
        `update queue.jobs set run_at=$2 where business_id=$1 and status='pending' and run_at > $2
           and abs(extract(epoch from run_at - created_at)) < 2`,
        [business.businessId, now()],
      );
      const pass = await workDeskQueue(database.db, context, deskDeps);
      await reportDelivered();
      for (const t of pass.turns)
        if (t.outcome.outcome === 'routed') for (const id of t.outcome.turnIds) routedToHandyman.add(id);
      const ran = await worker.runDue();
      const worked =
        pass.turns.some((t) => t.outcome.outcome !== 'waiting') || ran.done + ran.retried + ran.dead > 0;
      if (worked) continue;
      const [next] = await database.admin<{ due: Date | null }>(
        `select least(
           (select min(available_at) from event_outbox where business_id=$1 and topic=$2 and status='pending'),
           (select min(run_at) from queue.jobs where business_id=$1 and status='pending')
         ) as due`,
        [business.businessId, DESK_INBOUND_TOPIC],
      );
      const due = next?.due ? new Date(next.due).getTime() : null;
      if (due === null || due - now().getTime() > SETTLE_HORIZON_MS) return;
      advance(Math.max(1_000, due - now().getTime() + 1));
    }
    errors.push(`the desk and the queue were still busy after ${MAX_SETTLE_ROUNDS} rounds`);
  }

  async function twilio(fields: Record<string, string>): Promise<Response> {
    const path = `/webhooks/twilio/${business.businessId}/messages`;
    const body = new URLSearchParams(fields).toString();
    return app.request(`${ORIGIN}${path}`, {
      method: 'POST',
      body,
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': signTwilio(TWILIO_TOKEN, `${ORIGIN}${path}`, body),
      },
    });
  }

  async function customerSends(text: string, attachments: Media[], channel: 'whatsapp' | 'sms') {
    const sid = `${attachments.length ? 'MM' : 'SM'}${hex(16)}`;
    const on = (address: string) => (channel === 'whatsapp' ? `whatsapp:${address}` : address);
    const fields: Record<string, string> = {
      From: on(writing.phone),
      To: on(business.businessPhone),
      Body: text,
      MessageSid: sid,
      AccountSid: TWILIO_ACCOUNT,
      NumMedia: String(attachments.length),
      ...(channel === 'whatsapp'
        ? {
            ...(writing.named ? { ProfileName: writing.name } : {}),
            WaId: writing.phone.slice(1),
          }
        : {}),
    };
    attachments.forEach((a, i) => {
      const head = a.kind === 'video' ? VIDEO : PHOTO;
      const bytes = new Uint8Array([...head, ...new TextEncoder().encode(`conversations:${sid}:${i}`)]);
      // A voice note is sent as audio; the fake transcriber hears the scenario's `describe` in it.
      const contentType = a.kind === 'photo' ? 'image/jpeg' : a.kind === 'video' ? 'video/mp4' : 'audio/ogg';
      const me = `ME${hex(16)}`;
      uploaded.set(me, { bytes, contentType });
      descriptions.set(sha(bytes), a.describe);
      fields[`MediaUrl${i}`] =
        `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_ACCOUNT}/Messages/${sid}/Media/${me}`;
      fields[`MediaContentType${i}`] = contentType;
    });
    const res = await twilio(fields);
    if (!res.ok) throw new Error(`the Twilio webhook answered ${res.status}: ${await res.text()}`);
    transcript.push({
      at: now().toISOString(),
      from: 'customer',
      text: [channel === 'sms' ? '[SMS]' : '', text, ...attachments.map((a) => `[${a.kind}: ${a.describe}]`)]
        .filter(Boolean)
        .join(' '),
    });
    const [row] = await database.admin<{ id: string; party_id: string }>(
      `select t.id, c.party_id from turns t join conversations c on c.business_id=t.business_id and c.id=t.conversation_id
        where t.business_id=$1 and t.delivery_id=$2`,
      [business.businessId, sid],
    );
    if (!row) throw new Error('the webhook recorded no inbound turn');
    partyId = row.party_id;
    return row.id;
  }

  /** One of the API's routes, as the handyman or as Ben (the operator). */
  async function api(
    key: keyof typeof API_ROUTES | keyof typeof OPS_THREAD_ROUTES,
    who: 'handyman' | 'operator',
    ids: Record<string, string>,
    body?: unknown,
  ): Promise<unknown> {
    let path: string = (
      key in API_ROUTES
        ? API_ROUTES[key as keyof typeof API_ROUTES]
        : OPS_THREAD_ROUTES[key as keyof typeof OPS_THREAD_ROUTES]
    ).path;
    for (const [name, value] of Object.entries(ids)) path = path.replace(`:${name}`, value);
    const res = await app.request(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${who}`,
        [BUSINESS_HEADER]: business.businessId,
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!res.ok) throw new Error(`${key} answered ${res.status}: ${await res.text()}`);
    return res.json();
  }

  /** The customer's newest job. */
  async function latestJob(): Promise<string> {
    if (!partyId) throw new Error('no customer yet');
    const [job] = await database.admin<{ id: string }>(
      'select id from jobs where business_id=$1 and customer_party_id=$2 order by created_at desc limit 1',
      [business.businessId, partyId],
    );
    if (!job) throw new Error('the customer has no job');
    return job.id;
  }

  /**
   * The runner's handyman takes the customer's newest job, as a claim on the Feed makes him its
   * lead, unless he holds it already. Another handyman holding it is a runner fault.
   */
  async function handymanTakesJob(): Promise<string> {
    const jobId = await latestJob();
    const contractor = business.parties.contractor;
    const [held] = await database.admin<{ contractor_party_id: string }>(
      `select contractor_party_id from assignments
        where business_id=$1 and job_id=$2 and role='lead' and released_at is null`,
      [business.businessId, jobId],
    );
    if (held && held.contractor_party_id !== contractor)
      throw new Error('the job is held by a handyman the runner has no login for');
    if (!held)
      await withBusiness(database.db, context, (scope) =>
        assignLead(scope, { jobId, contractorPartyId: contractor, by: partyActor(contractor) }, now()),
      );
    return jobId;
  }

  /** The handyman takes the job and does nothing more: he prices and approves nothing. */
  async function handymanAcceptsOffer(): Promise<void> {
    if (!partyId) throw new Error('no customer yet');
    await handymanTakesJob();
    transcript.push({ at: now().toISOString(), from: 'handyman', text: '[takes the job]' });
  }

  /**
   * The `handyman approves … link sent` event, as the scenarios write it. Handymen approve no quote:
   * Handy's price goes when the draft lands, so this only records where the newest version stands.
   */
  async function handymanApprovesQuote(): Promise<void> {
    if (!partyId) throw new Error('no customer yet');
    const jobId = await latestJob();
    const [version] = await database.admin<{ status: string }>(
      `select v.status from quote_versions v join quotes q on q.business_id=v.business_id and q.id=v.quote_id
        where q.business_id=$1 and q.job_id=$2 order by v.version_no desc limit 1`,
      [business.businessId, jobId],
    );
    if (!version) throw new Error('no quote version to approve');
    transcript.push({
      at: now().toISOString(),
      from: 'event',
      text:
        version.status === 'approved'
          ? "[Handy's price went when the draft landed: there is nothing to approve]"
          : `[the newest quote version is ${version.status}: it waits on Ben]`,
    });
  }

  /** Ben writes to the customer himself, from the desk, as the desk's own reply path records it. */
  async function benReplies(text: string): Promise<void> {
    if (!partyId) throw new Error('Ben has nobody to reply to');
    const approver = partyActor(business.parties.operator);
    const held = await withBusiness(database.db, context, (scope) => openCaseFileOf(scope, partyId!));
    if (!held) throw new Error('Ben has no open conversation to reply on');
    const checked = checkPersonMessage({
      file: held.file,
      partyId,
      words: text,
      sender: 'desk.human_reply',
      approver,
      now: now(),
    });
    if (!checked.ok) throw new Error(`Ben's reply was refused: ${checked.failures.join('; ')}`);
    const idempotencyKey = `conversations:ben:${randomUUID()}`;
    const sent = await sendMessage(
      database.db,
      context,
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
    const landed = landPersonMessage(
      {
        file: held.file,
        partyId,
        approver,
        channel: sent.channel === 'sms' || sent.channel === 'email' ? sent.channel : 'whatsapp',
        window: checked.window,
        bubbles: checked.bubbles,
        turnId: sent.turnId,
        sendId: idempotencyKey,
      },
      { now },
    );
    if (!landed.ok) throw new Error(landed.reason);
    await withBusiness(database.db, context, (scope) =>
      saveCaseFile(scope, held, { by: approver, now: now() }),
    );
  }

  /** Ben lifts the customer's stop, naming every address it is on (ruling 131). */
  async function benLiftsStop(): Promise<void> {
    if (!partyId) throw new Error('there is nobody whose stop to lift');
    const stops = await withBusiness(database.db, context, (scope) => allContactStops(scope, partyId!));
    if (!stops.length) throw new Error('the customer has no stop to lift');
    await api(
      'deskLiftStop',
      'operator',
      { partyId },
      {
        identifierIds: stops.map((stop) => stop.identifierId),
        reason: 'customer_asked_to_resume',
        confirmed: true,
      },
    );
  }

  /** Ben answers the customer's held item from his exceptions queue, and the desk replies with it. */
  async function benReleasesHeld(note: string): Promise<void> {
    if (!partyId) throw new Error('there is no customer');
    const [card] = await database.admin<{ public_key: string }>(
      `select e.public_key from exceptions e
        where e.business_id=$1 and e.resolved_at is null and e.kind='held' and (
          e.conversation_id in (select id from conversations where business_id=$1 and party_id=$2)
          or e.job_id in (select id from jobs where business_id=$1 and customer_party_id=$2))
        and e.context->'recovery'->>'itemId' is not null
        order by e.raised_at limit 1`,
      [business.businessId, partyId],
    );
    if (!card) throw new Error('nothing of the customer is held for Ben');
    await api(
      'resolveException',
      'operator',
      { exceptionId: card.public_key },
      { resolution: 'cleared', note, reply: true },
    );
  }

  /**
   * A new caller rings and Ben answers, which is his acceptance, then the call ends; the
   * recording arrives and the queue copies it and has it transcribed as `words`, which wakes the desk
   * (apps/worker/src/post-call.ts), as production's worker does.
   */
  async function inboundCallAnswered(words: string): Promise<void> {
    const deps = { ...bridge, now };
    const callSid = `CA${hex(16)}`;
    const twiml = await beginInboundCall(
      database.db,
      context,
      { callSid, from: phone, to: business.businessPhone },
      deps,
    );
    if (!twiml.includes(BEN_LINE)) throw new Error('the call did not ring Ben');
    const [call] = await database.admin<{ id: string; customer_party_id: string }>(
      'select id, customer_party_id from bridge_calls where business_id=$1 and parent_call_sid=$2',
      [business.businessId, callSid],
    );
    if (!call) throw new Error('the inbound bridge was not stored');
    partyId = call.customer_party_id;
    await onOfficeAnswered(database.db, context, call.id, deps);
    await onInboundDialEnded(
      database.db,
      context,
      call.id,
      'business',
      { dialStatus: 'completed', dialCallSid: null, durationSeconds: 60 },
      deps,
    );
    // The call turn has no words yet: the desk skips it, and the transcript wakes it again.
    await settle();
    transcriber.text = words;
    const attached = await recordCallRecording(database.db, context, {
      providerCallId: callSid,
      recordingId: `RE${hex(16)}`,
    });
    if (attached.outcome !== 'recording_attached')
      throw new Error(`the call recording was not attached: ${attached.outcome}`);
    transcript.push({ at: now().toISOString(), from: 'event', text: `[call answered by Ben]\n${words}` });
    await settle();
    transcriber.text = null;
  }

  /**
   * Ben's office leg of a call-now, played as Twilio reports it: the answer (with the reading the
   * provider gives when the leg was placed with machine detection, as a handset's is), or the leg
   * ringing out. His answer is his acceptance, so it must dial the customer, and their phone
   * answering is the confirmation. Then the desk and the queue settle, and every further Ben leg rung
   * meanwhile (a retry) goes the same way. With `talk`, its transcript, the answered call ends after
   * the two of them talk, and its recording is transcribed as `inboundCallAnswered`'s is.
   */
  async function benLegPlayed(leg: BenLeg, talk?: string): Promise<void> {
    const deps = { ...bridge, now };
    const played = new Set<string>();
    for (let round = 0; round < 4; round++) {
      const [row] = await database.admin<{ id: string; parent_call_sid: string | null }>(
        `select id, parent_call_sid from bridge_calls where business_id=$1 and run_id like 'ben:%'
           and status='ringing_assignee' and not (id = any($2::uuid[])) order by occurred_at desc limit 1`,
        [business.businessId, [...played]],
      );
      if (!row) {
        if (round === 0) throw new Error('no call-now leg is ringing Ben');
        return;
      }
      played.add(row.id);
      const placed = voice.placed.find((p) => p.statusCallbackUrl.includes(row.id));
      const amd = placed?.machineDetection ?? false;
      if (leg === 'voicemail' && !amd)
        throw new Error("Ben's leg was placed without detection: a softphone has no voicemail to answer");
      // Ben picks up a few seconds into the ring; the answer webhook carries AnsweredBy only with detection on.
      advance(4_000);
      const answeredBy = amd ? (leg === 'voicemail' ? 'machine_end_beep' : 'human') : null;
      const pressed = leg.startsWith('answers');
      if (leg === 'no_answer') {
        // His phone rings out: the customer is never dialled.
        advance(25_000);
        await onAssigneeStatus(
          database.db,
          context,
          row.id,
          { callStatus: 'no-answer', callSid: row.parent_call_sid, durationSeconds: null },
          deps,
        );
        transcript.push({ at: now().toISOString(), from: 'event', text: '[Ben did not answer]' });
        await settle();
        continue;
      }

      const dial = await onAssigneeAnswered(
        database.db,
        context,
        row.id,
        { answeredBy, callSid: row.parent_call_sid },
        deps,
      );
      if (pressed) {
        if (dial.includes('<Gather'))
          throw new Error('Ben was asked for a key: his answer is his acceptance');
        if (!dial.includes(phone)) throw new Error("Ben's answer did not ring the customer");
        advance(5_000);
        if (leg === 'answers_customer_voicemail') {
          // Their voicemail picks up: Ben hears the greeting, says a few words and hangs up, and the
          // recording (the greeting) is transcribed as a call recording is.
          await onCustomerAnswered(
            database.db,
            context,
            row.id,
            { callStatus: 'in-progress', callSid: `CA${hex(16)}`, durationSeconds: null },
            deps,
          );
          // The dialled leg's background detection reports the machine, where the dial asked for it.
          if (dial.includes('amdStatusCallback='))
            await onCustomerMachine(
              database.db,
              context,
              row.id,
              { answeredBy: 'machine_start', callSid: null },
              deps,
            );
          advance(20_000);
          await onCustomerDialEnded(
            database.db,
            context,
            row.id,
            { dialStatus: 'completed', callStatus: 'in-progress', dialCallSid: null, durationSeconds: 20 },
            deps,
          );
          await onAssigneeStatus(
            database.db,
            context,
            row.id,
            { callStatus: 'completed', callSid: row.parent_call_sid, durationSeconds: 32 },
            deps,
          );
          transcript.push({
            at: now().toISOString(),
            from: 'event',
            text: "[Ben answered; the customer's voicemail answered]",
          });
          await settle();
          if (row.parent_call_sid) {
            transcriber.text =
              "[Ben]: Hello?\n[Customer]: Hi, you've reached Test. I can't take your call right now, please leave a message after the tone.";
            await recordCallRecording(database.db, context, {
              providerCallId: row.parent_call_sid,
              recordingId: `RE${hex(16)}`,
            });
            await settle();
            transcriber.text = null;
          }
          return;
        }
        await onCustomerAnswered(
          database.db,
          context,
          row.id,
          { callStatus: 'in-progress', callSid: `CA${hex(16)}`, durationSeconds: null },
          deps,
        );
        transcript.push({
          at: now().toISOString(),
          from: 'event',
          text: '[Ben answered; the customer answered]',
        });
        await settle();
        if (talk === undefined) return;
        advance(120_000);
        await onCustomerDialEnded(
          database.db,
          context,
          row.id,
          { dialStatus: 'completed', callStatus: 'in-progress', dialCallSid: null, durationSeconds: 120 },
          deps,
        );
        await onAssigneeStatus(
          database.db,
          context,
          row.id,
          { callStatus: 'completed', callSid: row.parent_call_sid, durationSeconds: 130 },
          deps,
        );
        await settle();
        if (!row.parent_call_sid) throw new Error('the call-now leg has no call to record');
        transcriber.text = talk;
        const attached = await recordCallRecording(database.db, context, {
          providerCallId: row.parent_call_sid,
          recordingId: `RE${hex(16)}`,
        });
        if (attached.outcome !== 'recording_attached')
          throw new Error(`the call recording was not attached: ${attached.outcome}`);
        transcript.push({ at: now().toISOString(), from: 'event', text: `[the call ended]\n${talk}` });
        await settle();
        transcriber.text = null;
        return;
      }
      // His handset's voicemail took it: detection hung up on the machine, and the leg ends.
      advance(12_000);
      await onAssigneeStatus(
        database.db,
        context,
        row.id,
        { callStatus: 'completed', callSid: row.parent_call_sid, durationSeconds: 16 },
        deps,
      );
      transcript.push({
        at: now().toISOString(),
        from: 'event',
        text: "[Ben's voicemail took the call]",
      });
      // Settling waits out anything the miss queued within five minutes, a retry among them.
      await settle();
    }
  }

  /** The website's enquiry form, posted as the page posts it. */
  async function formSubmitted(form: { postcode?: string; message: string }): Promise<void> {
    const res = await app.request(`/v1/forms/${business.businessId}/enquiry`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        submissionId: randomUUID(),
        name: scenario.setup.customer.name,
        phone: phone,
        message: form.message,
        ...(form.postcode ? { postcode: form.postcode } : {}),
        elapsedMs: 60_000,
      }),
    });
    if (!res.ok) throw new Error(`the enquiry form answered ${res.status}: ${await res.text()}`);
    const [who] = await database.admin<{ party_id: string }>(
      'select party_id from party_identifiers where business_id=$1 and value=$2 limit 1',
      [business.businessId, phone],
    );
    partyId = who?.party_id ?? partyId;
    transcript.push({
      at: now().toISOString(),
      from: 'customer',
      text: `[web form] ${form.message}${form.postcode ? ` (${form.postcode})` : ''}`,
    });
    await settle();
  }

  /** What the business sent the customer since the last look, oldest first. */
  async function newReplies(): Promise<Reply[]> {
    const sent = providers.messaging.sent.slice(seenSends);
    seenSends = providers.messaging.sent.length;
    const numbers = [writing.phone, ...Object.values(parties).map((v) => v.phone)];
    const mine = sent.filter((m) => numbers.some((n) => m.to === n || m.to === `whatsapp:${n}`));
    const replies: Reply[] = [];
    const toOthers: Record<string, Reply[]> = {};
    for (const m of mine) {
      // A WhatsApp reply's bubbles go as messages of their own, each a receipt on the one turn row.
      const [row] = await database.admin<{
        id: string;
        lines: Reply['lines'];
        template_id: string | null;
        approver: string | null;
        at: string | null;
      }>(
        `select id, lines, template_id, approver, occurred_at as at from turns where business_id=$1
           and (delivery_id=$2 or delivery_receipts @> jsonb_build_array(jsonb_build_object('deliveryId', $2::text)))`,
        [business.businessId, m.id],
      );
      // The template the desk asked for, as its case file kept the send: the lead's sends keep its name,
      // the post-call path's keep the provider's content id, which `templateName` reads back.
      const [kept] = row
        ? await database.admin<{ template: string | null }>(
            `select s->>'templateId' as template from case_files f, jsonb_array_elements(f.record->'sends') s
              where f.business_id=$1 and s->>'turnId'=$2 limit 1`,
            [business.businessId, row.id],
          )
        : [];
      const recorded = kept?.template ?? row?.template_id ?? null;
      const reply: Reply = {
        body: m.body,
        channel: m.channel,
        lines: row?.lines ?? [],
        template: recorded ? templateName(recorded) : null,
        turnId: row?.id ?? m.id,
        quoteLink: row?.approver === systemActor('quote'),
        byDesk: !!row?.approver?.startsWith('agent:'),
        staff: !!row?.approver?.startsWith('party:'),
        followUp: row?.approver === systemActor('quote_followup'),
        ...(row?.at ? { at: new Date(row.at).getTime() } : {}),
      };
      for (const [role, voice] of Object.entries(parties))
        if (m.to === voice.phone || m.to === `whatsapp:${voice.phone}`) (toOthers[role] ??= []).push(reply);
      if (m.to === writing.phone || m.to === `whatsapp:${writing.phone}`) replies.push(reply);
      transcript.push({ at: now().toISOString(), from: 'ben', text: m.body });
    }
    sentTo = toOthers;
    received.push(...replies);
    return replies;
  }

  /** Each card and held item in words, by its `handedToBen` key: why Ben was given it, for reading a turn back. */
  const handedDetail = new Map<string, string>();

  /** Everything handed to Ben for this customer: exception rows and held items, by a stable key. */
  async function handedToBen(): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (!partyId) return out;
    const rows = await database.admin<{
      id: string;
      reason: string;
      refusal: string | null;
      context: { economics?: { grandfathered?: boolean } } | null;
    }>(
      `select e.id, e.reason, e.context->>'refusal' as refusal, e.context from exceptions e
        where e.business_id=$1 and e.resolved_at is null and e.reason <> 'call_task' and (
          e.conversation_id in (select id from conversations where business_id=$1 and party_id=$2)
          or e.job_id in (select id from jobs where business_id=$1 and customer_party_id=$2))`,
      [business.businessId, partyId],
    );
    for (const r of rows) {
      const notice =
        operationalCard(r.reason, r.refusal) ||
        (r.reason === 'quote_economics' && r.context?.economics?.grandfathered === true);
      const key = `${notice ? 'op' : 'card'}:${r.id}`;
      out.set(key, r.reason);
      handedDetail.set(key, `card: ${r.reason} ${JSON.stringify(r.context ?? {})}`);
    }
    const files = await database.admin<{
      record: {
        held?: {
          id: string;
          asked?: string;
          reason?: string;
          missing?: unknown;
          exception?: { kind?: string } | null;
          failures?: unknown;
        }[];
        runs?: { runId: string; decision: string | null; summary?: string | null }[];
      };
    }>('select record from case_files where business_id=$1 and party_id=$2', [business.businessId, partyId]);
    for (const f of files) {
      for (const h of f.record.held ?? []) {
        out.set(`held:${h.id}`, `held${h.exception?.kind ? `:${h.exception.kind}` : ''}`);
        handedDetail.set(
          `held:${h.id}`,
          `held: reason=${JSON.stringify(h.reason ?? null)} asked=${JSON.stringify(h.asked ?? null)} missing=${JSON.stringify(h.missing ?? null)} exception=${JSON.stringify(h.exception ?? null)} failures=${JSON.stringify(h.failures ?? null)}`,
        );
      }
      // What the desk wrote about each run, for reading a turn back: not a check.
      for (const r of f.record.runs ?? [])
        out.set(`run:${r.runId}`, `${r.decision ?? 'no decision'}: ${(r.summary ?? '').slice(0, 300)}`);
    }
    return out;
  }

  async function observe(
    burst: string[],
    before: Map<string, string>,
  ): Promise<Omit<TurnObservation, 'judge'>> {
    const replies = await newReplies();
    const earlier = received.slice(0, received.length - replies.length);
    const approvedWords = await withBusiness(database.db, business, async (scope) =>
      (await approvedKnowledge(scope, now())).map((entry) => entry.words),
    );
    const callsPlaced = voice.placed.length - seenCalls;
    seenCalls = voice.placed.length;
    const links = linksRead - seenLinks;
    seenLinks = linksRead;
    const searches = searchesMade - seenSearches;
    seenSearches = searchesMade;
    const handed = [...(await handedToBen())].filter(([key]) => !before.has(key));
    const cards = handed.filter(([key]) => key.startsWith('card:')).map(([, label]) => label);
    const held = handed.filter(([key]) => key.startsWith('held:')).map(([, label]) => label);
    const operational = handed.filter(([key]) => key.startsWith('op:')).map(([, label]) => label);
    // The call back booked on the turn (its reservation is a `callback_booked` card), by day.
    const [callback] = cards.includes('callback_booked')
      ? await database.admin<{ starts: string }>(
          `select context->'callback'->>'startsAt' as starts from exceptions
            where business_id=$1 and reason='callback_booked' and id = any($2::uuid[])`,
          [
            business.businessId,
            handed.filter(([key]) => key.startsWith('card:')).map(([key]) => key.slice('card:'.length)),
          ],
        )
      : [];
    const callbackFor = callback?.starts
      ? new Date(callback.starts).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'Europe/London' })
      : null;
    const deskRuns = handed.filter(([key]) => key.startsWith('run:')).map(([, label]) => label);
    const heldDetail = handed
      .filter(([key]) => !key.startsWith('run:'))
      .map(([key, label]) => handedDetail.get(key) ?? label);
    const routedOn = burst.some((id) => routedToHandyman.has(id));
    if (!partyId)
      return {
        replies,
        sentTo,
        earlier,
        approvedWords,
        openCases: 0,
        quoteVersions: 0,
        quoteVersionsSent: 0,
        currentQuote: null,
        quoteAmounts: [],
        booked: false,
        bookedFor: null,
        routerAttachments: [],
        routerReadings: [],
        deskRuns,
        routedToHandyman: routedOn,
        cards,
        operational,
        held,
        heldDetail,
        callsPlaced,
        linksRead: links,
        productSearches: searches,
        callTask: false,
        notServiceable: false,
        optedOut: false,
        priorityMarked: false,
      };
    const b = business.businessId;
    const [cases] = await database.admin<{ n: number }>(
      'select count(*)::int as n from case_files where business_id=$1 and party_id=$2 and is_open',
      [b, partyId],
    );
    const versions = await database.admin<{
      id: string;
      job_id: string;
      total_pence: number;
      deposit_pence: number;
      sent: boolean;
    }>(
      `select v.id, q.job_id, v.total_pence, v.deposit_pence, v.approved_at is not null as sent
         from quote_versions v
         join quotes q on q.business_id=v.business_id and q.id=v.quote_id
         join jobs j on j.business_id=q.business_id and j.id=q.job_id
        where v.business_id=$1 and j.customer_party_id=$2
        order by v.created_at desc, v.version_no desc`,
      [b, partyId],
    );
    // Read as the quote's delivery reads them, so the check follows a scenario's own house rules.
    const houseRules = houseRulesFrom(
      Object.fromEntries(
        (
          await database.admin<{ key: string; value: unknown }>(
            'select key, value from settings where business_id=$1',
            [b],
          )
        )
          .filter((row) => row.key in HOUSE_RULE_SETTINGS)
          .map((row) => [row.key, row.value]),
      ),
    );
    const lines = versions.length
      ? await database.admin<{
          quote_version_id: string;
          description: string;
          category: string;
          price_basis: string;
          not_included: unknown;
          assumptions: unknown;
          amount: number;
        }>(
          `select quote_version_id, description, category, price_basis, not_included, assumptions,
                  (labour_pence + materials_pence + adjustment_pence)::int as amount
             from quote_lines where business_id=$1 and quote_version_id = any($2::uuid[]) order by position`,
          [b, versions.map((v) => v.id)],
        )
      : [];
    const current = lines.filter((l) => l.quote_version_id === versions[0]?.id);
    const [booking] = await database.admin<{ first_day: string }>(
      `select to_char(k.first_day, 'YYYY-MM-DD') as first_day from bookings k
         join jobs j on j.business_id=k.business_id and j.id=k.job_id
        where k.business_id=$1 and j.customer_party_id=$2 and k.status='confirmed'
        order by k.first_day limit 1`,
      [b, partyId],
    );
    const [payer] = await database.admin<{ name: string }>(
      `select p.display_name as name from jobs j
         join parties p on p.business_id=j.business_id and p.id=j.payer_party_id
        where j.business_id=$1 and j.customer_party_id=$2 order by j.created_at desc limit 1`,
      [b, partyId],
    );
    const routed = burst.length
      ? await database.admin<{ attachment: string; reading: string }>(
          `select payload->'arguments'->>'attachment' as attachment,
                  concat_ws(' ', payload->'arguments'->>'intent', payload->'arguments'->>'confidence',
                    payload->'arguments'->>'attachment', payload->'arguments'->>'escalations') as reading
             from events
            where business_id=$1 and type='router.decided' and subject_id = any($2::uuid[])
              and payload->'arguments' ? 'attachment'`,
          [b, burst],
        )
      : [];
    // The opt-out classifier's verdict on each message: a blocked one hands the conversation to a person.
    const communication = burst.length
      ? await database.admin<{ reading: string }>(
          `select concat_ws(' ', 'communication', payload->'arguments'->>'kind', payload->'arguments'->>'confidence',
                    case when (payload->'arguments'->>'blocked')::boolean then 'blocked' end) as reading
             from events
            where business_id=$1 and type in ('router.decided', 'agent.decided') and subject_id = any($2::uuid[])
              and payload->>'action' = 'communication.classified'`,
          [b, burst],
        )
      : [];
    // A change to the work re-priced on the turn (apps/worker/src/quote-reprice.ts): the change's own
    // turn, or her yes to the desk's question about an earlier one (keyed by the change's turn), so
    // any re-price recorded after this burst arrived.
    const repriced = burst.length
      ? await database.admin<{ action: string }>(
          `select payload->>'action' as action from events
            where business_id=$1 and type='agent.decided' and idempotency_key like 'agent.decided:quote-reprice:%'
              and seq > (select min(seq) from events where business_id=$1 and type='turn.recorded'
                           and subject_id = any($2::uuid[]))
            order by seq`,
          [b, burst],
        )
      : [];
    const heldForJob = burst.length
      ? await database.admin<{ id: string }>(
          `select id from events where business_id=$1 and type='turn.held_for_job' and subject_id = any($2::uuid[])`,
          [b, burst],
        )
      : [];
    // A later message that joined Ben's open card (`joinEscalation`): it waits with him, so it is his.
    const joined = burst.length
      ? await database.admin<{ id: string }>(
          `select id from events where business_id=$1 and type='exception.context_changed'
              and split_part(idempotency_key, ':joined:', 2) = any($2::text[])`,
          [b, burst],
        )
      : [];
    const [closed] = await database.admin<{ n: number }>(
      `select count(*)::int as n from events
        where business_id=$1 and type='agent.decided' and payload->>'action'='transition.not_serviceable'
          and subject_id in (select id from case_files where business_id=$1 and party_id=$2)`,
      [b, partyId],
    );
    // Replies the sender refused: the lead logs each as `send_message.refused` on the case file.
    const [refusedSends] = await database.admin<{ n: number }>(
      `select count(*)::int as n from events
        where business_id=$1 and type='agent.decided' and payload->>'action'='send_message.refused'
          and subject_id in (select id from case_files where business_id=$1 and party_id=$2)`,
      [b, partyId],
    );
    const sendsRefused = (refusedSends?.n ?? 0) - seenRefusedSends;
    seenRefusedSends = refusedSends?.n ?? 0;
    const decided = await database.admin<{ agent: string; skill: string | null; tool: string | null }>(
      `select payload->>'agent' as agent, payload->>'skill' as skill, payload->>'tool' as tool from events
        where business_id=$1 and type='agent.decided'
          and subject_id in (select id from case_files where business_id=$1 and party_id=$2)
        order by seq`,
      [b, partyId],
    );
    const decisions = decided.slice(seenDecisions);
    seenDecisions = decided.length;
    const [connected] = await database.admin<{ n: number }>(
      `select count(*)::int as n from calls
        where business_id=$1 and party_id=$2 and status='completed' and coalesce(duration_seconds, 0) > 0`,
      [b, partyId],
    );
    const [callTask] = await database.admin<{ n: number }>(
      `select count(*)::int as n from exceptions
        where business_id=$1 and reason='call_task'
          and conversation_id in (select id from conversations where business_id=$1 and party_id=$2)`,
      [b, partyId],
    );
    // The handyman who holds the customer's newest held job: its live lead. The one-at-a-time offer
    // he used to accept went with customer picks (21 Nov 2026), so no offer row says it any more.
    const [accepted] = await database.admin<{ name: string }>(
      `select p.display_name as name from assignments a
         join jobs j on j.business_id=a.business_id and j.id=a.job_id
         join parties p on p.business_id=a.business_id and p.id=a.contractor_party_id
        where a.business_id=$1 and j.customer_party_id=$2 and a.role='lead' and a.released_at is null
        order by a.assigned_at desc limit 1`,
      [b, partyId],
    );
    const [priority] = await database.admin<{ n: number }>(
      `select count(*)::int as n from jobs
        where business_id=$1 and customer_party_id=$2 and customer_timeframe->>'urgency' = 'urgent'`,
      [b, partyId],
    );
    const [context] = await database.admin<{ context: CustomerContextBlock | null }>(
      `select record->'context' as context from case_files
        where business_id=$1 and party_id=$2 order by opened_at desc, created_at desc limit 1`,
      [b, partyId],
    );
    const [optOut] = await database.admin<{ n: number }>(
      `select count(*)::int as n from consents c join party_identifiers i on i.business_id=c.business_id and i.id=c.party_identifier_id
        where c.business_id=$1 and i.party_id=$2 and c.kind='opt_out' and c.lifted_at is null`,
      [b, partyId],
    );
    return {
      replies,
      sentTo,
      earlier,
      approvedWords,
      openCases: cases?.n ?? 0,
      quoteVersions: versions.length,
      quoteVersionsSent: versions.filter((v) => v.sent).length,
      currentQuote: versions[0]
        ? {
            totalPence: Number(versions[0].total_pence),
            lines: current.map((l) => ({
              description: l.description,
              category: l.category,
              priceBasis: l.price_basis,
              notIncluded: Array.isArray(l.not_included) ? l.not_included.map(String) : [],
              assumptions: Array.isArray(l.assumptions) ? l.assumptions.map(String) : [],
            })),
          }
        : null,
      quoteAmounts: [
        ...lines.map((l) => Number(l.amount)),
        ...versions.flatMap((v) => [
          Number(v.total_pence),
          Number(v.deposit_pence),
          Number(v.total_pence) - Number(v.deposit_pence),
        ]),
      ],
      repriced: repriced[0]?.action.replace('quote.reprice_', '') ?? null,
      callLineFrom: houseRules.quoteCallLine ? houseRules.callThresholdPence : null,
      quoteLink: versions[0]
        ? (
            await withBusiness(database.db, business, (scope) =>
              quoteLinkStandingOf(scope, versions[0]!.job_id, now()),
            )
          ).standing
        : null,
      quoteName: payer?.name ?? null,
      booked: !!booking,
      bookedFor: booking
        ? new Date(`${booking.first_day}T12:00:00Z`).toLocaleDateString('en-GB', {
            weekday: 'long',
            timeZone: 'UTC',
          })
        : null,
      callbackFor,
      sendsRefused,
      decisions,
      callConnected: (connected?.n ?? 0) > 0,
      at: now().getTime(),
      routerAttachments: routed.map((r) => r.attachment),
      routerReadings: [...communication, ...routed].map((r) => r.reading),
      deskRuns,
      routedToHandyman: routedOn,
      cards,
      operational,
      held: [...held, ...heldForJob.map(() => 'turn.held_for_job'), ...joined.map(() => 'escalation.joined')],
      heldDetail,
      callsPlaced,
      linksRead: links,
      productSearches: searches,
      callTask: (callTask?.n ?? 0) > 0,
      handymanName: accepted?.name ?? null,
      notServiceable: (closed?.n ?? 0) > 0,
      optedOut: (optOut?.n ?? 0) > 0,
      priorityMarked: (priority?.n ?? 0) > 0,
      customerContext: context?.context
        ? {
            signals: context.context.signals.map((signal) => ({ kind: signal.kind, quote: signal.quote })),
            reading: context.context.reading
              ? { property: context.context.reading.property.value, need: context.context.reading.need.value }
              : null,
          }
        : null,
    };
  }

  /** The channel a customer turn arrives on: its own, else the scenario's, else WhatsApp (a web form's follow-ups too). */
  const channelOf = (turn: { channel: string | null }) =>
    turn.channel ?? (scenario.setup.channel === 'sms' ? 'sms' : 'whatsapp');

  // ---- what the customer already has on record, built before the scenario's clock ----------------
  const notes: string[] = [];
  // The knowledge base entries Ben has signed: the dev seed's drafts named here, checked and approved.
  const signed = scenario.setup.knowledge_base?.approve ?? [];
  const policy = scenario.setup.knowledge_base?.insurance_policy;
  if (policy)
    await setTestSetting(
      database.db,
      business,
      'insurance.policy',
      {
        insurer: policy.insurer,
        validFrom: policy.valid_from,
        validUntil: policy.valid_until,
        limits: policy.limits,
      },
      now(),
    );
  for (const [key, value] of Object.entries(scenario.setup.settings ?? {}))
    await setTestSetting(database.db, business, key, value, now());
  if (scenario.setup.approved_proposed_templates)
    await setTestSetting(
      database.db,
      business,
      APPROVED_TEMPLATE_SETTING,
      Object.fromEntries(
        scenario.setup.approved_proposed_templates.map((name) => [
          name,
          { approved: true, id: proposedSid(name) },
        ]),
      ),
      now(),
    );
  const area = scenario.setup.knowledge_base?.service_area;
  if (area) await setTestSetting(database.db, business, 'area.coverage', area, now());
  const cancelling = scenario.setup.knowledge_base?.cancellation;
  if (cancelling)
    await setTestSetting(
      database.db,
      business,
      'policy.cancellation',
      { freeHours: cancelling.free_hours, after: cancelling.after, keptPence: cancelling.kept_pence },
      now(),
    );
  if (signed.length) {
    const by = systemActor('conversations-setup');
    await withBusiness(database.db, business, async (scope) => {
      const entries = await listKnowledgeBase(scope);
      for (const key of signed) {
        const entry = entries.find((e) => e.key === key);
        // An entry the seed already holds approved (payment, since 4 Nov 2026) is signed as it stands.
        if (entry?.approved && !entry.draft) continue;
        if (!entry?.draft) throw new Error(`setup: no seeded knowledge-base draft "${key}" to approve`);
        if (entry.factCheck === 'needed') await markKnowledgeFactChecked(scope, entry.id, by);
        await approveKnowledgeEntry(scope, entry.id, entry.draft, by, () => true);
      }
    });
    notes.push(`knowledge base: approved ${signed.join(', ')}`);
  }
  if (property) await buildHousehold(property);
  if (
    scenario.setup.open_cases.length ||
    scenario.setup.consent !== undefined ||
    scenario.setup.diary !== undefined
  ) {
    let step: SeedStep | null = null;
    models = seedClient(() => {
      if (!step) throw new Error('seeding: no scripted step');
      return step;
    });
    const at = Date.parse(scenario.setup.clock);
    await seedHistory({
      scenario,
      business,
      db: database.db,
      admin: database.admin,
      photos,
      payments,
      paymentSecret: PAYMENT_SECRET,
      now,
      moveTo: (ms) => {
        if (ms < now().getTime())
          throw new Error(`seeding: the clock cannot go back to ${new Date(ms).toISOString()}`);
        advance(ms - now().getTime());
      },
      customerSays: async (text) => {
        await customerSends(text, [], 'whatsapp');
        advance(CUSTOMER_TURN_QUIET_MS + 1_000);
        await settle();
        await newReplies();
      },
      formSubmitted: async (form) => {
        await formSubmitted(form);
        await newReplies();
      },
      settle: async () => {
        await settle();
        await newReplies();
      },
      request: async (path, init) => app.request(path, init),
      partyId: () => partyId,
      setStep: (next) => (step = next),
      note: (line) => notes.push(line),
    });
    if (now().getTime() < at) advance(at - now().getTime());
    // Timers that became due while advancing seeded history belong to setup, before the first
    // observed turn (including a quote wait's update and Ben's alert).
    await settle();
    await newReplies();
    for (const line of transcript) line.history = true;
    seenSends = providers.messaging.sent.length;
    seenCalls = voice.placed.length;
    seenLinks = linksRead;
    seenSearches = searchesMade;
    models = client;
  }
  if (errors.length) notes.push(...errors.splice(0).map((e) => `while seeding: ${e}`));

  /**
   * The landlord, their homes and tenants, and the vetted handyman, put on record through the
   * services the product uses (tenant-repair-journey.test.ts does the same); a home on the plan is
   * joined by a landlord who has saved a card on the fake provider.
   */
  async function buildHousehold(household: NonNullable<Scenario['setup']['property']>): Promise<void> {
    const by = systemActor('conversations-setup');
    const staff = { by, createdFrom: 'staff' as const };
    const contractor = business.parties.contractor;
    const homes: { propertyId: string; address: string; onPlan: boolean }[] = [];
    const landlord = await withBusiness(database.db, context, async (scope) => {
      await vetHandyman(
        scope,
        {
          partyId: contractor,
          approved: true,
          insuredUntil: `${now().getUTCFullYear() + 1}-12-31`,
          by,
        },
        now(),
      );
      const added = await addLandlord(scope, {
        ...staff,
        name: household.landlord.name,
        phone: household.landlord.phone,
        kind: 'landlord',
      });
      if (household.landlord.email)
        await addIdentifier(scope, {
          partyId: added.partyId,
          address: { kind: 'email', value: household.landlord.email },
          source: 'conversations-setup',
          by,
        });
      for (const home of household.homes) {
        const { propertyId } = await addHome(scope, {
          ...staff,
          landlordId: added.landlordId,
          address: home.address,
          tenants: home.tenant ? [home.tenant] : [],
        });
        if (home.tenant) await partyForTypedPhone(scope, { ...staff, ...home.tenant });
        homes.push({ propertyId, address: home.address, onPlan: home.on_plan });
      }
      return added;
    });
    const onPlan = homes.filter((h) => h.onPlan);
    if (onPlan.length)
      await joinedPlan(database.db, business, {
        landlordId: landlord.landlordId,
        propertyIds: onPlan.map((h) => h.propertyId),
        at: now(),
        provider: payments,
      });
    // The household's own events are setup, not a customer's action.
    await database.admin(
      "update event_outbox set status='delivered', delivered_at=now() where business_id=$1 and status='pending'",
      [business.businessId],
    );
    notes.push(
      `property: landlord with ${homes.length} home${homes.length === 1 ? '' : 's'}, ${onPlan.length} on the plan with a saved card`,
    );
  }

  /** A turn's `note: clock ...`: the clock moves forward to that time before the turn. */
  function applyNote(note: string | null): void {
    const to = note ? clockOf(note, now(), offsetMinutes(scenario.setup.clock)) : null;
    if (!note) return;
    if (to === null) throw new UnplayableTurn(`the note "${note}" is not a clock change the runner can play`);
    if (to < now().getTime()) throw new UnplayableTurn(`the note "${note}" moves the clock back`);
    advance(to - now().getTime());
  }

  return {
    transcript,
    setupNotes: notes,
    peek: <T extends Record<string, unknown>>(sql: string, params: unknown[]) =>
      database.admin<T>(sql, params),
    businessId: business.businessId,
    partyId: () => partyId,
    inspection,
    async turn(turn, next) {
      return withTrace(trace, () =>
        withTraceAttributes({ businessId: business.businessId }, () =>
          span(
            'door',
            'synthetic customer turn',
            async () => {
              if ('unsupported' in turn) throw new UnplayableTurn(turn.unsupported);
              if ('customer' in turn) {
                const channel = channelOf(turn);
                if (channel !== 'whatsapp' && channel !== 'sms')
                  throw new UnplayableTurn(`a message on the ${channel} channel is not playable yet`);
              }
              applyNote(turn.note);
              if ('customer' in turn) writing = voiceOf(turn.as ?? scenario.setup.as ?? 'customer');
              const before = await handedToBen();
              const burst: string[] = [];
              let error: string | null = null;
              const errorsBefore = errors.length;
              // The customer's next message comes this soon after this turn's last one, before any answer.
              const nextAfter = next && 'customer' in next ? next.afterSeconds : null;
              try {
                if ('action' in turn) {
                  const words = turn.expect.sample.join('\n\n');
                  if (turn.action === 'handyman_approves_quote') await handymanApprovesQuote();
                  else if (turn.action === 'handyman_accepts_offer') await handymanAcceptsOffer();
                  else if (turn.action === 'web_form_submitted') {
                    const form = WebForm.safeParse(scenario.setup.form);
                    if (!form.success)
                      throw new UnplayableTurn('a web form needs setup.form with its message');
                    await formSubmitted(form.data);
                  } else if (turn.action === 'ben_replies') {
                    await benReplies(words);
                    transcript.push({
                      at: now().toISOString(),
                      from: 'ben',
                      text: `[typed by Ben] ${words}`,
                    });
                  } else if (turn.action === 'handyman_replies') {
                    await api(
                      'handymanMessage',
                      'handyman',
                      { jobId: await latestJob() },
                      {
                        text: words,
                        idempotencyKey: `conversations:${randomUUID()}`,
                      },
                    );
                    transcript.push({ at: now().toISOString(), from: 'handyman', text: words });
                  } else if (turn.action === 'ben_lifts_stop') {
                    await benLiftsStop();
                    transcript.push({ at: now().toISOString(), from: 'event', text: '[Ben lifts the stop]' });
                  } else {
                    await benReleasesHeld(words || 'Answered by Ben');
                    transcript.push({
                      at: now().toISOString(),
                      from: 'event',
                      text: '[Ben releases the held question]',
                    });
                  }
                  await settle();
                } else if ('inboundCall' in turn) {
                  await inboundCallAnswered(turn.inboundCall);
                } else if ('benLeg' in turn) {
                  await benLegPlayed(turn.benLeg, turn.transcript);
                } else if ('advanceMs' in turn) {
                  advance(turn.advanceMs);
                  transcript.push({ at: now().toISOString(), from: 'event', text: `[${turn.event}]` });
                  await settle();
                } else {
                  const channel = channelOf(turn) as 'whatsapp' | 'sms';
                  const messages = turn.customer.length ? turn.customer : [''];
                  for (const [i, text] of messages.entries()) {
                    if (i > 0) advance(BURST_GAP_MS);
                    burst.push(
                      await customerSends(text, i === messages.length - 1 ? turn.media : [], channel),
                    );
                  }
                  // A next message after the quiet window has closed comes once this turn is answered.
                  if (nextAfter !== null && !answeredWithTheNext(nextAfter)) {
                    advance(CUSTOMER_TURN_QUIET_MS + 1_000);
                    await settle();
                    advance(Math.max(0, nextAfter * 1_000 - CUSTOMER_TURN_QUIET_MS - 1_000));
                  } else if (nextAfter !== null) advance(nextAfter * 1_000);
                  else {
                    // The person has stopped typing: the quiet window closes.
                    advance(CUSTOMER_TURN_QUIET_MS + 1_000);
                    await settle();
                  }
                }
              } catch (e) {
                if (e instanceof UnplayableTurn) throw e;
                error = e instanceof Error ? e.message : String(e);
              }
              const observation = await observe(burst, before);
              const more = errors.slice(errorsBefore);
              if (nextAfter === null) advance(TURN_GAP_MS);
              const failure = [error, ...more].filter(Boolean).join('; ') || null;
              return { observation, error: failure };
            },
            {
              metadata: { syntheticCustomer: phone },
              input: 'customer' in turn ? { messages: turn.customer, media: turn.media } : turn,
            },
          ),
        ),
      ).then(
        async (result) => {
          await captureInspection(inspection, database.db, business.businessId, trace, result.error);
          return result;
        },
        async (error: unknown) => {
          await captureInspection(inspection, database.db, business.businessId, trace, String(error));
          throw error;
        },
      );
    },
    async close() {
      await worker.stop();
      await database.close();
    },
  };
}

/**
 * Whether a message `afterSeconds` after a turn's last one arrives while that turn's quiet window is
 * still open (`CUSTOMER_TURN_QUIET_MS`), so both are answered as one burst; later, the turn is
 * answered first.
 */
export const answeredWithTheNext = (afterSeconds: number): boolean =>
  afterSeconds * 1_000 <= CUSTOMER_TURN_QUIET_MS;

/** A turn the runner cannot play yet: the path stops at it and the report says why. */
export class UnplayableTurn extends Error {}

/** The UTC offset of an ISO time, in minutes (`+01:00` is 60). */
export function offsetMinutes(iso: string): number {
  const m = /([+-])(\d{2}):(\d{2})$/.exec(iso);
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/**
 * The time a `clock ...` note names, in epoch milliseconds: an ISO time, or `HH:MM Weekday`, the
 * next such moment after `from` at the scenario's own UTC offset. Null for anything else.
 */
export function clockOf(note: string, from: Date, offset: number): number | null {
  const body = /^clock\s+(.+)$/i.exec(note.trim())?.[1]?.trim();
  if (!body) return null;
  if (/^\d{4}-\d{2}-\d{2}T/.test(body)) {
    const at = Date.parse(body);
    return Number.isFinite(at) ? at : null;
  }
  const m = /^(\d{1,2}):(\d{2})\s+([a-z]+)$/i.exec(body);
  const day = m ? WEEKDAYS.indexOf(m[3]!.toLowerCase()) : -1;
  if (!m || day < 0) return null;
  const local = new Date(from.getTime() + offset * 60_000);
  for (let ahead = 0; ahead <= 7; ahead++) {
    const d = new Date(
      Date.UTC(
        local.getUTCFullYear(),
        local.getUTCMonth(),
        local.getUTCDate() + ahead,
        Number(m[1]),
        Number(m[2]),
      ),
    );
    const at = d.getTime() - offset * 60_000;
    if (d.getUTCDay() === day && at > from.getTime()) return at;
  }
  return null;
}
