/**
 * @handy-os/evals
 *
 * The specification and the harness it is run under: the journey catalogue and its format, the
 * rulings record's reader, and the spend cap and run lock every live run is held to. Nothing here
 * calls a model.
 */
export {
  BEAT_KINDS,
  checkpointsOf,
  CUSTOMER_CHANNELS,
  FRAMEWORK_WORDS,
  JOURNEY_MEDIA_DIR,
  JOURNEYS_DIR,
  loadJourneys,
  REPLYING_BEATS,
  START_DOORS,
  validateJourney,
  type Beat,
  type BeatKind,
  type Checkpoint,
  type CustomerChannel,
  type Journey,
  type JourneyStart,
  type LoadedJourneys,
  type Persona,
  type Stage,
  type StartDoor,
} from './journey-schema';
export {
  beginGuard,
  EXIT_SPEND,
  noSpendFlags,
  releaseOnSignal,
  takeSpendFlag,
  type SpendFlags,
} from './guarded-run';
export {
  parseRulings,
  readRulings,
  RULINGS_FILE,
  rulingsProblems,
  staleness,
  type RulingsRecord,
} from './rulings';
export {
  SANDBOX_EMAIL,
  SANDBOX_LANDLINE_E164,
  SANDBOX_PHONE_E164,
  SANDBOX_SECOND_PHONE_E164,
} from './sandbox-identity';
export {
  acquireRunLock,
  capsFrom,
  DEFAULT_DAY_CAP_PENCE,
  DEFAULT_RUN_CAP_PENCE,
  gbp,
  gbpToPence,
  readLedger,
  rollingSpendPence,
  spendDir,
  SpendGuard,
  SpendRefusal,
  type GuardOptions,
  type LedgerLine,
  type LockHolder,
  type LockResult,
  type SpendCaps,
  type SpendVerdict,
} from './spend-guard';
