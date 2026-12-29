/**
 * The public page catalogue: the one list of pages the site tells crawlers about, read by the
 * sitemap (render.ts renderSitemapXml), llms.txt and llms-full.txt (llms.ts) and the home page's
 * link block. Because they all read it, a link in llms.txt is by construction a page in the
 * sitemap, and publishing a trade in rollout.ts reaches all of them at once.
 *
 * Pure: the caller passes the published-trades map (rollout.ts).
 */
import { BRAND_FACTS, landingTitle, type BrandCitySlug } from '../facts';
import { content } from './content';
import { SEO_BRAND, type SeoCity, type SeoServiceContent } from './contract';
import { TREE_DESCRIPTION, TREE_PATH, TREE_TOWNS } from '../content/tree-work';
import { ROLLOUT } from './rollout';

export function absUrl(path: string): string {
  return `${SEO_BRAND.url.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

/**
 * The city page's own title: the landing title for a served city, and a plain name otherwise.
 */
export function cityPageTitle(city: SeoCity): string {
  return city.slug in BRAND_FACTS.cities
    ? landingTitle(city.slug as BrandCitySlug)
    : `Handyman in ${city.name}`;
}

/** A landing page written for one audience rather than one trade. */
export interface AudiencePage {
  path: string;
  title: string;
  /** One line, for llms.txt. */
  summary: string;
  /** A few sentences, for llms-full.txt. Written from the page's own copy. */
  body: string;
}

/**
 * The standard marketing landing pages. Listed in the sitemap so
 * Google discovers them; the SEO city/service pages are additive to these.
 * The homepage is '' and is emitted first; /nottingham and /derby are city hubs, emitted with
 * their city below, so they are not repeated here.
 */
export const AUDIENCE_PAGES: readonly AudiencePage[] = [
  {
    path: 'landlords',
    title: 'Landlords',
    summary:
      'A monthly plan for landlords at £30 a home, with two planned visits a year; letting agents and block managers send work orders. No gas work.',
    get body() {
      return (
        BRAND_FACTS.name +
        ' looks after let homes. On the landlord plan, at £30 a month for each home with VAT included (£5 more for each let room after the first in a house let room by room), tenants ' +
        'report repairs to us, the landlord sees each price before the work, each home gets two planned visits a ' +
        'year with up to one hour of small fixes each, and there is a record of the home. The fee does not pay ' +
        'for repairs and is not insurance. The plan lasts at least 12 months, with 14 days to cancel for a full ' +
        'refund of the fees. The first 50 homes to join have their first month free. Letting agents and block managers send a work order: we contact the tenant, book the ' +
        'slot, and send photos and the invoice. We do no gas work.'
      );
    },
  },
  {
    path: 'businesses',
    title: 'Businesses and commercial premises',
    summary:
      'Commercial handyman work for offices, shops and staff facilities: video quote, evening and weekend work to avoid disruption, invoiced on 30-day terms.',
    get body() {
      return (
        BRAND_FACTS.name +
        ' keeps offices, shops and other commercial premises in good order. Send a video of the ' +
        'issue for a fast price; we can work evenings and weekends to avoid disruption; and we invoice after the ' +
        'job on 30-day terms. Typical work includes office repairs (desks, chairs, shelving), lighting fixes and ' +
        'bulb replacement, retail fittings such as shelving and display repair, and staff-facility repairs in ' +
        'kitchens and toilets. No hidden charges; fully insured and DBS-checked.'
      );
    },
  },
  {
    path: 'cleaning',
    title: 'Cleaning',
    summary:
      'Residential, commercial and specialist cleaning across Nottingham and Derby: insured, vetted and guaranteed.',
    get body() {
      return (
        BRAND_FACTS.name +
        ' offers residential, commercial and specialist cleaning across Nottingham and Derby. ' +
        'Residential: end-of-tenancy cleans, deep cleans, regular domestic cleans and spring cleans. Commercial: ' +
        'office cleaning, retail space, post-construction cleans and communal areas. Specialist: oven, carpet and ' +
        'window cleaning and pressure washing. Text or call, we quote, we clean. Cleaners are vetted and ' +
        'DBS-checked, the company carries public-liability insurance, booking is same-week, teams are consistent ' +
        'and satisfaction is guaranteed.'
      );
    },
  },
];

/** The tree surgeon landing page, listed only while the publish switch in rollout.ts is on. */
const TREE_AUDIENCE_PAGE: AudiencePage = {
  path: TREE_PATH,
  title: 'Tree surgeon',
  summary: TREE_DESCRIPTION,
  get body() {
    return `${BRAND_FACTS.name} takes enquiries for tree removal, stump grinding, pruning, crown reduction and hedge cutting across Nottingham and nearby towns. Send a photo of the tree on WhatsApp: we check whether it has a tree protection order or stands in a conservation area, then send one fixed price that includes taking everything away.`;
  },
};

/** The audience pages that are public now: the tree page joins them once it is published. */
export function audiencePages(): readonly AudiencePage[] {
  return ROLLOUT.TREE_PUBLISHED ? [...AUDIENCE_PAGES, TREE_AUDIENCE_PAGE] : AUDIENCE_PAGES;
}

/** The tree town pages that are public now, none while the tree pages are hidden. */
export function treeTownPaths(): string[] {
  return ROLLOUT.TREE_PUBLISHED ? TREE_TOWNS.map((t) => `${TREE_PATH}/${t.slug}`) : [];
}

/** One published service page for one city (a T2 page, /:city/:service). */
export interface ServicePage {
  city: SeoCity;
  service: SeoServiceContent;
  path: string;
}

/** A launched city and the service pages published for it, in the content module's order. */
export interface CityPages {
  city: SeoCity;
  /** The city hub, /:city. */
  hubPath: string;
  services: ServicePage[];
}

/**
 * Cities and the service pages published for each. A city is launched when it has at least one
 * published trade; an unlaunched (expansion) city is left out entirely. An undefined map means
 * "everything core" (the dev / unseeded fallback rollout.ts also uses).
 */
export function launchedCityPages(publishedByCity?: Map<string, Set<string>>): CityPages[] {
  const coreServices = content.listServices();
  const allow = (citySlug: string, serviceSlug: string): boolean =>
    !publishedByCity || (publishedByCity.get(citySlug)?.has(serviceSlug) ?? false);
  const launched = (citySlug: string): boolean =>
    !publishedByCity || (publishedByCity.get(citySlug)?.size ?? 0) > 0;

  const out: CityPages[] = [];
  for (const city of content.listCities()) {
    if (!launched(city.slug)) continue;
    out.push({
      city,
      hubPath: city.slug,
      services: coreServices
        .filter((s) => allow(city.slug, s.slug))
        .map((service) => ({ city, service, path: `${city.slug}/${service.slug}` })),
    });
  }
  return out;
}

/**
 * A published page record as the catalogue reads it: the page's address, its words as a service page's
 * content, and the place it is for. A record on an address the catalogue lists takes that entry's place in
 * the sitemap, llms.txt and llms-full.txt; one on any other address is added after them.
 */
export interface PageOverlayEntry {
  path: string;
  city: SeoCity;
  /** The suburb's name, or the city's. */
  place: string;
  service: SeoServiceContent;
  sections: { heading: string; body: string }[];
}

/** Published records by address, resolved once for the three crawler files. */
export type PageOverlay = Map<string, PageOverlayEntry>;

/**
 * Every indexable page path, in sitemap order: homepage, audience pages, then each launched city's
 * hub followed by its published service pages (and, only when asked, their suburb pages).
 */
export function sitePagePaths(
  publishedByCity?: Map<string, Set<string>>,
  opts?: { includeSuburbs?: boolean },
  overlay?: PageOverlay,
): string[] {
  const paths: string[] = [''];
  for (const p of audiencePages()) paths.push(p.path);
  paths.push(...treeTownPaths());
  for (const cp of launchedCityPages(publishedByCity)) {
    paths.push(cp.hubPath);
    const suburbs = opts?.includeSuburbs ? content.getSuburbs(cp.city.slug) : [];
    for (const sp of cp.services) {
      paths.push(sp.path);
      for (const sub of suburbs) paths.push(`${sp.path}/${sub.slug}`);
    }
  }
  for (const path of overlay?.keys() ?? []) if (!paths.includes(path)) paths.push(path);
  return paths;
}
