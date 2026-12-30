/**
 * Writing what the resolver reads: a handyman's standing week, his hand-typed days, and the dates
 * the business takes no work. Each write is a row change and its event; who made it is on the row.
 */
import { randomUUID } from 'node:crypto';
import { isUuid, type Actor } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, eq, isNull } from 'drizzle-orm';
import { availabilityVouchDays } from './availability-settings';
import { lockBusinessDays, lockDiary } from './diary-lock';
import { isEnglandBankHoliday } from './bank-holidays';
import { standingDayPublishable } from './standing-availability';
import { isDay, weekdayOf } from './uk-time';

const { availabilityExceptions, availabilityPatterns, blockedDates } = schema;

const TIME_OF_DAY = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

function checkParty(partyId: string): void {
  if (!isUuid(partyId)) throw new TypeError('availability belongs to a party: partyId must be a uuid');
}
function checkDay(day: string): void {
  if (!isDay(day)) throw new TypeError(`a day is written YYYY-MM-DD, not ${JSON.stringify(day)}`);
}
function checkWindow(startTime: string, endTime: string): void {
  if (!TIME_OF_DAY.test(startTime) || !TIME_OF_DAY.test(endTime))
    throw new TypeError('a time of day is written HH:MM on the 24-hour clock');
  if (!(startTime < endTime)) throw new TypeError('a day’s hours must end after they start');
}

export interface StandingDay {
  partyId: string;
  /** 0 is Sunday, 6 is Saturday. */
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  /** False switches the daytime off; the row stays, saying who did it and when. */
  isActive: boolean;
  /** The weekday's evening. Left out, the weekday keeps what it has; a new one has none. */
  evening?: boolean;
  /** Who is saying so. Writing the day is vouching for it. */
  by: Actor;
}

/**
 * Set one weekday of a handyman's standing week. Every write carries the vouch (who, and when): on
 * an active day it is what lets the day be offered, and on a day switched off it is the record of
 * who switched it off.
 */
export async function setStandingDay(
  scope: BusinessScope,
  input: StandingDay,
  now: Date = new Date(),
): Promise<{ patternId: string }> {
  checkParty(input.partyId);
  await lockDiary(scope, input.partyId);
  if (!Number.isInteger(input.dayOfWeek) || input.dayOfWeek < 0 || input.dayOfWeek > 6)
    throw new TypeError('dayOfWeek is 0 (Sunday) to 6 (Saturday)');
  checkWindow(input.startTime, input.endTime);

  const day = { startTime: input.startTime, endTime: input.endTime, isActive: input.isActive };
  const vouch = { confirmedBy: input.by, confirmedAt: now };
  const [held] = await scope.tx
    .select({ id: availabilityPatterns.id, evening: availabilityPatterns.evening })
    .from(availabilityPatterns)
    .where(
      and(
        eq(availabilityPatterns.businessId, scope.businessId),
        eq(availabilityPatterns.partyId, input.partyId),
        eq(availabilityPatterns.dayOfWeek, input.dayOfWeek),
      ),
    );
  const patternId = held?.id ?? randomUUID();
  const evening = input.evening ?? held?.evening ?? false;
  if (held) {
    await scope.tx
      .update(availabilityPatterns)
      .set({ ...day, evening, ...vouch })
      .where(
        and(eq(availabilityPatterns.businessId, scope.businessId), eq(availabilityPatterns.id, patternId)),
      );
  } else {
    await scope.tx.insert(availabilityPatterns).values({
      id: patternId,
      businessId: scope.businessId,
      partyId: input.partyId,
      dayOfWeek: input.dayOfWeek,
      ...day,
      evening,
      ...vouch,
    });
  }
  await appendEvent(scope, {
    type: 'availability.pattern_set',
    actor: input.by,
    subjectId: patternId,
    payload: { partyId: input.partyId, dayOfWeek: input.dayOfWeek, isActive: input.isActive, evening },
    idempotencyKey: `availability.pattern_set:${patternId}:${now.toISOString()}`,
    occurredAt: now,
    partyId: input.partyId,
  });
  return { patternId };
}

export interface TypedDayInput {
  partyId: string;
  /** The calendar day, 'YYYY-MM-DD' in UK time. */
  day: string;
  /** False is a day off: the daytime is not offered, whatever the standing week says. */
  isAvailable: boolean;
  /**
   * The date's evening. Left out, a working day keeps the evening the date has now, and a day off
   * takes the evening too.
   */
  evening?: boolean;
  /** The hours he can work that day; the whole working day when not given. */
  startTime?: string;
  endTime?: string;
  by: Actor;
}

/**
 * One date's daytime and evening as they stand for whoever reads the diary now: the typed day, else
 * the standing week where its vouch is recent and the date is no bank holiday.
 */
