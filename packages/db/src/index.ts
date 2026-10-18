/**
 * @handy-os/db
 *
 * The schema, the business scope every query runs in (`withBusiness`), the one event path
 * (`appendEvent`), and the way work is queued for the worker (`enqueueJob`). Test databases and the
 * synthetic seed are under `@handy-os/db/testing`.
 */
export * as schema from './schema';
export * as queueSchema from './queue-schema';
export {
  APP_ROLE,
  InvalidBusinessContextError,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
  type Schema,
  type Transaction,
} from './client';
export { appendEvent, DuplicateEventError, InvalidEventError, type RecordedEvent } from './events';
export {
  DEFAULT_MAX_ATTEMPTS,
  enqueueJob,
  InvalidQueueJobError,
  listDeadLetters,
  type DeadLetter,
  type NewQueueJob,
} from './queue';
export { databaseReady } from './ready';
