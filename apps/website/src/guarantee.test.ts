/**
 * The website states the guarantee the quote page and the desk give: put right free within
 * QUOTE_GUARANTEE_MONTHS months (ruling 140). The site said "90-day guarantee" while every quote said
 * 12 months, so a customer read two guarantees from one business.
 */
import { QUOTE_GUARANTEE_MONTHS } from '@handy-os/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.stubEnv('WEBSITE_ADDRESS', 'handy.example.invalid');
  vi.stubEnv('SITE_ADDRESS', 'app.handy.example.invalid');
  vi.stubEnv('WEBSITE_BRAND_NAME', 'Handy Example');
  vi.stubEnv('WEBSITE_STREET_ADDRESS', '1 Example Street, Exampleton, NG1 1AA');
  vi.stubEnv('WEBSITE_MAIN_NUMBER', '+447700900123');
  vi.stubEnv('WEBSITE_BUSINESS_ID', '00000000-0000-4000-8000-0000000000aa');
});
afterEach(() => vi.unstubAllEnvs());

/** What a visitor or a crawler reads in a built file: a page's words without its tags, or a script's text. */
const readable = (path: string, body: string | Uint8Array): string | null => {
  if (typeof body !== 'string')
    return /\.(js|txt|xml|json)$/.test(path) ? new TextDecoder().decode(body) : null;
  return path.endsWith('.html') ? body.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ') : body;
};

// "12-month guarantee", "90-day workmanship guarantee", and the city pages' stat, "12-month" over "Guarantee".
const PERIOD = /\b(\d+)[- ](day|week|month|year)s?\s+(?:workmanship\s+)?guarantee/gi;

it('states the quote page’s guarantee months wherever the site names a guarantee period, and no other period', async () => {
  const { buildSite } = await import('./site');
  const stated = new Map<string, string[]>();
  for (const [path, body] of await buildSite()) {
    const text = readable(path, body);
    if (text === null) continue;
    const periods = [...text.matchAll(PERIOD)].map(([, count, unit]) => `${count}-${unit!.toLowerCase()}`);
    if (periods.length > 0) stated.set(path, periods);
  }

  // The home page's trust strip and summary, both city pages, the offer page's team, and what crawlers read.
  for (const path of [
    'index.html',
    'nottingham/index.html',
    'derby/index.html',
    'landlords/index.html',
    'llms.txt',
  ])
    expect(stated.get(path), path).toBeDefined();
  const scripts = [...stated.keys()].filter((path) => path.endsWith('.js'));
  expect(scripts.length).toBeGreaterThan(0);

  const other = [...stated].flatMap(([path, periods]) =>
    periods
      .filter((period) => period !== `${QUOTE_GUARANTEE_MONTHS}-month`)
      .map((period) => `${path}: ${period}`),
  );
  expect(other).toEqual([]);
});
