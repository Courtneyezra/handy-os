/**
 * The pages the public website publishes, as identities: the one list the website's own routes and the
 * growth skill's attribution both read (HAO-1300). A visitor's first page or a campaign counts as a page
 * of the business only if it is one of these exactly; the website's tests hold this list equal to the
 * content it builds its pages from, so a page added there must be added here.
 *
 * Pure data: no text a visitor can type is ever part of it.
 */

/** Every service page slug the website writes. */
export const WEBSITE_SERVICE_SLUGS: readonly string[] = [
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

/** The services whose page is published (indexable) in each launched city. */
export const WEBSITE_PUBLISHED_SERVICES: Readonly<Record<string, readonly string[]>> = {
  nottingham: WEBSITE_SERVICE_SLUGS,
  derby: ['handyman', 'painter-decorator', 'gutter-cleaning', 'fencing', 'plasterer', 'landscaping'],
};

/** The suburb pages under each launched city's service pages. */
export const WEBSITE_SUBURB_SLUGS: Readonly<Record<string, readonly string[]>> = {
  nottingham: [
    'beeston',
    'west-bridgford',
    'arnold',
    'carlton',
    'bulwell',
    'hucknall',
    'wollaton',
    'sherwood',
    'mapperley',
    'clifton',
    'bilborough',
    'gedling',
    'ruddington',
    'stapleford',
    'netherfield',
    'bramcote',
    'lenton',
    'radcliffe-on-trent',
  ],
  derby: [
    'mickleover',
    'littleover',
    'allestree',
    'chaddesden',
    'spondon',
    'alvaston',
    'oakwood',
    'sinfin',
    'chellaston',
    'darley-abbey',
    'normanton',
    'mackworth',
    'breadsall',
    'borrowash',
    'duffield',
    'findern',
    'melbourne',
    'ockbrook',
  ],
};

/** The single-page audiences the website publishes at the top level. */
export const WEBSITE_TOP_PAGES: readonly string[] = ['landlords', 'businesses', 'cleaning', 'tree-surgeon'];

/** The towns that have a page under `/tree-surgeon`. */
export const WEBSITE_TREE_TOWN_SLUGS: readonly string[] = [
  'west-bridgford',
  'beeston',
  'arnold',
  'carlton',
  'hucknall',
  'mapperley',
  'wollaton',
  'clifton',
  'stapleford',
  'bingham',
  'radcliffe-on-trent',
  'ruddington',
  'mansfield',
  'derby',
  'long-eaton',
  'ilkeston',
];

/**
 * A visitor's first page, as the identity the website publishes it under: `home`, a top-level page,
 * `tree-surgeon/<town>`, `<city>`, `<city>/<service>` or `<city>/<service>/<suburb>`. Anything else is
 * null, so a word the visitor typed, or a page that is not published, is never carried.
 */
export function websitePageKey(path: string | null): string | null {
  if (path === '/') return 'home';
  const parts = (path ?? '').split('/').filter(Boolean);
  const [first, second, third, ...rest] = parts;
  if (first === undefined || rest.length) return null;
  if (WEBSITE_TOP_PAGES.includes(first)) {
    if (second === undefined) return first;
    return first === 'tree-surgeon' && third === undefined && WEBSITE_TREE_TOWN_SLUGS.includes(second)
      ? `${first}/${second}`
      : null;
  }
  if (!Object.hasOwn(WEBSITE_PUBLISHED_SERVICES, first)) return null;
  const services = WEBSITE_PUBLISHED_SERVICES[first]!;
  if (second === undefined) return first;
  if (!services.includes(second)) return null;
  if (third === undefined) return `${first}/${second}`;
  return WEBSITE_SUBURB_SLUGS[first]!.includes(third) ? `${first}/${second}/${third}` : null;
}

/** A campaign the website's links carry: `<service>-<city>` for a published pair, or `<city>`. */
export function websiteCampaignKey(campaign: string | null): string | null {
  if (!campaign) return null;
  for (const [city, services] of Object.entries(WEBSITE_PUBLISHED_SERVICES)) {
    if (campaign === city) return campaign;
    if (campaign.endsWith(`-${city}`) && services.includes(campaign.slice(0, -city.length - 1)))
      return campaign;
  }
  return null;
}
