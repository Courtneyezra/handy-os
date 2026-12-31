/**
 * Busy and quiet date prices (HAO-1822 part 7), through the one price writer. The booking engine
 * reports how full each offered date is (`FlexDay.fullnessBps`); here the price card turns that
 * into a movement beside Pick a Day's route band, and freezes it on the band, so the date keeps it
 * as the band is kept (`pricedBands`). A date is priced only
 *   - while `quoting.date_prices` reads busy_quiet and its kill switch is off,
 *   - for a customer outside the standard-price holdout (`commercialCohort`),
 *   - once: a date already priced, quoted or paid is never moved,
 *   - within the commercial bounds, and under the commercial envelope where that policy is on,
 *   - and never to a price that fails the contribution floor.
 * The handyman's route pay reads the band's own pence only, so none of this reaches his pay.
 */
import type { PaymentOption } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import {
  CommercialEnvelopeError,
  DEFAULT_COMMERCIAL_POLICY,
  commercialBounds,
  customerWindow,
  datePriceFor,
  inWindow,
} from '@handy-os/domain';
import { ukDay } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { commercialCohort } from './commercial-policy';
import {
  contributionAtDate,
  loadEconomicsContext,
  QuoteEconomicsError,
  quotePaymentTerms,
  type EconomicsContext,
  type EconomicsLine,
} from './economics';
import {
  assertAcceptedCommercialEnvelope,
  flexOptionsOf,
  type FlexDay,
  type FlexOption,
  type FlexOptions,
} from './flex-options';
import { loadDatePricesConfig, loadPriceFactors } from './quote-agent-settings';
import { loadPricingSettings } from './settings';
import { quoteAsPicked } from './price-writer';
import type { QuoteVersionView } from './quotes';

const PAYMENTS: readonly PaymentOption[] = ['deposit_then_balance', 'pay_in_full'];

const withoutFullness = (day: FlexDay): FlexDay => {
  const copy = { ...day };
  delete copy.fullnessBps;
  return copy;
};

/**
 * What a date price may be written for now: null when none may, else the customer's window, which the
 * quote page keeps the offered dates inside (a date outside it is never offered, so never priced).
 */
async function pricesAllowed(
  scope: BusinessScope,
  version: QuoteVersionView,
  now: Date,
): Promise<{ from: string; through: string } | null> {
  const config = await loadDatePricesConfig(scope);
  if (config.mode !== 'busy_quiet' || config.killed) return null;
  const [job] = await scope.tx
    .select({
      customerPartyId: schema.jobs.customerPartyId,
      customerTimeframe: schema.jobs.customerTimeframe,
      tenantPartyId: schema.jobs.tenantPartyId,
    })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, version.jobId)));
  if (!job) return null;
  const treated =
    commercialCohort(
      scope.businessId,
      job.customerPartyId,
      (await loadPriceFactors(scope)).commercial ?? DEFAULT_COMMERCIAL_POLICY,
    ) === 'treatment';
  if (!treated) return null;
  return customerWindow(job.tenantPartyId ? null : job.customerTimeframe, ukDay(now));
}

/**
 * `options` with each newly stored Pick a Day date priced by its fullness. `before` is the version's
 * priced record as it stood: a date in it is left exactly as it was. Every `fullnessBps` is dropped
 * from the stored days, as the band holds what was priced.
 */
