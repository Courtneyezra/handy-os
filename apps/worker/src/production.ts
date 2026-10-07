/**
 * The production worker: the same boot check as the API, the queue, and one business's desk.
 * The payment provider refuses to move money. The model gateway stays off unless the environment
 * sets `COMMS_MODEL_GATEWAY=1`, which this process does not.
 */
import { createResendProvider, createTwilioProvider } from '@handy-os/comms';
import { loadProductionConfig, reportFailure, type ProductionConfig } from '@handy-os/contracts';
import { openDatabase } from '@handy-os/db/production';
import { createUnavailablePaymentProvider } from '@handy-os/money';
import { createHandymanNotifier } from './handyman-notifier';
import { startHealthServer } from './health';
import { queueHandlers } from './handlers';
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
    onError: (error) => reportFailure({ about: 'queue' }, error),
    onDead: (job) =>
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
  });
  worker.start();
  started = true;
  let deskBusy = false;
  const desk = setInterval(() => {
    if (deskBusy) return;
    deskBusy = true;
    void workDeskQueue(
      handle.db,
      { businessId: config.businessId },
      {
        providers,
        onError: (error, { turnId, attempts, gaveUp }) =>
          reportFailure({ about: 'desk turn', turnId, attempts, gaveUp }, error),
      },
    )
      .catch((error: unknown) => reportFailure({ about: 'desk queue' }, error))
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
