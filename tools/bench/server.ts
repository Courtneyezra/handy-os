/**
 * Local messaging bench (scratch, never deployed). The real API (channel webhooks, desk, quote page)
 * and the real worker (case router, lead agent, quote agent, guards, outbound gate) on one private
 * embedded PostgreSQL, seeded with the dev seed plus the staging demo parties. Only the external
 * providers are fakes: Twilio send/media, Stripe, Resend, object storage, voice. Every model call is
 * booked through beginGuard (session cap £5).
 */
import { randomUUID, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import type { Server as HttpServer } from 'node:http';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { serve } from '@hono/node-server';
import {
  createMediaDescriber,
  transcribeRoute,
  voiceNotesThroughTheLayer,
  enableSpendMeter,
  modelLayer,
  spendSince,
  type ModelClient,
} from '@handy-os/agents';
import { createApp, PAYMENT_SIGNATURE_HEADER } from '@handy-os/api';
import { seedStaging } from '@handy-os/api/testing';
import { createDeepgramVoiceNoteTranscriber, createTwilioCustomerMediaProvider } from '@handy-os/comms';
import {
  createFakeProviders,
  createFakeVoiceProvider,
  createFakeTranscriber,
  signTwilio,
} from '@handy-os/comms/testing';
import { type ProductionConfig } from '@handy-os/contracts';
import {
  createTestDatabase,
  realPostgres,
  seedTestBusinesses,
  type SeededBusiness,
} from '@handy-os/db/testing';
import { TraceCollector, span, withTrace, type TraceSpan } from '@handy-os/telemetry';
import {
  captureInspection,
  emptyInspection,
  inspectionMarkdown,
  inspectionTimeline,
  type JourneyInspection,
} from '../conversations/inspection';
import { benchClient, guardedDescribe, guardedTranscribe, type BenchAccounting } from './model-client';
import { drainBench, startBenchDatabase } from './shutdown';
import { tracedDeskPass, tracedQueue } from './traced-queue';
import { JOURNEY_IDS, journeyScenarios, playScriptedJourney } from './journeys';
import { casesRoute } from './cases-route';
import { fixStateOf, runOnSave } from './case-fix';
import type { ScenarioResult } from '../conversations/run';
import { SCENARIOS_DIR } from '../conversations/scenario';
import { beginGuard, noSpendFlags } from '@handy-os/evals';
import { createStubAuthProvider } from '@handy-os/identity';
import { createFakeDocumentStore, createFakePaymentProvider, memoryObjectStore } from '@handy-os/money';
import { configuredVroom } from '@handy-os/orchestration';
import {
  createWorker,
  deskFor,
  queueHandlers,
  workDeskQueue,
  PRODUCTION_DESK_FLAGS,
  type DeskWorkerDeps,
} from '@handy-os/worker';
import {
  startDeskLoop,
  leadScopedTurn,
  STALL_WATCH_INTERVAL_MS,
  watchCustomerWaiting,
} from '@handy-os/worker';
import { PERSIST, DATA_DIR, benchPostgres, chatFile, persistentObjectStore, uploadsMap } from './persist';
import { benchLocatePostcode } from './postcodes';
import { benchHousehold, partiesOf, threadOf, type BenchWriter } from './household';
import { buildHousehold } from '../conversations/household';
import { loadEvalCredentials, redact } from '../v1/eval-evidence';
import {
  IdleWatch,
  builtPage,
  claimPort,
  countsAsActivity,
  liveProviderIn,
  reachRefusal,
} from './playground';

const { values: options } = parseArgs({
  options: {
    scripted: { type: 'boolean', default: false },
    credentials: { type: 'string' },
    'max-day-gbp': { type: 'string' },
    'max-run-gbp': { type: 'string' },
  },
});
const PLAYGROUND = process.env.BENCH_PLAYGROUND === '1';
// The playground plays only scripted journeys: it refuses to start beside a live provider, by name.
const live = PLAYGROUND ? liveProviderIn(process.env) : null;
if (live) throw new Error(`the playground runs no live provider; ${live} is set`);
const SCRIPTED = options.scripted || PLAYGROUND;
/** Where Mark bad writes its cases: the golden scenarios, where the fix's pull request picks them up. */
const CASES_DIR = process.env.BENCH_CASES_DIR ?? SCENARIOS_DIR;
// The playground's own cases folder does not exist until the first Mark bad; listing it first would fail.
mkdirSync(CASES_DIR, { recursive: true });
/** The playground listens on loopback only; the ordinary bench is as it was. */
const HOST = process.env.BENCH_HOST ?? '127.0.0.1';
if (PLAYGROUND && HOST !== '127.0.0.1')
  throw new Error(`the playground listens on 127.0.0.1 only; ${HOST} was asked for`);
/** The commit the playground's checkout holds. */
const COMMIT = process.env.BENCH_COMMIT ?? null;
/** The page the launcher built, served from this process. */
const WEB_DIR = process.env.BENCH_WEB_DIR ?? null;
const PORT = Number(process.env.BENCH_API_PORT ?? 4395);
/** One playground per port: the bind is the lock, and it is taken before the database or the data folder is touched. */
const early = PLAYGROUND ? await claimPort(HOST, PORT) : null;
/** The one public origin: in the playground this process itself, otherwise the Vite server that proxies API paths here. */
const ORIGIN = process.env.BENCH_ORIGIN ?? 'http://127.0.0.1:4396';
/** This process's run cap; the shared guard separately enforces the rolling day cap. */
const CAP_GBP = Number(options['max-run-gbp'] ?? process.env.BENCH_CAP_GBP ?? 5);
const TWILIO_TOKEN = 'bench-local-twilio-token';
const TWILIO_ACCOUNT = 'AC' + '0'.repeat(32);
const PAYMENT_SECRET = 'bench-local-payment-secret';
const HANDYMAN_PHONE = '+447700900650';

const runId = `bench-${new Date().toISOString().replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`;
const out = process.env.BENCH_OUT_DIR
  ? join(process.env.BENCH_OUT_DIR, runId)
  : join(process.cwd(), 'eval-results', runId);
mkdirSync(out, { recursive: true });
const log = (line: string) => console.log(`[bench ${new Date().toISOString()}] ${line}`);

// The model route, as production: the gateway (OpenRouter) for every model call, Gemini included,
// unless the process opts out with HANDY_MODELS_DIRECT=1. Keys are read inside the process only.
const DIRECT = process.env.HANDY_MODELS_DIRECT === '1';
if (!SCRIPTED && DIRECT) {
  loadEvalCredentials(process.env.BENCH_CREDENTIALS ?? '.env.anthropic', ['ANTHROPIC_API_KEY']);
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('no model key loaded');
  // Optional, as production's GEMINI_API_KEY: direct mode describes photos and videos with Gemini.
  const gemini = process.env.BENCH_GEMINI_CREDENTIALS ?? '.env.gemini';
  if (existsSync(gemini)) loadEvalCredentials(gemini, ['GEMINI_API_KEY']);
} else if (!SCRIPTED) {
  // No Anthropic key in this process, so no call falls back off the gateway: everything is OpenRouter.
  loadEvalCredentials(options.credentials ?? process.env.BENCH_OPENROUTER_CREDENTIALS ?? '.env.openrouter', [
    'OPENROUTER_API_KEY',
  ]);
  if (!process.env.OPENROUTER_API_KEY) throw new Error('no gateway key loaded');
}
const DESCRIBING =
  !SCRIPTED &&
  !!(
    DIRECT
      ? process.env.HANDY_MEDIA_DIRECT_CONFIRMED?.trim() === '1'
        ? process.env.GEMINI_API_KEY
        : undefined
      : process.env.OPENROUTER_API_KEY
  )?.trim();
log(
  `model route: ${DIRECT ? 'direct (Anthropic; Gemini if its key is loaded)' : 'gateway (OpenRouter for every model call)'}`,
);
log(`photo and video description: ${DESCRIBING ? 'on' : 'off (no key for the describer)'}`);
// Optional bench voice-note transcription uses a private Deepgram credential file. Without a key,
// voice notes follow the product's "type it out" fallback; recorded-call transcription stays fake.
const DEEPGRAM_CREDENTIALS = process.env.BENCH_DEEPGRAM_CREDENTIALS ?? '.env.deepgram';
if (!SCRIPTED && existsSync(DEEPGRAM_CREDENTIALS))
  loadEvalCredentials(DEEPGRAM_CREDENTIALS, ['DEEPGRAM_API_KEY']);
const DEEPGRAM_LOADED = !SCRIPTED && !!process.env.DEEPGRAM_API_KEY?.trim();
log(
  `voice-note transcription: ${DEEPGRAM_LOADED ? 'on (Deepgram key loaded)' : 'off (no Deepgram key: voice notes get the type-it-out reply)'}`,
);

// ---- spend: every provider call is booked before the next can start --------------------------
enableSpendMeter();
const guardLines: string[] = [];
const guard = beginGuard({
  runId,
  kind: 'local-messaging-bench',
  projectedPence: SCRIPTED ? 0 : Math.min(300, CAP_GBP * 100),
  ...(SCRIPTED ? { dir: join(out, 'spend') } : {}),
  flags: {
    ...noSpendFlags(),
    maxRunGbp: CAP_GBP,
    ...((options['max-day-gbp'] ?? process.env.BENCH_MAX_DAY_GBP)
      ? { maxDayGbp: Number(options['max-day-gbp'] ?? process.env.BENCH_MAX_DAY_GBP) }
      : {}),
  },
  log: (line) => {
    guardLines.push(line);
    log(line);
  },
});
if (!guard) throw new Error(`spend guard refused: ${guardLines.join(' | ')}`);
const calls: unknown[] = [];
const accounting: BenchAccounting = { failure: null, stopping: false };
const keep = (value: unknown) => {
  calls.push({ at: new Date().toISOString(), ...(redact(value) as object) });
  writeFileSync(join(out, 'calls.json'), JSON.stringify(calls, null, 2));
};
const client: ModelClient = SCRIPTED
  ? {
      structured: async () => {
        throw new Error('Use a scripted golden journey in this mode');
      },
    }
  : benchClient(modelLayer(), guard, keep, accounting);

// ---- database and seed -------------------------------------------------------------------------
// With BENCH_PERSIST=1 the cluster, the files and the chat page's record outlive the process
// (./persist.ts), and a restart against a kept database re-seeds nothing.
type Saved = {
  business: { businessId: string; slug: string; businessPhone: string };
  customers: string[];
  writers?: BenchWriter[];
  households?: number;
  nextPhone: number;
  inbound: Inbound[];
  outbound: Sent[];
  traces?: TraceSpan[];
  inspections?: [string, JourneyInspection][];
};
type Inbound = {
  id: string;
  at: string;
  phone: string;
  body: string;
  media?: string;
  mediaUrl?: string;
  status: number;
};
type Sent = { id: string; at: string; channel: string; to: string; body: string; template?: unknown };
const chat = chatFile<Saved>();
/** The chat page's record, kept when persisting (a moment after the last change, or at once). */
function saveChat(now = false) {
  chat.save(
    () => ({
      business: {
        businessId: business.businessId,
        slug: business.slug,
        businessPhone: business.businessPhone,
      },
      customers,
      writers,
      households,
      nextPhone,
      inbound,
      outbound,
      traces: trace.since(),
      inspections: [...inspections],
    }),
    now,
  );
}
// The playground keeps no database: it runs on an in-memory one in this process, so nothing outlives it and no database process or connection is opened.
const database = PLAYGROUND
  ? await createTestDatabase()
  : await startBenchDatabase(async () =>
      PERSIST ? benchPostgres('handy_bench') : realPostgres('handy_bench'),
    );
const kept = PERSIST && !(database as { fresh?: boolean }).fresh ? chat.load() : null;
if (PERSIST && !(database as { fresh?: boolean }).fresh && !kept)
  throw new Error(`a kept database without its chat record: remove ${DATA_DIR} to start afresh`);
const business = kept?.business ?? (await seedTestBusinesses(database.db)).first;
const context = { businessId: business.businessId };
// The seed's own outbox is fixture setup, not a customer action (as tools/v1/comms-baseline.ts).
if (!kept)
  await database.admin(
    "update event_outbox set status='delivered', delivered_at=now() where business_id=$1",
    [business.businessId],
  );
// The staging demo parties on the same business: Demo owner/operator/contractor/customer, the
// demo handyman with a Nottingham base, a 30-mile radius and Monday to Friday 09:00-17:00.
if (!kept)
  await seedStaging(
    database.db,
    {
      staging: true,
      businessId: business.businessId,
      businessSlug: business.slug,
      businessTradingName: 'Handy Services',
      stagingAllowlist: { phones: [HANDYMAN_PHONE], emails: [] },
    } as unknown as ProductionConfig,
    {
      STAGING_CLERK_OWNER_SUBJECT: 'bench_owner',
      STAGING_CLERK_OPERATOR_SUBJECT: 'bench_operator',
      STAGING_CLERK_CONTRACTOR_SUBJECT: 'bench_handyman',
      STAGING_TEST_HANDYMAN_PHONE: HANDYMAN_PHONE,
    },
  );
log(
  `database ready: business ${business.businessId}, number ${business.businessPhone}${
    PERSIST
      ? kept
        ? ` (kept from ${DATA_DIR}: ${kept.customers.length} customers, ${kept.inbound.length} customer messages)`
        : ' (persisting to ' + DATA_DIR + ')'
      : ''
  }`,
);

// ---- fake external providers -------------------------------------------------------------------
const outbound: Sent[] = kept?.outbound ?? [];
const record = (channel: string, message: { to: string; body?: string }, id: string) => {
  const { to, body, ...rest } = message as { to: string; body?: string } & Record<string, unknown>;
  outbound.push({ id, at: new Date().toISOString(), channel, to, body: body ?? '', template: rest });
  saveChat();
  // As Twilio would: the status callback says it was delivered, through the real webhook.
  setTimeout(() => void statusCallback(id, 'delivered'), 800);
};
const providers = createFakeProviders(randomUUID().slice(0, 6), (message) =>
  record(message.channel, message, message.id),
);
const voice = createFakeVoiceProvider();
const photos = PERSIST ? await persistentObjectStore() : memoryObjectStore({ durability: 'stored' });
const documents = createFakeDocumentStore();
const fakePayments = createFakePaymentProvider();
const returns = new Map<string, string>();
const payments = {
  ...fakePayments,
  async requestPayment(request: Parameters<typeof fakePayments.requestPayment>[0]) {
    const payment = await fakePayments.requestPayment(request);
    if (request.returnUrl) returns.set(payment.reference, new URL(request.returnUrl).pathname);
    return { ...payment, payUrl: `${ORIGIN}/__bench/pay/${payment.reference}` };
  },
};
/** What the customer's phone attached, served as Twilio's media endpoint would serve it. */
const uploaded = uploadsMap();
const twilioMedia = createTwilioCustomerMediaProvider({
  accountSid: TWILIO_ACCOUNT,
  authToken: TWILIO_TOKEN,
  fetch: (async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    const sid = /\/Media\/(ME[0-9a-f]{32})$/.exec(url.pathname)?.[1];
    const media = sid ? uploaded.get(sid) : undefined;
    if (url.origin !== 'https://api.twilio.com' || !media) return new Response('not found', { status: 404 });
    return new Response(media.bytes, { headers: { 'content-type': media.contentType } });
  }) as typeof fetch,
});
const media = {
  store: photos,
  provider: twilioMedia,
  onFailure: (about: unknown) => log(`media copy failed ${JSON.stringify(about)}`),
};
const bridge = { publicBaseUrl: ORIGIN, voice, providers, transcriber: createFakeTranscriber(null) };

