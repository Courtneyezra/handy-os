/**
 * The words of the price-first version of a tested page (`WEBSITE_PAGE_VERSIONS`). A version changes the
 * opening of a page and nothing else: the price, the form, the trust points and every link stay as the
 * standard page has them. Each line follows the public landing page's plain, warm voice, promises only
 * what the pages already promise (a fixed quote, nothing to pay until it is agreed) and never mentions
 * AI. A number is never typed here.
 */
export const PRICE_FIRST = {
  home: {
    h1: (cities: string) => `Know your price before you book: local handyman in ${cities}`,
    lede: 'Tell us the job and we send you a fixed quote. You pay nothing until you agree it.',
  },
  city: {
    tagline: 'A fixed price before you book',
    lede: (city: string) =>
      `Your local ${city} handyman: tell us the job and get a fixed quote, nothing to pay until you agree it`,
  },
  service: {
    h1: (service: string, place: string) => `${service} in ${place}: a fixed price before you book`,
  },
} as const;
