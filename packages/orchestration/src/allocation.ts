/**
 * The day packer at every step where a handyman is chosen (HAO-876, Part 1). The order itself is
 * pure, in @handy-os/domain (`packerOrder`); this reads what it needs from the records and applies it.
 *
 * Off by default: `allocation.strategy` reads `as_built`, today's rules, and then nothing here
 * changes who is chosen. That is also the way back: set it to `as_built` and every rule below, the
 * late hand-back's place in line, the head start, the sick-day hand-on and the same-handyman
 * preference, goes quiet at once.
 */
import { schema, type BusinessScope } from '@handy-os/db';
import { packerOrder, type AllocationStrategy, type PackerCandidate } from '@handy-os/domain';
import { and, desc, eq, gt, inArray, max, ne, or, sql } from 'drizzle-orm';
import type { BestFit } from './day';
import { readAllocationSettings, type AllocationSettings } from './settings';

const { assignments, jobClaims, jobCompletions, jobs, properties, quotes, quoteVersions } = schema;

/** The settings while the packer is on; null while `allocation.strategy` is `as_built`. */
export async function packerSettings(
  scope: BusinessScope,
): Promise<(AllocationSettings & { strategy: Exclude<AllocationStrategy, 'as_built'> }) | null> {
  const settings = await readAllocationSettings(scope);
  return settings.strategy === 'as_built'
    ? null
    : (settings as AllocationSettings & { strategy: Exclude<AllocationStrategy, 'as_built'> });
}

/**
 * When a handyman's late hand-back bar ends for a new hold: null when he has none or the packer's last-in-line
 * rule replaces the bar. `known` is the caller's own read of the packer (null while it is off).
 */
export async function barEnds(
  scope: BusinessScope,
  partyId: string,
  now: Date,
  known?: Awaited<ReturnType<typeof packerSettings>>,
): Promise<Date | null> {
  const packer = known === undefined ? await packerSettings(scope) : known;
  if (packer?.lateHandback === 'last_in_line') return null;
  return handBackBarEnds(scope, partyId, now);
}

/** When his late hand-back's seven days end, whatever rule applies to it; null when he has none. */
export async function handBackBarEnds(
  scope: BusinessScope,
  partyId: string,
  now: Date,
): Promise<Date | null> {
  const [row] = await scope.tx
    .select({ until: jobClaims.barsUntil })
    .from(jobClaims)
    .where(
      and(
        eq(jobClaims.businessId, scope.businessId),
        eq(jobClaims.contractorPartyId, partyId),
        gt(jobClaims.barsUntil, now),
      ),
    )
    .orderBy(desc(jobClaims.barsUntil))
    .limit(1);
  return row?.until ?? null;
}

/**
 * Who last finished a job at this job's property, by the completion record, or null: the handyman who knows the home. The
 * home itself counts, and so do the other homes of its landlord.
 */
export async function lastAtProperty(scope: BusinessScope, jobId: string): Promise<string | null> {
  const [job] = await scope.tx
    .select({ propertyId: jobs.propertyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job?.propertyId) return null;
  const [home] = await scope.tx
    .select({
      landlord: sql<string | null>`coalesce(${properties.managingPartyId}, ${properties.ownerPartyId})`,
    })
    .from(properties)
    .where(and(eq(properties.businessId, scope.businessId), eq(properties.id, job.propertyId)));
  const landlord = home?.landlord ?? null;
  const [last] = await scope.tx
    .select({ partyId: assignments.contractorPartyId })
    .from(jobCompletions)
    .innerJoin(jobs, and(eq(jobs.businessId, jobCompletions.businessId), eq(jobs.id, jobCompletions.jobId)))
    .innerJoin(
      properties,
      and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)),
    )
    .innerJoin(
      assignments,
      and(
        eq(assignments.businessId, jobs.businessId),
        eq(assignments.jobId, jobs.id),
        eq(assignments.role, 'lead'),
      ),
    )
    .where(
      and(
        eq(jobCompletions.businessId, scope.businessId),
        // The home itself, or another home of the same recorded landlord (manager, else owner).
        landlord
          ? or(
              eq(jobs.propertyId, job.propertyId),
              sql`coalesce(${properties.managingPartyId}, ${properties.ownerPartyId}) = ${landlord}`,
            )
          : eq(jobs.propertyId, job.propertyId),
        ne(jobs.id, jobId),
        inArray(jobs.stage, ['done', 'closed']),
      ),
    )
    .orderBy(desc(jobCompletions.completedAt), desc(assignments.assignedAt))
    .limit(1);
  return last?.partyId ?? null;
}

export interface PackedHandyman {
  partyId: string;
  rating: number | null;
  miles: number | null;
}

/** What a ranking reads besides the fits (home history, fairness, bars); a caller ranking many dates for one handyman set keeps it. */
export type PackedContext = {
  atHome?: string | null;
  lastGiven?: Map<string | null, Date | null>;
  bars?: Map<string | null, Date | null>;
};

/**
 * The handymen in the packer's order for a job. `fits` is each one's best day for it
 * (`packerFits`), `holder` the handyman already holding the job's place. Null while the packer is off.
 */