async function dayAsItStands(
  scope: BusinessScope,
  query: { partyId: string; day: string },
  now: Date,
): Promise<{ hours: { startTime: string | null; endTime: string | null } | null; evening: boolean }> {
  const [typed] = await scope.tx
    .select()
    .from(availabilityExceptions)
    .where(
      and(
        eq(availabilityExceptions.businessId, scope.businessId),
        eq(availabilityExceptions.partyId, query.partyId),
        eq(availabilityExceptions.day, query.day),
        isNull(availabilityExceptions.clearedAt),
      ),
    );
  if (typed)
    return {
      hours: typed.isAvailable ? { startTime: typed.startTime, endTime: typed.endTime } : null,
      evening: typed.evening,
    };
  if (isEnglandBankHoliday(query.day)) return { hours: null, evening: false };
  const [row] = await scope.tx
    .select()
    .from(availabilityPatterns)
    .where(
      and(
        eq(availabilityPatterns.businessId, scope.businessId),
        eq(availabilityPatterns.partyId, query.partyId),
        eq(availabilityPatterns.dayOfWeek, weekdayOf(query.day)),
      ),
    );
  const vouchDays = await availabilityVouchDays(scope);
  if (!row || !standingDayPublishable(row, undefined, { now, vouchDays }).publishable)
    return { hours: null, evening: false };
  return {
    hours: row.isActive ? { startTime: row.startTime, endTime: row.endTime } : null,
    evening: row.evening,
  };
}

/**
 * Switch one date's evening and leave its daytime as it stands, by typing the date in as it then is.
 */
export async function setTypedEvening(
  scope: BusinessScope,
  input: { partyId: string; day: string; evening: boolean; by: Actor },
  now: Date = new Date(),
): Promise<{ exceptionId: string }> {
  checkParty(input.partyId);
  await lockDiary(scope, input.partyId);
  checkDay(input.day);
  const { hours } = await dayAsItStands(scope, input, now);
  return setTypedDay(
    scope,
    {
      ...input,
      isAvailable: hours !== null,
      startTime: hours?.startTime ?? undefined,
      endTime: hours?.endTime ?? undefined,
    },
    now,
  );
}

/**
 * Type one day in by hand: a day off, a one-off day he can work, or its evening. It wins over the
 * standing week.
 */
export async function setTypedDay(
  scope: BusinessScope,
  input: TypedDayInput,
  now: Date = new Date(),
): Promise<{ exceptionId: string }> {
  checkParty(input.partyId);
  await lockDiary(scope, input.partyId);
  checkDay(input.day);
  const hasWindow = input.startTime !== undefined || input.endTime !== undefined;
  if (hasWindow && !input.isAvailable) throw new TypeError('a day he cannot work has no hours');
  if (hasWindow) checkWindow(input.startTime ?? '', input.endTime ?? '');

  const evening = input.evening ?? (input.isAvailable && (await dayAsItStands(scope, input, now)).evening);
  const typed = {
    isAvailable: input.isAvailable,
    evening,
    startTime: input.startTime ?? null,
    endTime: input.endTime ?? null,
    setBy: input.by,
    setAt: now,
    clearedBy: null,
    clearedAt: null,
  };
  const [held] = await scope.tx
    .select({ id: availabilityExceptions.id })
    .from(availabilityExceptions)
    .where(
      and(
        eq(availabilityExceptions.businessId, scope.businessId),
        eq(availabilityExceptions.partyId, input.partyId),
        eq(availabilityExceptions.day, input.day),
      ),
    );
  const exceptionId = held?.id ?? randomUUID();
  if (held) {
    await scope.tx
      .update(availabilityExceptions)
      .set(typed)
      .where(
        and(
          eq(availabilityExceptions.businessId, scope.businessId),
          eq(availabilityExceptions.id, exceptionId),
        ),
      );
  } else {
    await scope.tx.insert(availabilityExceptions).values({
      id: exceptionId,
      businessId: scope.businessId,
      partyId: input.partyId,
      day: input.day,
      ...typed,
    });
  }
  await appendEvent(scope, {
    type: 'availability.exception_set',
    actor: input.by,
    subjectId: exceptionId,
    payload: { partyId: input.partyId, day: input.day, isAvailable: input.isAvailable, evening },
    idempotencyKey: `availability.exception_set:${exceptionId}:${now.toISOString()}`,
    occurredAt: now,
    partyId: input.partyId,
  });
  return { exceptionId };
}

/**
 * Take a typed day back: the standing week decides the day again. The row stays, saying who took it
 * back and when (nothing is deleted). A day with nothing typed, or already taken back, changes
 * nothing; `cleared` says which happened.
 */
