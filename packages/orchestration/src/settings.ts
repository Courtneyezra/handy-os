/**
 * The matching settings a business can change: how long a handyman has to answer an offer, and the
 * hours that clock runs in. Rows of the `settings` table, read with the defaults below when a
 * business has not set them.
 */
import { schema, type BusinessScope } from '@handy-os/db';
import { CONTACT_HOURS, type WorkingClock } from '@handy-os/scheduling';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';

const { settings } = schema;

export const OFFER_TIMEOUT_SETTING = 'matching.offer_timeout_minutes';
export const OFFER_CLOCK_SETTING = 'matching.offer_clock';

/** Thirty minutes to answer an offer: the captain's decision Q1 of 5 Oct 2026. */
export const DEFAULT_OFFER_TIMEOUT_MINUTES = 30;
/**
 * The hours the thirty minutes are counted in. The decision fixes the opening ("out of hours the
 * clock waits until 8am") and not the close or the days, so the default is the business's contact
 * hours: every day, 08:00 to 20:00. A business that keeps other hours sets `matching.offer_clock`.
 */
export const DEFAULT_OFFER_CLOCK: WorkingClock = CONTACT_HOURS;

export interface MatchingSettings {
  offerTimeoutMinutes: number;
  offerClock: WorkingClock;
}

const Timeout = z
  .number()
  .int()
  .min(1)
  .max(24 * 60);
const hour = z.number().int().min(0).max(24);
const Clock = z
  .strictObject({
    startHour: hour,
    endHour: hour,
    days: z.array(z.number().int().min(0).max(6)).min(1),
  })
  .refine((c) => c.startHour < c.endHour, 'the clock must close after it opens');

export class InvalidSettingError extends Error {
  constructor(key: string, problem: string) {
    super(`setting ${key} is not usable: ${problem}`);
    this.name = 'InvalidSettingError';
  }
}

function parse<T>(key: string, shape: z.ZodType<T>, value: unknown): T {
  const parsed = shape.safeParse(value);
  if (!parsed.success) throw new InvalidSettingError(key, parsed.error.issues[0]?.message ?? 'invalid value');
  return parsed.data;
}

/**
 * The business's matching settings. A setting that is present and unusable is an error, never a
 * silent fall back to the default: a clock nobody meant must not run.
 */
export async function readMatchingSettings(scope: BusinessScope): Promise<MatchingSettings> {
  const rows = await scope.tx
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(
      and(
        eq(settings.businessId, scope.businessId),
        inArray(settings.key, [OFFER_TIMEOUT_SETTING, OFFER_CLOCK_SETTING]),
      ),
    );
  const held = new Map(rows.map((r) => [r.key, r.value]));
  return {
    offerTimeoutMinutes: held.has(OFFER_TIMEOUT_SETTING)
      ? parse(OFFER_TIMEOUT_SETTING, Timeout, held.get(OFFER_TIMEOUT_SETTING))
      : DEFAULT_OFFER_TIMEOUT_MINUTES,
    offerClock: held.has(OFFER_CLOCK_SETTING)
      ? parse(OFFER_CLOCK_SETTING, Clock, held.get(OFFER_CLOCK_SETTING))
      : DEFAULT_OFFER_CLOCK,
  };
}
