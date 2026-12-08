/** The captain's words for the offer (HAO-723): a closing date that holds, and a page that follows the read. */
import { expect, it } from 'vitest';
import { CHRISTMAS_OFFER, offerAtBuild } from '../content/christmas-offer';
import { isLive, readLiveOffer } from './offer';

const BEFORE_CLOSE = Date.parse('2026-12-20T23:58:00Z');
const AFTER_CLOSE = Date.parse('2026-12-21T00:00:00Z');

it('shows the offer from the read until its advertised closing moment, and never after', () => {
  expect(readLiveOffer({ offer: CHRISTMAS_OFFER }, BEFORE_CLOSE)).toEqual(CHRISTMAS_OFFER);
  expect(readLiveOffer({ offer: CHRISTMAS_OFFER }, AFTER_CLOSE)).toBeNull();
  expect(isLive(CHRISTMAS_OFFER, AFTER_CLOSE)).toBe(false);
});

it('hides the offer when the read says none is live or answers with something else', () => {
  expect(readLiveOffer({ offer: null }, BEFORE_CLOSE)).toBeNull();
  expect(readLiveOffer({}, BEFORE_CLOSE)).toBeNull();
  expect(readLiveOffer(null, BEFORE_CLOSE)).toBeNull();
  expect(readLiveOffer({ offer: { ...CHRISTMAS_OFFER, key: '' } }, BEFORE_CLOSE)).toBeNull();
  expect(readLiveOffer({ offer: { ...CHRISTMAS_OFFER, endsAt: undefined } }, BEFORE_CLOSE)).toBeNull();
});

it('takes the snow tick from the offer, off unless it says true', () => {
  expect(readLiveOffer({ offer: { ...CHRISTMAS_OFFER, snow: false } }, BEFORE_CLOSE)?.snow).toBe(false);
  expect(readLiveOffer({ offer: { ...CHRISTMAS_OFFER, snow: 'yes' } }, BEFORE_CLOSE)?.snow).toBe(false);
});

it('writes the Christmas offer into a build made while it is on and nothing after it closes', () => {
  expect(offerAtBuild(BEFORE_CLOSE)?.key).toBe('christmas-2026');
  expect(offerAtBuild(AFTER_CLOSE)).toBeNull();
});

it('keeps the advertised words honest: a date, the £100 minimum, one per booking, no countdown', () => {
  expect(CHRISTMAS_OFFER.datePill).toBe('Book by Sunday 20 December');
  expect(CHRISTMAS_OFFER.terms).toContain('over £100');
  expect(CHRISTMAS_OFFER.terms).toContain('One per booking');
  expect(CHRISTMAS_OFFER.terms).toContain('45 minutes');
  expect(JSON.stringify(CHRISTMAS_OFFER)).not.toMatch(/countdown|left|worth/i);
});
