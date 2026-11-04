/** IO for the closed commercial projection and its launch/acceptance monitor. No raw customer context. */
import { createHash } from 'node:crypto';
import { type Actor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { raiseException } from '@handy-os/desk';
import {
  commercialMonitorDecision,
  COMMERCIAL_FACTORS,
  commercialProfileFor,
  customerDiscountFactor,
  demandBps,
  type CommercialComparison,
  type CommercialFactor,
  type CommercialPolicy,
  type CommercialProjection,
  type CommercialSnapshot,
  type PriceFactorsConfig,
} from '@handy-os/domain';
import { can, loadPrincipal } from '@handy-os/identity';
import { and, asc, eq, gte, lt, lte } from 'drizzle-orm';
import { z } from 'zod';
import {
  CommercialSnapshotSchema,
  CommercialPolicySchema,
  loadPriceFactors,
  setQuotingSetting,
} from './quote-agent-settings';
const { events, jobs, quotes, quoteVersions, quotePriceLocks, checkouts, settings } = schema;
const MONITOR = systemActor('commercial-monitor');
/** Policy v1 compares the last four weeks of equally matured first exposures. */
const ACCEPTANCE_LOOKBACK_DAYS = 28;

/** Facts are confirmed once by authorised staff, never inferred by a pricing model. This is fact
 * verification, not approval of a proposed price. The normal scope/price approval remains separate. */
export async function confirmCommercialFact(
  scope: BusinessScope,
  raw: {
    jobId: string;
    byPartyId: string;
    fact: 'bundle' | 'portfolio';
    lineKeys?: string[];
    attemptKey: string;
  },
): Promise<string> {
  const input = z
    .strictObject({
      jobId: z.uuid(),
      byPartyId: z.uuid(),
      fact: z.enum(['bundle', 'portfolio']),
      lineKeys: z.array(z.string().min(1).max(80)).max(100).optional(),
      attemptKey: z.string().min(1).max(160),
    })
    .parse(raw);
  const principal = await loadPrincipal(scope, input.byPartyId);
  if (!principal || !can(principal, 'approvals.decide'))
    throw new Error('commercial fact confirmation requires approvals.decide');
  const [job] = await scope.tx
    .select({ customerPartyId: jobs.customerPartyId, scopeVersion: jobs.scopeVersion })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
  if (!job) throw new Error('commercial fact job is not in this business');
  const lineKeys = [...new Set(input.lineKeys ?? [])];
  if (input.fact === 'bundle' && lineKeys.length < 2)
    throw new Error('one-visit bundle needs at least two confirmed scope lines');
  const result = await appendEvent(scope, {
    type: 'pricing.fact_confirmed',
    actor: `party:${input.byPartyId}` as Actor,
    subjectId: input.jobId,
    jobId: input.jobId,
    payload: {
      customerPartyId: job.customerPartyId,
      fact: input.fact,
      lineCount: lineKeys.length,
      scopeVersion: job.scopeVersion,
      ...(input.fact === 'bundle' ? { visitCount: 1 as const, lineKeys } : {}),
    },
    idempotencyKey: `pricing.fact_confirmed:${input.jobId}:${input.fact}:${input.attemptKey}`,
  });
  return result.id;
}
export async function commercialProjectionFor(
  scope: BusinessScope,
  job: { id: string; customerPartyId: string; scopeVersion?: number },
  lineKeys: readonly string[] = [],
): Promise<CommercialProjection> {
  const rows = await scope.tx
    .select({ id: events.id, payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, job.id),
        eq(events.type, 'pricing.fact_confirmed'),
      ),
    )
    .orderBy(asc(events.seq));
  const projection: CommercialProjection = { bundle: null, portfolio: null };
  for (const row of rows) {
    const p = row.payload as {
      customerPartyId: string;
      fact: string;
      lineCount: number;
      lineKeys?: string[];
      scopeVersion: number;
      visitCount?: number;
    };
    if (p.customerPartyId !== job.customerPartyId) continue;
    if (
      p.fact === 'bundle' &&
      p.visitCount === 1 &&
      p.scopeVersion === job.scopeVersion &&
      p.lineCount >= 2 &&
      lineKeys.length >= p.lineCount &&
      (!p.lineKeys || p.lineKeys.every((key) => lineKeys.includes(key)))
    )
      projection.bundle = { evidenceId: row.id, lineKeys: [...(p.lineKeys ?? lineKeys)], visitCount: 1 };
    if (p.fact === 'portfolio') projection.portfolio = { evidenceId: row.id };
  }
  return projection;
}
/** Hash only identity, business and immutable experiment salt. No spend, channel or context input. */
export function commercialCohort(
  businessId: string,
  customerPartyId: string,
  policy: CommercialPolicy,
): 'standard' | 'treatment' {
  const bucket =
    createHash('sha256')
      .update(`${businessId}:${customerPartyId}:${policy.assignmentSalt}`)
      .digest()
      .readUInt32BE(0) % 10_000;
  return bucket < policy.holdoutBps ? 'standard' : 'treatment';
}
interface Observation {
  snapshot: CommercialSnapshot;
  viewedAt: Date;
  paid: boolean;
  active: Set<CommercialFactor>;
}
async function observations(
  scope: BusinessScope,
  policy: CommercialPolicy,
  now: Date,
): Promise<Observation[]> {
  if (!policy.startedAt) return [];
  // Fixed seven-day (configurable before launch) accepted-and-paid/viewed denominator. One first
  // exposure per quote, not per page load or version; equal maturation in both arms.
  const matureAt = new Date(now.getTime() - policy.observationDays * 86_400_000);
  const from = new Date(
    Math.max(Date.parse(policy.startedAt), matureAt.getTime() - ACCEPTANCE_LOOKBACK_DAYS * 86400000),
  );
  const earlier = await scope.tx
    .selectDistinct({ quoteId: quoteVersions.quoteId })
    .from(quotePriceLocks)
    .innerJoin(
      quoteVersions,
      and(
        eq(quoteVersions.businessId, quotePriceLocks.businessId),
        eq(quoteVersions.id, quotePriceLocks.quoteVersionId),
      ),
    )
    .where(and(eq(quotePriceLocks.businessId, scope.businessId), lt(quotePriceLocks.openedAt, from)));
  const seen = new Set(earlier.map((row) => row.quoteId));
  const rows = await scope.tx
    .select({ quoteId: quotes.id, pricing: quoteVersions.pricing, openedAt: quotePriceLocks.openedAt })
    .from(quotePriceLocks)
    .innerJoin(
      quoteVersions,
      and(
        eq(quoteVersions.businessId, quotePriceLocks.businessId),
        eq(quoteVersions.id, quotePriceLocks.quoteVersionId),
      ),
    )
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(quotePriceLocks.businessId, scope.businessId),
        gte(quotePriceLocks.openedAt, from),
        lte(quotePriceLocks.openedAt, matureAt),
      ),
    )
    .orderBy(asc(quotePriceLocks.openedAt));
  const paidRows = await scope.tx
    .select({ quoteId: quoteVersions.quoteId, paidAt: checkouts.paidAt })
    .from(checkouts)
    .innerJoin(
      quoteVersions,
      and(eq(quoteVersions.businessId, checkouts.businessId), eq(quoteVersions.id, checkouts.quoteVersionId)),
    )
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        eq(checkouts.status, 'paid'),
        gte(checkouts.paidAt, from),
        lte(checkouts.paidAt, now),
      ),
    );
  const paidByQuote = new Map<string, number[]>();
  for (const row of paidRows)
    if (row.paidAt)
      paidByQuote.set(row.quoteId, [...(paidByQuote.get(row.quoteId) ?? []), row.paidAt.getTime()]);
  const result: Observation[] = [];
  for (const row of rows) {
    if (seen.has(row.quoteId)) continue;
    seen.add(row.quoteId);
    const pricing = row.pricing as {
      factorBasis?: {
        inputs?: { commercial?: unknown; visitCount?: number };
        config?: { commercial?: unknown };
        lines?: { key: string }[];
      };
      factors?: { name: string; effectPence: number }[];
    };
    const parsed = CommercialSnapshotSchema.safeParse(pricing.factorBasis?.inputs?.commercial);
    if (!parsed.success) continue;
    const snapshot = parsed.data;
    const active = new Set<CommercialFactor>();
    const frozenPolicy = CommercialPolicySchema.safeParse(pricing.factorBasis?.config?.commercial);
    const bundle = snapshot.projection.bundle;
    const selected = customerDiscountFactor(frozenPolicy.success ? frozenPolicy.data : policy, {
      bundle:
        !!bundle &&
        pricing.factorBasis?.inputs?.visitCount === 1 &&
        bundle.lineKeys.every((key) => pricing.factorBasis?.lines?.some((line) => line.key === key)),
      portfolio: !!snapshot.projection.portfolio,
    });
    if (selected) active.add(selected);
    if (demandBps(snapshot.demand, snapshot.profile) > 0) active.add('demand');
    const observedPolicy = frozenPolicy.success ? frozenPolicy.data : policy;
    if (
      snapshot.profile === 'stretch' &&
      observedPolicy.factors.date_product &&
      observedPolicy.scalesBps.date_product > 0
    )
      active.add('date_product');
    for (const f of COMMERCIAL_FACTORS) {
      if (
        !observedPolicy.factors[f] ||
        observedPolicy.scalesBps[f] <= 0 ||
        snapshot.fallbackReason ||
        (snapshot.cohort === 'treatment' &&
          f !== 'date_product' &&
          !pricing.factors?.some((e) => e.name === `commercial_${f}` && e.effectPence !== 0))
      )
        active.delete(f);
    }
    result.push({
      snapshot,
      viewedAt: row.openedAt,
      active,
      paid: (paidByQuote.get(row.quoteId) ?? []).some(
        (paidAt) =>
          paidAt >= row.openedAt.getTime() &&
          paidAt <= row.openedAt.getTime() + policy.observationDays * 86400000,
      ),
    });
  }
  return result;
}
function comparisonOf(
  rows: Observation[],
  policy: CommercialPolicy,
  now: Date,
  factor?: CommercialFactor,
): CommercialComparison {
  const since = factor ? (policy.measuredSince[factor] ?? policy.startedAt) : policy.startedAt;
  const eligible = rows.filter(
    (r) =>
      (!since || Date.parse(r.snapshot.capturedAt) >= Date.parse(since)) &&
      (factor ? r.active.has(factor) : r.active.size > 0),
  );
  const sample = (cohort: 'standard' | 'treatment') => {
    const arm = eligible.filter((r) => r.snapshot.cohort === cohort);
    return { viewed: arm.length, paid: arm.filter((r) => r.paid).length };
  };
  const coverage = (cohort: 'standard' | 'treatment') => {
    const first = eligible
      .filter((row) => row.snapshot.cohort === cohort)
      .reduce((oldest, row) => Math.min(oldest, row.viewedAt.getTime()), now.getTime());
    return Math.max(0, Math.floor((now.getTime() - first) / 86400000) - policy.observationDays);
  };
  return {
    treatment: sample('treatment'),
    control: sample('standard'),
    maturedDays: Math.min(coverage('treatment'), coverage('standard')),
  };
}
/** Runs before fresh drafts; may also be called by the worker's daily pass. Only future snapshots
 * change. A pullback is atomic with its settings event and desk notice, once per new sample window. */
