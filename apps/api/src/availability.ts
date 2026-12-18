/**
 * A handyman's diary as its keeper sees and sets it: his standing week, his days off and one-off
 * days, and the fortnight ahead as the one resolver offers it to customers. Ben keeps anyone's
 * (`diaries.manage`); a handyman keeps his own (`diary.manage_own`), the same route his own screen
 * will use. Whoever writes a day vouches for it: their party is `confirmed_by` on the standing week
 * and `set_by` on a typed day, so a day is offered only once a named person has said it is right.
 *
 * Every write goes through `@handy-os/scheduling` (`setStandingDay`, `setTypedDay`,
 * `setTypedEvening`, `clearTypedDay`), each a row change and its event; the reads are the resolver's.
 */
import {
  isUuid,
  partyActor,
  type Actor,
  type AvailabilityChangeRequest,
  type AvailabilityChangeView,
  type AvailabilityClash,
  type HandymanAvailabilityView,
} from '@handy-os/contracts';
import { enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import { raiseDateClash } from '@handy-os/desk';
import { daytimeHours } from '@handy-os/domain';
import { can, loadPrincipal, type Principal } from '@handy-os/identity';
import {
  addDays,
  capacityOverDays,
  clearOnCallNight,
  clearTypedDay,
  dayHalves,
  HALF_DAYS,
  lockDiary,
  resolveDay,
  onCallNightsOf,
  setOnCallNight,
  setStandingDay,
  setTypedDay,
  setTypedEvening,
  standingWeek,
  vouchedWeek,
  ukDay,
  ukParts,
  weekdayOf,
  workOnClosingDays,
  heldExtraVisits,
  diaryHomeVisits,
  homeVisitsOnClosingDays,
  type WorkOnClosingDay,
} from '@handy-os/scheduling';
import { and, asc, eq, gt, gte, inArray, isNull, lte, or } from 'drizzle-orm';
import { areaOf, loadJobs } from './views/jobs';

const {
  availabilityExceptions,
  availabilityPatterns,
  bookings,
  homeVisits,
  jobClaims,
  jobs,
  objectives,
  parties,
  properties,
} = schema;

/** How many days ahead the diary is shown: the fortnight a customer is most often offered. */
export const DIARY_DAYS_SHOWN = 14;

/** Why a diary change was refused, as the route words it. */
export class AvailabilityRefused extends Error {
  constructor(
    readonly code: 'not_found' | 'invalid' | 'past_day' | 'home_visit',
    message: string,
  ) {
    super(message);
    this.name = 'AvailabilityRefused';
  }
}

/** Whether this person keeps that handyman's diary: Ben anyone's, a handyman his own. */
const keeps = (principal: Principal, partyId: string) =>
  can(principal, 'diaries.manage') || (can(principal, 'diary.manage_own') && principal.partyId === partyId);

/** The handyman, when the person asking keeps his diary and he works with the business. */
async function diaryOwner(scope: BusinessScope, principal: Principal, partyId: string) {
  if (!isUuid(partyId) || !keeps(principal, partyId)) return null;
  const owner = await loadPrincipal(scope, partyId);
  if (!owner || !can(owner, 'offers.respond')) return null;
  const [party] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)));
  return party ? { partyId, name: party.name } : null;
}

type Unclaimed = { status: 'to_claim' | 'awaiting_payment'; movable?: true };

/**
 * The jobs among these that a customer has bought for whoever claims them and nobody has claimed:
 * paid and waiting (`to_claim`), or still being paid for. A hold under one is in a diary only to keep
 * the customer's day. A paid flexible one is `movable`: she was told no day, so its holder may shut
 * the time and the hold moves.
 */
async function unclaimedJobs(
  scope: BusinessScope,
  jobIds: readonly string[],
): Promise<Map<string, Unclaimed>> {
  if (!jobIds.length) return new Map();
  const claims = await scope.tx
    .select({ jobId: jobClaims.jobId, status: jobClaims.status, flexThrough: jobClaims.flexThrough })
    .from(jobClaims)
    .where(
      and(
        eq(jobClaims.businessId, scope.businessId),
        inArray(jobClaims.jobId, [...jobIds]),
        inArray(jobClaims.status, ['awaiting_payment', 'open']),
      ),
    );
  return new Map(
    claims.map((claim) => [
      claim.jobId,
      claim.status !== 'open'
        ? { status: 'awaiting_payment' }
        : { status: 'to_claim', ...(claim.flexThrough ? { movable: true } : {}) },
    ]),
  );
}

