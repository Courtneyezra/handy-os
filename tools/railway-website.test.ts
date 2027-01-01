/**
 * The website through the real web service (HAO-203 piece 1): every sitemap page answers with its
 * own title, an old customer link passes to the old app with its method and query kept, and only the
 * form route and the public read reach the API from the website's address.
 */
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { websiteCampaignKey, websitePageKey } from '@handy-os/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startWeb } from '../deploy/railway/web.mjs';
import { readSiteConfig, useSiteConfig } from '../apps/website/src/config';
import { buildSite } from '../apps/website/src/site';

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

let api: Server;
let web: Server;
let siteRoot: string;
let appRoot: string;
let port: number;
let files: Map<string, string | Uint8Array>;
const apiSaw: string[] = [];

interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

function get(host: string, path: string, method = 'GET'): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: { host } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () =>
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        }),
      );
    });
    req.on('error', reject);
    req.end();
  });
}

const site = (path: string, method?: string): Promise<Reply> => get(CONFIG.host, path, method);

// A day with no offer live, so the pages asserted here are the standard ones.
const NO_OFFER_DAY = new Date('2027-02-15T10:00:00Z');

beforeAll(async () => {
  useSiteConfig(CONFIG);
  // Built after the Christmas offer closes, so these pages are the ones the site serves with no offer on;
  // the offer's own pages are covered in apps/website/src/site.test.ts.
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
    apiSaw.push(`${req.method} ${req.url}`);
    res.end(`api:${req.url}`);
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
  await rm(siteRoot, { recursive: true });
  await rm(appRoot, { recursive: true });
});

const written = (path: string): string => String(files.get(path) ?? '');

