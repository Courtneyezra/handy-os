/**
 * @handy-os/quoting
 *
 * The pricing engine, the estimator, and quote versions. Owns the ONE PRICE WRITER: a price is
 * stored only by price-writer.ts. Every price it stores is one the engine computed, except
 * `recordImportedQuote`, which stores a price the current app already charged.
 *
 *   price / reprice          the engine: settings, the price list and the model are handed to it
 *   runEstimate              the estimator: it measures, and its belt refuses a price
 *   priceEstimate            an estimate, priced by the engine
 *   draftQuoteFromIntake     scoped job -> estimate -> engine -> the draft quote
 *   approveOrEditQuote       the operator approves, or changes time, materials and lines; the engine
 *                            recalculates. The assigned handyman only adds extra work found on site
 *   decideHeldQuote          the operator approves or declines what was held
 *   acceptOfferedQuote       the customer accepts extra work; it replaces the quote that stood
 *   declineOfferedQuote      the customer declines extra work; the quote that stood is untouched
 *   redraftAcceptedQuote     Ben redrafts an accepted quote whose work changed: a stale scope is
 *                            refused, and his redraft is offered beside the accepted price
 *   acceptedPriceOf          the price the customer accepted, whatever scope it describes
 *   withdrawOfferWithin      extra work nobody answered is closed when the job is finished
 *   priceFoundWorkWithin     extra work a handyman described is priced as new lines
 *   offerFoundWorkWithin     he sends Handy's price of it to the customer
 *   createQuoteLink          the address the customer opens the quote at
 *   recordQuoteOpened        the first open starts the version's price lock
 *   reissueQuote             a lapsed quote issued again: once at five per cent more, once renewed
 *   deliverApprovedQuote     the quote link, through the outbound gate, once a version is approved
 *   draftAgentQuote          the quote agent's draft (WP5), priced at the handyman's rate card, with
 *                            the date tiers' prices from config and, on a redraft, a diff
 *   recordImportedQuote      a price the current app already charged, stored as version 1 at cutover.
 *                            The engine does not recompute it. A draft can be repriced when someone
 *                            approves it; a price that was already sent stays, stood behind by a person
 *
 * See README.md for the rules and docs/pricing-provenance.md for where the engine came from.
 */
