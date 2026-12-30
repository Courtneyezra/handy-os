/**
 * Local messaging bench (scratch, never deployed). The real API (channel webhooks, desk, quote page)
 * and the real worker (case router, lead agent, quote agent, guards, outbound gate) on one private
 * embedded PostgreSQL, seeded with the dev seed plus the staging demo parties. Only the external
 * providers are fakes: Twilio send/media, Stripe, Resend, object storage, voice. Every model call is
 * booked through beginGuard (session cap £5).
 */
import { randomUUID, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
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
import { systemActor, type ProductionConfig } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { ensureConversation } from '@handy-os/comms';
import { partyArrivedFrom } from '@handy-os/identity';
import { realPostgres, seedTestBusinesses } from '@handy-os/db/testing';
import { TraceCollector, span, withTrace, type TraceSpan } from '@handy-os/telemetry';
import {
  captureInspection,
  emptyInspection,
  inspectionMarkdown,
  inspectionTimeline,
  type JourneyInspection,
} from '../conversations/inspection';
import {
  benchClient,
  guardedDescribe,
  guardedTranscribe,
  oneAtATime,
  type BenchAccounting,
} from './model-client';
import { drainBench, startBenchDatabase } from './shutdown';
import { tracedDeskPass, tracedQueue } from './traced-queue';
import { journeyScenarios, playScriptedJourney } from './journeys';
import type { ScenarioResult } from '../conversations/run';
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
import { loadEvalCredentials, redact } from '../v1/eval-evidence';
import {
  IdleWatch,
  builtPage,
  checkBind,
  countsAsActivity,
  refusalReason,
  syntheticPhone,
  withMonthlyCap,
} from './playground';
import { rollingSpendPence, spendDir } from '@handy-os/evals';

const { values: options } = parseArgs({
  options: {
    scripted: { type: 'boolean', default: false },
    credentials: { type: 'string' },
    'max-day-gbp': { type: 'string' },
    'max-run-gbp': { type: 'string' },
  },
});
const SCRIPTED = options.scripted;
const PLAYGROUND = process.env.BENCH_PLAYGROUND === '1';
/** The playground may bind only loopback or its verified Tailscale address; the ordinary bench is as it was. */
const HOST = process.env.BENCH_HOST ?? '127.0.0.1';
if (PLAYGROUND) checkBind(HOST);
/** The playground's model key arrives in the environment; its commit is the one checked out. */
const COMMIT = process.env.BENCH_COMMIT ?? null;
/** The page the launcher built, served from this process. */
const WEB_DIR = process.env.BENCH_WEB_DIR ?? null;
const MONTH_CAP_PENCE = Math.round(Number(process.env.BENCH_MONTH_CAP_GBP ?? 'Infinity') * 100);
const PORT = Number(process.env.BENCH_API_PORT ?? 4395);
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
// The playground never takes the direct-provider route: it has the staging gateway key or it fails.
const DIRECT = !PLAYGROUND && process.env.HANDY_MODELS_DIRECT === '1';
if (!SCRIPTED && DIRECT) {
  loadEvalCredentials(process.env.BENCH_CREDENTIALS ?? '.env.anthropic', ['ANTHROPIC_API_KEY']);
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('no model key loaded');
  // Optional, as production's GEMINI_API_KEY: direct mode describes photos and videos with Gemini.
  const gemini = process.env.BENCH_GEMINI_CREDENTIALS ?? '.env.gemini';
  if (existsSync(gemini)) loadEvalCredentials(gemini, ['GEMINI_API_KEY']);
} else if (PLAYGROUND && !SCRIPTED) {
  if (!process.env.OPENROUTER_API_KEY?.trim())
    throw new Error('the playground needs the staging gateway key');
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
if (!SCRIPTED && !PLAYGROUND && existsSync(DEEPGRAM_CREDENTIALS))
  loadEvalCredentials(DEEPGRAM_CREDENTIALS, ['DEEPGRAM_API_KEY']);
const DEEPGRAM_LOADED = !SCRIPTED && !PLAYGROUND && !!process.env.DEEPGRAM_API_KEY?.trim();
log(
  `voice-note transcription: ${DEEPGRAM_LOADED ? 'on (Deepgram key loaded)' : 'off (no Deepgram key: voice notes get the type-it-out reply)'}`,
);

// ---- spend: every provider call is booked before the next can start --------------------------
enableSpendMeter();
const guardLines: string[] = [];
// A zero or used-up budget still starts the page: model calls are refused with the reason instead.
const floorGbp = (n: number) => (PLAYGROUND ? Math.max(0.01, n) : n);
const realGuard = beginGuard({
  runId,
  kind: 'local-messaging-bench',
  projectedPence: SCRIPTED || PLAYGROUND ? 0 : Math.min(300, CAP_GBP * 100),
  ...(SCRIPTED ? { dir: join(out, 'spend') } : {}),
  flags: {
    ...noSpendFlags(),
    ...(PLAYGROUND ? { allowParallel: true } : {}),
    maxRunGbp: floorGbp(CAP_GBP),
    ...((options['max-day-gbp'] ?? process.env.BENCH_MAX_DAY_GBP)
      ? { maxDayGbp: floorGbp(Number(options['max-day-gbp'] ?? process.env.BENCH_MAX_DAY_GBP)) }
      : {}),
  },
  log: (line) => {
    guardLines.push(line);
    log(line);
  },
});
if (!realGuard && !PLAYGROUND) throw new Error(`spend guard refused: ${guardLines.join(' | ')}`);
const refusedAtStart =
  guardLines.find((line) => line.startsWith('REFUSED')) ?? 'the spend guard refused this run';
const guard = (realGuard ?? {
  spentPence: 0,
  add: () => ({ spentPence: 0, dayPence: 0, stop: refusedAtStart }),
  finish: () => undefined,
}) as NonNullable<typeof realGuard>;
/** One provider call at a time, so parallel calls cannot each pass a cap the others are about to use up. */
const gate = PLAYGROUND ? oneAtATime() : undefined;
/**
 * The one admission seam for provider calls. The playground holds each call's worst-case cost against
 * the run, day and monthly caps before it is made; the ordinary bench is the guard as it was.
 */
const capped = PLAYGROUND
  ? withMonthlyCap(
      guard,
      () => rollingSpendPence(spendDir(), new Date(), 30 * 24 * 60 * 60 * 1000),
      MONTH_CAP_PENCE,
      realGuard?.caps ?? { runPence: 0, dayPence: 0 },
    )
  : guard;
const calls: unknown[] = [];
const accounting: BenchAccounting = { failure: null, stopping: false };
/** Why the newest turn was refused for spend, kept so the page can say so from its state poll. */
let lastRefusal: { at: string; reason: string } | null = null;
const noteRefusal = (reason: string) => {
  lastRefusal = { at: new Date().toISOString(), reason };
};
const keep = (value: unknown) => {
  const reason = refusalReason((value as { error?: unknown } | null)?.error);
  if (reason) noteRefusal(reason);
  calls.push({ at: new Date().toISOString(), ...(redact(value) as object) });
  writeFileSync(join(out, 'calls.json'), JSON.stringify(calls, null, 2));
};
const client: ModelClient = SCRIPTED
  ? {
      structured: async () => {
        throw new Error('Use a scripted golden journey in this mode');
      },
    }
  : benchClient(modelLayer(), capped, keep, accounting, gate);

// ---- database and seed -------------------------------------------------------------------------
// With BENCH_PERSIST=1 the cluster, the files and the chat page's record outlive the process
// (./persist.ts), and a restart against a kept database re-seeds nothing.
type Saved = {
  business: { businessId: string; slug: string; businessPhone: string };
  customers: string[];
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
      nextPhone,
      inbound,
      outbound,
      traces: trace.since(),
      inspections: [...inspections],
    }),
    now,
  );
}
const database = await startBenchDatabase(async () =>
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
  phones: [HANDYMAN_PHONE, ...Array.from({ length: 299 }, (_, i) => syntheticPhone(701 + i))],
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
        capped,
        keep,
        accounting,
        gate,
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
        capped,
        keep,
        accounting,
        gate,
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
/** A new invented customer: their contact and conversation are written through the intake path, into the database already running. */
const newCustomer = async () => {
  const phone = syntheticPhone(nextPhone);
  const by = systemActor('bench');
  await withBusiness(database.db, context, async (scope) => {
    const from = await partyArrivedFrom(scope, {
      address: { kind: 'phone_e164', value: phone },
      channel: 'whatsapp',
      createdFrom: 'whatsapp',
      displayName: 'Bench Customer',
      by,
    });
    await ensureConversation(scope, from.partyId, by);
  });
  nextPhone++;
  customers.push(phone);
  saveChat();
  return phone;
};
if (!customers.length) await newCustomer();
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
/** Why a new turn is refused for spend: any cap on the admission seam, or a failed accounting. */
function refusal(): string | null {
  if (SCRIPTED || !PLAYGROUND) return null;
  return capped.add(0).stop ?? accounting.failure;
}
function spend() {
  const reading = spendSince();
  return {
    spentPence: Math.round(guard!.spentPence * 100) / 100,
    capPence: CAP_GBP * 100,
    stopped: !!capped.add(0).stop || !!accounting.failure,
    refusal: refusal(),
    accountingFailure: accounting.failure,
    calls: reading?.total.calls ?? 0,
    guard: guardLines,
  };
}

const ALLOWED_ORIGINS = [
  ORIGIN,
  ...(process.env.BENCH_ALLOWED_HOST
    ? [`http://${process.env.BENCH_ALLOWED_HOST}:${process.env.BENCH_WEB_PORT ?? 4396}`]
    : []),
];
const idle = new IdleWatch(() => {
  log('no request for 2 hours: stopping');
  void stop('idle');
});
if (PLAYGROUND) setInterval(() => idle.check(), 60_000).unref();
const server = serve({
  hostname: HOST,
  port: PORT,
  fetch: async (request) => {
    if (countsAsActivity(request.method, new URL(request.url).pathname)) idle.touch();
    const url = new URL(request.url);
    const p = url.pathname;
    try {
      if (
        PLAYGROUND &&
        p.startsWith('/__bench/') &&
        request.method !== 'GET' &&
        !ALLOWED_ORIGINS.includes(request.headers.get('origin') ?? '')
      )
        return Response.json({ error: 'this page is not the playground' }, { status: 403 });
      if (p === '/__bench/fixture' || p === '/__e2e/fixture')
        return Response.json({ businessId: business.businessId, businessPhone: business.businessPhone });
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
          scenarios: journeyScenarios().map((s) => ({ id: s.id, title: 'title' in s ? s.title : s.id })),
          results: [...journeys.values()],
        });
      if (p === '/__bench/journeys/run' && request.method === 'POST') {
        if (journeyRunning)
          return Response.json({ error: 'a scripted journey is already running' }, { status: 409 });
        const { id } = (await request.json()) as { id: string };
        journeyRunning = true;
        try {
          const result = await playScriptedJourney(id);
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
      if (p === '/__bench/state' || p === '/__bench/export') {
        // A page left open across a restart asks for a customer this database does not have: give it the latest.
        const asked = url.searchParams.get('phone');
        const phone = asked && customers.includes(asked) ? asked : customers.at(-1)!;
        const wa = `whatsapp:${phone}`;
        const toHandyman = outbound.filter(
          (m) => m.to === `whatsapp:${HANDYMAN_PHONE}` || m.to === HANDYMAN_PHONE,
        );
        const inspection = inspections.get(phone) ?? emptyInspection(phone);
        await captureInspection(inspection, database.db, business.businessId, trace);
        inspections.set(phone, inspection);
        saveChat();
        if (p === '/__bench/export') {
          const markdown = url.searchParams.get('format') === 'markdown';
          return new Response(
            markdown ? inspectionMarkdown(inspection) : JSON.stringify(inspection, null, 2),
            {
              headers: {
                'content-type': markdown ? 'text/markdown' : 'application/json',
                'content-disposition': `attachment; filename="journey-${phone.slice(1)}.${markdown ? 'md' : 'json'}"`,
              },
            },
          );
        }
        return Response.json({
          businessPhone: business.businessPhone,
          customers,
          phone,
          messages: [
            ...inbound.filter((m) => m.phone === phone).map((m) => ({ ...m, from: 'customer' })),
            ...outbound.filter((m) => m.to === wa || m.to === phone).map((m) => ({ ...m, from: 'handy' })),
          ].sort((a, b) => a.at.localeCompare(b.at)),
          handyman: { phone: HANDYMAN_PHONE, messages: toHandyman },
          otherOutbound: outbound.filter(
            (m) => !customers.some((c) => m.to.endsWith(c)) && !toHandyman.includes(m),
          ),
          calls: voice.placed,
          spend: spend(),
          // Report the enabled bench media routes so the chat can explain attachment support.
          media: { describing: DESCRIBING, transcribing: DEEPGRAM_LOADED },
          trace: inspection.spans,
          inspection,
          timeline: inspectionTimeline(inspection),
          lastRefusal,
          mode: SCRIPTED ? 'scripted' : 'live',
          playground: PLAYGROUND
            ? {
                commit: COMMIT,
                ref: process.env.BENCH_REF ?? null,
                secureUrl: process.env.BENCH_HTTPS_ORIGIN ?? null,
              }
            : null,
        });
      }
      if (p === '/__bench/new-customer' && request.method === 'POST') {
        try {
          return Response.json({ phone: await newCustomer() });
        } catch (error) {
          return Response.json(
            { error: String(error instanceof Error ? error.message : error) },
            { status: 409 },
          );
        }
      }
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
        const refused = refusal();
        if (refused) {
          noteRefusal(refused);
          return Response.json({ error: `No new turns: ${refused}` }, { status: 429 });
        }
        const input = (await request.json()) as {
          phone: string;
          body: string;
          media?: { base64: string; contentType: string };
        };
        if (!customers.includes(input.phone))
          return Response.json({ error: 'unknown bench customer' }, { status: 400 });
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
  },
});
log(`bench API on http://${HOST}:${PORT}, public origin ${ORIGIN}, evidence ${out}`);

const stop = async (signal: string) => {
  if (accounting.stopping) return;
  await drainBench(
    accounting,
    [
      () =>
        new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
      () => desk.stop(),
      () => worker.stop(),
      () => stallWatch.stop(),
    ],
    () => guard!.finish('stopped'),
  );
  log(`stopped on ${signal}`);
  saveChat(true);
  await database.close();
  process.exit(0);
};
process.on('SIGTERM', () => void stop('SIGTERM'));
process.on('SIGINT', () => void stop('SIGINT'));
