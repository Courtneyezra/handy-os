import type { OfferTrail } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, asc, eq, inArray } from 'drizzle-orm';

const { offers, parties } = schema;

/** The offer chains of these jobs, each in the matcher's order. A job nobody was offered has no entry. */
export async function loadOfferTrails(
  scope: BusinessScope,
  jobIds: readonly string[],
): Promise<Map<string, OfferTrail[]>> {
  const trails = new Map<string, OfferTrail[]>();
  if (!jobIds.length) return trails;
  const rows = await scope.tx
    .select({
      offerId: offers.id,
      jobId: offers.jobId,
      contractorName: parties.displayName,
      rank: offers.rank,
      offeredAt: offers.offeredAt,
      expiresAt: offers.expiresAt,
      response: offers.response,
      respondedAt: offers.respondedAt,
      awaitingDays: offers.awaitingDays,
    })
    .from(offers)
    .innerJoin(
      parties,
      and(eq(parties.businessId, offers.businessId), eq(parties.id, offers.contractorPartyId)),
    )
    .where(and(eq(offers.businessId, scope.businessId), inArray(offers.jobId, [...new Set(jobIds)])))
    .orderBy(asc(offers.rank));
  for (const { jobId, ...row } of rows) {
    const trail = trails.get(jobId) ?? [];
    trail.push({
      ...row,
      offeredAt: row.offeredAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      respondedAt: row.respondedAt?.toISOString() ?? null,
    });
    trails.set(jobId, trail);
  }
  return trails;
}