// ---- the API -----------------------------------------------------------------------------------
const expiresAt = new Date(Date.now() + 30 * 24 * 3600 * 1000);
const auth = {
  db: database.db,
  provider: createStubAuthProvider({
    operator: { provider: 'clerk', subject: 'bench_operator', expiresAt },
    owner: { provider: 'clerk', subject: 'bench_owner', expiresAt },
    handyman: { provider: 'clerk', subject: 'bench_handyman', expiresAt },
  }),
  clerkWebhookSigningSecret: null,
};
const onError = (error: unknown, route: string) => log(`api error on ${route}: ${String(error)}`);
/** The playground stores only invented contacts: staff, landlord and channel writers all read this one list. */
const FIXTURE_CONTACTS = {
  phones: [HANDYMAN_PHONE, ...Array.from({ length: 299 }, (_, i) => `+447700900${701 + i}`)],
  emails: [],
};
const app = createApp({
  ...(PLAYGROUND ? { stagingAllowlist: FIXTURE_CONTACTS } : {}),
  auth,
  photos,
  payments,
  providers,
  notices: { providers },
  privacyNotice: { businessId: business.businessId },
  delivery: { providers, publicSiteOrigin: ORIGIN },
  calls: { voice, publicBaseUrl: ORIGIN },
  quotePage: {
    payments,
    documents,
    paymentWebhookSecretFor: (id) => (id === business.businessId ? PAYMENT_SECRET : null),
    publicBaseUrl: ORIGIN,
    webBaseUrl: ORIGIN,
    notices: { providers },
    onError,
  },
  channels: {
    // The playground stores only invented contacts: the channel parsers behind every webhook and form refuse any other sender, phone and email.
    ...(PLAYGROUND ? { stagingAllowlist: FIXTURE_CONTACTS } : {}),
    publicBaseUrl: ORIGIN,
    webBaseUrl: ORIGIN,
    secretsFor: (id) => (id === business.businessId ? { twilioAuthToken: TWILIO_TOKEN } : null),
    providersFor: () => providers,
    onError,
  },
});
async function twilioWebhook(kind: 'messages' | 'message-status', fields: Record<string, string>) {
  const path = `/webhooks/twilio/${business.businessId}/${kind}`;
  const body = new URLSearchParams(fields).toString();
  return app.fetch(
    new Request(`${ORIGIN}${path}`, {
      method: 'POST',
      body,
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': signTwilio(TWILIO_TOKEN, `${ORIGIN}${path}`, body),
      },
    }),
  );
}
async function statusCallback(sid: string, status: string) {
  const res = await twilioWebhook('message-status', {
    MessageSid: sid,
    MessageStatus: status,
    AccountSid: TWILIO_ACCOUNT,
  });
  if (!res.ok) log(`status callback ${sid} ${status}: ${res.status}`);
}

