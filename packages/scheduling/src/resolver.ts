/**
 * THE ONE RESOLVER. What a handyman's diary can take on a day is read here and nowhere else: the
 * matcher, and later the quote's date picker, the desk's diary tool, his own calendar and the
 * operator's view all call `dayCapacity` or `capacityOverDays`, so they cannot disagree. (The old
 * app had ten availability computations in five precedence variants, and booked days nobody had
 * vouched for through the ones that skipped a rule.)
 *
 * It loads the facts (whether he still works with the business, the business's blocked dates, his
 * hand-typed days, his standing week) and hands them to the rules in `capacity.ts`.
 */
import { isUuid } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { can, loadPrincipal } from '@handy-os/identity';
import { and, eq, gte, isNull, lte } from 'drizzle-orm';
import { resolveDay, type DayCapacity } from './capacity';
import { readStandingWeek, type StandingWeek, type TypedDay } from './standing-availability';
import { addDays, isDay, weekdayOf } from './uk-time';

const { availabilityExceptions, availabilityPatterns, blockedDates } = schema;

/** The longest run of days one read answers for. */
export const MAX_CAPACITY_DAYS = 92;

/**
 * Whether a party works with the business as a handyman now: whether they may be offered work.
 * Taking the role away is how a handyman is retired, and it shuts his diary with it.
 */
export async function isEngaged(scope: BusinessScope, partyId: string): Promise<boolean> {
  const principal = await loadPrincipal(scope, partyId);
  return principal !== null && can(principal, 'offers.respond');
}

const standingRows = (scope: BusinessScope, partyId: string) =>
  scope.tx
    .select({
      dayOfWeek: availabilityPatterns.dayOfWeek,
      startTime: availabilityPatterns.startTime,
      endTime: availabilityPatterns.endTime,
      isActive: availabilityPatterns.isActive,
      confirmedBy: availabilityPatterns.confirmedBy,
      confirmedAt: availabilityPatterns.confirmedAt,
    })
    .from(availabilityPatterns)
    .where(
      and(eq(availabilityPatterns.businessId, scope.businessId), eq(availabilityPatterns.partyId, partyId)),
    );

/**
 * A handyman's standing week as the people who keep it honest need it: what it offers, who last
 * vouched for it, and whether that was so long ago it wants a look (reported, never withdrawn).
 */
export async function standingWeek(
  scope: BusinessScope,
  contractorPartyId: string,
  now: Date = new Date(),
): Promise<StandingWeek> {
  const engaged = await isEngaged(scope, contractorPartyId);
  return readStandingWeek(await standingRows(scope, contractorPartyId), { engaged }, now);
}

export interface CapacityQuery {
  contractorPartyId: string;
  /** The first day, 'YYYY-MM-DD' in UK time. */
  from: string;
  /** How many consecutive days, from that day. */
  days: number;
}

/** What a handyman's diary can take on each of a run of consecutive days. */
export async function capacityOverDays(
  scope: BusinessScope,
  query: CapacityQuery,
  now: Date = new Date(),
): Promise<DayCapacity[]> {
  const { contractorPartyId, from, days } = query;
  if (!isUuid(contractorPartyId))
    throw new TypeError('a diary belongs to a party: contractorPartyId must be a uuid');
  if (!isDay(from)) throw new TypeError(`a day is written YYYY-MM-DD, not ${JSON.stringify(from)}`);
  if (!Number.isInteger(days) || days < 1 || days > MAX_CAPACITY_DAYS)
    throw new RangeError(`days must be a whole number from 1 to ${MAX_CAPACITY_DAYS}`);
  const to = addDays(from, days - 1);

  const engaged = await isEngaged(scope, contractorPartyId);
  const week = readStandingWeek(await standingRows(scope, contractorPartyId), { engaged }, now);
  const blocked = new Set(
    (
      await scope.tx
        .select({ day: blockedDates.day })
        .from(blockedDates)
        .where(
          and(
            eq(blockedDates.businessId, scope.businessId),
            isNull(blockedDates.liftedAt),
            gte(blockedDates.day, from),
            lte(blockedDates.day, to),
          ),
        )
    ).map((r) => r.day),
  );
  const typed = new Map<string, TypedDay>(
    (
      await scope.tx
        .select({
          day: availabilityExceptions.day,
          isAvailable: availabilityExceptions.isAvailable,
          startTime: availabilityExceptions.startTime,
          endTime: availabilityExceptions.endTime,
        })
        .from(availabilityExceptions)
        .where(
          and(
            eq(availabilityExceptions.businessId, scope.businessId),
            eq(availabilityExceptions.partyId, contractorPartyId),
            gte(availabilityExceptions.day, from),
            lte(availabilityExceptions.day, to),
          ),
        )
    ).map((r) => [r.day, r]),
  );

  return Array.from({ length: days }, (_, i) => {
    const day = addDays(from, i);
    return resolveDay(
      {
        day,
        engaged,
        blocked: blocked.has(day),
        typed: typed.get(day) ?? null,
        standing: week.publishableDays.get(weekdayOf(day)) ?? null,
      },
      now,
    );
  });
}

/** What a handyman's diary can take on one day. */
export async function dayCapacity(
  scope: BusinessScope,
  query: { contractorPartyId: string; day: string },
  now: Date = new Date(),
): Promise<DayCapacity> {
  const [capacity] = await capacityOverDays(
    scope,
    { contractorPartyId: query.contractorPartyId, from: query.day, days: 1 },
    now,
  );
  return capacity!;
}
