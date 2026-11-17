/**
 * Writing what the resolver reads: a handyman's standing week, his hand-typed days, and the dates
 * the business takes no work. Each write is a row change and its event; who made it is on the row.
 *
 * A write to one handyman's days also queues `offer.days_saved` in the same transaction: a job held
 * for him because he had opened no working days is put through the offer chain again by the worker.
 */
import { randomUUID } from 'node:crypto';
import { isUuid, type Actor } from '@handy-os/contracts';
import { appendEvent, enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import { and, eq, isNull } from 'drizzle-orm';
import { isDay } from './uk-time';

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

/** His days changed: the jobs held for them are looked at again. One piece of work for one moment's save. */
const daysSaved = (scope: BusinessScope, partyId: string, now: Date) =>
  enqueueJob(
    scope,
    {
      type: 'offer.days_saved',
      payload: { contractorPartyId: partyId },
      dedupeKey: `offer.days_saved:${partyId}:${now.toISOString()}`,
    },
    now,
  );

export interface StandingDay {
  partyId: string;
  /** 0 is Sunday, 6 is Saturday. */
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  /** False switches the day off; the row stays, saying who did it and when. */
  isActive: boolean;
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
  if (!Number.isInteger(input.dayOfWeek) || input.dayOfWeek < 0 || input.dayOfWeek > 6)
    throw new TypeError('dayOfWeek is 0 (Sunday) to 6 (Saturday)');
  checkWindow(input.startTime, input.endTime);

  const day = { startTime: input.startTime, endTime: input.endTime, isActive: input.isActive };
  const vouch = { confirmedBy: input.by, confirmedAt: now };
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
  const patternId = held?.id ?? randomUUID();
  if (held) {
    await scope.tx
      .update(availabilityPatterns)
      .set({ ...day, ...vouch })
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
      ...vouch,
    });
  }
  await appendEvent(scope, {
    type: 'availability.pattern_set',
    actor: input.by,
    subjectId: patternId,
    payload: { partyId: input.partyId, dayOfWeek: input.dayOfWeek, isActive: input.isActive },
    idempotencyKey: `availability.pattern_set:${patternId}:${now.toISOString()}`,
    occurredAt: now,
    partyId: input.partyId,
  });
  await daysSaved(scope, input.partyId, now);
  return { patternId };
}

export interface TypedDayInput {
  partyId: string;
  /** The calendar day, 'YYYY-MM-DD' in UK time. */
  day: string;
  /** False is a holiday: the day is not offered, whatever the standing week says. */
  isAvailable: boolean;
  /** The hours he can work that day; the whole working day when not given. */
  startTime?: string;
  endTime?: string;
  by: Actor;
}

/** Type one day in by hand: a holiday, or a one-off day he can work. It wins over the standing week. */
export async function setTypedDay(
  scope: BusinessScope,
  input: TypedDayInput,
  now: Date = new Date(),
): Promise<{ exceptionId: string }> {
  checkParty(input.partyId);
  checkDay(input.day);
  const hasWindow = input.startTime !== undefined || input.endTime !== undefined;
  if (hasWindow && !input.isAvailable) throw new TypeError('a day he cannot work has no hours');
  if (hasWindow) checkWindow(input.startTime ?? '', input.endTime ?? '');

  const typed = {
    isAvailable: input.isAvailable,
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
    payload: { partyId: input.partyId, day: input.day, isAvailable: input.isAvailable },
    idempotencyKey: `availability.exception_set:${exceptionId}:${now.toISOString()}`,
    occurredAt: now,
    partyId: input.partyId,
  });
  await daysSaved(scope, input.partyId, now);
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
  await daysSaved(scope, input.partyId, now);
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