/** Who an actor is, in words: a person's name, or "Handy" for the system. */
async function namesOf(
  scope: BusinessScope,
  actors: readonly (string | null)[],
): Promise<Map<string, string>> {
  const ids = [
    ...new Set(
      actors.flatMap((actor) =>
        actor?.startsWith('party:') && isUuid(actor.slice(6)) ? [actor.slice(6)] : [],
      ),
    ),
  ];
  const rows = ids.length
    ? await scope.tx
        .select({ id: parties.id, name: parties.displayName })
        .from(parties)
        .where(and(eq(parties.businessId, scope.businessId), inArray(parties.id, ids)))
    : [];
  const byId = new Map(rows.map((row) => [row.id, row.name]));
  return new Map(
    actors.flatMap((actor): Array<[string, string]> =>
      actor ? [[actor, actor.startsWith('party:') ? (byId.get(actor.slice(6)) ?? 'Someone') : 'Handy']] : [],
    ),
  );
}

async function viewOf(
  scope: BusinessScope,
  owner: { partyId: string; name: string },
  now: Date,
): Promise<HandymanAvailabilityView> {
  const today = ukDay(now);
  const week = await scope.tx
    .select()
    .from(availabilityPatterns)
    .where(
      and(
        eq(availabilityPatterns.businessId, scope.businessId),
        eq(availabilityPatterns.partyId, owner.partyId),
      ),
    )
    .orderBy(asc(availabilityPatterns.dayOfWeek));
  const typed = await scope.tx
    .select()
    .from(availabilityExceptions)
    .where(
      and(
        eq(availabilityExceptions.businessId, scope.businessId),
        eq(availabilityExceptions.partyId, owner.partyId),
        gte(availabilityExceptions.day, today),
        isNull(availabilityExceptions.clearedAt),
      ),
    )
    .orderBy(asc(availabilityExceptions.day));
  const names = await namesOf(scope, [
    ...week.map((row) => row.confirmedBy),
    ...typed.map((row) => row.setBy),
  ]);
  const standing = await standingWeek(scope, owner.partyId, now);
  const diary = await capacityOverDays(
    scope,
    { contractorPartyId: owner.partyId, from: today, days: DIARY_DAYS_SHOWN },
    now,
  );
  const halves = halvesOf(week, diary);
  const booked = await bookedDays(scope, owner.partyId, today, halves, now);
  const visits = await visitDays(scope, owner.partyId, today, halves);
  return {
    partyId: owner.partyId,
    name: owner.name,
    state: standing.state,
    week: week.map((row) => ({
      dayOfWeek: row.dayOfWeek,
      isActive: row.isActive,
      evening: row.evening,
      startTime: row.startTime,
      endTime: row.endTime,
      vouchedBy: row.confirmedBy ? (names.get(row.confirmedBy) ?? null) : null,
      vouchedAt: row.confirmedAt ? row.confirmedAt.toISOString() : null,
      lapsed: standing.lapsedDays.includes(row.dayOfWeek),
    })),
    typedDays: typed.map((row) => ({
      day: row.day,
      isAvailable: row.isAvailable,
      evening: row.evening,
      startTime: row.startTime,
      endTime: row.endTime,
      setBy: names.get(row.setBy) ?? 'Handy',
      setAt: row.setAt.toISOString(),
    })),
    diary: diary.map((day) => ({
      day: day.day,
      offered: day.offered,
      basis: day.basis,
      startTime: day.window?.startTime ?? null,
      endTime: day.window?.endTime ?? null,
      morningMinutes: day.freeMinutes.am,
      afternoonMinutes: day.freeMinutes.pm,
      eveningMinutes: day.eveningMinutes,
    })),
    onCallNights: await onCallNightsOf(scope, owner.partyId, {
      from: today,
      to: addDays(today, DIARY_DAYS_SHOWN - 1),
    }),
    bookings: booked,
    homeVisits: visits,
  };
}

