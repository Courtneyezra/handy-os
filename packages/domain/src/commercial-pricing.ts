import type { FlexConfig } from './flex';
/** Closed commercial policy. No context readings, demographics, transcripts or inferred willingness to pay. */
export const COMMERCIAL_FACTORS = ['bundle', 'portfolio', 'demand', 'date_product'] as const;
export type CommercialFactor = (typeof COMMERCIAL_FACTORS)[number];
export type CommercialProfile = 'initial' | 'stretch';
export interface AcceptanceSample {
  viewed: number;
  paid: number;
}
export interface CommercialComparison {
  treatment: AcceptanceSample;
  control: AcceptanceSample;
  /** All offers have completed the same observation window before inclusion. */
  maturedDays: number;
}
export interface CommercialPolicy {
  enabled: boolean;
  version: 1;
  startedAt: string | null;
  promotedAt: string | null;
  stretchAfterDays: number;
  minTreatmentViews: number;
  minControlViews: number;
  observationDays: number;
  holdoutBps: number;
  /** Immutable once exposed: changing it would reassign existing customers. */
  assignmentSalt: string;
  factors: Record<CommercialFactor, boolean>;
  scalesBps: Record<CommercialFactor, number>;
  measuredSince: Partial<Record<CommercialFactor, string>>;
  priorityBps: number;
  weekendPence: number;
  eveningPence: number;
}
export const DEFAULT_COMMERCIAL_POLICY: CommercialPolicy = {
  enabled: false,
  version: 1,
  startedAt: null,
  promotedAt: null,
  stretchAfterDays: 21,
  minTreatmentViews: 100,
  minControlViews: 20,
  observationDays: 7,
  holdoutBps: 500,
  assignmentSalt: 'commercial-v1',
  factors: { bundle: true, portfolio: true, demand: true, date_product: true },
  scalesBps: { bundle: 10_000, portfolio: 10_000, demand: 10_000, date_product: 10_000 },
  measuredSince: {},
  priorityBps: 2500,
  weekendPence: 1000,
  eveningPence: 1000,
};
export interface DemandMeasurement {
  utilisationBps: number | null;
  availableMinutes: number;
  bookedMinutes: number;
  offeredDays: number;
  quality: 'confirmed' | 'unknown';
  from: string;
  days: number;
  measuredAt: string;
}
/** Facts are projected by the service from explicit, business/customer-scoped confirmations. */
export interface CommercialProjection {
  bundle: { evidenceId: string; lineKeys: string[]; visitCount: 1 } | null;
  portfolio: { evidenceId: string } | null;
}
export interface CommercialSnapshot {
  version: 1;
  profile: CommercialProfile;
  cohort: 'standard' | 'treatment';
  capturedAt: string;
  projection: CommercialProjection;
  demand: DemandMeasurement | null;
  comparison: CommercialComparison;
  /** The deterministic proposer reduces movement before advertising it to fit every outcome. */
  envelopeScaleBps?: number;
  neutralDateConfig?: FlexConfig;
  serviceOptions?: Array<{
    option: string;
    label: string;
    summary: string;
    fixedPence: number;
    percentBps: number;
    minutes: number;
  }>;

