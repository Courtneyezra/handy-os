/**
 * @handy-os/worker
 *
 * The only process that consumes the queue and runs clocks, chases and agents. `createWorker` is the
 * consumer; `queueHandlers` is what it runs for each kind of work.
 *
 * There is no process entry point yet: starting one needs the production database connection and
 * the outbound gate's notifier, which land with hosting and the channels work. Until then the
 * worker is driven in tests, on the embedded database with a clock the test sets.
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
