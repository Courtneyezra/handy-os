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
 */
import {
  GOOGLE_PLACE_ID_PATTERN,
  SITE_QUOTE_OWNERS,
  type Actor,
  type SiteQuoteOwner,
} from '@handy-os/contracts';
import { schema, writeSetting, type BusinessScope } from '@handy-os/db';
import {
  ALLOCATION_STRATEGIES,
  DEFAULT_ALLOCATION_STRATEGY,
  DEFAULT_DAY_AIM_PENCE,
  DEFAULT_FILL_FIRST_BELOW_PERCENT,
  DEFAULT_GROUPED_DAYS_FIRST,
  DEFAULT_MAX_DRIVE_MINUTES,
  OUTSIDE_ROUTING_PROVIDER,
  type AllocationStrategy,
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

export class MatchingSettingError extends Error {
  override name = 'MatchingSettingError';
}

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

/** One hour for a handyman to hand back a job a payment booked him: the approved plan's figure. */
export const DEFAULT_HAND_BACK_MINUTES = 60;
export const HAND_BACK_SETTING = 'picks.hand_back_minutes';
/** Shorter than five minutes gives him no real chance; longer than a day leaves her handyman unsettled. */
export const HAND_BACK_MINUTES_RANGE = { min: 5, max: 1440 } as const;

/** How long he has to hand back, in clock minutes. A missing or unreadable row is the default. */
export async function readHandBackMinutes(scope: BusinessScope): Promise<number> {
  const [row] = await scope.tx
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, HAND_BACK_SETTING)));
  const { min, max } = HAND_BACK_MINUTES_RANGE;
  return wholeFrom(row?.value, DEFAULT_HAND_BACK_MINUTES, min, max);
}

/** Set how long a handyman booked from now on has to hand the job back. */
export async function setHandBackMinutes(
  scope: BusinessScope,
  minutes: unknown,
  by: Actor,
): Promise<{ changed: boolean }> {
  const { min, max } = HAND_BACK_MINUTES_RANGE;
  if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < min || minutes > max)
    throw new MatchingSettingError(`${HAND_BACK_SETTING} is a whole number of minutes from ${min} to ${max}`);
  const { changed } = await writeSetting(scope, { key: HAND_BACK_SETTING, value: minutes, by });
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

/** The tenant's upkeep score: off until the business switches it on. A missing or unreadable row is off. */
export const UPKEEP_SCORE_SETTING = 'visits.upkeep_score_enabled';

export async function readUpkeepScoreEnabled(scope: BusinessScope): Promise<boolean> {
  const [row] = await scope.tx
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(
      and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, UPKEEP_SCORE_SETTING)),
    );
  return row?.value === true;
}

export async function setUpkeepScoreEnabled(
  scope: BusinessScope,
  enabled: unknown,
  by: Actor,
): Promise<{ changed: boolean }> {
  if (typeof enabled !== 'boolean')
    throw new MatchingSettingError(`${UPKEEP_SCORE_SETTING} is true or false`);
  const { changed } = await writeSetting(scope, { key: UPKEEP_SCORE_SETTING, value: enabled, by });
  return { changed };
}

/** Whether the outreach skill's clock runs. Off until the business switches it on. */
export const OUTREACH_SETTING = 'outreach.enabled';

export async function readOutreachEnabled(scope: BusinessScope): Promise<boolean> {
  const [row] = await scope.tx
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, OUTREACH_SETTING)));
  return row?.value === true;
}

export async function setOutreachEnabled(
  scope: BusinessScope,
  enabled: unknown,
  by: Actor,
): Promise<{ changed: boolean }> {
  if (typeof enabled !== 'boolean') throw new MatchingSettingError(`${OUTREACH_SETTING} is true or false`);
  const { changed } = await writeSetting(scope, { key: OUTREACH_SETTING, value: enabled, by });
  return { changed };
}

/**
 * Whether the handyman app shows HandyCam's centre button, and whether a customer's quote link draws
 * waiting extra work as the payer's approval page. Off until the business switches it on.
 */
export const HANDYCAM_SETTING = 'handyman.handycam';

/** The stored value: undefined while nobody has ever set it, so a seed can tell a choice from a blank. */
export async function readHandycamStored(scope: BusinessScope): Promise<boolean | undefined> {
  const [row] = await scope.tx
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, HANDYCAM_SETTING)));
  return typeof row?.value === 'boolean' ? row.value : undefined;
}