export async function packedOrder<T extends PackedHandyman>(
  scope: BusinessScope,
  jobId: string,
  handymen: readonly T[],
  fits: ReadonlyMap<string, BestFit>,
  holder: string | null,
  now: Date,
  /** The caller's own read of the settings, so one choice sees one snapshot. */
  known?: NonNullable<Awaited<ReturnType<typeof packerSettings>>>,
  context?: PackedContext,
): Promise<T[] | null> {
  const settings = known ?? (await packerSettings(scope));
  if (!settings) return null;
  const atHome = context?.atHome !== undefined ? context.atHome : await lastAtProperty(scope, jobId);
  if (context) context.atHome = atHome;
  const lastGiven =
    context?.lastGiven ??
    new Map(
      (
        await scope.tx
          .select({ partyId: assignments.contractorPartyId, last: max(assignments.assignedAt) })
          .from(assignments)
          .where(
            and(
              eq(assignments.businessId, scope.businessId),
              eq(assignments.role, 'lead'),
              inArray(
                assignments.contractorPartyId,
                handymen.map((h) => h.partyId),
              ),
            ),
          )
          .groupBy(assignments.contractorPartyId)
      ).map((row) => [row.partyId, row.last]),
    );
  if (context) context.lastGiven = lastGiven;
  const bars =
    context?.bars ??
    new Map(
      (
        await scope.tx
          .select({ partyId: jobClaims.contractorPartyId, until: max(jobClaims.barsUntil) })
          .from(jobClaims)
          .where(
            and(
              eq(jobClaims.businessId, scope.businessId),
              inArray(
                jobClaims.contractorPartyId,
                handymen.map((h) => h.partyId),
              ),
              gt(jobClaims.barsUntil, now),
            ),
          )
          .groupBy(jobClaims.contractorPartyId)
      ).map((row) => [row.partyId, row.until]),
    );
  if (context) context.bars = bars;
  const rows = new Map<string, T>(handymen.map((h) => [h.partyId, h]));
  const candidates: Array<PackerCandidate> = [];
  for (const handyman of handymen) {
    const fit = fits.get(handyman.partyId);
    const barred = bars.get(handyman.partyId) ?? null;
    candidates.push({
      partyId: handyman.partyId,
      // A handyman no day takes the job on is last in his band; his own booking still decides below.
      bandRank: fit?.bandRank ?? 3,
      aimGapPence: fit?.aimGapPence ?? Number.MAX_SAFE_INTEGER,
      addedDriveMinutes: fit?.bandRank == null ? Number.MAX_SAFE_INTEGER : fit.addedDriveMinutes,
      fits: fit?.bandRank != null,
      firstDay: fit?.firstDay ?? null,
      rating: handyman.rating,
      miles: handyman.miles,
      daysSinceLastJob: lastGiven.get(handyman.partyId)
        ? (now.getTime() - lastGiven.get(handyman.partyId)!.getTime()) / 86_400_000
        : null,
      holdsPlace: handyman.partyId === holder,
      lastAtProperty: handyman.partyId === atHome,
      // Under the bar rule the handyman is barred as built; under last_in_line he is only late.
      barred: settings.lateHandback === 'bar' && !!barred,
      lateHandBack: settings.lateHandback === 'last_in_line' && !!barred,
    });
  }
  return packerOrder(candidates, { strategy: settings.strategy, sameHandyman: true }).map((candidate) =>
    rows.get(candidate.partyId)!,
  );
}

/**
 * The handyman the job's standing quote was priced for: for `day`, the one the version recorded that
 * date was priced from (`pricedHandymen`, the day packer's), else the one the page's days came from.
 */
export async function pricedForOf(
  scope: BusinessScope,
  jobId: string,
  day?: string,
  sold_?: { checkoutId?: string | null; versionId?: string | null; tier?: string | null },
): Promise<string | null> {
  const { checkoutId, versionId, tier: soldTier } = sold_ ?? {};
  // A payment is for the version the customer was sold, not whichever is newest now: the version the
  // booking opened with, else the one its checkout sold.
  const [sold] = versionId
    ? [{ versionId }]
    : checkoutId
      ? await scope.tx
          .select({ versionId: schema.checkouts.quoteVersionId })
          .from(schema.checkouts)
          .where(and(eq(schema.checkouts.businessId, scope.businessId), eq(schema.checkouts.id, checkoutId)))
      : [];
  const [row] = await scope.tx
    .select({ pricedFor: quoteVersions.pricedFor, flexOptions: quoteVersions.flexOptions })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quotes.jobId, jobId),
        sold
          ? eq(quoteVersions.id, sold.versionId)
          : inArray(quoteVersions.status, ['draft', 'approved', 'held', 'offered']),
      ),
    )
    .orderBy(desc(quoteVersions.versionNo))
    .limit(1);
  const tiers = (row?.flexOptions as { tiers?: Array<{ pricedHandymen?: Record<string, unknown> }> } | null)
    ?.tiers;
  const forDay = day
    ? tiers
        ?.filter((tier) => !soldTier || (tier as { tier?: string }).tier === soldTier)
        .map((tier) => tier.pricedHandymen?.[day])
        .find((id): id is string => typeof id === 'string')
    : undefined;
  return forDay ?? row?.pricedFor?.replace(/^party:/, '') ?? null;
}
