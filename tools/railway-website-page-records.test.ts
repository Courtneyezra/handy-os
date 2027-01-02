/**
 * Page records through the real web service (HAO-1300, part growth-page-records): a published record is
 * drawn at its path with the website's own layout, an unpublished one is gone, a record on a code page's
 * path replaces it and the code page comes back, the last good list is kept while the API is down, a thin
 * record is never drawn, a founder's preview link works only while the API still honours it, a revision is
 * version B of the service page test and nothing else, and every page has one canonical address. The API is
 * a stand-in that answers the public reads the service asks for; the renderer is the real server bundle.
 */
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  PAGE_PREVIEW_URL_PREFIX,
  SEO_THIN_CONTENT,
  pageRecordsFeedPath,
  publicWebsiteTestsPath,
  type PublicPageRecordsView,
  type PublicWebsiteTestsView,
} from '@handy-os/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startWeb } from '../deploy/railway/web.mjs';
import { buildRecordRenderer } from '../apps/website/src/build-server';
import { readSiteConfig, useSiteConfig } from '../apps/website/src/config';
import { RECORD_RENDERER } from '../apps/website/src/routes';
import { buildSite } from '../apps/website/src/site';
import { longPageDraft } from '@handy-os/contracts/testing';

const ENV = {
  WEBSITE_ADDRESS: 'site.example.invalid',
  SITE_ADDRESS: 'app.example.invalid',
  WEBSITE_BRAND_NAME: 'Invented Handy Co',
  WEBSITE_STREET_ADDRESS: '1 Example Street, Exampleton, NG1 1AA',
  WEBSITE_MAIN_NUMBER: '+447700900123',
  WEBSITE_BUSINESS_ID: '00000000-0000-4000-8000-0000000000aa',
  WEBSITE_POSTHOG_KEY: 'phc_invented',
  WEBSITE_INDEXABLE: 'true',
};
const CONFIG = readSiteConfig(ENV);
const BROWSER = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1';
// A day with no offer live, so the code pages asserted here are the standard ones.
const NO_OFFER_DAY = new Date('2027-02-15T10:00:00Z');
const TOKEN = `${'a'.repeat(8)}-aaaa-4aaa-8aaa-${'a'.repeat(12)}.4102444800000.${'s'.repeat(43)}`;

type PageRec = Pick<PublicPageRecordsView['published'][number], 'path' | 'fields'>;
interface TestView {
  published: PageRec[];
  revisions: PageRec[];
}
/** A record's id: its own for good, here worked out from its address so a test can name it. */
const idOf = (path: string, revision = false): string => {
  const hex = Buffer.from(`${revision ? 'b' : 'a'}${path}`)
    .toString('hex')
    .padEnd(32, '0')
    .slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};
let approvedAt = '2027-01-01T00:00:00.000Z';
const STARTED = '2027-01-02T00:00:00.000Z';
/** What the API's private feed says for a list: ids, when each revision was approved, and when the test started. */
const feedOf = (list: TestView): PublicPageRecordsView =>
  !Array.isArray(list.published)
    ? (list as never)
    : {
        published: list.published.map((r) => ({ id: idOf(r.path), ...r })),
        revisions: list.revisions.map((r) => ({ id: idOf(r.path, true), approvedAt, ...r })),
        serviceTestStartedAt: (feedTest === undefined ? tests.service : feedTest) ? STARTED : null,
        serviceTest: (feedTest === undefined ? tests.service : feedTest) ?? null,
      };
const fieldsOf = (suburb: string | null, patch: Record<string, unknown> = {}) => {
  const draft = longPageDraft(suburb, patch);
  if (draft.kind !== 'page') throw new Error('a page draft');
  return draft.fields;
};
const recordOf = (path: string, suburb: string | null, patch: Record<string, unknown> = {}): PageRec => ({
  path,
  fields: fieldsOf(suburb, patch),
});

let api: Server;
let web: Server;
let siteRoot: string;
let appRoot: string;
let port: number;
let view: TestView = { published: [], revisions: [] };
let apiDown = false;
let tests: PublicWebsiteTestsView['tests'] = {};
/** What the private feed says about the service test when it differs from the public settings; undefined means the same. */
let feedTest: PublicWebsiteTestsView['tests']['service'] | null | undefined;
let drawn = 0.1;
/** A read that began before a verdict, answered after it: what the API said then. */
let staleFeed: PublicPageRecordsView | null = null;
/** Holds the next feed answer until released, so a read can be in flight across a verdict. */
let holdFeed: Promise<void> | null = null;
/** What the next read of the running page tests is held until, with the answer it already has. */
let holdTests: Promise<void> | null = null;
let testsCaptured: (() => void) | null = null;
/** Called when the held read has been given its answer, so a test knows the old snapshot is taken. */
let feedCaptured: (() => void) | null = null;
let previewToken: string | null = null;
const previewFields = fieldsOf('Beeston');
const saved: Record<string, string | undefined> = {};

interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}
const send = (
  method: 'GET' | 'POST',
  path: string,
  headers: Record<string, string> = {},
  servicePort = port,
): Promise<Reply> =>
  new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port: servicePort, path, method, headers: { host: CONFIG.host, ...headers } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
const get = (path: string, headers: Record<string, string> = {}) => send('GET', path, headers);
const APP_HOST = { host: 'app.example.invalid' };
const asBrowser = (cookie = ''): Record<string, string> =>
  ({ 'user-agent': BROWSER, ...(cookie ? { cookie } : {}) }) as never;
const h1 = (reply: Reply) => /<h1>([^<]*)<\/h1>/.exec(reply.body)?.[1];
const canonicals = (reply: Reply) => reply.body.match(/<link rel="canonical"/g)?.length ?? 0;
const count = (text: string, part: string) => text.split(part).length - 1;

async function startService(options: { recordsTtlMs?: number } = {}) {
  // Zero keeps the cache out of the way for the tests that change the list between requests; the production
  // settings are the ones in the describe below.
  const service = startWeb({
    port: 0,
    root: appRoot,
    siteRoot,
    websiteHost: CONFIG.host,
    apiUrl: `http://127.0.0.1:${(api.address() as { port: number }).port}`,
    workerUrl: `http://127.0.0.1:${(api.address() as { port: number }).port}`,
    testsTtlMs: 0,
    recordsTtlMs: options.recordsTtlMs ?? 0,
    random: () => drawn,
  });
  await once(service, 'listening');
  return service;
}

beforeAll(async () => {
  for (const [name, value] of Object.entries(ENV)) {
    saved[name] = process.env[name];
    process.env[name] = value;
  }
  useSiteConfig(CONFIG);
  vi.useFakeTimers({ toFake: ['Date'], now: NO_OFFER_DAY });
  let files: Map<string, string | Uint8Array>;
  try {
    files = await buildSite();
  } finally {
    vi.useRealTimers();
  }
  siteRoot = await mkdtemp(join(tmpdir(), 'handy-site-'));
  appRoot = await mkdtemp(join(tmpdir(), 'handy-app-'));
  files.set(RECORD_RENDERER, await buildRecordRenderer());
  for (const [path, body] of files) {
    await mkdir(dirname(join(siteRoot, path)), { recursive: true });
    await writeFile(join(siteRoot, path), body);
  }
  await writeFile(join(appRoot, 'index.html'), '<main>Invented demo app</main>');
  api = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === publicWebsiteTestsPath(CONFIG.businessId)) {
      // The answer is the tests as they stand when the read arrives, released later when a test holds it.
      const answer = JSON.stringify({ tests });
      const held = holdTests;
      holdTests = null;
      if (held) testsCaptured?.();
      void (held ?? Promise.resolve()).then(() => res.end(answer));
      return;
    }
    if (req.method === 'POST' && /^\/v1\/growth\/pages\/[^/]+\/unpublish$/.test(req.url ?? '')) {
      // The founder's Unpublish, as the API answers it: the page is gone from every later read.
      // The API takes an id in any letter case.
      const id = (req.url ?? '').split('/')[4]!.toLowerCase();
      const gone = view.published.find((r) => idOf(r.path) === id)?.path;
      view = {
        published: view.published.filter((r) => r.path !== gone),
        revisions: view.revisions.filter((r) => r.path !== gone),
      };
      res.end('{"state":"unpublished"}');
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/founder/settings/website_page_tests') {
      res.end('{}');
      return;
    }
    if (req.method === 'POST' && /^\/v1\/growth\/drafts\/[^/]+\/approve$/.test(req.url ?? '')) {
      res.end('{"state":"approved"}');
      return;
    }
    if (req.url === pageRecordsFeedPath(CONFIG.businessId)) {
      const answer = staleFeed ?? feedOf(view);
      staleFeed = null;
      const held = holdFeed;
      holdFeed = null;
      if (held) feedCaptured?.();
      void (held ?? Promise.resolve()).then(() => {
        res.statusCode = apiDown ? 500 : 200;
        res.end(JSON.stringify(answer));
      });
      return;
    }
    if (req.url?.startsWith(`${pageRecordsFeedPath(CONFIG.businessId)}/preview/`)) {
      const given = decodeURIComponent(req.url.split('/preview/')[1]!);
      const honoured = previewToken === given;
      res.statusCode = honoured ? 200 : 404;
      res.end(
        JSON.stringify(honoured ? { fields: previewFields, path: '/nottingham/plumbing/beeston' } : {}),
      );
      return;
    }
    res.statusCode = 404;
    res.end();
  }).listen(0, '127.0.0.1');
  await once(api, 'listening');
  web = await startService();
  port = (web.address() as { port: number }).port;
}, 120_000);

