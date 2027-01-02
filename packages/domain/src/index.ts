/**
 * @handy-os/domain
 *
 * Pure business rules with no IO: the pricing engine's arithmetic (guardrails, structural cost
 * buckets, materials, the deposit rule, VAT), the job's time allowances, the handyman's envelope
 * and the figure of his pay. The price lock and what a reissue does to a price are here too, and
 * the job's state machine (`transition`), the scoping gate with its precision metric (`gate`,
 * `reopenGate`, `gatePrecision`), and the autonomy ladder's arithmetic (`ladderMetrics`,
 * `promotionHolds`), the rules of a home visit (`home-visit.ts`), and the customer context reading (`readCustomerContext`), which never reaches a
 * price. Slot composition, fees and pay tiers are later changes.
 * Imports no workspace package and no node builtin.
 */
export * from './booking-ways';
export * from './cue-lines';
export * from './contribution';
export * from './call-transcript';
export * from './home-visit';
export {
  allocateBucketsToLines,
  computeStructuralBuckets,
  evaluateBracketCeiling,
  foldDeltaIntoLines,
  pickTravelFeePence,
  type CostBucketConfig,
  type LineBracket,
  type PriceBuckets,
  type StructuralBucketInput,
  type TravelBand,
} from './cost-buckets';
export {
  clusterByDistrict,
  DEFAULT_DAY_AIM_PENCE,
  DEFAULT_DAY_PLAN_SETTINGS,
  DEFAULT_GROUPED_DAYS_FIRST,
  DEFAULT_MAX_DRIVE_MINUTES,
  estimatedPayPence,
  FULL_DAY_WORK_MINUTES,
  FULL_WORKING_DAY,
  insertionScore,
  locationKey,
  orderSuggestedDays,
  OUTSIDE_ROUTING_PROVIDER,
  parsePostcode,
  planDay,
  postcodeDistrict,
  rankByAim,
  type DatedDay,
  type DayPlan,
  type DayPlanSettings,
  type DayShape,
  type DayStop,
  type DriveTable,
  type HandymanFit,
  type InsertionScore,
  type PlannedStop,
  type WorkPeriod,
} from './day-plan';
export {
  insertOrdered,
  walkDay,
  type DayTimeline,
  type OrderedInsertion,
  type TimelineBreach,
  type TimelineStop,
  type TimelineVisit,
} from './day-timeline';
export {
  COMPLETION_SIGNOFF,
  completionGate,
  type CompletionInput,
  type CompletionLeftover,
  type CompletionPhoto,
  type CompletionSignOff,
} from './completion-gate';
export {
  carriesDirectContact,
  findContactDetails,
  withoutContactDetails,
  type ContactDetail,
  type ContactDetailKind,
} from './contact-details';
export {
  contextBand,
  CUSTOMER_CONTEXT_RULES,
  protectedDetailIn,
  readCustomerContext,
  type AxisReading,
  type ContextBand,
  type ContextEvidence,
  type ContextRule,
  type CustomerContextReading,
  type CustomerContextRules,
} from './customer-context';
export { depositFor } from './deposit';
export {
  CANCELLATION_PERIOD_DAYS,
  cancellationPeriodEnds,
  needsEarlyStartYes,
  type EarlyStartAudience,
  type EarlyStartWay,
} from './early-start';
export {
  checkFlexChoice,
  type FlexChoiceCheck,
  type FlexChoiceRule,
  type FlexDayChoice,
} from './flex-choice';
export {
  allowedMinutes,
  checkEnvelope,
  DEFAULT_MAX_STEPS,
  DEFAULT_TIME_STEPS,
  stepMinutesFor,
  type EnvelopeBreach,
  type EnvelopeInput,
  type EnvelopeLine,
  type EnvelopeResult,
  type TimeStepBand,
} from './envelope';
export {
  applyPerLineGuardrails,
  EMERGENCY_CEILING_MULTIPLIER,
  STANDARD_CEILING_MULTIPLIER,
  type GuardrailInput,
  type GuardrailOutcome,
  type Urgency,
} from './guardrails';
export {
  materialsAtMargin,
  materialsCostPence,
  receiptOverspendPence,
  type MaterialQuantity,
} from './materials';
export {
  DEFAULT_FILL_FIRST_BELOW_PERCENT,
  FAIRNESS_HORIZON_DAYS,
  FILL_FIRST_RANK_WEIGHTS,
  MAX_RATING,
  MIN_RATING,
  offerRankScore,
  rankForOffer,
  rankingWeights,
  ROUTE_AIM_SHARE,
  routeFit,
  SHARED_RANK_WEIGHTS,
  type OfferRankInput,
  type OfferRankScore,
  type OfferRankWeights,
} from './offer-rank';
export {
  ALLOCATION_STRATEGIES,
  bandRankOf,
  DEFAULT_ALLOCATION_STRATEGY,
  packerOrder,
  type AllocationStrategy,
  type PackerCandidate,
  type PackerOptions,
  type RouteBandRank,
  bestPlace,
  placeOrder,
  type PackerPlace,
} from './packer-order';
export { teamSplits, type SplitHandyman, type SplitLine, type TeamSplit } from './team-split';
export { formatPence, priceStepDropPence, roundToWholePounds, totalAfterPriceStep } from './money';
export { handymanPayPence, welcomeGiftPayPence } from './pay';
export {
  DEFAULT_PAY_TIERS,
  PAY_SHARE_BASES,
  PAY_TIERS,
  payTierOf,
  tierLinePay,
  tierPay,
  type PayShareBasis,
  type PayTier,
  type PayTierRule,
  type PayTiersConfig,
  type TierPay,
  type TierPayLine,
  type TierPayMethod,
} from './pay-tiers';
export {
  nextReissue,
  priceLockExpiry,
  priceLockHours,
  priceLockState,
  REISSUE_UPLIFT_BPS,
  reissuedTotalPence,
  type PriceLockState,
  type ReissueKind,
} from './price-lock';
export { allocateAllowance, labourBandFromMinutes, scaleLabourToMinutes } from './time-allowance';
export { assignVariant, assignWeightedVariant, stableBucket } from './variation';
export * from './measuring-agent';
export * from './customer-price';
export { VAT_STANDARD_RATE_BPS, vatWithin } from './vat';
export { validateCompletion } from './completion-validation';
export {
  allowedMoves,
  isTerminalStage,
  JOB_STAGE_MOVES,
  JOB_STAGE_ORDER,
  stageMoveAllowed,
  TERMINAL_STAGES,
  transition,
  validateMove,
  type Move,
  type MoveOutcome,
  type StageTransition,
  type TransitionOutcome,
  type TransitionRefusal,
  type TransitionStage,
} from './transition';
export {
  listedValue,
  newBuildSaid,
  tradeDetailsAsked,
  categoryRule,
  gate,
  gateFieldSlug,
  hiddenDetails,
  resolveGateFieldKey,
  isOpenGateField,
  assumedFields,
  questionAbout,
  listedJobs,
  questionBudgetOf,
  ADDED_JOB_QUESTIONS,
  OPEN_FIELD_VALUES,
  reopenGate,
  requiredFields,
  acceptedFields,
  jobFieldKey,
  invalidatedJobFields,
  type GateBriefField,
  type GateBriefInput,
  type GateCategoryRule,
  type HiddenDetails,
  type GateEvidence,
  type GateFieldRule,
  type GateMissingField,
  type GateNext,
  type GateReason,
  type GateReopen,
  type GateReopenResult,
  type GateResult,
  type GateRules,
  type TradeDetailRule,
  type ListedJob,
  type QuoterOpenQuestion,
} from './gate';
export {
  gatePrecision,
  quoteEditSeverity,
  type GatePassOutcome,
  type GatePrecision,
  type GatePrecisionTally,
  type QuoteEditSeverity,
  type QuoteSnapshot,
} from './gate-precision';
export {
  PRICE_FIRST_LINES,
  priceFirstComparison,
  type PriceFirstQuestion,
  type PriceFirstTally,
} from './price-first';
export {
  labourAtRate,
  lineMaterialsAtMarkup,
  lineMaterialsCost,
  materialAtMarkup,
  priceAtRateCard,
  type RateCard,
  type RateCardLineInput,
  type RateCardLinePrice,
  type RateCardMaterial,
  type RateCardPrice,
} from './rate-card';
export {
  areaOf,
  DEFAULT_PRICE_FACTORS,
  JOB_ACCOUNT_TYPES,
  lineHourlyPence,
  NO_FACTOR_INPUTS,
  NO_PRICE_FACTORS,
  PRICE_FACTOR_NAMES,
  PRICE_FACTOR_PIPELINE,
  PRICE_FACTOR_VERSIONS,
  PriceFactorVersionError,
  priceFactorBasis,
  priceWithFactors,
  replayPriceFactors,
  withAlternatives,
  tierCapacityDiscounts,
  type FactorLineInput,
  type FactoredLinePrice,
  type FactoredPrice,
  type JobAccountType,
  type JobContextRule,
  type PriceCard,
  type PriceFactorAdjustment,
  type PriceFactorAlternative,
  type PriceFactorBasis,
  type PriceFactorEntry,
  type PriceFactorEntryName,
  type PriceFactorInputs,
  type PriceFactorName,
  type PriceFactorsConfig,
  type PriceFactorStage,
  type TierCapacityBound,
} from './price-factors';
export {
  serviceOptionEntry,
  serviceOptionPence,
  type ChosenServiceOption,
  type ServiceOptionRule,
} from './service-options';
export {
  diffChangesAnything,
  diffQuoteVersions,
  type Change,
  type DiffableLine,
  type DiffableMaterial,
  type DiffableVersion,
  type LineChange,
  type QuoteDiff,
} from './quote-diff';
export {
  lineCategory,
  mountsTv,
  saysWeSupply,
  onlyHandymanSupplies,
  saysCustomerSupplies,
  tvExtraLines,
  chargedOnTopOfTvMount,
  type LineWords,
} from './quote-line-rules';
export {
  EVENING_LONGEST_JOB_MINUTES,
  fitsEvening,
  flexTierPrices,
  visitExtraPence,
  routeBandLabel,
  publicRouteBand,
  routeBandOf,
  tierDiscountLabel,
  tierPremiumLabel,
  tierPremiumPence,
  type FlexChooser,
  type FlexConfig,
  type FlexTierPrice,
  type FlexTierRule,
  type RouteBand,
  type RouteBandKind,
  type RouteBands,
  type TierPremium,
} from './flex';
export {
  demotionDue,
  isRegression,
  ladderMetrics,
  PROMOTION,
  promotionHolds,
  type LadderDecision,
  type LadderMetrics,
  type LadderVerdict,
} from './ladder';