const clockOf = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
const minuteOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
/** The days the diary lists work on: from this week's Monday through the fortnight shown. */
function daysShown(today: string): { monday: string; last: string } {
  const monday = addDays(today, -((weekdayOf(today) + 6) % 7));
  return { monday, last: addDays(monday, DIARY_DAYS_SHOWN - 1) };
}

/**
 * His hours on a day: as the resolver opens it, else his standing weekday, else none, which the
 * scheduler reads as the standard morning and afternoon. The same halves place a visit whose
 * booking has no start of its own, as his day's route does.
 */
const halvesOf =
  (
    week: ReadonlyArray<{
      dayOfWeek: number;
      isActive: boolean;
      evening: boolean;
      startTime: string;
      endTime: string;
    }>,
    diary: ReadonlyArray<{ day: string; window?: { startTime: string | null; endTime: string | null } }>,
  ) =>
  (day: string) => {
    const window = diary.find((item) => item.day === day)?.window;
    if (window?.startTime && window.endTime) return dayHalves(window);
    const usual = week.find((row) => row.dayOfWeek === weekdayOf(day));
    const hours = usual?.isActive && usual.startTime < usual.endTime && daytimeHours(usual, usual.evening);
    return dayHalves(hours || undefined);
  };

/** His home visits on those days, booked or finished, each at the opening of its half. */
async function visitDays(
  scope: BusinessScope,
  partyId: string,
  today: string,
  halvesOn: ReturnType<typeof halvesOf>,
): Promise<NonNullable<HandymanAvailabilityView['homeVisits']>> {
  const { monday, last } = daysShown(today);
  const held = (await diaryHomeVisits(scope, partyId)).filter(
    (visit) => visit.day >= monday && visit.day <= last,
  );
  if (!held.length) return [];
  const homes = await scope.tx
    .select({
      visitId: homeVisits.id,
      landlordId: homeVisits.landlordId,
      address: properties.address,
      postcode: properties.postcode,
    })
    .from(homeVisits)
    .innerJoin(
      properties,
      and(eq(properties.businessId, homeVisits.businessId), eq(properties.id, homeVisits.propertyId)),
    )
    .where(
      and(
        eq(homeVisits.businessId, scope.businessId),
        inArray(
          homeVisits.id,
          held.map((visit) => visit.visitId),
        ),
      ),
    );
  return held
    .flatMap((visit) => {
      const home = homes.find((row) => row.visitId === visit.visitId);
      if (!home) return [];
      const halves = halvesOn(visit.day);
      const opens = halves[visit.slot]?.start ?? (halves.am ?? halves.pm)?.start ?? minuteOf('09:00');
      const town = (home.address as { town?: string } | null)?.town?.trim() || null;
      return [
        {
          visitId: visit.visitId,
          landlordId: home.landlordId,
          area: areaOf({ line1: null, line2: null, town, postcode: home.postcode }),
          day: visit.day,
          startTime: clockOf(opens),
          minutes: visit.minutes,
        },
      ];
    })
    .sort((a, b) => (a.day + a.startTime).localeCompare(b.day + b.startTime));
}

/**
 * The Handy work on his days from this week's Monday through the fortnight shown, a row a day. A
 * visit starts where its booking says; a booking older than that starts at the opening of its half.
 * A job of more than a day takes each day's hours in turn, from the start of the day after its first.
 */
