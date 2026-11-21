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
  MODEL_SETTINGS,
  modelLayer,
  prewarmModelCache,
  tracedRecording,
  transcribeRoute,
  voiceNotesThroughTheLayer,
} from '@handy-os/agents';
import {
  createResendProvider,
  createTwilioProvider,
  createTwilioRecordingProvider,
  createTwilioCustomerMediaProvider,
  createResendCustomerMediaProvider,
  createCustomerMediaProvider,
  createTwilioVoiceProvider,
  createDeepgramCallTranscriber,
  createDeepgramVoiceNoteTranscriber,
  DEEPGRAM_MODEL,
  readCallRecording,
  scheduleWaitingNotices,
  stagingPhoneAllowed,
  stagingProviders,
  stagingVoice,
  type BridgeDeps,
} from '@handy-os/comms';
import { sweepRetention } from '@handy-os/compliance';
import { configuredVroom } from '@handy-os/orchestration';
import { screwfixApifyFromEnv } from '@handy-os/quoting';
import {
  loadProductionConfig,
  DIRECT_MEDIA_CONFIRMED_ENV,
  MODELS_DIRECT_ENV,
  reportFailure,
  type ProductionConfig,
} from '@handy-os/contracts';
import { enqueueJob, withBusiness, type Database } from '@handy-os/db';
import { openDatabase, openSystemPool } from '@handy-os/db/production';
import { shutdownTelemetry } from '@handy-os/telemetry/node';
import {
  bankPayoutProviderFromEnv,
  createStripePaymentProvider,
  createUnavailablePaymentProvider,
  s3ObjectStore,
  documentStoreFromObjectStore,
} from '@handy-os/money';
import { registerCaseLifecycle } from './dbos/case-lifecycle';
import { registerLeadNudges, type LeadNudges } from './dbos/lead-nudges';
import { leadNudgeDue, leadScopedTurn } from './lead-agent';
import { configureDbos, launchDbos, shutdownDbos } from './dbos/runtime';
import { createHandymanNotifier } from './handyman-notifier';
import { startHealthServer } from './health';
import { deadQueueHandlers, queueHandlers, type HandlerDependencies } from './handlers';
import { createWorker, SLOW_LEASE_MS, SLOW_QUEUE_TYPES } from './queue';
import { startDeskLoop } from './desk-loop';
import { scheduleWeeklyPayoutRun } from './payout-run';
import { scheduleMaterialsImport } from './materials-import';
import { ffmpegVideoPreparer } from './video-prep';
import { postcodeDirectory } from './postcode-locations';
import { deskFor, workDeskQueue, PRODUCTION_DESK_FLAGS, type DeskWorkerDeps } from './desk-worker';
import { STALL_WATCH_INTERVAL_MS, watchCustomerWaiting } from './customer-waiting';

const RETENTION_INTERVAL_MS = 60 * 60 * 1000;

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
    onFailure: (about: { turnId: string; documentId: string; stage: string; status?: number }) =>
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
  return {
    providers,
    bridge,
    media,
    voiceNotes,
    /** Where a retention pass deletes aged-out files from. */
    files: objects,
    scoping: {
      describe: createMediaDescriber({
        read: (path) => objects.get(path),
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
      }),
    },
    handlers: queueHandlers({
      db,
      leadNudges,
      scopedCase,
      recordings: {
        store: documents,
        provider: createTwilioRecordingProvider(twilio),
        bridge: { ...bridge, transcriber },
      },
      notifier: createHandymanNotifier(db, providers),
      video: { store: objects, prepare: ffmpegVideoPreparer() },
      providers,
      payments,
      payouts,
      comms: { providers },
      invoicePdf: { documents, publicBaseUrl: config.publicBaseUrl },
      webBaseUrl: config.webBaseUrl,
      completionEvidence: objects,
      bridge,
      quoteAgent: { client: modelLayer(), vroom: configuredVroom() },
      screwfix,
    }),
    /** Whether the weekly Screwfix import is on: `APIFY_TOKEN` is set. */
    materialsImport: screwfix !== null,
  };
}

export async function startWorker(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const confidenceThreshold = communicationThreshold();
  const config = loadProductionConfig(env);
  const locatePostcode = postcodeDirectory(env.HANDY_POSTCODE_LOCATIONS);
  const handle = openDatabase(config.databaseUrl);
  const system = openSystemPool(config.databaseUrl);
  const { providers, bridge, media, voiceNotes, files, scoping, handlers, materialsImport } =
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
    ...PRODUCTION_DESK_FLAGS,
    onError: (error, { turnId, attempts, gaveUp }) =>
      reportFailure({ about: 'desk turn', turnId, attempts, gaveUp }, error),
  };
  deskDeps.leadNudges = registerLeadNudges({
    due: leadNudgeDue(handle.db, context, () => deskFor(handle.db, context, deskDeps)),
  });
  await launchDbos();
  const queue = {
    db: handle.db,
    handlers,
    deadHandlers: deadQueueHandlers({ db: handle.db }),
    onError: (error: unknown) => reportFailure({ about: 'queue' }, error),
    onDead: (job: { id: string; businessId: string; type: string; attempts: number; error: string }) =>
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
  const worker = createWorker({ ...queue, lane: { except: SLOW_QUEUE_TYPES } });
  // Decoding a video takes its time: one at a time on a worker of its own, so no clock or notice
  // waits behind it.
  const slowWorker = createWorker({
    ...queue,
    lane: { only: SLOW_QUEUE_TYPES },
    batchSize: 1,
    leaseMs: SLOW_LEASE_MS,
  });
  worker.start();
  slowWorker.start(5_000);
  started = true;
  await scheduleWeeklyPayoutRun(handle.db, { businessId: config.businessId }, new Date());
  if (materialsImport)
    await scheduleMaterialsImport(handle.db, { businessId: config.businessId }, new Date());
  // Videos stored before their variants were made get them: one sweep a day at most, which queues
  // nothing once every video has been prepared.
  await withBusiness(handle.db, { businessId: config.businessId }, async (scope) => {
    const on = new Date().toISOString().slice(0, 10);
    await enqueueJob(scope, {
      type: 'media.backfill_videos',
      payload: { on },
      dedupeKey: `media.backfill_videos:${on}`,
    });
  });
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
  const stop = () => {
    const deskStopped = desk.stop();
    const retentionStopped = retention.stop();
    const stallWatchStopped = stallWatch.stop();
    const waitingNoticesStopped = waitingNotices.stop();
    server.close(() => {
      void Promise.all([
        worker.stop(),
        slowWorker.stop(),
        deskStopped,
        retentionStopped,
        stallWatchStopped,
        waitingNoticesStopped,
      ])
        .then(() => shutdownDbos({ waitMs: 60_000 }))
        .then(() => system.end())
        .then(() => handle.close())
        .then(() => shutdownTelemetry())
        .then(() => process.exit(0));
    });
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}
