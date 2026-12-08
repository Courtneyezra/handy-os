/**
 * What a quote agent draft's price factors read, gathered once when the draft is priced and kept on
 * the version (`pricing.factorBasis.inputs`), so an edit prices under the same conditions and the
 * price can be computed again. A rule that is off reads nothing: the diary and the customer's earlier
 * jobs are only read for the rules that use them. Read once, at drafting, and never again on an
 * issued quote: the price lock holds.
 *
 *   area          the price card's area for the property's postcode, when the area hook is on
 *   returning     the average of the customer's earlier jobs' standing quotes, booked or done
 *   diary         the priced-for handyman's booked share of the next fortnight, through the one
 *                 resolver, when the tier-capacity hook is on
 *   job context   the account and contract the caller names, when the account hook is on
 *   visits, travel and collection   from the caller, which measured them
 *
 * Only the typed commercial projection of confirmed operational facts reaches commercial pricing.
 * No demographic context, inferred segment, proxy or customer-authored text reaches this boundary.
 */
import { isUuid } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import {
  areaOf,
  type DemandMeasurement,
  type CommercialComparison,
  type JobAccountType,
  type PriceCard,
  type PriceFactorInputs,
  type PriceFactorsConfig,
} from '@handy-os/domain';
import { addDays, ukDay, capacityOverDays } from '@handy-os/scheduling';
import { and, eq, inArray, ne } from 'drizzle-orm';
import { customerPriceInput } from './customer-price';
import { commercialCohort, commercialProjectionFor, snapshotProfile } from './commercial-policy';

const { jobs, properties, quotes, quoteVersions } = schema;

/** What the caller measured or knows about the job that the database does not hold. */
export interface PricingContext {
  visitCount?: number;
  /** Miles from the handyman's base to the property. */
  travelDistanceMiles?: number | null;
  materialCollection?: boolean;
  /** The account the job is booked under, from a signed contract: never a guess from the conversation. */
  accountType?: JobAccountType | null;
  underContract?: boolean;
}

/** The stages of a job whose quote the customer stood behind. */
const PRICED_STAGES = ['accepted', 'scheduled', 'in_progress', 'verifying', 'done', 'closed'] as const;

/** How far ahead the tier-capacity hook reads the diary. */
export const DIARY_HORIZON_DAYS = 14;
/** A day with no published hours counts as this much capacity. */
const NOMINAL_DAY_MINUTES = 8 * 60;

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const minutesOf = (time: string | null | undefined) => {
  const m = /^(\d{2}):(\d{2})/.exec(time ?? '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

async function returningOf(
  scope: BusinessScope,
  job: { id: string; customerPartyId: string },
): Promise<PriceFactorInputs['returning']> {
  const rows = await scope.tx
    .select({ jobId: jobs.id, totalPence: quoteVersions.totalPence })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .innerJoin(jobs, and(eq(jobs.businessId, quotes.businessId), eq(jobs.id, quotes.jobId)))
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quoteVersions.status, 'approved'),
        eq(jobs.customerPartyId, job.customerPartyId),
        ne(jobs.id, job.id),
        inArray(jobs.stage, [...PRICED_STAGES]),
      ),
    );
  const byJob = new Map(rows.map((r) => [r.jobId, r.totalPence]));
  if (!byJob.size) return null;
  const totals = [...byJob.values()];
  return {
    previousJobCount: totals.length,
    previousAvgPricePence: Math.round(totals.reduce((sum, t) => sum + t, 0) / totals.length),
  };
}

/** The handyman's booked share of his offered hours over the coming fortnight, in basis points. */
export async function demandMeasurementFor(
  scope: BusinessScope,
  handyman: string | null,
  now: Date,
): Promise<DemandMeasurement | null> {
  if (!handyman || !isUuid(handyman)) return null;
  const from = addDays(ukDay(now), 1);
  const days = await capacityOverDays(
    scope,
    {
      contractorPartyId: handyman,
      from,
      days: DIARY_HORIZON_DAYS,
      bookedOnly: true,
    },
    now,
  );
  let availableMinutes = 0;
  let bookedMinutes = 0;
  let offeredDays = 0;
  for (const day of days) {
    // The resolver's denominator survives a full diary. No invented nominal working hours.
    availableMinutes += day.availableMinutes ?? 0;
    bookedMinutes += day.bookedMinutes ?? 0;
    if ((day.availableMinutes ?? 0) > 0) offeredDays++;
  }
  return {
    utilisationBps: availableMinutes > 0 ? Math.round((bookedMinutes * 10000) / availableMinutes) : null,
    availableMinutes,
    bookedMinutes,
    offeredDays,
    quality: availableMinutes > 0 ? 'confirmed' : 'unknown',
    from,
    days: DIARY_HORIZON_DAYS,
    measuredAt: now.toISOString(),
  };
}