async function bookedDays(
  scope: BusinessScope,
  partyId: string,
  today: string,
  halvesOn: ReturnType<typeof halvesOf>,
  now: Date,
): Promise<HandymanAvailabilityView['bookings']> {
  const { monday, last } = daysShown(today);
  const booked = await scope.tx
    .select({
      jobId: bookings.jobId,
      status: bookings.status,
      slot: bookings.slot,
      days: bookings.days,
      minutes: bookings.minutes,
      startsAt: bookings.startsAt,
    })
    .from(bookings)
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        eq(bookings.contractorPartyId, partyId),
        isNull(bookings.changeOfBookingId),
        gte(bookings.lastDay, monday),
        lte(bookings.firstDay, last),
        or(
          eq(bookings.status, 'confirmed'),
          and(eq(bookings.status, 'held'), gt(bookings.holdExpiresAt, now)),
        ),
      ),
    )
    .orderBy(asc(bookings.firstDay));
  const later = (await heldExtraVisits(scope, partyId))
    .filter((visit) => visit.days.at(-1)! >= monday && visit.days[0]! <= last)
    .map(({ jobId, slot, days, minutes }) => ({
      jobId,
      status: 'confirmed' as const,
      slot,
      days,
      minutes,
      startsAt: null,
    }));
  const rows = [...booked, ...later];
  if (!rows.length) return [];
  const records = await loadJobs(
    scope,
    rows.map((row) => row.jobId),
  );
  const unclaimed = await unclaimedJobs(
    scope,
    rows.map((row) => row.jobId),
  );
  const out: HandymanAvailabilityView['bookings'] = [];
  for (const row of rows) {
    const record = records.get(row.jobId);
    if (!record) continue;
    const hold = row.status === 'held' ? unclaimed.get(row.jobId) : undefined;
    const status = row.status !== 'held' ? 'confirmed' : hold?.status === 'to_claim' ? 'to_claim' : 'held';
    let left = row.minutes;
    row.days.forEach((day, index) => {
      const halves = halvesOn(day);
      const opens = (halves.am ?? halves.pm)?.start ?? minuteOf('09:00');
      const closes = (halves.pm ?? halves.am)?.end ?? minuteOf('18:00');
      let start: number;
      if (index === 0 && row.startsAt && ukDay(row.startsAt) === day) {
        const clock = ukParts(row.startsAt);
        start = clock.hour * 60 + clock.minute;
      } else if (row.slot === 'full_day' || index > 0) start = opens;
      else start = row.slot === 'evening' ? minuteOf('18:00') : (halves[row.slot]?.start ?? opens);
      const minutes = row.slot === 'full_day' ? Math.min(left, Math.max(60, closes - start)) : left;
      left -= minutes;
      if (minutes < 1 || day < monday || day > last) return;
      out.push({
        jobId: row.jobId,
        title: record.card.title,
        area: record.card.area,
        day,
        startTime: clockOf(Math.min(start, 23 * 60 + 59)),
        minutes,
        status,
        ...(hold?.movable ? { movable: true as const } : {}),
      });
    });
  }
  return out.sort((a, b) => (a.day + a.startTime).localeCompare(b.day + b.startTime));
}

/** A handyman's diary for the person who keeps it. Null when they do not, or he is not a handyman here. */
export async function handymanAvailability(
  scope: BusinessScope,
  principal: Principal,
  partyId: string,
  now: Date,
): Promise<HandymanAvailabilityView | null> {
  const owner = await diaryOwner(scope, principal, partyId);
  return owner ? viewOf(scope, owner, now) : null;
}

const before = (start: string, end: string) => start < end;

/** The live holds on this diary that only keep the day of a job nobody has claimed. */
async function unclaimedHolds(scope: BusinessScope, partyId: string, today: string, now: Date) {
  const held = await scope.tx
    .select({ bookingId: bookings.id, jobId: bookings.jobId, days: bookings.days, slot: bookings.slot })
    .from(bookings)
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        eq(bookings.contractorPartyId, partyId),
        eq(bookings.status, 'held'),
        gt(bookings.holdExpiresAt, now),
        // An offer on the same job holds a day that is the offering handyman's own.
        eq(bookings.offerHold, false),
        isNull(bookings.changeOfBookingId),
        gte(bookings.lastDay, today),
      ),
    );
  const unclaimed = await unclaimedJobs(
    scope,
    held.map((hold) => hold.jobId),
  );
  return held.flatMap((hold) => {
    const standing = unclaimed.get(hold.jobId);
    return standing ? [{ ...hold, ...standing }] : [];
  });
}

/**
 * The holds whose half a change closes while leaving the day open, which `clashesOf` does not count:
 * a typed day's new hours, or an evening switched on over hours that ran into it, which moves where
 * the day is split. Read before the change is written.
 */
