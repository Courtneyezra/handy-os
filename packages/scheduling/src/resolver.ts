/**
 * THE ONE RESOLVER. What a handyman's diary can take on a day is read here and nowhere else: the
 * matcher, and later the quote's date picker, the desk's diary tool, his own calendar and the
 * operator's view all call `dayCapacity` or `capacityOverDays`, so they cannot disagree. (The old
 * app had ten availability computations in five precedence variants, and booked days nobody had
 * vouched for through the ones that skipped a rule.)
 *
 * It loads the facts (whether he still works with the business, the business's blocked dates, his
 * hand-typed days, his standing week, what is booked and what is held, and the room kept between jobs)
 * and hands them to the rules in `capacity.ts`.
 */
import { isUuid } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { homeVisitMinutes } from '@handy-os/domain';
import { can, loadPrincipal } from '@handy-os/identity';
import { and, eq, gt, gte, inArray, isNotNull, isNull, lte, ne, notInArray, or, sql } from 'drizzle-orm';
import { availabilityVouchDays, betweenJobsMinutes } from './availability-settings';
import { resolveDay, type DayCapacity } from './capacity';
import { HALF_DAYS, SLOT_CAPACITY_MIN, type DayPart } from './slot-times';
import { readStandingWeek, type StandingWeek, type TypedDay } from './standing-availability';
import { addDays, isDay, weekdayOf } from './uk-time';

const {
  availabilityExceptions,
  availabilityPatterns,
  blockedDates,
  bookings,
  extraWork,
  homeVisits,
  jobParts,
  jobs,
} = schema;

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
      evening: availabilityPatterns.evening,
      confirmedBy: availabilityPatterns.confirmedBy,
      confirmedAt: availabilityPatterns.confirmedAt,
    })
    .from(availabilityPatterns)
    .where(
      and(eq(availabilityPatterns.businessId, scope.businessId), eq(availabilityPatterns.partyId, partyId)),
    );

/**
 * A handyman's standing week as the people who keep it honest need it: what it offers, who last
 * vouched for it, and which of its days have lapsed for want of a recent confirmation.
 */
export async function standingWeek(
  scope: BusinessScope,
  contractorPartyId: string,
  now: Date = new Date(),
): Promise<StandingWeek> {
  const engaged = await isEngaged(scope, contractorPartyId);
  const vouchDays = await availabilityVouchDays(scope);
  return readStandingWeek(await standingRows(scope, contractorPartyId), { engaged }, { now, vouchDays });
}

/** The standing week as it was vouched for, however long ago: what work already sold on it reads. */
export async function vouchedWeek(scope: BusinessScope, contractorPartyId: string): Promise<StandingWeek> {
  const engaged = await isEngaged(scope, contractorPartyId);
  return readStandingWeek(
    await standingRows(scope, contractorPartyId),
    { engaged },
    { now: new Date(), vouchDays: null },
  );
}

export interface CapacityQuery {
  contractorPartyId: string;
  /** The first day, 'YYYY-MM-DD' in UK time. */
  from: string;
  /** How many consecutive days, from that day. */
  days: number;
  /** A place in the diary to read past: what the days could take if it were not there. */
  ignoreBookingId?: string;
  /** Pricing demand counts confirmed bookings, never a hold. */
  bookedOnly?: boolean;
  /** Days already sold to the booking being read: a lapsed confirmation does not shut them. */
  soldDays?: readonly string[];
  /**
   * Days of a place the job already holds and is not growing: no room between jobs is asked on
   * them, so a place made before that room was kept, or under a smaller setting, stays where it is.
   */
  keptDays?: readonly string[];
  /** A later extra-work visit to read past, as `ignoreBookingId` reads past a booking. */
  ignoreExtraWorkId?: string;
  /** A home visit to read past, as `ignoreBookingId` reads past a booking. */
  ignoreHomeVisitId?: string;
  /** Today's cut-offs do not apply: the question is about a visit already given. */
  visitUnderWay?: boolean;
  /**
   * Days he is asking to open: one nothing opens, or that he typed shut, is read as a day typed open.
   * A blocked date, a day gone and a day already open keep what they have.
   */
  openingDays?: readonly string[];
}

export interface TakenDay {
  /** The minutes of each part of the day the work in it takes. */
  taken: Record<DayPart, number>;
  /** The minutes of each part a newcomer must leave clear besides: one gap for each job there. */
  between: Record<DayPart, number>;
}

/**
 * What is taken of each half of each day: by confirmed bookings, by the later visits accepted extra
 * work was given, by the partner's part of a team day or second visit, and by holds that have not run out. A hold that has run out takes nothing, whether
 * or not anyone has tidied it away.
 */
