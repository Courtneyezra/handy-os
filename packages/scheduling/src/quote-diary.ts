import { systemActor } from '@handy-os/contracts';
import { isTenantsRepair, schema, type BusinessScope } from '@handy-os/db';
import { keptToGivenDays } from '@handy-os/domain';
import { and, eq } from 'drizzle-orm';
import { openDays } from './capacity';
import { capacityOverDays } from './resolver';
import { addDays, ukDay } from './uk-time';

export const QUOTE_DATES_AHEAD = 28;

/**
 * A tenant's repair is offered only on the days the tenant gave, and never Priority's next working
 * day, which they did not choose, unless the landlord left the day to them (`tenantPicksAt`). Any other job's diary is returned as it is, and so is that of an
 * emergency the landlord's plan booked with no tenant day: it was open to any day when booked, so a
 * move or a day picked after a loss is too.
 */
export async function keptToTenantDays<Slot extends string>(
  scope: BusinessScope,
  jobId: string,
  diary: { dates: Array<{ day: string; slots: Slot[] }>; nextWorkingDay: string | null },
): Promise<{ dates: Array<{ day: string; slots: Slot[] }>; nextWorkingDay: string | null }> {
  // A landlord's own job is kept to no tenant's days, though a tenant is noted on it for the visit.
  if (!(await isTenantsRepair(scope, jobId))) return diary;
  const [job] = await scope.tx
    .select({
      tenantDays: schema.jobs.tenantDays,
      tenantPicksAt: schema.jobs.tenantPicksAt,
    })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
  if (!job) return diary;
  // The landlord left the day to the tenant, who picks from any open day: the days they gave earlier no longer bind.
  if (job.tenantPicksAt) return diary;
  if (!job.tenantDays?.length && (await bookedByLandlordPlan(scope, jobId))) return diary;
  return { dates: keptToGivenDays(diary.dates, job.tenantDays ?? []), nextWorkingDay: null };
}

/** The plan's own booking opens its checkout as this actor (`landlord-booking.ts` in orchestration). */
const PLAN_BOOKER = systemActor('landlord_plan');

async function bookedByLandlordPlan(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [opened] = await scope.tx
    .select({ id: schema.events.id })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.jobId, jobId),
        eq(schema.events.type, 'checkout.opened'),
        eq(schema.events.actor, PLAN_BOOKER),
      ),
    )
    .limit(1);
  return opened !== undefined;
}

export async function quoteDiary(
  scope: BusinessScope,
  contractorPartyId: string,
  minutes: number,
  now: Date,
  ignoreBookingId?: string,
  /** Whether the evening is offered: only a quote that promises out-of-hours visits offers it. */
  evenings = false,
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
    dates: openDays(capacities, minutes, { evenings }),
    nextWorkingDay: capacities.find((day) => day.window !== undefined)?.day ?? null,
  };
}
