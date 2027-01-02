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
import { steppedCharge } from './choice-charge';
import type { QuoteVersionView } from './quotes';

export async function flexibleSaleAllowed(
  scope: BusinessScope,
  version: QuoteVersionView,
  accepted: readonly string[],
): Promise<boolean> {
  // A tenant's repair is booked on a day the tenant gave: there is no day for Handy to choose.
  if (await isTenantsRepair(scope, version.jobId)) return false;
  try {
    const charged = await chargeQuoteChoice(scope, version, { accepted, tier: 'relax' });
    const { lines, discountPence } = charged;
    if (!discountPence) return false;
    // With the charge on, judged on the price a sale is made at: the £50 step taken, with the top-up costed as the checkout costs it.
    const { topUpPence, routeBandPence, workCount } = charged;
    const sold =
      topUpPence === undefined
        ? { lines }
        : await steppedCharge(scope, version, accepted, lines, workCount, { routeBandPence, topUpPence });
    for (const paymentOption of ['deposit_then_balance', 'pay_in_full'] as const)
      await customerContribution(scope, version, accepted, sold.lines, {
        paymentOption,
        topUpPence,
        // The choice's own band (none on a Let us pick), never a route payment a past booking left on the version.
        ...(topUpPence === undefined ? {} : { routeBandPence }),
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
