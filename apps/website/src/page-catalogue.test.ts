/**
 * The growth skill reads a visitor's first page by the identities the contracts list
 * (`website-pages.ts`); this holds that list equal to the content the website builds its pages from, so
 * a page added here without its identity there fails (the review of the growth skill's paid-evidence read).
 */
import {
  WEBSITE_PUBLISHED_SERVICES,
  WEBSITE_SERVICE_SLUGS,
  WEBSITE_SUBURB_SLUGS,
  WEBSITE_TOP_PAGES,
  WEBSITE_TREE_TOWN_SLUGS,
} from '@handy-os/contracts';
import { expect, it } from 'vitest';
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
    [...AUDIENCE_PAGES.map((page) => page.path), TREE_PATH].sort(),
  );
});

it('is the one list of published services the rollout reads', () => {
  expect(Object.keys(WEBSITE_PUBLISHED_SERVICES).sort()).toEqual([...PUBLISHED_TRADES.keys()].sort());
  for (const [city, services] of Object.entries(WEBSITE_PUBLISHED_SERVICES))
    expect([...PUBLISHED_TRADES.get(city)!].sort()).toEqual([...services].sort());
});
