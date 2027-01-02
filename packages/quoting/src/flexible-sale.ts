/**
 * Whether Handy's price may be sold flexibly ("Let us pick", the `relax` tier) on the lines a
 * customer keeps: the version offers the tier, the checkout's charge for it takes something off, and
 * that charge passes the commercial envelope and the minimum-profit check. A saving the profit check
 * refused is stored as none, and an emergency price takes none. The price page and the desk both ask
 * here, so the desk never names a price the page hides.
 */
import { isTenantsRepair, type BusinessScope } from '@handy-os/db';
import { CommercialEnvelopeError } from '@handy-os/domain';
import { pricedLinesOfQuote } from '@handy-os/money';
import { chargeQuoteChoice, TierUnavailableError } from './choice-charge';
import { CommercialScopeError } from './commercial-policy';
import { steppedCharge } from './choice-charge';
import { customerContribution, QuoteEconomicsError, type EconomicsGift } from './economics';
import { letUsPickCost, type LetUsPickCost } from './lone-visit';
import type { QuoteVersionView } from './quotes';
import {
  optionEconomicsLines,
  serviceOptionQuotedLines,
  serviceOptionVatRateBps,
  type PricedServiceOption,
} from './service-options';

/** The gift and service options the customer has chosen: the top-up is costed on the work as it would be sold. */
export type LetUsPickChoice = { gift?: EconomicsGift | null; options?: readonly PricedServiceOption[] };

/**
 * The server's one decision on a Let us pick: whether it is offered on the lines kept with the gift and
 * options chosen, and the cost it is sold at. The page, `/picks`, the desk and the checkout read this; none
 * decides on its own. With the charge off it is main's decision, with no cost.
 */
export interface LetUsPickDecision {
  offered: boolean;
  /** Handy's cost of the sale (its top-up and the work lines): undefined while the charge is off. */
  cost?: LetUsPickCost;
}

export async function letUsPickDecision(
  scope: BusinessScope,
  version: QuoteVersionView,
  accepted: readonly string[],
  chosen: LetUsPickChoice = {},
): Promise<LetUsPickDecision> {
  // A tenant's repair is booked on a day the tenant gave: there is no day for Handy to choose.
  if (await isTenantsRepair(scope, version.jobId)) return { offered: false };
  try {
    const { lines, discountPence, letUsPick, routeBandPence, workCount } = await chargeQuoteChoice(
      scope,
      version,
      {
        accepted,
        tier: 'relax',
        gift: chosen.gift,
      },
    );
    if (!discountPence) return { offered: false };
    // With the charge on, the price is the one a sale is made at, the £50 step as on main, judged on its own band.
    // The options chosen are sold with the work, and the £50 step (main's) rounds them together, as `stepWhole` does.
    const vatRateBps = serviceOptionVatRateBps(
      version.lines.filter((line) => accepted.includes(line.lineKey)),
    );
    const options = letUsPick ? (chosen.options ?? []) : [];
    const sold = letUsPick
      ? (
          await steppedCharge(
            scope,
            version,
            accepted,
            [...lines, ...pricedLinesOfQuote(serviceOptionQuotedLines(options, vatRateBps))],
            workCount,
            {
              routeBandPence,
              gift: chosen.gift,
              extraLines: optionEconomicsLines(options, vatRateBps),
            },
          )
        ).lines
      : lines;
    const costed =
      letUsPick && chosen.options?.length
        ? ((await letUsPickCost(scope, version, letUsPick.workLines, chosen.gift ?? null, chosen.options)) ??
          letUsPick)
        : letUsPick;
    for (const paymentOption of ['deposit_then_balance', 'pay_in_full'] as const)
      await customerContribution(scope, version, accepted, sold, {
        paymentOption,
        letUsPick: costed,
        ...(costed ? { routeBandPence, gift: chosen.gift } : {}),
      });
    return { offered: true, ...(costed ? { cost: costed } : {}) };
  } catch (error) {
    if (
      error instanceof TierUnavailableError ||
      error instanceof QuoteEconomicsError ||
      error instanceof CommercialScopeError ||
      error instanceof CommercialEnvelopeError
    )
      return { offered: false };
    throw error;
  }
}

/** Whether a Let us pick is offered (`letUsPickDecision`). */
export async function flexibleSaleAllowed(
  scope: BusinessScope,
  version: QuoteVersionView,
  accepted: readonly string[],
  chosen: LetUsPickChoice = {},
): Promise<boolean> {
  return (await letUsPickDecision(scope, version, accepted, chosen)).offered;
}
