/**
 * A page built while an offer is live never shows it after the offer's advertised close (HAO-1707,
 * part new-year-offer): the build writes each offer page again with no offer and the real web service
 * sends that version once the close has passed, with no new deploy. The API is a stand-in that answers
 * the page-test read the service makes.
 */
import { createServer, request, type Server } from 'node:http';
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
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path, method: 'GET', headers: { host: CONFIG.host, ...headers } },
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

  it('keeps the no-offer versions out of reach by address', async () => {
    at(DURING);
    expect((await get('/_v/no-offer/standard/index.html')).status).toBe(404);
  });
});
