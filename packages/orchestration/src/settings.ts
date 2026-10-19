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
 * Until pay tiers exist, a job's pay on the day is this aim spread over a full working day
 * (480 minutes). A recorded payout net for that handyman and job replaces the estimate.
 */
import { schema, type BusinessScope } from '@handy-os/db';
import {
  DEFAULT_OFFER_RANK_WEIGHTS,
  type OfferRankWeights,
  DEFAULT_DAY_AIM_PENCE,
  DEFAULT_GROUPED_DAYS_FIRST,
  DEFAULT_MAX_DRIVE_MINUTES,
  OUTSIDE_ROUTING_PROVIDER,
  type DayPlanSettings,
} from '@handy-os/domain';
import { CONTACT_HOURS, type WorkingClock } from '@handy-os/scheduling';
import { and, eq, inArray } from 'drizzle-orm';

/** Thirty minutes to answer an offer: the captain's decision Q1 of 5 Oct 2026. */
export const DEFAULT_OFFER_TIMEOUT_MINUTES = 30;
/**
 * The hours the thirty minutes are counted in. The decision fixes the opening ("out of hours the
 * clock waits until 8am") and not the close or the days, so the default is the business's contact
 * hours: every day, 08:00 to 20:00.
 */
export const DEFAULT_OFFER_CLOCK: WorkingClock = CONTACT_HOURS;

/**
 * Offers that run out of time unanswered before the job goes to the operator: three (PRD requirement
 * 15). A row under `offers.max_expiries` changes it without a code change; a missing or unreadable
 * one is the default.
 */
export const DEFAULT_MAX_OFFER_EXPIRIES = 3;

export const OFFER_SETTING_KEYS = { maxExpiries: 'offers.max_expiries' } as const;

export interface OfferSettings {
  maxExpiries: number;
}

/**
 * How the eligible are ordered (PRD requirement 15): the weights of route fit, rating and fairness,
 * each a non-negative number under `matching.weight_route`, `matching.weight_rating` and
 * `matching.weight_fairness`. A missing or unreadable row is the default (@handy-os/domain).
 */
export const MATCHING_SETTING_KEYS = {
  route: 'matching.weight_route',
  rating: 'matching.weight_rating',
  fairness: 'matching.weight_fairness',
} as const;

export const ROUTING_SETTING_KEYS = {
  dayAimPence: 'routing.day_aim_pence',
  maxDriveMinutes: 'routing.max_drive_minutes',
  groupedDaysFirst: 'routing.grouped_days_first',
  outsideProvider: 'routing.outside_provider',
} as const;

export interface RoutingSettings extends DayPlanSettings {
  /** Always `none`. The travel provider's allowlist of our own hosts is what enforces it. */
  outsideProvider: typeof OUTSIDE_ROUTING_PROVIDER;
}

const positiveInt = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback;

const flag = (value: unknown, fallback: boolean): boolean => (typeof value === 'boolean' ? value : fallback);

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
  };
}

/** The offer chain's settings for this business. */
export async function readOfferSettings(scope: BusinessScope): Promise<OfferSettings> {
  const [row] = await scope.tx
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(
      and(
        eq(schema.settings.businessId, scope.businessId),
        eq(schema.settings.key, OFFER_SETTING_KEYS.maxExpiries),
      ),
    );
  return { maxExpiries: positiveInt(row?.value, DEFAULT_MAX_OFFER_EXPIRIES) };
}

const weight = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;

/** The matcher's weights for this business. */
export async function readOfferRankWeights(scope: BusinessScope): Promise<OfferRankWeights> {
  const rows = await scope.tx
    .select({ key: schema.settings.key, value: schema.settings.value })
    .from(schema.settings)
    .where(
      and(
        eq(schema.settings.businessId, scope.businessId),
        inArray(schema.settings.key, Object.values(MATCHING_SETTING_KEYS)),
      ),
    );
  const byKey = new Map(rows.map((row) => [row.key, row.value]));
  return {
    route: weight(byKey.get(MATCHING_SETTING_KEYS.route), DEFAULT_OFFER_RANK_WEIGHTS.route),
    rating: weight(byKey.get(MATCHING_SETTING_KEYS.rating), DEFAULT_OFFER_RANK_WEIGHTS.rating),
    fairness: weight(byKey.get(MATCHING_SETTING_KEYS.fairness), DEFAULT_OFFER_RANK_WEIGHTS.fairness),
  };
}
