/**
 * The rates a quote is priced at, as the handyman sees them on his quote check: read-only (PRD
 * requirement 17). He changes a line's time and its materials; the rate an hour his labour is paid
 * at and the markup on materials are not his to change in the quote, and no edit can carry them.
 *
 * PRD requirement 17 and WP5 put the labour rate and markup on the handyman's profile, his rate card
 * (`rate-cards.ts`). `profileRates` reads his own card when he has one (`source: 'profile'`);
 * without one, `businessRates` reads the business's pricing settings (the reference rate for the
 * kind of work, with the business's contingency, at his labour share; the materials margin) and says
 * so (`source: 'business'`).
 */
import type { JobCategory } from '@handy-os/contracts';
import type { BusinessScope } from '@handy-os/db';
import { rateCardFor } from './rate-cards';
import { getReferencePrice } from './reference-rates';
import { loadPricingSettings } from './settings';

export interface HandymanRates {
  /** Where they were read from: his profile, or the business's pricing settings until profiles carry rates. */
  source: 'profile' | 'business';
  /** His pay an hour for each kind of work on the quote. */
  payPencePerHour: Partial<Record<JobCategory, number>>;
  /** The markup on materials, as a percentage of their cost. */
  materialsMarkupPercent: number;
}

export type HandymanRatesReader = (
  scope: BusinessScope,
  partyId: string,
  categories: readonly JobCategory[],
) => Promise<HandymanRates>;

/** The business's rates, until his profile carries his own. */
export const businessRates: HandymanRatesReader = async (scope, _partyId, categories) => {
  const { settings } = await loadPricingSettings(scope);
  const payPencePerHour: Partial<Record<JobCategory, number>> = {};
  for (const category of new Set(categories)) {
    const { hourlyRatePence } = getReferencePrice(category, 60, settings.referenceContingencyPercent);
    payPencePerHour[category] = Math.round((hourlyRatePence * settings.handymanLabourSharePercent) / 100);
  }
  return { source: 'business', payPencePerHour, materialsMarkupPercent: settings.materialsMarginPercent };
};

/** His own rate card when he has one, else the business's rates. */
export const profileRates: HandymanRatesReader = async (scope, partyId, categories) => {
  const card = await rateCardFor(scope, partyId);
  if (!card.pricedFor) return businessRates(scope, partyId, categories);
  const payPencePerHour: Partial<Record<JobCategory, number>> = {};
  for (const category of new Set(categories)) payPencePerHour[category] = card.hourlyPence;
  return { source: 'profile', payPencePerHour, materialsMarkupPercent: card.materialsMarkupBps / 100 };
};
