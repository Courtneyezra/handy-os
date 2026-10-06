/**
 * @handy-os/domain
 *
 * Pure business rules with no IO: the pricing engine's arithmetic (guardrails, structural cost
 * buckets, materials, the deposit rule, VAT), the job's time allowances and the handyman's envelope.
 * Slot composition, the price lock, fees and pay tiers are later changes. Imports no workspace
 * package and no node builtin.
 */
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
export { depositFor } from './deposit';
export {
  checkEnvelope,
  timeBand,
  type EnvelopeBreach,
  type EnvelopeInput,
  type EnvelopeLine,
  type EnvelopeResult,
} from './envelope';
export {
  applyPerLineGuardrails,
  EMERGENCY_CEILING_MULTIPLIER,
  STANDARD_CEILING_MULTIPLIER,
  type GuardrailInput,
  type GuardrailOutcome,
  type Urgency,
} from './guardrails';
export { materialsAtMargin, materialsCostPence, type MaterialQuantity } from './materials';
export { formatPence, roundToWholePounds } from './money';
export { allocateAllowance, labourBandFromMinutes, scaleLabourToMinutes } from './time-allowance';
export { VAT_STANDARD_RATE_BPS, vatWithin } from './vat';