async function halvesClosedUnder(
  scope: BusinessScope,
  partyId: string,
  change: AvailabilityChangeRequest,
  holds: Awaited<ReturnType<typeof unclaimedHolds>>,
  now: Date,
): Promise<WorkOnClosingDay[]> {
  const closed: WorkOnClosingDay[] = [];
  for (const { bookingId, jobId, days, slot } of holds) {
    // An evening is not a half of the daytime: switching one off is `assertNoEveningBooked`'s.
    const needed = slot === 'full_day' ? HALF_DAYS : slot === 'evening' ? [] : [slot];
    for (const day of [...days].sort()) {
      const typed = change.days?.find((row) => row.day === day);
      const usual = change.week?.find(
        (row) => row.dayOfWeek === weekdayOf(day) && row.isActive && row.evening,
      );
      // A day typed off is `clashesOf`'s.
      if (typed ? typed.isAvailable === false || (!typed.isAvailable && !typed.evening) : !usual) continue;
      const [open] = await capacityOverDays(
        scope,
        { contractorPartyId: partyId, from: day, days: 1, ignoreBookingId: bookingId, soldDays: days },
        now,
      );
      if (!open?.window || (!typed && open.basis !== 'standing_pattern')) continue;
      const hours = typed?.isAvailable
        ? { startTime: typed.startTime!, endTime: typed.endTime! }
        : typed
          ? open.window
          : usual!;
      const kept = daytimeHours(hours, typed ? (typed.evening ?? open.eveningMinutes > 0) : true);
      const was = dayHalves(open.window);
      const will = kept ? dayHalves(kept) : { am: null, pm: null };
      if (!needed.some((half) => was[half] && !will[half])) continue;
      closed.push({ bookingId, jobId, day, slot, status: 'held' });
      break;
    }
  }
  return closed;
}

/** The jobs behind the work a change would shut a day under, each with its title. */
async function titled(
  scope: BusinessScope,
  work: readonly WorkOnClosingDay[],
  unclaimed: ReadonlyMap<string, Unclaimed>,
): Promise<AvailabilityClash[]> {
  if (!work.length) return [];
  const rows = await scope.tx
    .select({ jobId: jobs.id, title: objectives.title })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        inArray(
          jobs.id,
          work.map((item) => item.jobId),
        ),
      ),
    );
  const titles = new Map(rows.map((row) => [row.jobId, row.title]));
  return work.map((item) => ({
    jobId: item.jobId,
    title: titles.get(item.jobId) ?? 'A job',
    day: item.day,
    slot: item.slot,
    status: unclaimed.get(item.bookingId)?.status ?? item.status,
    ...(unclaimed.get(item.bookingId)?.movable ? { movable: true as const } : {}),
  }));
}

/**
 * An evening holding Handy work never closes by a tap: switching it off over a booked or held
 * evening is refused, and Ben moves the job first. A whole day shut is `clashesOf`'s.
 */
async function assertNoEveningBooked(
  scope: BusinessScope,
  partyId: string,
  change: AvailabilityChangeRequest,
  today: string,
  now: Date,
): Promise<void> {
  const weekdays = new Set(
    (change.week ?? []).filter((row) => row.isActive && row.evening === false).map((row) => row.dayOfWeek),
  );
  const days = new Set(
    (change.days ?? [])
      .filter((row) => row.evening === false && row.isAvailable !== false)
      .map((row) => row.day),
  );
  if (!weekdays.size && !days.size) return;
  const held = await scope.tx
    .select({ days: schema.bookings.days })
    .from(schema.bookings)
    .where(
      and(
        eq(schema.bookings.businessId, scope.businessId),
        eq(schema.bookings.contractorPartyId, partyId),
        eq(schema.bookings.slot, 'evening'),
        gte(schema.bookings.lastDay, today),
        or(
          eq(schema.bookings.status, 'confirmed'),
          and(eq(schema.bookings.status, 'held'), gt(schema.bookings.holdExpiresAt, now)),
        ),
      ),
    );
  const typedOn = new Set((change.days ?? []).filter((row) => row.evening === true).map((row) => row.day));
  if (
    held.some((row) =>
      row.days.some(
        (day) => day >= today && !typedOn.has(day) && (days.has(day) || weekdays.has(weekdayOf(day))),
      ),
    )
  )
    throw new AvailabilityRefused('invalid', 'an evening is booked then: ask Ben to move the job first');
}

/**
 * The Handy work a change would leave on a shut day: a day typed off that was open, a weekday
 * switched off that was on, or a typed working day taken back on a weekday he does not work.
 * A day he has typed in as a working day stays open whatever his week says.
 */
