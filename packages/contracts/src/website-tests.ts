/**
 * Page tests on the public website (`quoting.website_tests`): two versions of a home, city or service
 * page, both written at build time. The web service shows each visitor one of them, kept by a
 * first-party cookie, and the version rides the first touch (`./touch`) into the enquiry and the job, so
 * paid jobs can be counted by it.
 *
 * A version changes the page's opening words only. It never changes a price, and neither version
 * mentions AI. Search engines and bots always get the standard page.
 */
import { z } from 'zod';

/** The pages that can be tested: the home page, a city's page, and a service in a city. */
export const WEBSITE_PAGE_TESTS = ['home', 'city', 'service'] as const;
export type WebsitePageTest = (typeof WEBSITE_PAGE_TESTS)[number];

/** Every test has the same two versions: the page as it stands, and one that leads with the fixed price. */
export const WEBSITE_PAGE_VERSIONS = ['standard', 'price-first'] as const;
export type WebsitePageVersion = (typeof WEBSITE_PAGE_VERSIONS)[number];
export const WEBSITE_PAGE_CONTROL: WebsitePageVersion = 'standard';

/** Each test in the words the founder's pages use. */
export const WEBSITE_PAGE_TEST_WORDS: Record<WebsitePageTest, string> = {
  home: 'Home page: price-first opening against the standard',
  city: 'City pages: price-first opening against the standard',
  service: 'Service pages: price-first opening against the standard',
};

/**
 * `off` shows everyone the standard page. `running` splits new visitors by `share` and keeps each
 * visitor's version. `locked` ends the split: every visitor sees `lockedTo`, which is the founder
 * keeping the winner.
 */
export const WEBSITE_TEST_STATES = ['off', 'running', 'locked'] as const;
export type WebsiteTestState = (typeof WEBSITE_TEST_STATES)[number];

export const WebsiteTestEntry = z.strictObject({
  state: z.enum(WEBSITE_TEST_STATES),
  /** Of every hundred new visitors, how many are shown the price-first version while it runs. */
  share: z.number().int().min(0).max(100),
  lockedTo: z.enum(WEBSITE_PAGE_VERSIONS),
});
export type WebsiteTestEntry = z.infer<typeof WebsiteTestEntry>;

export const OFF_WEBSITE_TEST: WebsiteTestEntry = { state: 'off', share: 50, lockedTo: WEBSITE_PAGE_CONTROL };

export const WebsiteTestsConfig = z.strictObject({
  tests: z
    .strictObject({
      home: WebsiteTestEntry.default(OFF_WEBSITE_TEST),
      city: WebsiteTestEntry.default(OFF_WEBSITE_TEST),
      service: WebsiteTestEntry.default(OFF_WEBSITE_TEST),
    })
    .default({ home: OFF_WEBSITE_TEST, city: OFF_WEBSITE_TEST, service: OFF_WEBSITE_TEST }),
});
export type WebsiteTestsConfig = z.infer<typeof WebsiteTestsConfig>;

export const DEFAULT_WEBSITE_TESTS: WebsiteTestsConfig = {
  tests: { home: OFF_WEBSITE_TEST, city: OFF_WEBSITE_TEST, service: OFF_WEBSITE_TEST },
};

/**
 * A page's version as the touch and the page's own tag carry it: `home-price-first`. It is made of
 * two closed vocabularies, so a token a visitor edited by hand cannot reach the record.
 */
export const WEBSITE_VERSION_TOKEN = /^(home|city|service)-(standard|price-first)$/;
export const websiteVersionToken = (test: WebsitePageTest, version: WebsitePageVersion): string =>
  `${test}-${version}`;

export function parseWebsiteVersionToken(
  token: unknown,
): { test: WebsitePageTest; version: WebsitePageVersion } | null {
  if (typeof token !== 'string') return null;
  const found = WEBSITE_VERSION_TOKEN.exec(token);
  return found ? { test: found[1] as WebsitePageTest, version: found[2] as WebsitePageVersion } : null;
}

/** The public read the web service asks for: only the tests that are running or locked. */
export const PUBLIC_WEBSITE_TESTS_PATH = '/public/v1/website-tests';
export const publicWebsiteTestsPath = (businessId: string): string =>
  `${PUBLIC_WEBSITE_TESTS_PATH}/${encodeURIComponent(businessId)}`;
export const PUBLIC_WEBSITE_TESTS_CACHE_SECONDS = 60;

export const PublicWebsiteTestsView = z.strictObject({
  tests: z.partialRecord(
    z.enum(WEBSITE_PAGE_TESTS),
    z.strictObject({
      state: z.enum(['running', 'locked']),
      share: z.number().int().min(0).max(100),
      lockedTo: z.enum(WEBSITE_PAGE_VERSIONS),
    }),
  ),
});
export type PublicWebsiteTestsView = z.infer<typeof PublicWebsiteTestsView>;

export function publicWebsiteTestsOf(config: WebsiteTestsConfig): PublicWebsiteTestsView {
  const tests: PublicWebsiteTestsView['tests'] = {};
  for (const test of WEBSITE_PAGE_TESTS) {
    const entry = config.tests[test];
    if (entry.state !== 'off')
      tests[test] = { state: entry.state, share: entry.share, lockedTo: entry.lockedTo };
  }
  return { tests };
}