export {
  determineBookingModes,
  MAX_LINE_MINUTES,
  MAX_MATERIAL_QUANTITY,
  price,
  PricingRequestError,
  reprice,
  SkuResolutionError,
  UnknownMaterialError,
  type LabourBasis,
  type PriceDeps,
  type RepriceLine,
  type RepriceRequest,
  type SkuFailure,
} from './engine';
export {
  getLayoutTier,
  STANDARD_SIGNALS,
  type BatchDiscount,
  type BookingMode,
  type ContextualSignals,
  type GuardrailSummary,
  type JobLine,
  type LayoutTier,
  type MaterialRequest,
  type PricedLine,
  type PricedMaterial,
  type PricedSku,
  type PricedTotals,
  type PriceRequest,
  type PriceResult,
  type PricingAdjustmentFactor,
  type PropertyContext,
  type QuoteMessaging,
} from './engine-types';
export {
  FALLBACK_MINUTES,
  isFallbackLine,
  MODEL_FALLBACK_REASON,
  priceEstimate,
  type LineSuggestion,
  type PricedEstimate,
  type PriceEstimateInput,
} from './estimate-pricing';
export {
  buildEstimatorBelt,
  EmptyIntakeError,
  ESTIMATOR_FAILED_PREFIX,
  ESTIMATOR_SYSTEM,
  estimateOrFallback,
  fallbackEstimate,
  findMoneyInText,
  findPriceFields,
  foldEstimateLines,
  historyRange,
  HISTORY_MIN_SAMPLES,
  runEstimate,
  toJobCategory,
  type EstimateDeps,
  type EstimateJob,
  type EstimateLine,
  type EstimateTimeSource,
  type IntakeLine,
  type LineSku,
  type QuoteEstimate,
} from './estimator';
export {
  OutputLimitError,
  type AgentRunner,
  type AgentRunRequest,
  type AgentRunResult,
  type AgentTool,
  type ModelClient,
  type ModelTask,
  type StructuredRequest,
} from './model';
export {
  deliverApprovedQuote,
  deliverQuoteNow,
  quoteFallbackWords,
  QUOTE_QUESTIONS_LINE,
  instantPriceLine,
  instantWhenWords,
  NO_DATES_ONLINE,
  PRIORITY_ONLY_ONLINE,
  TODAY_ONLY_ONLINE,
  pageDayWords,
  type InstantPageStart,
  type InstantPageStartReader,
  unsentApprovedVersion,
  type DeliveredQuote,
  type QuoteMessageComposer,
  type QuoteMessageFacts,
  type QuoteChatLine,
  retryApprovedQuoteLink,
  sendQuoteLinkAgain,
  QUOTE_LINK_RETRY_DELAY_MS,
  type QuoteLinkOutcome,
  QUOTE_LINK_UNREAD_MAX_DELAY_MS,
  quoteLinkWasSent,
  quoteLinksWereSent,
  requeueRefusedQuoteLink,
  lastSentQuote,
  backfillQuotedStages,
  quoteLink,
  publicSiteOriginOf,
  quoteSendReach,
  requeueQuoteFollowUps,
  raiseRepairHomeGone,
  type DeliverQuoteInput,
} from './deliver-quote';
export { queueQuoteFollowUps, quoteFollowUpJobKey } from './follow-up-queue';
export { recordPriceFirst, type PriceFirstReading } from './price-first';
export {
  landlordQuoteOf,
  landlordQuoteWords,
  queueLandlordReminders,
  recordTenantDays,
  repairsAwaitingLandlord,
  answersRepairPrice,
  LANDLORD_REMINDERS_OVER_MS,
  tenantDayWords,
  unansweredLandlordSince,
  type LandlordQuote,
  type RepairAwaitingLandlord,
} from './tenant-quote';
export {
  customerWroteAfter,
  followUpOffersCall,
  followUpUrgencyOf,
  priceFocusedOf,
  urgencyOfCases,
  houseRulesOf,
  quoteFollowUpsSent,
  quotePageStepsOf,
  quoteReachOf,
  SPOKE_TO_US_SECONDS,
  spokeToUs,
} from './follow-up-record';
export {
  quoteFirstArrival,
  quoteFirstSentAt,
  quoteQuietness,
  unbookedQuotesSent,
  type UnbookedQuote,
} from './quiet-quotes';
export {
  AFTER_PAGE_STEP_MS,
  dayThreeFollowUpDue,
  firstFollowUpDue,
  type FollowUpUrgency,
  FOLLOW_UP_DEFERRAL_MS,
  FOLLOW_UP_LATE_LIMIT_MS,
  FOLLOW_UP_WINDOW_MARGIN_MS,
  nextSociable,
  RECENT_MESSAGE_FROM_US_MS,
  RECENT_PAGE_STEP_MS,
  secondFollowUpDue,
} from './follow-up-times';
export {
  acceptOfferedQuote,
  acceptOfferedWithin,
  approveForPicks,
  endReviewHold,
  heldForTenantsHome,
  priceDraft,
  sendHandyPrice,
  passUnheldPrice,
  releaseHeldPrice,
  reviseHeldPrice,
  approveOrEditQuote,
  PICKS_APPROVER,
  decideHeldQuote,
  declineOfferedQuote,
  declineUnsentQuote,
  declineOfferedWithin,
  draftQuote,
  keptLinesPriced,
  quoteAsPicked,
  startManualQuote,
  redraftAcceptedQuote,
  type AcceptedRedraft,
  type AcceptedRedraftInput,
  writeMakeSafeQuote,
  MAKE_SAFE_LINE_KEY,
  type MakeSafeQuote,
  assertManualDraftAllowed,
  manualDraftOf,
  loadManualStanding,
  manualQuoteJobsOf,
  manualQuoteOpen,
  ManualQuoteConflictError,
  JobNotFoundError,
  PRICING_ENGINE,
  QuoteAlreadyAcceptedError,
  QuoteEditRejectedError,
  QuoteNotLapsedError,
  QuoteVersionNotFoundError,
  recordImportedQuote,
  importedLinesToRefile,
  refileImportedLine,
  type LineToRefile,
  reissueQuote,
  ReissueSpentError,
  StaleQuoteVersionError,
  StaleQuoteScopeError,
  QuoteInputPendingError,
  assertQuoteScopeCurrent,
  reviewQuoteScope,
  EXTRA_APPROVER,
  priceFoundWorkWithin,
  offerFoundWorkWithin,
  type FoundLines,
  type FoundWorkVersion,
  withdrawOfferWithin,
  type ApproveOrEditInput,
  type DraftQuoteDeps,
  type DraftQuoteInput,
  type HeldDecision,
  type HeldDecisionInput,
  type OfferedDecision,
  type OfferedDecisionInput,
  type QuoteDecision,
  type ImportedQuote,
  type ImportedQuoteLine,
  type ReissuedQuote,
  type ReissueInput,
  type ManualQuoteInput,
  type ManualQuoteVisit,
} from './price-writer';
export { previewManualQuote, sendManualQuote, sentAndUnopenedIn } from './manual-quote';
export {
  handymanPayOf,
  labourPayOf,
  workPayOfVersion,
  type PayLine,
  type WorkPay,
  type WorkPayLine,
} from './pay';
export {
  DEFAULT_LONE_VISIT_FLOOR_PENCE,
  LONE_VISIT_SETTING_KEYS,
  readLoneVisitSettings,
  setLoneVisitSetting,
} from './lone-visit';
export { refuseUnderFloorLoneDate } from './lone-floor';
export { APPROVED_CLAIMS, BANNED_PHRASES, MODEL_FALLBACK_MULTIPLIER } from './pricing-model';
export { namesAnotherGuaranteePeriod } from './guarantee';
export {
  getCategoriesByModel,
  getPricingConfig,
  getPricingModel,
  PRICING_MODELS,
  type FixedTier,
  type PricingModel,
  type PricingModelConfig,
} from './pricing-models';
export {
  BEFORE_BOOKING,
  businessOfQuoteLinkToken,
  createQuoteLink,
  findQuoteLink,
  findQuoteLinkForJob,
  loadPriceLock,
  quoteLinkStandingOf,
  type QuoteLinkStanding,
  newQuoteLinkToken,
  QuoteNotFoundError,
  recordQuoteOpened,
  type PriceLock,
  type QuoteLink,
} from './quote-links';
export { profileRates, type HandymanRates, type HandymanRatesReader } from './rates';
export {
  handymanEditLimits,
  validateQuoteEdit,
  type AddedLine,
  type EditValidation,
  type LineEdit,
  type QuoteEdit,
} from './quote-edit';
export {
  acceptedPriceOf,
  findEngineDraft,
  listHeldQuoteVersions,
  loadCurrentQuoteVersions,
  loadQuoteForJob,
  readQuoteForJob,
  loadQuoteVersion,
  loadQuoteVersions,
  scopeReviewLineTitles,
  onSiteMinutes,
  longestPickMinutes,
  partsAsTimed,
  type AcceptedPrice,
  type DraftedQuote,
  type JobQuote,
  type QuoteLineView,
  type QuoteVersionView,
} from './quotes';
export {
  CATEGORY_RATES,
  getAllCategories,
  getReferencePrice,
  type CategoryRate,
  type ReferenceRate,
} from './reference-rates';
export {
  draftQuoteFromIntake,
  type DraftFromIntake,
  type DraftFromIntakeDeps,
  type DraftFromIntakeInput,
} from './route';
export {
  DEFAULT_PRICING_SETTINGS,
  loadPricingSettings,
  PRICING_SETTING_NAMES,
  PRICING_SETTING_PREFIX,
  pricingSettingKey,
  PricingSettingError,
  resolvePricingSettings,
  setPricingSetting,
  type PricingSettings,
  type ResolvedPricingSettings,
} from './settings';
export {
  createSkuLookupFrom,
  loadSkuLookup,
  resolveServiceSku,
  type MaterialSku,
  type ResolvedServiceSku,
  type ServiceSku,
  type SkuLookup,
} from './sku';