async function clashesOf(
  scope: BusinessScope,
  partyId: string,
  change: AvailabilityChangeRequest,
  today: string,
  now: Date,
): Promise<WorkOnClosingDay[]> {
  const week = await scope.tx
    .select({ dayOfWeek: availabilityPatterns.dayOfWeek, isActive: availabilityPatterns.isActive })
    .from(availabilityPatterns)
    .where(
      and(eq(availabilityPatterns.businessId, scope.businessId), eq(availabilityPatterns.partyId, partyId)),
    );
  const typed = await scope.tx
    .select({ day: availabilityExceptions.day, isAvailable: availabilityExceptions.isAvailable })
    .from(availabilityExceptions)
    .where(
      and(
        eq(availabilityExceptions.businessId, scope.businessId),
        eq(availabilityExceptions.partyId, partyId),
        gte(availabilityExceptions.day, today),
        isNull(availabilityExceptions.clearedAt),
      ),
    );
  const standing = await vouchedWeek(scope, partyId);
  const wasActive = new Set(week.filter((row) => row.isActive).map((row) => row.dayOfWeek));
  const typedOff = new Set(typed.filter((row) => !row.isAvailable).map((row) => row.day));
  const typedOn = new Set(typed.filter((row) => row.isAvailable).map((row) => row.day));
  const cleared = new Set(change.clearDays ?? []);
  // A day that names only its evening leaves the daytime alone, so it shuts and opens nothing here.
  const daytime = (change.days ?? []).filter((row) => row.isAvailable !== undefined);
  const keepOpen = [
    ...[...typedOn].filter((day) => !cleared.has(day) && !daytime.some((row) => row.day === day)),
    ...daytime.filter((row) => row.isAvailable).map((row) => row.day),
  ];
  const days = [
    ...daytime.filter((row) => !row.isAvailable && !typedOff.has(row.day)).map((row) => row.day),
    ...[...cleared].filter((day) => {
      if (!typedOn.has(day)) return false;
      const weekday = weekdayOf(day);
      const changed = change.week?.find((row) => row.dayOfWeek === weekday);
      const window = changed
        ? changed.isActive
          ? changed
          : null
        : (standing.publishableDays.get(weekday) ?? null);
      return !resolveDay({ day, engaged: true, blocked: false, standing: window }, now).window;
    }),
  ];
  const weekdays = (change.week ?? [])
    .filter((row) => !row.isActive && wasActive.has(row.dayOfWeek))
    .map((row) => row.dayOfWeek);
  const shutting = { contractorPartyId: partyId, from: today, days, weekdays, keepOpen };
  // A home visit has no customer to send a date picker: it is handed back on the visit itself first.
  if ((await homeVisitsOnClosingDays(scope, shutting)).length)
    throw new AvailabilityRefused('home_visit', 'a home visit is booked that day: hand it back first');
  return workOnClosingDays(scope, shutting, now);
}

/**
 * Change a handyman's diary, vouched for by whoever asks, and answer with the diary as it then stands.
 * The whole change is written or none of it: a day is named once, and typed days are from today on.
 * A change that would shut a day under Handy work is never silent (captain, 25 Oct 2026): unless it
 * says to keep the work or move it, nothing is written and the answer names the work. Moved, its
 * customer is sent the date picker (`booking.day_move`). A handyman can neither shut the day of a job
 * nobody has claimed nor close its held half with a typed day's hours: that is Ben's to decide. A
 * flexible job's held place is the exception: he may shut it, and it moves under either choice, which
 * is about his other work there. With no other work, `keep` has nothing to keep and nothing is written.
 */
