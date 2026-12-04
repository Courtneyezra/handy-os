/**
 * Whether Handy's price may be sold flexibly ("Let us pick", the `relax` tier) on the lines a
 * customer keeps: the version offers the tier, and its saving passes the commercial envelope and the
 * minimum-profit check, worked on the same lines the checkout would charge. The price page and the
 * desk both ask here, so the desk never names a price the page hides.
 */
import type { PricedLine } from '@handy-os/contracts';
import type { BusinessScope } from '@handy-os/db';
import { CommercialEnvelopeError } from '@handy-os/domain';
import { allocate, pricedLinesOfQuote, sumPence } from '@handy-os/money';
import { assertCommercialSelection, CommercialScopeError } from './commercial-policy';
import { emergencyChargeLines } from './emergency-charge';
import { customerContribution, QuoteEconomicsError } from './economics';
import {
  assertAcceptedCommercialEnvelope,
  flexConfigForPricing,
  flexOptionsOf,
  keptTierPrice,
  type FlexOption,
} from './flex-options';
import { instantFeeLinesOf } from './picks';
import { keptLinesPriced } from './price-writer';
import { loadFlexConfig } from './quote-agent-settings';
import type { QuoteVersionView } from './quotes';
import { isServiceOptionLine } from './service-options';

/** A tier's saving taken off the lines it discounts, shared by what each comes to. */
export function lessTierDiscount(
  lines: readonly PricedLine[],
  option: Pick<FlexOption, 'discountBasis'>,
  discountPence: number,
): PricedLine[] {
  const off = allocate(
    discountPence,
    lines.map((line) => (option.discountBasis !== 'labour' || line.kind === 'labour' ? line.grossPence : 0)),
  );
  return lines.map((line, i) => ({ ...line, grossPence: line.grossPence - off[i]! }));
}

export async function flexibleSaleAllowed(
  scope: BusinessScope,
  version: QuoteVersionView,
  accepted: readonly string[],
): Promise<boolean> {
  const options = flexOptionsOf(version.flexOptions);
  const option = options?.tiers.find((o) => o.tier === 'relax');
  if (!options || !option) return false;
  try {
    assertCommercialSelection(version, accepted);
    const kept = keptLinesPriced(version, accepted);
    const added = pricedLinesOfQuote(kept.filter(isServiceOptionLine));
    const work = kept.filter((line) => !isServiceOptionLine(line));
    const emergency = emergencyChargeLines({ ...version, lines: work }, accepted);
    let lines = pricedLinesOfQuote(emergency ?? work);
    if (!emergency) {
      const total = (rows: readonly PricedLine[]) => sumPence(rows.map((line) => line.grossPence));
      const { roundToWholePounds } = flexConfigForPricing(
        await loadFlexConfig(scope),
        version.pricing,
      ).config;
      const { discountPence } = keptTierPrice(
        options,
        option,
        total(lines),
        total(lines.filter((line) => line.kind === 'labour')),
        roundToWholePounds,
      );
      lines = lessTierDiscount(lines, option, discountPence);
    }
    assertAcceptedCommercialEnvelope(
      version.pricing,
      accepted,
      sumPence(lines.map((line) => line.grossPence)),
      'relax',
    );
    const charged = [...lines, ...added, ...(await instantFeeLinesOf(scope, version, lines))];
    for (const paymentOption of ['deposit_then_balance', 'pay_in_full'] as const)
      await customerContribution(scope, version, accepted, charged, { paymentOption });
    return true;
  } catch (error) {
    if (
      error instanceof QuoteEconomicsError ||
      error instanceof CommercialScopeError ||
      error instanceof CommercialEnvelopeError
    )
      return false;
    throw error;
  }
}
