/**
 * Intent: HAO-1300's page-records part, across its processes. The real API (over an embedded Postgres) answers
 * the real web service, which keeps its list of pages for the minute production keeps it: a founder's
 * approval shows the page at its address at once, Unpublish takes it and its crawler listings down at once,
 * an approval of a new version is refused while a page test runs, the preview shows the founder's unsaved
 * words and counts no visit, and the app's address and the website's give no one the page list.
 */
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  agentActor,
  partyActor,
  BUSINESS_HEADER,
  PAGE_PREVIEW_URL_PREFIX,
  pageRecordsFeedPath,
  pagePreviewFeedPath,
  systemActor,
  type PagePreviewLink,
  type PageRecordsView,
} from '@handy-os/contracts';
import { longPageDraft } from '@handy-os/contracts/testing';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { eq } from 'drizzle-orm';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { saveGrowthDraft, signPagePreview } from '@handy-os/orchestration';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../apps/api/src/app';
import { previewSettingEdit, saveSettingEdit } from '../apps/api/src/founder-setting-edits';
import { startWeb } from '../deploy/railway/web.mjs';
import { buildRecordRenderer } from '../apps/website/src/build-server';
import { readSiteConfig, useSiteConfig } from '../apps/website/src/config';
import { RECORD_RENDERER } from '../apps/website/src/routes';
import { buildSite } from '../apps/website/src/site';

const NOW = new Date('2026-12-08T10:00:00Z');
const NO_OFFER_DAY = new Date('2027-02-15T10:00:00Z');
const APP_HOST = 'app.example.invalid';
const WEBSITE_HOST = 'site.example.invalid';
const BROWSER = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1';

let t: TestDatabase;
let seeded: SeededBusinesses;
let api: Server;
let web: Server;
let siteRoot: string;
let appRoot: string;
let webPort: number;
let apiPort: number;
let config: ReturnType<typeof readSiteConfig>;
const saved: Record<string, string | undefined> = {};

interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}
const send = (
  port: number,
  method: 'GET' | 'POST',
  path: string,
  headers: Record<string, string> = {},
  body?: unknown,
): Promise<Reply> =>
  new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        headers: {
          host: WEBSITE_HOST,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...headers,
        },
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
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
const page = (path: string, headers: Record<string, string> = {}) =>
  send(webPort, 'GET', path, { 'user-agent': BROWSER, ...headers });
/** The founder's call, as the app's own address carries it through the web service to the API. */
const founder = (method: 'GET' | 'POST', path: string, body?: unknown) =>
  send(
    webPort,
    method,
    path,
    { host: APP_HOST, authorization: 'Bearer owner', [BUSINESS_HEADER]: seeded.first.businessId },
    method === 'POST' ? (body ?? {}) : undefined,
  );
const h1 = (reply: Reply) => /<h1>([^<]*)<\/h1>/.exec(reply.body)?.[1];

const saveDraft = async (suburb: string | null, patch: Record<string, unknown>, key: string) =>
  (
    await withBusiness(t.db, seeded.first, (scope) =>
      saveGrowthDraft(scope, {
        draft: longPageDraft(suburb, patch),
        reason: {
          figures: [
            { source: 'paid_jobs_by_page', label: 'Paid jobs', value: 1, jobIds: [seeded.first.jobId] },
          ],
        },
        by: agentActor('handy'),
        now: NOW,
        idempotencyKey: key,
      }),
    )
  ).id;

/**
 * The who-books screen's start, stop or lock. Through the web service, it is seen by that service at once;
 * through the database alone, as another instance of it would be, the service has its minute-old copy.
 */
async function setServiceTest(
  state: 'off' | 'running' | 'locked',
  share = 50,
  through: 'service' | 'database' = 'service',
) {
  const edit = {
    home: { state: 'off', share: 50, lockedTo: 'standard' },
    city: { state: 'off', share: 50, lockedTo: 'standard' },
    service: { state, share, lockedTo: state === 'locked' ? 'price-first' : 'standard' },
  };
  if (through === 'service') {
    const previewed = await founder('POST', '/v1/founder/settings/website_page_tests/preview', edit);
    expect(previewed.status).toBe(200);
    const saved = await founder('POST', '/v1/founder/settings/website_page_tests', {
      edit,
      previewKey: (JSON.parse(previewed.body) as { previewKey: string }).previewKey,
    });
    expect(saved.status).toBe(200);
  } else {
    await withBusiness(t.db, seeded.first, async (scope) => {
      const { previewKey } = await previewSettingEdit(scope, 'website_page_tests', edit);
      await saveSettingEdit(scope, 'website_page_tests', {
        edit,
        previewKey,
        by: partyActor(seeded.first.parties.owner),
      });
    });
  }
  // The database stamps the change with the wall clock, so a later approval is later than this start.
  await new Promise((resolve) => setTimeout(resolve, 15));
}

