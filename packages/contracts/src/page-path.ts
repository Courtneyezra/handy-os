/**
 * Where a page record is served, shared by the draft checks, the approval and the renderer so that a page
 * is refused before it is called live when no page could be drawn at its address.
 */
import type { PageDraftFields } from './growth-drafts';

/**
 * The address segment of a trade whose code page uses another word than the trade's name, so a record
 * for that trade lands on the code page's path and replaces it. A trade not listed is its own name with
 * hyphens.
 */
export const PAGE_TRADE_SLUGS: Readonly<Record<string, string>> = {
  painting: 'painter-decorator',
  guttering: 'gutter-cleaning',
  plastering: 'plasterer',
  carpentry: 'carpenter',
  tiling: 'tiler',
  garden_maintenance: 'landscaping',
  pressure_washing: 'pressure-washing',
};

const slugOf = (name: string): string =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

export const pageTradeSlug = (trade: string): string => PAGE_TRADE_SLUGS[trade] ?? slugOf(trade);

/** The address a record is served at: `/nottingham/gutter-cleaning` or `/nottingham/gutter-cleaning/beeston`. */
export function pageRecordPath(fields: Pick<PageDraftFields, 'city' | 'trade' | 'suburb'>): string {
  const parts = [slugOf(fields.city), pageTradeSlug(fields.trade)];
  if (fields.suburb !== null) parts.push(slugOf(fields.suburb));
  return `/${parts.join('/')}`;
}

/** Whether a page test can place a visitor on this path: the service test covers a trade in a city. */
export const pageRecordTestable = (fields: Pick<PageDraftFields, 'pageKind'>): boolean =>
  fields.pageKind === 'trade_city';

/** The cities the website draws pages for, by address segment; a test in the website holds this to its own list. */
export const PAGE_CITY_SLUGS: readonly string[] = ['nottingham', 'derby'];

/** The address of a page record: a city, a trade and, for a suburb, a place, each a plain segment. */
export const PAGE_RECORD_PATH = /^\/[a-z0-9-]+\/[a-z0-9-]+(?:\/[a-z0-9-]+)?$/;

/** Why no page can be drawn for these fields, or null when one can. */
export function pageTargetProblem(fields: Pick<PageDraftFields, 'city' | 'trade' | 'suburb'>): string | null {
  if (!PAGE_CITY_SLUGS.includes(slugOf(fields.city)))
    return `${fields.city} is not a city the website has pages for`;
  if (!PAGE_RECORD_PATH.test(pageRecordPath(fields)))
    return 'the page would have no valid address; use plain letters and numbers in the trade and place';
  return null;
}

/**
 * The services the website has a page for in each city, in the order its link meshes list them; a test in the
 * website holds this to its own list.
 */
export const PAGE_SERVICE_SLUGS: readonly string[] = [
  'handyman',
  'painter-decorator',
  'gutter-cleaning',
  'fencing',
  'plasterer',
  'kitchen-fitting',
  'carpenter',
  'tiler',
  'bathroom-fitting',
  'landscaping',
  'pressure-washing',
  'decking',
  'fitted-wardrobes',
  'flooring',
  'artificial-grass',
  'garage-door',
  'roof-cleaning',
  'loft-boarding',
];

/** How many other services the page of a trade in a suburb links to. */
export const PAGE_SUBURB_LINKS = 12;

/**
 * The pages a record's body links to, as the website draws them: the city's page and the pages of the other
 * services there (a suburb page links the same ones, as the suburb may have no page of its own to link).
 * Empty where no page can be drawn. A test in the website holds this to the links of the drawn page and to the pages the build writes.
 */
export function pageBodyLinks(fields: Pick<PageDraftFields, 'city' | 'trade' | 'suburb'>): string[] {
  if (pageTargetProblem(fields)) return [];
  const city = slugOf(fields.city);
  const own = pageTradeSlug(fields.trade);
  const others = PAGE_SERVICE_SLUGS.filter((slug) => slug !== own);
  if (fields.suburb === null) return [`/${city}`, ...others.map((slug) => `/${city}/${slug}`)];
  // The city's service pages: built for every suburb, listed in the website's content or not.
  return [`/${city}`, ...others.slice(0, PAGE_SUBURB_LINKS).map((slug) => `/${city}/${slug}`)];
}