// ---- the worker --------------------------------------------------------------------------------
const trace = new TraceCollector(Infinity);
for (const s of kept?.traces ?? []) trace.add(s);
const inspections = new Map<string, JourneyInspection>(kept?.inspections ?? []);
const journeys = new Map<string, ScenarioResult>();
let journeyRunning = false;
// Any postcode in the demo handyman's districts is placed (`postcodes.ts`), not six fixed ones.
const locatePostcode = benchLocatePostcode;
const voiceNotes = DEEPGRAM_LOADED
  ? {
      provider: twilioMedia,
      transcribe: guardedTranscribe(
        voiceNotesThroughTheLayer(
          modelLayer({
            transcribe: transcribeRoute(
              createDeepgramVoiceNoteTranscriber({ apiKey: process.env.DEEPGRAM_API_KEY! }),
            ),
          }),
        ),
        guard!,
        keep,
        accounting,
      ),
      onFailure: (about: { turnId: string; stage: string; status?: number; reason?: string }) =>
        log(`voice note not transcribed ${JSON.stringify(about)}`),
    }
  : undefined;
const deskDeps: DeskWorkerDeps = {
  providers,
  locatePostcode,
  media,
  desk: {
    client,
    trace,
    // As production in direct mode with no GEMINI_API_KEY: the describer refuses and the photo goes
    // to Ben's review.
    scoping: {
      describe: guardedDescribe(
        createMediaDescriber({
          read: (path) => photos.get(path),
          env: DIRECT
            ? {
                HANDY_MODELS_DIRECT: '1',
                GEMINI_API_KEY: process.env.GEMINI_API_KEY,
                // As production: unset, the direct road sends no photo or video to Google.
                HANDY_MEDIA_DIRECT_CONFIRMED: process.env.HANDY_MEDIA_DIRECT_CONFIRMED,
              }
            : { OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY },
        }),
        guard!,
        keep,
        accounting,
      ),
    },
  },
  publicBaseUrl: ORIGIN,
  bridge,
  ...(voiceNotes ? { voiceNotes } : {}),
  ...PRODUCTION_DESK_FLAGS,
  onError: (error, about) => log(`desk turn error ${JSON.stringify(about)}: ${String(error)}`),
};
const worker = createWorker({
  db: database.db,
  handlers: tracedQueue(
    queueHandlers({
      db: database.db,
      providers,
      payments,
      comms: { providers },
      invoicePdf: { documents, publicBaseUrl: ORIGIN },
      completionEvidence: documents,
      bridge,
      quoteAgent: { client, vroom: configuredVroom() },
      // As production: a balance payment comes back to the customer's quote page on this origin.
      webBaseUrl: ORIGIN,
      // Ben marks a case scoped through the production seam.
      scopedCase: () => (ctx, caseFileId, releasedItemId) =>
        leadScopedTurn(database.db, ctx, (assertCurrent) =>
          deskFor(database.db, ctx, { ...deskDeps, assertCurrent }),
        )(caseFileId, releasedItemId),
    }),
    database.db,
    trace,
  ),
  onError: (error) => log(`queue error: ${String(error)}`),
  onDead: (job) => log(`queue job dead: ${job.type} ${String(job.error)}`),
});
worker.start();
const passes: { at: string; turns: unknown }[] = [];
// The stall watch on its own clock, as production.ts runs it: a customer left waiting is caught.
const stallWatch = startDeskLoop(
  tracedDeskPass(trace, () =>
    watchCustomerWaiting(database.db, context).then(
      () => undefined,
      (error: unknown) => log(`stall watch error: ${String(error)}`),
    ),
  ),
  STALL_WATCH_INTERVAL_MS,
);
const desk = startDeskLoop(
  tracedDeskPass(trace, (draining: () => boolean) =>
    workDeskQueue(database.db, context, { ...deskDeps, draining }).then(
      (pass) => {
        if (pass.turns.length) {
          passes.push({ at: new Date().toISOString(), turns: redact(pass.turns) });
          writeFileSync(join(out, 'passes.json'), JSON.stringify(passes, null, 2));
        }
      },
      (error: unknown) => log(`desk queue error: ${String(error)}`),
    ),
  ),
);

