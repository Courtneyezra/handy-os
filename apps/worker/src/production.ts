/**
 * The production worker: the same boot check as the API, the queue, one business's desk, and its
 * hourly retention pass, which removes nothing until the business switches retention on.
 * Stripe collects cards and refunds. The weekly payout run goes through the bank named by
 * `BANK_PAYOUT_PROVIDER`; with none named it runs and pays nothing, and Ben records transfers by
 * hand. Every model call goes through the model gateway (OpenRouter) unless the environment opts
 * out with `HANDY_MODELS_DIRECT=1`.
 * The durable workflow runtime starts here; telemetry is preloaded and flushed on shutdown.
 */
import {
  communicationThreshold,
  createMediaDescriber,
  gatewayCredits,
  MODEL_SETTINGS,
  modelGrowthDrafter,
  modelLayer,
  prewarmModelCache,
  tracedRecording,
  transcribeRoute,
  quoteMessageComposer,
  voiceNotesThroughTheLayer,
} from '@handy-os/agents';
import {
  alarmLowCredit,
  alarmServiceBalances,
  readDeepgramBalance,
  readTwilioBalance,
  createResendProvider,
  createTwilioProvider,
  createTwilioRecordingProvider,
  createTwilioCustomerMediaProvider,
  createResendCustomerMediaProvider,
  createCustomerMediaProvider,
  createTwilioVoiceProvider,
  createPushoverProvider,
  createDeepgramCallTranscriber,
  createDeepgramVoiceNoteTranscriber,
  DEEPGRAM_MODEL,
  readCallRecording,
  scheduleWaitingNotices,
  stagingPhoneAllowed,
  stagingProviders,
  stagingVoice,
  type BridgeDeps,
  sendTenantWelcomes,
  closeCallCards,
  importStoredEmails,
} from '@handy-os/comms';
import { sweepRetention } from '@handy-os/compliance';
import {
  closeRetiredCards,
  returnRetiredOfferThreads,
  configuredVroom,
  queueExpiringPapers,
  watchGasCards,
  sweepSupplierOrders,
  heldPlaceIds,
  repackHeldPlace,
  imageForReading,
  videoForReading,
  watchStuckWork,
  WATCH_INTERVAL_MS,
  watchUnsentQuotes,
  searchConsoleFromEnv,
  mapsRankFromEnv,
  tregFromEnv,
} from '@handy-os/orchestration';
import { raiseRingItems, screwfixApifyFromEnv } from '@handy-os/quoting';
import {
  loadProductionConfig,
  DIRECT_MEDIA_CONFIRMED_ENV,
  MODELS_DIRECT_ENV,
  reportFailure,
  type ProductionConfig,
} from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import { postcodeDirectory, useIntakePostcodeDirectory } from '@handy-os/desk';
import { migrationsFolder, openDatabase, openSystemPool } from '@handy-os/db/production';
import { closeUnraisedHandoffs } from '@handy-os/desk';
import { shutdownTelemetry } from '@handy-os/telemetry/node';
import {
  bankPayoutProviderFromEnv,
  createStripePaymentProvider,
  createUnavailablePaymentProvider,
  s3ObjectStore,
  documentStoreFromObjectStore,
  runLandlordPlanClock,
} from '@handy-os/money';
import { scheduleBookingReminders, scheduleWeekNudges } from '@handy-os/scheduling';
import { registerCaseLifecycle } from './dbos/case-lifecycle';
import { registerLeadNudges, type LeadNudges } from './dbos/lead-nudges';
import { leadNudgeDue, leadScopedTurn } from './lead-agent';
import { configureDbos, handOverDbos, launchDbos, shutdownDbos } from './dbos/runtime';
import { startHealthServer } from './health';
import { untilMigrated } from './migrated';
import { deadQueueHandlers, queueHandlers, type HandlerDependencies } from './handlers';
import { createWorker, type DeadJob } from './queue';
import { JOB_OWNER_SWEEP_INTERVAL_MS, sweepOwnersThenCommitments } from './job-owners';
import { LOST_RETRY_SWEEP_INTERVAL_MS, sweepLostRetries } from './lost-retries';
import { AFTERCARE_INTERVAL_MS, runAftercare } from './aftercare';
import { OUTREACH_INTERVAL_MS, runOutreach } from './outreach';
import { TEAM_INTERVAL_MS, runTeam } from './team';
import { startDeskLoop } from './desk-loop';
import { runHomeVisitClock } from './home-visit-clock';
import { scheduleWeeklyPayoutRun } from './payout-run';
import { startAgreedPayBackfill } from './agreed-pay-backfill';
import { scheduleMeasuringAgent } from './measuring-agent-run';
import { scheduleDeskScore } from './desk-score-run';
import { scheduleMaterialsImport } from './materials-import';
import { deskFor, workDeskQueue, PRODUCTION_DESK_FLAGS, type DeskWorkerDeps } from './desk-worker';
import { STALL_WATCH_INTERVAL_MS, watchCustomerWaiting } from './customer-waiting';

