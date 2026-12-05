import { schema, type BusinessScope } from '@handy-os/db';
import { keptToGivenDays } from '@handy-os/domain';
import { and, eq } from 'drizzle-orm';
import { openDays } from './capacity';
import { capacityOverDays } from './resolver';
import { addDays, ukDay } from './uk-time';

export const QUOTE_DATES_AHEAD = 28;

/**
 * A tenant's repair is offered only on the days the tenant gave, and never Priority's next working
 * day, which they did not choose. Any other job's diary is returned as it is.
 */
export async function keptToTenantDays<Slot extends string>(
  scope: BusinessScope,
  jobId: string,
  diary: { dates: Array<{ day: string; slots: Slot[] }>; nextWorkingDay: string | null },
): Promise<{ dates: Array<{ day: string; slots: Slot[] }>; nextWorkingDay: string | null }> {
  const [job] = await scope.tx
    .select({ tenantPartyId: schema.jobs.tenantPartyId, tenantDays: schema.jobs.tenantDays })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
  if (!job?.tenantPartyId) return diary;
  return { dates: keptToGivenDays(diary.dates, job.tenantDays ?? []), nextWorkingDay: null };
}

export async function quoteDiary(
  scope: BusinessScope,
  contractorPartyId: string,
  minutes: number,
  now: Date,
  ignoreBookingId?: string,
) {
  const capacities = await capacityOverDays(
    scope,
    {
      contractorPartyId,
      from: addDays(ukDay(now), 1),
      days: QUOTE_DATES_AHEAD,
      ...(ignoreBookingId ? { ignoreBookingId } : {}),
    },
    now,
  );
  return {
    dates: openDays(capacities, minutes),
    nextWorkingDay: capacities.find((day) => day.window !== undefined)?.day ?? null,
  };
}
