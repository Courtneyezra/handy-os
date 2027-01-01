/**
 * A page built while an offer is live never shows it after the offer's advertised close (HAO-1707,
 * part new-year-offer): the build writes each offer page again with no offer and the real web service
 * sends that version once the close has passed, with no new deploy. The API is a stand-in that answers
 * the page-test read the service makes.
 */
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { NEW_YEAR_OFFER, publicWebsiteTestsPath, type PublicWebsiteTestsView } from '@handy-os/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startWeb } from '../deploy/railway/web.mjs';
import { readSiteConfig, useSiteConfig } from '../apps/website/src/config';
import { buildSite } from '../apps/website/src/site';

const CONFIG = readSiteConfig({
  WEBSITE_ADDRESS: 'site.example.invalid',
  SITE_ADDRESS: 'app.example.invalid',
  WEBSITE_BRAND_NAME: 'Invented Handy Co',
  WEBSITE_STREET_ADDRESS: '1 Example Street, Exampleton, NG1 1AA',
  WEBSITE_MAIN_NUMBER: '+447700900123',
  WEBSITE_BUSINESS_ID: '00000000-0000-4000-8000-0000000000aa',
  WEBSITE_POSTHOG_KEY: 'phc_invented',
  WEBSITE_INDEXABLE: 'true',
});

const BROWSER = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1';
const DURING = new Date('2027-01-10T10:00:00Z');
const LAST_MINUTE = new Date('2027-01-31T23:59:00Z');
const AFTER = new Date('2027-02-01T00:00:00Z');
const PAGES = ['/', '/nottingham', '/derby'];

let api: Server;
let web: Server;
let siteRoot: string;
let port: number;
let running: PublicWebsiteTestsView['tests'] = {};

const get = (path: string, headers: Record<string, string> = { 'user-agent': BROWSER }) =>
  new Promise<{ status: number; body: string; headers: IncomingHttpHeaders }>((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path, method: 'GET', headers: { host: CONFIG.host, ...headers } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
            headers: res.headers,
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });

beforeAll(async () => {
  useSiteConfig(CONFIG);
  vi.useFakeTimers({ toFake: ['Date'], now: DURING });
  let files: Map<string, string | Uint8Array>;
  try {
    files = await buildSite();
  } finally {
    vi.useRealTimers();
  }
  siteRoot = await mkdtemp(join(tmpdir(), 'handy-site-'));
  for (const [path, body] of files) {
    await mkdir(dirname(join(siteRoot, path)), { recursive: true });
    await writeFile(join(siteRoot, path), body);
  }
  api = createServer((req, res) => {
    if (req.url === publicWebsiteTestsPath(CONFIG.businessId)) {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ tests: running }));
      return;
    }
    res.statusCode = 404;
    res.end();
  }).listen(0, '127.0.0.1');
  await once(api, 'listening');
  const apiPort = (api.address() as { port: number }).port;
  web = startWeb({
    port: 0,
    root: siteRoot,
    siteRoot,
    websiteHost: CONFIG.host,
    apiUrl: `http://127.0.0.1:${apiPort}`,
    workerUrl: `http://127.0.0.1:${apiPort}`,
    // The tests move the clock both ways, so the read is made again on every request.
    testsTtlMs: Number.NEGATIVE_INFINITY,
  });
  await once(web, 'listening');
  port = (web.address() as { port: number }).port;
}, 120_000);

afterEach(() => {
  vi.useRealTimers();
  running = {};
});

afterAll(async () => {
  useSiteConfig(null);
  await Promise.all([
    new Promise<void>((resolve) => web.close(() => resolve())),
    new Promise<void>((resolve) => api.close(() => resolve())),
  ]);
  await rm(siteRoot, { recursive: true });
});

const at = (moment: Date) => vi.useFakeTimers({ toFake: ['Date'], now: moment });

