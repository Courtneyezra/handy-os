/**
 * @handy-os/orchestration
 *
 * Who does the work. Today: matching a job to a handyman on skills, area and availability, the
 * offer chain that puts it to one handyman at a time, and the suggested day that re-orders that
 * chain and the dates a customer is shown. The objective-to-task-graph planner and re-planning are
 * phase 4.
 *
 * It sends nothing itself (`MatchingNotifier` is the port; apps/worker implements it through the
 * outbound gate for an offer, and a job handed to the operator is Ben's queue rather than a
 * message), reads
 * a diary only through @handy-os/scheduling's resolver, and runs its clocks on the queue: the work
 * apps/worker runs for it is `offerChainWork`.
 */
export { offerChainWork, type OfferChainWork, type QueuedWork } from './clock';
export { routedDayMatch, suggestedDates, suggestedDay, ukWallToUtc } from './day';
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
export { DEFAULT_OFFER_CLOCK, DEFAULT_OFFER_TIMEOUT_MINUTES, readDayPlanSettings } from './settings';
export {
  assertRoutingConfigured,
  assertSelfHosted,
  configuredTravelTime,
  driveMinutes,
  estimateTravelTime,
  osrmTravelTime,
  OutsideRoutingError,
  type TravelPlace,
  type TravelTimeProvider,
} from './travel';