const RETENTION_INTERVAL_MS = 60 * 60 * 1000;
const UNSENT_QUOTE_WATCH_INTERVAL_MS = 60_000;
const TENANT_WELCOME_INTERVAL_MS = 60_000;
const CREDIT_WATCH_INTERVAL_MS = 5 * 60_000;
const HOME_VISIT_INTERVAL_MS = 60_000;
const HOME_PAPER_INTERVAL_MS = 6 * 60 * 60_000;
const SUPPLIER_ORDER_INTERVAL_MS = 5 * 60_000;
/** Hourly, acting only in the small hours of London time (`repackHeldPlace`). */
const REPACK_INTERVAL_MS = 60 * 60_000;
const REPACK_HOUR_LONDON = 3;
const LANDLORD_PLAN_INTERVAL_MS = 5 * 60_000;
const STRICT_HANDOFFS_INTERVAL_MS = 15 * 60_000;

const INDEXING_JOB = 'growth.page_indexing' as const;
/** Aborted first thing on shutdown, so a running indexing check never holds the stop. */
const shutdown = new AbortController();

/**
 * The public website the indexing check reads: `WEBSITE_ADDRESS` is a bare host, and the worker must be given
 * it (the app's own `SITE_ADDRESS` is not the website). Without it the check is off.
 */
function websiteOrigin(host: string | undefined, fetchImpl: typeof fetch | undefined) {
  const bare = host?.trim();
  if (!bare || /[/\s:]/.test(bare)) return null;
  return { origin: `https://${bare}`, ...(fetchImpl ? { fetchImpl } : {}) };
}

/** The hosts of the business's own website, for the rivals the ad scan looks up: the bare `WEBSITE_ADDRESS`, with and without `www.`. */
const websiteHosts = (host: string | undefined): string[] => {
  const bare = websiteOrigin(host, undefined)
    ?.origin.replace('https://', '')
    .replace(/^www\./, '');
  return bare ? [bare] : [];
};

