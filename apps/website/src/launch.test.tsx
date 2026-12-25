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

const BUSINESS = '00000000-0000-4000-8000-0000000000aa';
const READ_PATH = `/public/v1/offer/${BUSINESS}`;
const ENQUIRY_PATH = `/v1/forms/${BUSINESS}/enquiry`;
/** A visit: when the page is opened, and what the public read answers then. */
interface Visit {
  at: string;
  read: { offer: unknown };
}
const BEFORE_OPENING: Visit = { at: '2026-12-27T12:00:00Z', read: { offer: null } };
const WHILE_LIVE: Visit = { at: VISIT_DAY.toISOString(), read: READ };

/**
 * The built page in a browser window of its own: the clock at the visit, PostHog's script stood in, and
 * a fetch that answers the public read only at its own address, with the visit's answer, and records
 * every other request, so a page that reads a wrong address shows no offer.
 */
async function load(name: string, path: string, script: RegExp, visit: Visit) {
  const files = builds[name]!;
  const html = String(files.get(path));
  const asset = script.exec(html)![1]!;
  const { window } = new JSDOM(html.replace(/<script[\s\S]*?<\/script>/g, '<script></script>'), {
    url: 'https://site.example.invalid/',
    runScripts: 'outside-only',
  });
  window.eval(`(function(){var R=Date,T=${Date.parse(visit.at)};
    Date=class extends R{constructor(...a){a.length?super(...a):super(T)}static now(){return T}};
    window.__sent=[];
    window.fetch=function(u,init){
      u=String(u);
      if(u===${JSON.stringify(READ_PATH)})return Promise.resolve({ok:true,json:function(){return Promise.resolve(${JSON.stringify(visit.read)})}});
      window.__sent.push({url:u,method:init&&init.method,body:init&&init.body});
      return Promise.resolve({ok:true,status:202,json:function(){return Promise.resolve({ok:true})}})};
    window.matchMedia=function(){return{matches:false}};
    window.IntersectionObserver=function(){return{observe:function(){},disconnect:function(){}}}})()`);
  for (const inline of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) window.eval(inline[1]!);
  const config = /<script type="application\/json" id="landing-config">([\s\S]*?)<\/script>/.exec(html);
  if (config)
    window.eval(
      `document.getElementById('landing-config')||document.body.insertAdjacentHTML('beforeend','<script type="application/json" id="landing-config"></script>');document.getElementById('landing-config').textContent=${JSON.stringify(config[1])}`,
    );
  window.eval(new TextDecoder().decode(files.get(asset.slice(1)) as Uint8Array));
  const settle = () => new Promise((done) => setTimeout(done, 300));
  await settle();
  const text = (selector: string) => window.document.querySelector(selector)?.textContent ?? null;
  const shown = {
    body: window.document.body.textContent ?? '',
    stripHidden: window.document.querySelector('#offer-strip')?.getAttribute('hidden') !== null,
    stripText: text('#offer-strip a'),
    enquiryKey: window.document.querySelector('#quote')?.getAttribute('data-offer') ?? null,
    queue: JSON.parse(String(window.eval('JSON.stringify(window.posthog||null)'))) as unknown,
    counting: window.eval('typeof window.posthog') !== 'undefined',
  };
  // Fill the form as a visitor does and send it; the POST is what the business receives.
  window.eval(`(function(){
    function put(el,v){var proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto,'value').set.call(el,v);
      el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}))}
    var form=document.querySelector('form#quote')||document.querySelector('form');
    var message=form.querySelector('textarea');
    var phone=form.querySelector('input[type=tel],input[placeholder^="Phone"],input[name=phone]');
    var postcode=form.querySelector('input[placeholder^="Postcode"],input[name=postcode]');
    put(message,'A dripping tap');if(phone)put(phone,'07700 900456');if(postcode)put(postcode,'NG1 1AA');
    var button=form.querySelector('button[type=submit]');button.click()})()`);
  await settle();
  const sent = JSON.parse(String(window.eval('JSON.stringify(window.__sent)'))) as {
    url: string;
    method?: string;
    body?: string;
  }[];
  const enquiries = sent
    .filter((call) => call.url.endsWith(ENQUIRY_PATH) || call.url.includes('/enquiry'))
    .map((call) => JSON.parse(call.body ?? '{}') as { offer?: string });
  window.close();
  return { ...shown, enquiries };
}