const sitemapPaths = (): string[] =>
  [...written('sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]!).pathname);

describe('the pages', () => {
  it('lists the 30 pages of the old sitemap and the 17 tree pages, on the website address', () => {
    const paths = sitemapPaths();
    expect(paths.filter((p) => !p.startsWith('/tree-surgeon'))).toHaveLength(30);
    expect(paths.filter((p) => p.startsWith('/tree-surgeon'))).toHaveLength(17);
    expect(written('sitemap.xml')).toContain(`https://${CONFIG.host}/nottingham/handyman`);
    expect(written('sitemap.xml').replace('http://www.sitemaps.org', '')).not.toContain('www.');
  });

  it('answers every sitemap path with 200, its own title and its own canonical address', async () => {
    const titles = new Set<string>();
    const paths = sitemapPaths();
    for (const path of paths) {
      const reply = await site(path);
      expect(reply.status, path).toBe(200);
      const title = /<title>([^<]+)<\/title>/.exec(reply.body)?.[1];
      expect(title, path).toBeTruthy();
      titles.add(title!);
      expect(reply.body, path).toContain(
        `<link rel="canonical" href="https://${CONFIG.host}${path === '/' ? '/' : path}">`,
      );
      expect(reply.body, path).toContain('application/ld+json');
      expect(reply.body, path).not.toContain('noindex');
    }
    expect(titles.size).toBe(paths.length);
  });

  it('writes suburb pages as noindex,follow and keeps them out of the sitemap', async () => {
    const reply = await site('/nottingham/handyman/beeston');
    expect(reply.status).toBe(200);
    expect(reply.body).toContain('noindex,follow');
    expect(sitemapPaths()).not.toContain('/nottingham/handyman/beeston');
  });

  it('serves robots.txt, llms.txt and llms-full.txt with the website address', async () => {
    expect((await site('/robots.txt')).body).toContain(`Sitemap: https://${CONFIG.host}/sitemap.xml`);
    for (const path of ['/llms.txt', '/llms-full.txt']) {
      const reply = await site(path);
      expect(reply.status).toBe(200);
      expect(reply.body).toContain(CONFIG.host);
    }
  });

  it('answers an unknown page with 404 and the not-found page', async () => {
    const reply = await site('/no-such-page');
    expect(reply.status).toBe(404);
    expect(reply.body).toContain('We could not find that page');
  });

  // The captain's words on HAO-280: the old Derby and Nottingham pages, with the number and form Handy OS uses.
  it.each([
    ['/nottingham', 'Nottingham'],
    ['/derby', 'Derby'],
  ])('serves %s as the old landing page, on the number and form of the business', async (path, city) => {
    const { body } = await site(path);
    const heading = /<h1[\s\S]*?<\/h1>/.exec(body)?.[0].replace(/<[^>]*>/g, ' ');
    expect(heading?.split(/\s+/).join(' ').trim()).toBe(
      `${city} Local Handyman Trusted local pros • Next-day slots`,
    );
    const links = (start: string): Set<string> =>
      new Set([...body.matchAll(new RegExp(`href="${start}([^"?]+)`, 'g'))].map((m) => m[1]!));
    expect(links('tel:')).toEqual(new Set(['+447700900123']));
    expect(links('https://wa.me/')).toEqual(new Set(['447700900123']));
    const config = /id="landing-config">([^<]+)</.exec(body)?.[1] ?? '{}';
    expect(JSON.parse(config)).toMatchObject({ enquiryPath: `/v1/forms/${CONFIG.businessId}/enquiry` });

    const assets = new Set(body.match(/\/assets\/[\w.-]+/g));
    expect([...assets].filter((asset) => asset.endsWith('.js'))).toHaveLength(1);
    for (const asset of assets) expect((await site(asset)).status, asset).toBe(200);
  });

  // The captain's choice on the HAO-207 review: the careers pages leave the form out and show the business's number.
  it('serves each recruiting page with the business number to call, no form, and a Sign in link to the app', async () => {
    for (const path of ['/careers', '/join', '/apply', '/contractors', '/partner', '/partner-info', '/app']) {
      const reply = await site(path);
      expect(reply.status, path).toBe(200);
      expect(reply.body, path).toContain(`href="tel:+447700900123"`);
      expect(reply.body, path).toContain(`href="${CONFIG.appOrigin}"`);
      expect(reply.body, path).not.toContain('<form');
      expect(reply.body, path).toContain('<div class="mcta"><a href="/#quote">');
      expect(reply.body, path).not.toContain('btn btn-wa');
      // The floating WhatsApp button asks about working for the business, not about a customer's job.
      expect(reply.body, path).toContain(
        encodeURIComponent('Hi, I would like to know about working with you'),
      );
      expect(reply.body, path).not.toContain(
        encodeURIComponent('Hi, I have a question about your handyman service'),
      );
    }
  });

  it('sets self-employment against the job on the careers page, as the old page did', async () => {
    const reply = await site('/careers');
    const left = reply.body.indexOf('Self-employed reality');
    const right = reply.body.indexOf(`Life at ${CONFIG.brandName}`);
    expect(left).toBeGreaterThan(0);
    expect(right).toBeGreaterThan(left);
    expect(reply.body).toContain('No holidays, no sick pay, no pension');
    expect(reply.body).toContain('weekends are yours');
  });

  it('sends the video pages to WhatsApp on the main number, with no upload', async () => {
    for (const path of ['/video-quote', '/video-review']) {
      const reply = await site(path);
      expect(reply.status, path).toBe(200);
      expect(reply.body, path).toContain(`https://wa.me/${CONFIG.whatsappDigits}`);
      expect(reply.body, path).not.toContain('type="file"');
      // One WhatsApp button, carrying the video message, and the number to call beside it.
      expect(reply.body.match(/class="btn btn-wa"/g) ?? [], path).toHaveLength(0);
      const main = /<a class="btn btn-amber btn-arrow" href="([^"]+)"/.exec(reply.body)?.[1] ?? '';
      expect(main, path).toContain(`https://wa.me/${CONFIG.whatsappDigits}?text=`);
      expect(main, path).toContain(encodeURIComponent('Hi, here is my video'));
      expect(reply.body, path).toContain('href="tel:+447700900123"');
    }
  });
});

