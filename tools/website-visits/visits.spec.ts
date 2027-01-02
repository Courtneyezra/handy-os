/// <reference lib="dom" />
/**
 * HAO-2160 engineering call: the website counts page views into PostHog Cloud EU and nothing else leaves,
 * and a visitor who opts out (or whose browser asks not to be counted) sends nothing afterwards.
 * The site is built for real and served locally; the browser is real, every outgoing request is recorded,
 * and PostHog's host is answered by a stand-in that only keeps what it was sent. Every other address a page
 * reaches is refused and counted as a request that left.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';

const INGEST_HOST = 'eu.i.posthog.com';
const ENV = {
  WEBSITE_ADDRESS: 'site.example.invalid',
  SITE_ADDRESS: 'app.example.invalid',
  WEBSITE_BRAND_NAME: 'Invented Handy Co',
  WEBSITE_STREET_ADDRESS: '1 Example Street, Exampleton, NG1 1AA',
  WEBSITE_MAIN_NUMBER: '+447700900123',
  WEBSITE_BUSINESS_ID: '00000000-0000-4000-8000-0000000000aa',
  WEBSITE_POSTHOG_KEY: 'phc_invented',
};
const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
};

interface Served {
  origin: string;
  close: () => Promise<void>;
  dir: string;
}

async function serve(live: boolean): Promise<Served> {
  const dir = mkdtempSync(join(tmpdir(), 'website-visits-'));
  execFileSync('pnpm', ['exec', 'tsx', 'apps/website/src/build.ts', dir], {
    env: { ...process.env, ...ENV, WEBSITE_INDEXABLE: live ? 'true' : 'false' },
    stdio: 'pipe',
  });
  const server: Server = createServer((request, response) => {
    const path = normalize(decodeURIComponent((request.url ?? '/').split(/[?#]/)[0]!)).replace(
      /^(\.\.[/\\])+/,
      '',
    );
    let file = join(dir, path);
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
    if (!existsSync(file)) {
      // The service answers an unknown address with the website's own not-found page.
      response.writeHead(404, { 'content-type': 'text/html' }).end(readFileSync(join(dir, '404.html')));
      return;
    }
    response
      .writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
      .end(readFileSync(file));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    dir,
    close: () =>
      new Promise((done) => server.close(() => (rmSync(dir, { recursive: true, force: true }), done()))),
  };
}

interface Sent {
  url: URL;
  events: { event: string; properties: Record<string, unknown> }[];
  headers: Record<string, string>;
}

/** Every request that leaves the site's own address, and what each carried. */
function watch(
  context: BrowserContext,
  origin: string,
  options: {
    failFirst?: boolean;
    /** Every page of the site is answered with a page policy that sends the full address as the Referer. */
    permissivePolicy?: boolean;
    /** The counting script is held back until this resolves, as a slow network would. */
    holdScript?: Promise<void>;
  } = {},
) {
  const left: URL[] = [];
  const sent: Sent[] = [];
  const all: string[] = [];
  const said: string[] = [];
  const attempts = { ingest: 0 };
  context.on('page', (page) => {
    page.on('console', (m) => said.push(m.text()));
    page.on('pageerror', (e) => said.push(e.message));
  });
  const local = new URL(origin).host;
  void context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    all.push(request.url());
    if (url.host === local && options.holdScript && url.pathname.startsWith('/assets/visits-')) {
      await options.holdScript;
      return route.continue();
    }
    if (url.host === local && options.permissivePolicy && request.resourceType() === 'document') {
      const reply = await route.fetch();
      const html = (await reply.text()).replace(
        '<head>',
        '<head><meta name="referrer" content="unsafe-url">',
      );
      return route.fulfill({ response: reply, body: html });
    }
    if (url.host === local) return route.continue();
    left.push(url);
    if (url.host !== INGEST_HOST) return route.abort();
    attempts.ingest += 1;
    // A network that is down for the first request and back for every later one.
    if (options.failFirst && attempts.ingest === 1) return route.abort();
    const body = request.postDataBuffer();
    if (body) sent.push({ url, events: decode(url, body), headers: request.headers() });
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"status":1}' });
  });
  return { left, sent, all, said, attempts };
}