export { normalisePhoneCandidate, isDramaNumber } from './phone';
export {
  HOME_LINE_PROBLEMS,
  parseHomeList,
  parseTypedAddress,
  type HomeLine,
  type HomeLineProblem,
  type TypedAddress,
  type TypedTenant,
} from './home-list';
export {
  byNextCall,
  LANDLORD_CALL_REASONS,
  nextLandlordCall,
  type LandlordCall,
  type LandlordCallReason,
  type LandlordContact,
} from './landlord-calls';

export * from './transcription-cost';

export * from './sku-auto-send';
export * from './commercial-pricing';
export * from './customer-window';
export * from './tenant-days';
export {
  INSTANT_LINE_CONFIDENCE,
  judgeInstantPrice,
  type InstantJudgedReason,
  priceBand,
  type PriceBand,
  OWN_TIMES_MOVE_PAY,
  OWN_TIMES_SIZE_DIARY_HOLD,
} from './own-price';
export { FAST_TRACK_MAX_PREMIUM_BPS, fastTrackPremiumPence } from './fast-track';
export {
  givesAreaMeasurement,
  REVIEW_JOBS_FROM,
  REVIEW_LINES_FROM,
  reviewReasons,
  type ReviewHoldInput,
  type ReviewReason,
} from './review-hold';
export * from './feed-job';
export { usualDaysWords, type UsualDay } from './usual-days';
export { daytimeHours, EVENING_HOURS } from './evening';
export {
  coverageOf,
  placeKey,
  outwardCodeOf,
  serviceAreaProblems,
  type Coverage,
  type CoverageStatus,
  type ServiceAreaShape,
} from './service-area';
export * from './landlord-sees';
export * from './landlord-plan';
export * from './ring-due';
export * from './rental-database';
export * from './gas-card';
export * from './customer-character';
