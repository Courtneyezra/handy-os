/**
 * Which programmatic pages are indexable. Publishing another trade page is a change to this list
 * (it was a switch in the old app's admin): a service page outside it is still written, as
 * noindex,follow, and stays out of the sitemap, llms.txt and the home page's link block.
 */
import { SEO_CITIES, SEO_SERVICES } from './contract';

const ALL_CORE = SEO_SERVICES.filter((s) => s.deliverability === 'core').map((s) => s.slug);

/** The trades whose page is published for each launched city: what today's sitemap lists. */
const PUBLISHED: Record<string, readonly string[]> = {
  nottingham: ALL_CORE,
  derby: ['handyman', 'painter-decorator', 'gutter-cleaning', 'fencing', 'plasterer', 'landscaping'],
};

export const ROLLOUT = {
  /**
   * Suburb pages are near-duplicates of their parent service page, so they ship noindex,follow:
   * crawled for link equity, never indexed. Flip only once they carry unique local content.
   */
  T3_INDEXABLE: false,
} as const;

export const PUBLISHED_TRADES: Map<string, Set<string>> = new Map(
  SEO_CITIES.filter((c) => c.slug in PUBLISHED).map((c) => [c.slug, new Set(PUBLISHED[c.slug])]),
);

export function isTradePublished(city: string, trade: string): boolean {
  return PUBLISHED_TRADES.get(city)?.has(trade) ?? false;
}

export function isCityLaunched(city: string): boolean {
  return (PUBLISHED_TRADES.get(city)?.size ?? 0) > 0;
}
