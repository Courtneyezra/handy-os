/**
 * @handy-os/orchestration
 *
 * Who does the work. Today: matching a job to a handyman on skills, area and availability, the
 * offer chain that puts it to one handyman at a time, and the suggested day that re-orders that
 * chain and the dates a customer is shown. The objective-to-task-graph planner and re-planning are
 * phase 4.
 *
 * It sends nothing itself except the job-progress notices, which leave through the one gate
 * (`MatchingNotifier` is the port for an offer; apps/worker implements it through the outbound gate,
 * and a job handed to the operator is Ben's queue rather than a message). It reads
 * a diary only through @handy-os/scheduling's resolver, and runs its clocks on the queue: the work
 * apps/worker runs for it is `offerChainWork`. From booked to done is `reportProgress`.
 */
export { offerChainWork, type OfferChainWork, type QueuedWork } from './clock';
export {
  offerDays,
  OFFER_DAYS,
  routeReason,
  routedDayMatch,
  suggestedDates,
  suggestedDay,
  ukWallToUtc,
  type RoutedDate,
} from './day';
export { distanceMiles, type LatLng } from './distance';
export {
  acceptExtraWork,
  completeJob,
  decideHeldExtraWork,
  declineExtraWork,
  hasAcceptedExtraWork,
  pendingExtraWork,
  JobCommandError,
  raiseExtraWorkBelowPaid,
  proposeExtraWork,
  reportProgress,
  type CompleteInput,
  type ExtraWorkNotices,
  type ExtraWorkOffer,
  type ExtraWorkResult,
  type ProgressResult,
} from './job-progress';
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
  lapseOfferHold,
  offerPickDays,
  OfferDaysRefusedError,
  type OfferPickDays,
  retryOfferChain,
  nextMorning,
  JobAlreadyAssignedError,
  JobNotBookedError,
  JobNotOpenError,
  moveJobToAnotherHandyman,
  OfferClosedError,
  OfferNotDueError,
  OfferNotFoundError,
  OfferStillOpenError,
  offerClockAt,
  respondToOffer,
  reassignAcceptedJob,
  startOfferChain,
  startDraftOfferChain,
  unassignedJobs,
  type ChainStep,
  type OfferAnswer,
  type OfferChainOptions,
  type OfferClockReading,
  type UnassignedJob,
} from './offers';
export {
  askCustomerForAnotherDay,
  askForAnotherDayAutomatically,
  jobBookingState,
  JobMoveRefusedError,
  moveBookedJob,
  type DayMoveAsked,
  type JobBookingState,
  type JobMoveStep,
} from './job-move';
export { normaliseSkill, setContractorProfile, type ContractorProfile } from './profiles';
export {
  confirmProfilePhoto,
  prepareProfilePhoto,
  profilePhotoStorageKey,
  profilePhotoUrls,
  PROFILE_PHOTO_MAX_BYTES,
  ProfilePhotoError,
  sceneFile,
  sceneSlotsOf,
  sceneUrls,
  type ProfilePhotoRefusal,
} from './profile-photo';
export {
  benCallSummary,
  offerPack,
  offerRefusal,
  offerRefusalReason,
  type CallSummarySource,
  type OfferDaysSource,
  type OfferPack,
  type OfferPackSources,
  type OfferRefusal,
} from './offer-pack';
export { reviewAcceptedAssignment } from './accepted-review';
export {
  DEFAULT_OFFER_CLOCK,
  DEFAULT_OFFER_TIMEOUT_MINUTES,
  MatchingSettingError,
  OFFER_TIMEOUT_SETTING,
  OFFER_TIMEOUT_MINUTES_RANGE,
  setOfferTimeoutMinutes,
  readDayPlanSettings,
  readOfferTimeoutMinutes,
} from './settings';
export {
  confirmJobFile,
  prepareJobFile,
  requireJobFileLead,
  type JobFileKind,
  type PreparedJobFile,
  type StoredJobFile,
} from './job-files';
export {
  documentStorageKey,
  documentUploaded,
  isMemoryObjectStore,
  memoryObjectStore,
  objectStoreFromEnv,
  signDocumentRead,
  type MemoryObjectStore,
  type ObjectStore,
  type SignedUpload,
} from './storage';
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
export {
  completionBackstop,
  confirmCustomerCompletion,
  revalidateCustomerCompletion,
} from './customer-completion';
export {
  suggestSlots,
  vroomIds,
  windowProblem,
  type SuggestedSlot,
  type SuggestedSlots,
  type SuggestSlotsInput,
  type SuggestSlotsOptions,
} from './suggest-slots';
export {
  configuredVroom,
  readVroomSolution,
  vroomRouting,
  VroomError,
  type VroomFetch,
  type VroomJob,
  type VroomProblem,
  type VroomRouteResult,
  type VroomSolution,
  type VroomSolver,
  type VroomVehicle,
} from './vroom';
export {
  QUOTE_WAIT,
  QUOTE_WAIT_SETTING_KEYS,
  QuoteWaitSettingError,
  quoteWaitFor,
  raiseQuoteWaitAlert,
  readQuoteWaitSettings,
  sendQuoteWaitUpdate,
  setQuoteWaitSetting,
  startQuoteWait,
  type QuoteWaitAlertResult,
  type QuoteWaitPromise,
  type QuoteWaitSettled,
  type QuoteWaitUpdateResult,
  type QuoteWaitWords,
} from './quote-wait';
export {
  arrangeWorkGallery,
  confirmWorkExample,
  hasHeroImage,
  heroImageRead,
  setHeroImage,
  prepareWorkExample,
  quoteShowcase,
  setBusinessReviews,
  WorkGalleryError,
  workExampleRead,
  workExampleStorageKey,
  workGalleryFiles,
  type WorkGalleryRefusal,
} from './work-gallery';
export { runDayMove, type DayMoveOutcome } from './day-move';
export {
  addFeedComment,
  feedPostView,
  FeedError,
  listFeedComments,
  importPastJob,
  tidyJobPost,
  postJobToFeed,
  postForHandy,
  readFeed,
  setFeedGuess,
  setFeedReaction,
  takeDownFeedPost,
  type FeedFiles,
  type PastJob,
  type FeedReader,
  type FeedRefusal,
} from './feed';
export {
  alertUnclaimed,
  attachClaimCheckout,
  barredUntil,
  benOwnsJob,
  claimJob,
  closeOffersWindow,
  DEFAULT_FREE_EXTRAS,
  dropClaim,
  eligibleHandymen,
  feedMine,
  feedPicksOf,
  FREE_EXTRAS_SETTING,
  instantBookingPaid,
  instantDays,
  jobOfPost,
  lapseOffer,
  makeOffer,
  pickOffer,
  PicksBookRefusal,
  PicksRefusal,
  quotePicksView,
  readFreeExtras,
  setFreeExtras,
  choosePicksAlerts,
  startInstantBooking,
  startPicksClocks,
  vetHandyman,
  whyNotPicked,
  type ChosenPicksAlert,
  type OfferInput,
  type PicksAlertInput,
  type PicksHandyman,
} from './picks';
