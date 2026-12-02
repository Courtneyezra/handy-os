/**
 * @handy-os/orchestration
 *
 * Who does the work. Today: customer picks (`./picks`: who is eligible, the Feed's claims and
 * offers, their clocks and alerts), the one writer of a job's lead (`./assignments`), the handymen's
 * Feed, and the suggested day behind the dates a customer is shown. The objective-to-task-graph
 * planner and re-planning are phase 4.
 *
 * It sends nothing itself: notices leave through the one gate in @handy-os/comms, from queue work
 * apps/worker runs. It reads a diary only through @handy-os/scheduling's resolver. From booked to
 * done is `reportProgress`.
 */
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
export { distanceMiles, type LatLng } from '@handy-os/scheduling';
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
  assignByOperator,
  assignLead,
  isJobOpen,
  JobAlreadyAssignedError,
  JobNotBookedError,
  JobNotOpenError,
  releaseLead,
} from './assignments';
export {
  askCustomerForAnotherDay,
  askForAnotherDayAutomatically,
  jobBookingState,
  JobMoveRefusedError,
  moveBookedJob,
  moveJobToAnotherHandyman,
  type DayMoveAsked,
  type JobBookingState,
  type JobMoveStep,
} from './job-move';
export { setContractorProfile, type ContractorProfile } from './profiles';
export {
  confirmProfilePhoto,
  prepareProfilePhoto,
  profilePhotoStorageKey,
  profilePhotoUrls,
  PROFILE_PHOTO_MAX_BYTES,
  ProfilePhotoError,
  sceneFile,
  sceneFilesOf,
  type SceneFile,
  sceneUrls,
  type ProfilePhotoRefusal,
} from './profile-photo';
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
  backfillImageVariants,
  ensureImageVariants,
  makeImageVariants,
  recordedVariants,
  type MadeVariant,
} from './image-variants';
export {
  arrangeWorkGallery,
  confirmWorkExample,
  hasHeroImage,
  heroImageFile,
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
  approveUnsentQuote,
  closeUnsentQuote,
  noteUndeliverable,
  readUnsentQuote,
  UNSENT_QUOTES,
  watchUnsentQuotes,
  type UnsentQuoteSend,
  type UnsentQuoteStanding,
} from './unsent-quotes';
export {
  addFeedComment,
  feedPostView,
  FeedError,
  listFeedComments,
  importPastJob,
  tidyJobPost,
  reviseJobPost,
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
  alertNoOffers,
  alertUnclaimed,
  attachClaimCheckout,
  barredUntil,
  benOwnsJob,
  claimJob,
  closeInstantCheckout,
  closeOffersWindow,
  DEFAULT_FREE_EXTRAS,
  dropClaim,
  putBackOnFeed,
  eligibleHandymen,
  nobodyEligible,
  feedMine,
  feedPicksOf,
  FREE_EXTRAS_SETTING,
  handymanFreeExtra,
  setHandymanFreeExtra,
  instantBookingPaid,
  instantCheckoutTakes,
  offerIsNews,
  instantDays,
  instantPagePriority,
  instantPageStart,
  picksDiary,
  jobOfPost,
  lapseOffer,
  lapseOffersOfRepricedJob,
  makeOffer,
  pickOffer,
  PicksBookRefusal,
  PicksRefusal,
  quotePicksView,
  readFreeExtras,
  rehomeClaimHold,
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
export {
  ADDRESS_CUTOFF_HOURS,
  ADDRESS_REMINDER_SOON_MINUTES,
  addressCutoffAt,
  addressGiven,
  alertAddressMissing,
  awaitingAddress,
  morningReminderAt,
  startAddressWait,
} from './visit-address';
export {
  arrangeTeam,
  confirmTeamMember,
  prepareTeamPhoto,
  setQuoteVideos,
  TeamError,
  teamFiles,
  teamPhotoRead,
  teamPhotoStorageKey,
  type TeamRefusal,
} from './team';
