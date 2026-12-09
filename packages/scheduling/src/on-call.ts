/**
 * The on-call rota: which handymen have said they will take an out-of-hours emergency tonight. A
 * night is marked by the handyman (or Ben for him), one date at a time, and is paid by call-out only:
 * no standby fee, so a mark commits Handy to nothing until a call-out happens. A night runs from
 * `ON_CALL_FROM_HOUR` that evening to `ON_CALL_UNTIL_HOUR` the next morning, UK time, and bank
 * holidays are nights like any other. A mark on a weekend or bank-holiday date also covers that
 * date's daytime, so a handyman who marks it is on call for the whole day. Nothing here sends or alerts anyone; it answers who is on call.
 */
import { randomUUID } from 'node:crypto';
import { isUuid, type Actor } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, asc, eq, gte, isNull, lte } from 'drizzle-orm';
import { isEngaged } from './resolver';
import { isEnglandBankHoliday } from './bank-holidays';
import { addDays, isDay, ukDay, ukParts, weekdayOf } from './uk-time';

const { onCallNights, parties } = schema;

/** A night starts at 18:00 UK, where the diary's evening opens. */
export const ON_CALL_FROM_HOUR = 18;
/** A night ends at 08:00 UK, when the desk's day opens. */
export const ON_CALL_UNTIL_HOUR = 8;

/** The night an instant falls in, by the day it began on; null in the day between nights. */
export function nightOf(instant: Date): string | null {
  const { hour } = ukParts(instant);
  if (hour >= ON_CALL_FROM_HOUR) return ukDay(instant);
  if (hour < ON_CALL_UNTIL_HOUR) return addDays(ukDay(instant), -1);
  return null;
}

export interface OnCallHandyman {
  partyId: string;
  name: string;
  /** When he marked the night: the order the next one is tried in. */
  markedAt: Date;
}

/**
 * Mark a night on call, or mark it again after taking it back. Marking a night already marked
 * changes nothing and records nothing; `changed` says which happened.
 */
export async function setOnCallNight(
  scope: BusinessScope,
  input: { partyId: string; night: string; by: Actor },
  now: Date = new Date(),
): Promise<{ changed: boolean }> {
  if (!isUuid(input.partyId)) throw new TypeError('a night is marked for a party: partyId must be a uuid');
  if (!isDay(input.night))
    throw new TypeError(`a night is written YYYY-MM-DD, not ${JSON.stringify(input.night)}`);
  const [held] = await scope.tx
    .select({ id: onCallNights.id, clearedAt: onCallNights.clearedAt })
    .from(onCallNights)
    .where(
      and(
        eq(onCallNights.businessId, scope.businessId),
        eq(onCallNights.partyId, input.partyId),
        eq(onCallNights.night, input.night),
      ),
    );
  if (held && !held.clearedAt) return { changed: false };
  const id = held?.id ?? randomUUID();
  const marked = { setBy: input.by, setAt: now, clearedBy: null, clearedAt: null };
  if (held)
    await scope.tx
      .update(onCallNights)
      .set(marked)
      .where(and(eq(onCallNights.businessId, scope.businessId), eq(onCallNights.id, id)));
  else
    await scope.tx
      .insert(onCallNights)
      .values({ id, businessId: scope.businessId, partyId: input.partyId, night: input.night, ...marked });
  await appendEvent(scope, {
    type: 'availability.on_call_set',
    actor: input.by,
    subjectId: id,
    payload: { partyId: input.partyId, night: input.night },
    idempotencyKey: `availability.on_call_set:${id}:${now.toISOString()}`,
    occurredAt: now,
    partyId: input.partyId,
  });
  return { changed: true };
}

