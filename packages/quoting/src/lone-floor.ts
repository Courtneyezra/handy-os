import type { BusinessScope } from '@handy-os/db';
import { chargeQuoteChoice } from './choice-charge';
import { customerContribution, QuoteEconomicsError } from './economics';
import { readLoneVisitSettings } from './lone-visit';
import type { QuoteVersionView } from './quotes';

/**
 * The one decision the calendar, the exact price and checkout share about a lone date lifted to the pay floor:
 * it is refused when today's costs put the daytime charge under the contribution floor under either payment
 * option, whatever the version's status (an approved or offered version does not grandfather a lift). Answers
 * the refusal, or null to allow. Allows every date while the lone charge is off, stored lifts included, so the
 * off path is main's; no Evening is judged apart, it follows its date's daytime answer.
 */
export async function refuseUnderFloorLoneDate(
  scope: BusinessScope,
  version: QuoteVersionView,
  accepted: readonly string[],
  day: string,
): Promise<QuoteEconomicsError | null> {
  if (!(await readLoneVisitSettings(scope)).charge) return null;
  const charged = await chargeQuoteChoice(scope, version, { accepted, tier: 'pick_a_day', day });
  if (!charged.lonePence) return null;
  for (const paymentOption of ['deposit_then_balance', 'pay_in_full'] as const)
    try {
      await customerContribution(scope, version, accepted, charged.lines, {
        paymentOption,
        routeBandPence: charged.routeBandPence,
        strict: true,
        probe: true,
      });
    } catch (error) {
      if (error instanceof QuoteEconomicsError) return error;
      throw error;
    }
  return null;
}