/** The website posts one event as plain JSON text; a gzipped or base64 body is read too, so a change of sender shows up. */
function decode(url: URL, body: Buffer): Sent['events'] {
  const compression = url.searchParams.get('compression');
  let text: string;
  if (compression === 'gzip-js') text = gunzipSync(body).toString('utf8');
  else if (compression === 'base64')
    text = Buffer.from(decodeURIComponent(body.toString('utf8').replace(/^data=/, '')), 'base64').toString(
      'utf8',
    );
  else text = body.toString('utf8');
  const parsed: unknown = JSON.parse(text);
  return (Array.isArray(parsed) ? parsed : [parsed]) as Sent['events'];
}

/** Waits until a request for the ingestion host has left; the wait is on what the route saw, so one sent before the wait began still counts. */
const counted = async (seen: ReturnType<typeof watch>, page: Page) => {
  seen.said.push(
    await page.evaluate(
      () =>
        `state ${JSON.stringify({ given: (window as { hsVisits?: unknown }).hsVisits, cookie: document.cookie, webdriver: navigator.webdriver, dnt: navigator.doNotTrack, gpc: (navigator as { globalPrivacyControl?: boolean }).globalPrivacyControl })}`,
    ),
  );
  return expect
    .poll(() => seen.left.filter((u) => u.host === INGEST_HOST).length, {
      timeout: 15_000,
      message: `no page view left; requests seen: ${seen.all.join(' ')}; page said: ${seen.said.join(' | ')}`,
    })
    .toBeGreaterThan(0)
    .then(() => page);
};

let live: Served;
let staging: Served;
test.beforeAll(async () => {
  test.setTimeout(400_000);
  live = await serve(true);
  staging = await serve(false);
});
test.afterAll(async () => {
  await live?.close();
  await staging?.close();
});

test('a visit sends one page view to the EU cloud, with no address detail, and nothing else leaves', async ({
  browser,
}) => {
  const context = await browser.newContext();
  const seen = watch(context, live.origin);
  const page = await context.newPage();
  await page.goto(`${live.origin}/privacy?email=x%40example.invalid&token=secret#private`);
  await counted(seen, page);
  await page.waitForTimeout(4000);
  expect(seen.sent.length).toBeGreaterThan(0);
  const events = seen.sent.flatMap((s) => s.events);
  expect(events.map((e) => e.event)).toEqual(['$pageview']);
  const text = JSON.stringify(events);
  expect(text).not.toContain('secret');
  expect(text).not.toContain('x%40example');
  expect(text).not.toContain('#private');
  expect(events[0]!.properties.$current_url).toBe(`${live.origin}/privacy`);
  expect(events[0]!.properties).not.toHaveProperty('$session_entry_url');
  expect(events[0]!.properties.$session_id).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  expect(await page.evaluate(() => sessionStorage.length)).toBe(1);
  await page.locator('.visit-toggle').first().click();
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
  expect(events[0]!.properties.$referrer).toBe('$direct');
  // The only address that left is the EU ingestion host's event path.
  for (const url of seen.left) {
    expect(url.host, url.href).toBe(INGEST_HOST);
    expect(url.pathname, url.href).toMatch(/^\/(e|i\/v0\/e)\/?$/);
  }
  // The script came from the site itself.
  expect(seen.all.some((u) => /\/assets\/visits-[0-9a-f]{8}\.js$/.test(u))).toBe(true);
  await context.close();
});