describe('the number, the brand and the addresses come from the deployment', () => {
  it('writes the number, the brand and the app address into the pages and never a fixed one', () => {
    const everything = [...files]
      .filter(([path]) => /\.(html|txt|xml|json|js|svg)$/.test(path))
      .map(([, body]) => (typeof body === 'string' ? body : new TextDecoder().decode(body)))
      .join('\n');
    expect(everything).toContain(CONFIG.phoneDisplay);
    expect(everything).toContain(CONFIG.brandName);
    expect(everything).toContain(CONFIG.appOrigin);
    for (const typed of ['handyservices.app', '7449', '501762', 'Handy Services']) {
      const at = everything.indexOf(typed);
      expect(at < 0 ? '' : everything.slice(Math.max(0, at - 40), at + 60), typed).toBe('');
    }
  });

  it('refuses to build with the number or an address missing', () => {
    expect(() =>
      readSiteConfig({ ...process.env, WEBSITE_ADDRESS: '', WEBSITE_MAIN_NUMBER: '07700 900123' }),
    ).toThrow(/WEBSITE_ADDRESS.*WEBSITE_MAIN_NUMBER|WEBSITE_MAIN_NUMBER/);
  });

  it('refuses to build without the street address and postcode the Business Profile shows (HAO-725)', () => {
    for (const WEBSITE_STREET_ADDRESS of ['', '75 Holden St', '75 Holden St, Radford, Nottingham']) {
      expect(() => readSiteConfig({ ...ENV, WEBSITE_STREET_ADDRESS })).toThrow(/WEBSITE_STREET_ADDRESS/);
    }
    const config = readSiteConfig({
      ...ENV,
      WEBSITE_STREET_ADDRESS: '75 Holden St, Radford, ng7 3qh',
    });
    expect([config.streetAddress, config.postalCode]).toEqual(['75 Holden St, Radford', 'NG7 3QH']);
  });
});

describe('cookies and scripts', () => {
  it('sets no cookie and loads no sign-in or outside script apart from PostHog', async () => {
    const reply = await site('/');
    expect(reply.headers['set-cookie']).toBeUndefined();
    expect(reply.body).not.toMatch(/clerk/i);
    expect(reply.body).not.toContain('fonts.googleapis.com');
    expect(reply.body).toContain('posthog.init("phc_invented"');
    expect(reply.body).toContain('disable_session_recording":true');
  });

  it('counts visits only after checking for the visitor’s opt-out, and offers it in the footer', async () => {
    const body = (await site('/')).body;
    expect(body.indexOf('hs_visits_off')).toBeLessThan(body.indexOf('posthog.init('));
    expect(body).toContain('globalPrivacyControl');
    expect(body).toContain('Stop counting my visits');
  });

  it('counts nothing and shows no switch when no project key is set', async () => {
    useSiteConfig({ ...CONFIG, posthogKey: null });
    try {
      const bare = (await buildSite()).get('index.html');
      expect(bare).not.toContain('posthog');
      expect(bare).not.toContain('Stop counting');
    } finally {
      useSiteConfig(CONFIG);
    }
  });

  it('posts the home form to the existing form route of the business', async () => {
    const body = (await site('/')).body;
    expect(body).toContain(`"/v1/forms/${CONFIG.businessId}/enquiry"`);
    expect(body).toContain('name="hp"');
  });
});

