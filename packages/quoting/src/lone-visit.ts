/**
 * The lone-visit charge (HAO-876 Part 2, switched off): a Pick a Day date the handyman has no other
 * work on is priced so that his labour pay (`labourPayOf`, the one reckoning agreed pay also uses) and
 * the day's band, net of the VAT inside it, reach a floor. The shortfall is a fixed charge in the
 * day's band, stored with the date, so a customer who saw a price keeps it. A commercially composed
 * quote is never lifted. Proved by `lone-visit.test.ts`.
 */
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { Actor } from '@handy-os/contracts';
import { ALLOCATION_STRATEGIES, DEFAULT_ALLOCATION_STRATEGY } from '@handy-os/domain';
import { schema, writeSetting, type BusinessScope } from '@handy-os/db';
import { isCommercialPricing, type FlexDays, type LoneVisit } from './flex-options';
import { workPayOfVersion, type giftPayOf } from './pay';
import type { QuoteLineView, QuoteVersionView } from './quotes';
import {
  SERVICE_OPTION_CATEGORY,
  serviceOptionVatRateBps,
  type PricedServiceOption,
} from './service-options';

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
const bandVatRateBps = (lines: ReadonlyArray<{ vatRateBps: number }>): number =>
  Math.max(0, ...lines.map((line) => line.vatRateBps));

/**
 * What a visit alone must pay for a stored version's work. Its work pay is the one agreed pay reads,
 * without the version's stored band (the band being priced is what the floor sets). Undefined while the
 * charge is off, the version names no pay rule, or its price is composed commercially: its date prices
 * are checked against a neutral tariff that carries no lift.
 */
export async function loneVisitForVersion(
  scope: BusinessScope,
  version: QuoteVersionView,
): Promise<LoneVisit | undefined> {
  const settings = await readLoneVisitSettings(scope);
  if (!settings.charge || isCommercialPricing(version.pricing)) return undefined;
  const work = workPayOfVersion(version);
  if (!work) return undefined;
  return {
    payPence: work.labourPence,
    floorPence: settings.floorPence,
    vatRateBps: bandVatRateBps(version.lines.filter((line) => line.status !== 'declined')),
  };
}

/** Pick a Day's days carry the charge; no other tier is banded. */
export function withLoneVisit(days: FlexDays, lone: LoneVisit | undefined): FlexDays {
  const pickADay = days.pick_a_day;
  return lone && pickADay ? { ...days, pick_a_day: pickADay.map((day) => ({ ...day, lone })) } : days;
}

/** What a Let us pick costs Handy beyond its price, worked from one set of kept work. */
export interface LetUsPickCost {
  /** Handy's possible top-up: the floor less the work pay and gift on `workLines`. */
  topUpPence: number;
  /** The kept lines, repriced as the live agreed pay reckons them: the pay in the contribution check reads these. */
  workLines: readonly QuoteLineView[];
}

/**
 * The one decision on a Let us pick's cost, for the offer, the price shown, the checkout and the contribution
 * check. Undefined (main's path) while the charge is off, and for a job a handyman already leads: that legacy
 * Let us pick has no one to top up. A version naming no pay rule has no agreed pay to top up, so it is costed at
 * the whole floor.
 */
export async function letUsPickCost(
  scope: BusinessScope,
  version: QuoteVersionView,
  kept: readonly QuoteLineView[],
  gift: Parameters<typeof giftPayOf>[0] = null,
  options: readonly PricedServiceOption[] = [],
): Promise<LetUsPickCost | undefined> {
  const settings = await readLoneVisitSettings(scope);
  if (!settings.charge) return undefined;
  const [lead] = await scope.tx
    .select({ id: schema.assignments.id })
    .from(schema.assignments)
    .where(
      and(
        eq(schema.assignments.businessId, scope.businessId),
        eq(schema.assignments.jobId, version.jobId),
        eq(schema.assignments.role, 'lead'),
        isNull(schema.assignments.releasedAt),
      ),
    );
  if (lead) return undefined;
  // The options chosen become lines of the version when it is paid. Each is built from the option's own figures, with
  // none of another line's sku, tier, unit count, receipts or adjustment, so no other job's price reaches its pay.
  const vatRateBps = serviceOptionVatRateBps(kept);
  const template = kept[0];
  const chosen = template
    ? options
        .filter((option) => !kept.some((line) => line.lineKey === option.lineKey))
        .map((option): QuoteLineView => ({
          ...template,
          lineKey: option.lineKey,
          eitherOr: null,
          spare: false,
          status: 'accepted',
          description: option.label,
          category: SERVICE_OPTION_CATEGORY,
          priceBasis: 'model',
          skuId: null,
          unitCount: null,
          selectedTier: null,
          fixedTier: null,
          minutes: option.minutes,
          aiMinutes: null,
          minutesLow: null,
          minutesHigh: null,
          allowanceMinutes: 0,
          referencePence: option.pricePence,
          suggestedPence: option.pricePence,
          aiLabourPence: null,
          labourPence: option.pricePence,
          floorPence: null,
          ceilingPence: null,
          materialsCostPence: 0,
          materialsPence: 0,
          adjustmentPence: 0,
          vatRateBps,
          materials: [],
          linePence: option.pricePence,
          vatPence: 0,
        }))
    : [];
  const workLines = [...kept, ...chosen];
  const work = workPayOfVersion({ ...version, lines: workLines }, gift);
  const paid = work ? work.labourPence + work.giftPence : 0;
  return { topUpPence: Math.max(0, settings.floorPence - paid), workLines };
}
