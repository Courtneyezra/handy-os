/** Why a handyman lost to the customer's pick, in a word (customer picks, 21 Nov 2026). */
import { describe, expect, it } from 'vitest';
import { whyNotPicked } from './picks';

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