/** Take a night back. A night not marked, or already taken back, changes nothing. */
export async function clearOnCallNight(
  scope: BusinessScope,
  input: { partyId: string; night: string; by: Actor },
  now: Date = new Date(),
): Promise<{ changed: boolean }> {
  if (!isUuid(input.partyId)) throw new TypeError('a night is marked for a party: partyId must be a uuid');
  if (!isDay(input.night))
    throw new TypeError(`a night is written YYYY-MM-DD, not ${JSON.stringify(input.night)}`);
  const [row] = await scope.tx
    .update(onCallNights)
    .set({ clearedBy: input.by, clearedAt: now })
    .where(
      and(
        eq(onCallNights.businessId, scope.businessId),
        eq(onCallNights.partyId, input.partyId),
        eq(onCallNights.night, input.night),
        isNull(onCallNights.clearedAt),
      ),
    )
    .returning({ id: onCallNights.id });
  if (!row) return { changed: false };
  await appendEvent(scope, {
    type: 'availability.on_call_cleared',
    actor: input.by,
    subjectId: row.id,
    payload: { partyId: input.partyId, night: input.night },
    idempotencyKey: `availability.on_call_cleared:${row.id}:${now.toISOString()}`,
    occurredAt: now,
    partyId: input.partyId,
  });
  return { changed: true };
}

/** The nights one handyman has marked from `from` through `to`, soonest first. */
export async function onCallNightsOf(
  scope: BusinessScope,
  partyId: string,
  range: { from: string; to: string },
): Promise<string[]> {
  const rows = await scope.tx
    .select({ night: onCallNights.night })
    .from(onCallNights)
    .where(
      and(
        eq(onCallNights.businessId, scope.businessId),
        eq(onCallNights.partyId, partyId),
        gte(onCallNights.night, range.from),
        lte(onCallNights.night, range.to),
        isNull(onCallNights.clearedAt),
      ),
    )
    .orderBy(asc(onCallNights.night));
  return rows.map((row) => row.night);
}

/**
 * Who is on call for a night (the day it begins on), in the order they marked it. A handyman who
 * no longer works with the business is left out, whatever he marked.
 */
export async function onCallForNight(scope: BusinessScope, night: string): Promise<OnCallHandyman[]> {
  const rows = await scope.tx
    .select({ partyId: onCallNights.partyId, name: parties.displayName, markedAt: onCallNights.setAt })
    .from(onCallNights)
    .innerJoin(
      parties,
      and(eq(parties.businessId, onCallNights.businessId), eq(parties.id, onCallNights.partyId)),
    )
    .where(
      and(
        eq(onCallNights.businessId, scope.businessId),
        eq(onCallNights.night, night),
        isNull(onCallNights.clearedAt),
      ),
    )
    .orderBy(asc(onCallNights.setAt), asc(onCallNights.partyId));
  const on: OnCallHandyman[] = [];
  for (const row of rows) if (await isEngaged(scope, row.partyId)) on.push(row);
  return on;
}

/** Who is on call at an instant: nobody in the day between nights. */
export async function onCallAt(scope: BusinessScope, instant: Date): Promise<OnCallHandyman[]> {
  const night = nightOf(instant);
  return night ? onCallForNight(scope, night) : [];
}

/** How far back a marked night counts as the rota being in use. */
const IN_USE_DAYS = 30;

/**
 * Whether anyone has used the rota lately: a night marked within the last month, or one still to
 * come. A brief with nobody on call says so only then, so a business with no rota is not nagged.
 */
export async function onCallRotaInUse(scope: BusinessScope, day: string): Promise<boolean> {
  const [row] = await scope.tx
    .select({ id: onCallNights.id })
    .from(onCallNights)
    .where(
      and(eq(onCallNights.businessId, scope.businessId), gte(onCallNights.night, addDays(day, -IN_USE_DAYS))),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * Whether an instant is outside the daytime a handyman is booked for: weekday evenings and
 * nights, and the whole of a weekend day or a bank holiday.
 */
export function isOutOfHours(instant: Date): boolean {
  if (nightOf(instant) !== null) return true;
  const day = ukDay(instant);
  const weekday = weekdayOf(day);
  return weekday === 0 || weekday === 6 || isEnglandBankHoliday(day);
}

/**
 * Who is on call to take an emergency at an instant, round the clock: in the evening and night,
 * those who marked that night; on a weekend day or bank holiday, those who marked the night that
 * begins that evening, since the mark names the day it starts on and that day is theirs to cover.
 * Nobody in the daytime of an ordinary weekday.
 */
export async function onCallCoverAt(scope: BusinessScope, instant: Date): Promise<OnCallHandyman[]> {
  const night = nightOf(instant);
  if (night) return onCallForNight(scope, night);
  if (!isOutOfHours(instant)) return [];
  return onCallForNight(scope, ukDay(instant));
}
