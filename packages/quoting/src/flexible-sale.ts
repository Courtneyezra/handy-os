/**
 * Whether Handy's price may be sold flexibly ("Let us pick", the `relax` tier) on the lines a
 * customer keeps: the version offers the tier, the checkout's charge for it takes something off, and
 * that charge passes the commercial envelope and the minimum-profit check. A saving the profit check
 * refused is stored as none, and an emergency price takes none. The price page and the desk both ask
 * here, so the desk never names a price the page hides.
 */
import { isTenantsRepair, type BusinessScope } from '@handy-os/db';
import { CommercialEnvelopeError } from '@handy-os/domain';
import { chargeQuoteChoice, TierUnavailableError } from './choice-charge';
import { CommercialScopeError } from './commercial-policy';
import { customerContribution, QuoteEconomicsError } from './economics';
import { isCommercialPricing } from './flex-options';
import { readLoneVisitSettings } from './lone-visit';
import { labourPayOf, payRateCardOf, payTiersOf } from './pay';
import type { QuoteVersionView } from './quotes';

/**
 * What Handy may pay to lift a lone Let us pick visit to the floor: the floor less the agreed work pay
 * of the lines the customer keeps (`labourPayOf`, the reckoning agreed pay uses). Zero while the charge
 * is off, the price is composed commercially or names no pay rule, so the off path is main's.
 */
async function possibleTopUpPence(
  scope: BusinessScope,
  version: QuoteVersionView,
  accepted: readonly string[],
): Promise<number> {
  const settings = await readLoneVisitSettings(scope);
  if (!settings.charge || isCommercialPricing(version.pricing)) return 0;
  const pricing = version.pricing as { handymanLabourSharePercent?: unknown };
  const share = pricing.handymanLabourSharePercent;
  if (typeof share !== 'number' && !payRateCardOf(version.pricing) && !payTiersOf(version.pricing)) return 0;
  const kept = version.lines.filter((line) => line.status !== 'declined' && accepted.includes(line.lineKey));
  return Math.max(
    0,
    settings.floorPence - labourPayOf(version.pricing, typeof share === 'number' ? share : 0, kept),
  );
}

export async function flexibleSaleAllowed(
  scope: BusinessScope,
  version: QuoteVersionView,
  accepted: readonly string[],
): Promise<boolean> {
  // A tenant's repair is booked on a day the tenant gave: there is no day for Handy to choose.
  if (await isTenantsRepair(scope, version.jobId)) return false;
  try {
    const { lines, discountPence } = await chargeQuoteChoice(scope, version, { accepted, tier: 'relax' });
    if (!discountPence) return false;
    const topUpPence = await possibleTopUpPence(scope, version, accepted);
    for (const paymentOption of ['deposit_then_balance', 'pay_in_full'] as const)
      await customerContribution(scope, version, accepted, lines, {
        paymentOption,
        topUpPence,
        // A top-up is a cost no approved price committed to, so it is judged as a fresh price.
        ...(topUpPence ? { strict: true } : {}),
      });
    return true;
  } catch (error) {
    if (
      error instanceof TierUnavailableError ||
      error instanceof QuoteEconomicsError ||
      error instanceof CommercialScopeError ||
      error instanceof CommercialEnvelopeError
    )
      return false;
    throw error;
  }
}
