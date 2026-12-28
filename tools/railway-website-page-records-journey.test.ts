/**
 * Intent: HAO-1300's page-records part, across its processes. The real API (over an embedded Postgres) answers
 * the real web service, which keeps its list of pages for the minute production keeps it: a founder's
 * approval shows the page at its address at once, Unpublish takes it and its crawler listings down at once,
 * an approval of a new version is refused while a page test runs, the preview shows the founder's unsaved
 * words and counts no visit, and the app's address and the website's give no one the page list.
 */
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  agentActor,
  BUSINESS_HEADER,
  PAGE_PREVIEW_URL_PREFIX,
  pageRecordsFeedPath,
  partyActor,
  systemActor,
  type PagePreviewLink,
  type PageRecordsView,
} from '@handy-os/contracts';
import { longPageDraft } from '@handy-os/contracts/testing';
import { withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { saveGrowthDraft } from '@handy-os/orchestration';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../apps/api/src/app';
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

const setServiceTest = (state: 'off' | 'running') =>
  withBusiness(t.db, seeded.first, (scope) =>
    writeSetting(scope, {
      key: 'quoting.website_tests',
      value: {
        tests: {
          home: { state: 'off', share: 50, lockedTo: 'standard' },
          city: { state: 'off', share: 50, lockedTo: 'standard' },
          service: { state, share: 50, lockedTo: 'standard' },
        },
      },
      by: partyActor(seeded.first.parties.owner),
    }),
  );

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  const env = {
    WEBSITE_ADDRESS: WEBSITE_HOST,
    SITE_ADDRESS: APP_HOST,
    WEBSITE_BRAND_NAME: 'Invented Handy Co',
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
    expect((await page('/sitemap.xml')).body).toContain('/nottingham/plumbing</loc>');
    const listed = JSON.parse((await founder('GET', '/v1/growth/pages')).body) as PageRecordsView;
    pageId = listed.live.find((r) => r.path === '/nottingham/plumbing')!.id;
  });

  it('refuses a new version of that page while its page test runs, and keeps the page and the test', async () => {
    await setServiceTest('running');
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
    const waiting = await saveDraft('Gedling', {}, 'journey-preview');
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
    // The page itself is not live: a preview publishes nothing.
    expect((await page('/nottingham/plumbing/gedling')).status).toBe(404);
  });

  it('takes the page and its listings down at once when the founder unpublishes it', async () => {
    expect((await page('/nottingham/plumbing')).status).toBe(200);
    const live = JSON.parse((await founder('GET', '/v1/growth/pages')).body) as PageRecordsView;
    for (const record of live.live.filter((r) => r.path === '/nottingham/plumbing'))
      expect((await founder('POST', `/v1/growth/pages/${record.id}/unpublish`)).status).toBe(200);
    expect(pageId).toBeTruthy();
    expect((await page('/nottingham/plumbing')).status).toBe(404);
    expect((await page('/sitemap.xml')).body).not.toContain('/nottingham/plumbing</loc>');
    expect((await page('/llms.txt')).body).not.toContain('/nottingham/plumbing)');
    // The suburb page that stayed live is still there, and the list names only it.
    expect(h1(await page('/nottingham/plumbing/beeston'))).toBe('Plumbing repairs in Beeston');
  });
});

describe('who can read the page list', () => {
  it('is the web service on the private network alone, and only for the business it was asked about', async () => {
    const own = await send(apiPort, 'GET', pageRecordsFeedPath(seeded.first.businessId));
    expect(own.status).toBe(200);
    const other = await send(apiPort, 'GET', pageRecordsFeedPath(seeded.second.businessId));
    expect(JSON.parse(other.body)).toEqual({ published: [], revisions: [] });
    for (const host of [WEBSITE_HOST, APP_HOST]) {
      const outside = await send(webPort, 'GET', pageRecordsFeedPath(seeded.first.businessId), {
        host,
        'user-agent': BROWSER,
      });
      expect(outside.headers['content-type'] ?? '', host).not.toContain('json');
      expect(outside.body, host).not.toContain('"published"');
    }
  });
});
