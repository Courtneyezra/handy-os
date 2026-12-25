/**
 * HAO-1707, launch of the New Year offer: the built home and Nottingham pages, loaded on 10 January, show
 * the offer whether they were built before it opened (26 December) or while it was on, carry its key to
 * the enquiry, and count a view under that key through the page's own PostHog snippet on the live build
 * only. The pages are the real build; the public read and PostHog are stand-ins that answer or record.
 */
import { NEW_YEAR_OFFER, publicOfferOf } from '@handy-os/contracts';
import { JSDOM } from 'jsdom';
import { beforeAll, expect, it, vi } from 'vitest';
import { readSiteConfig, useSiteConfig } from './config';
import { buildSite } from './site';

const READ = publicOfferOf(NEW_YEAR_OFFER);
const VISIT_DAY = new Date('2027-01-10T10:00:00Z');
const env = (indexable: string) => ({
  WEBSITE_ADDRESS: 'site.example.invalid',
  SITE_ADDRESS: 'app.example.invalid',
  WEBSITE_BRAND_NAME: 'Invented Handy Co',
  WEBSITE_MAIN_NUMBER: '+447700900123',
  WEBSITE_BUSINESS_ID: '00000000-0000-4000-8000-0000000000aa',
  WEBSITE_POSTHOG_KEY: 'phc_invented',
  WEBSITE_INDEXABLE: indexable,
});

type Built = Map<string, string | Uint8Array>;
const builds: Record<string, Built> = {};

async function build(name: string, day: string, indexable: string): Promise<void> {
  useSiteConfig(readSiteConfig(env(indexable)));
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(day) });
  try {
    builds[name] = await buildSite();
  } finally {
    vi.useRealTimers();
  }
}

beforeAll(async () => {
  await build('before-start-live', '2026-12-26T10:00:00Z', 'true');
  await build('during-live', '2027-01-10T09:00:00Z', 'true');
  await build('during-staging', '2027-01-10T09:00:00Z', 'false');
}, 180_000);

/** The page's own PostHog snippet, the one inline script that starts it: none on a staging build. */
const snippetOf = (html: string): string | undefined =>
  [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map((m) => m[1]!)
    .find((s) => s.includes('posthog.init('));

const viewsCounted = (queue: unknown): unknown[] =>
  (Array.isArray(queue) ? queue : []).filter((call) => Array.isArray(call) && call[1] === 'offer_view');

/** The built page in a browser window of its own, with the clock, the public read and PostHog's script stood in. */
async function load(name: string, path: string, script: RegExp) {
  const files = builds[name]!;
  const html = String(files.get(path));
  const asset = script.exec(html)![1]!;
  const { window } = new JSDOM(html.replace(/<script[\s\S]*?<\/script>/g, '<script></script>'), {
    url: 'https://site.example.invalid/',
    runScripts: 'outside-only',
  });
  window.eval(`(function(){var R=Date,T=${VISIT_DAY.getTime()};
    Date=class extends R{constructor(...a){a.length?super(...a):super(T)}static now(){return T}};
    window.fetch=function(){return Promise.resolve({ok:true,json:function(){return Promise.resolve(${JSON.stringify(READ)})}})};
    window.matchMedia=function(){return{matches:false}};
    window.IntersectionObserver=function(){return{observe:function(){},disconnect:function(){}}}})()`);
  const snippet = snippetOf(html);
  if (snippet) window.eval(snippet);
  const config = /<script type="application\/json" id="landing-config">([\s\S]*?)<\/script>/.exec(html);
  if (config)
    window.eval(
      `document.getElementById('landing-config')||document.body.insertAdjacentHTML('beforeend','<script type="application/json" id="landing-config"></script>');document.getElementById('landing-config').textContent=${JSON.stringify(config[1])}`,
    );
  window.eval(new TextDecoder().decode(files.get(asset.slice(1)) as Uint8Array));
  await new Promise((done) => setTimeout(done, 300));
  const text = (selector: string) => window.document.querySelector(selector)?.textContent ?? null;
  const out = {
    body: window.document.body.textContent ?? '',
    stripHidden: window.document.querySelector('#offer-strip')?.getAttribute('hidden') !== null,
    stripText: text('#offer-strip a'),
    enquiryKey: window.document.querySelector('#quote')?.getAttribute('data-offer') ?? null,
    queue: JSON.parse(String(window.eval('JSON.stringify(window.posthog||null)'))) as unknown,
    counting: window.eval('typeof window.posthog') !== 'undefined',
  };
  window.close();
  return out;
}

const loadHome = (name: string) => load(name, 'index.html', /<script src="(\/assets\/strip-[^"]+)"/);
const loadNottingham = (name: string) =>
  load(name, 'nottingham/index.html', /<script src="(\/assets\/landing-[^"]+)"/);

it.each(['before-start-live', 'during-live'])(
  'the home page built %s shows the New Year offer, sends its key with the enquiry and counts a view under it',
  async (name) => {
    const home = await loadHome(name);
    expect(home.stripHidden).toBe(false);
    expect(home.stripText).toBe(
      'New Year fix list: book a job over £100 by Sun 31 Jan and pick one small job on us.',
    );
    expect(home.enquiryKey).toBe('new-year-2027');
    expect(viewsCounted(home.queue)).toEqual([
      ['capture', 'offer_view', { variant: 'home', offer: 'new-year-2027' }],
    ]);
  },
);

it.each(['before-start-live', 'during-live'])(
  'the Nottingham page built %s shows the New Year offer, names it on the enquiry form and counts a view under its key',
  async (name) => {
    const page = await loadNottingham(name);
    expect(page.body).toContain('The New Year fix list goes with this request');
    expect(viewsCounted(page.queue)).toContainEqual([
      'capture',
      'offer_view',
      expect.objectContaining({ offer: 'new-year-2027', city: 'nottingham' }),
    ]);
  },
);

it('a staging build shows the offer too but loads no PostHog and counts nothing', async () => {
  const home = await loadHome('during-staging');
  expect(home.stripText).toContain('New Year fix list');
  expect(home.counting).toBe(false);
  const page = await loadNottingham('during-staging');
  expect(page.body).toContain('The New Year fix list goes with this request');
  expect(page.counting).toBe(false);
});
