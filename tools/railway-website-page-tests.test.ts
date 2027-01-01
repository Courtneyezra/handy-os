/**
 * Website page tests through the real web service (HAO-1294, part website-page-tests): both versions of
 * each tested page are built, a visitor keeps the version they were first shown, a stopped test serves
 * the standard page, a bot is never placed in a test, and a search engine sees one canonical page.
 * The API is a stand-in that answers the public read the service asks for.
 */
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { publicWebsiteTestsPath, type PublicWebsiteTestsView } from '@handy-os/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const STANDARD_H1 = 'Local handyman and trades in';
const PRICE_FIRST_H1 = 'Know your price before you book';

let api: Server;
let web: Server;
let siteRoot: string;
let appRoot: string;
let port: number;
let files: Map<string, string | Uint8Array>;
let running: PublicWebsiteTestsView['tests'] = {};
let apiDown = false;
let drawn = 0.1;

interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

function get(path: string, headers: Record<string, string> = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path, method: 'GET', headers: { host: CONFIG.host, ...headers } },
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
}

/** The cookie a reply set, as a browser would send it back. */
const kept = (reply: Reply): string => String(reply.headers['set-cookie'] ?? '').split(';')[0]!;
const tagOf = (reply: Reply): string | undefined =>
  /<meta name="hs-page-version" content="([^"]*)">/.exec(reply.body)?.[1];
const asBrowser = (cookie = ''): Record<string, string> => ({
  'user-agent': BROWSER,
  ...(cookie ? { cookie } : {}),
});

// A day with no offer live, so the pages asserted here are the standard ones.
const NO_OFFER_DAY = new Date('2027-02-15T10:00:00Z');

beforeAll(async () => {
  useSiteConfig(CONFIG);
  vi.useFakeTimers({ toFake: ['Date'], now: NO_OFFER_DAY });
  try {
    files = await buildSite();
  } finally {
    vi.useRealTimers();
  }
  siteRoot = await mkdtemp(join(tmpdir(), 'handy-site-'));
  appRoot = await mkdtemp(join(tmpdir(), 'handy-app-'));
  for (const [path, body] of files) {
    await mkdir(dirname(join(siteRoot, path)), { recursive: true });
    await writeFile(join(siteRoot, path), body);
  }
  await writeFile(join(appRoot, 'index.html'), '<main>Invented demo app</main>');
  api = createServer((req, res) => {
    if (req.url === publicWebsiteTestsPath(CONFIG.businessId)) {
      res.statusCode = apiDown ? 500 : 200;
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
    root: appRoot,
    siteRoot,
    websiteHost: CONFIG.host,
    apiUrl: `http://127.0.0.1:${apiPort}`,
    workerUrl: `http://127.0.0.1:${apiPort}`,
    testsTtlMs: 0,
    random: () => drawn,
  });
  await once(web, 'listening');
  port = (web.address() as { port: number }).port;
}, 120_000);

afterAll(async () => {
  useSiteConfig(null);
  await Promise.all([
    new Promise<void>((resolve) => web.close(() => resolve())),
    new Promise<void>((resolve) => api.close(() => resolve())),
  ]);
  await rm(siteRoot, { recursive: true });
  await rm(appRoot, { recursive: true });
});

beforeEach(() => {
  apiDown = false;
  running = {};
  drawn = 0.1;
});

describe('the build', () => {
  it('writes the price-first version of every home, city and service page beside the standard one, and lists them', () => {
    const routes = JSON.parse(String(files.get('_routes.json'))) as {
      pageTests: { read: string; variants: string; pages: Record<string, string> };
    };
    expect(routes.pageTests.read).toBe(publicWebsiteTestsPath(CONFIG.businessId));
    expect(routes.pageTests.pages['/']).toBe('home');
    expect(routes.pageTests.pages['/nottingham']).toBe('city');
    expect(routes.pageTests.pages['/derby']).toBe('city');
    expect(routes.pageTests.pages['/nottingham/handyman']).toBe('service');
    for (const path of Object.keys(routes.pageTests.pages)) {
      const file = path === '/' ? 'index.html' : `${path.slice(1)}/index.html`;
      expect(files.has(file), file).toBe(true);
      expect(files.has(`_v/price-first/${file}`), file).toBe(true);
    }
  });

  it('gives both versions the one canonical address and the same indexing, and neither mentions AI', () => {
    for (const path of ['index.html', 'nottingham/index.html', 'nottingham/handyman/index.html']) {
      const standard = String(files.get(path));
      const priceFirst = String(files.get(`_v/price-first/${path}`));
      const canonical = (html: string) => /<link rel="canonical" href="([^"]+)">/.exec(html)?.[1];
      const robots = (html: string) => /<meta name="robots" content="([^"]+)">/.exec(html)?.[1];
      expect(canonical(priceFirst), path).toBe(canonical(standard));
      expect(robots(priceFirst), path).toBe(robots(standard));
      expect(priceFirst, path).not.toBe(standard);
      for (const html of [standard, priceFirst])
        expect(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ''), path).not.toMatch(
          /\bA\.?I\b|artificial intelligence|chatbot|algorithm/,
        );
    }
  });

  it('keeps the built versions out of the sitemap and tells crawlers to leave their folder alone', () => {
    expect(String(files.get('sitemap.xml'))).not.toContain('/_v/');
    expect(String(files.get('robots.txt'))).toContain('Disallow: /_v/');
  });
});

