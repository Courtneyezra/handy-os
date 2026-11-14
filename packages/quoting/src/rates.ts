import type { BusinessScope } from '@handy-os/db';
import { tierLinePay, vatWithin } from '@handy-os/domain';
import { handymanPayOf, labourShareOf, payRateCardOf, payTiersOf } from './pay';
import { RateCardSchema } from './quote-agent-settings';
import { reprice } from './engine';
import { STANDARD_SIGNALS, type ContextualSignals } from './engine-types';
import { labourBasisOf } from './quote-edit';
import type { QuoteVersionView } from './quotes';
import { loadPricingSettings } from './settings';

export interface HandymanRates {
  source: 'profile' | 'business';
  lines: Array<{ lineKey: string; payPencePerHour: number }>;
  materialsMarkupPercent: number;
}

export type HandymanRatesReader = (
  scope: BusinessScope,
  version: Pick<QuoteVersionView, 'pricing' | 'pricedFor' | 'lines' | 'approvedBy'>,
) => Promise<HandymanRates>;

export const profileRates: HandymanRatesReader = async (scope, version) => {
  const pricing = version.pricing as Record<string, unknown>;
  const { settings } = await loadPricingSettings(scope);
  // At Handy's price card he is paid his own card's rate an hour, whatever the customer pays (C5a).
  const payCard = payRateCardOf(pricing);
  if (payCard) {
    const markupBps = (pricing.factorBasis as { card?: { materialsMarkupBps?: unknown } } | undefined)?.card
      ?.materialsMarkupBps;
    return {
      source: version.pricedFor ? 'profile' : 'business',
      materialsMarkupPercent:
        typeof markupBps === 'number' ? markupBps / 100 : settings.materialsMarginPercent,
      lines: version.lines.map((line) => ({ lineKey: line.lineKey, payPencePerHour: payCard.hourlyPence })),
    };
  }
  // By the pay tiers a line's hourly pay is what the line pays over its time: the larger of his
  // tier's share and his tier's floor. The visit minimum is the job's, so it is not in this figure.
  const payTiers = payTiersOf(pricing);
  if (payTiers) {
    const markupBps = (pricing.factorBasis as { card?: { materialsMarkupBps?: unknown } } | undefined)?.card
      ?.materialsMarkupBps;
    return {
      source: 'business',
      materialsMarkupPercent:
        typeof markupBps === 'number' ? markupBps / 100 : settings.materialsMarginPercent,
      lines: version.lines.map((line) => {
        const minutes = line.minutes + line.allowanceMinutes;
        const pay = tierLinePay(
          {
            category: line.category,
            labourPence: line.labourPence,
            vatPence: vatWithin(line.labourPence, line.vatRateBps),
            minutes,
          },
          payTiers,
        ).payPence;
        return {
          lineKey: line.lineKey,
          payPencePerHour: minutes > 0 ? Math.round((pay * 60) / minutes) : pay,
        };
      }),
    };
  }
  const card = pricing.engine === 'rate_card' ? RateCardSchema.parse(pricing.rateCard) : null;
  const share = pricing.handymanLabourSharePercent;
  const sharePercent = labourShareOf(
    version,
    card && typeof share === 'number' && Number.isInteger(share) && share >= 0 && share <= 100
      ? share
      : settings.handymanLabourSharePercent,
  );
  return {
    source: card && version.pricedFor ? 'profile' : 'business',
    materialsMarkupPercent: card ? card.materialsMarkupBps / 100 : settings.materialsMarginPercent,
    lines: version.lines.map((line) => {
      const basis = labourBasisOf(line);
      const labourPence = card
        ? card.hourlyPence
        : reprice(
            {
              lines: [
                {
                  lineId: line.lineKey,
                  description: line.description,
                  category: line.category,
                  timeEstimateMinutes: 60,
                  labour: basis,
                  materials: [],
                  fixedTier: line.fixedTier,
                },
              ],
              signals: (pricing.signals ?? STANDARD_SIGNALS) as ContextualSignals,
              batchDiscountPercent: 0,
            },
            settings,
          ).lineItems[0]!.guardedPricePence;
      const pay = handymanPayOf([{ labourPence, vatRateBps: line.vatRateBps, materials: [] }], sharePercent);
      return {
        lineKey: line.lineKey,
        payPencePerHour:
          !card && basis.kind === 'held'
            ? Math.round((pay * 60) / (line.minutes + line.allowanceMinutes))
            : pay,
      };
    }),
  };
};