export async function takenMinutes(
  scope: BusinessScope,
  query: {
    contractorPartyId: string;
    from: string;
    to: string;
    ignoreBookingId?: string;
    ignoreExtraWorkId?: string;
    ignoreHomeVisitId?: string;
    bookedOnly?: boolean;
  },
  now: Date,
): Promise<Map<string, TakenDay>> {
  const booked = await scope.tx
    .select({ slot: bookings.slot, days: bookings.days, minutes: bookings.minutes })
    .from(bookings)
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        eq(bookings.contractorPartyId, query.contractorPartyId),
        lte(bookings.firstDay, query.to),
        gte(bookings.lastDay, query.from),
        query.bookedOnly
          ? eq(bookings.status, 'confirmed')
          : or(
              eq(bookings.status, 'confirmed'),
              and(eq(bookings.status, 'held'), gt(bookings.holdExpiresAt, now)),
            ),
        ...(query.ignoreBookingId
          ? [
              ne(bookings.id, query.ignoreBookingId),
              or(isNull(bookings.changeOfBookingId), ne(bookings.changeOfBookingId, query.ignoreBookingId)),
            ]
          : []),
      ),
    );
  const later = (await heldExtraVisits(scope, query.contractorPartyId)).filter(
    (visit) => visit.extraWorkId !== query.ignoreExtraWorkId,
  );
  const visits = (await heldHomeVisits(scope, query.contractorPartyId)).filter(
    (visit) => visit.visitId !== query.ignoreHomeVisitId,
  );
  const parts = await heldTeamParts(
    scope,
    query.contractorPartyId,
    now,
    query.bookedOnly,
    query.ignoreBookingId,
  );
  const gap = await betweenJobsMinutes(scope);
  const taken = new Map<string, TakenDay>();
  for (const row of [...booked, ...later, ...visits, ...parts])
    for (const day of row.days) {
      const on = taken.get(day) ?? {
        taken: { am: 0, pm: 0, evening: 0 },
        between: { am: 0, pm: 0, evening: 0 },
      };
      for (const half of row.slot === 'full_day' ? HALF_DAYS : [row.slot]) {
        on.taken[half] += row.slot === 'full_day' ? SLOT_CAPACITY_MIN[half] : row.minutes;
        on.between[half] += gap;
      }
      taken.set(day, on);
    }
  return taken;
}

/**
 * The later extra-work visits that stand in a handyman's diary. One stands while its job's booking
 * is confirmed with him and the work is not reported done, so a cancelled, finished or reassigned
 * job frees or moves its days with nothing else to write.
 * Left without a handyman, every diary's.
 */
export async function heldExtraVisits(scope: BusinessScope, contractorPartyId?: string) {
  const rows = await scope.tx
    .select({
      extraWorkId: extraWork.id,
      jobId: extraWork.jobId,
      bookingId: bookings.id,
      days: extraWork.visitDays,
      slot: extraWork.visitSlot,
      minutes: extraWork.visitMinutes,
    })
    .from(extraWork)
    .innerJoin(
      bookings,
      and(
        eq(bookings.businessId, extraWork.businessId),
        eq(bookings.jobId, extraWork.jobId),
        eq(bookings.status, 'confirmed'),
        isNull(bookings.changeOfBookingId),
      ),
    )
    .innerJoin(jobs, and(eq(jobs.businessId, extraWork.businessId), eq(jobs.id, extraWork.jobId)))
    .where(
      and(
        eq(extraWork.businessId, scope.businessId),
        contractorPartyId ? eq(bookings.contractorPartyId, contractorPartyId) : undefined,
        isNotNull(extraWork.visitDays),
        notInArray(jobs.stage, ['verifying', 'done', 'closed', 'cancelled']),
      ),
    );
  return rows.map((row) => ({ ...row, days: row.days!, slot: row.slot!, minutes: row.minutes! }));
}

/**
 * The partner parts of team days and two visits that stand in a partner's diary, one per job. A part stands while the
 * very booking it was placed with is confirmed, or held and not run out, with the lead starting on the part's `day`,
 * so a released, lapsed or replaced booking frees the partner with nothing else written. `bookedOnly` counts confirmed bookings'.
 */