describe('a page built during the New Year offer', () => {
  it.each(PAGES)('%s shows the offer until its advertised close', async (path) => {
    for (const moment of [DURING, LAST_MINUTE]) {
      at(moment);
      const page = await get(path);
      expect(page.status).toBe(200);
      expect(page.body, moment.toISOString()).toContain('New Year fix list');
    }
  });

  it.each(PAGES)('%s is sent with no offer once the close has passed, with no new deploy', async (path) => {
    expect(Date.parse(NEW_YEAR_OFFER.end)).toBeLessThan(AFTER.getTime());
    at(AFTER);
    const page = await get(path);
    expect(page.status).toBe(200);
    expect(page.body).not.toContain('New Year fix list');
    expect(page.body).not.toContain('data-built');
    expect(page.body).not.toContain('liveOffer');
    expect(page.body).toMatch(path === '/' ? /Local handyman and trades in/ : /Local Handyman/i);
  });

  it('is sent with no offer after the close to a visitor placed in the price-first page test', async () => {
    running = { home: { state: 'running', share: 100, lockedTo: null } } as unknown as typeof running;
    at(DURING);
    const during = await get('/');
    expect(during.body).toContain('Know your price before you book');
    expect(during.body).toContain('New Year fix list');
    at(AFTER);
    const after = await get('/');
    expect(after.body).toContain('Know your price before you book');
    expect(after.body).not.toContain('New Year fix list');
  });

  it.each(['/index.html', '/nottingham/index.html', '/derby/index.html'])(
    'sends no offer at the direct address %s once the close has passed',
    async (path) => {
      at(DURING);
      expect((await get(path)).body).toContain('New Year fix list');
      at(AFTER);
      expect((await get(path)).body).not.toContain('New Year fix list');
    },
  );

  it.each(['/%6Eottingham', '/nottingham//index.html', '/%64erby/', '/./index.html'])(
    'sends no offer, and caps the cache at the close, at the equivalent address %s',
    async (path) => {
      at(LAST_MINUTE);
      const near = await get(path);
      expect(near.body).toContain('New Year fix list');
      expect(Number(/max-age=(\d+)/.exec(String(near.headers['cache-control']))![1])).toBeLessThanOrEqual(59);
      at(AFTER);
      expect((await get(path)).body).not.toContain('New Year fix list');
    },
  );

  it.each(PAGES)('%s is never kept by a browser or shared cache past the close', async (path) => {
    at(LAST_MINUTE);
    const maxAge = (header: unknown) => Number(/max-age=(\d+)/.exec(String(header))![1]);
    const near = await get(path, { 'user-agent': BROWSER });
    expect(near.status).toBe(200);
    // 23:59:00 is 59.999 seconds before the close.
    expect(maxAge(near.headers['cache-control'])).toBeLessThanOrEqual(59);
    at(DURING);
    expect(maxAge((await get(path)).headers['cache-control'])).toBe(300);
    at(AFTER);
    expect(maxAge((await get(path)).headers['cache-control'])).toBe(300);
  });

  it('keeps the no-offer versions out of reach by address', async () => {
    at(DURING);
    expect((await get('/_v/no-offer/standard/index.html')).status).toBe(404);
  });
});

describe('a service whose no-offer version is missing', () => {
  it('answers an error after the close and never sends the page carrying the ended offer', async () => {
    const root = await mkdtemp(join(tmpdir(), 'handy-site-missing-'));
    await mkdir(join(root, 'nottingham'), { recursive: true });
    await writeFile(join(root, 'nottingham', 'index.html'), '<main>New Year fix list</main>');
    await writeFile(join(root, '404.html'), '<main>not found</main>');
    await writeFile(
      join(root, '_routes.json'),
      JSON.stringify({
        legacyOrigin: 'https://old.example.invalid',
        passthrough: [],
        redirects: [],
        api: [],
        pageTests: { read: '', variants: '_v', pages: {} },
        offerClose: { endsAt: NEW_YEAR_OFFER.end, folder: 'no-offer', pages: ['/nottingham'] },
      }),
    );
    const lone = startWeb({
      port: 0,
      root,
      siteRoot: root,
      websiteHost: CONFIG.host,
      apiUrl: 'http://127.0.0.1:1',
      workerUrl: 'http://127.0.0.1:1',
    });
    await once(lone, 'listening');
    const ask = () =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = request(
          {
            host: '127.0.0.1',
            port: (lone.address() as { port: number }).port,
            path: '/nottingham',
            headers: { host: CONFIG.host },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () =>
              resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }),
            );
          },
        );
        req.on('error', reject);
        req.end();
      });
    try {
      at(DURING);
      expect(await ask()).toEqual({ status: 200, body: '<main>New Year fix list</main>' });
      at(AFTER);
      const closed = await ask();
      expect(closed.status).toBe(503);
      expect(closed.body).not.toContain('New Year');
    } finally {
      await new Promise<void>((resolve) => lone.close(() => resolve()));
      await rm(root, { recursive: true });
    }
  });
});
