/**
 * Intent: HAO-725's weekly indexing check, as repaired after review. What the check may fetch and send
 * stays inside the configured website's public pages; a week Google or the website did not fully answer
 * tells nothing and the next full week compares against the last full one; a relative canonical is read
 * against the page; reasons Google names apart stay apart; the news is told once even to two requests at
 * once; a week's notice does not wait for the performance row; Google's canonical addresses are never
 * stored; the time limit is checked before every inspection; and nothing that goes wrong in the check touches the performance read. Google and the website
 * are played by recorded answers.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pageIndexReasonWords, partyActor, siteFaultOf } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  latestPageIndexing,
  runPageIndexing,
  runSearchConsoleRead,
  searchConsoleFromEnv,
  takePageIndexingNews,
} from './index';
import { collectPageIndexing } from './page-indexing';
import { fakeGoogle, fakeWebsite, testServiceAccount, type InspectionStatus } from './testing';

const ORIGIN = 'https://handy.example.invalid';
let t: TestDatabase;
let seeded: SeededBusinesses;
const account = testServiceAccount();

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 180_000);
afterAll(() => t.close());

const week = (n: number) => ({
  now: new Date(Date.UTC(2027, 2, 7 + 7 * n, 18)),
  runOn: new Date(Date.UTC(2027, 2, 8 + 7 * n)).toISOString().slice(0, 10),
});
const clientOn = (google: ReturnType<typeof fakeGoogle>) =>
  searchConsoleFromEnv(
    { SEARCH_CONSOLE_SERVICE_ACCOUNT: account, SEARCH_CONSOLE_SITE: 'sc-domain:handy.example.invalid' },
    google.fetchImpl,
  )!;
const weekly = async (
  n: number,
  google: ReturnType<typeof fakeGoogle>,
  fetchImpl: typeof fetch,
  extra: { assertCurrent?: Parameters<typeof runSearchConsoleRead>[2]['assertCurrent'] } = {},
  business = seeded.first,
) => {
  const options = { client: clientOn(google), ...week(n), ...extra };
  const read = await runSearchConsoleRead(t.db, business, options);
  // The check is its own job, a quarter of an hour after the read.
  await runPageIndexing(t.db, business, {
    ...options,
    now: new Date(options.now.getTime() + 15 * 60_000),
    pages: { origin: ORIGIN, fetchImpl },
  });
  return read;
};
const tell = (n: number, business = seeded.first) =>
  withBusiness(t.db, business, (scope) =>
    takePageIndexingNews(scope, partyActor(business.parties.owner), week(n).now),
  );
const kept = (business = seeded.first) =>
  t.admin<{ run_on: string; host: string; path: string; site_fault: string | null }>(
    `select run_on::text, host, path, site_fault from page_indexing_reads where business_id = $1 order by run_on, path, host`,
    [business.businessId],
  );
const weekOf = async (n: number, business = seeded.first) =>
  (
    await t.admin<{ news: unknown }>(
      `select news from page_indexing_weeks where business_id = $1 and run_on = $2`,
      [business.businessId, week(n).runOn],
    )
  )[0];

describe('what the check may fetch and keep', () => {
  it('follows no redirect from the sitemap, and reaches for no address but the website’s own pages', async () => {
    const requested: string[] = [];
    const redirecting: typeof fetch = async (input, init) => {
      requested.push(`${String(input)} ${init?.redirect}`);
      return new Response('', {
        status: 301,
        headers: { location: 'https://other.example.invalid/sitemap.xml' },
      });
    };
    const google = fakeGoogle({});
    expect(await weekly(0, google, redirecting)).toMatchObject({ outcome: 'read' });
    expect(requested).toEqual([`${ORIGIN}/sitemap.xml manual`]);
    expect(google.requests.some((r) => r.url.includes('urlInspection'))).toBe(false);
    expect((await kept()).filter((r) => r.run_on === week(0).runOn)).toEqual([]);
  });

  it('sends Google, fetches and stores only the pages the website’s own sitemap lists, with no raw path in the event record', async () => {
    const site = fakeWebsite(ORIGIN, { '/nottingham/fencing': {} });
    const fetched: typeof fetch = async (input, init) => {
      if (String(input) !== `${ORIGIN}/sitemap.xml`) return site.fetchImpl(input, init);
      return new Response(
        `<urlset>
           <url><loc>${ORIGIN}/nottingham/fencing/</loc></url>
           <url><loc>${ORIGIN}/nottingham/fencing?token=abc</loc></url>
           <url><loc>https://other.example.invalid/nottingham/fencing</loc></url>
           <url><loc>https://www.handy.example.invalid/nottingham/fencing</loc></url>
           <url><loc>ftp://handy.example.invalid/nottingham/fencing</loc></url>
         </urlset>`,
      );
    };
    const google = fakeGoogle({});
    await weekly(1, google, fetched);
    const asked = google.requests
      .filter((r) => r.url.includes('urlInspection'))
      .map((r) => (JSON.parse(r.body) as { inspectionUrl: string }).inspectionUrl)
      .sort();
    expect(asked).toEqual([
      `${ORIGIN}/nottingham/fencing`,
      `https://www.handy.example.invalid/nottingham/fencing`,
    ]);
    expect(site.requests).toEqual([`${ORIGIN}/nottingham/fencing`]);
    const now = (await kept()).filter((r) => r.run_on === week(1).runOn);
    expect(now.map((r) => `${r.host} ${r.path}`).sort()).toEqual([
      'site /nottingham/fencing',
      'www /nottingham/fencing',
    ]);
    const keys = await t.admin<{ idempotency_key: string }>(
      `select idempotency_key from events where business_id = $1 and type = 'page_indexing.inspected'`,
      [seeded.first.businessId],
    );
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.some((k) => k.idempotency_key.includes('fencing'))).toBe(false);
  });
});

describe('a canonical address', () => {
  const answer = (html: string) => ({ status: 200, robotsHeader: null, html });
  const own = 'https://handy.example.invalid/nottingham/fencing';
  it('that is written relative is read against the page: another page is a fault, the same page is not', () => {
    expect(siteFaultOf(answer('<link rel="canonical" href="/derby/plasterer">'), own)).toBe(
      'canonical_elsewhere',
    );
    expect(siteFaultOf(answer('<link rel="canonical" href="/nottingham/fencing">'), own)).toBeNull();
    expect(siteFaultOf(answer('<link rel="canonical" href="/nottingham/fencing/">'), own)).toBeNull();
  });
});

describe('a week the website or Google did not fully answer', () => {
  const site = () => fakeWebsite(ORIGIN, { '/': {}, '/nottingham/fencing': {}, '/derby/plasterer': {} });

  it('keeps the page whose own fetch throws, with no site fault', async () => {
    const good = site();
    const throwing: typeof fetch = async (input, init) => {
      if (String(input) === `${ORIGIN}/derby/plasterer`) throw new Error('connection reset');
      return good.fetchImpl(input, init);
    };
    await weekly(2, fakeGoogle({}), throwing);
    const row = (await kept()).find(
      (r) => r.run_on === week(2).runOn && r.host === 'site' && r.path === '/derby/plasterer',
    );
    expect(row).toMatchObject({ site_fault: null });
  });

  it('tells nothing when a website address went unanswered, and the next full week compares with the last full one', async () => {
    // Week 2 was full: everything in Google, so the founder is told the count once.
    expect(await tell(2)).toEqual({ listed: 3, inGoogle: 3, pages: [] });
    const failing = fakeGoogle({ inspections: { [`${ORIGIN}/nottingham/fencing`]: 500 } });
    expect(await weekly(3, failing, site().fetchImpl)).toMatchObject({ outcome: 'read' });
    expect((await kept()).filter((r) => r.run_on === week(3).runOn && r.host === 'site')).toHaveLength(2);
    expect(await weekOf(3)).toBeUndefined();
    expect(await tell(3)).toBeNull();
    // Week 4 is full again and names the page that is out, compared with week 2, the last full read.
    const out = fakeGoogle({
      inspections: {
        [`${ORIGIN}/nottingham/fencing`]: {
          verdict: 'NEUTRAL',
          coverageState: 'Discovered - currently not indexed',
        },
      },
    });
    await weekly(4, out, site().fetchImpl);
    expect(await tell(4)).toEqual({
      listed: 3,
      inGoogle: 2,
      pages: [{ path: '/nottingham/fencing', change: 'left_index', reason: 'not_fetched' }],
    });
  });

  it('counts a week whose only gap is a www twin as full', async () => {
    const twinFails = fakeGoogle({
      inspections: { 'https://www.handy.example.invalid/derby/plasterer': 500 },
    });
    await weekly(5, twinFails, site().fetchImpl);
    expect(await weekOf(5)).toBeDefined();
  });

  it('stops asking when the time given runs out, and calls that week incomplete', async () => {
    const google = fakeGoogle({});
    const collected = await collectPageIndexing(clientOn(google), {
      origin: ORIGIN,
      fetchImpl: site().fetchImpl,
      budgetMs: 0,
    });
    expect(collected).toEqual({ rows: [], complete: false });
    expect(google.requests.some((r) => r.url.includes('urlInspection'))).toBe(false);
  });
});

describe('Google’s reasons', () => {
  const states: Record<string, InspectionStatus> = {
    server: { verdict: 'FAIL', coverageState: 'Server error (5xx)' },
    denied: { verdict: 'FAIL', coverageState: 'Blocked due to access forbidden (403)' },
    odd: { verdict: 'NEUTRAL', coverageState: 'A state Google invents next year' },
    odder: { verdict: 'NEUTRAL', coverageState: 'Another state Google invents' },
  };
  const one = fakeWebsite(ORIGIN, { '/nottingham/fencing': {} });
  const on = (n: number, status: InspectionStatus) =>
    weekly(
      n,
      fakeGoogle({ inspections: { [`${ORIGIN}/nottingham/fencing`]: status } }),
      one.fetchImpl,
      {},
      seeded.second,
    );

  it('keeps a server error, an access refusal and a state with no name apart, and names a page whose unnamed state changed', async () => {
    await on(6, states.server!);
    expect(await tell(6, seeded.second)).toEqual({
      listed: 1,
      inGoogle: 0,
      pages: [{ path: '/nottingham/fencing', change: 'new_reason', reason: 'server_error' }],
    });
    await on(7, states.denied!);
    expect(await tell(7, seeded.second)).toEqual({
      listed: 1,
      inGoogle: 0,
      pages: [{ path: '/nottingham/fencing', change: 'new_reason', reason: 'access_denied' }],
    });
    await on(8, states.odd!);
    expect((await tell(8, seeded.second))!.pages).toHaveLength(1);
    await on(9, states.odder!);
    expect((await tell(9, seeded.second))!.pages).toHaveLength(1);
    await on(10, states.odder!);
    expect(await tell(10, seeded.second)).toBeNull();
  });
});

describe('the news, told once', () => {
  it('goes to one of two requests at once, and the other finds nothing and does not fail', async () => {
    await weekly(11, fakeGoogle({}), fakeWebsite(ORIGIN, { '/': {}, '/cleaning': {} }).fetchImpl);
    const both = await Promise.all([tell(11), tell(11)]);
    expect(both.filter((news) => news !== null)).toHaveLength(1);
    expect(both.filter((news) => news === null)).toHaveLength(1);
  });
});

describe('the indexing job', () => {
  it('leaves the read as read when its week cannot be kept, and a second delivery keeps the week without asking the read again', async () => {
    const site = fakeWebsite(ORIGIN, { '/': {} });
    const google = fakeGoogle({});
    const options = { client: clientOn(google), ...week(12) };
    expect(await runSearchConsoleRead(t.db, seeded.first, options)).toMatchObject({ outcome: 'read' });
    const pages = { origin: ORIGIN, fetchImpl: site.fetchImpl };
    await expect(
      runPageIndexing(t.db, seeded.first, {
        ...options,
        pages,
        assertCurrent: async () => {
          throw new Error('the claim was lost');
        },
      }),
    ).rejects.toThrow('the claim was lost');
    expect(await weekOf(12)).toBeUndefined();
    expect((await kept()).some((r) => r.run_on === week(12).runOn)).toBe(false);
    expect(await runPageIndexing(t.db, seeded.first, { ...options, pages })).toEqual({ outcome: 'kept' });
    expect((await kept()).filter((r) => r.run_on === week(12).runOn)).toHaveLength(2);
    expect(await weekOf(12)).toBeDefined();
    const again = fakeGoogle({});
    expect(await runPageIndexing(t.db, seeded.first, { ...options, client: clientOn(again), pages })).toEqual(
      { outcome: 'done' },
    );
    expect(again.requests).toEqual([]);
  });
});

describe('a capped sample', () => {
  it('is kept but never told as the whole sitemap', async () => {
    const pages = Object.fromEntries(Array.from({ length: 151 }, (_, n) => [`/page-${n}`, {}]));
    const google = fakeGoogle({});
    await weekly(13, google, fakeWebsite(ORIGIN, pages).fetchImpl, {}, seeded.second);
    expect(google.requests.filter((r) => r.url.includes('urlInspection'))).toHaveLength(300);
    expect(await weekOf(13, seeded.second)).toBeUndefined();
    expect(await tell(13, seeded.second)).toBeNull();
  });
});

describe('the words for a state with no name', () => {
  it('no longer say Google gave no reason', () => {
    expect(pageIndexReasonWords('other')).not.toMatch(/reason|does not name/i);
    expect(pageIndexReasonWords('other')).toMatch(/not listed/);
  });
});

describe('private and preview addresses', () => {
  it('never enter inspection or storage: only what the sitemap lists is asked about, fetched and kept, and a token in a listed address is dropped', async () => {
    const site = fakeWebsite(ORIGIN, {
      '/nottingham/fencing': {},
      '/quote/4f7a-private-token': {},
      '/preview/growth-draft-9c1e': {},
      '/desk': {},
    });
    const listed: typeof fetch = async (input, init) =>
      String(input) === `${ORIGIN}/sitemap.xml`
        ? new Response(
            `<urlset><url><loc>${ORIGIN}/nottingham/fencing?preview=9c1e&token=abc#top</loc></url></urlset>`,
          )
        : site.fetchImpl(input, init);
    const google = fakeGoogle({});
    await weekly(14, google, listed, {}, seeded.second);
    const asked = google.requests
      .filter((r) => r.url.includes('urlInspection'))
      .map((r) => (JSON.parse(r.body) as { inspectionUrl: string }).inspectionUrl);
    expect(asked.sort()).toEqual([
      `${ORIGIN}/nottingham/fencing`,
      'https://www.handy.example.invalid/nottingham/fencing',
    ]);
    expect(site.requests).toEqual([`${ORIGIN}/nottingham/fencing`]);
    const stored = await t.admin<{ path: string }>(
      `select path from page_indexing_reads where business_id = $1 and run_on = $2`,
      [seeded.second.businessId, week(14).runOn],
    );
    expect(stored.map((r) => r.path)).toEqual(['/nottingham/fencing', '/nottingham/fencing']);
  });
});

describe('read_growth', () => {
  it('returns each page’s state at the latest check and nothing that ranks', async () => {
    const read = await withBusiness(t.db, seeded.second, (scope) => latestPageIndexing(scope));
    expect(read).toEqual({
      runOn: week(14).runOn,
      pages: [
        {
          host: 'site',
          path: '/nottingham/fencing',
          inGoogle: true,
          reason: null,
          lastCrawlAt: '2026-12-09T10:00:00.000Z',
        },
        {
          host: 'www',
          path: '/nottingham/fencing',
          inGoogle: true,
          reason: null,
          lastCrawlAt: '2026-12-09T10:00:00.000Z',
        },
      ],
    });
  });
});

const fullSite = () => fakeWebsite(ORIGIN, { '/': {}, '/nottingham/fencing': {}, '/derby/plasterer': {} });

describe('what is never stored', () => {
  it('keeps no canonical address Google returns, a private one included', async () => {
    const google = fakeGoogle({});
    const answering: typeof fetch = async (input, init) => {
      const response = await google.fetchImpl(input, init);
      if (!String(input).includes('urlInspection')) return response;
      const body = (await response.json()) as {
        inspectionResult: { indexStatusResult: Record<string, unknown> };
      };
      body.inspectionResult.indexStatusResult.googleCanonical = 'https://private.example.invalid/staff-only';
      body.inspectionResult.indexStatusResult.userCanonical = 'https://private.example.invalid/user-copy';
      return Response.json(body);
    };
    const client = searchConsoleFromEnv(
      { SEARCH_CONSOLE_SERVICE_ACCOUNT: account, SEARCH_CONSOLE_SITE: 'sc-domain:handy.example.invalid' },
      answering,
    )!;
    const { now, runOn } = week(20);
    expect(
      await runPageIndexing(t.db, seeded.first, {
        client,
        now,
        runOn,
        pages: { origin: ORIGIN, fetchImpl: fullSite().fetchImpl },
      }),
    ).toEqual({ outcome: 'kept' });
    const stored = await t.admin<{ row: string }>(
      `select to_json(r)::text as row from page_indexing_reads r where business_id = $1 and run_on = $2
       union all select to_json(w)::text from page_indexing_weeks w where business_id = $1 and run_on = $2`,
      [seeded.first.businessId, runOn],
    );
    expect(stored.length).toBeGreaterThan(1);
    expect(stored.map((r) => r.row).join('\n')).not.toMatch(/private\.example\.invalid|staff-only/);
  });
});

describe('the time limit', () => {
  it('is checked before every inspection: nothing starts after it has passed', async () => {
    const pages = Object.fromEntries(Array.from({ length: 40 }, (_, n) => [`/page-${n}`, {}]));
    const started: number[] = [];
    const client = {
      inspect: async () => {
        started.push(Date.now());
        await new Promise((resolve) => setTimeout(resolve, 30));
        return { inGoogle: true, coverageState: 'Submitted and indexed', lastCrawlAt: null };
      },
    };
    const begun = Date.now();
    const collected = await collectPageIndexing(client, {
      origin: ORIGIN,
      fetchImpl: fakeWebsite(ORIGIN, pages).fetchImpl,
      budgetMs: 50,
    });
    expect(started.length).toBeGreaterThan(0);
    expect(started.length).toBeLessThan(80);
    expect(Math.max(...started)).toBeLessThan(begun + 50 + 15);
    expect(collected.complete).toBe(false);
  });
});

describe('the week’s notice and the performance row', () => {
  it('is told once even when the performance row arrives after the check, or never', async () => {
    const out = fakeGoogle({
      inspections: {
        [`${ORIGIN}/nottingham/fencing`]: {
          verdict: 'NEUTRAL',
          coverageState: 'Crawled - currently not indexed',
        },
      },
    });
    const { now, runOn } = week(21);
    expect(
      await runPageIndexing(t.db, seeded.first, {
        client: clientOn(out),
        now,
        runOn,
        pages: { origin: ORIGIN, fetchImpl: fullSite().fetchImpl },
      }),
    ).toEqual({ outcome: 'kept' });
    expect(await weekOf(21)).toBeDefined();
    // The performance read comes late; it takes nothing from the notice.
    await runSearchConsoleRead(t.db, seeded.first, { client: clientOn(out), now, runOn });
    const told = await tell(21);
    expect(told).toMatchObject({ pages: [{ path: '/nottingham/fencing' }] });
    expect(await tell(21)).toBeNull();
  });
});

describe('the deadline on Google’s own requests', () => {
  /** Google as a stand-in that records when each request starts and ends, and answers after a delay. */
  function slowGoogle(delays: { token: number; inspect: number }, obeysAbort = true) {
    const google = fakeGoogle({});
    const seen: Array<{ what: 'token' | 'inspect'; start: number; end: number | null; aborted: boolean }> =
      [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const what: 'token' | 'inspect' = String(input).includes('urlInspection') ? 'inspect' : 'token';
      const entry = { what, start: Date.now(), end: null as number | null, aborted: false };
      seen.push(entry);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, delays[what]);
        if (!obeysAbort && what === 'token') return;
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          entry.aborted = true;
          reject(init.signal!.reason);
        });
      });
      entry.end = Date.now();
      return google.fetchImpl(input, init);
    };
    return { fetchImpl, seen };
  }
  const clientWith = (fetchImpl: typeof fetch) =>
    searchConsoleFromEnv(
      { SEARCH_CONSOLE_SERVICE_ACCOUNT: account, SEARCH_CONSOLE_SITE: 'sc-domain:handy.example.invalid' },
      fetchImpl,
    )!;
  const pages = fakeWebsite(ORIGIN, { '/': {}, '/nottingham/fencing': {} });

  it('ends a slow token refresh at the cutoff and asks Google nothing after it', async () => {
    const slow = slowGoogle({ token: 2_000, inspect: 0 });
    const begun = Date.now();
    const collected = await collectPageIndexing(clientWith(slow.fetchImpl), {
      origin: ORIGIN,
      fetchImpl: pages.fetchImpl,
      budgetMs: 100,
    });
    expect(Date.now() - begun).toBeLessThan(1_000);
    expect(collected).toEqual({ rows: [], complete: false });
    expect(slow.seen.every((r) => r.what === 'token' && r.aborted)).toBe(true);
  });

  it('starts no inspection when the token arrives after the cutoff', async () => {
    const slow = slowGoogle({ token: 150, inspect: 0 }, false);
    const collected = await collectPageIndexing(clientWith(slow.fetchImpl), {
      origin: ORIGIN,
      fetchImpl: pages.fetchImpl,
      budgetMs: 60,
    });
    expect(slow.seen.filter((r) => r.what === 'inspect')).toEqual([]);
    expect(collected.rows).toEqual([]);
  });

  it('stops an inspection in flight when the worker shuts down, without waiting for Google', async () => {
    const slow = slowGoogle({ token: 0, inspect: 5_000 });
    const shutdown = new AbortController();
    setTimeout(() => shutdown.abort(), 80);
    const begun = Date.now();
    const collected = await collectPageIndexing(clientWith(slow.fetchImpl), {
      origin: ORIGIN,
      fetchImpl: pages.fetchImpl,
      signal: shutdown.signal,
    });
    expect(Date.now() - begun).toBeLessThan(1_000);
    expect(collected.complete).toBe(false);
    const inspections = slow.seen.filter((r) => r.what === 'inspect');
    expect(inspections.length).toBeGreaterThan(0);
    expect(inspections.every((r) => r.aborted)).toBe(true);
  });
});