export async function heldTeamParts(
  scope: BusinessScope,
  partnerPartyId: string,
  now: Date,
  bookedOnly = false,
  /** A booking being replaced or re-held: the part placed with it is not counted against itself. */
  ignoreBookingId?: string,
) {
  const rows = await scope.tx
    .select({
      partId: jobParts.id,
      day: sql<string>`coalesce(${jobParts.partnerDay}, ${jobParts.day})`,
      slot: jobParts.slot,
      minutes: jobParts.minutes,
    })
    .from(jobParts)
    .innerJoin(
      bookings,
      and(
        eq(bookings.businessId, jobParts.businessId),
        eq(bookings.id, jobParts.bookingId),
        eq(bookings.contractorPartyId, jobParts.leadPartyId),
        eq(bookings.firstDay, jobParts.day),
        isNull(bookings.changeOfBookingId),
        eq(bookings.offerHold, false),
        bookedOnly
          ? eq(bookings.status, 'confirmed')
          : or(
              eq(bookings.status, 'confirmed'),
              and(eq(bookings.status, 'held'), gt(bookings.holdExpiresAt, now)),
            ),
      ),
    )
    .innerJoin(jobs, and(eq(jobs.businessId, jobParts.businessId), eq(jobs.id, jobParts.jobId)))
    .where(
      and(
        eq(jobParts.businessId, scope.businessId),
        eq(jobParts.partnerPartyId, partnerPartyId),
        ignoreBookingId ? ne(jobParts.bookingId, ignoreBookingId) : undefined,
        notInArray(jobs.stage, ['verifying', 'done', 'closed', 'cancelled']),
      ),
    );
  return rows.map((row) => ({ ...row, days: [row.day] }));
}

/** The booked home visits, each taking its time of one half day: every handyman's, or one's. */
export const heldHomeVisits = (scope: BusinessScope, contractorPartyId?: string) =>
  homeVisitsIn(scope, ['booked'], contractorPartyId);

/**
 * The home visits a diary marks: the booked ones, and the finished ones, which stay on their day as a
 * finished job's booking does. Only a booked one takes room from the resolver.
 */
export const diaryHomeVisits = (scope: BusinessScope, contractorPartyId: string) =>
  homeVisitsIn(scope, ['booked', 'done'], contractorPartyId);

async function homeVisitsIn(
  scope: BusinessScope,
  statuses: ('booked' | 'done')[],
  contractorPartyId?: string,
) {
  const rows = await scope.tx
    .select({
      visitId: homeVisits.id,
      contractorPartyId: homeVisits.contractorPartyId,
      day: homeVisits.day,
      slot: homeVisits.slot,
      letRooms: schema.properties.letRooms,
    })
    .from(homeVisits)
    .innerJoin(
      schema.properties,
      and(
        eq(schema.properties.businessId, homeVisits.businessId),
        eq(schema.properties.id, homeVisits.propertyId),
      ),
    )
    .where(
      and(
        eq(homeVisits.businessId, scope.businessId),
        inArray(homeVisits.status, statuses),
        contractorPartyId ? eq(homeVisits.contractorPartyId, contractorPartyId) : undefined,
      ),
    );
  return rows.map((row) => ({
    visitId: row.visitId,
    contractorPartyId: row.contractorPartyId!,
    day: row.day!,
    days: [row.day!],
    slot: row.slot!,
    minutes: homeVisitMinutes(row.letRooms),
  }));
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
  const rows = await standingRows(scope, contractorPartyId);
  const vouchDays = await availabilityVouchDays(scope);
  const week = readStandingWeek(rows, { engaged }, { now, vouchDays });
  const asVouched = readStandingWeek(rows, { engaged }, { now, vouchDays: null });
  const sold = new Set(query.soldDays);
  const opening = new Set(query.openingDays);
  const kept = new Set(query.keptDays);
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
          evening: availabilityExceptions.evening,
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
            isNull(availabilityExceptions.clearedAt),
          ),
        )
    ).map((r) => [r.day, r]),
  );

  const taken = await takenMinutes(
    scope,
    {
      contractorPartyId,
      from,
      to,
      ignoreBookingId: query.ignoreBookingId,
      ignoreExtraWorkId: query.ignoreExtraWorkId,
      ignoreHomeVisitId: query.ignoreHomeVisitId,
      bookedOnly: query.bookedOnly,
    },
    now,
  );

  return Array.from({ length: days }, (_, i) => {
    const day = addDays(from, i);
    const usual = sold.has(day) ? asVouched : week;
    const facts = {
      day,
      engaged,
      blocked: blocked.has(day),
      typed: typed.get(day) ?? null,
      standing: usual.publishableDays.get(weekdayOf(day)) ?? null,
      standingEvening: usual.publishableEvenings.has(weekdayOf(day)),
      taken: taken.get(day)?.taken ?? null,
      between: kept.has(day) ? null : (taken.get(day)?.between ?? null),
      visitUnderWay: query.visitUnderWay,
    };
    const capacity = resolveDay(facts, now);
    if (!opening.has(day) || capacity.window) return capacity;
    const asked = { isAvailable: true, evening: capacity.eveningMinutes > 0, startTime: null, endTime: null };
    return resolveDay({ ...facts, typed: asked }, now);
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
