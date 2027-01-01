/**
 * @handy-os/worker
 *
 * The only process that consumes the queue and runs clocks, chases and agents. `createWorker` is the
 * consumer; `queueHandlers` is what it runs for each kind of work.
 *
 * The desk's queue is built too: an inbound turn the channel layer recorded is handed to the desk
 * (./desk-queue.ts, ./desk-intake.ts), which answers it through the one outbound gate
 * (./desk-gate.ts).
 *
 * The production process is `src/main.ts`: it checks the same environment as the API, consumes the
 * queue, and works the one business's desk queue. Tests still drive the worker on the embedded
 * database with a clock the test sets. See docs/deploy.md, boundaries.config.mjs for what this
 * package may import, and AGENTS.md for the one-path rules.
 */
export { queueHandlers, type HandlerDependencies } from './handlers';
export {
  createWorker,
  DEFAULT_BATCH_SIZE,
  DEFAULT_LEASE_MS,
  defaultRetryDelayMs,
  type DeadJob,
  type QueueHandler,
  type QueueHandlers,
  type QueueWork,
  type RunSummary,
  type Worker,
  type WorkerOptions,
} from './queue';
export { createDeskGate } from './desk-gate';
export {
  BurstFailedError,
  DESK_INTAKE,
  DESK_PASS_LEASE_MS,
  handleInboundTurn,
  type IntakeDeps,
  type IntakeOutcome,
  type IntakeSkip,
} from './desk-intake';
export {
  MAX_ATTEMPTS,
  PASS_LIMIT,
  RETRY_BASE_MS,
  runDeskQueue,
  type QueueDeps,
  type QueuePass,
} from './desk-queue';
export { deskFor, workDeskQueue, PRODUCTION_DESK_FLAGS, type DeskWorkerDeps } from './desk-worker';

export { leadScopedTurn } from './lead-agent';
export { refreshQuoteFlex } from './quote-agent-lane';
export {
  NO_REPLY_ALLOWED,
  STALL_WATCH_INTERVAL_MS,
  watchCustomerWaiting,
  type StallWatchPass,
} from './customer-waiting';

/** Production clocks and postcode configuration shared by the local messaging bench. */
export { startDeskLoop } from './desk-loop';
export { postcodeLocations } from '@handy-os/desk';
export { priceHomeIssue, priceVisitFinding } from './home-visit-findings';
export { priceSiteQuoteJob } from './site-quote';
export { priceNightVisitRest } from './night-visit-rest';
export { runHomeVisitClock } from './home-visit-clock';