async function utilisationOf(
  scope: BusinessScope,
  handyman: string | null,
  now: Date,
): Promise<number | null> {
  if (!handyman || !isUuid(handyman)) return null;
  const days = await capacityOverDays(
    scope,
    { contractorPartyId: handyman, from: isoDay(now), days: DIARY_HORIZON_DAYS },
    now,
  );
  let capacity = 0;
  let free = 0;
  for (const day of days) {
    // How full he is, by the work itself: the room a diary keeps between jobs moves no price.
    const left = (day.availableMinutes ?? 0) - (day.bookedMinutes ?? 0);
    if (left <= 0) continue;
    const start = minutesOf(day.window?.startTime);
    const end = minutesOf(day.window?.endTime);
    capacity += start != null && end != null && end > start ? end - start : NOMINAL_DAY_MINUTES;
    free += left;
  }
  return capacity > 0
    ? Math.min(10_000, Math.max(0, Math.round(((capacity - free) / capacity) * 10_000)))
    : null;
}

async function postcodeOf(scope: BusinessScope, propertyId: string | null): Promise<string | null> {
  if (!propertyId) return null;
  const [row] = await scope.tx
    .select({ postcode: properties.postcode })
    .from(properties)
    .where(and(eq(properties.businessId, scope.businessId), eq(properties.id, propertyId)));
  return row?.postcode ?? null;
}

export async function priceFactorInputsFor(
  scope: BusinessScope,
  args: {
    card: PriceCard;
    config: PriceFactorsConfig;
    job: { id: string; customerPartyId: string; propertyId: string | null; scopeVersion?: number };
    lineKeys?: readonly string[];
    handyman: string | null;
    context?: PricingContext;
    now: Date;
    comparison?: CommercialComparison;
  },
): Promise<PriceFactorInputs> {
  const { card, config, job, context } = args;
  const policy = config.commercial;
  const customerPrice = await customerPriceInput(scope, job);
  const demand = policy?.enabled ? await demandMeasurementFor(scope, args.handyman, args.now) : null;
  const comparison = args.comparison ?? {
    treatment: { viewed: 0, paid: 0 },
    control: { viewed: 0, paid: 0 },
    maturedDays: 0,
  };
  return {
    ...(policy?.enabled
      ? {
          commercial: {
            version: 1 as const,
            profile: snapshotProfile(policy, comparison, args.now),
            cohort: commercialCohort(scope.businessId, job.customerPartyId, policy),
            capturedAt: args.now.toISOString(),
            projection: await commercialProjectionFor(scope, job, args.lineKeys),
            demand,
            comparison,
          },
        }
      : {}),
    ...(customerPrice ? { customerPrice } : {}),
    // Only the area's name is kept: never the postcode itself.
    area: card.areas.enabled ? areaOf(card, await postcodeOf(scope, job.propertyId)) : null,
    visitCount: Math.max(1, Math.round(context?.visitCount ?? 1)),
    travelDistanceMiles:
      context?.travelDistanceMiles != null && Number.isFinite(context.travelDistanceMiles)
        ? Math.max(0, Math.round(context.travelDistanceMiles * 10) / 10)
        : null,
    materialCollection: context?.materialCollection ?? false,
    returning: config.returning_cap.enabled ? await returningOf(scope, job) : null,
    diary: config.tier_capacity.enabled
      ? { utilisationBps: await utilisationOf(scope, args.handyman, args.now) }
      : null,
    jobContext: config.job_context.enabled
      ? { accountType: context?.accountType ?? null, underContract: context?.underContract ?? false }
      : null,
  };
}