test('after Stop counting my visits nothing leaves, and Count my visits again brings it back', async ({
  browser,
}) => {
  const context = await browser.newContext();
  const seen = watch(context, live.origin);
  const page = await context.newPage();
  await page.goto(`${live.origin}/privacy`);
  await counted(seen, page);
  await page.locator('.visit-toggle').first().click();
  expect((await context.cookies()).some((c) => c.name === 'hs_visits_off' && c.value === '1')).toBe(true);
  // Both switches on the page show the one choice.
  await expect(page.locator('.visit-toggle')).toHaveText(['Count my visits again', 'Count my visits again']);
  seen.left.length = 0;
  seen.all.length = 0;
  for (const path of ['/', '/privacy', '/nottingham']) {
    await page.goto(`${live.origin}${path}`);
    await page.waitForTimeout(4000);
  }
  expect(seen.left.map((u) => u.href)).toEqual([]);
  expect(seen.all.filter((u) => u.includes('/assets/visits-'))).toEqual([]);

  await page.goto(`${live.origin}/privacy`);
  await page.locator('.visit-toggle').first().click();
  await expect(page.locator('.visit-toggle').first()).toHaveText('Stop counting my visits');
  await page.goto(`${live.origin}/`);
  await counted(seen, page);
  await context.close();
});

test('a visitor who opted out on an earlier visit is not counted on return, before any script loads', async ({
  browser,
}) => {
  const context = await browser.newContext();
  await context.addCookies([
    { name: 'hs_visits_off', value: '1', url: live.origin, expires: Math.floor(Date.now() / 1000) + 86_400 },
  ]);
  const seen = watch(context, live.origin);
  const page = await context.newPage();
  for (const path of ['/', '/privacy', '/nottingham']) {
    await page.goto(`${live.origin}${path}`);
    await page.waitForTimeout(1500);
  }
  expect(seen.left.map((u) => u.href)).toEqual([]);
  expect(seen.all.filter((u) => u.includes('/assets/visits-'))).toEqual([]);
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
  await context.close();
});

test('a page that does not exist is counted under one fixed path, never the address that was typed', async ({
  browser,
}) => {
  const context = await browser.newContext();
  const seen = watch(context, live.origin);
  const page = await context.newPage();
  await page.goto(`${live.origin}/quote/TOKEN-abc123?utm_source=mail&gclid=g1#frag`);
  await counted(seen, page);
  await page.waitForTimeout(1500);
  const text = JSON.stringify(seen.sent.flatMap((s) => s.events));
  for (const leaked of ['TOKEN-abc123', 'utm_source', 'gclid', 'frag', 'mail'])
    expect(text).not.toContain(leaked);
  expect(seen.sent.flatMap((s) => s.events).map((e) => e.properties.$pathname)).toEqual(['/404']);
  await context.close();
});

test('a visitor who chose to stop on the old website, and only there, is kept out and the choice becomes the cookie', async ({
  browser,
}) => {
  const context = await browser.newContext();
  await context.addInitScript(() => localStorage.setItem('hs_visits_off', '1'));
  const seen = watch(context, live.origin);
  const page = await context.newPage();
  await page.goto(`${live.origin}/privacy`);
  await page.waitForTimeout(2500);
  expect(seen.left.map((u) => u.href)).toEqual([]);
  expect(seen.all.filter((u) => u.includes('/assets/visits-'))).toEqual([]);
  expect((await context.cookies()).some((c) => c.name === 'hs_visits_off' && c.value === '1')).toBe(true);
  await context.close();
});

test('a request that fails is not tried again, so Stop cannot be outlived by one that recovers', async ({
  browser,
}) => {
  const context = await browser.newContext();
  const seen = watch(context, live.origin, { failFirst: true });
  const page = await context.newPage();
  await page.goto(`${live.origin}/privacy`);
  await expect.poll(() => seen.attempts.ingest, { timeout: 15_000 }).toBe(1);
  await page.locator('.visit-toggle').first().click();
  // The network is back from here on; a retry would now get through.
  await page.waitForTimeout(8000);
  expect(seen.attempts.ingest).toBe(1);
  expect(seen.sent).toEqual([]);
  await context.close();
});

