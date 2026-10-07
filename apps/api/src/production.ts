/**
 * The production API: one business, live channel providers, and a payment provider that refuses
 * to move money. Stripe's keys are checked before this runs. Nothing here calls a provider until
 * a request asks it to.
 */
import {
  createDeepgramCallTranscriber,
  createResendProvider,
  createTwilioProvider,
  createTwilioVoiceProvider,
  type CallTranscriptRequest,
} from '@handy-os/comms';
import { loadProductionConfig, type ProductionConfig } from '@handy-os/contracts';
import { schema, withBusiness, type Database } from '@handy-os/db';
import { openDatabase } from '@handy-os/db/production';
import { createUnavailablePaymentProvider, type DocumentStore } from '@handy-os/money';
import { createS3DocumentStore, createS3ObjectStore, type S3Config } from '@handy-os/orchestration';
import { and, eq } from 'drizzle-orm';
import { createApp } from './app';
import { createAuthFromEnv } from './auth';
import { listenHttp } from './http';
import { publicMessage } from './public-error';

export { publicMessage } from './public-error';

function storageConfig(config: ProductionConfig, fetchImpl: typeof fetch | undefined): S3Config {
  return { ...config.objectStorage, ...(fetchImpl ? { fetch: fetchImpl } : {}) };
}

async function readRecording(
  db: Database,
  documents: DocumentStore,
  businessId: string,
  call: CallTranscriptRequest,
): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  const documentId = call.recordingDocumentId;
  if (!documentId) return null;
  const row = await withBusiness(db, { businessId }, async (scope) => {
    const [doc] = await scope.tx
      .select({ storageKey: schema.documents.storageKey })
      .from(schema.documents)
      .where(and(eq(schema.documents.businessId, businessId), eq(schema.documents.id, documentId)));
    return doc ?? null;
  });
  if (!row) return null;
  return documents.get(row.storageKey);
}

export interface ProductionAppOptions {
  /** Replaces the process fetch. Tests pass one so a request never leaves the machine. */
  fetch?: typeof fetch;
}

export function createProductionApp(
  config: ProductionConfig,
  db: Database,
  options: ProductionAppOptions = {},
) {
  const fetchImpl = options.fetch;
  const stored = storageConfig(config, fetchImpl);
  const documents = createS3DocumentStore(stored);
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
  const providers = { messaging, email };
  const payments = createUnavailablePaymentProvider();
  const transcriber = createDeepgramCallTranscriber({
    apiKey: config.deepgramApiKey,
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
    readAudio: (call) => readRecording(db, documents, config.businessId, call),
  });
  const auth = createAuthFromEnv(db, {
    NODE_ENV: 'production',
    CLERK_JWT_KEY: config.clerkJwtKey,
    CLERK_AUTHORIZED_PARTIES: config.clerkAuthorizedParties.join(','),
    CLERK_WEBHOOK_SIGNING_SECRET: config.clerkWebhookSigningSecret,
  });
  const ours = (businessId: string) => businessId === config.businessId;
  return createApp({
    auth,
    photos: createS3ObjectStore(stored),
    payments,
    providers,
    notices: { providers },
    delivery: { providers },
    calls: {
      voice: createTwilioVoiceProvider(twilio),
      publicBaseUrl: config.publicBaseUrl,
      transcriber,
    },
    quotePage: {
      payments,
      documents,
      paymentWebhookSecretFor: (businessId) => (ours(businessId) ? config.stripeWebhookSecret : null),
      publicBaseUrl: config.publicBaseUrl,
      webBaseUrl: config.webBaseUrl,
      notices: { providers },
    },
    channels: {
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
    },
  });
}

export async function startApi(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const config = loadProductionConfig(env);
  const handle = openDatabase(config.databaseUrl);
  const app = createProductionApp(config, handle.db);
  const server = listenHttp(app, config.port);
  const stop = () => {
    server.close(() => {
      void handle.close().then(() => process.exit(0));
    });
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

export function reportAndExit(error: unknown): never {
  console.error(publicMessage(error));
  process.exit(1);
}