/** What the next read of the page list on the private network is held until, so a read can be in flight across a verdict. */
let holdFeed: Promise<void> | null = null;
/** Called once a held read has the API's answer in hand, so a test knows which snapshot the read holds. */
let feedCaptured: (() => void) | null = null;
let apiDown = false;
/** Requests that carried a public visitor's marker header: a proxy forwards a request's headers, the web service's own reads do not. */
const forwarded: string[] = [];
/** The page draft the preview tests keep waiting. */
let waitingPreview: string;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  const env = {
    WEBSITE_ADDRESS: WEBSITE_HOST,
    SITE_ADDRESS: APP_HOST,
    WEBSITE_BRAND_NAME: 'Invented Handy Co',
    WEBSITE_STREET_ADDRESS: '1 Example Street, Exampleton, NG1 1AA',
    WEBSITE_MAIN_NUMBER: '+447700900123',
    WEBSITE_BUSINESS_ID: seeded.first.businessId,
    WEBSITE_POSTHOG_KEY: 'phc_invented',
    WEBSITE_INDEXABLE: 'true',
  };
  for (const [name, value] of Object.entries(env)) {
    saved[name] = process.env[name];
    process.env[name] = value;
  }
  config = readSiteConfig(env);
  useSiteConfig(config);
  await withBusiness(t.db, seeded.first, (scope) =>
    linkLogin(scope, {
      partyId: seeded.first.parties.owner,
      provider: 'clerk',
      subject: 'user_owner_one',
      by: systemActor('test'),
    }),
  );

  vi.useFakeTimers({ toFake: ['Date'], now: NO_OFFER_DAY });
  let files: Map<string, string | Uint8Array>;
  try {
    files = await buildSite();
  } finally {
    vi.useRealTimers();
  }
  siteRoot = await mkdtemp(join(tmpdir(), 'handy-journey-site-'));
  appRoot = await mkdtemp(join(tmpdir(), 'handy-journey-app-'));
  files.set(RECORD_RENDERER, await buildRecordRenderer());
  for (const [path, body] of files) {
    await mkdir(dirname(join(siteRoot, path)), { recursive: true });
    await writeFile(join(siteRoot, path), body);
  }
  await writeFile(join(appRoot, 'index.html'), '<main>Invented demo app</main>');

  const app = createApp({
    auth: {
      db: t.db,
      provider: createStubAuthProvider({
        owner: {
          provider: 'clerk',
          subject: 'user_owner_one',
          expiresAt: new Date(NOW.getTime() + 7 * 24 * 3_600_000),
        },
      }),
      clerkWebhookSigningSecret: null,
      now: () => NOW,
    },
    pagePreview: { secret: 'a-preview-key-for-tests-only', websiteOrigin: `https://${WEBSITE_HOST}` },
  });
  // The API as the web service reaches it over the private network: a plain HTTP server over the app.
  api = createServer((req, res) => {
    const marker = req.headers['x-public-probe'];
    if (typeof marker === 'string') forwarded.push(`${marker} ${req.url ?? ''}`);
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers))
        if (typeof value === 'string') headers.set(name, value);
      const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
      void Promise.resolve(
        app.fetch(
          new Request(`https://api.example.invalid${req.url}`, {
            method: req.method,
            headers,
            ...(hasBody ? { body: Buffer.concat(chunks) } : {}),
          }),
        ),
      ).then(async (answer: Response) => {
        const held = req.url?.startsWith('/internal/v1/website-pages/') ? holdFeed : null;
        if (held) {
          holdFeed = null;
          feedCaptured?.();
          feedCaptured = null;
        }
        await held;
        if (apiDown && req.url?.startsWith('/internal/')) {
          res.writeHead(503);
          res.end();
          return;
        }
        res.writeHead(answer.status, Object.fromEntries(answer.headers));
        res.end(Buffer.from(await answer.arrayBuffer()));
      });
    });
  }).listen(0, '127.0.0.1');
  await once(api, 'listening');
  apiPort = (api.address() as { port: number }).port;
  // The cache settings production runs: the defaults of the web service, not zero.
  web = startWeb({
    port: 0,
    root: appRoot,
    siteRoot,
    websiteHost: WEBSITE_HOST,
    apiUrl: `http://127.0.0.1:${apiPort}`,
    workerUrl: `http://127.0.0.1:${apiPort}`,
  });
  await once(web, 'listening');
  webPort = (web.address() as { port: number }).port;
  // The first record page loads the renderer bundle and the first founder call warms the API; both happen here,
  // under the hook's long limit, not inside the first test's.
  await send(webPort, 'GET', '/nottingham/plumbing', { 'user-agent': BROWSER });
  await founder('GET', '/v1/growth/pages');
}, 240_000);

