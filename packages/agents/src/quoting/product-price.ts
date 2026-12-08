/**
 * The price of a named product, found by a web search for a part the quote agent allows for (the
 * captain, HAO-713: "today's lowest UK shop price, in stock", costed as the shop shows it, VAT
 * included, because Handy is not VAT registered and reclaims none).
 *
 * The search model answers one fixed line (`SEARCH_PRICE_SYSTEM`) and code reads it. A price is used
 * only when the line is well formed, within the allowance ceiling, and its page is on a host the
 * search cited: a shop the model made up never sets a cost. Whatever fails falls back to the model's
 * own estimate for the part, which is the draft as it stood before this search.
 */
import { cleanProductQuery, productQueryWords } from '../models/search-query';
import { SEARCH_MODEL, type ModelClient } from '../models/clients';
import { namedProductsIn } from '../turn/product-pages';

/** Part names one draft searches the price of. Its own budget: the turn's two searches (`WEB_SEARCHES_PER_TURN`) are for fitting facts. */
export const PRICE_SEARCHES_PER_DRAFT = 2;

export interface FoundPrice {
  /** What one costs as the shop shows it, VAT included, in whole pence. */
  pence: number;
  shop: string;
  url: string;
}

const RE_ANSWER =
  /PRICE:\s*£\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)\s*\|\s*SHOP:\s*([^|\n]+?)\s*\|\s*URL:\s*(https:\/\/[^\s|)>\]]+)/i;

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return null;
  }
};

/** The price a search answered, or null when its line is malformed, too dear for an allowance or cites no page it read. */
export function readPriceAnswer(
  answer: string | null,
  sources: readonly { url: string }[],
  ceilingPence: number,
): FoundPrice | null {
  const m = answer ? RE_ANSWER.exec(answer) : null;
  if (!m) return null;
  const pence = Math.round(Number(m[1]!.replace(/,/g, '')) * 100);
  if (!Number.isFinite(pence) || pence <= 0 || pence > ceilingPence) return null;
  const url = m[3]!.replace(/[.,;]+$/, '');
  const host = hostOf(url);
  if (!host || !sources.some((s) => hostOf(s.url) === host)) return null;
  // The shop's name goes on the desk's card: plain words only, whatever the page called itself.
  const shop = m[2]!
    .replace(/[^\p{L}\p{N} .&'-]/gu, '')
    .trim()
    .slice(0, 60);
  return shop ? { pence, shop, url } : null;
}

/**
 * The query that prices a named part, or null when it may not be searched. Every word of the product
 * the name reads as (its brand and model) must survive the privacy vocabulary into the query:
 * otherwise a search for "Eufy video doorbell" would price any video doorbell, so the estimate stands.
 */
export function priceQueryFor(name: string): string | null {
  const named = namedProductsIn(name)[0];
  if (!named) return null;
  const words = productQueryWords(name);
  const kept = new Set(words.toLowerCase().split(' '));
  if (
    !named
      .toLowerCase()
      .split(' ')
      .every((w) => kept.has(w))
  )
    return null;
  const query = `${words} price uk in stock lowest`;
  return words.split(' ').filter(Boolean).length >= 2 && cleanProductQuery(query) ? query : null;
}

/** The search for one named part's price; null when it may not be searched, failed or found none. */
export async function findProductPrice(
  client: ModelClient,
  name: string,
  ceilingPence: number,
): Promise<FoundPrice | null> {
  const query = client.search ? priceQueryFor(name) : null;
  if (!query) return null;
  const found = await client.search!({
    role: 'lead',
    model: SEARCH_MODEL,
    query,
    maxSearches: 1,
    purpose: 'price',
  }).catch(() => null);
  return found && !found.error ? readPriceAnswer(found.answer, found.sources, ceilingPence) : null;
}

const PRICE_SOURCE_MARK = 'the lowest in-stock UK price a web search found today';

const poundsOf = (pence: number): string => `£${(pence / 100).toFixed(2)}`;

/** What Ben's card says of a price found online: the source, which the customer never sees. */
export const priceSourceNote = (name: string, price: FoundPrice): string =>
  `${name} is costed at ${poundsOf(price.pence)}, VAT included, ${PRICE_SOURCE_MARK}: ${price.shop}, ${price.url}. Confirm the real part and its price.`;

/** A stored open question that is a price source note: kept off the quote model's prompt, which is shown no money. */
export const isPriceSourceNote = (question: string): boolean => question.includes(PRICE_SOURCE_MARK);