export async function changeHandymanAvailability(
  scope: BusinessScope,
  principal: Principal,
  partyId: string,
  change: AvailabilityChangeRequest,
  now: Date,
): Promise<AvailabilityChangeView> {
  const owner = await diaryOwner(scope, principal, partyId);
  if (!owner) throw new AvailabilityRefused('not_found', 'no handyman diary this person keeps');
  const today = ukDay(now);
  const weekdays = (change.week ?? []).map((row) => row.dayOfWeek);
  const days = [...(change.days ?? []).map((row) => row.day), ...(change.clearDays ?? [])];
  const nights = (change.onCall ?? []).map((row) => row.night);
  if (
    new Set(weekdays).size !== weekdays.length ||
    new Set(days).size !== days.length ||
    new Set(nights).size !== nights.length
  )
    throw new AvailabilityRefused('invalid', 'a day is named once');
  for (const row of change.week ?? [])
    if (!before(row.startTime, row.endTime))
      throw new AvailabilityRefused('invalid', 'a day’s hours must end after they start');
  for (const row of change.days ?? []) {
    const hours = row.startTime !== undefined || row.endTime !== undefined;
    if (row.isAvailable === undefined && (row.evening === undefined || hours))
      throw new AvailabilityRefused('invalid', 'a day says its daytime, or only its evening');
    if (row.isAvailable === false && hours)
      throw new AvailabilityRefused('invalid', 'a day off has no hours');
    if (row.isAvailable && (!row.startTime || !row.endTime || !before(row.startTime, row.endTime)))
      throw new AvailabilityRefused('invalid', 'a working day has its hours, ending after they start');
  }
  if ([...days, ...nights].some((day) => day < today))
    throw new AvailabilityRefused('past_day', 'a day already gone stays as it was');
  if ([...days, ...nights].some((day) => day > addDays(today, 365)))
    throw new AvailabilityRefused('invalid', 'a day is at most a year ahead');

  // No hold is given on his diary while it changes, so the work found is all the work there is.
  await lockDiary(scope, partyId);
  const holds = await unclaimedHolds(scope, partyId, today, now);
  const unclaimed = new Map<string, Unclaimed>(holds.map((hold) => [hold.bookingId, hold]));
  const shut = await clashesOf(scope, partyId, change, today, now);
  await assertNoEveningBooked(scope, partyId, change, today, now);
  const decides = can(principal, 'diaries.manage');
  const halved = decides
    ? []
    : await halvesClosedUnder(
        scope,
        partyId,
        change,
        holds.filter((hold) => !shut.some((item) => item.bookingId === hold.bookingId)),
        now,
      );
  const work = [...shut, ...halved];
  const clashes = await titled(scope, work, unclaimed);
  const others = work.some((item) => !unclaimed.has(item.bookingId));
  const notHis =
    !decides &&
    work.some((item) => {
      const hold = unclaimed.get(item.bookingId);
      return hold && !(hold.movable && (change.clashes === 'move' || (change.clashes === 'keep' && others)));
    });
  if (notHis || (clashes.length && !change.clashes))
    return { saved: false, clashes, diary: await viewOf(scope, owner, now) };

  const by: Actor = partyActor(principal.partyId);
  for (const row of change.week ?? []) await setStandingDay(scope, { partyId, ...row, by }, now);
  for (const row of change.days ?? []) {
    const { day, isAvailable, evening, startTime, endTime } = row;
    if (isAvailable === undefined) await setTypedEvening(scope, { partyId, day, evening: evening!, by }, now);
    else await setTypedDay(scope, { partyId, day, isAvailable, evening, startTime, endTime, by }, now);
  }
  for (const day of change.clearDays ?? []) await clearTypedDay(scope, { partyId, day, by }, now);
  for (const { night, onCall } of change.onCall ?? [])
    await (onCall ? setOnCallNight : clearOnCallNight)(scope, { partyId, night, by }, now);
  // Moving it is the customer's choice of day: she is sent the date picker by itself, and the
  // handyman is told (ruling 252, the founder's decision of 18 Nov 2026). Ben has it only when no link can go.
  // A later extra-work visit has no picker of its own, so a shut one is Ben's to move.
  if (change.clashes)
    // A handyman's `keep` got this far only with every unclaimed hold here one that moves.
    for (const item of work.filter(
      (item) => change.clashes === 'move' || (!decides && unclaimed.has(item.bookingId)),
    ))
      if (item.extraWorkId)
        await raiseDateClash(scope, { jobId: item.jobId, bookingId: item.extraWorkId, by, at: now });
      else
        await enqueueJob(
          scope,
          {
            type: 'booking.day_move',
            payload: { jobId: item.jobId, reason: 'date_clash', subjectId: item.bookingId },
            dedupeKey: `booking.day_move:date_clash:${item.bookingId}:${now.toISOString()}`,
          },
          now,
        );
  return { saved: true, clashes, diary: await viewOf(scope, owner, now) };
}
