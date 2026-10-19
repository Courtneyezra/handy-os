/**
 * The rates a quote is priced at, as the handyman sees them on his quote check: read-only (PRD
 * requirement 17). He changes a line's time and its materials; the rate an hour his labour is paid
 * at and the markup on materials are not his to change in the quote, and no edit can carry them.
 *
 * THE SEAM. PRD requirement 17 and WORK-PACKAGES WP5 put the labour rates and markup on the
 * handyman's profile; until WP5 lands those, `businessRates` reads them from the business's pricing
 * settings (the reference rate for the kind of work, with the business's contingency, at his labour
 * share; the materials margin) and says so (`source: 'business'`). WP5 hands a reader that reads
 * the profile in its place; nothing that shows the rates changes.
 */
import type { JobCategory } from '@handy-os/contracts';
import type { BusinessScope } from '@handy-os/db';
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
