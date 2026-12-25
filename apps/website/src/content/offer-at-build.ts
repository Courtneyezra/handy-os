import { DEFAULT_OFFERS, type Offer, liveOffer, publicOfferOf } from '@handy-os/contracts';
import { type LiveOffer, toLiveOffer } from '../landing/offer';

/**
 * The offer the build writes into the pages: whichever of the code's offers is live when the build runs,
 * or none. A page shows it before its script has the public read's answer, so the first screen has the
 * offer without waiting; the read is the truth once it answers. An offer past its close is never written.
 */
export function offerAtBuild(
  now: number = Date.now(),
  offers: readonly Offer[] = DEFAULT_OFFERS.offers,
): LiveOffer | null {
  const live = liveOffer({ offers: [...offers] }, new Date(now));
  const read = publicOfferOf(live).offer;
  return read ? toLiveOffer(read) : null;
}