test('the counting request carries no Referer, even when the page’s own policy would send the full address', async ({
  browser,
}) => {
  const context = await browser.newContext();
  const seen = watch(context, live.origin, { permissivePolicy: true });
  const page = await context.newPage();
  await page.goto(`${live.origin}/privacy?token=secret`);
  await counted(seen, page);
  await page.waitForTimeout(1500);
  expect(seen.sent.length).toBeGreaterThan(0);
  for (const request of seen.sent) expect(request.headers.referer).toBeUndefined();
  // The permissive policy is in force on the page, so a missing Referer is the request's own doing.
  expect(
    await page.evaluate(() => document.querySelector('meta[name="referrer"]')?.getAttribute('content')),
  ).toBe('unsafe-url');
  await context.close();
});

test('Stop in a browser that refuses cookies still stops counting on every later page', async ({
  browser,
}) => {
  const context = await browser.newContext();
  await context.addInitScript(() =>
    Object.defineProperty(Document.prototype, 'cookie', { get: () => '', set: () => undefined }),
  );
  const seen = watch(context, live.origin);
  const page = await context.newPage();
  await page.goto(`${live.origin}/privacy`);
  await counted(seen, page);
  await page.locator('.visit-toggle').first().click();
  seen.left.length = 0;
  seen.all.length = 0;
  for (const path of ['/', '/privacy', '/nottingham']) {
    await page.goto(`${live.origin}${path}`);
    await page.waitForTimeout(3000);
  }
  expect(seen.left.map((u) => u.href)).toEqual([]);
  expect(seen.all.filter((u) => u.includes('/assets/visits-'))).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem('hs_visits_off'))).toBe('1');
  await context.close();
});

test('Stop pressed while the counting script is still loading sends nothing and stores nothing', async ({
  browser,
}) => {
  const context = await browser.newContext();
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  const seen = watch(context, live.origin, { holdScript: held });
  const page = await context.newPage();
  await page.goto(`${live.origin}/privacy`, { waitUntil: 'domcontentloaded' });
  await page.locator('.visit-toggle').first().click();
  release();
  await page.waitForTimeout(4000);
  expect(seen.all.some((u) => u.includes('/assets/visits-'))).toBe(true);
  expect(seen.left.map((u) => u.href)).toEqual([]);
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
  await context.close();
});

for (const [signal, set] of [
  ['Global Privacy Control', () => Object.defineProperty(navigator, 'globalPrivacyControl', { value: true })],
  ['Do Not Track', () => Object.defineProperty(navigator, 'doNotTrack', { value: '1' })],
] as const)
  test(`a browser that sends ${signal} loads nothing, stores nothing and is told why on the switch`, async ({
    browser,
  }) => {
    const context = await browser.newContext();
    await context.addInitScript(set);
    const seen = watch(context, live.origin);
    const page = await context.newPage();
    await page.goto(`${live.origin}/privacy`);
    await page.waitForTimeout(4000);
    expect(seen.left.map((u) => u.href)).toEqual([]);
    expect(seen.all.filter((u) => u.includes('/assets/visits-'))).toEqual([]);
    expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
    await expect(page.locator('.visit-toggle').first()).toHaveText(
      'Your browser setting is stopping counting',
    );
    await expect(page.locator('.visit-toggle').first()).toBeDisabled();
    await context.close();
  });

test('a staging build given a key loads nothing and shows no switch', async ({ browser }) => {
  const context = await browser.newContext();
  const seen = watch(context, staging.origin);
  const page = await context.newPage();
  await page.goto(`${staging.origin}/privacy`);
  await page.waitForTimeout(4000);
  expect(seen.left.map((u) => u.href)).toEqual([]);
  expect(seen.all.filter((u) => u.includes('/assets/visits-'))).toEqual([]);
  await expect(page.locator('.visit-toggle')).toHaveCount(0);
  await context.close();
});
