/** The captain's words for the offer (HAO-723): a closing date that holds, and a page that follows the read. */
import { CHRISTMAS_OFFER, PublicOfferView, publicOfferOf } from '@handy-os/contracts';
import { expect, it } from 'vitest';
import { offerAtBuild } from '../content/offer-at-build';
import { isLive, readLiveOffer, toLiveOffer } from './offer';

const CHRISTMAS_READ = publicOfferOf(CHRISTMAS_OFFER).offer!;
const BEFORE_CLOSE = Date.parse('2026-12-20T23:58:00Z');
const AFTER_CLOSE = Date.parse('2026-12-21T00:00:00Z');
const BEFORE_START = Date.parse('2026-11-30T12:00:00Z');

it('shows the offer from the read until its advertised closing moment, and never after', () => {
  expect(readLiveOffer({ offer: CHRISTMAS_READ }, BEFORE_CLOSE)).toEqual(toLiveOffer(CHRISTMAS_READ));
  expect(readLiveOffer({ offer: CHRISTMAS_READ }, AFTER_CLOSE)).toBeNull();
  expect(isLive(toLiveOffer(CHRISTMAS_READ), AFTER_CLOSE)).toBe(false);
  expect(readLiveOffer({ offer: CHRISTMAS_READ }, BEFORE_START)).toBeNull();
});

it('hides the offer when the read says none is live or answers with something else', () => {
  expect(readLiveOffer({ offer: null }, BEFORE_CLOSE)).toBeNull();
  expect(readLiveOffer({}, BEFORE_CLOSE)).toBeNull();
  expect(readLiveOffer(null, BEFORE_CLOSE)).toBeNull();
  expect(readLiveOffer({ offer: { ...CHRISTMAS_READ, key: '' } }, BEFORE_CLOSE)).toBeNull();
  expect(readLiveOffer({ offer: { ...CHRISTMAS_READ, end: undefined } }, BEFORE_CLOSE)).toBeNull();
  expect(readLiveOffer({ offer: { ...CHRISTMAS_READ, minQuotePence: 'x' } }, BEFORE_CLOSE)).toBeNull();
});

it('takes the snow tick from the offer, off unless it says true', () => {
  expect(readLiveOffer({ offer: { ...CHRISTMAS_READ, snow: false } }, BEFORE_CLOSE)?.snow).toBe(false);
  expect(readLiveOffer({ offer: { ...CHRISTMAS_READ, snow: 'yes' } }, BEFORE_CLOSE)?.snow).toBe(false);
});

it('sends the read’s own WhatsApp words, so the desk tells the offer’s contacts whatever they say', () => {
  const changed = { ...CHRISTMAS_READ, whatsappWords: 'Hi Handy, a different opening line' };
  expect(readLiveOffer({ offer: changed }, BEFORE_CLOSE)?.whatsapp).toBe(
    'Hi Handy, a different opening line',
  );
  expect(toLiveOffer(CHRISTMAS_READ).whatsapp).toBe(CHRISTMAS_READ.whatsappWords);
});

it('writes the live offer into a build and, after an offer’s close, writes no offer', () => {
  expect(offerAtBuild(BEFORE_CLOSE)?.key).toBe('christmas-2026');
  expect(offerAtBuild(AFTER_CLOSE)).toBeNull();
  expect(offerAtBuild(BEFORE_START)).toBeNull();
});

it('picks whichever offer in the list is live when the build runs', () => {
  const NEW_YEAR = {
    ...CHRISTMAS_OFFER,
    key: 'new-year-2027',
    name: 'New Year fix list',
    start: '2026-12-28T00:00:00.000Z',
    end: '2027-01-31T23:59:59.999Z',
    snow: false,
  };
  const list = [CHRISTMAS_OFFER, NEW_YEAR];
  expect(offerAtBuild(BEFORE_CLOSE, list)?.key).toBe('christmas-2026');
  expect(offerAtBuild(AFTER_CLOSE, list)).toBeNull();
  expect(offerAtBuild(Date.parse('2027-01-10T12:00:00Z'), list)?.key).toBe('new-year-2027');
  expect(offerAtBuild(Date.parse('2027-02-01T00:00:00Z'), list)).toBeNull();
});

it('writes the date, the minimum and the gift’s size from the read, with no countdown', () => {
  const offer = toLiveOffer(CHRISTMAS_READ);
  expect(offer.datePill).toBe('Book by Sunday 20 December');
  expect(offer.eyebrow).toBe('Christmas offer · book by 20 Dec');
  expect(offer.terms).toBe(
    'A job over £100, booked with its deposit paid by 11:59 pm on Sunday 20 December. Pick one job of up to 45 minutes from our small-jobs list, in a different kind of work from the job you book, done on the same visit. One per booking.',
  );
  expect(toLiveOffer({ ...CHRISTMAS_READ, minQuotePence: 15_000, maxMinutes: 30 }).terms).toContain(
    'over £150',
  );
  expect(JSON.stringify(offer)).not.toMatch(/countdown|left|worth/i);
});

it('reads exactly what the contracts’ public read answers, and sends the contracts’ WhatsApp words', () => {
  const answer = PublicOfferView.parse(JSON.parse(JSON.stringify(publicOfferOf(CHRISTMAS_OFFER))));
  const offer = readLiveOffer(answer, BEFORE_CLOSE);
  expect(offer?.whatsapp).toBe(CHRISTMAS_OFFER.whatsappWords);
  expect(offer?.key).toBe(CHRISTMAS_OFFER.key);
  expect(offer?.endsAt).toBe(CHRISTMAS_OFFER.end);
  expect(offerAtBuild(BEFORE_CLOSE)).toEqual(offer);
});

it('says the gift is a different kind of work only for an offer whose gift excludes quoted kinds', () => {
  const read = publicOfferOf(CHRISTMAS_OFFER).offer!;
  expect(toLiveOffer({ ...read, excludeQuotedCategories: true }).terms).toContain(
    'in a different kind of work from the job you book',
  );
  expect(toLiveOffer({ ...read, excludeQuotedCategories: false }).terms).not.toContain('different kind');
});

it('keeps the snowflake in the strip only for an offer with snow', () => {
  const read = publicOfferOf(CHRISTMAS_OFFER).offer!;
  expect(toLiveOffer({ ...read, snow: true }).strip.startsWith('❄ ')).toBe(true);
  expect(toLiveOffer({ ...read, snow: false }).strip).not.toContain('❄');
});

it('says the gift is for first-time customers only when the quote enforces that', () => {
  const read = publicOfferOf({
    ...CHRISTMAS_OFFER,
    gift: { ...CHRISTMAS_OFFER.gift, firstTimeOnly: true },
  }).offer!;
  expect(toLiveOffer(read).terms).toContain('One per booking, for first-time customers only.');
  expect(toLiveOffer(read).strip).toContain('(first-time customers only).');
  expect(toLiveOffer({ ...read, firstTimeOnly: false }).terms).not.toContain('first-time');
  expect(toLiveOffer({ ...read, firstTimeOnly: false }).strip).not.toContain('first-time');
});
