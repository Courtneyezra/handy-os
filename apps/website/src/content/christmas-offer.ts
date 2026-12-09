import { CHRISTMAS_OFFER, publicOfferOf } from '@handy-os/contracts';
import { type LiveOffer, type PublicOffer, toLiveOffer } from '../landing/offer';

/**
 * What the public read answers while the Christmas offer is on, taken from the offer the desk's Offers
 * setting holds by default. A page shows it before its script has the read's answer, so the first screen
 * has the offer without waiting; the read is the truth once it answers.
 */
export const CHRISTMAS_READ: PublicOffer = publicOfferOf(CHRISTMAS_OFFER).offer!;

/** The offer the build writes, or none outside its dates. */
export function offerAtBuild(now: number = Date.now()): LiveOffer | null {
  const inside = now >= Date.parse(CHRISTMAS_READ.start) && now < Date.parse(CHRISTMAS_READ.end);
  return inside ? toLiveOffer(CHRISTMAS_READ) : null;
}