describe('a visitor and a running test', () => {
  it('shows the price-first page to a visitor the split draws for it, and the same page on every later visit', async () => {
    running = { home: { state: 'running', share: 50, lockedTo: 'standard' } };
    const first = await get('/', asBrowser());
    expect(first.body).toContain(PRICE_FIRST_H1);
    expect(tagOf(first)).toBe('home-price-first');
    expect(kept(first)).toBe('hs_pt_home=price-first');
    expect(String(first.headers['set-cookie'])).toMatch(/Max-Age=\d+; Path=\/; SameSite=Lax/);
    expect(first.headers['cache-control']).toBe('private, no-store');
    // The split now draws the other way, and the visitor still keeps what they were shown.
    drawn = 0.9;
    const again = await get('/', asBrowser(kept(first)));
    expect(again.body).toContain(PRICE_FIRST_H1);
    expect(again.headers['set-cookie']).toBeUndefined();
  });

  it('shows the standard page to the rest, tagged as the standard version of the test', async () => {
    running = { home: { state: 'running', share: 50, lockedTo: 'standard' } };
    drawn = 0.9;
    const reply = await get('/', asBrowser());
    expect(reply.body).toContain(STANDARD_H1);
    expect(reply.body).not.toContain(PRICE_FIRST_H1);
    expect(tagOf(reply)).toBe('home-standard');
    expect(kept(reply)).toBe('hs_pt_home=standard');
  });

  it('splits by the share: none see the new page at 0, all at 100', async () => {
    drawn = 0.5;
    running = { city: { state: 'running', share: 0, lockedTo: 'standard' } };
    expect(tagOf(await get('/nottingham', asBrowser()))).toBe('city-standard');
    running = { city: { state: 'running', share: 100, lockedTo: 'standard' } };
    const reply = await get('/derby', asBrowser());
    expect(tagOf(reply)).toBe('city-price-first');
    expect(reply.body).toContain('A fixed price before you book');
  });

  it('keeps the two page kinds apart: a home test never changes a city or service page', async () => {
    running = { home: { state: 'running', share: 100, lockedTo: 'standard' } };
    for (const path of ['/nottingham', '/nottingham/handyman']) {
      const reply = await get(path, asBrowser());
      expect(tagOf(reply), path).toBe('');
      expect(reply.headers['set-cookie'], path).toBeUndefined();
    }
  });

  it('serves a service page its own price-first opening', async () => {
    running = { service: { state: 'running', share: 100, lockedTo: 'standard' } };
    const reply = await get('/nottingham/handyman', asBrowser());
    expect(tagOf(reply)).toBe('service-price-first');
    expect(reply.body).toMatch(/<h1>[^<]*a fixed price before you book<\/h1>/);
  });

  it.each([
    '/nottingham/handyman/',
    '/nottingham/handyman/index.html',
    '/nottingham/handyman/index.html/',
    '/nottingham//handyman',
  ])('puts a visitor of a running test in the same version at the alias %s', async (path) => {
    running = { service: { state: 'running', share: 100, lockedTo: 'standard' } };
    const reply = await get(path, asBrowser());
    expect(tagOf(reply), path).toBe('service-price-first');
    expect(reply.body, path).toMatch(/<h1>[^<]*a fixed price before you book<\/h1>/);
  });

  it('is honest about the page it serves: the tag and the words are always of the same version', async () => {
    running = { home: { state: 'running', share: 50, lockedTo: 'standard' } };
    for (const draw of [0.0, 0.49, 0.5, 0.99]) {
      drawn = draw;
      const reply = await get('/', asBrowser());
      expect(reply.body.includes(PRICE_FIRST_H1)).toBe(tagOf(reply) === 'home-price-first');
    }
  });
});

