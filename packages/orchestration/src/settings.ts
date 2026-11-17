/**
 * The offer clock, and the settings that steer a handyman's day.
 *
 * The day settings are the captain's defaults, each one a row that can change without a code change:
 * - `routing.day_aim_pence` is £200. The day closest to that aim is filled first.
 * - `routing.max_drive_minutes` is 25. Two jobs share a day only inside that drive.
 * - `routing.grouped_days_first` is on. Dates he is already nearby are offered first.
 * - `routing.outside_provider` is `none`. A customer's location is not sent to an outside routing
 *   company. A stored value cannot name one; the travel provider asks only a host on this machine,
 *   a private network, or one the operator lists in `HANDY_OSRM_ALLOWED_HOSTS`.
 *
 * - `routing.new_day_cost_minutes` is 40. Flex and Relax count opening an empty day for him as this
 *   much driving, so a day he already works comes first (hos-day-packer-strategy, step 1).
 *
 * Until pay tiers exist, a job's pay on the day is this aim spread over a full working day
 * (480 minutes). A recorded payout net for that handyman and job replaces the estimate.
 *
 * The matching settings, each with the captain's default:
 * - `matching.fill_first_below_percent` is 60. Below it (the forward diaries of the handymen who
 *   could take a job, on average), fairness weighs nothing: the job fills an open day first.
 * - `matching.offer_floor_days` is 7. An active handyman not offered a job in that many days is
 *   asked first among those who could do it.
 * - `matching.soft_radius_miles` is 3. A handyman this far past his radius may still be asked, after
 *   everyone inside theirs, and the offer says how far past his usual area it is.
 * - `matching.days_hold_minutes` is 240. A job held for a handyman who has opened no working days
 *   waits this many working minutes on the offer clock, then the chain moves on (the founder's
 *   ruling of 16 Nov 2026).
 */
import type { Actor } from '@handy-os/contracts';
import { schema, writeSetting, type BusinessScope } from '@handy-os/db';
import {
  DEFAULT_DAY_AIM_PENCE,
  DEFAULT_FILL_FIRST_BELOW_PERCENT,
  DEFAULT_GROUPED_DAYS_FIRST,
  DEFAULT_MAX_DRIVE_MINUTES,
  OUTSIDE_ROUTING_PROVIDER,
  type DayPlanSettings,
} from '@handy-os/domain';
import { CONTACT_HOURS, type WorkingClock } from '@handy-os/scheduling';
import { and, eq, inArray } from 'drizzle-orm';

/** Thirty minutes to answer an offer: the captain's decision Q1 of 5 Oct 2026. */
export const DEFAULT_OFFER_TIMEOUT_MINUTES = 30;
/** The business's own figure for it, in working minutes, when it has set one. */
export const OFFER_TIMEOUT_SETTING = 'matching.offer_timeout_minutes';
/** An answer time shorter than five minutes, or longer than a working day, is refused. */
export const OFFER_TIMEOUT_MINUTES_RANGE = { min: 5, max: 720 } as const;
/**
 * The hours the offer timeout is counted in. The decision fixes the opening ("out of hours the
 * clock waits until 8am") and not the close or the days, so the default is the business's contact
 * hours: every day, 08:00 to 20:00.
 */
export const DEFAULT_OFFER_CLOCK: WorkingClock = CONTACT_HOURS;

/** Four working hours: how long a job waits on a handyman who has opened no working days. */
export const DEFAULT_DAYS_HOLD_MINUTES = 240;
/** The business's own figure for it, in working minutes on the offer clock. */
export const DAYS_HOLD_SETTING = 'matching.days_hold_minutes';
/** A hold shorter than a quarter of an hour, or longer than a working week, is refused. */
export const DAYS_HOLD_MINUTES_RANGE = { min: 15, max: 3600 } as const;

export const ROUTING_SETTING_KEYS = {
  dayAimPence: 'routing.day_aim_pence',
  maxDriveMinutes: 'routing.max_drive_minutes',
  groupedDaysFirst: 'routing.grouped_days_first',
  outsideProvider: 'routing.outside_provider',
  newDayCostMinutes: 'routing.new_day_cost_minutes',
} as const;

/** Opening an empty day, counted as driving when Flex and Relax order his days. */
export const DEFAULT_NEW_DAY_COST_MINUTES = 40;

export const MATCHING_SETTING_KEYS = {
  fillFirstBelowPercent: 'matching.fill_first_below_percent',
  offerFloorDays: 'matching.offer_floor_days',
  softRadiusMiles: 'matching.soft_radius_miles',
} as const;

/** An active handyman not offered a job in this many days goes first among those who could do it. */
export const DEFAULT_OFFER_FLOOR_DAYS = 7;
/** How far past his radius a handyman may still be asked, after everyone inside theirs. */
export const DEFAULT_SOFT_RADIUS_MILES = 3;

export interface MatchingSettings {
  fillFirstBelowPercent: number;
  offerFloorDays: number;
  softRadiusMiles: number;
}

export interface RoutingSettings extends DayPlanSettings {
  /** Always `none`. The travel provider's allowlist of our own hosts is what enforces it. */
  outsideProvider: typeof OUTSIDE_ROUTING_PROVIDER;
  /** Opening an empty day, as minutes of driving, when Flex and Relax order his days. */
  newDayCostMinutes: number;
}

