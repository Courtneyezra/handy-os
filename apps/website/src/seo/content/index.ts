/**
 * SEO content lookups: cities from ../contract, per-service copy from ./services and suburb lists
 * from ./suburbs. Pure data, no I/O.
 */
import { SEO_CITIES, type SeoCity, type SeoSuburb, type SeoServiceContent } from '../contract';
import { SEO_SERVICE_CONTENT } from './services';
import { SEO_SUBURBS } from './suburbs';

// ---- Lookup indexes (built once at module load) -------------------------

const cityBySlug = new Map<string, SeoCity>(SEO_CITIES.map((c) => [c.slug, c]));

const serviceBySlug = new Map<string, SeoServiceContent>(SEO_SERVICE_CONTENT.map((s) => [s.slug, s]));

const suburbsByCity = new Map<string, SeoSuburb[]>();
for (const suburb of SEO_SUBURBS) {
  const list = suburbsByCity.get(suburb.citySlug);
  if (list) list.push(suburb);
  else suburbsByCity.set(suburb.citySlug, [suburb]);
}

const suburbByCityAndSlug = new Map<string, SeoSuburb>(
  SEO_SUBURBS.map((s) => [`${s.citySlug}/${s.slug}`, s]),
);

// ---- Named functions ----------------------------------------------------

export function getCity(slug: string): SeoCity | undefined {
  return cityBySlug.get(slug);
}

export function listCities(): SeoCity[] {
  return [...SEO_CITIES];
}

export function getService(slug: string): SeoServiceContent | undefined {
  return serviceBySlug.get(slug);
}

export function listServices(): SeoServiceContent[] {
  return [...SEO_SERVICE_CONTENT];
}

export function getSuburbs(citySlug: string): SeoSuburb[] {
  const list = suburbsByCity.get(citySlug);
  return list ? [...list] : [];
}

export function getSuburb(citySlug: string, suburbSlug: string): SeoSuburb | undefined {
  return suburbByCityAndSlug.get(`${citySlug}/${suburbSlug}`);
}

// ---- Bundled lookups ----------------------------------------------------

export const content = {
  getCity,
  listCities,
  getService,
  listServices,
  getSuburbs,
  getSuburb,
};
