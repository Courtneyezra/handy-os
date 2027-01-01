/**
 * The lone-visit charge (HAO-876 Part 2, switched off): a Pick a Day date the handyman has no other
 * work on is priced so that his work pay (`labourPayOf`, the one reckoning agreed pay also uses) and
 * the day's band, net of the VAT inside it, reach a floor. The shortfall is a fixed charge in the
 * day's band, stored with the date, so a customer who saw a price keeps it. Proved by
 * `lone-visit.test.ts`.
 */
import { and, eq, inArray } from 'drizzle-orm';
import type { Actor } from '@handy-os/contracts';
import { ALLOCATION_STRATEGIES, DEFAULT_ALLOCATION_STRATEGY } from '@handy-os/domain';
import { schema, writeSetting, type BusinessScope } from '@handy-os/db';
import type { FlexDays, LoneVisit } from './flex-options';
import { labourPayOf, workPayOfVersion, type WorkPayLine } from './pay';
import type { QuoteVersionView } from './quotes';

export const LONE_VISIT_SETTING_KEYS = {
  charge: 'routing.lone_visit_charge',
  floorPence: 'routing.lone_visit_floor_pence',
} as const;

/** Three hours at the £200 day's rate: what a visit alone on a day should pay the handyman. */
export const DEFAULT_LONE_VISIT_FLOOR_PENCE = 7500;
export const LONE_VISIT_FLOOR_PENCE_RANGE = { min: 0, max: 50_000 } as const;

export interface LoneVisitSettings {
  /**
   * Off until switched on, and off while the packer is (`allocation.strategy` is `as_built`): the
   * routed days a lone day is read from exist only with it. A day with no other work then costs the
   * customer only its route band.
   */
  charge: boolean;
  floorPence: number;
}

export async function readLoneVisitSettings(scope: BusinessScope): Promise<LoneVisitSettings> {
  const rows = await scope.tx
    .select({ key: schema.settings.key, value: schema.settings.value })
    .from(schema.settings)
    .where(
      and(
        eq(schema.settings.businessId, scope.businessId),
        inArray(schema.settings.key, [...Object.values(LONE_VISIT_SETTING_KEYS), 'allocation.strategy']),
      ),
    );
  const byKey = new Map(rows.map((row) => [row.key, row.value]));
  const floor = byKey.get(LONE_VISIT_SETTING_KEYS.floorPence);
  const { min, max } = LONE_VISIT_FLOOR_PENCE_RANGE;
  const strategy = ALLOCATION_STRATEGIES.find((name) => name === byKey.get('allocation.strategy'));
  return {
    charge:
      byKey.get(LONE_VISIT_SETTING_KEYS.charge) === true &&
      (strategy ?? DEFAULT_ALLOCATION_STRATEGY) !== 'as_built',
    floorPence:
      typeof floor === 'number' && Number.isInteger(floor) && floor >= min && floor <= max
        ? floor
        : DEFAULT_LONE_VISIT_FLOOR_PENCE,
  };
}

export class LoneVisitSettingError extends Error {}

export async function setLoneVisitSetting(
  scope: BusinessScope,
  key: (typeof LONE_VISIT_SETTING_KEYS)[keyof typeof LONE_VISIT_SETTING_KEYS],
  value: unknown,
  by: Actor,
): Promise<{ changed: boolean }> {
  const { min, max } = LONE_VISIT_FLOOR_PENCE_RANGE;
  const ok =
    key === LONE_VISIT_SETTING_KEYS.charge
      ? typeof value === 'boolean'
      : typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
  if (!ok) throw new LoneVisitSettingError(`${key} does not take ${JSON.stringify(value)}`);
  const { changed } = await writeSetting(scope, { key, value, by });
  return { changed };
}

/** The VAT rate the band is charged at: the highest of the lines the customer keeps, as checkout reads it. */
/** The time each line carries beyond its minutes, the same on a neutral price: only lines that carry some. */
const allowanceOf = (
  lines: ReadonlyArray<{ lineKey: string; allowanceMinutes?: number }>,
): Pick<LoneVisit, 'allowanceMinutes'> => {
  const kept = lines.filter((line) => (line.allowanceMinutes ?? 0) > 0);
  return kept.length
    ? { allowanceMinutes: Object.fromEntries(kept.map((line) => [line.lineKey, line.allowanceMinutes!])) }
    : {};
};

const bandVatRateBps = (lines: ReadonlyArray<{ vatRateBps: number }>): number =>
  Math.max(0, ...lines.map((line) => line.vatRateBps));

/**
 * What a visit alone must pay for a draft's work: `lines` are the lines the customer keeps, reckoned
 * by the pricing record's own rule. Undefined while the charge is off.
 */
export async function loneVisitForDraft(
  scope: BusinessScope,
  pricing: unknown,
  sharePercent: number,
  lines: ReadonlyArray<WorkPayLine>,
): Promise<LoneVisit | undefined> {
  const settings = await readLoneVisitSettings(scope);
  if (!settings.charge) return undefined;
  return {
    payPence: labourPayOf(pricing, sharePercent, lines),
    floorPence: settings.floorPence,
    vatRateBps: bandVatRateBps(lines),
    ...allowanceOf(lines),
  };
}

/**
 * The same for a stored version. Its work pay is the one agreed pay reads, without the version's
 * stored band (the band being priced is what the floor sets). Undefined while the charge is off or
 * the version names no pay rule.
 */
export async function loneVisitForVersion(
  scope: BusinessScope,
  version: QuoteVersionView,
): Promise<LoneVisit | undefined> {
  const settings = await readLoneVisitSettings(scope);
  if (!settings.charge) return undefined;
  const work = workPayOfVersion(version);
  if (!work) return undefined;
  return {
    payPence: work.labourPence + work.giftPence,
    floorPence: settings.floorPence,
    vatRateBps: bandVatRateBps(version.lines.filter((line) => line.status !== 'declined')),
    ...allowanceOf(version.lines.filter((line) => line.status !== 'declined')),
  };
}

/** Pick a Day's days carry the charge; no other tier is banded. */
export function withLoneVisit(days: FlexDays, lone: LoneVisit | undefined): FlexDays {
  const pickADay = days.pick_a_day;
  return lone && pickADay ? { ...days, pick_a_day: pickADay.map((day) => ({ ...day, lone })) } : days;
}
