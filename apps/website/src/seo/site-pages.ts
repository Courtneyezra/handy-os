/**
 * The public page catalogue — ONE list of the pages the site tells crawlers about, read by
 * /sitemap.xml (render.ts renderSitemapXml), /llms.txt and /llms-full.txt (llms.ts) and the
 * crawlable homepage's link block (homepage.ts). Because they all read this list, a link in
 * llms.txt is by construction a page in the sitemap, and a trade published in /admin/seo reaches
 * all four at once.
 *
 * Pure: the caller passes the published-trades map (server/seo/rollout.ts) it already has.
 */
import { BRAND_FACTS, landingTitle, type BrandCitySlug } from '../facts';
import { content } from './content';
import { SEO_BRAND, type SeoCity, type SeoServiceContent } from './contract';

export function absUrl(path: string): string {
  return `${SEO_BRAND.url.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

/**
 * The city page's own title: the React landing's (shared/landing-seo.ts) for a served city, and a
 * plain name for an expansion city that has only the generated hub.
 */
export function cityPageTitle(city: SeoCity): string {
  return city.slug in BRAND_FACTS.cities
    ? landingTitle(city.slug as BrandCitySlug)
    : `Handyman in ${city.name}`;
}

/** A React landing page written for one audience rather than one trade. */
export interface AudiencePage {
  path: string;
  title: string;
  /** One line, for llms.txt. */
  summary: string;
  /** A few sentences, for llms-full.txt. Written from the page's own copy. */
  body: string;
}

/**
 * The standard marketing landing pages (the React app's core pages). Listed in the sitemap so
 * Google discovers them; the SEO city/service pages are additive to these.
 * The homepage is '' and is emitted first; /nottingham and /derby are city hubs, emitted with
 * their city below, so they are not repeated here.
 */
export const AUDIENCE_PAGES: readonly AudiencePage[] = [
  {
    path: 'property-managers',
    title: 'Property managers and landlords',
    summary:
      'Maintenance for letting agents, landlords and block managers: email the work order, we coordinate with the tenant and book the slot, photos and invoice follow the job.',
    get body() {
      return (
        BRAND_FACTS.name +
        ' handles maintenance for letting agents, landlords and property managers. Send the job: ' +
        'email us the work order or use the portal. We coordinate: we contact the tenant and book the slot. Job ' +
        'done: photos and the invoice are sent immediately after. Typical work includes gas safety checks (CP12) ' +
        'and servicing, EICR electrical safety certificates, end-of-tenancy painting, cleaning and repairs, and ' +
        'lock changes, alongside general repairs, painting and fitting. We turn up when we say we will, there are ' +
        'no hidden charges, and the team is fully insured and DBS-checked.'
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
  const coreServices = content.listServices({ deliverability: 'core' });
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
 * Every indexable page path, in sitemap order: homepage, audience pages, then each launched city's
 * hub followed by its published service pages (and, only when asked, their suburb pages).
 */
export function sitePagePaths(
  publishedByCity?: Map<string, Set<string>>,
  opts?: { includeSuburbs?: boolean },
): string[] {
  const paths: string[] = [''];
  for (const p of AUDIENCE_PAGES) paths.push(p.path);
  for (const cp of launchedCityPages(publishedByCity)) {
    paths.push(cp.hubPath);
    const suburbs = opts?.includeSuburbs ? content.getSuburbs(cp.city.slug) : [];
    for (const sp of cp.services) {
      paths.push(sp.path);
      for (const sub of suburbs) paths.push(`${sp.path}/${sub.slug}`);
    }
  }
  return paths;
}