// ---- the customer's phone ----------------------------------------------------------------------
const inbound: Inbound[] = kept?.inbound ?? [];
let nextPhone = kept?.nextPhone ?? 701;
const customers: string[] = kept?.customers ?? [];
const takePhone = () => {
  if (nextPhone > 999) throw new Error('synthetic phone range exhausted');
  return `+447700900${String(nextPhone++).padStart(3, '0')}`;
};
const newCustomer = () => {
  const phone = takePhone();
  customers.push(phone);
  saveChat();
  return phone;
};
/** The landlord and tenants of each household the page made: numbers that write, beside the customers'. */
const writers: BenchWriter[] = kept?.writers ?? [];
let households = kept?.households ?? 0;
const isWriter = (phone: string) => customers.includes(phone) || writers.some((w) => w.phone === phone);
async function newHousehold() {
  const { setup, writers: made } = benchHousehold(++households, takePhone);
  // A kept database's record holds no party ids, and a household needs the seeded handyman's.
  if (!('parties' in business)) throw new Error('a household is built on a freshly seeded database only');
  // The playground's database is its own and in memory, so a household is built on it as it stands.
  await buildHousehold(
    {
      db: database.db,
      admin: database.admin,
      business: business as SeededBusiness,
      payments: fakePayments,
      now: () => new Date(),
    },
    setup,
  );
  writers.push(...made);
  saveChat();
  return made;
}
if (!customers.length) newCustomer();
const hex = (n: number) => randomBytes(n).toString('hex');
async function customerSends(
  phone: string,
  body: string,
  attachment?: { bytes: Uint8Array; contentType: string },
) {
  return withTrace(trace, () =>
    span(
      'door',
      'customer inbound',
      async () => {
        const sid = `${attachment ? 'MM' : 'SM'}${hex(16)}`;
        const fields: Record<string, string> = {
          From: `whatsapp:${phone}`,
          To: `whatsapp:${business.businessPhone}`,
          Body: body,
          MessageSid: sid,
          AccountSid: TWILIO_ACCOUNT,
          NumMedia: attachment ? '1' : '0',
          ProfileName: 'Bench Customer',
          WaId: phone.slice(1),
        };
        const me = attachment ? `ME${hex(16)}` : null;
        if (attachment && me) {
          uploaded.set(me, attachment);
          fields.MediaUrl0 = `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_ACCOUNT}/Messages/${sid}/Media/${me}`;
          fields.MediaContentType0 = attachment.contentType;
        }
        const res = await twilioWebhook('messages', fields);
        inbound.push({
          id: sid,
          at: new Date().toISOString(),
          phone,
          body,
          ...(attachment ? { media: attachment.contentType, mediaUrl: `/__bench/media/${me}` } : {}),
          status: res.status,
        });
        saveChat();
        return { status: res.status, sid };
      },
      {
        input: { body, attachment: attachment?.contentType ?? null },
        metadata: { syntheticCustomer: phone },
      },
    ),
  );
}
function spend() {
  const reading = spendSince();
  return {
    spentPence: Math.round(guard!.spentPence * 100) / 100,
    capPence: CAP_GBP * 100,
    stopped: guard!.add(0).stop || !!accounting.failure,
    accountingFailure: accounting.failure,
    calls: reading?.total.calls ?? 0,
    guard: guardLines,
  };
}