afterAll(async () => {
  useSiteConfig(null);
  for (const [name, value] of Object.entries(saved))
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  await Promise.all([
    new Promise<void>((resolve) => web.close(() => resolve())),
    new Promise<void>((resolve) => api.close(() => resolve())),
  ]);
  await rm(siteRoot, { recursive: true });
  await rm(appRoot, { recursive: true });
});

beforeEach(() => {
  view = { published: [], revisions: [] };
  apiDown = false;
  tests = {};
  feedTest = undefined;
  drawn = 0.1;
  previewToken = null;
  approvedAt = '2027-01-01T00:00:00.000Z';
  staleFeed = null;
  holdFeed = null;
  feedCaptured = null;
  holdTests = null;
  testsCaptured = null;
});

describe('a published record', () => {
  it('answers an expired or unreadable preview with a bare page: no analytics, no referrer, not kept, not indexed', async () => {
    for (const path of [`${PAGE_PREVIEW_URL_PREFIX}${TOKEN}`, `${PAGE_PREVIEW_URL_PREFIX}not-a-token`]) {
      const reply = await get(path, asBrowser());
      expect(reply.status, path).toBe(404);
      expect(reply.body, path).not.toMatch(/posthog|<script|attribution/i);
      expect(reply.headers['cache-control'], path).toBe('private, no-store');
      expect(reply.headers['x-robots-tag'], path).toBe('noindex, nofollow');
      expect(reply.headers['referrer-policy'], path).toBe('no-referrer');
    }
  });

  it('is drawn at its path in the website’s own layout, with quote links, attribution and visit counting', async () => {
    view = { published: [recordOf('/nottingham/plumbing', null)], revisions: [] };
    const reply = await get('/nottingham/plumbing', asBrowser());
    expect(reply.status).toBe(200);
    expect(h1(reply)).toBe('Plumbing repairs in Nottingham');
    expect(canonicals(reply)).toBe(1);
    expect(reply.body).toContain(`<link rel="canonical" href="https://${CONFIG.host}/nottingham/plumbing">`);
    // The quote links carry the page and campaign the attribution reads, and the first-touch script is present.
    expect(reply.body).toContain('utm_campaign=plumbing-nottingham');
    expect(reply.body).toContain('utm_source=seo');
    // PostHog is on a live build only; this build is indexable and has a key.
    expect(reply.body).toContain('window.hsVisits={"key":"phc_invented"');
    // Facts come from the deployment through tokens: no token is left in the page.
    expect(reply.body).toContain('Invented Handy Co');
    expect(reply.body).toContain('12-month guarantee');
    expect(reply.body).not.toMatch(/\{(?:brand|guarantee|insuredAmount|place|service|city)\}/);
    expect(reply.body).toContain('<meta name="robots" content="index,follow">');
  });

  it('is gone once unpublished, and a page that never had a record is a 404', async () => {
    view = { published: [recordOf('/nottingham/plumbing', null)], revisions: [] };
    expect((await get('/nottingham/plumbing')).status).toBe(200);
    view = { published: [], revisions: [] };
    expect((await get('/nottingham/plumbing')).status).toBe(404);
  });

  it('replaces the code page at its path while published, and the code page returns when it is unpublished', async () => {
    const codeH1 = h1(await get('/nottingham/gutter-cleaning'));
    expect(codeH1).toContain('Gutter');
    view = {
      published: [
        recordOf('/nottingham/gutter-cleaning', null, {
          trade: 'guttering',
          title: 'Gutter clearing in {city}',
        }),
      ],
      revisions: [],
    };
    const replaced = await get('/nottingham/gutter-cleaning');
    expect(h1(replaced)).toBe('Gutter clearing in Nottingham');
    expect(canonicals(replaced)).toBe(1);
    view = { published: [], revisions: [] };
    expect(h1(await get('/nottingham/gutter-cleaning'))).toBe(codeH1);
  });

  it('keeps one canonical page: a record on a listed path is in the sitemap and llms.txt once', async () => {
    view = {
      published: [
        recordOf('/nottingham/gutter-cleaning', null, {
          trade: 'guttering',
          title: 'Gutter clearing in {city}',
        }),
        recordOf('/nottingham/plumbing/beeston', 'Beeston'),
      ],
      revisions: [],
    };
    const sitemap = (await get('/sitemap.xml')).body;
    expect(count(sitemap, '/nottingham/gutter-cleaning</loc>')).toBe(1);
    // A suburb record has its own words, so it is indexable and listed; code suburb pages are not.
    expect(count(sitemap, '/nottingham/plumbing/beeston</loc>')).toBe(1);
    expect(sitemap).not.toContain('/nottingham/gutter-cleaning/beeston');
    const llms = (await get('/llms.txt')).body;
    expect(count(llms, '(https://site.example.invalid/nottingham/gutter-cleaning)')).toBe(1);
    expect(count(llms, '(https://site.example.invalid/nottingham/plumbing/beeston)')).toBe(1);
    const full = (await get('/llms-full.txt')).body;
    expect(count(full, 'URL: https://site.example.invalid/nottingham/plumbing/beeston')).toBe(1);
    // Unpublished, the crawler files are the built ones again.
    view = { published: [], revisions: [] };
    expect((await get('/sitemap.xml')).body).not.toContain('plumbing/beeston');
  });

  it('draws a suburb record indexable while the code-built suburb page stays noindex', async () => {
    view = { published: [recordOf('/nottingham/plumbing/beeston', 'Beeston')], revisions: [] };
    const record = await get('/nottingham/plumbing/beeston');
    expect(record.status).toBe(200);
    expect(record.body).toContain('<meta name="robots" content="index,follow">');
    const code = await get('/nottingham/gutter-cleaning/beeston');
    expect(code.body).toContain('<meta name="robots" content="noindex,follow">');
  });

  it('is never drawn when it is thin, leaving the code page or a 404', async () => {
    const thin = recordOf('/nottingham/gutter-cleaning', null, {
      trade: 'guttering',
      sections: [{ heading: 'Short', body: 'Brief.' }],
    });
    view = {
      published: [
        thin,
        recordOf('/nottingham/plumbing', null, { sections: [{ heading: 'Short', body: 'Brief.' }] }),
      ],
      revisions: [],
    };
    expect(h1(await get('/nottingham/gutter-cleaning'))).toContain('Gutter');
    expect((await get('/nottingham/plumbing')).status).toBe(404);
    expect((await get('/sitemap.xml')).body).not.toContain('/nottingham/plumbing');
  });
});