export async function withDatePrices(
  scope: BusinessScope,
  version: QuoteVersionView,
  options: FlexOptions,
  before: ReadonlySet<string>,
  now: Date,
): Promise<FlexOptions> {
  const tier = options.tiers.find((option) => option.tier === 'pick_a_day');
  const wantsPrice = tier?.routeBands
    ? tier.days.filter(
        (day) => day.band && !day.band.date && !before.has(day.date) && day.fullnessBps != null,
      )
    : [];
  const stripped: FlexOptions = {
    ...options,
    tiers: options.tiers.map((option) => ({
      ...option,
      days: option.days.map(withoutFullness),
    })),
  };
  const window = !tier || !wantsPrice.length ? null : await pricesAllowed(scope, version, now);
  if (!tier || !window) return stripped;

  const labourPence = Math.max(0, version.labourPence - version.discountPence);
  const lines = version.lines.filter((line) => line.status !== 'declined');
  // A date is sold on whichever either-or option the customer keeps, so each one's labour and lines
  // must carry the movement too.
  const sold = [{ lines, labourPence, tier }];
  for (const option of version.alternatives.filter((line) => line.status !== 'declined')) {
    const counted = version.lines.find((line) => line.eitherOr === option.eitherOr);
    const picked = counted && (await quoteAsPicked(scope, version, [counted.lineKey]));
    if (picked)
      sold.push({
        lines: picked.lines.filter((line) => line.status !== 'declined'),
        labourPence: Math.max(0, picked.labourPence - picked.discountPence),
        tier: flexOptionsOf(picked.flexOptions)?.tiers.find((o) => o.tier === 'pick_a_day') ?? tier,
      });
  }
  const context = await economicsFor(scope, version);
  const terms = await quotePaymentTerms(scope, version.pricing);
  const priced = new Map<string, NonNullable<FlexOption['days'][number]['band']>['date']>();
  for (const day of wantsPrice) {
    if (!inWindow(window, day.date)) continue;
    const wanted = datePriceFor(labourPence, day.fullnessBps!);
    if (!wanted) continue;
    const band = day.band!;
    let pence = wanted.pence;
    for (; pence !== 0; pence -= Math.sign(pence) * 100) {
      if (!context) continue;
      const bounds = (labour: number) => commercialBounds(labour, 'initial');
      const carried = sold.every(
        (kept) =>
          pence <= bounds(kept.labourPence).maxPence &&
          pence >= bounds(kept.labourPence).minPence &&
          fitsFloor(context, kept.lines, terms, kept.tier, band.pence, pence),
      );
      if (carried && fitsEnvelope(version, tier, band, pence)) break;
    }
    if (pence !== 0) priced.set(day.date, { ...wanted, pence });
  }
  if (!priced.size) return stripped;
  return {
    ...stripped,
    tiers: stripped.tiers.map((option) =>
      option.tier !== 'pick_a_day'
        ? option
        : {
            ...option,
            days: option.days.map((day) =>
              priced.has(day.date) && day.band
                ? { ...day, band: { ...day.band, date: priced.get(day.date) } }
                : day,
            ),
            pricedBands: Object.fromEntries(
              Object.entries(option.pricedBands ?? {}).map(([date, band]) => [
                date,
                priced.has(date) && !band.date ? { ...band, date: priced.get(date) } : band,
              ]),
            ),
          },
    ),
  };
}

async function economicsFor(
  scope: BusinessScope,
  version: QuoteVersionView,
): Promise<EconomicsContext | null> {
  const { settings } = await loadPricingSettings(scope);
  const pricing = version.pricing as { handymanLabourSharePercent?: number };
  try {
    return await loadEconomicsContext(
      scope,
      version.pricing,
      pricing.handymanLabourSharePercent ?? settings.handymanLabourSharePercent,
      version.jobId,
      version.id,
      version.pricedFor,
    );
  } catch (error) {
    if (error instanceof QuoteEconomicsError) return null;
    throw error;
  }
}

/** The movement keeps the contribution floor under both payment options, as checkout will judge it. */
function fitsFloor(
  context: EconomicsContext,
  lines: readonly EconomicsLine[],
  terms: Parameters<typeof contributionAtDate>[2],
  tier: FlexOption,
  bandPence: number,
  datePence: number,
): boolean {
  return PAYMENTS.every(
    (option) =>
      contributionAtDate(
        context,
        lines,
        terms,
        tier.totalPence,
        option,
        bandPence,
        tier.discountBasis ?? 'total',
        datePence,
      ).passed,
  );
}

/** Under the commercial envelope where that policy is on for the version; always true where it is not. */
function fitsEnvelope(
  version: QuoteVersionView,
  tier: FlexOption,
  band: NonNullable<FlexOption['days'][number]['band']>,
  datePence: number,
): boolean {
  try {
    assertAcceptedCommercialEnvelope(
      version.pricing,
      version.lines.filter((line) => line.status !== 'declined').map((line) => line.lineKey),
      tier.totalPence + band.pence + datePence,
      'pick_a_day',
      band.kind,
    );
    return true;
  } catch (error) {
    if (error instanceof CommercialEnvelopeError) return false;
    throw error;
  }
}
