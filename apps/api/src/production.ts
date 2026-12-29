/** Production API: one business, live channels, and Stripe card payments and refunds. */
import { createHmac } from 'node:crypto';
import { gatewayCredits, modelLayer, quoteMessageComposer, tracedRecording } from '@handy-os/agents';
import {
  createDeepgramCallTranscriber,
  DEEPGRAM_MODEL,
  createResendProvider,
  createTwilioProvider,
  createTwilioVoiceProvider,
  readCallRecording,
  readDeepgramBalance,
  readTwilioBalance,
  stagingPhoneAllowed,
  stagingProviders,
  stagingVoice,
} from '@handy-os/comms';
import { loadProductionConfig, reportFailure, type ProductionConfig } from '@handy-os/contracts';
import type { Database } from '@handy-os/db';
import { listenToEvents, openDatabase } from '@handy-os/db/production';
import { postcodeDirectory } from '@handy-os/desk';
import { createGooglePlacesLookup } from '@handy-os/identity';
import { shutdownTelemetry } from '@handy-os/telemetry/node';
import { createStripePaymentProvider, documentStoreFromObjectStore, s3ObjectStore } from '@handy-os/money';
import { configuredVroom } from '@handy-os/orchestration';
import { createApp } from './app';
import { createNoticeHub } from './live';
import { createAuthFromEnv } from './auth';
import { listenHttp } from './http';
import type { LiveNotices } from './live';

function storageConfig(
  config: ProductionConfig,
  fetchImpl: typeof fetch | undefined,
): Parameters<typeof s3ObjectStore>[0] {
  return { ...config.objectStorage, ...(fetchImpl ? { fetch: fetchImpl } : {}) };
}

export interface ProductionAppOptions {
  /** Replaces the process fetch. Tests pass one so a request never leaves the machine. */
  fetch?: typeof fetch;
  /** Where the desk's live stream hears of changes; absent, the stream answers 503. */
  live?: LiveNotices;
  /** `HANDY_POSTCODE_LOCATIONS`, as the worker reads it (`postcodeDirectory`). */
  postcodeLocations?: string;
  /** The website's own address (`WEBSITE_ADDRESS`), which the founder's page previews point at. */
  websiteAddress?: string;
}