/** The worker's providers, the call bridge Ben is rung through, and the queue's handlers, all on the same providers. */
export function workerComposition(
  db: Database,
  config: ProductionConfig,
  fetchImpl?: typeof fetch,
  env: NodeJS.ProcessEnv = process.env,
  leadNudges?: () => LeadNudges | undefined,
  scopedCase?: HandlerDependencies['scopedCase'],
) {
  const fetched = fetchImpl ? { fetch: fetchImpl } : {};
  const payouts = bankPayoutProviderFromEnv(env);
  const screwfix = screwfixApifyFromEnv(env, fetchImpl);
  // Staging counts nothing and reads nothing from the live website's Search Console, key or no key.
  const searchConsole = config.stagingAllowlist ? null : searchConsoleFromEnv(env, fetchImpl);
  const mapsRank = config.stagingAllowlist ? null : mapsRankFromEnv(env, fetchImpl);
  // Only the worker sends to treg, never on staging, and only once GROWTH_AD_SCAN=on is set on the production
  // worker: the caller ships off until the conditions at HAO-2206's stop are met.
  const treg = config.stagingAllowlist || env.GROWTH_AD_SCAN !== 'on' ? null : tregFromEnv(env, fetchImpl);
  const twilio = { accountSid: config.twilioAccountSid, authToken: config.twilioAuthToken, ...fetched };
  const messaging = createTwilioProvider({
    ...twilio,
    statusCallbackUrl: `${config.publicBaseUrl}/webhooks/twilio/${config.businessId}/message-status`,
  });
  const email = createResendProvider({ apiKey: config.resendApiKey, ...fetched });
  const allow = config.stagingAllowlist;
  const providers = allow ? stagingProviders({ messaging, email }, allow) : { messaging, email };
  const voice = createTwilioVoiceProvider(twilio);
  const payments =
    config.stripeSecretKey && config.stripeWebhookSecret
      ? createStripePaymentProvider({
          secretKey: config.stripeSecretKey,
          businessId: config.businessId,
          returnUrl: config.webBaseUrl,
          ...(config.stripePublishableKey ? { publishableKey: config.stripePublishableKey } : {}),
        })
      : createUnavailablePaymentProvider();
  // The office's call alerts, the balance watch's backup and the night visit's push to the office: sent only when the host has a Pushover application token.
  const push = config.pushoverAppToken
    ? createPushoverProvider({ appToken: config.pushoverAppToken, ...fetched })
    : null;
  const bridge: BridgeDeps = {
    publicBaseUrl: config.publicBaseUrl,
    voice: allow ? stagingVoice(voice, allow) : voice,
    providers,
    ...(allow ? { dialAllowed: stagingPhoneAllowed(allow) } : {}),
  };
  const objects = s3ObjectStore({ ...config.objectStorage, ...fetched });
  const documents = documentStoreFromObjectStore(objects);
  const media = {
    store: objects,
    provider: createCustomerMediaProvider({
      twilio: createTwilioCustomerMediaProvider(twilio),
      resend: createResendCustomerMediaProvider({ apiKey: config.resendApiKey, ...fetched }),
    }),
    onFailure: (about: {
      turnId: string;
      documentId: string;
      stage: string;
      status?: number;
      reason?: string;
    }) =>
      reportFailure({ about: 'customer media import', ...about }, new Error('customer media copy failed')),
  };
  const recordingTranscriber = createDeepgramCallTranscriber({
    apiKey: config.deepgramApiKey,
    ...fetched,
    readAudio: async ({ recordingDocumentId }) => {
      if (!recordingDocumentId) throw new Error('recording document missing');
      const audio = await readCallRecording(
        db,
        { businessId: config.businessId },
        recordingDocumentId,
        documents,
      );
      if (!audio) throw new Error('stored recording could not be read');
      return audio;
    },
  });
  const transcriber: typeof recordingTranscriber = {
    transcribe: (call) => tracedRecording(() => recordingTranscriber.transcribe(call), DEEPGRAM_MODEL),
  };
  // A customer's voice note, through the layer's transcribe route on the same Deepgram key (ruling 206).
  const voiceNotes = {
    provider: media.provider,
    transcribe: voiceNotesThroughTheLayer(
      modelLayer({
        transcribe: transcribeRoute(
          createDeepgramVoiceNoteTranscriber({ apiKey: config.deepgramApiKey, ...fetched }),
        ),
      }),
    ),
    onFailure: (about: { turnId: string; stage: string; status?: number; reason?: string }) =>
      reportFailure({ about: 'voice note transcription', ...about }, new Error('voice note not transcribed')),
  };
  const describe = createMediaDescriber({
    read: (path) => objects.get(path),
    shrinkVideo: videoForReading,
    shrinkImage: imageForReading,
    env: {
      OPENROUTER_API_KEY: config.openRouterApiKey,
      GEMINI_API_KEY: config.geminiApiKey,
      [MODELS_DIRECT_ENV]: env[MODELS_DIRECT_ENV],
      [DIRECT_MEDIA_CONFIRMED_ENV]: env[DIRECT_MEDIA_CONFIRMED_ENV],
      [MODEL_SETTINGS.media]: env[MODEL_SETTINGS.media],
    },
    ...fetched,
    onFailure: (about) =>
      reportFailure(
        { about: 'customer media description', ...about },
        new Error('customer media description unavailable'),
      ),
  });
  return {
    providers,
    push,
    bridge,
    media,
    voiceNotes,
    /** Where a retention pass deletes aged-out files from. */
    files: objects,
    scoping: {
      describe,
    },
    /** What the landlord plans' clock takes each month's fee through. */
    payments,
    handlers: queueHandlers({
      db,
      leadNudges,
      scopedCase,
      recordings: {
        store: documents,
        provider: createTwilioRecordingProvider(twilio),
        bridge: { ...bridge, transcriber },
      },
      providers,
      payments,
      payouts,
      comms: { providers },
      invoicePdf: { documents, publicBaseUrl: config.publicBaseUrl },
      webBaseUrl: config.webBaseUrl,
      completionEvidence: objects,
      bridge,
      push,
      quoteAgent: { client: modelLayer(), vroom: configuredVroom() },
      describeMedia: describe,
      customerMedia: media,
      callSummaries: modelLayer(),
      quoteFollowUps: modelLayer(),
      growthDrafter: modelGrowthDrafter(modelLayer()),
      quoteMessage: quoteMessageComposer(modelLayer()),
      screwfix,
      searchConsole,
      mapsRank,
      treg,
      ownSites: websiteHosts(env.WEBSITE_ADDRESS),
      shutdown: shutdown.signal,
      website: websiteOrigin(env.WEBSITE_ADDRESS, fetchImpl),
    }),
    /** Whether the weekly Screwfix import is on: `APIFY_TOKEN` is set. */
    materialsImport: screwfix !== null,
  };
}

