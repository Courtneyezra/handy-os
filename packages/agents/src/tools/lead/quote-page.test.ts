import { describe, expect, it } from 'vitest';
import { quotePageSentences } from './quote-page';
import type { QuotePageFacts } from './types';

const page = (over: Partial<QuotePageFacts> = {}): QuotePageFacts => ({
  kind: 'instant',
  windowDays: 7,
  firstDay: '2026-10-08',
  dateOptions: [],
  checkFirst: false,
  payInFullPercent: 3,
  guaranteeMonths: 12,
  ...over,
});

// The founder, 26 Nov 2026: the desk talked of Flex and Relax dates on an instant page, and could not
// say the page's guarantee. What the Fixed-price guarantee line is for is never the page's to say
// (ruling 140, held by the founder the same day): only an approved knowledge-base entry says it.
describe("what the customer's quote page shows, as the desk may say it", () => {
  it("names Handy AI's window and no Flex or Relax on the instant page", () => {
    const said = quotePageSentences(page());
    expect(said.dates).toBe(
      "Book it on your link and it's done within 7 days, and we confirm the day with you.",
    );
    expect(Object.values(said).join(' ')).not.toMatch(/flex|relax|pick any/i);
    expect(said.payInFull).toBe('Paying in full on your link takes 3% off.');
  });

  // The instant page promises seven days only while its first day is inside them; otherwise it names
  // that day ("Book now, earliest start Wed 14 Oct"), and with none says there are no dates online
  // (30 Nov 2026). The desk says what the page says.
  it("names the instant page's first day where it is past the week, and no day where it has none", () => {
    const later = quotePageSentences(page({ windowDays: null, firstDay: '2026-10-14' })).dates;
    expect(later).toBe(
      'Book it on your link: the earliest start is Wed 14 Oct, and we confirm the day with you.',
    );
    const none = quotePageSentences(page({ windowDays: null, firstDay: null })).dates;
    expect(none).toBe('Your link has no dates to show online just now, so we will find you one here.');
    expect(`${later} ${none}`).not.toMatch(/within 7 days/);
  });

  it('names the Flex and Relax dates only where the full page offers them', () => {
    expect(quotePageSentences(page({ kind: 'full', windowDays: null, firstDay: null })).dates).toBe(
      'On your link you pick your day from the dates showing.',
    );
    expect(
      quotePageSentences(
        page({ kind: 'full', windowDays: null, firstDay: null, dateOptions: ['pick_a_day', 'flex'] }),
      ).dates,
    ).toBe("On your link you pick your day, and Flex (a few days when we're nearby) comes in cheaper.");
  });

  // Ruling 284 asks for confirmed room before Priority is offered: the page offering it is that room.
  it('names Priority only where the instant page offers it and has a day to show', () => {
    const offered = { dateOptions: ['priority'] as QuotePageFacts['dateOptions'] };
    expect(quotePageSentences(page(offered)).priority).toBe(
      'Your link also has Priority: done within 48 hours with no day to pick, at the higher price shown there.',
    );
    expect(quotePageSentences(page()).priority).toBeUndefined();
    expect(
      quotePageSentences(page({ ...offered, windowDays: null, firstDay: null })).priority,
    ).toBeUndefined();
    // The full page names Priority among its own dates, not as a faster Handy's price.
    expect(quotePageSentences(page({ ...offered, kind: 'full' })).priority).toBeUndefined();
  });

  it("says the page's 12-month guarantee in its own words", () => {
    expect(quotePageSentences(page()).guarantee).toMatch(
      /12-month guarantee: if the work is not right, tell us and we will put it right at no charge within 12 months of the job\.$/,
    );
  });

  it('never says what the Fixed-price guarantee line is for (ruling 140)', () => {
    const said = quotePageSentences(page({ checkFirst: true }));
    expect('cover' in said).toBe(false);
    expect(Object.values(said).join(' ')).not.toMatch(/Fixed-price guarantee line/);
    expect(said.fixedPrice).toBe('Your price is confirmed after a photo check, and fixed once confirmed.');
  });

  it('offers no saving on the guide page, or where paying in full takes nothing off', () => {
    expect(
      quotePageSentences(page({ kind: 'guide', windowDays: null, firstDay: null })).payInFull,
    ).toBeUndefined();
    expect(quotePageSentences(page({ payInFullPercent: null })).payInFull).toBeUndefined();
  });
});