const positiveInt = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback;

const flag = (value: unknown, fallback: boolean): boolean => (typeof value === 'boolean' ? value : fallback);

const wholeFrom = (value: unknown, fallback: number, min: number, max: number): number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback;

/** How long a handyman has to answer an offer, in working minutes. A missing or unreadable row is the default. */
export async function readOfferTimeoutMinutes(scope: BusinessScope): Promise<number> {
  const [row] = await scope.tx
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(
      and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, OFFER_TIMEOUT_SETTING)),
    );
  return positiveInt(row?.value, DEFAULT_OFFER_TIMEOUT_MINUTES);
}

/** How long a job is held for a handyman's days, in working minutes. A missing or unreadable row is the default. */
export async function readDaysHoldMinutes(scope: BusinessScope): Promise<number> {
  const [row] = await scope.tx
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, DAYS_HOLD_SETTING)));
  return wholeFrom(
    row?.value,
    DEFAULT_DAYS_HOLD_MINUTES,
    DAYS_HOLD_MINUTES_RANGE.min,
    DAYS_HOLD_MINUTES_RANGE.max,
  );
}

export class MatchingSettingError extends Error {
  override name = 'MatchingSettingError';
}

/** Change how long a job is held for a handyman's days. A hold already running keeps the time it was given. */
/** Set how long a handyman has to answer an offer, in working minutes on the offer clock. */
export async function setOfferTimeoutMinutes(
  scope: BusinessScope,
  minutes: unknown,
  by: Actor,
): Promise<{ changed: boolean }> {
  const { min, max } = OFFER_TIMEOUT_MINUTES_RANGE;
  if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < min || minutes > max)
    throw new MatchingSettingError(
      `${OFFER_TIMEOUT_SETTING} is a whole number of working minutes from ${min} to ${max}`,
    );
  const { changed } = await writeSetting(scope, { key: OFFER_TIMEOUT_SETTING, value: minutes, by });
  return { changed };
}

export async function setDaysHoldMinutes(
  scope: BusinessScope,
  minutes: unknown,
  by: Actor,
): Promise<{ changed: boolean }> {
  const { min, max } = DAYS_HOLD_MINUTES_RANGE;
  if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < min || minutes > max)
    throw new MatchingSettingError(
      `${DAYS_HOLD_SETTING} is a whole number of working minutes from ${min} to ${max}`,
    );
  const { changed } = await writeSetting(scope, { key: DAYS_HOLD_SETTING, value: minutes, by });
  return { changed };
}

/** The day-plan settings for this business. A missing or unreadable row is the default, never an error. */
export async function readDayPlanSettings(scope: BusinessScope): Promise<RoutingSettings> {
  const keys = Object.values(ROUTING_SETTING_KEYS);
  const rows = await scope.tx
    .select({ key: schema.settings.key, value: schema.settings.value })
    .from(schema.settings)
    .where(and(eq(schema.settings.businessId, scope.businessId), inArray(schema.settings.key, keys)));
  const byKey = new Map(rows.map((row) => [row.key, row.value]));
  return {
    dayAimPence: positiveInt(byKey.get(ROUTING_SETTING_KEYS.dayAimPence), DEFAULT_DAY_AIM_PENCE),
    maxDriveMinutes: positiveInt(byKey.get(ROUTING_SETTING_KEYS.maxDriveMinutes), DEFAULT_MAX_DRIVE_MINUTES),
    groupedDaysFirst: flag(byKey.get(ROUTING_SETTING_KEYS.groupedDaysFirst), DEFAULT_GROUPED_DAYS_FIRST),
    outsideProvider: OUTSIDE_ROUTING_PROVIDER,
    newDayCostMinutes: wholeFrom(
      byKey.get(ROUTING_SETTING_KEYS.newDayCostMinutes),
      DEFAULT_NEW_DAY_COST_MINUTES,
      0,
      240,
    ),
  };
}

/** The matching settings for this business. A missing or unreadable row is the default, never an error. */
export async function readMatchingSettings(scope: BusinessScope): Promise<MatchingSettings> {
  const keys = Object.values(MATCHING_SETTING_KEYS);
  const rows = await scope.tx
    .select({ key: schema.settings.key, value: schema.settings.value })
    .from(schema.settings)
    .where(and(eq(schema.settings.businessId, scope.businessId), inArray(schema.settings.key, keys)));
  const byKey = new Map(rows.map((row) => [row.key, row.value]));
  return {
    fillFirstBelowPercent: wholeFrom(
      byKey.get(MATCHING_SETTING_KEYS.fillFirstBelowPercent),
      DEFAULT_FILL_FIRST_BELOW_PERCENT,
      0,
      100,
    ),
    offerFloorDays: wholeFrom(
      byKey.get(MATCHING_SETTING_KEYS.offerFloorDays),
      DEFAULT_OFFER_FLOOR_DAYS,
      0,
      60,
    ),
    softRadiusMiles: wholeFrom(
      byKey.get(MATCHING_SETTING_KEYS.softRadiusMiles),
      DEFAULT_SOFT_RADIUS_MILES,
      0,
      20,
    ),
  };
}