const ALLOWED = { hosts: [new URL(ORIGIN).host], origins: [ORIGIN] };
const idle = new IdleWatch(() => {
  log('no request for 2 hours: stopping');
  void stop('idle');
});
if (PLAYGROUND) setInterval(() => idle.check(), 60_000).unref();
/** Requests still being answered: a stop waits for them before it touches the desk, the worker or the database. */
const inFlight = new Set<Promise<unknown>>();
const fetchBench = (request: Request): Promise<Response> => {
  const answer = handleBench(request);
  inFlight.add(answer);
  void answer.finally(() => inFlight.delete(answer));
  return answer;
};
const handleBench = async (request: Request): Promise<Response> => {
  if (countsAsActivity(request.method, new URL(request.url).pathname)) idle.touch();
  const url = new URL(request.url);
  const p = url.pathname;
  try {
    const refused = PLAYGROUND
      ? reachRefusal(
          {
            host: request.headers.get('host'),
            origin: request.headers.get('origin'),
            method: request.method,
            path: p,
          },
          ALLOWED,
        )
      : null;
    if (refused) return Response.json({ error: refused.error }, { status: refused.status });
    if (p === '/__bench/fixture' || p === '/__e2e/fixture')
      return Response.json({
        businessId: business.businessId,
        businessPhone: business.businessPhone,
        // The launcher is ready only when it hears its own launch id, never another process's answer.
        launch: process.env.BENCH_LAUNCH_ID ?? null,
      });
    if (p === '/__bench/journeys/export') {
      const journey = journeys.get(url.searchParams.get('id') ?? '');
      const inspection = journey?.paths[Number(url.searchParams.get('path') ?? 0)]?.inspection;
      if (!inspection) return new Response('journey not run', { status: 404 });
      const markdown = url.searchParams.get('format') === 'markdown';
      return new Response(markdown ? inspectionMarkdown(inspection) : JSON.stringify(inspection, null, 2), {
        headers: {
          'content-type': markdown ? 'text/markdown' : 'application/json',
          'content-disposition': `attachment; filename="${journey!.id}.${markdown ? 'md' : 'json'}"`,
        },
      });
    }
    if (p === '/__bench/journeys')
      return Response.json({
        scenarios: journeyScenarios()
          .filter((s) => !PLAYGROUND || s.id === JOURNEY_IDS[0])
          .map((s) => ({ id: s.id, title: 'title' in s ? s.title : s.id })),
        results: [...journeys.values()],
      });
    if (p === '/__bench/journeys/run' && request.method === 'POST') {
      if (journeyRunning)
        return Response.json({ error: 'a scripted journey is already running' }, { status: 409 });
      const { id } = (await request.json()) as { id: string };
      journeyRunning = true;
      try {
        if (PLAYGROUND && id !== JOURNEY_IDS[0])
          return Response.json({ error: 'only the first journey is in the playground' }, { status: 404 });
        // The playground opens no database process, so each path plays on an in-memory one.
        const result = await playScriptedJourney(id, PLAYGROUND ? () => createTestDatabase() : undefined);
        journeys.set(id, result);
        writeFileSync(join(out, 'journeys.json'), JSON.stringify([...journeys.values()], null, 2));
        return Response.json({
          ...result,
          paths: result.paths.map((path) => ({
            ...path,
            timeline: path.inspection ? inspectionTimeline(path.inspection) : [],
          })),
        });
      } finally {
        journeyRunning = false;
      }
    }
    if (p === '/__bench/cases')
      return await casesRoute(request, {
        casesDir: CASES_DIR,
        origin: ORIGIN,
        stateOf: (id) => fixStateOf(process.cwd(), id),
        onSave: (id, file) => runOnSave(process.env.BENCH_ON_SAVE_COMMAND, id, file),
        hasMedia: (phone) => inbound.some((m) => m.phone === phone && m.media),
        sourceOf: async (source) => {
          if ('journey' in source) {
            const path = journeys.get(source.journey)?.paths[source.path];
            return path?.inspection
              ? { inspection: path.inspection, played: path.turns.map((t) => t.n) }
              : undefined;
          }
          if (!isWriter(source.phone)) return undefined;
          const inspection = inspections.get(source.phone);
          if (!inspection) return undefined;
          await captureInspection(inspection, database.db, business.businessId, trace);
          return { inspection };
        },
      });
    if (p === '/__bench/state' || p === '/__bench/export') {
      // A page left open across a restart asks for a customer this database does not have: give it the latest.
      const asked = url.searchParams.get('phone');
      const phone = asked && isWriter(asked) ? asked : customers.at(-1)!;
      const toHandyman = outbound.filter(
        (m) => m.to === `whatsapp:${HANDYMAN_PHONE}` || m.to === HANDYMAN_PHONE,
      );
      const inspection = inspections.get(phone) ?? emptyInspection(phone);
      await captureInspection(inspection, database.db, business.businessId, trace);
      inspections.set(phone, inspection);
      saveChat();
      if (p === '/__bench/export') {
        const markdown = url.searchParams.get('format') === 'markdown';
        return new Response(markdown ? inspectionMarkdown(inspection) : JSON.stringify(inspection, null, 2), {
          headers: {
            'content-type': markdown ? 'text/markdown' : 'application/json',
            'content-disposition': `attachment; filename="journey-${phone.slice(1)}.${markdown ? 'md' : 'json'}"`,
          },
        });
      }
      return Response.json({
        businessPhone: business.businessPhone,
        customers,
        parties: partiesOf(customers, writers, outbound),
        phone,
        messages: threadOf(phone, inbound, outbound),
        handyman: { phone: HANDYMAN_PHONE, messages: toHandyman },
        otherOutbound: outbound.filter(
          (m) =>
            ![...customers, ...writers.map((w) => w.phone)].some((c) => m.to.endsWith(c)) &&
            !toHandyman.includes(m),
        ),
        calls: voice.placed,
        spend: spend(),
        // Report the enabled bench media routes so the chat can explain attachment support.
        media: { describing: DESCRIBING, transcribing: DEEPGRAM_LOADED },
        trace: inspection.spans,
        inspection,
        timeline: inspectionTimeline(inspection),
        mode: SCRIPTED ? 'scripted' : 'live',
        playground: PLAYGROUND
          ? {
              commit: COMMIT,
              modified: process.env.BENCH_MODIFIED === '1',
              ref: process.env.BENCH_REF ?? null,
            }
          : null,
      });
    }
    if (p === '/__bench/new-customer' && request.method === 'POST')
      return Response.json({ phone: newCustomer() });
    if (p === '/__bench/new-household' && request.method === 'POST')
      return Response.json({ writers: await newHousehold() });
    // What the customer attached, back to the chat page so it can show the photo or play the note.
    const upload = /^\/__bench\/media\/(ME[0-9a-f]{32})$/.exec(p);
    if (upload) {
      const file = uploaded.get(upload[1]!);
      return file
        ? new Response(file.bytes, { headers: { 'content-type': file.contentType } })
        : new Response('not found', { status: 404 });
    }
    if (p === '/__bench/send' && request.method === 'POST') {
      if (SCRIPTED)
        return Response.json(
          { error: 'Select Run golden journey; free chat requires live mode' },
          { status: 409 },
        );
      const input = (await request.json()) as {
        phone: string;
        body: string;
        media?: { base64: string; contentType: string };
      };
      if (!isWriter(input.phone)) return Response.json({ error: 'unknown bench customer' }, { status: 400 });
      const attachment = input.media
        ? {
            bytes: new Uint8Array(Buffer.from(input.media.base64, 'base64')),
            contentType: input.media.contentType,
          }
        : undefined;
      return Response.json(await customerSends(input.phone, input.body ?? '', attachment));
    }
    const pay = /^\/__bench\/pay\/(fake_pay_\d+)$/.exec(p);
    if (pay) {
      const reference = pay[1]!;
      if (request.method === 'GET')
        return new Response(
          '<meta name="viewport" content="width=device-width, initial-scale=1"><h3>Local fake card payment</h3><p>No real payment. Stands in for Stripe test card 4242.</p><form method="post"><button>Pay with fake provider</button></form>',
          { headers: { 'content-type': 'text/html' } },
        );
      // Settling is a change: only the page's own POST, which the Origin rule has checked, may make it.
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      fakePayments.settlePayment(reference, new Date());
      const webhook = fakePayments.webhookFor(reference, PAYMENT_SECRET, new Date());
      const response = await app.fetch(
        new Request(`${ORIGIN}/webhooks/payments/${business.businessId}`, {
          method: 'POST',
          headers: { [PAYMENT_SIGNATURE_HEADER]: webhook.signature },
          body: webhook.rawBody,
        }),
      );
      if (!response.ok) return response;
      return Response.redirect(`${ORIGIN}${returns.get(reference) ?? '/'}`, 303);
    }
    // The playground has no page server of its own: this process serves the page the launcher built.
    if (PLAYGROUND && WEB_DIR && request.method === 'GET') {
      const page = builtPage(WEB_DIR, p);
      if (page) return page;
    }
    return await app.fetch(request);
  } catch (error) {
    log(`bench route ${p} failed: ${String(error)}`);
    return Response.json({ error: String(error) }, { status: 500 });
  }
};
const server = early ? early.serveWith(fetchBench) : serve({ hostname: HOST, port: PORT, fetch: fetchBench });
/** Responses begun and not yet finished writing, per connection: a connection with none is idle. */
const pendingResponses = new Map<Socket, number>();
if (PLAYGROUND) {
  const listening = server as HttpServer;
  listening.on('connection', (socket) => {
    pendingResponses.set(socket, 0);
    socket.once('close', () => pendingResponses.delete(socket));
  });
  listening.on('request', (req, res) => {
    const socket = req.socket;
    pendingResponses.set(socket, (pendingResponses.get(socket) ?? 0) + 1);
    res.once('close', () => {
      if (pendingResponses.has(socket)) pendingResponses.set(socket, pendingResponses.get(socket)! - 1);
    });
  });
}
log(`bench API on http://${HOST}:${PORT}, public origin ${ORIGIN}, evidence ${out}`);