export async function startWorker(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const confidenceThreshold = communicationThreshold();
  const config = loadProductionConfig(env);
  const locatePostcode = postcodeDirectory(env.HANDY_POSTCODE_LOCATIONS);
  useIntakePostcodeDirectory(locatePostcode);
  const handle = openDatabase(config.databaseUrl);
  const system = openSystemPool(config.databaseUrl);
  const { providers, push, bridge, media, voiceNotes, files, scoping, payments, handlers, materialsImport } =
    workerComposition(
      handle.db,
      config,
      undefined,
      env,
      () => deskDeps.leadNudges,
      () => (context, caseFileId, releasedItemId) =>
        leadScopedTurn(handle.db, context, (assertCurrent) =>
          deskFor(handle.db, context, { ...deskDeps, assertCurrent }),
        )(caseFileId, releasedItemId),
    );
  let started = false;
  const server = startHealthServer({
    port: config.workerPort,
    db: handle.db,
    started: () => started,
  });
  // Nothing below reads the database before it has this build's migrations. Until then the worker
  // answers not ready, so Railway keeps the previous worker running (./migrated.ts).
  await untilMigrated(handle.db, migrationsFolder(env));
  // DBOS Transact (decisions 2 and 4): the `dbos` schema in the same Postgres, the in-flight cases
  // of this version resumed before the queue is worked.
  configureDbos({ pool: system });
  registerCaseLifecycle({ db: handle.db });
  // The lead agent's nudges (WP3): a nudge that falls due runs the desk's nudge turn.
  const context = { businessId: config.businessId };
  const deskDeps: DeskWorkerDeps = {
    providers,
    locatePostcode,
    media,
    voiceNotes,
    desk: { scoping, communicationThreshold: confidenceThreshold },
    publicBaseUrl: config.webBaseUrl,
    bridge,
    typingIndicator: env.HANDY_TYPING_INDICATOR?.trim().toLowerCase() !== 'off',
    typingFailed: (line) => reportFailure({ about: 'typing indicator' }, new Error(line)),
    ...PRODUCTION_DESK_FLAGS,
    onError: (error, { turnId, attempts, gaveUp }) =>
      reportFailure({ about: 'desk turn', turnId, attempts, gaveUp }, error),
  };
  deskDeps.leadNudges = registerLeadNudges({
    due: leadNudgeDue(handle.db, context, () => deskFor(handle.db, context, deskDeps)),
  });
  await launchDbos();
  const workerOptions = {
    db: handle.db,
    handlers,
    deadHandlers: deadQueueHandlers({ db: handle.db }),
    onError: (error: unknown) => reportFailure({ about: 'queue' }, error),
    onDead: (job: DeadJob) =>
      reportFailure(
        {
          about: 'job dead',
          jobId: job.id,
          businessId: job.businessId,
          type: job.type,
          attempts: job.attempts,
        },
        job.error,
      ),
  };
  // The indexing check asks Google about every page and can take minutes; its own worker keeps it from
  // ever standing in front of the other jobs.
  const worker = createWorker({ ...workerOptions, lane: { except: [INDEXING_JOB] } });
  const indexingWorker = createWorker({ ...workerOptions, lane: { only: [INDEXING_JOB] } });
  worker.start();
  indexingWorker.start();
  started = true;
  await scheduleWeeklyPayoutRun(handle.db, { businessId: config.businessId }, new Date());
  await scheduleMeasuringAgent(handle.db, { businessId: config.businessId }, new Date());
  startAgreedPayBackfill(handle.db, { businessId: config.businessId }, (error) =>
    reportFailure({ about: 'agreed pay backfill' }, error),
  );
  await scheduleDeskScore(handle.db, { businessId: config.businessId }, new Date());
  await scheduleBookingReminders(handle.db, { businessId: config.businessId }, new Date());
  await scheduleWeekNudges(handle.db, { businessId: config.businessId }, new Date());
  // Production only: staging keeps no real person's mail. Once per business, off the critical path;
  // a run cut short is reported and starts over on the next boot.
  if (!config.stagingAllowlist)
    void importStoredEmails(handle.db, context, {
      email: providers.email,
      store: media.store,
      pause: () => new Promise((resolve) => setTimeout(resolve, 300)),
      onFailure: (error) => reportFailure({ about: 'email log import' }, error),
    }).catch((error: unknown) => reportFailure({ about: 'email log import' }, error));
  if (materialsImport)
    await scheduleMaterialsImport(handle.db, { businessId: config.businessId }, new Date());
  // The prompt cache is warmed once per deploy (decision 8), off the critical path: a prompt that
  // fails to warm is reported and the desk runs anyway.
  if (config.prewarmPrompts)
    void prewarmModelCache(modelLayer()).then(
      (outcomes) => {
        for (const o of outcomes)
          if (o.error)
            reportFailure({ about: 'prompt cache pre-warm', prompt: o.name, model: o.model }, o.error);
      },
      (error: unknown) => reportFailure({ about: 'prompt cache pre-warm' }, error),
    );
  const desk = startDeskLoop((draining) =>
    workDeskQueue(handle.db, context, { ...deskDeps, draining }).then(
      () => undefined,
      (error: unknown) => reportFailure({ about: 'desk queue' }, error),
    ),
  );
  // Open cards the desk would no longer raise close into Activity.
  const strictHandoffs = startDeskLoop(
    () =>
      closeUnraisedHandoffs(handle.db, context, new Date()).then(
        () => undefined,
        (error: unknown) => reportFailure({ about: 'strict handoffs' }, error),
      ),
    STRICT_HANDOFFS_INTERVAL_MS,
  );
  // A new tenant's welcome, once its template is approved and configured.
  const tenantWelcomes = startDeskLoop(
    () =>
      sendTenantWelcomes(handle.db, context, { providers }).then(
        () => undefined,
        (error: unknown) => reportFailure({ about: 'tenant welcomes' }, error),
      ),
    TENANT_WELCOME_INTERVAL_MS,
  );
  // Landlords' home visits: planned, given their days and told of.
  const homeVisits = startDeskLoop(
    () =>
      runHomeVisitClock(handle.db, context, { providers }).then(
        () => undefined,
        (error: unknown) => reportFailure({ about: 'home visits' }, error),
      ),
    HOME_VISIT_INTERVAL_MS,
  );
  // Landlords' plans: each month raised and taken from the saved card, retries, leaving and reminders.
  const landlordPlans = startDeskLoop(
    () =>
      runLandlordPlanClock({ db: handle.db, context, provider: payments }, new Date()).then(
        () => undefined,
        (error: unknown) => reportFailure({ about: 'landlord plans' }, error),
      ),
    LANDLORD_PLAN_INTERVAL_MS,
  );
  // Landlords' papers: each plan home's paper that runs out within 60 days is queued for its reminder.
  const homePapers = startDeskLoop(
    () =>
      withBusiness(handle.db, context, (scope) => queueExpiringPapers(scope, new Date())).then(
        () => undefined,
        (error: unknown) => reportFailure({ about: 'home papers' }, error),
      ),
    HOME_PAPER_INTERVAL_MS,
  );
  // Gas Safe cards: renewal asks, run-out cards, and booked gas days a lapsed card leaves uncovered.
  const gasCards = startDeskLoop(
    () =>
      withBusiness(handle.db, context, (scope) => watchGasCards(scope, new Date())).then(
        () => undefined,
        (error: unknown) => reportFailure({ about: 'gas cards' }, error),
      ),
    HOME_PAPER_INTERVAL_MS,
  );
  // Each booked job's parts are listed by merchant once its lead has held it past his hand-back time,
  // and listed again when its agreed work, day or lead changes. Nothing is issued or bought.
  const supplierOrders = startDeskLoop(
    () =>
      withBusiness(handle.db, context, async (scope) => {
        const { failed } = await sweepSupplierOrders(scope, new Date());
        for (const { jobId, error } of failed) reportFailure({ about: 'supplier orders', jobId }, error);
      }).catch((error: unknown) => reportFailure({ about: 'supplier orders' }, error)),
    SUPPLIER_ORDER_INTERVAL_MS,
  );
  // The day packer's nightly pass: a held place no handyman has picked moves to a better-packed day.
  const repack = startDeskLoop(() => {
    const hour = Number(
      new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Europe/London' }).format(
        new Date(),
      ),
    );
    if (hour !== REPACK_HOUR_LONDON) return Promise.resolve();
    // One transaction per claim: a pass holding one job's diary locks never waits on the next job's lock.
    return withBusiness(handle.db, context, (scope) => heldPlaceIds(scope))
      .then(async (ids) => {
        for (const id of ids)
          await withBusiness(handle.db, context, (scope) => repackHeldPlace(scope, id, new Date()));
      })
      .then(
        () => undefined,
        (error: unknown) => reportFailure({ about: 'day packer repack' }, error),
      );
  }, REPACK_INTERVAL_MS);
  // Retention: hourly, and a no-op until the business switches `compliance.retention_enabled` on.
  const retention = startDeskLoop(
    () =>
      sweepRetention(handle.db, { businessId: config.businessId }, { files, now: new Date() }).then(
        () => undefined,
        (error: unknown) => reportFailure({ about: 'retention' }, error),
      ),
    RETENTION_INTERVAL_MS,
  );
  // The stall watch on its own clock: a desk pass that hangs cannot hide the turns it hangs on.
  const stallWatch = startDeskLoop(
    () =>
      watchCustomerWaiting(handle.db, context).then(
        () => undefined,
        (error: unknown) => reportFailure({ about: 'stall watch' }, error),
      ),
    STALL_WATCH_INTERVAL_MS,
  );
  // Ben's notice for a card that blocks a customer: each open one is put on the queue's clock.
  const waitingNotices = startDeskLoop(
    () =>
      withBusiness(handle.db, context, (scope) => scheduleWaitingNotices(scope, new Date())).then(
        () => undefined,
        (error: unknown) => reportFailure({ about: 'waiting notices' }, error),
      ),
    STALL_WATCH_INTERVAL_MS,
  );
  // Open call cards the rules would not raise are closed, and Activity lists them.
  const callCards = startDeskLoop(
    () =>
      closeCallCards(handle.db, context).then(
        () => undefined,
        (error: unknown) => reportFailure({ about: 'call cards' }, error),
      ),
    STALL_WATCH_INTERVAL_MS,
  );
  // Sends standing drafts, tells a customer who waits for a handyman or a day, and cards only a quote
  // nothing will move.
  const unsentQuotes = startDeskLoop(
    () =>
      watchUnsentQuotes(handle.db, context).then(
        () => undefined,
        (error: unknown) => reportFailure({ about: 'unsent quotes' }, error),
      ),
    UNSENT_QUOTE_WATCH_INTERVAL_MS,
  );
  // The watch skill: a quoted chat nobody took up closes after 30 days, and a card whose work is over clears.
  const stuckWork = startDeskLoop(
    (draining) =>
      watchStuckWork(handle.db, context, {
        draining,
        onError: (error) => reportFailure({ about: 'watch skill' }, error),
      }).then(
        () => undefined,
        (error: unknown) => reportFailure({ about: 'watch skill' }, error),
      ),
    WATCH_INTERVAL_MS,
  );
  // The aftercare skill: the check after a job, the ask for a review and the chase of a silent handyman.
  const aftercare = startDeskLoop(
    (draining) =>
      runAftercare(
        handle.db,
        context,
        { gate: { providers } },
        { draining, onError: (error) => reportFailure({ about: 'aftercare skill' }, error) },
      ).then(
        () => undefined,
        (error: unknown) => reportFailure({ about: 'aftercare skill' }, error),
      ),
    AFTERCARE_INTERVAL_MS,
  );
  // The outreach skill: past customers, partners and referred friends are messaged, and a ready prospect goes to a call.
  const outreach = startDeskLoop(
    (draining) =>
      runOutreach(
        handle.db,
        context,
        { gate: { providers } },
        { draining, onError: (error) => reportFailure({ about: 'outreach skill' }, error) },
      ).then(
        () => undefined,
        (error: unknown) => reportFailure({ about: 'outreach skill' }, error),
      ),
    OUTREACH_INTERVAL_MS,
  );
  // The team skill: each working handyman's paperwork status and quality score, and the fixed asks and feedback that follow.
  const team = startDeskLoop(
    (draining) =>
      runTeam(
        handle.db,
        context,
        { gate: { providers } },
        { draining, onError: (error) => reportFailure({ about: 'team skill' }, error) },
      ).then(
        () => undefined,
        (error: unknown) => reportFailure({ about: 'team skill' }, error),
      ),
    TEAM_INTERVAL_MS,
  );
  // The ring list's moments (a ring falling due, a ring left unrung) go on the record.
  const ringItems = startDeskLoop(
    () =>
      withBusiness(handle.db, context, (scope) => raiseRingItems(scope, new Date())).catch((error: unknown) =>
        reportFailure({ about: 'ring list' }, error),
      ),
    UNSENT_QUOTE_WATCH_INTERVAL_MS,
  );
  const retiredCards = startDeskLoop(
    () =>
      closeRetiredCards(handle.db, context).then(
        () => undefined,
        (error: unknown) => reportFailure({ about: 'retired cards' }, error),
      ),
    UNSENT_QUOTE_WATCH_INTERVAL_MS,
  );
  // A customer whose thread only a retired offer's handyman holds is the desk's again.
  const retiredOfferThreads = startDeskLoop(
    () =>
      returnRetiredOfferThreads(handle.db, context).then(
        () => undefined,
        (error: unknown) => reportFailure({ about: 'retired offer threads' }, error),
      ),
    UNSENT_QUOTE_WATCH_INTERVAL_MS,
  );
  // Retries an older worker discarded, or that ended with nobody told, go on Ben's queue. Repeated,
  // because during a deploy the older worker is still claiming after this one has started.
  const lostRetries = startDeskLoop(
    () =>
      sweepLostRetries(handle.db, context, {
        worker,
        onError: (error) => reportFailure({ about: 'lost retries' }, error),
      }).then(
        () => undefined,
        (error: unknown) => reportFailure({ about: 'lost retries' }, error),
      ),
    LOST_RETRY_SWEEP_INTERVAL_MS,
  );
  // Every live job's owner (its skill, or the seat holding it) is on the event record, and every card
  // that asks something of a person is a commitment held by that owner.
  const jobOwners = startDeskLoop(
    () =>
      sweepOwnersThenCommitments(handle.db, context, {
        onError: (error) => reportFailure({ about: 'job owners' }, error),
      }).then(
        () => undefined,
        (error: unknown) => reportFailure({ about: 'job owners' }, error),
      ),
    JOB_OWNER_SWEEP_INTERVAL_MS,
  );
  // Ruling 198's credit alarm. This covers the API's model calls too: it spends from the same key.
  // The Twilio and Deepgram balances are read on the same clock; each is independent of the others.
  const creditWatch = startDeskLoop(
    () =>
      Promise.all([
        gatewayCredits({ apiKey: config.openRouterApiKey })
          .then(({ remaining }) => alarmLowCredit(handle.db, context, remaining, { providers, push }))
          .catch((error: unknown) => reportFailure({ about: 'credit alarm' }, error)),
        alarmServiceBalances(handle.db, context, {
          providers,
          readers: {
            Twilio: () =>
              readTwilioBalance({ accountSid: config.twilioAccountSid, authToken: config.twilioAuthToken }),
            // The transcription key is not given billing rights: a second key, used only here.
            ...(config.deepgramBillingApiKey
              ? { Deepgram: () => readDeepgramBalance({ apiKey: config.deepgramBillingApiKey! }) }
              : {}),
          },
          push,
          onError: (service, error) => reportFailure({ about: 'credit alarm', service }, error),
        }),
      ]).then(() => undefined),
    CREDIT_WATCH_INTERVAL_MS,
  );
  const stop = () => {
    shutdown.abort();
    const deskStopped = desk.stop();
    const lostRetriesStopped = lostRetries.stop();
    const jobOwnersStopped = jobOwners.stop();
    const retentionStopped = retention.stop();
    const tenantWelcomesStopped = tenantWelcomes.stop();
    const homeVisitsStopped = homeVisits.stop();
    const landlordPlansStopped = landlordPlans.stop();
    const homePapersStopped = homePapers.stop();
    const gasCardsStopped = gasCards.stop();
    const supplierOrdersStopped = supplierOrders.stop();
    const repackStopped = repack.stop();
    const stallWatchStopped = stallWatch.stop();
    const waitingNoticesStopped = waitingNotices.stop();
    const callCardsStopped = callCards.stop();
    const unsentQuotesStopped = unsentQuotes.stop();
    const stuckWorkStopped = stuckWork.stop();
    const aftercareStopped = aftercare.stop();
    const outreachStopped = outreach.stop();
    const teamStopped = team.stop();
    const retiredCardsStopped = retiredCards.stop();
    const ringItemsStopped = ringItems.stop();
    const retiredOfferThreadsStopped = retiredOfferThreads.stop();
    const creditWatchStopped = creditWatch.stop();
    const strictHandoffsStopped = strictHandoffs.stop();
    server.close(() => {
      void Promise.all([
        worker.stop(),
        indexingWorker.stop(),
        deskStopped,
        retentionStopped,
        tenantWelcomesStopped,
        landlordPlansStopped,
        homePapersStopped,
        gasCardsStopped,
        supplierOrdersStopped,
        repackStopped,
        homeVisitsStopped,
        stallWatchStopped,
        strictHandoffsStopped,
        waitingNoticesStopped,
        callCardsStopped,
        unsentQuotesStopped,
        stuckWorkStopped,
        aftercareStopped,
        outreachStopped,
        teamStopped,
        retiredCardsStopped,
        ringItemsStopped,
        retiredOfferThreadsStopped,
        creditWatchStopped,
        lostRetriesStopped,
        jobOwnersStopped,
      ])
        .then(() => shutdownDbos({ waitMs: 60_000 }))
        .then(() => system.end())
        .then(() => handOverDbos(config.databaseUrl))
        .catch((error: unknown) => reportFailure({ about: 'workflow runtime shutdown' }, error))
        .then(() => handle.close())
        .then(() => shutdownTelemetry())
        .then(() => process.exit(0));
    });
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}
