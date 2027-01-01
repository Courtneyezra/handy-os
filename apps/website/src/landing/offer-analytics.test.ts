// @vitest-environment jsdom
/**
 * HAO-1707 and the captain's standing rule that visits are counted on the live site only: the home page's
 * offer strip counts a view of the New Year offer under its key through the page's own PostHog snippet,
 * and a staging build, which carries no snippet, counts nothing.
 */
import { NEW_YEAR_OFFER, publicOfferOf } from '@handy-os/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { analyticsHead } from '../analytics';
import { readSiteConfig, useSiteConfig } from '../config';
import { toLiveOffer } from './offer';

const env = (indexable: string) => ({
  WEBSITE_ADDRESS: 'site.example.invalid',
  SITE_ADDRESS: 'app.example.invalid',
  WEBSITE_BRAND_NAME: 'Invented Handy Co',
  WEBSITE_STREET_ADDRESS: '1 Example Street, Exampleton, NG1 1AA',
  WEBSITE_MAIN_NUMBER: '+447700900123',
  WEBSITE_BUSINESS_ID: '00000000-0000-4000-8000-0000000000aa',
  WEBSITE_POSTHOG_KEY: 'phc_invented',
  WEBSITE_INDEXABLE: indexable,
});
const READ = publicOfferOf(NEW_YEAR_OFFER);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-10T10:00:00Z') });
  vi.resetModules();
  document.body.innerHTML = `<script></script><section class="hero"></section><form id="quote"></form><p id="offer-strip" data-path="/read" data-built='${JSON.stringify(toLiveOffer(READ.offer!))}'><a href="#quote">x</a></p>`;
  vi.stubGlobal('fetch', () => Promise.resolve({ ok: true, json: () => Promise.resolve(READ) }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (window as { posthog?: unknown }).posthog;
  useSiteConfig(null);
});

/** The page's own snippet, run as the browser runs it, then the strip's script. */
async function loadHome(indexable: string): Promise<unknown[][]> {
  useSiteConfig(readSiteConfig(env(indexable)));
  const snippet = analyticsHead()
    .replace(/^\s*<script>/, '')
    .replace(/<\/script>$/, '');
  if (snippet) new Function(snippet)();
  await import('./offer-strip-client');
  await vi.runAllTimersAsync();
  await Promise.resolve();
  return ((window as { posthog?: unknown[][] & { _i?: unknown } }).posthog ?? []) as unknown[][];
}

it('counts a view of the New Year offer under its key on the live site', async () => {
  const calls = await loadHome('true');
  expect(calls).toContainEqual(['capture', 'offer_view', { variant: 'home', offer: 'new-year-2027' }]);
});

it('counts nothing on a staging build, which carries no PostHog snippet', async () => {
  const calls = await loadHome('false');
  expect((window as { posthog?: unknown }).posthog).toBeUndefined();
  expect(calls).toEqual([]);
});