/** How long a stop lets admitted requests finish before it ends a connection that has not. */
const STOP_GRACE_MS = Number(process.env.BENCH_STOP_GRACE_MS ?? 300_000);
const closeServer = (() => {
  let closing: Promise<void> | undefined;
  return () =>
    (closing ??= (async () => {
      const closed = new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      if (!PLAYGROUND) return closed;
      const http = server as HttpServer;
      // Admitted requests are answered first; only a connection still open after the grace (a body that
      // never arrives) is ended, so a stop is never held by one and never cuts off an answer.
      // Node's own idle test counts a connection idle once its request is parsed, before the answer is
      // written, and cut a journey's answer in half; idle here means no response begun and unfinished.
      const sweep = setInterval(() => {
        for (const [socket, pending] of pendingResponses) if (!pending) socket.destroy();
      }, 50);
      const cut = setTimeout(() => http.closeAllConnections(), STOP_GRACE_MS);
      await closed.finally(() => {
        clearInterval(sweep);
        clearTimeout(cut);
      });
      // A client that left mid-request leaves its handler running: it too settles before anything stops.
      while (inFlight.size) await Promise.allSettled([...inFlight]);
    })());
})();
/** In the playground a component stops only after the last request has been answered. */
const afterRequests = async (stopIt: () => Promise<unknown>) => {
  if (PLAYGROUND) await closeServer().catch(() => undefined);
  await stopIt();
};
const stop = async (signal: string) => {
  if (accounting.stopping) return log(`${signal} ignored: the stop is already running`);
  await drainBench(
    accounting,
    [
      () => closeServer(),
      () => afterRequests(() => desk.stop()),
      () => afterRequests(() => worker.stop()),
      () => stallWatch.stop(),
    ],
    () => guard!.finish('stopped'),
  );
  log(`stopped on ${signal}`);
  saveChat(true);
  await database.close();
  process.exit(process.exitCode ?? 0);
};
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void stop(signal);
  });
}