describe('old customer links and forwards', () => {
  it.each([
    '/quote/abc',
    '/quote-link/abc',
    '/q/abc',
    '/invoice/abc',
    '/pay/abc',
    '/plan/abc',
    '/plan-preview/abc',
    '/survey/abc',
    '/review/abc',
    '/visit/abc',
    '/visit-link/abc',
    '/client/abc',
    '/confirm-slot/abc',
    '/booking-confirmed/abc',
    '/contractor-job/abc',
    '/dispatch-link/abc',
    '/my-week/abc',
    '/admin',
    '/admin/login',
    '/contractor/login',
    '/partner/login',
    '/auth/callback',
    '/api/anything',
    '/v2',
    '/v2/derby',
    '/basket',
    '/booking/date',
    '/booking/address',
    '/booking/review',
  ])('passes %s to the old app, keeping the path and query', async (path) => {
    const reply = await site(`${path}?utm=1`);
    expect(reply.status).toBe(301);
    expect(reply.headers.location).toBe(`https://www.${CONFIG.host}${path}?utm=1`);
  });

  it('keeps the method of anything but a page view', async () => {
    const reply = await site('/api/webhook', 'POST');
    expect([reply.status, reply.headers.location]).toEqual([308, `https://www.${CONFIG.host}/api/webhook`]);
  });

  it('does not pass the recruiting pages or the contractors page to the old app', async () => {
    for (const path of ['/contractors', '/partner', '/partner-info', '/app', '/quotes-we-like']) {
      const reply = await site(path);
      expect(reply.headers.location, path).toBeUndefined();
    }
  });

  it.each([
    ['/landing', '/nottingham'],
    ['/for-landlords', '/nottingham'],
    ['/landlord/anything', '/nottingham'],
    ['/empty-days', '/contractors'],
    ['/crews', '/contractors'],
    ['/l/some-ad', '/'],
    ['/labs/booking', '/'],
    ['/dispatch-preview', '/'],
    ['/training', '/'],
    ['/rewards-terms', '/'],
    ['/instant-price', '/'],
    ['/handy/some-name', '/'],
    ['/pitch/roi', '/'],
  ])('forwards %s to %s', async (from, to) => {
    const reply = await site(from);
    expect([reply.status, reply.headers.location]).toEqual([301, to]);
  });

  // HAO-2068: a search engine held the old addresses as a second copy of the landlord page and a 404.
  it.each([
    ['/property-managers', '/landlords'],
    ['/video-instant', '/video-quote'],
  ])('forwards the earlier address %s to %s, keeping the query', async (from, to) => {
    const reply = await site(`${from}?utm_source=x`);
    expect([reply.status, reply.headers.location]).toEqual([301, `${to}?utm_source=x`]);
    expect((await site(to)).status, to).toBe(200);
  });

  it('lands a visitor who arrives through /property-managers with campaign tags where the growth read counts the landlords page and that campaign', async () => {
    const reply = await site('/property-managers?utm_source=google&utm_medium=cpc&utm_campaign=nottingham');
    const landing = new URL(reply.headers.location!, `https://${CONFIG.host}`);
    expect(websitePageKey(landing.pathname)).toBe('landlords');
    expect(websiteCampaignKey(landing.searchParams.get('utm_campaign'))).toBe('nottingham');
  });
});

describe('what reaches the API from the website address', () => {
  it('sends the form route and the public read, and nothing else', async () => {
    apiSaw.length = 0;
    const form = await site(`/v1/forms/${CONFIG.businessId}/enquiry`, 'POST');
    const read = await site(`/public/v1/showcase/${CONFIG.businessId}`);
    expect(await form.body).toBe(`api:/v1/forms/${CONFIG.businessId}/enquiry`);
    expect(read.body).toBe(`api:/public/v1/showcase/${CONFIG.businessId}`);
    for (const path of ['/v1/jobs', '/webhooks/clerk', '/public/v1/quotes/x', '/public/v1/privacy-notice']) {
      const reply = await site(path);
      expect(reply.body, path).not.toContain('api:');
    }
    expect(apiSaw).toHaveLength(2);
  });

  it('keeps serving the app, with its quote links and API, on its own address', async () => {
    const shell = await get(CONFIG.appOrigin.replace('https://', ''), '/quote/demo');
    expect(shell.body).toContain('Invented demo app');
    expect((await get(CONFIG.appOrigin.replace('https://', ''), '/q/demo')).body).toBe('api:/q/demo');
  });

  it('never serves the routing list', async () => {
    const reply = await site('/_routes.json');
    expect(reply.status).toBe(404);
  });
});

