/**
 * The rates a quote is priced at, as the handyman sees them on his quote check: read-only (PRD
 * requirement 17). He changes a line's time and its materials; the rate an hour his labour is paid
 * at and the markup on materials are not his to change in the quote, and no edit can carry them.
 *
 * PRD requirement 17 and WP5 put the labour rate and markup on the handyman's profile, his rate card
 * (`rate-cards.ts`). `profileRates` reads his own card when he has one (`source: 'profile'`);
 * without one it reads the business default rate card (`source: 'business'`).
 */
import { partyActor } from '@handy-os/contracts';
import type { BusinessScope } from '@handy-os/db';
import { handymanPayOf } from './pay';
import { RateCardSchema } from './quote-agent-settings';
import { rateCardFor } from './rate-cards';
import type { QuoteVersionView } from './quotes';
import { loadPricingSettings } from './settings';

export interface HandymanRates {
  source: 'profile' | 'business';
  lines: Array<{ lineKey: string; payPencePerHour: number }>;
  materialsMarkupPercent: number;
}

export type HandymanRatesReader = (
  scope: BusinessScope,
  partyId: string,
  version: Pick<QuoteVersionView, 'pricing' | 'pricedFor' | 'lines'>,
) => Promise<HandymanRates>;

export const profileRates: HandymanRatesReader = async (scope, partyId, version) => {
  const current = await rateCardFor(scope, partyId);
  const pricing = version.pricing as Record<string, unknown>;
  const snapshot =
    pricing.engine === 'rate_card' &&
    (version.pricedFor === partyActor(partyId) || (version.pricedFor === null && current.pricedFor === null));
  const card = snapshot ? RateCardSchema.parse(pricing.rateCard) : current;
  const source = (snapshot ? version.pricedFor : current.pricedFor) ? 'profile' : 'business';
  const share = pricing.handymanLabourSharePercent;
  const sharePercent =
    typeof share === 'number' && Number.isInteger(share) && share >= 0 && share <= 100
      ? share
      : (await loadPricingSettings(scope)).settings.handymanLabourSharePercent;
  return {
    source,
    materialsMarkupPercent: card.materialsMarkupBps / 100,
    lines: version.lines.map((line) => ({
      lineKey: line.lineKey,
      payPencePerHour: handymanPayOf(
        [{ labourPence: card.hourlyPence, vatRateBps: line.vatRateBps, materials: [] }],
        sharePercent,
      ),
    })),
  };
};
