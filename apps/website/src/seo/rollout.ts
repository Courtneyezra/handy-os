/**
 * Which programmatic pages are indexable. Publishing another trade page is a change to this list;
 * a service page outside it is still written, as noindex,follow, and stays out of the sitemap,
 * llms.txt and the home page's link block.
 */
import { SEO_CITIES } from './contract';
import { WEBSITE_PUBLISHED_SERVICES as PUBLISHED } from '@handy-os/contracts';

export const ROLLOUT = {
  /**
   * Suburb pages are near-duplicates of their parent service page, so they ship noindex,follow:
   * crawled for link equity, never indexed. Flip only once they carry unique local content.
   */
  T3_INDEXABLE: false,
  /**
   * The tree surgeon pages (/tree-surgeon and a page for each town) are written either way. While this is
   * false they are noindex,follow and stay out of the sitemap, llms.txt, the home page's Services block and the
   * Nottingham landing page's service list. On since
   * the desk holds tree enquiries for Ben's hand price; the team and insurance claims stay empty in
   * TREE_CLAIMS until their papers are in hand.
   */
  TREE_PUBLISHED: true,
} as const;

export const PUBLISHED_TRADES: Map<string, Set<string>> = new Map(
  SEO_CITIES.filter((c) => c.slug in PUBLISHED).map((c) => [c.slug, new Set(PUBLISHED[c.slug])]),
);

export function isTradePublished(city: string, trade: string): boolean {
  return PUBLISHED_TRADES.get(city)?.has(trade) ?? false;
}
