/**
 * Why a handyman lost to the customer's pick, in a word, and which offers are news to the customer
 * (customer picks, 21 Nov 2026).
 */
import {
  JOB_BEN_OWNS_MINUTES,
  JOB_NO_OFFER_ALERT_MINUTES,
  JOB_OFFER_WINDOW_MINUTES,
} from '@handy-os/contracts';
import { describe, expect, it } from 'vitest';
import { offerIsNews, whyNotPicked } from './picks';

const offer = (day: string, pricePence: number, slot: 'am' | 'pm' | 'full_day' = 'am') => ({
  day,
  slot,
  pricePence,
});

describe('whyNotPicked', () => {
  it('says a sooner date when the winner comes first, whatever the price', () => {
    expect(whyNotPicked(offer('2026-11-28', 21_000), offer('2026-11-30', 18_000))).toBe('sooner_date');
    expect(whyNotPicked(offer('2026-11-28', 21_000, 'am'), offer('2026-11-28', 18_000, 'pm'))).toBe(
      'sooner_date',
    );
  });

  it('says price when the winner is no sooner but cheaper', () => {
    // named-offers-and-pick: Joel offered three days out at +5%, Dev five days out at -5%.
    expect(whyNotPicked(offer('2026-11-28', 19_400), offer('2026-11-26', 21_400))).toBe('price');
  });

  it('says rating when neither the date nor the price was better', () => {
    expect(whyNotPicked(offer('2026-11-28', 20_400), offer('2026-11-28', 20_400))).toBe('rating');
  });
});

describe("picks' clocks", () => {
  it('asks for offers for 20 minutes, alerts on no offer at 10 and hands the job to Ben at 30', () => {
    expect(JOB_OFFER_WINDOW_MINUTES).toBe(20);
    expect(JOB_NO_OFFER_ALERT_MINUTES).toBe(10);
    expect(JOB_BEN_OWNS_MINUTES).toBe(30);
  });
});

describe('offerIsNews', () => {
  const handy = { handyPricePence: 20_000, soonestInstantDay: '2026-11-26' };

  it('tells a customer with no instant price of any named offer, the dearest and latest too', () => {
    expect(offerIsNews({ ...handy, instant: false, pricePence: 22_000, day: '2026-12-04' })).toBe(true);
  });

  it("tells a customer with an instant price of an offer cheaper than Handy's price", () => {
    expect(offerIsNews({ ...handy, instant: true, pricePence: 19_000, day: '2026-12-04' })).toBe(true);
  });

  it("tells a customer with an instant price of an offer sooner than Handy's price's soonest day", () => {
    expect(offerIsNews({ ...handy, instant: true, pricePence: 21_000, day: '2026-11-25' })).toBe(true);
  });

  it('says nothing of an offer neither cheaper nor sooner, even at the same price on the same day', () => {
    expect(offerIsNews({ ...handy, instant: true, pricePence: 21_000, day: '2026-11-28' })).toBe(false);
    expect(offerIsNews({ ...handy, instant: true, pricePence: 20_000, day: '2026-11-26' })).toBe(false);
  });

  it("tells of any day when Handy's price can be booked for none", () => {
    expect(
      offerIsNews({
        ...handy,
        instant: true,
        soonestInstantDay: null,
        pricePence: 21_000,
        day: '2026-12-04',
      }),
    ).toBe(true);
  });
});
