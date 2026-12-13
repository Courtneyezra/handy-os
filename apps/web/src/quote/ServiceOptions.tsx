/**
 * How a priced service option's price reads (the pricing-strategy calls of 22 Oct 2026): a photo
 * report, tenant liaison, a guaranteed arrival window, key collection. Each is the business's one
 * price for it, the same for everyone, shown before booking in the card's "Add to your visit" slot;
 * the page prices nothing. A percentage is on the work, so its figure is the API's for the choice
 * (`QuoteChoicePrice.serviceOptions`), and until it has one the rule is shown in words.
 */
import type { ServiceOptionOffer } from '@handy-os/contracts';
import { pounds } from './format';

/** The price in words: the API's figure for this choice, else the rule. */
export function optionPriceWords(offer: ServiceOptionOffer, pricePence?: number): string {
  if (offer.free) return offer.free === 'plan' ? 'Included in your plan' : 'Free on your first job';
  if (pricePence !== undefined) return `+${pounds(pricePence)}`;
  const percent = offer.percentBps ? `${offer.percentBps / 100}% of the work` : '';
  if (!offer.fixedPence) return `+${percent}`;
  return percent ? `+${pounds(offer.fixedPence)} and ${percent}` : `+${pounds(offer.fixedPence)}`;
}