export {
  dateRouteChosenOf,
  dateRoutePayPence,
  eveningChosenOf,
  eveningMoveOf,
  eveningFeeOf,
  type EveningChosen,
  payAtRateCard,
  payAtTiers,
  giftPayOf,
  payOf,
  payRateCardOf,
  payTiersOf,
  labourAsPriced,
  ownPriceOf,
  type OwnPriceRecord,
  type DateRouteChosen,
} from './pay';
export {
  setFastTrackOnce,
  fastTrackLineOf,
  fastTrackOf,
  instantFastTrackPrice,
  isFastTrackLine,
  isFixedPriceCoverLine,
  isInstantFeeLine,
  isEveningFeeLine,
  instantFeeLinesOf,
  type FastTrack,
  type InstantFastTrackPrice,
  guideRangeOf,
  instantPriceOf,
  judgeInstantPrice,
  NoQuoteToOverrideError,
  overrideInstantPrice,
  quotePricedBy,
  type QuotePricedBy,
  type GuideRange,
  type InstantJudgementInput,
  type InstantPrice,
} from './picks';
export {
  awaitsRelease,
  dearestPickPence,
  jobAwaitsReview,
  quoteReviewReasons,
  foundWorkReviewReasons,
  keepAnEyeOf,
  reviewOf,
  reviewReleasedAt,
  type QuoteReview,
} from './review';
export {
  withdrawOwnPrice,
  type OwnPriceDecision,
  draftAgentQuote,
  sameCharge,
  repriceableVersion,
  waitingRevision,
  withdrawRevision,
  storedAgentDraft,
  decideQuoteLines,
  redactQuoteVersionWords,
  type QuoteWordsRedaction,
  QuoteLinesFixedError,
  type QuoteLinesDecision,
  addServiceOptionLines,
  addServiceOptionLinesAfterBooking,
  recordDateRouteChoice,
  recordEveningMove,
  type ServiceOptionsChoice,
  setQuoteFlexDays,
  renewQuoteFlexDays,
  retainQuoteFlexDays,
  QUOTE_AGENT,
  type AgentDraftInput,
  type AgentDraftLine,
} from './price-writer';
export {
  materialsCatalogue,
  searchMaterialsCatalogue,
  openQuestionsOf,
  priorAttempt,
  similarPastQuotes,
  skuCodeOf,
  skuRef,
  type CatalogueEntry,
  type PastQuoteRead,
  type PriorAttemptRead,
} from './agent-reads';
export {
  assertAcceptedCommercialEnvelope,
  bandedDays,
  dateRouteEntry,
  dateTierEntry,
  flexConfigForPricing,
  flexDaysOf,
  flexOptionsFor,
  flexOptionsOf,
  keptTierPrice,
  priorityTierEntry,
  routeBanded,
  routeBandFor,
  type FlexDay,
  type FlexDays,
  type FlexOption,
  type FlexOptions,
} from './flex-options';
export {
  chargeQuoteChoice,
  shownPrice,
  steppedCharge,
  DayUnpricedError,
  GiftOnLoneDateError,
  TierUnavailableError,
  type ChargedChoice,
} from './choice-charge';
export { flexibleSaleAllowed } from './flexible-sale';
export { cueKeysOfVersion } from './cue-lines';
export { daytimeOnly, priorityPlaces, priorityReachEnds, tierDays, type TierDaysRule } from './date-tiers';
export {
  DEFAULT_FLEX_CONFIG,
  DEFAULT_PRICE_CARD,
  DEFAULT_RATE_CARD,
  FlexConfigSchema,
  EmergencyRateSchema,
  loadDefaultRateCard,
  loadPayTiers,
  loadStoredRateCard,
  PayTiersSchema,
  loadEmergencyRate,
  loadFlexConfig,
  loadPriceCard,
  loadPriceFactors,
  PriceCardSchema,
  loadPriceBandPercent,
  loadFastTrackConfig,
  loadEveningFeePence,
  loadEveningPriorityFeePence,
  DEFAULT_EVENING_FEE_PENCE,
  DEFAULT_EVENING_PRIORITY_FEE_PENCE,
  DEFAULT_FAST_TRACK_CONFIG,
  FastTrackConfigSchema,
  type FastTrackConfig,
  loadQuoteDrafter,
  loadWelcomeGiftConfig,
  DEFAULT_WELCOME_GIFT,
  loadServiceOptionsConfig,
  DEFAULT_SERVICE_OPTIONS,
  ServiceOptionsConfigSchema,
  type ServiceOptionRuleConfig,
  type ServiceOptionsConfig,
  PriceFactorInputsSchema,
  PriceFactorsConfigSchema,
  PriceFactorsSettingSchema,
  QUOTE_DRAFTERS,
  DEFAULT_QUOTE_PAGE,
  loadQuotePageConfig,
  loadMeasuringAgentConfig,
  loadServiceTestStartedAt,
  lockWebsiteTests,
  loadWebsiteTestsConfig,
  loadCustomerPriceConfig,
  loadBusinessReviews,
  loadWorkGallery,
  loadHeroImage,
  loadTeam,
  loadQuoteVideos,
  loadQuoteSendWait,
  DEFAULT_QUOTE_SEND_WAIT,
  type QuoteSendWait,
  loadSecondFollowUpEnabled,
  QuotePageConfigSchema,
  QuotingSettingError,
  QUOTING_SETTING_KEYS,
  setQuotingSetting,
  WelcomeGiftConfigSchema,
  type EmergencyRateSetting,
  type QuoteDrafter,
  type QuotePageConfig,
  type QuotingSettingKey,
  type WelcomeGiftConfig,
} from './quote-agent-settings';
export {
  quotePageVariation,
  quotePageVariationFor,
  recordQuotePageInteraction,
  wayOfChoice,
} from './quote-page';
export {
  endOfferNow,
  readLiveOffer,
  loadOfferByKey,
  lockOffers,
  readOffers,
  readOfferFilledWords,
  setOfferFilledWords,
  offerKeyOfJob,
  OffersSettingError,
  setOffers,
  tagJobWithOffer,
} from './offers';
export {
  grantWelcomeGift,
  hadWelcomeOrPaidJob,
  welcomeGiftOffer,
  welcomeGiftPool,
  WelcomeGiftUnavailableError,
  type WelcomeGiftOffer,
  type WelcomeGiftOption,
} from './welcome-gift';
export { agreedLinesOf, agreementsOf, laterAgreements, type AgreedLine, type Agreement } from './agreements';
export {
  isServiceOptionLine,
  priceServiceOptions,
  SERVICE_OPTION_CATEGORY,
  serviceOptionLineKey,
  serviceOptionOfLine,
  serviceOptionQuotedLines,
  addedAfterBooking,
  optionsAddedAfterBooking,
  optionWorkPence,
  recordedServiceOptions,
  serviceOptionsLeft,
  serviceOptionsOffered,
  TENANT_REPAIR_INCLUDED,
  serviceOptionVatRateBps,
  ServiceOptionUnavailableError,
  type PricedServiceOption,
  type ServiceOptionOffered,
} from './service-options';
export { rateCardFor, setHandymanRateCard, type RateCardRead } from './rate-cards';
export {
  countSkip,
  MaterialImportConflictError,
  recordMaterialImport,
  SUPPLIER_CODE_PREFIX,
  supplierSkuCode,
  suppliesGroup,
  type CrawlStep,
  type ImportRunInput,
  type ImportRunResult,
  type SkipCounts,
  type SupplierProduct,
} from './materials/catalogue-import';
export {
  importTradePriceList,
  MATERIALS_IMPORT_ACTOR,
  materialsImportRunAt,
  nextMaterialsImportOn,
  runScrewfixImport,
  screwfixCrawlPlan,
  screwfixRunKey,
  type ScrewfixImportSlice,
} from './materials/imports';
export {
  createScrewfixApify,
  normaliseScrewfixItem,
  SCREWFIX_ACTOR,
  SCREWFIX_ACTOR_START_USD,
  SCREWFIX_OVERVIEW_ITEM_USD,
  ScrewfixApifyError,
  screwfixApifyFromEnv,
  type ScrewfixActorLimits,
  type ScrewfixActorTarget,
  type ScrewfixApify,
  type ScrewfixApifyOptions,
  type ScrewfixRunState,
} from './materials/screwfix-apify';
export {
  DEFAULT_MATERIALS_SETTINGS,
  DEFAULT_SCREWFIX_CATEGORIES,
  DEFAULT_SEED_KEYWORDS,
  DEFAULT_SOURCING,
  loadMaterialsSettings,
  materialsSettingKey,
  MaterialsSettingError,
  MATERIALS_SETTING_NAMES,
  resolveMaterialsSettings,
  setMaterialsSetting,
  type MaterialsSettings,
  type ResolvedMaterialsSettings,
  type ScrewfixCategory,
  type SeedKeyword,
} from './materials/settings';
export {
  parseCsv,
  poundsToPence,
  readTradePriceList,
  TRADE_PRICE_LIST_COLUMNS,
  TradePriceListError,
  type TradePriceListColumn,
  type TradePriceListOptions,
  type TradePriceListRead,
} from './materials/trade-price-list';
export {
  priceCardOfRateCard,
  priceLinesAtPriceCard,
  tvMountMinimumPence,
  settingsVersionOf,
  type RateCardFactors,
  type RateCardLine,
  type RateCardTotals,
  type RecordedPriceFactor,
} from './rate-card-pricing';
export { priceFactorInputsFor, type PricingContext } from './price-factor-inputs';

export { emergencyChargeLines } from './emergency-charge';

export * from './economics';

export { recordCheckoutEconomics } from './price-writer';
export * from './commercial-policy';
export {
  jobMaterialsOf,
  materialRef,
  materialsMarkupBpsOf,
  quotedMaterialsOf,
  type JobMaterialItem,
  type JobMaterialsLine,
} from './job-materials';
export { materialSourceOf } from './engine-types';
export {
  callbackList,
  type OwedCallback,
  closeRingItem,
  raiseRingItems,
  ringContext,
  ringList,
  ringWeek,
} from './ring-list';
export {
  AGENT_MATURE_DAYS,
  AGENT_WINDOW_DAYS,
  MeasuringAgentEditRefused,
  editMeasuringAgent,
  measuringAgentView,
  planMeasuringAgent,
  readMeasuringAgentLog,
  runMeasuringAgent,
} from './measuring-agent';
export {
  CustomerPriceEditRefused,
  cellOf,
  customerPriceInput,
  customerPriceView,
  editCustomerPrice,
  runCustomerPrice,
} from './customer-price';
export { agentGroupOf, pictureWord, pictureWords, readQuoteOutcomes, testsRunning } from './quote-outcomes';
