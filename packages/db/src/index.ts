/**
 * @handy-os/db
 *
 * The schema, the business scope every query runs in (`withBusiness`), the one event path
 * (`appendEvent`), the one settings writer (`writeSetting`), and the way work is queued for the worker (`enqueueJob`). Test databases and the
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
export { uuidOfKey } from './key-uuid';
export { appendEvent, DuplicateEventError, InvalidEventError, type RecordedEvent } from './events';
export {
  claimEffect,
  dispatchEffect,
  EFFECT_STALE_MS,
  EffectKeyError,
  holdStaleEffects,
  holdStaleEffect,
  readEffect,
  recordEffect,
  refundsPaused,
  settleChargesByReceipt,
  settleEffect,
  unsettledEffects,
  type ChargeReceipt,
  type EffectInput,
  type EffectIntent,
  type EffectOutcome,
  type EffectReply,
  type EffectResult,
} from './effect-intents';
export { EVENT_CHANNEL, parseNotice, type LiveNotice } from './live-notice';
export {
  DEFAULT_MAX_ATTEMPTS,
  enqueueJob,
  InvalidQueueJobError,
  listDeadLetters,
  type DeadLetter,
  type NewQueueJob,
} from './queue';
export { contactOfJob, jobContactPartyId, jobInvolves, isTenantsRepair, tenantWasNoted } from './job-contact';
export { notLandlordJoin } from './landlord-join';
export { databaseReady } from './ready';
export { pendingMigration } from './pending-migration';
export {
  readSettingHistory,
  UnknownSettingError,
  writeSetting,
  type SettingVersion,
  type SettingWrite,
  type SettingWritten,
} from './settings';
export { CAPACITY_SETTING_KEYS, lockBusinessCapacity } from './capacity-lock';
