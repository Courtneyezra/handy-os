/**
 * The growth skill reads a visitor's first page by the identities the contracts list
 * (`website-pages.ts`); this holds that list equal to the content the website builds its pages from, so
 * a page added here without its identity there fails (the review of the growth skill's paid-evidence read).
 */
import {
  websiteCampaignKey,
  websitePageKey,
  WEBSITE_PUBLISHED_SERVICES,
  WEBSITE_SERVICE_SLUGS,
  WEBSITE_SUBURB_SLUGS,
  WEBSITE_TOP_PAGES,
  WEBSITE_TREE_TOWN_SLUGS,
} from '@handy-os/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { VIDEO_PAGES } from './content/video';
import { cancellationPolicy } from './content/cancellation-policy';
import { RECRUITING_PAGES } from './content/recruiting';
import { seasonalGuide } from './content/seasonal-guide';
import { TREE_PATH, TREE_TOWNS } from './content/tree-work';
import { SEO_SERVICE_CONTENT } from './seo/content/services';
import { SEO_SUBURBS } from './seo/content/suburbs';
import { PUBLISHED_TRADES } from './seo/rollout';
import { AUDIENCE_PAGES } from './seo/site-pages';

it('lists the service pages, suburbs, tree towns and audience pages the website builds', () => {
  expect([...WEBSITE_SERVICE_SLUGS]).toEqual(SEO_SERVICE_CONTENT.map((service) => service.slug));
  for (const [city, suburbs] of Object.entries(WEBSITE_SUBURB_SLUGS))
    expect([...suburbs]).toEqual(SEO_SUBURBS.filter((s) => s.citySlug === city).map((s) => s.slug));
  expect([...WEBSITE_TREE_TOWN_SLUGS]).toEqual(TREE_TOWNS.map((town) => town.slug));
  expect([...WEBSITE_TOP_PAGES].sort()).toEqual(
    [
      ...AUDIENCE_PAGES.map((page) => page.path),
      TREE_PATH,
      seasonalGuide.path,
      ...VIDEO_PAGES.map((page) => page.path),
    ].sort(),
  );
});

it('is the one list of published services the rollout reads', () => {
  expect(Object.keys(WEBSITE_PUBLISHED_SERVICES).sort()).toEqual([...PUBLISHED_TRADES.keys()].sort());
  for (const [city, services] of Object.entries(WEBSITE_PUBLISHED_SERVICES))
    expect([...PUBLISHED_TRADES.get(city)!].sort()).toEqual([...services].sort());
});

beforeEach(() => {
  vi.stubEnv('WEBSITE_ADDRESS', 'handy.example.invalid');
  vi.stubEnv('SITE_ADDRESS', 'app.handy.example.invalid');
  vi.stubEnv('WEBSITE_BRAND_NAME', 'Handy Example');
  vi.stubEnv('WEBSITE_STREET_ADDRESS', '1 Example Street, Exampleton, NG1 1AA');
  vi.stubEnv('WEBSITE_MAIN_NUMBER', '+447700900123');
  vi.stubEnv('WEBSITE_BUSINESS_ID', '00000000-0000-4000-8000-000000000001');
});
afterEach(() => vi.unstubAllEnvs());

it('gives every page the website builds a page identity and every service page its campaign, noindex ones included', async () => {
  const { buildSite } = await import('./site');
  const files = await buildSite();
  const addresses = [...files.keys()]
    .filter((path) => path.endsWith('/index.html') && !path.startsWith('_v/'))
    .map((path) => `/${path.slice(0, -'/index.html'.length)}`);
  // Every built page is a landing a visitor can start from, but the ones that only state a policy or recruit.
  const notLandings = new Set(
    ['privacy', cancellationPolicy.path, ...RECRUITING_PAGES.map((page) => page.path)].map((p) => `/${p}`),
  );
  const unidentified = addresses.filter(
    (address) => !notLandings.has(address) && websitePageKey(address) === null,
  );
  expect(unidentified).toEqual([]);
  // A page the site serves but keeps out of search, its campaign as the page emits it, and the old address.
  expect(addresses).toContain('/derby/kitchen-fitting');
  expect(websitePageKey('/derby/kitchen-fitting')).toBe('derby/kitchen-fitting');
  expect(websiteCampaignKey('kitchen-fitting-derby')).toBe('kitchen-fitting-derby');
  expect(addresses).toContain('/video-quote');
  expect(websitePageKey('/video-quote')).toBe('video-quote');
  // Every campaign a built page links with is one the read recognises.
  const emitted = new Set(
    [...files.values()].flatMap((body) =>
      typeof body === 'string' ? [...body.matchAll(/utm_campaign=([a-z0-9-]+)/g)].map((m) => m[1]!) : [],
    ),
  );
  expect(emitted.size).toBeGreaterThan(10);
  expect([...emitted].filter((campaign) => websiteCampaignKey(campaign) === null)).toEqual([]);
  expect(websitePageKey('/seasonal-guide')).toBe('seasonal-guide');
  expect(websitePageKey('/property-managers')).toBe('landlords');
  // A pair the website does not build is not a page, and what a visitor typed is never carried.
  expect(addresses).not.toContain('/derby/not-a-service');
  expect(websitePageKey('/derby/not-a-service')).toBeNull();
  expect(websitePageKey('/leeds/handyman')).toBeNull();
  expect(websiteCampaignKey('handyman-leeds')).toBeNull();
  expect(websiteCampaignKey('mrs-okafor-derby')).toBeNull();
});