export async function readHandycamEnabled(scope: BusinessScope): Promise<boolean> {
  return (await readHandycamStored(scope)) === true;
}

export async function setHandycamEnabled(
  scope: BusinessScope,
  enabled: unknown,
  by: Actor,
): Promise<{ changed: boolean }> {
  if (typeof enabled !== 'boolean') throw new MatchingSettingError(`${HANDYCAM_SETTING} is true or false`);
  const { changed } = await writeSetting(scope, { key: HANDYCAM_SETTING, value: enabled, by });
  return { changed };
}

/**
 * Who is offered a job a handyman quoted on site once it is paid: `first_offer`, the quoting handyman
 * first for `SITE_QUOTE_FIRST_OFFER_MINUTES`, then posted as usual; `as_usual`. The captain chose
 * first_offer (question job_owner of HAO-2059), so it is the default.
 */
export const SITE_QUOTE_OWNER_SETTING = 'handyman.site_quote_owner';

export async function readSiteQuoteOwner(scope: BusinessScope): Promise<SiteQuoteOwner> {
  const [row] = await scope.tx
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(
      and(
        eq(schema.settings.businessId, scope.businessId),
        eq(schema.settings.key, SITE_QUOTE_OWNER_SETTING),
      ),
    );
  return SITE_QUOTE_OWNERS.find((owner) => owner === row?.value) ?? 'first_offer';
}

export async function setSiteQuoteOwner(
  scope: BusinessScope,
  owner: unknown,
  by: Actor,
): Promise<{ changed: boolean }> {
  const chosen = SITE_QUOTE_OWNERS.find((known) => known === owner);
  if (!chosen)
    throw new MatchingSettingError(`${SITE_QUOTE_OWNER_SETTING} is one of ${SITE_QUOTE_OWNERS.join(', ')}`);
  const { changed } = await writeSetting(scope, { key: SITE_QUOTE_OWNER_SETTING, value: chosen, by });
  return { changed };
}

/** The link the aftercare skill asks a happy customer to review the business at. */
export const REVIEW_URL_SETTING = 'aftercare.review_url';

/** The business's Google place id, or null while none is set: nothing about its Business Profile is then proposed or claimed. */
export const GOOGLE_PLACE_ID_SETTING = 'aftercare.google_place_id';

export async function readGooglePlaceId(scope: BusinessScope): Promise<string | null> {
  const [row] = await scope.tx
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(
      and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, GOOGLE_PLACE_ID_SETTING)),
    );
  return typeof row?.value === 'string' && GOOGLE_PLACE_ID_PATTERN.test(row.value) ? row.value : null;
}

/** Set the place id (`ChIJ...`); an empty value clears it. */
export async function setGooglePlaceId(
  scope: BusinessScope,
  placeId: unknown,
  by: Actor,
): Promise<{ changed: boolean }> {
  if (placeId === '') return writeSetting(scope, { key: GOOGLE_PLACE_ID_SETTING, value: '', by });
  if (typeof placeId !== 'string' || !GOOGLE_PLACE_ID_PATTERN.test(placeId))
    throw new MatchingSettingError(`${GOOGLE_PLACE_ID_SETTING} is a Google place id starting ChIJ`);
  const { changed } = await writeSetting(scope, { key: GOOGLE_PLACE_ID_SETTING, value: placeId, by });
  return { changed };
}

/** The words of the one ask for a review. They claim no outcome: nothing in her answer was read for one. */
export const reviewWords = (firstName: string | null, url: string) =>
  `Thanks for letting us know, ${firstName ?? 'there'}. If you have a minute, a short review helps other people find us: ${url}`;

/** The review link, or null while none is set: the skill's ask for a review then stands down. */
export async function readReviewUrl(scope: BusinessScope): Promise<string | null> {
  const [row] = await scope.tx
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(
      and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, REVIEW_URL_SETTING)),
    );
  return typeof row?.value === 'string' && isOpenableReviewUrl(row.value) ? row.value : null;
}

/** An https address with a host and no sign-in in it, as a browser opens it; nothing else is sent to a customer. */
export function isOpenableReviewUrl(value: string): boolean {
  if (value.length > 300 || /\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname.includes('.') && !url.username && !url.password;
  } catch {
    return false;
  }
}

/**
 * Set the review link: a plain https address, with nothing in it a customer cannot open. An empty
 * value clears it, which stands the skill's ask down again.
 */