describe('the cancellation terms', () => {
  // The captain's choice on the HAO-207 review: the page says what the desk tells customers, so no term is typed in it.
  it('writes no fee, percentage or notice period, and fills the terms the public read sends', async () => {
    const page = (await site('/cancellation-policy')).body;
    for (const typed of ['£75', '30%', '48 hours', '48+']) expect(page, typed).not.toContain(typed);
    const script = /<script>(\(function\(\)\{\nfetch[\s\S]*?)<\/script>/.exec(page)?.[1];
    expect(script).toBeTruthy();
    const slot = { textContent: 'written text' };
    const fetched: string[] = [];
    const document = { getElementById: (id: string) => (id === 'cancellation-terms' ? slot : null) };
    const fetch = (url: string) => {
      fetched.push(url);
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            cancellation: {
              terms:
                'cancel more than 24 hours before your booked day and you get your full deposit back; inside 24 hours the deposit is kept',
            },
          }),
      });
    };
    new Function('document', 'fetch', script!)(document, fetch);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetched).toEqual([`/public/v1/showcase/${CONFIG.businessId}`]);
    expect(slot.textContent).toBe(
      'If you need to, cancel more than 24 hours before your booked day and you get your full deposit back; inside 24 hours the deposit is kept.',
    );
  });

  it('starts WhatsApp messages about a booking, and keeps the header quote button on the quote form', async () => {
    const page = (await site('/cancellation-policy')).body;
    expect(page).toContain(encodeURIComponent('Hi, I need to move or cancel my booking'));
    expect(page).not.toContain(encodeURIComponent(' like a free quote'));
    expect(page).toContain('<div class="mcta"><a href="/#quote">');
    // The written line and the FAQ tell people to phone, so the number stays on the page, with one WhatsApp button.
    expect(page).toContain('href="tel:+447700900123"');
    expect(page.match(/class="btn btn-wa"/g) ?? []).toHaveLength(0);
  });

  it('keeps the written words when the read fails, and writes the terms slot on no other page', async () => {
    const page = (await site('/cancellation-policy')).body;
    expect(page).toContain('Ask us on WhatsApp or by phone for our cancellation terms.');
    expect((await site('/')).body).not.toContain('id="cancellation-terms"');
    expect((await site('/careers')).body).not.toContain('id="cancellation-terms"');
  });
});

