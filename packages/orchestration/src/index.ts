/**
 * @handy-os/orchestration
 *
 * Who does the work. Today: customer picks (`./picks`: who is eligible, the Feed's claims and
 * offers, their clocks and alerts), the earlier time a handyman may offer a flexible customer
 * (`./gaps`), the one writer of a job's lead (`./assignments`), the handymen's
 * Feed, and the suggested day behind the dates a customer is shown. The objective-to-task-graph
 * planner and re-planning are phase 4.
 *
 * It sends nothing itself: notices leave through the one gate in @handy-os/comms, from queue work
 * apps/worker runs. It reads a diary only through @handy-os/scheduling's resolver. From booked to
 * done is `reportProgress`; a late day is `reportRunningLate`.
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
  ChatMarkRefused,
  chatMarksView,
  drawChatMarks,
  markChat,
  monthBefore,
  recordJudgeVerdict,
} from './chat-marks';
export {
  dayBefore,
  deskScoreView,
  recordDeskScore,
  scoreChat,
  scoreDay,
  type ScoredChat,
  type ScoredTurn,
} from './desk-score';
export {
  availabilityNotice,
  HOLDING_LINES,
  isQuoteFallback,
  NO_DETAIL,
  PLAIN_MISSED_LINES,
  squeezed,
} from './chat-shapes';
export {
  acceptExtraWork,
  completeJob,
  decideHeldExtraWork,
  declineExtraWork,
  hasAcceptedExtraWork,
  paidJobMoney,
  type PaidJobMoney,
  pendingExtraWork,
  answeredExtraWork,
  JobCommandError,
  raiseExtraWorkBelowPaid,
  proposeExtraWork,
  quotedLinesOf,
  reportProgress,
  type CompleteInput,
  type ExtraWorkNotices,
  type ExtraWorkOffer,
  type ExtraWorkResult,
  type ProgressResult,
} from './job-progress';
export {
  endTenantPicks,
  isWeekday,
  openChosenTenantPicks,
  openTenantPicks,
  recordTenantPicksChosen,
  tenantPicksChosenOn,
  pickTenantDay,
  sendTenantPickLink,
  TENANT_PICK_FIRST_DAY_AHEAD,
  tenantPickView,
  type TenantPickOutcome,
} from './tenant-picks';
export {
  approvableCardOf,
  approveWithSavedCard,
  bookWithinLandlordLimit,
  noteBookedWithinLimit,
  type LandlordApproval,
  type LandlordBooking,
} from './landlord-booking';
export {
  acceptNightVisit,
  makeNightVisitSafe,
  nightVisitByJob,
  nightVisitsOfHome,
  escalateNightVisitRest,
  nightVisitForHandyman,
  nightVisitRestToPrice,
  noteNightVisitPaid,
  NightVisitRefused,
  openNightMakeSafe,
  reachNightVisit,
  readNightAcceptMinutes,
  readNightMakeSafeMinutes,
  refundNightVisitCharge,
  runNightTick,
  setNightAcceptMinutes,
  settleCheckoutPayment,
  setNightMakeSafeMinutes,
  NIGHT_ACCEPT_SETTING,
  NIGHT_MAKE_SAFE_SETTING,
  type NightVisitRow,
} from './night-make-safe';
export { arrivalClock, sendNightVisitNotices } from './night-notices';
export {
  landlordLinkMessage,
  sendLandlordBookedNotice,
  sendLandlordFinishedNotice,
  sendLandlordPlanNotice,
} from './landlord-notice';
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
  giftTask,
  isTreeJob,
  isJobOpen,
  JobAlreadyAssignedError,
  JobNotBookedError,
  JobNotOpenError,
  releaseLead,
} from './assignments';
export {
  cancelJob,
  cancelledJob,
  cancelWords,
  closeUnallocatedRefunded,
  JOB_CANCELLED_RETRY_DELAY_MS,
  jobCancelState,
  JobCancelRefusedError,
  retellCustomerOfCancel,
  tellCustomerOfCancel,
  type CancelFacts,
  type CancelNotice,
  type JobCancelled,
} from './job-cancel';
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
export {
  answerFoundQuestions,
  chaseFoundWork,
  correctFoundWork,
  declineFoundWork,
  extraWorkForHandyman,
  handycamFindOf,
  foundWorkForOperator,
  foundWorkToPrice,
  priceFoundWork,
  recordFoundNeverPriced,
  recordFoundPrice,
  recordVideoWords,
  reportFoundWork,
  sendFoundWork,
  type FoundWorkForOperator,
  type HandycamRead,
  type HandycamScopeLine,
  type HandycamStage,
  type FoundWorkResult,
  type FoundWorkStanding,
  type FoundWorkToPrice,
} from './found-work';
export {
  reportRunningLate,
  sendHomeVisitLateNotice,
  sendLateNotice,
  type LateNoticeOutcome,
} from './running-late';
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
  DEFAULT_HAND_BACK_MINUTES,
  DEFAULT_OFFER_CLOCK,
  DEFAULT_OFFER_TIMEOUT_MINUTES,
  ALLOCATION_SETTING_KEYS,
  HAND_BACK_SETTING,
  LATE_HANDBACK_RULES,
  readAllocationSettings,
  setAllocationSetting,
  type AllocationSettings,
  HAND_BACK_MINUTES_RANGE,
  readUpkeepScoreEnabled,
  setUpkeepScoreEnabled,
  UPKEEP_SCORE_SETTING,
  readHandBackMinutes,
  setHandBackMinutes,
  MatchingSettingError,
  OFFER_TIMEOUT_SETTING,
  OFFER_TIMEOUT_MINUTES_RANGE,
  setOfferTimeoutMinutes,
  readDayPlanSettings,
  readOfferTimeoutMinutes,
  readReviewUrl,
  readGooglePlaceId,
  setGooglePlaceId,
  GOOGLE_PLACE_ID_SETTING,
  setReviewUrl,
  REVIEW_URL_SETTING,
  reviewWords,
  isOpenableReviewUrl,
  readOutreachEnabled,
  setOutreachEnabled,
  OUTREACH_SETTING,
  HANDYCAM_SETTING,
  readHandycamEnabled,
  readSiteQuoteOwner,
  setSiteQuoteOwner,
  SITE_QUOTE_OWNER_SETTING,
  readHandycamStored,
  setHandycamEnabled,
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
  askToPutRight,
  completionBackstop,
  wordsToPutRight,
  confirmCustomerCompletion,
  revalidateCustomerCompletion,
} from './customer-completion';
export {
  manualQuoteVisit,
  suggestionReach,
  suggestTierDays,
  travelMilesOf,
  type QuoteDayDeps,
} from './quote-visit';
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
  sendAvailabilityNotice,
  sendQuoteWaitUpdate,
  type AvailabilityNoticeResult,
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
  imageForReading,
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
  heroPreviewPhoto,
  setHeroImage,
  prepareWorkExample,
  quoteShowcase,
  setBusinessReviews,
  WorkGalleryError,
  workExampleRead,
  workPreviewRead,
  workExampleStorageKey,
  workGalleryFiles,
  type WorkGalleryRefusal,
} from './work-gallery';
export { runDayMove, type DayMoveOutcome } from './day-move';
export { closeRetiredCards } from './retired-cards';
export { returnRetiredOfferThreads } from './retired-offer-threads';
export {
  addressAskWords,
  runAddressAsk,
  runAddressCheck,
  type AddressAskOutcome,
  type AddressCheckOutcome,
} from './service-address';
export {
  approveUnsentQuote,
  closeUnsentQuote,
  noteUndeliverable,
  readUnsentQuote,
  readUnsentQuotes,
  UNSENT_QUOTES,
  watchUnsentQuotes,
  type UnsentQuoteSend,
  type UnsentQuoteStanding,
} from './unsent-quotes';
export { WATCH_AGENT_ACTOR, WATCH_INTERVAL_MS, watchStuckWork } from './watch';
export {
  addFeedComment,
  feedPostView,
  FeedError,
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
  alertUnclaimed,
  attachClaimCheckout,
  barredUntil,
  bookUnpickedFlexible,
  holdsOrMayTake,
  instantPageFlexible,
  claimJob,
  leadOf,
  closeInstantCheckout,
  dropClaim,
  putBackOnFeed,
  eligibleHandymen,
  nobodyEligible,
  feedMine,
  feedPicksOf,
  instantBookingPaid,
  instantCheckoutTakes,
  instantDays,
  instantPagePriority,
  instantPageStart,
  instantPageToday,
  instantPageWhen,
  picksDiary,
  picksToday,
  jobOfPost,
  jobsToHandBack,
  handBackUntilOf,
  lapseOffer,
  PicksBookRefusal,
  PicksRefusal,
  quotePicksView,
  raiseIfNothingToBook,
  rehomeClaimHold,
  choosePicksAlerts,
  startInstantBooking,
  vetHandyman,
  type ChosenPicksAlert,
  type PicksAlertInput,
  type PicksHandyman,
} from './picks';
export { dayOnOffer, paidDayPicker, PaidDayUnavailableError, pickPaidDay } from './paid-day';
export { paidDayAskDied } from './booking-paid-day';
export { doorYesWait, earlyStartYesNeeded, runDoorWait } from './door-yes';
export { earlyStartFor, recordEarlyStartRequest, type EarlyStartRecorded } from './early-start';
export { answerGap, gapAskWords, lapseGap, offerGap, sendGapAsk } from './gaps';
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
export { videoForReading } from './video-poster';
export {
  addVisitRoom,
  attachRoomVideo,
  confirmRoomDraft,
  confirmVisitPhoto,
  doVisitWish,
  confirmVisitVideo,
  finishHomeVisit,
  handymanVisitView,
  openFindingRepair,
  prepareVisitPhoto,
  prepareVisitVideo,
  recordRoomDraft,
  roomClipToRead,
  saveVisitCheck,
  setVisitUpkeep,
  startHomeVisit,
  visitReport,
  type RoomClipToRead,
} from './home-visits';
export {
  addPaper,
  correctLetRooms,
  entriesUpdated,
  markEntryUpdated,
  papersOfLandlord,
  preparePaper,
  requirePlanHome,
  setHomeFacts,
} from './home-papers';
export { queueExpiringPapers, sendHomePaperNotice } from './home-paper-notice';
export {
  addHomeItem,
  homeFileOf,
  homeFilesOf,
  prepareItemPhoto,
  removeHomeItem,
  setHomePlace,
  type PhotoSigner,
} from './home-file';
export { bookOwnHomeVisit, ownBookableVisit } from './visit-booking';
export {
  answersLandlordAsk,
  draftLandlordChange,
  isPlainYes,
  landlordVisitDays,
  makeLandlordYes,
  type ChatFiles,
} from './landlord-changes';
export {
  addNextVisitWish,
  checkNextVisitWish,
  dismissWish,
  HomeIssueRefused,
  homeIssuesOf,
  issueRepairToPrice,
  markWishDone,
  openIssueRepair,
  recordHomeIssue,
  reopenSortedIssue,
  returnUndoneWishes,
  visitWishes,
  wishToNextVisit,
  type HomeIssueRow,
} from './home-issues';
export {
  agentDraftLines,
  mediaDescriptionsOf,
  quoteAgentInput,
  quoteAgentTools,
  readQuoteAgentJob,
  settledQuoteDraft,
  type PriorLines,
  type QuoteAgentJob,
  type QuoteIntakeLine,
} from './quote-agent-inputs';
export {
  customerHasBeenInTouch,
  latestFromCustomer,
  DeskQuoteDraftError,
  draftQuoteForOperator,
  fillQuoteJobsForOperator,
  type DeskQuoteDraftDeps,
} from './desk-quote-draft';
export {
  decideGasCard,
  deskGasCard,
  GasCardError,
  handymanGasCard,
  prepareGasCardPhoto,
  refuseUncheckedGasCard,
  sendGasCard,
  sendGasCardFromPhotos,
  sendGasCardRenewal,
  watchGasCards,
  type GasCardRefusal,
} from './gas-card';
export {
  OperatorPlacementError,
  placeVisit,
  recordOfflineJob,
  type OfflineJob,
  type PlacedVisit,
  type PlacementRefusal,
  type VisitPlacement,
} from './operator-placement';
export {
  heldBy,
  jobsOf,
  landlordOfParty,
  repairOf,
  repairsOf,
  invoiceOf,
  type JobRow,
  type Held,
} from './landlord-record';
export { myPlan, type MyPlanDeps } from './landlord-plan-view';
export { LANDLORD_HOMES_IN_FULL, landlordSummary } from './landlord-summary';

export { landlordRecapFacts, type HomeRecapFacts } from './landlord-recap';
export { issueLandlordRecap, landlordRecapOfLink, latestLandlordRecap } from './landlord-recap-link';
export {
  listMerchantBranches,
  MerchantBranchError,
  nearestBranch,
  prepareSupplierOrders,
  saveMerchantBranch,
  supplierCostingOf,
  supplierPartsFor,
  sweepSupplierOrders,
  withdrawSupplierOrders,
} from './supplier-orders';

// `closeCommitment` stays inside the package: a commitment closes only through the writer of the record
// that closed it (`syncCommitments` for a card), so no app or other package can close one on evidence that
// writer never checked.
export {
  acknowledgeCommitment,
  CommitmentRuleError,
  COMMITMENTS_ACTOR,
  holdCommitment,
  moveCommitment,
  openCommitment,
  reviseCommitment,
  readCommitments,
  toScreenObligation,
  type Commitment,
  type CommitmentInput,
} from './commitments';
export {
  CARD_DUE_MINUTES,
  COMMITMENTS_ACTIVE_FROM,
  cardDue,
  syncCommitments,
  URGENT_FROM,
  type CommitmentSyncResult,
} from './commitment-sync';
export { benEntries, type BenEntry } from './ben-cards';
export { chatOf, chatPausedForComplaint, openComplaintChats, syncComplaintPauses } from './complaint-pause';
export * from './growth-drafts';
export * from './growth-skill';
export * from './outreach';
export * from './team-skill';
export * from './team-paper';
export * from './page-records';
export * from './search-console';
export * from './maps-rank';
export * from './page-indexing';
export * from './treg';
export {
  handOnShutDay,
  heldPlaceIds,
  orderPlacesByStrategy,
  repackHeldPlace,
  repackHeldPlaces,
  type ShutDayCover,
} from './picks';
export { jobsNobodyCouldTake, type NobodyCouldTakeRow } from './nobody-could-take';
export { allocationWeek, type AllocationMeasure, type AllocationWeek } from './allocation-week';
export { firstToPrice, packerFits } from './day';
export { packedOrder, packerSettings, lastAtProperty } from './allocation';
export { placeAccepts, placesFor, type PlacesFor, type PlacesForInput } from './places';

export {
  bookedCustomerJobs,
  customerJobOf,
  filesSiteQuote,
  firstOfferHolder,
  holdSiteQuoteForBen,
  jobIsUpForClaim,
  markSiteQuotePriced,
  markSiteQuoteSent,
  openSiteQuote,
  recordSiteVideoWords,
  reportSiteQuote,
  sendSiteQuoteToBen,
  siteQuoteOf,
  siteQuoteToPrice,
  type SiteQuoteToPrice,
} from './site-quote';
