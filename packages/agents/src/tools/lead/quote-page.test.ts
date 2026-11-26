import { describe, expect, it } from 'vitest';
import { quotePageSentences } from './quote-page';
import type { QuotePageFacts } from './types';

const page = (over: Partial<QuotePageFacts> = {}): QuotePageFacts => ({
  kind: 'instant',
  windowDays: 7,
  dateOptions: [],
  checkFirst: false,
  payInFullPercent: 3,
  guaranteeMonths: 12,
  ...over,
});

// The founder, 26 Nov 2026: the desk talked of Flex and Relax dates on an instant page, and could not
// say the page's guarantee or what the Fixed-price guarantee line is for.
describe("what the customer's quote page shows, as the desk may say it", () => {
  it("names Handy AI's window and no Flex or Relax on the instant page", () => {
    const said = quotePageSentences(page(), { cover: false });
    expect(said.dates).toBe(
      "Book it on your link and it's done within 7 days, and we confirm the day with you.",
    );
    expect(Object.values(said).join(' ')).not.toMatch(/flex|relax|pick any/i);
    expect(said.payInFull).toBe('Paying in full on your link takes 3% off.');
  });

  it('names the Flex and Relax dates only where the full page offers them', () => {
    expect(quotePageSentences(page({ kind: 'full', windowDays: null }), { cover: false }).dates).toBe(
      'On your link you pick your day from the dates showing.',
    );
    expect(
      quotePageSentences(page({ kind: 'full', windowDays: null, dateOptions: ['pick_a_day', 'flex'] }), {
        cover: false,
      }).dates,
    ).toBe("On your link you pick your day, and Flex (a few days when we're nearby) comes in cheaper.");
  });

  it("says the page's 12-month guarantee in its own words", () => {
    expect(quotePageSentences(page(), { cover: false }).guarantee).toMatch(
      /12-month guarantee: if the work is not right, tell us and we will put it right at no charge within 12 months of the job\.$/,
    );
  });

  it('says what the Fixed-price guarantee line is for only where the quote carries it', () => {
    expect(quotePageSentences(page({ checkFirst: true }), { cover: false }).cover).toBeUndefined();
    const said = quotePageSentences(page({ checkFirst: true }), { cover: true });
    expect(said.cover).toMatch(/^We add the Fixed-price guarantee line when we can't be sure/);
    expect(said.fixedPrice).toBe('Your price is confirmed after a photo check, and fixed once confirmed.');
    expect(said.cover).not.toMatch(/\byour handyman\b/i);
  });

  it('offers no saving on the guide page, or where paying in full takes nothing off', () => {
    expect(
      quotePageSentences(page({ kind: 'guide', windowDays: null }), { cover: false }).payInFull,
    ).toBeUndefined();
    expect(quotePageSentences(page({ payInFullPercent: null }), { cover: false }).payInFull).toBeUndefined();
  });
});
