/**
 * @handy-os/orchestration
 *
 * Who does the work. Today: matching a job to a handyman on skills, area and availability, and the
 * offer chain that puts it to one handyman at a time and hands it to the operator when nobody takes
 * it. The objective-to-task-graph planner and re-planning are phase 4.
 *
 * It sends nothing itself (`MatchingNotifier` is the port the outbound gate will implement), reads
 * a diary only through @handy-os/scheduling's resolver, and runs its clocks on the queue: the work
 * apps/worker runs for it is `offerChainWork`.
 */
export { offerChainWork, type OfferChainWork, type QueuedWork } from './clock';
export { distanceMiles, type LatLng } from './distance';
export {
  JobNotFoundError,
  jobNeeds,
  MATCH_HORIZON_DAYS,
  matchJob,
  rankCandidates,
  type JobMatcher,
  type JobNeeds,
  type MatchCandidate,
  type MatchQuery,
} from './matcher';
export {
  deliverEscalationNotice,
  deliverOfferNotice,
  type Delivery,
  type JobUnassignedNotice,
  type MatchingNotifier,
  type OfferMadeNotice,
} from './notifications';
export {
  assignByOperator,
  expireOffer,
  JobAlreadyAssignedError,
  JobNotOpenError,
  OfferClosedError,
  OfferNotDueError,
  OfferNotFoundError,
  OfferStillOpenError,
  respondToOffer,
  startOfferChain,
  unassignedJobs,
  type ChainStep,
  type OfferAnswer,
  type OfferChainOptions,
  type UnassignedJob,
} from './offers';
export { normaliseSkill, setContractorProfile, type ContractorProfile } from './profiles';
export {
  DEFAULT_OFFER_CLOCK,
  DEFAULT_OFFER_TIMEOUT_MINUTES,
  InvalidSettingError,
  OFFER_CLOCK_SETTING,
  OFFER_TIMEOUT_SETTING,
  readMatchingSettings,
  type MatchingSettings,
} from './settings';
