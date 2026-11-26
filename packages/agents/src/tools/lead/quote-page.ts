/**
 * What the customer's own quote page shows, as the sentences `read_quote` hands the lead (the founder,
 * 26 Nov 2026). The desk had said things the page does not show (Flex and Relax dates on an instant
 * page, "pick any free day"), and could not say what the page does show (its 12-month guarantee, the
 * pay-in-full saving, what the Fixed-price guarantee line is for). Each sentence here is written in
 * code from the page's own facts and, where the page has words, in the page's words
 * (apps/web/src/quote/Protection.tsx, express/ExpressPage.tsx, picks/ChooseHandyman.tsx,
 * picks/PicksBooked.tsx), so page and desk say the same thing. The reply guard lets each through
 * verbatim, figures and all, as it does the payment sentence; the model never words them itself.
 *
 * Pure: the page's facts in, the sentences out.
 */
import type { QuotePageFacts } from './types';

/** The sentences a reply may say of the page, by what each is about. */
export interface QuotePageSentences {
  /** How the day is settled on this page: the instant window, the page's own dates and options, or the guide. */
  dates: string;
  /** The page's guarantee, in its own words. */
  guarantee: string;
  /** What the page says of the price being fixed. */
  fixedPrice: string;
  /** What paying in full takes off, where the page offers it. */
  payInFull?: string;
  /** What the Fixed-price guarantee line is for and what happens once booked, where the quote carries it. */
  cover?: string;
}

const datesOf = (page: QuotePageFacts): string => {
  if (page.kind === 'instant')
    return `Book it on your link and it's done within ${page.windowDays ?? 7} days, and we confirm the day with you.`;
  if (page.kind === 'guide')
    return "Your link shows Handy's guide for this job, and our handymen's own prices to pick from as they come in.";
  const cheaper = [
    ...(page.dateOptions.includes('flex') ? ["Flex (a few days when we're nearby)"] : []),
    ...(page.dateOptions.includes('relax') ? ['Relax (we pick the day and tell you ahead)'] : []),
  ];
  if (!cheaper.length) return 'On your link you pick your day from the dates showing.';
  return `On your link you pick your day, and ${cheaper.join(' and ')} ${cheaper.length > 1 ? 'come' : 'comes'} in cheaper.`;
};

/**
 * The page's sentences. `cover`: the quote carries a Fixed-price guarantee line the customer still
 * pays (none left out), so its two prices show.
 */
export function quotePageSentences(page: QuotePageFacts, opts: { cover: boolean }): QuotePageSentences {
  const months = page.guaranteeMonths;
  return {
    dates: datesOf(page),
    // Protection.tsx: "If the work is not right, tell us and we will review it and put it right at no
    // charge within 12 months of the job."
    guarantee: `Your quote comes with our ${months}-month guarantee: if the work is not right, tell us and we will put it right at no charge within ${months} months of the job.`,
    // ExpressPage.tsx and Protection.tsx: "Fixed price, agreed before we start", "If extra work is
    // needed, you accept a revised quote before it starts"; on an unsure scope "Fixed once checked".
    fixedPrice:
      page.kind === 'instant' && page.checkFirst
        ? 'Your price is confirmed after a photo check, and fixed once confirmed.'
        : "It's a fixed price, agreed before we start. If extra work is needed, you accept a revised quote before it starts.",
    ...(page.payInFullPercent && page.kind !== 'guide'
      ? { payInFull: `Paying in full on your link takes ${page.payInFullPercent}% off.` }
      : {}),
    ...(opts.cover
      ? {
          // PicksBooked.tsx: "We check your photos", "Then we confirm your price and your handyman"; in
          // the business's "we" (ruling 269), never "your handyman", who is named only once he accepts.
          cover:
            "We add the Fixed-price guarantee line when we can't be sure of everything a job involves from what you've sent us. Once you've booked, we check your photos, then confirm your price and who's coming.",
        }
      : {}),
  };
}

/** Every sentence of them, as the reply guard lets them through. */
export const pageSentenceList = (sentences: QuotePageSentences): string[] =>
  Object.values(sentences).filter((s): s is string => typeof s === 'string');