export async function setReviewUrl(
  scope: BusinessScope,
  url: unknown,
  by: Actor,
): Promise<{ changed: boolean }> {
  if (url === '') return writeSetting(scope, { key: REVIEW_URL_SETTING, value: '', by });
  if (typeof url !== 'string' || !isOpenableReviewUrl(url))
    throw new MatchingSettingError(`${REVIEW_URL_SETTING} is an https address`);
  const { changed } = await writeSetting(scope, { key: REVIEW_URL_SETTING, value: url, by });
  return { changed };
}

export const ALLOCATION_SETTING_KEYS = {
  strategy: 'allocation.strategy',
  headStartMinutes: 'allocation.head_start_minutes',
  lateHandback: 'allocation.late_handback',
  teamDays: 'allocation.team_days',
} as const;

/** What a hand-back inside 48 hours costs while the packer is on: last in line for 7 days, or today's bar. */
export const LATE_HANDBACK_RULES = ['last_in_line', 'bar'] as const;
export type LateHandbackRule = (typeof LATE_HANDBACK_RULES)[number];

/** Whether two handymen may share one day's job: off, or only when no single handyman can do it in the customer's time frame. */
export const TEAM_DAYS_RULES = ['off', 'only_when_needed'] as const;
export type TeamDaysRule = (typeof TEAM_DAYS_RULES)[number];

export const DEFAULT_HEAD_START_MINUTES = 10;
export const HEAD_START_MINUTES_RANGE = { min: 0, max: 120 } as const;

export interface AllocationSettings {
  /** `as_built` is today's rules: the packer, its sick-day, same-handyman and late hand-back rules are all off. */
  strategy: AllocationStrategy;
  headStartMinutes: number;
  lateHandback: LateHandbackRule;
}

/** The allocation settings. A missing or unreadable row is the default, never an error. */
export async function readAllocationSettings(scope: BusinessScope): Promise<AllocationSettings> {
  const rows = await scope.tx
    .select({ key: schema.settings.key, value: schema.settings.value })
    .from(schema.settings)
    .where(
      and(
        eq(schema.settings.businessId, scope.businessId),
        inArray(schema.settings.key, Object.values(ALLOCATION_SETTING_KEYS)),
      ),
    );
  const byKey = new Map(rows.map((row) => [row.key, row.value]));
  const strategy = byKey.get(ALLOCATION_SETTING_KEYS.strategy);
  const lateHandback = byKey.get(ALLOCATION_SETTING_KEYS.lateHandback);
  return {
    strategy: ALLOCATION_STRATEGIES.find((name) => name === strategy) ?? DEFAULT_ALLOCATION_STRATEGY,
    headStartMinutes: wholeFrom(
      byKey.get(ALLOCATION_SETTING_KEYS.headStartMinutes),
      DEFAULT_HEAD_START_MINUTES,
      HEAD_START_MINUTES_RANGE.min,
      HEAD_START_MINUTES_RANGE.max,
    ),
    lateHandback: LATE_HANDBACK_RULES.find((name) => name === lateHandback) ?? 'last_in_line',
  };
}

/** The team-days rule. A missing or unreadable row is `off`, never an error. */
export async function readTeamDays(scope: BusinessScope): Promise<TeamDaysRule> {
  const [row] = await scope.tx
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(
      and(
        eq(schema.settings.businessId, scope.businessId),
        eq(schema.settings.key, ALLOCATION_SETTING_KEYS.teamDays),
      ),
    );
  return TEAM_DAYS_RULES.find((name) => name === row?.value) ?? 'off';
}

/** Set one allocation setting, refusing a value outside its range. */
export async function setAllocationSetting(
  scope: BusinessScope,
  key: (typeof ALLOCATION_SETTING_KEYS)[keyof typeof ALLOCATION_SETTING_KEYS],
  value: unknown,
  by: Actor,
): Promise<{ changed: boolean }> {
  const { min, max } = HEAD_START_MINUTES_RANGE;
  const ok =
    key === ALLOCATION_SETTING_KEYS.strategy
      ? ALLOCATION_STRATEGIES.some((name) => name === value)
      : key === ALLOCATION_SETTING_KEYS.lateHandback
        ? LATE_HANDBACK_RULES.some((name) => name === value)
        : key === ALLOCATION_SETTING_KEYS.teamDays
          ? TEAM_DAYS_RULES.some((name) => name === value)
          : typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
  if (!ok) throw new MatchingSettingError(`${key} does not take ${JSON.stringify(value)}`);
  const { changed } = await writeSetting(scope, { key, value, by });
  return { changed };
}