describe('a stopped or locked test', () => {
  it('serves the standard page with no tag and no cookie once the test is stopped, whatever the visitor kept', async () => {
    running = { home: { state: 'running', share: 100, lockedTo: 'standard' } };
    const placed = await get('/', asBrowser());
    expect(placed.body).toContain(PRICE_FIRST_H1);
    running = {};
    const stopped = await get('/', asBrowser(kept(placed)));
    expect(stopped.body).toContain(STANDARD_H1);
    expect(stopped.body).not.toContain(PRICE_FIRST_H1);
    expect(tagOf(stopped)).toBe('');
    expect(stopped.headers['set-cookie']).toBeUndefined();
    expect(stopped.headers['cache-control']).toBe('public, max-age=300');
  });

  it('serves the standard page when the API cannot be read', async () => {
    running = { home: { state: 'running', share: 100, lockedTo: 'standard' } };
    expect((await get('/', asBrowser())).body).toContain(PRICE_FIRST_H1);
    apiDown = true;
    const reply = await get('/', asBrowser());
    expect(reply.status).toBe(200);
    expect(reply.body).toContain(STANDARD_H1);
    expect(tagOf(reply)).toBe('');
  });

  it('shows everyone the page a test is locked to, whatever their cookie says', async () => {
    running = { home: { state: 'locked', share: 50, lockedTo: 'price-first' } };
    const reply = await get('/', asBrowser('hs_pt_home=standard'));
    expect(reply.body).toContain(PRICE_FIRST_H1);
    expect(tagOf(reply)).toBe('home-price-first');
    expect(reply.headers['set-cookie']).toBeUndefined();
  });
});

describe('a visitor who is not placed in a test', () => {
  it.each([
    ['a search engine', { 'user-agent': GOOGLEBOT }],
    ['a script with no browser name', { 'user-agent': 'curl/8.0' }],
    ['a request with no user agent', {}],
  ])('shows %s the standard page, untagged and with no cookie, at any share', async (_name, headers) => {
    running = { home: { state: 'running', share: 100, lockedTo: 'standard' } };
    const reply = await get('/', headers);
    expect(reply.body).toContain(STANDARD_H1);
    expect(tagOf(reply)).toBe('');
    expect(reply.headers['set-cookie']).toBeUndefined();
    expect(reply.body).toContain('<link rel="canonical" href="https://site.example.invalid/">');
  });

  it('shows a bot the standard page even when its cookie says otherwise', async () => {
    running = { home: { state: 'running', share: 100, lockedTo: 'standard' } };
    const reply = await get('/', { 'user-agent': GOOGLEBOT, cookie: 'hs_pt_home=price-first' });
    expect(reply.body).toContain(STANDARD_H1);
  });

  it('shows a browser that asks not to be tracked the standard page and sets no cookie', async () => {
    running = { home: { state: 'running', share: 100, lockedTo: 'standard' } };
    for (const header of [{ 'sec-gpc': '1' }, { dnt: '1' }] as Record<string, string>[]) {
      const reply = await get('/', { ...asBrowser(), ...header });
      expect(reply.body).toContain(STANDARD_H1);
      expect(tagOf(reply)).toBe('');
      expect(reply.headers['set-cookie']).toBeUndefined();
    }
  });

  it('ignores a cookie that is not one of the two versions', async () => {
    running = { home: { state: 'running', share: 0, lockedTo: 'standard' } };
    const reply = await get('/', asBrowser('hs_pt_home=<script>'));
    expect(tagOf(reply)).toBe('home-standard');
    expect(kept(reply)).toBe('hs_pt_home=standard');
  });
});

describe('the built versions', () => {
  it('are never served at an address of their own', async () => {
    for (const path of ['/_v/price-first/index.html', '/_v/price-first/nottingham', '/_v/price-first/']) {
      expect((await get(path, asBrowser())).status, path).toBe(404);
    }
  });
});
