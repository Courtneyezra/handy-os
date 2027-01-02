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
import { steppedCharge } from './choice-charge';
import { customerContribution, QuoteEconomicsError } from './economics';
import type { QuoteVersionView } from './quotes';

export async function flexibleSaleAllowed(
  scope: BusinessScope,
  version: QuoteVersionView,
  accepted: readonly string[],
): Promise<boolean> {
  // A tenant's repair is booked on a day the tenant gave: there is no day for Handy to choose.
  if (await isTenantsRepair(scope, version.jobId)) return false;
  try {
    const { lines, discountPence, letUsPick, routeBandPence, workCount } = await chargeQuoteChoice(
      scope,
      version,
      {
        accepted,
        tier: 'relax',
      },
    );
    if (!discountPence) return false;
    // With the charge on, judge the price a sale is made at (the £50 step taken) on the choice's own band.
    const sold = letUsPick
      ? (await steppedCharge(scope, version, accepted, lines, workCount, { routeBandPence, letUsPick })).lines
      : lines;
    for (const paymentOption of ['deposit_then_balance', 'pay_in_full'] as const)
      await customerContribution(scope, version, accepted, sold, {
        paymentOption,
        letUsPick,
        ...(letUsPick ? { routeBandPence } : {}),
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