  /** A refused proposal becomes an explicitly recorded standard offer. */
  fallbackReason?: 'combined_envelope' | 'either_or';
}
export const commercialLimits = (profile: CommercialProfile) => ({
  segmentBps: 500,
  segmentPence: 2000,
  demandPence: profile === 'stretch' ? 4500 : 2000,
  minBps: -500,
  maxBps: profile === 'stretch' ? 2000 : 1000,
  combinedPence: profile === 'stretch' ? 6000 : 3000,
});
const rate = (s: AcceptanceSample) => (s.viewed > 0 ? s.paid / s.viewed : 0);
export function acceptanceComparison(sample: CommercialComparison, policy: CommercialPolicy) {
  const treatmentRate = rate(sample.treatment);
  const baselineRate = rate(sample.control);
  const enough =
    sample.treatment.viewed >= policy.minTreatmentViews && sample.control.viewed >= policy.minControlViews;
  return {
    enough,
    treatmentRate,
    baselineRate,
    relativeRate: baselineRate > 0 ? treatmentRate / baselineRate : null,
    /** Binomial standard error retained beside counts, rather than treating sparse rates as certainty. */
    standardError: Math.sqrt(
      (treatmentRate * (1 - treatmentRate)) / Math.max(1, sample.treatment.viewed) +
        (baselineRate * (1 - baselineRate)) / Math.max(1, sample.control.viewed),
    ),
    pullBack: enough && baselineRate > 0 && treatmentRate <= baselineRate * 0.9,
  };
}
export function commercialProfileFor(
  policy: CommercialPolicy,
  sample: CommercialComparison,
  now: Date,
): CommercialProfile {
  if (policy.promotedAt) return 'stretch';
  const elapsed = policy.startedAt ? (now.getTime() - Date.parse(policy.startedAt)) / 86_400_000 : 0;
  const comparison = acceptanceComparison(sample, policy);
  return policy.enabled &&
    elapsed >= policy.stretchAfterDays &&
    comparison.enough &&
    sample.treatment.paid > 0 &&
    sample.control.paid > 0 &&
    sample.maturedDays >= 14 &&
    !comparison.pullBack
    ? 'stretch'
    : 'initial';
}
export function commercialIsActive(
  policy: CommercialPolicy | undefined,
  snapshot: CommercialSnapshot | undefined,
): boolean {
  return (
    !!policy?.enabled &&
    !!snapshot &&
    !!policy.startedAt &&
    Date.parse(snapshot.capturedAt) >= Date.parse(policy.startedAt) &&
    snapshot.cohort === 'treatment' &&
    !snapshot.fallbackReason
  );
}
export function demandBps(
  measurement: DemandMeasurement | null,
  profile: CommercialProfile,
  asOf?: string,
): number {
  if (
    !measurement ||
    measurement.quality !== 'confirmed' ||
    measurement.availableMinutes <= 0 ||
    measurement.offeredDays <= 0 ||
    measurement.utilisationBps == null ||
    measurement.bookedMinutes < 0 ||
    measurement.bookedMinutes > measurement.availableMinutes ||
    Math.abs(
      measurement.utilisationBps -
        Math.round((measurement.bookedMinutes * 10_000) / measurement.availableMinutes),
    ) > 1
  )
    return 0;
  if (asOf) {
    const age = Date.parse(asOf) - Date.parse(measurement.measuredAt);
    if (!Number.isFinite(age) || age < 0 || age > 86_400_000) return 0;
  }
  const u = measurement.utilisationBps;
  return u < 8500 ? 0 : profile === 'initial' || u < 9000 ? 500 : u < 9500 ? 1000 : 1500;
}
export function commercialBounds(baselineLabourPence: number, profile: CommercialProfile) {
  const limits = commercialLimits(profile);
  return {
    minPence: -Math.min(limits.combinedPence, Math.round((baselineLabourPence * -limits.minBps) / 10_000)),
    maxPence: Math.min(limits.combinedPence, Math.round((baselineLabourPence * limits.maxBps) / 10_000)),
  };
}
export class CommercialEnvelopeError extends Error {
  constructor(
    readonly tier: string,
    readonly movementPence: number,
  ) {
    super(`commercial movement on ${tier} exceeds the combined envelope: ${movementPence}p`);
    this.name = 'CommercialEnvelopeError';
  }
}

/** A versioned state transition; the service persists it with its settings history and desk notice. */
export function commercialMonitorDecision(
  current: CommercialPolicy,
  global: CommercialComparison,
  samples: Record<CommercialFactor, CommercialComparison>,
  now: Date,
): { policy: CommercialPolicy; pulledBack: CommercialFactor[]; changed: boolean } {
  const policy: CommercialPolicy = {
    ...current,
    factors: { ...current.factors },
    scalesBps: { ...current.scalesBps },
    measuredSince: { ...current.measuredSince },
  };
  const pulledBack: CommercialFactor[] = [];
  if (!policy.enabled || !policy.startedAt) return { policy, pulledBack, changed: false };
  for (const factor of COMMERCIAL_FACTORS) {
    if (
      !policy.factors[factor] ||
      policy.scalesBps[factor] <= 0 ||
      !acceptanceComparison(samples[factor], policy).pullBack
    )
      continue;
    policy.scalesBps[factor] = Math.floor(policy.scalesBps[factor] / 2);
    policy.measuredSince[factor] = now.toISOString();
    pulledBack.push(factor);
  }
  const promote =
    !policy.promotedAt && !pulledBack.length && commercialProfileFor(policy, global, now) === 'stretch';
  if (promote) policy.promotedAt = now.toISOString();
  return { policy, pulledBack, changed: promote || pulledBack.length > 0 };
}

/** Bundle and portfolio are eligibility reasons for the one customer-type discount. They share
 * the segment ceiling; two confirmed facts do not buy a second segment allowance. */
export function customerDiscountFactor(
  policy: CommercialPolicy,
  eligibility: { bundle: boolean; portfolio: boolean },
): 'bundle' | 'portfolio' | null {
  const bundle = eligibility.bundle && policy.factors.bundle ? policy.scalesBps.bundle : 0;
  const portfolio = eligibility.portfolio && policy.factors.portfolio ? policy.scalesBps.portfolio : 0;
  return bundle > 0 && bundle >= portfolio ? 'bundle' : portfolio > 0 ? 'portfolio' : null;
}