afterAll(async () => {
  useSiteConfig(null);
  for (const [name, value] of Object.entries(saved))
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  await Promise.all([
    new Promise<void>((resolve) => (web ? web.close(() => resolve()) : resolve())),
    new Promise<void>((resolve) => (api ? api.close(() => resolve()) : resolve())),
  ]);
  await rm(siteRoot, { recursive: true, force: true });
  await rm(appRoot, { recursive: true, force: true });
  await t?.close();
});

describe('from the founder’s yes to the page on the website, and back', () => {
  let pageId: string;

  it('serves nothing at the address until the founder approves, and the page at once when they do', async () => {
    expect((await page('/nottingham/plumbing')).status).toBe(404);
    // The list is warm now; only the approval through this service moves it.
    const draft = await saveDraft(null, {}, 'journey-page');
    const approved = await founder('POST', `/v1/growth/drafts/${draft}/approve`);
    expect(approved.status).toBe(200);
    const shown = await page('/nottingham/plumbing');
    expect(shown.status).toBe(200);
    expect(h1(shown)).toBe('Plumbing repairs in Nottingham');
    expect(shown.headers['cache-control']).toBe('public, max-age=0, must-revalidate');
    expect(shown.body).toContain('window.hsVisits={"key":"phc_invented"');
    expect((await page('/sitemap.xml')).body).toContain('/nottingham/plumbing</loc>');
    const listed = JSON.parse((await founder('GET', '/v1/growth/pages')).body) as PageRecordsView;
    pageId = listed.live.find((r) => r.path === '/nottingham/plumbing')!.id;
  });

  it('refuses a new version of that page while its page test runs, and keeps the page and the test', async () => {
    await setServiceTest('running', 0);
    const draft = await saveDraft(null, { title: 'Plumbers in {city}, fixed properly' }, 'journey-revision');
    const refused = await founder('POST', `/v1/growth/drafts/${draft}/approve`);
    expect(refused.status).toBe(409);
    expect(JSON.parse(refused.body)).toMatchObject({ error: 'page_test_running' });
    expect(h1(await page('/nottingham/plumbing'))).toBe('Plumbing repairs in Nottingham');
    // A suburb has no page test, so it still goes live; the waiting version waits until the test is off.
    const suburb = await saveDraft('Beeston', {}, 'journey-suburb');
    expect((await founder('POST', `/v1/growth/drafts/${suburb}/approve`)).status).toBe(200);
    expect(h1(await page('/nottingham/plumbing/beeston'))).toBe('Plumbing repairs in Beeston');
    await setServiceTest('off');
    expect((await founder('POST', `/v1/growth/drafts/${draft}/approve`)).status).toBe(200);
  });

  it('shows the founder’s unsaved words in a preview that counts no visit and is kept out of search', async () => {
    waitingPreview = await saveDraft('Gedling', {}, 'journey-preview');
    const waiting = waitingPreview;
    const made = await founder('POST', `/v1/growth/drafts/${waiting}/preview`, {
      draft: longPageDraft('Gedling', { title: 'Typed but not saved in {place}' }),
    });
    expect(made.status).toBe(200);
    const link = JSON.parse(made.body) as PagePreviewLink;
    const path = link.url.slice(link.url.indexOf(PAGE_PREVIEW_URL_PREFIX));
    const shown = await page(path);
    expect(shown.status).toBe(200);
    expect(h1(shown)).toBe('Typed but not saved in Gedling');
    expect(shown.body).not.toContain('posthog');
    expect(shown.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(shown.headers['referrer-policy']).toBe('no-referrer');
    // An expired or unreadable link of the same shape is a bare page, with nothing that counts the visit.
    const gone = await page(`${PAGE_PREVIEW_URL_PREFIX}${path.split('.').slice(0, 3).join('.')}x`);
    expect(gone.status).toBe(404);
    expect(gone.body).not.toContain('posthog');
    expect(gone.headers['referrer-policy']).toBe('no-referrer');
    expect(gone.headers['cache-control']).toBe('private, no-store');
    // The page itself is not live: a preview publishes nothing.
    expect((await page('/nottingham/plumbing/gedling')).status).toBe(404);
    // The API takes the draft's id in capitals and signs it in lower case, so the website opens the link.
    const capitals = await founder('POST', `/v1/growth/drafts/${waiting.toUpperCase()}/preview`, {
      draft: longPageDraft('Gedling', { title: 'Typed in capitals in {place}' }),
    });
    expect(capitals.status).toBe(200);
    const capitalLink = JSON.parse(capitals.body) as PagePreviewLink;
    expect(capitalLink.url).toContain(`${PAGE_PREVIEW_URL_PREFIX}${waiting.toLowerCase()}.`);
    const capitalShown = await page(capitalLink.url.slice(capitalLink.url.indexOf(PAGE_PREVIEW_URL_PREFIX)));
    expect(capitalShown.status).toBe(200);
    expect(h1(capitalShown)).toBe('Typed in capitals in Gedling');
  });

  it('serves the ordinary pages of the site as it did, counting the visit on the live site', async () => {
    for (const path of ['/', '/nottingham', '/nottingham/handyman']) {
      const shown = await page(path);
      expect(shown.status, path).toBe(200);
      expect(shown.body, path).toContain('window.hsVisits={"key":"phc_invented"');
    }
  });

  it('refuses an expired link through the website with a bare page, whoever holds it', async () => {
    const waiting = waitingPreview;
    // Signed with the API's own key two days and an hour before the API's clock.
    const { token } = signPagePreview(
      'a-preview-key-for-tests-only',
      seeded.first.businessId,
      waiting,
      new Date(NOW.getTime() - 49 * 3_600_000),
    );
    const expired = await page(`${PAGE_PREVIEW_URL_PREFIX}${token}`);
    expect(expired.status).toBe(404);
    expect(expired.body).not.toContain('posthog');
    expect(expired.headers['cache-control']).toBe('private, no-store');
    const live = await page(
      `${PAGE_PREVIEW_URL_PREFIX}${signPagePreview('a-preview-key-for-tests-only', seeded.first.businessId, waiting, NOW).token}`,
    );
    expect(live.status).toBe(200);
  });

  it('opens the preview of the longest edit through the website, plain words and heavy three-byte text alike, by a short link', async () => {
    const waiting = waitingPreview;
    // Words that do not compress, with no vowel, so none is one the content checks refuse.
    let seed = 11;
    const noise = (length: number) => {
      let out = '';
      while (out.length < length) {
        seed = (seed * 1103515245 + 12345) % 2 ** 31;
        out += `${[0, 1, 2, 3, 4, 5].map((n) => 'bcdfhjklmnpqrstvwxz'[Math.floor(seed / 19 ** n) % 19]).join('')} `;
      }
      return out.slice(0, length).trim();
    };
    const sections = (count: number, length: number) =>
      Array.from({ length: count }, (_, i) => ({ heading: `Part ${'abcdef'[i]}`, body: noise(length) }));
    // The longest draft of plain words: its link is as long as a link gets, and the website still opens it.
    const full = await founder('POST', `/v1/growth/drafts/${waiting}/preview`, {
      draft: longPageDraft('Gedling', {
        intro: noise(800),
        benefits: Array.from({ length: 6 }, () => noise(200)),
        sections: sections(6, 1200),
        faq: Array.from({ length: 5 }, () => ({ q: noise(140), a: noise(600) })),
      }),
    });
    expect(full.status).toBe(200);
    const link = JSON.parse(full.body) as PagePreviewLink;
    const shown = await page(link.url.slice(link.url.indexOf(PAGE_PREVIEW_URL_PREFIX)));
    expect(shown.status).toBe(200);
    expect(shown.body).toContain('Part a');
    // Four-character words, spaced, so the draft still passes the word counts; every character is three bytes.
    const hanzi = (length: number) => {
      const out: string[] = [];
      for (let used = 0; used < length; used += 5) {
        out.push(
          Array.from({ length: 4 }, () => {
            seed = (seed * 1103515245 + 12345) % 2 ** 31;
            return String.fromCodePoint(0x4e00 + (seed % 20_000));
          }).join(''),
        );
      }
      return out.join(' ');
    };
    const heavy = await founder('POST', `/v1/growth/drafts/${waiting}/preview`, {
      draft: longPageDraft('Gedling', {
        intro: hanzi(800),
        benefits: Array.from({ length: 6 }, () => hanzi(200)),
        sections: Array.from({ length: 6 }, (_, i) => ({
          heading: `Part ${'abcdef'[i]}`,
          body: hanzi(1200),
        })),
        faq: Array.from({ length: 5 }, () => ({ q: hanzi(140), a: hanzi(600) })),
      }),
    });
    expect(heavy.status).toBe(200);
    const heavyLink = JSON.parse(heavy.body) as PagePreviewLink;
    expect(heavyLink.url.length).toBeLessThan(300);
    const heavyShown = await page(heavyLink.url.slice(heavyLink.url.indexOf(PAGE_PREVIEW_URL_PREFIX)));
    expect(heavyShown.status).toBe(200);
    expect(heavyShown.body).toContain('Part a');
    expect(heavyShown.headers['cache-control']).toBe('private, no-store');
  });

  it('counts nothing on a staging site: a live record, a successful preview and a failed one draw with no analytics', async () => {
    const stagingRoot = await mkdtemp(join(tmpdir(), 'handy-journey-staging-'));
    // The pages themselves are the staging build's: no analytics script and noindex, as a staging deploy writes them.
    useSiteConfig(
      readSiteConfig({
        WEBSITE_ADDRESS: WEBSITE_HOST,
        SITE_ADDRESS: APP_HOST,
        WEBSITE_BRAND_NAME: 'Invented Handy Co',
        WEBSITE_STREET_ADDRESS: '1 Example Street, Exampleton, NG1 1AA',
        WEBSITE_MAIN_NUMBER: '+447700900123',
        WEBSITE_BUSINESS_ID: seeded.first.businessId,
        WEBSITE_INDEXABLE: 'false',
        // A key is set: staging counts nothing because it is staging, not because no key was given.
        WEBSITE_POSTHOG_KEY: 'phc_invented',
      }),
    );
    vi.useFakeTimers({ toFake: ['Date'], now: NO_OFFER_DAY });
    let stagingFiles: Map<string, string | Uint8Array>;
    try {
      stagingFiles = await buildSite();
    } finally {
      vi.useRealTimers();
      useSiteConfig(config);
    }
    for (const [path, body] of stagingFiles) {
      await mkdir(dirname(join(stagingRoot, path)), { recursive: true });
      await writeFile(join(stagingRoot, path), body);
    }
    // The renderer bundle is the one file the site build does not write; a copy, so the staging service loads
    // its own renderer with its own settings and never the live service's.
    await cp(join(siteRoot, RECORD_RENDERER), join(stagingRoot, RECORD_RENDERER));
    const was = { key: process.env.WEBSITE_POSTHOG_KEY, indexable: process.env.WEBSITE_INDEXABLE };
    process.env.WEBSITE_POSTHOG_KEY = 'phc_invented';
    process.env.WEBSITE_INDEXABLE = 'false';
    const staging = startWeb({
      port: 0,
      root: appRoot,
      siteRoot: stagingRoot,
      websiteHost: WEBSITE_HOST,
      apiUrl: `http://127.0.0.1:${apiPort}`,
      workerUrl: `http://127.0.0.1:${apiPort}`,
    });
    try {
      await once(staging, 'listening');
      const port = (staging.address() as { port: number }).port;
      const get = (path: string) => send(port, 'GET', path, { 'user-agent': BROWSER });
      // The first request loads the renderer with the staging settings; put the live ones back after it.
      const record = await get('/nottingham/plumbing/beeston');
      process.env.WEBSITE_POSTHOG_KEY = was.key;
      process.env.WEBSITE_INDEXABLE = was.indexable;
      // An ordinary page of the staging build, drawn by the service from its own files.
      const ordinary = await get('/nottingham/handyman');
      expect(ordinary.status).toBe(200);
      expect(ordinary.body).not.toContain('posthog');
      expect(ordinary.body).toContain('noindex');
      expect(record.status).toBe(200);
      expect(h1(record)).toBe('Plumbing repairs in Beeston');
      expect(record.body).not.toContain('posthog');
      expect(record.body).toContain('noindex');
      const { token } = signPagePreview(
        'a-preview-key-for-tests-only',
        seeded.first.businessId,
        waitingPreview,
        NOW,
      );
      const opened = await get(`${PAGE_PREVIEW_URL_PREFIX}${token}`);
      expect(opened.status).toBe(200);
      expect(opened.body).not.toContain('posthog');
      const failed = await get(`${PAGE_PREVIEW_URL_PREFIX}${token}x`);
      expect(failed.status).toBe(404);
      expect(failed.body).not.toContain('posthog');
    } finally {
      process.env.WEBSITE_POSTHOG_KEY = was.key;
      process.env.WEBSITE_INDEXABLE = was.indexable;
      await new Promise<void>((resolve) => staging.close(() => resolve()));
      await rm(stagingRoot, { recursive: true, force: true });
    }
  }, 120_000); // writes a whole staging site, which a loaded computer needs more than the default 30 seconds for

  it('takes the page and its listings down at once when the founder unpublishes it', async () => {
    expect((await page('/nottingham/plumbing')).status).toBe(200);
    // The full catalogue lists a page on a line of its own, `URL: <address>`; it is there before the takedown.
    const fullEntry = /^URL: \S*\/nottingham\/plumbing$/m;
    expect((await page('/llms-full.txt')).body).toMatch(fullEntry);
    const live = JSON.parse((await founder('GET', '/v1/growth/pages')).body) as PageRecordsView;
    for (const record of live.live.filter((r) => r.path === '/nottingham/plumbing'))
      expect((await founder('POST', `/v1/growth/pages/${record.id}/unpublish`)).status).toBe(200);
    expect(pageId).toBeTruthy();
    expect((await page('/nottingham/plumbing')).status).toBe(404);
    expect((await page('/sitemap.xml')).body).not.toContain('/nottingham/plumbing</loc>');
    expect((await page('/llms.txt')).body).not.toContain('/nottingham/plumbing)');
    expect((await page('/llms-full.txt')).body).not.toMatch(fullEntry);
    // The suburb page that stayed live is still there, and the list names only it.
    expect(h1(await page('/nottingham/plumbing/beeston'))).toBe('Plumbing repairs in Beeston');
  });
});

describe('a revision as version B, from a start on the who-books screen', () => {
  const REVISED = 'Plumbers in Nottingham, fixed properly';
  const visitor = () => page('/nottingham/plumbing', { cookie: '' });

  it('is shown only to a test started after it was approved, though the website had the test running warm', async () => {
    const live = await saveDraft(null, {}, 'journey-b-live');
    expect((await founder('POST', `/v1/growth/drafts/${live}/approve`)).status).toBe(200);
    // The test runs, and a visitor warms the website's copy of it.
    await setServiceTest('running', 100);
    expect(h1(await visitor())).toBe('Plumbing in Nottingham: a fixed price before you book');
    // The founder stops it and approves a new version: the website still has the old running test in hand.
    await setServiceTest('off', 50, 'database');
    const revision = await saveDraft(null, { title: `${REVISED} {city}` }, 'journey-b-revision');
    expect((await founder('POST', `/v1/growth/drafts/${revision}/approve`)).status).toBe(200);
    expect(h1(await visitor())).not.toContain('fixed properly');
    // Starting the test again from the who-books screen is what puts it in front of visitors.
    await setServiceTest('running', 100);
    expect(h1(await visitor())).toBe(`${REVISED} Nottingham`);
    await setServiceTest('off');
    expect(h1(await visitor())).toBe('Plumbing repairs in Nottingham');
  });

  it('refuses a new version while the test is locked from the database while the website has it warm and running', async () => {
    await setServiceTest('running', 100);
    // The page approved in the test above was approved before this start, so a visitor sees it as version B.
    expect(h1(await visitor())).toBe(`${REVISED} Nottingham`);
    await setServiceTest('locked', 50, 'database');
    const revision = await saveDraft(null, { title: `${REVISED} locked {city}` }, 'journey-b-locked');
    const refused = await founder('POST', `/v1/growth/drafts/${revision}/approve`);
    expect(refused.status).toBe(409);
    expect(refused.body).toContain('page_test_running');
    expect(h1(await visitor())).not.toContain('locked');
    await setServiceTest('off', 50, 'database');
    await setServiceTest('off');
  });

  it('shows every visitor the locked version when the founder locks a test the website had warm and running', async () => {
    await setServiceTest('running', 100);
    // A visitor with no cookie is placed by the running test, which sends everyone to version B at a hundred.
    expect(h1(await visitor())).toBe(`${REVISED} Nottingham`);
    await setServiceTest('locked', 50);
    // Locked to the price-first page, it is shown whatever version the visitor first drew.
    expect(h1(await page('/nottingham/plumbing', { cookie: 'hs_pt_service=standard' }))).toBe(
      `${REVISED} Nottingham`,
    );
    await setServiceTest('off');
    expect(h1(await page('/nottingham/plumbing', { cookie: 'hs_pt_service=standard' }))).toBe(
      'Plumbing repairs in Nottingham',
    );
  });
});

describe('a new test start while the website reads the records again', () => {
  const visitor = () => page('/nottingham/plumbing', { cookie: '' });

  it('shows no older version B to a visitor the new start places, until the records read after it are in', async () => {
    // The test runs and the website holds the version approved before that start.
    await setServiceTest('running', 100);
    expect(h1(await visitor())).toContain('fixed properly');
    // The founder stops it, approves another version and starts the test again.
    await setServiceTest('off');
    const second = await saveDraft(null, { title: 'Plumbers, second version in {city}' }, 'journey-restart');
    expect((await founder('POST', `/v1/growth/drafts/${second}/approve`)).status).toBe(200);
    await setServiceTest('running', 100);
    // The read that brings the new version is still on its way when another visitor arrives.
    let release!: () => void;
    holdFeed = new Promise<void>((resolve) => (release = resolve));
    const captured = new Promise<void>((resolve) => (feedCaptured = resolve));
    const reading = visitor();
    await captured;
    // Until a read after the new start is in, nobody is placed: the standard page, untagged.
    expect(h1(await visitor())).toBe('Plumbing repairs in Nottingham');
    release();
    await reading;
    expect(h1(await visitor())).toBe('Plumbers, second version in Nottingham');
    await setServiceTest('off');
  });
});

describe('a start and an approval at the same moment', () => {
  it('leaves a new version shown only if its approval came first, whichever of the two the database serves first', async () => {
    const title = 'Plumbers raced to the start in {city}';
    const revision = await saveDraft(null, { title }, 'journey-race');
    const [approval] = await Promise.all([
      founder('POST', `/v1/growth/drafts/${revision}/approve`),
      setServiceTest('running', 100),
    ]);
    const shown = (h1(await page('/nottingham/plumbing', { cookie: '' })) ?? '').includes(
      'raced to the start',
    );
    // Approved first: the start came after it, so visitors see it. Started first: the approval is refused.
    expect(approval.status === 200, approval.body).toBe(shown);
    if (approval.status !== 200) expect(approval.body).toContain('page_test_running');
    await setServiceTest('off');
  });
});

describe('a record on a code page, over real verdicts', () => {
  const CODED = '/nottingham/gutter-cleaning';
  let built: string | undefined;
  const idAt = async (path: string) =>
    (JSON.parse((await founder('GET', '/v1/growth/pages')).body) as PageRecordsView).live.find(
      (r) => r.path === path,
    )!.id;

  it('replaces the built page at once, and the built page returns when a read that began before the unpublish answers after it, with the API then gone', async () => {
    // The business has a cleared handyman who does gutters, as a draft about that trade requires.
    await withBusiness(t.db, seeded.first, async (scope) => {
      const [profile] = await scope.tx
        .update(schema.contractorProfiles)
        .set({ skills: ['plumbing', 'guttering'] })
        .where(eq(schema.contractorProfiles.businessId, scope.businessId))
        .returning({ id: schema.contractorProfiles.id, partyId: schema.contractorProfiles.partyId });
      await appendEvent(scope, {
        type: 'contractor.profile_set',
        actor: agentActor('handy'),
        subjectId: profile!.id,
        payload: { partyId: profile!.partyId },
        idempotencyKey: 'journey:skills-guttering',
      });
    });
    built = h1(await page(CODED));
    expect(built).toBeTruthy();
    const takeover = await saveDraft(
      null,
      { trade: 'guttering', title: 'Own gutter words in {city}' },
      'journey-gutter',
    );
    expect((await founder('POST', `/v1/growth/drafts/${takeover}/approve`)).status).toBe(200);
    expect(h1(await page(CODED))).toBe('Own gutter words in Nottingham');
    const codedId = await idAt(CODED);
    // Another approval makes the next read of the list start afresh; that read is held while the unpublish goes through.
    const other = await saveDraft('Arnold', {}, 'journey-arnold');
    let release!: () => void;
    holdFeed = new Promise<void>((resolve) => (release = resolve));
    const captured = new Promise<void>((resolve) => (feedCaptured = resolve));
    expect((await founder('POST', `/v1/growth/drafts/${other}/approve`)).status).toBe(200);
    const inFlight = page(CODED);
    // The old snapshot is the API's answer from before the unpublish, held until after it.
    await captured;
    expect((await founder('POST', `/v1/growth/pages/${codedId}/unpublish`)).status).toBe(200);
    release();
    await inFlight;
    apiDown = true;
    try {
      expect(h1(await page(CODED))).toBe(built);
      // Another record is not lost with the one that was taken down.
      expect(h1(await page('/nottingham/plumbing/arnold'))).toBe('Plumbing repairs in Arnold');
    } finally {
      apiDown = false;
    }
  });
});

describe('a record on a code page when reads overlap and the API then goes down', () => {
  it('keeps the takeover and a record approved after the held read began, though that read answers last', async () => {
    const CODED = '/nottingham/gutter-cleaning';
    const takeover = await saveDraft(
      null,
      { trade: 'guttering', title: 'Second gutter words in {city}' },
      'journey-gutter-again',
    );
    expect((await founder('POST', `/v1/growth/drafts/${takeover}/approve`)).status).toBe(200);
    expect(h1(await page(CODED))).toBe('Second gutter words in Nottingham');
    // A read begins and is held with the answer it has: the takeover, and no Carlton page yet.
    const mid = await saveDraft('Carlton', {}, 'journey-carlton');
    // Any verdict makes the next request read afresh; that read is the one held.
    await setServiceTest('off');
    let release!: () => void;
    holdFeed = new Promise<void>((resolve) => (release = resolve));
    const captured = new Promise<void>((resolve) => (feedCaptured = resolve));
    const older = page(CODED);
    await captured;
    // A newer read, begun after the Carlton approval, answers at once and is the one kept.
    expect((await founder('POST', `/v1/growth/drafts/${mid}/approve`)).status).toBe(200);
    expect(h1(await page('/nottingham/plumbing/carlton'))).toBe('Plumbing repairs in Carlton');
    release();
    await older;
    apiDown = true;
    try {
      expect(h1(await page(CODED))).toBe('Second gutter words in Nottingham');
      expect(h1(await page('/nottingham/plumbing/carlton'))).toBe('Plumbing repairs in Carlton');
    } finally {
      apiDown = false;
    }
  });
});

describe('who can read the page list', () => {
  it('is the web service on the private network alone, and only for the business it was asked about', async () => {
    const own = await send(apiPort, 'GET', pageRecordsFeedPath(seeded.first.businessId));
    expect(own.status).toBe(200);
    const other = await send(apiPort, 'GET', pageRecordsFeedPath(seeded.second.businessId));
    expect(JSON.parse(other.body)).toEqual({
      published: [],
      revisions: [],
      serviceTestStartedAt: null,
      serviceTest: null,
    });
    for (const host of [WEBSITE_HOST, APP_HOST]) {
      const feedUrl = pageRecordsFeedPath(seeded.first.businessId);
      const outside = await send(webPort, 'GET', feedUrl, {
        host,
        'user-agent': BROWSER,
        'x-public-probe': `feed ${host}`,
      });
      // Receipt first: what the API stand-in was sent says whether the host forwarded, whatever it answered.
      expect(forwarded, host).not.toContain(`feed ${host} ${feedUrl}`);
      expect(outside.headers['content-type'] ?? '', host).not.toContain('json');
      expect(outside.body, host).not.toContain('"published"');
      // A link the API itself would honour, asked of the private route through each public address.
      const valid = signPagePreview(
        'a-preview-key-for-tests-only',
        seeded.first.businessId,
        waitingPreview,
        NOW,
      );
      const previewUrl = pagePreviewFeedPath(seeded.first.businessId, valid.token);
      const privately = await send(apiPort, 'GET', previewUrl);
      expect(privately.status).toBe(200);
      const preview = await send(webPort, 'GET', previewUrl, {
        host,
        'user-agent': BROWSER,
        'x-public-probe': `preview ${host}`,
      });
      expect(forwarded, host).not.toContain(`preview ${host} ${previewUrl}`);
      expect(preview.headers['content-type'] ?? '', host).not.toContain('json');
      expect(preview.body, host).not.toContain('"fields"');
    }
  });
});
