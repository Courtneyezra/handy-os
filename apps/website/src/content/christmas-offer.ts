import type { LiveOffer } from '../landing/offer';

/**
 * The words the build writes into a page while the Christmas offer is on. The public read is the
 * truth the page's script follows once it is open; these words are only what the page shows before
 * that answer, so a page with no script still shows the offer and its closing date.
 */
export const CHRISTMAS_OFFER: LiveOffer = {
  key: 'christmas-2026',
  name: 'Christmas offer',
  eyebrow: 'Christmas offer · book by 20 Dec',
  figure: '+1',
  per: 'small job on us',
  note: 'On the same visit',
  headline: 'Send us your list. One more small job is on us.',
  lede: 'Book a job over £100 and pick one small job, like hanging a mirror, done free on the same visit.',
  datePill: 'Book by Sunday 20 December',
  terms:
    'A job over £100, booked with its deposit paid by 11:59 pm on Sunday 20 December. Pick one job of up to 45 minutes from our small-jobs list, done on the same visit. One per booking.',
  strip: '❄ Christmas offer: book a job over £100 by Sun 20 Dec and pick one small job on us.',
  whatsapp: 'Hi, I would like the Christmas offer: one small job on us with a job over £100',
  endsAt: '2026-12-20T23:59:00Z',
  snow: true,
};

/** The offer the build writes, or none once its closing moment has passed. */
export function offerAtBuild(now: number = Date.now()): LiveOffer | null {
  return now < Date.parse(CHRISTMAS_OFFER.endsAt) ? CHRISTMAS_OFFER : null;
}
