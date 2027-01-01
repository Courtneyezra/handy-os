/**
 * The seasonal offer the website's pages read, end to end: the built site behind the real web service,
 * with the real API over an embedded Postgres behind that. It guards a defect: the website's address
 * did not pass the offer read to the API, so the read answered the not-found page and a page kept the
 * offer it was built with after the office ended it or its dates moved.
 */
import { request, type Server } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { serve } from '@hono/node-server';
import { createApp } from '@handy-os/api';
import { CHRISTMAS_OFFER, PUBLIC_OFFER_CACHE_SECONDS, systemActor, type Offer } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { createStubAuthProvider } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { setOffers } from '@handy-os/quoting';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startWeb } from '../deploy/railway/web.mjs';
import { readSiteConfig, useSiteConfig } from '../apps/website/src/config';
import { readLiveOffer } from '../apps/website/src/landing/offer';
import { buildSite } from '../apps/website/src/site';

const HOST = 'site.example.invalid';
// Inside the Christmas offer's dates, and after its close.
const DURING = new Date('2026-12-10T10:00:00Z');
const AFTER = new Date('2026-12-21T10:00:00Z');

let t: Awaited<ReturnType<typeof createTestDatabase>>;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;
let clock = DURING;
let api: Server;
let web: Server;
let siteRoot: string;
let appRoot: string;
let port: number;
let files: Map<string, string | Uint8Array>;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  useSiteConfig(
    readSiteConfig({
      WEBSITE_ADDRESS: HOST,
      SITE_ADDRESS: 'app.example.invalid',
      WEBSITE_BRAND_NAME: 'Invented Handy Co',
      WEBSITE_STREET_ADDRESS: '1 Example Street, Exampleton, NG1 1AA',
      WEBSITE_MAIN_NUMBER: '+447700900123',
      WEBSITE_BUSINESS_ID: seeded.first.businessId,
    }),
  );
  // Built while the offer is on, so every page carries it before its script reads the API.
  vi.useFakeTimers({ toFake: ['Date'], now: DURING });
  try {
    files = await buildSite();
  } finally {
    vi.useRealTimers();
  }
  siteRoot = await mkdtemp(join(tmpdir(), 'handy-offer-site-'));
  appRoot = await mkdtemp(join(tmpdir(), 'handy-offer-app-'));
  for (const [path, body] of files) {
    await mkdir(dirname(join(siteRoot, path)), { recursive: true });
    await writeFile(join(siteRoot, path), body);
  }
  await writeFile(join(appRoot, 'index.html'), '<main>Invented demo app</main>');
  const app = createApp({
    photos: memoryObjectStore(),
    auth: {
      db: t.db,
      now: () => clock,
      clerkWebhookSigningSecret: null,
      provider: createStubAuthProvider({}),
    },
  });
  api = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }) as Server;
  if (!api.listening) await once(api, 'listening');
  const upstream = `http://127.0.0.1:${(api.address() as { port: number }).port}`;
  web = startWeb({
    port: 0,
    root: appRoot,
    siteRoot,
    websiteHost: HOST,
    apiUrl: upstream,
    workerUrl: upstream,
  });
  await once(web, 'listening');
  port = (web.address() as { port: number }).port;
});

afterAll(async () => {
  useSiteConfig(null);
  await Promise.all([
    new Promise<void>((resolve) => web.close(() => resolve())),
    new Promise<void>((resolve) => api.close(() => resolve())),
  ]);
  await t.close();
  await rm(siteRoot, { recursive: true });
  await rm(appRoot, { recursive: true });
});

const page = (path: string): string => String(files.get(path) ?? '');

/** The read each page makes: the home page's offer strip and the city page's config name it. */
function pageReads(): string[] {
  const home = /id="offer-strip" data-path="([^"]+)"/.exec(page('index.html'))?.[1];
  const config = /id="landing-config">([^<]+)</.exec(page('nottingham/index.html'))?.[1];
  const city = (JSON.parse(config ?? '{}') as { offerPath?: string }).offerPath;
  return [home ?? '', city ?? ''];
}

/** What the browser gets for the page's read from the website's own address. */
function readFromSite(path: string): Promise<{ status: number; type: string; cache: string; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path, headers: { host: HOST, accept: 'application/json' } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            type: String(res.headers['content-type'] ?? ''),
            cache: String(res.headers['cache-control'] ?? ''),
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function holdOffers(offers: Offer[]): Promise<void> {
  await withBusiness(t.db, seeded.first, (scope) => setOffers(scope, { offers }, systemActor('test')));
}

/** The answer each page's read gets, and what the page's own reader makes of it at the clock. */
async function whatThePagesSee(): Promise<{ answer: unknown; shown: ReturnType<typeof readLiveOffer> }[]> {
  const seen = [];
  const paths = pageReads();
  expect(paths).toEqual([expect.stringMatching(/^\//), expect.stringMatching(/^\//)]);
  for (const path of paths) {
    const reply = await readFromSite(path);
    expect([reply.status, reply.type, reply.cache], path).toEqual([
      200,
      'application/json',
      `public, max-age=${PUBLIC_OFFER_CACHE_SECONDS}`,
    ]);
    const answer: unknown = JSON.parse(reply.body);
    seen.push({ answer, shown: readLiveOffer(answer, clock.getTime()) });
  }
  return seen;
}

describe('the seasonal offer the website reads through its own address', () => {
  it('shows the live offer the API answers', async () => {
    clock = DURING;
    await holdOffers([CHRISTMAS_OFFER]);
    for (const { answer, shown } of await whatThePagesSee()) {
      expect(answer).toMatchObject({ offer: { key: 'christmas-2026', end: CHRISTMAS_OFFER.end } });
      expect(shown).toMatchObject({ key: 'christmas-2026', endsAt: CHRISTMAS_OFFER.end });
    }
  });

  it('shows no offer once the offer has closed', async () => {
    clock = AFTER;
    await holdOffers([CHRISTMAS_OFFER]);
    for (const { answer, shown } of await whatThePagesSee()) {
      expect(answer).toEqual({ offer: null });
      expect(shown).toBeNull();
    }
  });

  it('shows no offer, in place of the one the page was built with, when none is on the calendar', async () => {
    clock = DURING;
    expect(page('index.html')).toContain('data-built=');
    await holdOffers([]);
    for (const { answer, shown } of await whatThePagesSee()) {
      expect(answer).toEqual({ offer: null });
      expect(shown).toBeNull();
    }
  });
});