describe('the gallery and reviews slot', () => {
  it('shows the reviews and the work photos the API sends, and stays hidden for an empty answer', async () => {
    const script = /<script>(\(function\(\)\{\nvar section[\s\S]*?)<\/script>/.exec(
      (await site('/')).body,
    )?.[1];
    expect(script).toBeTruthy();
    const run = async (
      answer: unknown,
    ): Promise<{
      hidden: boolean;
      texts: string[];
      images: string[];
      hrefs: string[];
      figures: { shown: boolean; rating?: string; count?: string; link?: string };
    }> => {
      interface Node_ {
        tag: string;
        children: Node_[];
        textContent?: string;
        src?: string;
        href?: string;
        hidden?: boolean;
        [key: string]: unknown;
      }
      const make = (tag: string): Node_ => {
        const n: Node_ = { tag, children: [] };
        (n as { appendChild?: (c: Node_) => Node_ }).appendChild = (c) => (n.children.push(c), c);
        (n as { setAttribute?: () => void }).setAttribute = () => {};
        return n;
      };
      const section = make('section');
      section.hidden = true;
      const body = make('div');
      const slots = {
        '[data-review-rating]': make('span'),
        '[data-review-count]': make('span'),
        '[data-review-link]': make('a'),
        '[data-review-figures]': make('li'),
      } as Record<string, Node_>;
      slots['[data-review-figures]']!.hidden = true;
      const document = {
        getElementById: (id: string) => (id === 'showcase' ? section : body),
        createElement: make,
        querySelectorAll: (selector: string) => (slots[selector] ? [slots[selector]] : []),
      };
      const fetched: string[] = [];
      const fetch = (url: string) => {
        fetched.push(url);
        return Promise.resolve({ ok: true, json: () => Promise.resolve(answer) });
      };
      new Function('document', 'fetch', script!)(document, fetch);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(fetched).toEqual([`/public/v1/showcase/${CONFIG.businessId}`]);
      const all: Node_[] = [];
      const walk = (n: Node_): void => (all.push(n), n.children.forEach(walk));
      walk(body);
      return {
        hidden: section.hidden === true,
        texts: all.map((n) => n.textContent).filter((t): t is string => !!t),
        images: all.filter((n) => n.tag === 'img').map((n) => n.src!),
        hrefs: all.filter((n) => n.tag === 'a').map((n) => n.href as string),
        figures: {
          shown: !slots['[data-review-figures]']!.hidden,
          rating: slots['[data-review-rating]']!.textContent,
          count: slots['[data-review-count]']!.textContent,
          link: slots['[data-review-link]']!.href,
        },
      };
    };
    const shown = await run({
      reviews: {
        source: 'google',
        rating: 4.8,
        count: 61,
        url: 'https://reviews.example.invalid/x',
        reviews: [{ stars: 5, text: 'Invented kind words', author: 'Invented Person' }],
      },
      workGallery: [
        { url: 'https://api.example.invalid/a.webp', media: 'photo', caption: 'A fitted shelf' },
        { url: 'https://api.example.invalid/b.webp', media: 'photo', caption: 'A real job', real: true },
      ],
      team: [{ firstName: 'Invented', role: 'Handyman', photoUrl: 'https://api.example.invalid/t.webp' }],
      videos: [
        {
          wistiaId: 'abc123',
          aspect: 1.78,
          caption: 'A short tour',
          posterUrl: 'https://api.example.invalid/v.webp',
        },
      ],
    });
    expect(shown.hidden).toBe(false);
    expect(shown.texts).toContain('Invented kind words');
    expect(shown.texts).toContain('4.8 out of 5 from 61 Google reviews');
    expect(shown.images).toEqual([
      'https://api.example.invalid/a.webp',
      'https://api.example.invalid/b.webp',
      'https://api.example.invalid/t.webp',
      'https://api.example.invalid/v.webp',
    ]);
    expect(shown.texts).toContain('Example: A fitted shelf');
    expect(shown.texts).toContain('A real job');
    expect(shown.texts).toContain('Invented, Handyman');
    expect(shown.hrefs).toEqual([
      'https://reviews.example.invalid/x',
      'https://fast.wistia.net/embed/iframe/abc123',
    ]);
    expect(shown.figures).toEqual({
      shown: true,
      rating: '4.8',
      count: '61+',
      link: 'https://reviews.example.invalid/x',
    });
    const empty = await run({});
    expect(empty.hidden).toBe(true);
    expect(empty.figures.shown).toBe(false);
  });
});

describe('a build that is not production’s', () => {
  it('writes every page noindex and refuses every crawler', async () => {
    useSiteConfig({ ...CONFIG, indexable: false });
    try {
      const staged = await buildSite();
      expect(staged.get('robots.txt')).toContain('Disallow: /');
      expect(staged.get('robots.txt')).not.toContain('Allow: /');
      for (const [path, body] of staged) {
        if (path.endsWith('.html')) expect(body, path).toContain('content="noindex,follow"');
      }
    } finally {
      useSiteConfig(CONFIG);
    }
  });

  it('is indexable only when the deployment says so', () => {
    const base = {
      ...process.env,
      WEBSITE_ADDRESS: 'a.invalid',
      SITE_ADDRESS: 'b.invalid',
      WEBSITE_BRAND_NAME: 'X',
      WEBSITE_STREET_ADDRESS: '1 Example Street, Exampleton, NG1 1AA',
      WEBSITE_MAIN_NUMBER: '+447700900123',
      WEBSITE_BUSINESS_ID: '00000000-0000-4000-8000-0000000000aa',
    };
    expect(readSiteConfig({ ...base, WEBSITE_INDEXABLE: '' }).indexable).toBe(false);
    expect(readSiteConfig({ ...base, WEBSITE_INDEXABLE: 'true' }).indexable).toBe(true);
  });
});

describe('rating and review figures', () => {
  it('are written into no page or llms file: they come from the quote page settings at visit time', () => {
    for (const [path, whole] of files) {
      if (!/\.(html|txt)$/.test(path)) continue;
      // Styles and drawings are full of numbers nobody reads.
      const body = String(whole).replace(/<(style|svg)\b[\s\S]*?<\/\1>/g, '');
      for (const typed of ['4.9', ' 130', 'g.page']) {
        const at = body.indexOf(typed);
        expect(at < 0 ? '' : body.slice(Math.max(0, at - 40), at + 40), `${path} ${typed}`).toBe('');
      }
    }
  });
});
