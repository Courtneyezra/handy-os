/**
 * @handy-os/desk
 *
 * The conversation record and everything that keeps a reply safe without calling a model: the case
 * file (one per job, with every party on it), the stores it lives behind (in memory, and the durable
 * one over the database), the lexicon, the eleven
 * guards, the internal-strings census, the fixed lines, the bubble renderer and the call offer.
 * The model layer, the router, the specialists and the turn loop that use them are @handy-os/agents.
 */
export * from './call-offer';
export * from './call-situation';
export * from './case-file';
export * from './context-marks';
export * from './customer-context';
export * from './dashes';
export * from './database-store';
export * from './evenings';
export * from './desk-types';
export * from './exceptions';
export { readRefundLimit, RefundLimitError, setRefundLimit } from './refund-limit';
export * from './communication-recovery';
export * from './spam-sender';
export * from './model-retry';
export * from './strict-handoffs';
export * from './fixed-lines';
export * from './guards';
export * from './handyman-naming';
export * from './safety-lines';
export * from './hold-reasons';
export * from './identity';
export * from './knowledge-base';
export * from './offers';
export * from './business-policy';
export * from './setting-proposals';
export * from './lift-stop';
export * from './stop-resume';
export * from './tailoring';
export * from './internal-strings';
export * from './lane-matchers';
export * from './lane-registry';
export * from './lexicon';
export * from './person-context';
export * from './person-reply';
export * from './planned-send';
export * from './record-types';
export * from './render';
export { isWrapUp, repeatedSentences, saidSinceLastQuestion, withoutSentences } from './repeat';
export * from './route-types';
export * from './sign-off';
export * from './sms';
export * from './store';
export * from './thread-hold';
export * from './staff-suggestion';
export * from './staff-return';
// The desk's trace is OpenTelemetry (@handy-os/telemetry); the names the desk's callers used are kept here.
export {
  note,
  span,
  SPAN_KINDS,
  SPAN_TEXT_MAX,
  TRACE_SPANS_MAX,
  TraceCollector,
  traceLabel,
  traceValue,
  tracing,
  withTrace,
  withTraceAttributes,
  type SpanFields,
  type SpanHandle,
  type SpanKind,
  type TraceSpan,
} from '@handy-os/telemetry';
export * from './trace-notes';
export * from './turn-window';
export * from './uk-clock';

export * from './enquiry-projection';
export * from './postcode-locations';
export * from './quote-start';
export * from './tenant-home';
export * from './landlord-home';
export * from './let-home-work';
export * from './quote-readiness';
export * from './evidence-first-ask';
export * from './scoping-call-route';
export * from './scoping';
export {
  readDecisionLog,
  readGrowthDecisions,
  type GrowthDecisionEntry,
  recordAgentDecision,
  reviewAgentDecision,
  type AgentDecision,
  type DecisionLogEntry,
  type DecisionReview,
} from './decision-log';
export {
  GATE_ACTIONS,
  closeCaseGateReopen,
  markCaseScoped,
  QUOTER_REOPENS_PER_CASE,
  quoterReopensSpent,
  readGatePrecision,
  recordGateDecision,
  reopenAnswers,
  reopenCaseGate,
  type GateAction,
  type GateDecision,
  type GatePrecisionWindow,
  type MarkScopedOutcome,
  type MarkScopedRefusal,
} from './gate';
export {
  AutonomyChangeRefusedError,
  autonomyLevel,
  caseSegment,
  demoteAction,
  demoteOnRegression,
  lockAutonomy,
  promoteAction,
  readLadder,
  readLadderDecisions,
  type LadderChange,
  type LadderEntry,
  type LadderRung,
} from './ladder';
export {
  readReviewSample,
  readReviewByAction,
  readReviewThread,
  recordReview,
  REVIEW_MORE,
  REVIEW_SAMPLE,
  ReviewRefusedError,
  type ReviewInput,
  type ReviewThread,
} from './review-capture';
export {
  JobStageRefusedError,
  transitionJobStage,
  type TransitionInput,
  type TransitionResult,
} from './transition';
export type { ThreadHoldChange, ThreadHoldResult, ThreadHoldState, ThreadHolds } from './thread-hold';
export {
  loadStateConfig,
  putStateConfig,
  StateConfigRefusedError,
  stateConfigFor,
  syncStateConfig,
} from './state-config';
export { leadStateOf } from './lead-state';

export { threadHolds } from './thread-hold';

export * from './requests';

export * from './pending-input';

export { isInServiceArea } from './business-policy';

export * from './transcription';
export { emergencyDelivery } from './emergency-delivery';

export * from './customer-picture';
export * from './whose-place';
export * from './sku-auto-send-policy';

export { readJobEvents, eventPayloadIds } from './job-events';
export { JOB_OWNERS_ACTOR, liveJobIds, recordJobOwner } from './job-owners';
export { RULE_ACTOR, readClockActions, recordRuleAction, type ClockAction } from './rule-actions';
export { ruleJobId } from './rule-jobs';

export * from './call-cards';
export * from './mixed-intent';
