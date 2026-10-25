/**
 * A product link a customer sent, read for its facts (`turn/product-pages.ts`): fetched under the
 * fetcher's rules (`fetch.ts`) and read by the extractor (`page.ts`). The production reader is
 * `readProductLink`; a test, the eval binding or the conversation runner hands in its own fetch so
 * nothing reaches the network.
 */
import { fetchPublicPage, type FetchDeps, type PageFetch } from './fetch';
import { extractProductPage, type ProductPage } from './page';

export { isPublicAddress } from './address';
export { fetchPublicPage, linkRefusal, MAX_REDIRECTS, FETCH_TIMEOUT_MS, MAX_PAGE_BYTES } from './fetch';
export type { FetchDeps, PageFetch } from './fetch';
export { extractProductPage, readableText, PAGE_TEXT_BUDGET } from './page';
export type { ProductPage } from './page';

export type ProductLinkRead = { ok: true; page: ProductPage } | { ok: false; reason: string };

/** Reads one link: what the lead agent's `readProductLink` port is. */
export type ProductLinkReader = (url: string) => Promise<ProductLinkRead>;

/** The reader over a fetch: the safe fetcher by default, or one handed in. */
export function productLinkReader(
  fetchPage: (url: string) => Promise<PageFetch> = (url) => fetchPublicPage(url),
): ProductLinkReader {
  return async (url) => {
    const fetched = await fetchPage(url).catch((error: unknown): PageFetch => ({
      ok: false,
      reason: `the page could not be read: ${String(error)}`,
    }));
    if (!fetched.ok) return fetched;
    return { ok: true, page: extractProductPage(fetched.body, fetched.url) };
  };
}

/** The production reader: the safe fetcher with its default limits. */
export function readProductLink(url: string, deps: FetchDeps = {}): Promise<ProductLinkRead> {
  return productLinkReader((u) => fetchPublicPage(u, deps))(url);
}
