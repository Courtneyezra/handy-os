/**
 * The settings that keep diaries live, each with the approved plan's default:
 *
 * - `availability.vouch_days` is 14. A standing day is offered only this long after it was confirmed.
 * - `availability.nudge_weekday` is 0 (Sunday) and `availability.nudge_uk_time` is 18:00: when each
 *   handyman is asked whether his usual week still stands (./week-nudge.ts).
 */
import { inArray, and, eq } from 'drizzle-orm';
import type { Actor } from '@handy-os/contracts';
import { schema, writeSetting, type BusinessScope } from '@handy-os/db';
import { DEFAULT_VOUCH_DAYS } from './standing-availability';

export const AVAILABILITY_SETTING_KEYS = {
  vouchDays: 'availability.vouch_days',
  nudgeWeekday: 'availability.nudge_weekday',
  nudgeUkTime: 'availability.nudge_uk_time',
} as const;
export type AvailabilitySettingKey =
  (typeof AVAILABILITY_SETTING_KEYS)[keyof typeof AVAILABILITY_SETTING_KEYS];

export const DEFAULT_NUDGE_WEEKDAY = 0;
export const DEFAULT_NUDGE_UK_TIME = '18:00';
/** A vouch shorter than the weekly nudge would shut every week between two nudges. */
export const VOUCH_DAYS_RANGE = { min: 7, max: 92 } as const;

export class AvailabilitySettingError extends Error {
  constructor(
    readonly key: string,
    detail: string,
  ) {
    super(`${key} ${detail}`);
    this.name = 'AvailabilitySettingError';
  }
}

const whole = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
const isTime = (value: unknown): value is string =>
  typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

const RULES: Readonly<Record<AvailabilitySettingKey, { valid: (v: unknown) => boolean; want: string }>> = {
  'availability.vouch_days': {
    valid: (v) => whole(v, VOUCH_DAYS_RANGE.min, VOUCH_DAYS_RANGE.max),
    want: `takes a whole number of days from ${VOUCH_DAYS_RANGE.min} to ${VOUCH_DAYS_RANGE.max}`,
  },
  'availability.nudge_weekday': {
    valid: (v) => whole(v, 0, 6),
    want: 'takes a weekday from 0 (Sunday) to 6 (Saturday)',
  },
  'availability.nudge_uk_time': { valid: isTime, want: 'takes a UK time written HH:MM' },
};

export async function setAvailabilitySetting(
  scope: BusinessScope,
  key: string,
  value: unknown,
  by: Actor,
): Promise<{ changed: boolean }> {
  if (!Object.hasOwn(RULES, key)) throw new AvailabilitySettingError(key, 'is not an availability setting');
  const rule = RULES[key as AvailabilitySettingKey];
  if (!rule.valid(value)) throw new AvailabilitySettingError(key, rule.want);
  return writeSetting(scope, { key, value, by });
}

/** The stored values that pass their rule; a missing or unreadable one takes the default. */
async function stored(scope: BusinessScope): Promise<Map<string, unknown>> {
  const rows = await scope.tx
    .select({ key: schema.settings.key, value: schema.settings.value })
    .from(schema.settings)
    .where(
      and(
        eq(schema.settings.businessId, scope.businessId),
        inArray(schema.settings.key, Object.values(AVAILABILITY_SETTING_KEYS)),
      ),
    );
  return new Map(
    rows
      .filter((row) => RULES[row.key as AvailabilitySettingKey].valid(row.value))
      .map((row) => [row.key, row.value]),
  );
}

export async function availabilityVouchDays(scope: BusinessScope): Promise<number> {
  const value = (await stored(scope)).get(AVAILABILITY_SETTING_KEYS.vouchDays);
  return (value as number | undefined) ?? DEFAULT_VOUCH_DAYS;
}

export async function nudgeClock(scope: BusinessScope): Promise<{ weekday: number; ukTime: string }> {
  const values = await stored(scope);
  return {
    weekday:
      (values.get(AVAILABILITY_SETTING_KEYS.nudgeWeekday) as number | undefined) ?? DEFAULT_NUDGE_WEEKDAY,
    ukTime:
      (values.get(AVAILABILITY_SETTING_KEYS.nudgeUkTime) as string | undefined) ?? DEFAULT_NUDGE_UK_TIME,
  };
}
