/**
 * Intent: HAO-725's weekly indexing check, a report-only job beside the growth skill's Sunday Search Console
 * read. With the same read-only key it asks URL Inspection about every page of the website's sitemap and its www
 * twin (at most 300 addresses a run), fetches each sitemap page itself for the site's own faults, keeps one
 * row a page a week, and tells the founder's panel only what changed. With no key, on staging, or when
 * inspection fails, the performance read still runs and nothing is told; nothing here ranks or drafts. Google and the website are played
 * by recorded answers: no live call is made.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { runPageIndexing, runSearchConsoleRead, searchConsoleFromEnv, takePageIndexingNews } from './index';
import { fakeGoogle, fakeWebsite, testServiceAccount, type InspectionStatus } from './testing';

const ORIGIN = 'https://handy.example.invalid';
const WWW = 'https://www.handy.example.invalid';
let t: TestDatabase;
let seeded: SeededBusinesses;
const account = testServiceAccount();

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 180_000);
afterAll(() => t.close());

const week = (n: number) => ({
  now: new Date(Date.UTC(2026, 11, 13 + 7 * n, 18)),
  runOn: new Date(Date.UTC(2026, 11, 14 + 7 * n)).toISOString().slice(0, 10),
});
const clientOn = (google: ReturnType<typeof fakeGoogle>) =>
  searchConsoleFromEnv(
    { SEARCH_CONSOLE_SERVICE_ACCOUNT: account, SEARCH_CONSOLE_SITE: 'sc-domain:handy.example.invalid' },
    google.fetchImpl,
  )!;
const founder = partyActor;

const NOT_FETCHED: InspectionStatus = {
  verdict: 'NEUTRAL',
  coverageState: 'Discovered - currently not indexed',
};
const UNKNOWN: InspectionStatus = { verdict: 'NEUTRAL', coverageState: 'URL is unknown to Google' };
const OLD_COPY: InspectionStatus = {
  verdict: 'NEUTRAL',
  coverageState: 'Duplicate, Google chose different canonical than user',
  lastCrawlTime: '2026-11-20T09:30:00Z',
  googleCanonical: `${WWW}/cleaning?utm=1`,
  userCanonical: `${ORIGIN}/cleaning`,
};
const REDIRECT: InspectionStatus = { verdict: 'NEUTRAL', coverageState: 'Page with redirect' };

const SITE = {
  '/': {},
  '/nottingham/fencing': {},
  '/derby/plasterer': {},
  '/cleaning': {},
  '/landlords': {},
};

async function weekly(
  n: number,
  google: ReturnType<typeof fakeGoogle>,
  site = fakeWebsite(ORIGIN, SITE),
  business = seeded.first,
) {
  const { now, runOn } = week(n);
  const options = { client: clientOn(google), now, runOn };
  const read = await runSearchConsoleRead(t.db, business, options);
  // The check is its own job, a quarter of an hour after the read.
  await runPageIndexing(t.db, business, {
    ...options,
    now: new Date(now.getTime() + 15 * 60_000),
    pages: { origin: ORIGIN, fetchImpl: site.fetchImpl },
  });
  return read;
}

const rows = (business = seeded.first) =>
  t.admin<{
    run_on: string;
    host: string;
    path: string;
    in_google: boolean;
    coverage_state: string | null;
    last_crawl_at: Date | null;
    site_fault: string | null;
  }>(
    `select run_on::text, host, path, in_google, coverage_state, last_crawl_at, site_fault
       from page_indexing_reads where business_id = $1 order by run_on, path, host`,
    [business.businessId],
  );

describe('what the weekly read asks Google and keeps', () => {
  it('inspects every sitemap page and its www twin with the same key and keeps one row a page, whatever Google says', async () => {
    const google = fakeGoogle({
      inspections: {
        [`${ORIGIN}/nottingham/fencing`]: NOT_FETCHED,
        [`${ORIGIN}/derby/plasterer`]: UNKNOWN,
        [`${WWW}/cleaning`]: OLD_COPY,
        [`${WWW}/landlords`]: REDIRECT,
      },
    });
    expect(await weekly(0, google)).toMatchObject({ outcome: 'read' });
    const asked = google.requests
      .filter((r) => r.url.includes('urlInspection'))
      .map((r) => JSON.parse(r.body) as { inspectionUrl: string; siteUrl: string });
    expect(asked.map((a) => a.inspectionUrl).sort()).toEqual(
      ['/', '/nottingham/fencing', '/derby/plasterer', '/cleaning', '/landlords']
        .flatMap((path) => [`${ORIGIN}${path}`, `${WWW}${path}`])
        .sort(),
    );
    expect(new Set(asked.map((a) => a.siteUrl))).toEqual(new Set(['sc-domain:handy.example.invalid']));
    const kept = (await rows()).filter((r) => r.run_on === week(0).runOn);
    expect(kept).toHaveLength(10);
    const at = (host: string, path: string) => kept.find((r) => r.host === host && r.path === path)!;
    expect(at('site', '/')).toMatchObject({
      in_google: true,
      coverage_state: 'Submitted and indexed',
      site_fault: null,
    });
    expect(at('site', '/nottingham/fencing')).toMatchObject({
      in_google: false,
      coverage_state: 'Discovered - currently not indexed',
      last_crawl_at: null,
    });
    expect(at('site', '/derby/plasterer')).toMatchObject({
      in_google: false,
      coverage_state: 'URL is unknown to Google',
    });
    expect(at('www', '/cleaning')).toMatchObject({
      in_google: false,
      last_crawl_at: new Date('2026-11-20T09:30:00Z'),
    });
    expect(at('www', '/landlords').coverage_state).toBe('Page with redirect');
  });

  it('inspects at most 300 addresses a run', async () => {
    const many = Object.fromEntries(Array.from({ length: 200 }, (_, n) => [`/page-${n}`, {}]));
    const google = fakeGoogle({});
    await weekly(1, google, fakeWebsite(ORIGIN, many), seeded.second);
    expect(google.requests.filter((r) => r.url.includes('urlInspection'))).toHaveLength(300);
  });

  it('is kept once for a week: a second delivery asks Google nothing more', async () => {
    const google = fakeGoogle({});
    expect(await weekly(0, google)).toEqual({ outcome: 'done' });
    expect(google.requests).toEqual([]);
  });
});

describe('the site’s own faults', () => {
  it('records a status other than 200, a redirect, a noindex and a canonical to another address, and nothing for a sound page', async () => {
    const site = fakeWebsite(ORIGIN, {
      '/good': {},
      '/gone': { status: 404 },
      '/moved': { status: 301, headers: { location: `${ORIGIN}/good` } },
      '/meta-hidden': {
        html: `<html><head><meta name="robots" content="noindex, follow"><link rel="canonical" href="${ORIGIN}/meta-hidden"></head></html>`,
      },
      '/header-hidden': { headers: { 'x-robots-tag': 'noindex' } },
      '/copy': {
        html: `<html><head><link rel="canonical" href="${ORIGIN}/good"></head></html>`,
      },
      '/slash': {
        html: `<html><head><link href="${ORIGIN}/slash/" rel="canonical"></head></html>`,
      },
    });
    await weekly(0, fakeGoogle({}), site, seeded.second);
    const kept = await t.admin<{ path: string; site_fault: string | null }>(
      `select path, site_fault from page_indexing_reads where business_id = $1 and run_on = '2026-12-14' and host = 'site' order by path`,
      [seeded.second.businessId],
    );
    expect(Object.fromEntries(kept.map((r) => [r.path, r.site_fault]))).toEqual({
      '/copy': 'canonical_elsewhere',
      '/gone': 'not_200',
      '/good': null,
      '/header-hidden': 'noindex',
      '/meta-hidden': 'noindex',
      '/moved': 'redirect',
      '/slash': null,
    });
    // The www twin is Google's to answer for, not fetched.
    expect(site.requests.some((url) => url.startsWith(WWW))).toBe(false);
  });
});

describe('what the founder is told', () => {
  const tell = (business: SeededBusinesses['first']) =>
    withBusiness(t.db, business, (scope) =>
      takePageIndexingNews(scope, founder(business.parties.owner), week(9).now),
    );

  it('names, on the first read, each listed page Google does not have and whether the site or Google holds it back, once', async () => {
    const news = await tell(seeded.first);
    expect(news).toEqual({
      listed: 5,
      inGoogle: 3,
      pages: [
        { path: '/nottingham/fencing', change: 'new_reason', reason: 'not_fetched' },
        { path: '/derby/plasterer', change: 'new_reason', reason: 'unknown_to_google' },
      ],
    });
    expect(await tell(seeded.first)).toBeNull();
  });

  it('says nothing in a week where nothing changed', async () => {
    const google = fakeGoogle({
      inspections: {
        [`${ORIGIN}/nottingham/fencing`]: NOT_FETCHED,
        [`${ORIGIN}/derby/plasterer`]: UNKNOWN,
      },
    });
    expect(await weekly(1, google)).toMatchObject({ outcome: 'read' });
    expect(await tell(seeded.first)).toBeNull();
  });

  it('names a page that left the index and one that gained a new reason, and not the page that stayed as it was', async () => {
    const google = fakeGoogle({
      inspections: {
        // Was in Google, now out: the page's own fault comes first in the words.
        [`${ORIGIN}/landlords`]: { verdict: 'NEUTRAL', coverageState: 'Crawled - currently not indexed' },
        [`${ORIGIN}/nottingham/fencing`]: NOT_FETCHED,
        // Was unknown, now fetched and held back: a new reason.
        [`${ORIGIN}/derby/plasterer`]: {
          verdict: 'NEUTRAL',
          coverageState: 'Crawled - currently not indexed',
        },
      },
    });
    const site = fakeWebsite(ORIGIN, { ...SITE, '/landlords': { status: 404 } });
    await weekly(2, google, site);
    expect(await tell(seeded.first)).toEqual({
      listed: 5,
      inGoogle: 2,
      pages: [
        { path: '/derby/plasterer', change: 'new_reason', reason: 'crawled_not_indexed' },
        { path: '/landlords', change: 'left_index', reason: 'site_not_200' },
      ],
    });
  });

  it('tells another business only its own pages', async () => {
    // The second business's full read is the seven pages of the faults test, all in Google; the 200-page sample is never told.
    expect(await tell(seeded.second)).toEqual({ listed: 7, inGoogle: 7, pages: [] });
  });
});

describe('when the check cannot run', () => {
  it('still reads the performance figures when URL Inspection fails for every page, and keeps nothing', async () => {
    for (const status of [500, 403]) {
      const all = Object.fromEntries(
        ['/', '/nottingham/fencing', '/derby/plasterer', '/cleaning', '/landlords'].flatMap((path) => [
          [`${ORIGIN}${path}`, status],
          [`${WWW}${path}`, status],
        ]),
      );
      const google = fakeGoogle({ inspections: all });
      const before = (await rows()).length;
      const run = await weekly(status === 500 ? 3 : 4, google);
      expect(run).toMatchObject({ outcome: 'read' });
      expect(await rows()).toHaveLength(before);
    }
    expect(await tell(seeded.first)).toBeNull();
  });

  const tell = (business: SeededBusinesses['first']) =>
    withBusiness(t.db, business, (scope) =>
      takePageIndexingNews(scope, founder(business.parties.owner), week(9).now),
    );

  it('never fails the read for one page that fails, and keeps the others', async () => {
    const google = fakeGoogle({ inspections: { [`${ORIGIN}/cleaning`]: 500 } });
    expect(await weekly(5, google)).toMatchObject({ outcome: 'read' });
    const kept = (await rows()).filter((r) => r.run_on === week(5).runOn);
    expect(kept).toHaveLength(9);
    expect(kept.some((r) => r.host === 'site' && r.path === '/cleaning')).toBe(false);
  });

  it('still reads the figures when the website has no sitemap, and checks nothing', async () => {
    const nothing: typeof fetch = async () => new Response('', { status: 404 });
    const google = fakeGoogle({});
    const { now, runOn } = week(6);
    const options = { client: clientOn(google), now, runOn };
    expect(await runSearchConsoleRead(t.db, seeded.first, options)).toMatchObject({ outcome: 'read' });
    expect(
      await runPageIndexing(t.db, seeded.first, {
        ...options,
        pages: { origin: ORIGIN, fetchImpl: nothing },
      }),
    ).toEqual({ outcome: 'unchecked' });
    expect(google.requests.some((r) => r.url.includes('urlInspection'))).toBe(false);
    expect((await rows()).some((r) => r.run_on === runOn)).toBe(false);
  });

  it('asks Google nothing about pages when the key is refused', async () => {
    const google = fakeGoogle({ token: 400 });
    const { now, runOn } = week(8);
    const options = { client: clientOn(google), now, runOn };
    expect(await runSearchConsoleRead(t.db, seeded.first, options)).toEqual({ outcome: 'refused' });
    expect(
      await runPageIndexing(t.db, seeded.first, {
        ...options,
        pages: { origin: ORIGIN, fetchImpl: fakeWebsite(ORIGIN, SITE).fetchImpl },
      }),
    ).toEqual({ outcome: 'unchecked' });
    expect(google.requests.some((r) => r.url.includes('urlInspection'))).toBe(false);
  });
});