export function createProductionApp(
  config: ProductionConfig,
  db: Database,
  options: ProductionAppOptions = {},
) {
  const fetchImpl = options.fetch;
  const stored = storageConfig(config, fetchImpl);
  const photos = s3ObjectStore(stored);
  const documents = documentStoreFromObjectStore(photos);
  const twilio = {
    accountSid: config.twilioAccountSid,
    authToken: config.twilioAuthToken,
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  };
  const messaging = createTwilioProvider({
    ...twilio,
    statusCallbackUrl: `${config.publicBaseUrl}/webhooks/twilio/${config.businessId}/message-status`,
  });
  const email = createResendProvider({
    apiKey: config.resendApiKey,
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  });
  const allow = config.stagingAllowlist;
  const providers = allow ? stagingProviders({ messaging, email }, allow) : { messaging, email };
  const voice = createTwilioVoiceProvider(twilio);
  const dialAllowed = allow ? stagingPhoneAllowed(allow) : undefined;
  const payments =
    config.stripeSecretKey && config.stripeWebhookSecret
      ? createStripePaymentProvider({
          secretKey: config.stripeSecretKey,
          businessId: config.businessId,
          returnUrl: config.webBaseUrl,
          ...(config.stripePublishableKey ? { publishableKey: config.stripePublishableKey } : {}),
        })
      : null;
  const recordingTranscriber = createDeepgramCallTranscriber({
    apiKey: config.deepgramApiKey,
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
    readAudio: async ({ recordingDocumentId }) =>
      recordingDocumentId
        ? readCallRecording(
            db,
            { businessId: config.businessId },
            recordingDocumentId,
            documents,
            (about, reason) =>
              reportFailure(
                {
                  about: 'call recording not stored',
                  documentId: about.documentId,
                  callId: about.callId ?? 'none',
                },
                reason,
              ),
          )
        : null,
  });
  const transcriber: typeof recordingTranscriber = {
    transcribe: (call) => tracedRecording(() => recordingTranscriber.transcribe(call), DEEPGRAM_MODEL),
  };
  const auth = createAuthFromEnv(db, {
    NODE_ENV: 'production',
    CLERK_JWT_KEY: config.clerkJwtKey,
    CLERK_AUTHORIZED_PARTIES: config.clerkAuthorizedParties.join(','),
    CLERK_WEBHOOK_SIGNING_SECRET: config.clerkWebhookSigningSecret,
  });
  const ours = (businessId: string) => businessId === config.businessId;
  const onError = (error: unknown, route: string) => reportFailure({ route }, error);
  return createApp({
    auth,
    serviceReaders: {
      Twilio: () => readTwilioBalance({ ...twilio }),
      OpenRouter: () =>
        gatewayCredits({ apiKey: config.openRouterApiKey, ...(fetchImpl ? { fetch: fetchImpl } : {}) }).then(
          ({ remaining }) => ({ amount: remaining, currency: 'USD' }),
        ),
      ...(config.deepgramBillingApiKey
        ? { Deepgram: () => readDeepgramBalance({ apiKey: config.deepgramBillingApiKey! }) }
        : {}),
    },
    ...(options.live ? { live: options.live } : {}),
    // The preview link's key is derived from the webhook secret for this one use, so no new secret has
    // to be set; the website's address is the web service's own, when this process knows it.
    pagePreview: {
      secret: createHmac('sha256', config.clerkWebhookSigningSecret)
        .update('website-page-preview-v1')
        .digest('hex'),
      ...(options.websiteAddress ? { websiteOrigin: `https://${options.websiteAddress}` } : {}),
    },
    photos,
    quoteAgent: { client: modelLayer(), vroom: configuredVroom() },
    ...(allow ? { stagingAllowlist: allow } : {}),
    locatePostcode: postcodeDirectory(options.postcodeLocations),
    ...(payments ? { payments } : {}),
    providers,
    notices: { providers },
    privacyNotice: { businessId: config.businessId },
    businessId: config.businessId,
    // The quote message is composed on the model layer, as every delivery's is; should the model be
    // unreachable from here, the short fixed message goes (`quoteMessageComposer`).
    delivery: {
      providers,
      publicSiteOrigin: config.webBaseUrl,
      compose: quoteMessageComposer(modelLayer()),
    },
    calls: {
      voice: allow ? stagingVoice(voice, allow) : voice,
      publicBaseUrl: config.publicBaseUrl,
      transcriber,
      ...(dialAllowed ? { dialAllowed } : {}),
    },
    quotePage: {
      payments,
      documents,
      addressLookup: config.googleMapsApiKey
        ? createGooglePlacesLookup({
            apiKey: config.googleMapsApiKey,
            ...(fetchImpl ? { fetch: fetchImpl } : {}),
          })
        : null,
      paymentWebhookSecretFor: (businessId) => (ours(businessId) ? config.stripeWebhookSecret : null),
      publicBaseUrl: config.publicBaseUrl,
      webBaseUrl: config.webBaseUrl,
      notices: { providers },
      onError,
    },
    channels: {
      ...(allow ? { stagingAllowlist: allow } : {}),
      publicBaseUrl: config.publicBaseUrl,
      webBaseUrl: config.webBaseUrl,
      secretsFor: (businessId) =>
        ours(businessId)
          ? { twilioAuthToken: config.twilioAuthToken, resendWebhookSecret: config.resendWebhookSecret }
          : null,
      providersFor: (businessId) => {
        if (!ours(businessId)) throw new Error('this process serves one business');
        return providers;
      },
      transcriber,
      ...(dialAllowed ? { dialAllowed } : {}),
      onError,
    },
  });
}

export async function startApi(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const config = loadProductionConfig(env);
  const handle = openDatabase(config.databaseUrl);
  const hub = createNoticeHub();
  const listener = listenToEvents(
    handle.pool,
    (notice) => hub.publish(notice),
    // Notices sent while the listener was down are lost: ending the streams makes each browser
    // reconnect and read everything again.
    () => hub.endAll(),
  );
  const app = createProductionApp(config, handle.db, {
    live: hub,
    ...(env.HANDY_POSTCODE_LOCATIONS ? { postcodeLocations: env.HANDY_POSTCODE_LOCATIONS } : {}),
    ...(env.WEBSITE_ADDRESS?.trim() ? { websiteAddress: env.WEBSITE_ADDRESS.trim().toLowerCase() } : {}),
  });
  const server = listenHttp(app, config.port);
  const stop = () => {
    listener.close();
    // An open live stream would hold the close forever, so only those end; the browser reconnects to
    // the next process. Requests in hand finish as before.
    hub.endAll();
    server.close(() => {
      void handle
        .close()
        .then(() => shutdownTelemetry())
        .then(() => process.exit(0));
    });
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}
