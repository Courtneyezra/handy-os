/**
 * A handyman's diary as its keeper sees and sets it: his standing week, his days off and one-off
 * days, and the fortnight ahead as the one resolver offers it to customers. Ben keeps anyone's
 * (`diaries.manage`); a handyman keeps his own (`diary.manage_own`), the same route his own screen
 * will use. Whoever writes a day vouches for it: their party is `confirmed_by` on the standing week
 * and `set_by` on a typed day, so a day is offered only once a named person has said it is right.
 *
 * Every write goes through `@handy-os/scheduling` (`setStandingDay`, `setTypedDay`,
 * `clearTypedDay`), each a row change and its event; the reads are the resolver's.
 */
import {
  isUuid,
  partyActor,
  type Actor,
  type AvailabilityChangeRequest,
  type HandymanAvailabilityView,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { can, loadPrincipal, type Principal } from '@handy-os/identity';
import {
  addDays,
  capacityOverDays,
  clearTypedDay,
  setStandingDay,
  setTypedDay,
  standingWeek,
  ukDay,
} from '@handy-os/scheduling';
import { and, asc, eq, gte, inArray, isNull } from 'drizzle-orm';

const { availabilityExceptions, availabilityPatterns, parties } = schema;

/** How many days ahead the diary is shown: the fortnight a customer is most often offered. */
export const DIARY_DAYS_SHOWN = 14;

/** Why a diary change was refused, as the route words it. */
export class AvailabilityRefused extends Error {
  constructor(
    readonly code: 'not_found' | 'invalid' | 'past_day',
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
  return {
    partyId: owner.partyId,
    name: owner.name,
    state: standing.state,
    isStale: standing.isStale,
    week: week.map((row) => ({
      dayOfWeek: row.dayOfWeek,
      isActive: row.isActive,
      startTime: row.startTime,
      endTime: row.endTime,
      vouchedBy: row.confirmedBy ? (names.get(row.confirmedBy) ?? null) : null,
      vouchedAt: row.confirmedAt ? row.confirmedAt.toISOString() : null,
    })),
    typedDays: typed.map((row) => ({
      day: row.day,
      isAvailable: row.isAvailable,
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
    })),
  };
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

/**
 * Change a handyman's diary, vouched for by whoever asks, and answer with the diary as it now stands.
 * The whole change is written or none of it: a day is named once, and typed days are from today on.
 */
export async function changeHandymanAvailability(
  scope: BusinessScope,
  principal: Principal,
  partyId: string,
  change: AvailabilityChangeRequest,
  now: Date,
): Promise<HandymanAvailabilityView> {
  const owner = await diaryOwner(scope, principal, partyId);
  if (!owner) throw new AvailabilityRefused('not_found', 'no handyman diary this person keeps');
  const today = ukDay(now);
  const weekdays = (change.week ?? []).map((row) => row.dayOfWeek);
  const days = [...(change.days ?? []).map((row) => row.day), ...(change.clearDays ?? [])];
  if (new Set(weekdays).size !== weekdays.length || new Set(days).size !== days.length)
    throw new AvailabilityRefused('invalid', 'a day is named once');
  for (const row of change.week ?? [])
    if (!before(row.startTime, row.endTime))
      throw new AvailabilityRefused('invalid', 'a day’s hours must end after they start');
  for (const row of change.days ?? []) {
    const hours = row.startTime !== undefined || row.endTime !== undefined;
    if (!row.isAvailable && hours) throw new AvailabilityRefused('invalid', 'a day off has no hours');
    if (row.isAvailable && (!row.startTime || !row.endTime || !before(row.startTime, row.endTime)))
      throw new AvailabilityRefused('invalid', 'a working day has its hours, ending after they start');
  }
  if (days.some((day) => day < today))
    throw new AvailabilityRefused('past_day', 'a day already gone stays as it was');
  if (days.some((day) => day > addDays(today, 365)))
    throw new AvailabilityRefused('invalid', 'a day is at most a year ahead');

  const by: Actor = partyActor(principal.partyId);
  for (const row of change.week ?? []) await setStandingDay(scope, { partyId, ...row, by }, now);
  for (const row of change.days ?? []) await setTypedDay(scope, { partyId, ...row, by }, now);
  for (const day of change.clearDays ?? []) await clearTypedDay(scope, { partyId, day, by }, now);
  return viewOf(scope, owner, now);
}