const loadHome = (name: string, visit: Visit) =>
  load(name, 'index.html', /<script src="(\/assets\/strip-[^"]+)"/, visit);
const loadNottingham = (name: string, visit: Visit) =>
  load(name, 'nottingham/index.html', /<script src="(\/assets\/landing-[^"]+)"/, visit);

const STRIP = 'New Year fix list: book a job over £100 by Sun 31 Jan and pick one small job on us.';

it('the home page built before the offer opens shows none on the day before it opens and the offer once it is live, on the same build', async () => {
  const before = await loadHome('before-start-live', BEFORE_OPENING);
  expect(before.stripHidden).toBe(true);
  expect(before.enquiryKey).toBeNull();
  expect(viewsCounted(before.queue)).toEqual([]);
  expect(before.enquiries).toHaveLength(1);
  expect(before.enquiries[0]!.offer).toBeUndefined();

  const live = await loadHome('before-start-live', WHILE_LIVE);
  expect(live.stripHidden).toBe(false);
  expect(live.stripText).toBe(STRIP);
  expect(live.enquiryKey).toBe('new-year-2027');
  expect(viewsCounted(live.queue)).toEqual([
    ['capture', 'offer_view', { variant: 'home', offer: 'new-year-2027' }],
  ]);
  expect(live.enquiries.map((e) => e.offer)).toEqual(['new-year-2027']);
});

it('the home page built while the offer is live shows it and sends its key with the enquiry', async () => {
  const home = await loadHome('during-live', WHILE_LIVE);
  expect(home.stripText).toBe(STRIP);
  expect(viewsCounted(home.queue)).toEqual([
    ['capture', 'offer_view', { variant: 'home', offer: 'new-year-2027' }],
  ]);
  expect(home.enquiries.map((e) => e.offer)).toEqual(['new-year-2027']);
});

it('the Nottingham page built before the offer opens shows none before it opens and the offer once it is live, on the same build', async () => {
  const before = await loadNottingham('before-start-live', BEFORE_OPENING);
  expect(before.body).not.toContain('New Year fix list');
  expect(viewsCounted(before.queue)).toEqual([]);
  expect(before.enquiries).toHaveLength(1);
  expect(before.enquiries[0]!.offer).toBeUndefined();

  const live = await loadNottingham('before-start-live', WHILE_LIVE);
  expect(live.body).toContain('The New Year fix list goes with this request');
  expect(viewsCounted(live.queue)).toContainEqual([
    'capture',
    'offer_view',
    expect.objectContaining({ offer: 'new-year-2027', city: 'nottingham' }),
  ]);
  expect(live.enquiries.map((e) => e.offer)).toEqual(['new-year-2027']);
});

it('the Nottingham page built while the offer is live shows it and sends its key with the enquiry', async () => {
  const page = await loadNottingham('during-live', WHILE_LIVE);
  expect(page.body).toContain('The New Year fix list goes with this request');
  expect(page.enquiries.map((e) => e.offer)).toEqual(['new-year-2027']);
});

it('a staging build shows the offer too but loads no PostHog and counts nothing', async () => {
  const home = await loadHome('during-staging', WHILE_LIVE);
  expect(home.stripText).toContain('New Year fix list');
  expect(home.counting).toBe(false);
  const page = await loadNottingham('during-staging', WHILE_LIVE);
  expect(page.body).toContain('The New Year fix list goes with this request');
  expect(page.counting).toBe(false);
});