export async function monitorCommercialPricing(
  scope: BusinessScope,
  jobId: string,
  now: Date,
): Promise<{ config: PriceFactorsConfig; comparison: CommercialComparison }> {
  await scope.tx
    .select({ id: settings.id })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, 'quoting.price_factors')))
    .for('update');
  const config = await loadPriceFactors(scope);
  const policy = config.commercial;
  const empty: CommercialComparison = {
    treatment: { viewed: 0, paid: 0 },
    control: { viewed: 0, paid: 0 },
    maturedDays: 0,
  };
  if (!policy?.enabled || !policy.startedAt) return { config, comparison: empty };
  const rows = await observations(scope, policy, now);
  const samples = Object.fromEntries(
    COMMERCIAL_FACTORS.map((f) => [f, comparisonOf(rows, policy, now, f)]),
  ) as Record<CommercialFactor, CommercialComparison>;
  const decision = commercialMonitorDecision(policy, comparisonOf(rows, policy, now), samples, now);
  config.commercial = decision.policy;
  for (const factor of decision.pulledBack) {
    const sample = samples[factor];
    await raiseException(scope, {
      jobId,
      kind: 'held',
      reason: 'commercial_acceptance_pullback',
      urgency: 10,
      key: `held:commercial_pullback:${factor}:${now.toISOString()}`,
      by: MONITOR,
      at: now,
      context: {
        commercialPullback: {
          factor,
          scaleBps: decision.policy.scalesBps[factor],
          treatmentViewed: sample.treatment.viewed,
          treatmentPaid: sample.treatment.paid,
          controlViewed: sample.control.viewed,
          controlPaid: sample.control.paid,
        },
      },
    });
  }
  if (decision.changed) await setQuotingSetting(scope, 'quoting.price_factors', config, MONITOR);
  return { config, comparison: comparisonOf(rows, policy, now) };
}
export function snapshotProfile(policy: CommercialPolicy, comparison: CommercialComparison, now: Date) {
  return commercialProfileFor(policy, comparison, now);
}

export class CommercialScopeError extends Error {
  constructor() {
    super('Changing these jobs needs a revised one-visit bundle quote.');
    this.name = 'CommercialScopeError';
  }
}
/** A changed bundle is a new scope, never a cheap remaining line with the old bundle allocation. */
export function assertCommercialSelection(version: { pricing: unknown }, accepted: readonly string[]): void {
  const record = version.pricing as {
    factorBasis?: { inputs?: { commercial?: CommercialSnapshot } };
    factors?: { name: string; effectPence: number }[];
  };
  const bundle = record.factorBasis?.inputs?.commercial?.projection.bundle;
  if (
    bundle &&
    record.factors?.some((f) => f.name === 'commercial_bundle' && f.effectPence !== 0) &&
    bundle.lineKeys.some((key) => !accepted.includes(key))
  )
    throw new CommercialScopeError();
}
