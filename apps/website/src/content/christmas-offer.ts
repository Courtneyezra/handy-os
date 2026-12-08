import { type LiveOffer, type PublicOffer, toLiveOffer } from '../landing/offer';

/**
 * What the public read answers while the Christmas offer is on, as the desk's Offers setting holds it by
 * default. A page shows it before its script has the read's answer, so the first screen has the offer
 * without waiting; the read is the truth once it answers.
 */
export const CHRISTMAS_READ: PublicOffer = {
  key: 'christmas-2026',
  name: 'Christmas offer',
  pageWords: 'Book a job over £100 and get one small job on us, done on the same visit.',
  whatsappWords: 'Hi Handy, I’d like the Christmas offer: one small job on us',
  start: '2026-12-01T00:00:00.000Z',
  end: '2026-12-20T23:59:59.999Z',
  snow: true,
  minQuotePence: 10_000,
  maxMinutes: 45,
};

/** The offer the build writes, or none outside its dates. */
export function offerAtBuild(now: number = Date.now()): LiveOffer | null {
  const inside = now >= Date.parse(CHRISTMAS_READ.start) && now < Date.parse(CHRISTMAS_READ.end);
  return inside ? toLiveOffer(CHRISTMAS_READ) : null;
}