export async function clearTypedDay(
  scope: BusinessScope,
  input: { partyId: string; day: string; by: Actor },
  now: Date = new Date(),
): Promise<{ cleared: boolean }> {
  checkParty(input.partyId);
  await lockDiary(scope, input.partyId);
  checkDay(input.day);
  const [row] = await scope.tx
    .update(availabilityExceptions)
    .set({ clearedBy: input.by, clearedAt: now })
    .where(
      and(
        eq(availabilityExceptions.businessId, scope.businessId),
        eq(availabilityExceptions.partyId, input.partyId),
        eq(availabilityExceptions.day, input.day),
        isNull(availabilityExceptions.clearedAt),
      ),
    )
    .returning({ id: availabilityExceptions.id });
  if (!row) return { cleared: false };
  await appendEvent(scope, {
    type: 'availability.exception_cleared',
    actor: input.by,
    subjectId: row.id,
    payload: { partyId: input.partyId, day: input.day },
    idempotencyKey: `availability.exception_cleared:${row.id}:${now.toISOString()}`,
    occurredAt: now,
    partyId: input.partyId,
  });
  return { cleared: true };
}

const liveBlock = (scope: BusinessScope, day: string) =>
  and(
    eq(blockedDates.businessId, scope.businessId),
    eq(blockedDates.day, day),
    isNull(blockedDates.liftedAt),
  );

/**
 * Block a date for the whole business: nobody's diary offers it. Blocking a date that is already
 * blocked changes nothing and records nothing; `blocked` says which happened.
 */
export async function blockDate(
  scope: BusinessScope,
  input: { day: string; reason?: string; by: Actor },
  now: Date = new Date(),
): Promise<{ blockedDateId: string; blocked: boolean }> {
  checkDay(input.day);
  await lockBusinessDays(scope);
  const [held] = await scope.tx
    .select({ id: blockedDates.id })
    .from(blockedDates)
    .where(liveBlock(scope, input.day));
  if (held) return { blockedDateId: held.id, blocked: false };

  const blockedDateId = randomUUID();
  await scope.tx.insert(blockedDates).values({
    id: blockedDateId,
    businessId: scope.businessId,
    day: input.day,
    reason: input.reason ?? null,
    blockedBy: input.by,
    blockedAt: now,
  });
  await appendEvent(scope, {
    type: 'availability.date_blocked',
    actor: input.by,
    subjectId: blockedDateId,
    payload: { day: input.day },
    idempotencyKey: `availability.date_blocked:${blockedDateId}`,
    occurredAt: now,
  });
  return { blockedDateId, blocked: true };
}

/** Lift a block. The row stays as history, marked with who lifted it and when. */
export async function unblockDate(
  scope: BusinessScope,
  input: { day: string; by: Actor },
  now: Date = new Date(),
): Promise<{ unblocked: boolean }> {
  checkDay(input.day);
  await lockBusinessDays(scope);
  const [row] = await scope.tx
    .update(blockedDates)
    .set({ liftedAt: now, liftedBy: input.by })
    .where(liveBlock(scope, input.day))
    .returning({ id: blockedDates.id });
  if (!row) return { unblocked: false };
  await appendEvent(scope, {
    type: 'availability.date_unblocked',
    actor: input.by,
    subjectId: row.id,
    payload: { day: input.day },
    idempotencyKey: `availability.date_unblocked:${row.id}`,
    occurredAt: now,
  });
  return { unblocked: true };
}

/**
 * Store one weekday of a standing week brought across at cutover. Nobody has vouched for it, so the
 * resolver does not offer it until someone does. A weekday that already has a row is left as it
 * stands, including one somebody has since vouched for.
 */
export async function importStandingDay(
  scope: BusinessScope,
  input: {
    partyId: string;
    dayOfWeek: number;
    startTime: string;
    endTime: string;
    isActive: boolean;
    by: Actor;
  },
  now: Date = new Date(),
): Promise<{ patternId: string; imported: boolean }> {
  checkParty(input.partyId);
  await lockDiary(scope, input.partyId);
  if (!Number.isInteger(input.dayOfWeek) || input.dayOfWeek < 0 || input.dayOfWeek > 6)
    throw new TypeError('dayOfWeek is 0 (Sunday) to 6 (Saturday)');
  checkWindow(input.startTime, input.endTime);
  const [held] = await scope.tx
    .select({ id: availabilityPatterns.id })
    .from(availabilityPatterns)
    .where(
      and(
        eq(availabilityPatterns.businessId, scope.businessId),
        eq(availabilityPatterns.partyId, input.partyId),
        eq(availabilityPatterns.dayOfWeek, input.dayOfWeek),
      ),
    );
  if (held) return { patternId: held.id, imported: false };

  const patternId = randomUUID();
  await scope.tx.insert(availabilityPatterns).values({
    id: patternId,
    businessId: scope.businessId,
    partyId: input.partyId,
    dayOfWeek: input.dayOfWeek,
    startTime: input.startTime,
    endTime: input.endTime,
    isActive: input.isActive,
    confirmedBy: null,
    confirmedAt: null,
  });
  await appendEvent(scope, {
    type: 'availability.pattern_set',
    actor: input.by,
    subjectId: patternId,
    payload: { partyId: input.partyId, dayOfWeek: input.dayOfWeek, isActive: input.isActive },
    idempotencyKey: `cutover:standing:${input.partyId}:${input.dayOfWeek}`,
    occurredAt: now,
    partyId: input.partyId,
  });
  return { patternId, imported: true };
}
