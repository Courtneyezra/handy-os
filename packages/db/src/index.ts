/**
 * @handy-os/db
 *
 * The schema, the business scope every query runs in (`withBusiness`), and the one event path
 * (`appendEvent`). Test databases and the synthetic seed are under `@handy-os/db/testing`.
 */
export * as schema from './schema';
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
