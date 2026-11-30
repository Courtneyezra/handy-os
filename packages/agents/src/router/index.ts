/**
 * The routers: the case router that puts an inbound message on a case and says what goes to Ben
 * first (`./case`), and, by net, the lane router the desk runs on a turn of a chosen conversation (`./read.ts`,
 * each safety net in `./nets`), and its stored record (`./store.ts`).
 */
export { route } from './read';
export { routerOutputSchema, type RawRouterOutput } from './schema';
export { ROUTER_SYSTEM } from './prompt';
export { fitLanes } from './lanes';
export {
  BELT_NAMES,
  CONTINUITIES,
  COMPLAINT_FAMILY,
  EXCEPTIONS,
  HOLD_EXCEPTIONS,
  MAX_LANES,
  NO_BELTS,
  PARTIES,
  R13_BELTS,
  TURN_KINDS,
  matchFor,
  netFired,
  netLine,
  noteNet,
  type BeltName,
  type Belts,
  type Continuity,
  type Exception,
  type HeldAsk,
  type HoldException,
  type NetName,
  type R13Belt,
  type Route,
  type RouteContinuity,
  type RoutedParty,
  type RouterOutput,
  type RouteTurnKind,
  type Subject,
} from './types';
export { namedInFailedReading } from './nets/fallback';
export {
  jobsListedOn,
  noQuotingRoute,
  quoteExistsOn,
  type QuotingRouteHook,
  type RouteHooks,
} from './nets/r2-money';
export { openBookingOf } from './nets/r8-open-booking';
export { jobLaneInHand, THE_JOB_IN_HAND } from './nets/r12-job-in-hand';
export { isSalesMessageTurn, isSalesRoute, keepRoute, onlySalesMessages, quotingOnlyRoute } from './store';
export {
  attachCase,
  CASE_ROUTER_SYSTEM,
  caseBelts,
  caseReadingSchema,
  caseRouterUser,
  DANGER_KINDS,
  escalationsOf,
  higherUrgency,
  readCase,
  RECENCY_WINDOW_MS,
  routeCase,
  plainAcknowledgement,
  safetyEmergencyIn,
  type AttachInput,
  type Attached,
  type CaseBelts,
  type CaseReading,
  type CaseRoute,
  type CaseRouterInput,
  type CaseRouterOptions,
  type EscalationInput,
  type OpenCase,
} from './case';

export { communicationSchema, type CommunicationVerdict } from './schema';
export {
  COMMUNICATION_SYSTEM,
  classifyCommunication,
  communicationBlocks,
  communicationThreshold,
  mayWithdrawContact,
  withPreferenceEvidence,
} from './communication';