describe('when the API does not answer', () => {
  it('keeps serving the last good copy, and every code page', async () => {
    view = { published: [recordOf('/nottingham/plumbing', null)], revisions: [] };
    expect((await get('/nottingham/plumbing')).status).toBe(200);
    apiDown = true;
    expect(h1(await get('/nottingham/plumbing'))).toBe('Plumbing repairs in Nottingham');
    expect((await get('/nottingham/handyman')).status).toBe(200);
  });

  it('serves every code page and no record from a service that never heard from it', async () => {
    apiDown = true;
    const fresh = await startService();
    try {
      const freshPort = (fresh.address() as { port: number }).port;
      const reply = await new Promise<Reply>((resolve, reject) => {
        const req = request(
          {
            host: '127.0.0.1',
            port: freshPort,
            path: '/nottingham/handyman',
            headers: { host: CONFIG.host },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () =>
              resolve({
                status: res.statusCode ?? 0,
                headers: res.headers,
                body: Buffer.concat(chunks).toString('utf8'),
              }),
            );
          },
        );
        req.on('error', reject);
        req.end();
      });
      expect(reply.status).toBe(200);
      expect(reply.body).toContain('<h1>');
    } finally {
      await new Promise<void>((resolve) => fresh.close(() => resolve()));
    }
  });
});

