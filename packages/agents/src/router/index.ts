/**
 * The router, by net: the lane router the desk runs on a turn of a chosen conversation (`./read.ts`,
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
