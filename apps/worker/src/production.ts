/**
 * The production worker: the same boot check as the API, the queue, and one business's desk.
 * The payment provider refuses to move money. The model gateway stays off unless the environment
 * sets `COMMS_MODEL_GATEWAY=1`, which this process does not.
 */
import { createResendProvider, createTwilioProvider } from '@handy-os/comms';
import { loadProductionConfig, type ProductionConfig } from '@handy-os/contracts';
import { openDatabase } from '@handy-os/db/production';
import { createUnavailablePaymentProvider } from '@handy-os/money';
import { createHandymanNotifier } from './handyman-notifier';
import { startHealthServer } from './health';
import { queueHandlers } from './handlers';
import { publicMessage } from './public-error';
import { createWorker } from './queue';
import { workDeskQueue } from './desk-worker';

function providersFor(config: ProductionConfig) {
  return {
    messaging: createTwilioProvider({
      accountSid: config.twilioAccountSid,
      authToken: config.twilioAuthToken,
      statusCallbackUrl: `${config.publicBaseUrl}/webhooks/twilio/${config.businessId}/message-status`,
    }),
    email: createResendProvider({ apiKey: config.resendApiKey }),
  };
}

export async function startWorker(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const config = loadProductionConfig(env);
  const handle = openDatabase(config.databaseUrl);
  const providers = providersFor(config);
  const payments = createUnavailablePaymentProvider();
  let started = false;
  const server = startHealthServer({
    port: config.workerPort,
    db: handle.db,
    started: () => started,
  });
  const worker = createWorker({
    db: handle.db,
    handlers: queueHandlers({
      db: handle.db,
      notifier: createHandymanNotifier(handle.db, providers),
      providers,
      payments,
      comms: { providers },
    }),
    onError: (error) => console.error(publicMessage(error)),
  });
  worker.start();
  started = true;
  let deskBusy = false;
  const desk = setInterval(() => {
    if (deskBusy) return;
    deskBusy = true;
    void workDeskQueue(handle.db, { businessId: config.businessId }, { providers })
      .catch((error: unknown) => console.error(publicMessage(error)))
      .finally(() => {
        deskBusy = false;
      });
  }, 1_000);
  const stop = () => {
    clearInterval(desk);
    server.close(() => {
      void worker
        .stop()
        .then(() => handle.close())
        .then(() => process.exit(0));
    });
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

export function reportAndExit(error: unknown): never {
  console.error(publicMessage(error));
  process.exit(1);
}