describe('the founder’s preview link', () => {
  it('draws the draft with noindex while the API honours the link, and 404s once it does not', async () => {
    previewToken = TOKEN;
    const shown = await get(`${PAGE_PREVIEW_URL_PREFIX}${TOKEN}`);
    expect(shown.status).toBe(200);
    expect(shown.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(shown.headers['cache-control']).toBe('private, no-store');
    expect(shown.body).toContain('<meta name="robots" content="noindex,follow">');
    expect(h1(shown)).toBe('Plumbing repairs in Beeston');
    previewToken = null;
    expect((await get(`${PAGE_PREVIEW_URL_PREFIX}${TOKEN}`)).status).toBe(404);
    // A token that is not shaped like one never reaches the API.
    expect((await get(`${PAGE_PREVIEW_URL_PREFIX}not-a-token`)).status).toBe(404);
  });
});

describe('page tests over records: version B', () => {
  const published = (): PageRec => recordOf('/nottingham/plumbing', null);
  const revision = (): PageRec =>
    recordOf('/nottingham/plumbing', null, { title: 'Plumbing, fixed properly in {city}' });

  it('places a visitor by the test in the records snapshot, not by the public settings, when the two disagree', async () => {
    view = { published: [published()], revisions: [revision()] };
    // The public settings would draw this visitor into version A; the snapshot's test locks everyone to version B.
    tests = { service: { state: 'running', share: 50, lockedTo: 'standard' } };
    feedTest = { state: 'locked', share: 50, lockedTo: 'price-first' };
    drawn = 0.9;
    const b = await get('/nottingham/plumbing', asBrowser());
    expect(h1(b)).toBe('Plumbing, fixed properly in Nottingham');
    // The other way round: the public settings would draw version B, the snapshot locks to version A.
    tests = { service: { state: 'running', share: 50, lockedTo: 'standard' } };
    feedTest = { state: 'locked', share: 50, lockedTo: 'standard' };
    drawn = 0.1;
    const a = await get('/nottingham/plumbing', asBrowser());
    expect(h1(a)).toBe('Plumbing repairs in Nottingham');
  });

  it('shows a held revision only to a visitor a running service test places in version B', async () => {
    view = { published: [published()], revisions: [revision()] };
    // Test off: nobody sees the revision, and the page is untagged.
    const off = await get('/nottingham/plumbing', asBrowser());
    expect(h1(off)).toBe('Plumbing repairs in Nottingham');
    expect(off.body).toContain('<meta name="hs-page-version" content="">');
    // Test running, a visitor drawn into version B sees the revision, tagged.
    tests = { service: { state: 'running', share: 50, lockedTo: 'standard' } };
    drawn = 0.1;
    const b = await get('/nottingham/plumbing', asBrowser());
    expect(h1(b)).toBe('Plumbing, fixed properly in Nottingham');
    expect(b.body).toContain('<meta name="hs-page-version" content="service-price-first">');
    expect(b.headers['cache-control']).toBe('private, no-store');
    // A visitor drawn into version A sees the page, tagged as the standard version of the test.
    drawn = 0.9;
    const a = await get('/nottingham/plumbing', asBrowser());
    expect(h1(a)).toBe('Plumbing repairs in Nottingham');
    expect(a.body).toContain('<meta name="hs-page-version" content="service-standard">');
    // A bot is never placed.
    const bot = await get('/nottingham/plumbing', { 'user-agent': 'Googlebot/2.1' });
    expect(h1(bot)).toBe('Plumbing repairs in Nottingham');
    expect(bot.body).toContain('<meta name="hs-page-version" content="">');
  });

  it('shows a revision approved after the test was stopped to nobody, until the next start from the who-books screen', async () => {
    view = { published: [published()], revisions: [revision()] };
    tests = { service: { state: 'running', share: 50, lockedTo: 'standard' } };
    // The test started on 2 January; this revision was approved on 3 January, after it was stopped and started again later.
    approvedAt = '2027-01-03T00:00:00.000Z';
    const reply = await get('/nottingham/plumbing', asBrowser());
    expect(h1(reply)).toBe('Plumbing in Nottingham: a fixed price before you book');
    expect(reply.body).not.toContain('Plumbing, fixed properly');
  });

  it('shows the price-first opening of a record with no revision to a visitor in version B', async () => {
    view = { published: [published()], revisions: [] };
    tests = { service: { state: 'running', share: 50, lockedTo: 'standard' } };
    const b = await get('/nottingham/plumbing', asBrowser());
    expect(h1(b)).toBe('Plumbing in Nottingham: a fixed price before you book');
  });
});

describe('with the cache settings production runs', () => {
  let live: Server;
  let livePort: number;
  // A service each, so one test's warm list or failed read is not the next one's.
  beforeEach(async () => {
    live = await startService({ recordsTtlMs: 60_000 });
    livePort = (live.address() as { port: number }).port;
  });
  afterEach(() => new Promise<void>((resolve) => live.close(() => resolve())));
  const at = (path: string, headers: Record<string, string> = {}) => send('GET', path, headers, livePort);

  it('takes a page down at once when the founder unpublishes it through the service, though the list was warm', async () => {
    view = { published: [recordOf('/nottingham/plumbing', null)], revisions: [] };
    expect((await at('/nottingham/plumbing')).status).toBe(200);
    expect((await at('/sitemap.xml')).body).toContain('/nottingham/plumbing</loc>');
    // The list on the API changes under a warm copy; nothing but the verdict through this service tells it.
    expect(
      (await send('POST', `/v1/growth/pages/${idOf('/nottingham/plumbing')}/unpublish`, APP_HOST, livePort))
        .status,
    ).toBe(200);
    apiDown = true;
    expect((await at('/nottingham/plumbing')).status).toBe(404);
    expect((await at('/sitemap.xml')).body).not.toContain('/nottingham/plumbing</loc>');
    expect((await at('/llms.txt')).body).not.toContain('/nottingham/plumbing)');
  });

  it('keeps every other page when one is unpublished and the API then stops answering', async () => {
    view = {
      published: [
        recordOf('/nottingham/plumbing', null),
        recordOf('/nottingham/electrical', null, { trade: 'electrical' }),
      ],
      revisions: [],
    };
    expect((await at('/nottingham/electrical')).status).toBe(200);
    expect(
      (await send('POST', `/v1/growth/pages/${idOf('/nottingham/plumbing')}/unpublish`, APP_HOST, livePort))
        .status,
    ).toBe(200);
    apiDown = true;
    expect((await at('/nottingham/plumbing')).status).toBe(404);
    expect((await at('/nottingham/electrical')).status).toBe(200);
  });

  it('takes a page down when its id is sent in capitals, though the list was warm and the API then stops answering', async () => {
    view = {
      published: [
        recordOf('/nottingham/plumbing', null),
        recordOf('/nottingham/electrical', null, { trade: 'electrical' }),
      ],
      revisions: [],
    };
    expect((await at('/nottingham/plumbing')).status).toBe(200);
    expect(
      (
        await send(
          'POST',
          `/v1/growth/pages/${idOf('/nottingham/plumbing').toUpperCase()}/unpublish`,
          APP_HOST,
          livePort,
        )
      ).status,
    ).toBe(200);
    apiDown = true;
    expect((await at('/nottingham/plumbing')).status).toBe(404);
    expect((await at('/nottingham/electrical')).status).toBe(200);
  });

  it('is not brought back by a read that began before the unpublish and answers after it', async () => {
    const list = { published: [recordOf('/nottingham/plumbing', null)], revisions: [] };
    view = list;
    expect((await at('/nottingham/plumbing')).status).toBe(200);
    // An approval makes the next request read again; that read is held while the founder unpublishes.
    expect((await send('POST', '/v1/growth/drafts/abc/approve', APP_HOST, livePort)).status).toBe(200);
    let release!: () => void;
    holdFeed = new Promise<void>((resolve) => (release = resolve));
    staleFeed = feedOf(list);
    const inFlight = at('/nottingham/plumbing');
    const unpublish = `/v1/growth/pages/${idOf('/nottingham/plumbing')}/unpublish`;
    expect((await send('POST', unpublish, APP_HOST, livePort)).status).toBe(200);
    release();
    await inFlight;
    // The old answer is not the one kept: the page stays down even when the API then does not answer.
    apiDown = true;
    expect((await at('/nottingham/plumbing')).status).toBe(404);
  });

  it('does not let an older read that answers last replace a newer one, so another page survives the outage', async () => {
    const plumbing = recordOf('/nottingham/plumbing', null);
    const electrical = recordOf('/nottingham/electrical', null, { trade: 'electrical' });
    view = { published: [plumbing], revisions: [] };
    expect((await at('/nottingham/plumbing')).status).toBe(200);
    const approve = () => send('POST', '/v1/growth/drafts/abc/approve', APP_HOST, livePort);
    // The older read is started and given its answer (one page), then held before it is delivered.
    await approve();
    let release!: () => void;
    holdFeed = new Promise<void>((resolve) => (release = resolve));
    const captured = new Promise<void>((resolve) => (feedCaptured = resolve));
    const older = at('/nottingham/plumbing');
    await captured;
    // A newer read, begun later, answers at once with two pages and is installed.
    view = { published: [plumbing, electrical], revisions: [] };
    await approve();
    expect((await at('/nottingham/electrical')).status).toBe(200);
    release();
    await older;
    apiDown = true;
    expect((await at('/nottingham/electrical')).status).toBe(200);
  });

  it('shows no stale revision to a visitor placed by a new test while the records are still being read again', async () => {
    const asVisitor = asBrowser();
    const revisionB = recordOf('/nottingham/plumbing', null, { title: 'Plumbing, fixed properly in {city}' });
    view = { published: [recordOf('/nottingham/plumbing', null)], revisions: [revisionB] };
    tests = { service: { state: 'running', share: 50, lockedTo: 'standard' } };
    drawn = 0.1;
    // The warm list holds revision A, which the first test started after it was approved.
    expect(h1(await at('/nottingham/plumbing', asVisitor))).toBe('Plumbing, fixed properly in Nottingham');
    // The founder stops that test, approves another revision and starts a new test.
    tests = {};
    approvedAt = '2027-01-03T00:00:00.000Z';
    await send('POST', '/v1/founder/settings/website_page_tests', APP_HOST, livePort);
    tests = { service: { state: 'running', share: 50, lockedTo: 'standard' } };
    await send('POST', '/v1/founder/settings/website_page_tests', APP_HOST, livePort);
    // The read that brings the new revision is in flight; a visitor arriving now sees the old list.
    let release!: () => void;
    holdFeed = new Promise<void>((resolve) => (release = resolve));
    const captured = new Promise<void>((resolve) => (feedCaptured = resolve));
    const reading = at('/nottingham/plumbing', asVisitor);
    await captured;
    // Until the new read is installed nobody is placed: the standard page, untagged and with no cookie.
    const meanwhile = await at('/nottingham/plumbing', asVisitor);
    expect(h1(meanwhile)).toBe('Plumbing repairs in Nottingham');
    expect(meanwhile.body).toContain('<meta name="hs-page-version" content="">');
    expect(meanwhile.headers['set-cookie']).toBeUndefined();
    release();
    await reading;
  });

  it('does not let a read of the page tests that began before a stop install the test it saw, so nobody is placed in a test that was stopped', async () => {
    const asVisitor = asBrowser();
    // A code page: the page tests of a code-built page are read apart from any record.
    view = { published: [], revisions: [] };
    tests = { service: { state: 'running', share: 50, lockedTo: 'standard' } };
    drawn = 0.1;
    // A change of the tests starts a new generation; the read that follows is held with the running test it saw.
    await send('POST', '/v1/founder/settings/website_page_tests', APP_HOST, livePort);
    let release!: () => void;
    holdTests = new Promise<void>((resolve) => (release = resolve));
    const captured = new Promise<void>((resolve) => (testsCaptured = resolve));
    const reading = at('/nottingham/handyman', asVisitor);
    await captured;
    // The founder stops the test while that read is on its way.
    tests = {};
    await send('POST', '/v1/founder/settings/website_page_tests', APP_HOST, livePort);
    release();
    // The visitor who was waiting is shown the standard page, and so is the next one: the old answer was dropped.
    expect((await reading).body).toContain('<meta name="hs-page-version" content="">');
    const next = await at('/nottingham/handyman', asBrowser());
    expect(next.body).toContain('<meta name="hs-page-version" content="">');
  });

  it('asks the caches to revalidate the crawler files too while no record is published', async () => {
    view = { published: [], revisions: [] };
    for (const path of ['/sitemap.xml', '/llms.txt', '/llms-full.txt'])
      expect((await at(path)).headers['cache-control'], path).toBe('public, max-age=0, must-revalidate');
  });

  it('asks the caches in front of it to revalidate a page that a record can replace, not to keep it for a minute', async () => {
    view = { published: [recordOf('/nottingham/plumbing', null)], revisions: [] };
    for (const path of ['/nottingham/plumbing', '/nottingham/gutter-cleaning', '/sitemap.xml', '/llms.txt'])
      expect((await at(path)).headers['cache-control']).toBe('public, max-age=0, must-revalidate');
  });
});

describe('one address, however it is written', () => {
  it.each([
    '/nottingham/plumbing/',
    '/nottingham//plumbing',
    '/nottingham/plumbing/index.html',
    '/nottingham/plumbing/index.html/',
    '/nottingham/plumbing//index.html//',
    '/nottingham/%70lumbing',
  ])('draws the record for %s, never the page beneath it', async (path) => {
    view = { published: [recordOf('/nottingham/plumbing', null)], revisions: [] };
    const reply = await get(path);
    expect(reply.status).toBe(200);
    expect(h1(reply)).toBe('Plumbing repairs in Nottingham');
  });

  it.each([
    '/nottingham/gutter-cleaning/',
    '/nottingham/gutter-cleaning/index.html',
    '/nottingham/gutter-cleaning/index.html/',
  ])('draws a record on a code page’s path for %s', async (path) => {
    view = {
      published: [
        recordOf('/nottingham/gutter-cleaning', null, { trade: 'guttering', title: 'Own words in {city}' }),
      ],
      revisions: [],
    };
    expect(h1(await get(path))).toBe('Own words in Nottingham');
  });
});

describe('an answer that cannot be used', () => {
  it('keeps the last good list and every page when the API sends something that is not a list', async () => {
    view = { published: [recordOf('/nottingham/plumbing', null)], revisions: [] };
    expect((await get('/nottingham/plumbing')).status).toBe(200);
    view = { published: [{ path: '../etc', fields: {} }], revisions: [] } as never;
    expect(h1(await get('/nottingham/plumbing'))).toBe('Plumbing repairs in Nottingham');
    expect((await get('/nottingham/handyman')).status).toBe(200);
    view = { nonsense: true } as never;
    expect(h1(await get('/nottingham/plumbing'))).toBe('Plumbing repairs in Nottingham');
  });

  it('draws the published page to a visitor in version B when the revision cannot be drawn', async () => {
    view = {
      published: [recordOf('/nottingham/plumbing', null)],
      revisions: [
        recordOf('/nottingham/plumbing', null, { sections: [{ heading: 'Short', body: 'Brief.' }] }),
      ],
    };
    tests = { service: { state: 'running', share: 50, lockedTo: 'standard' } };
    const reply = await get('/nottingham/plumbing', asBrowser());
    expect(reply.status).toBe(200);
    expect(h1(reply)).toBe('Plumbing in Nottingham: a fixed price before you book');
  });
});

describe('the pages a record links to', () => {
  // The page's body, which the thin-content guard measures; the shared header and footer links are not counted.
  const links = (reply: Reply) =>
    [...(/<main>([\s\S]*)<\/main>/.exec(reply.body)?.[1] ?? '').matchAll(/href="(\/[^"#?]*)"/g)]
      .map((m) => m[1]!)
      .filter((href) => href !== '/');

  it.each([
    ['a trade the code has no page for', '/nottingham/shelving', 'shelving', null],
    ['a suburb of such a trade', '/nottingham/shelving/beeston', 'shelving', 'Beeston'],
    ['a code-built trade in a suburb', '/nottingham/plumbing/beeston', 'plumbing', 'Beeston'],
  ])('lead only to pages that exist, for %s', async (_name, path, trade, suburb) => {
    view = { published: [recordOf(path, suburb, { trade })], revisions: [] };
    const page = await get(path);
    expect(page.status).toBe(200);
    expect(new Set(links(page)).size).toBeGreaterThanOrEqual(SEO_THIN_CONTENT.minInternalLinks);
    for (const href of new Set(links(page))) {
      if (href === path) continue;
      const target = await get(href);
      expect(target.status, `${href} from ${path}`).toBe(200);
    }
  });
});

describe('the founder’s preview, analytics and referrers', () => {
  it('carries no visit counting and no attribution script, and sends no referrer, where a live page carries both', async () => {
    view = { published: [recordOf('/nottingham/plumbing/beeston', 'Beeston')], revisions: [] };
    const liveReply = await get('/nottingham/plumbing/beeston', asBrowser());
    expect(liveReply.body).toContain('window.hsVisits=');
    previewToken = TOKEN;
    const shown = await get(`${PAGE_PREVIEW_URL_PREFIX}${TOKEN}`, asBrowser());
    expect(shown.status).toBe(200);
    expect(shown.body).not.toContain('posthog');
    expect(shown.body).not.toContain('hs-touch');
    expect(shown.headers['referrer-policy']).toBe('no-referrer');
  });

  it('accepts a link that names the founder’s kept edit by a short fourth part, and hands it to the API whole', async () => {
    const longer = `${TOKEN}.${'A'.repeat(22)}`;
    previewToken = longer;
    expect((await get(`${PAGE_PREVIEW_URL_PREFIX}${longer}`)).status).toBe(200);
    // The same link with its edit cut off is another link, which the API does not honour.
    expect((await get(`${PAGE_PREVIEW_URL_PREFIX}${TOKEN}`)).status).toBe(404);
    // A fourth part that is not a kept edit's name never reaches the API.
    expect((await get(`${PAGE_PREVIEW_URL_PREFIX}${TOKEN}.${'A'.repeat(40)}`)).status).toBe(404);
  });
});

describe('what the app’s address does not give away', () => {
  it.each([
    ['the website', {}],
    ['the app', APP_HOST],
  ])('serves no page list, held revision or preview from %s', async (_name, headers) => {
    view = {
      published: [recordOf('/nottingham/plumbing', null)],
      revisions: [recordOf('/nottingham/plumbing', null, { title: 'Secret revision in {city}' })],
    };
    previewToken = TOKEN;
    for (const path of [
      pageRecordsFeedPath(CONFIG.businessId),
      `${pageRecordsFeedPath(CONFIG.businessId)}/preview/${TOKEN}`,
    ]) {
      const reply = await get(path, headers);
      expect(reply.body, path).not.toContain('Secret revision');
      expect(reply.body, path).not.toContain('"published"');
      expect(reply.headers['content-type'] ?? '', path).not.toContain('json');
    }
  });
});

describe('the server bundle', () => {
  it('is never served by its address', async () => {
    expect((await get('/_server/records.mjs')).status).toBe(404);
    expect((await get('/_server')).status).toBe(404);
  });
});
