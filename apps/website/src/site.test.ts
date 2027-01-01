/**
 * The landlord offer page (HAO-568, piece 1): the captain chose a join form that texts the landlord
 * their own page, 12 months with 14 days to cancel, and the first 50 homes' first month free. The
 * page reads those figures from the contracts and carries no clock.
 */
import { FOUNDING_OFFER, LANDLORD_PLAN, landlordOfferPath } from '@handy-os/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { landlordOffer } from './content/property-managers';
import { showcasePath } from './pages/showcase';

const BUSINESS = '00000000-0000-4000-8000-0000000000aa';

beforeEach(() => {
  vi.stubEnv('WEBSITE_PROFILE_URL', 'https://maps.example.invalid/profile');
  vi.stubEnv('WEBSITE_INSTAGRAM_URL', 'https://www.instagram.com/handymannottingham/');
  vi.stubEnv('WEBSITE_ADDRESS', 'handy.example.invalid');
  vi.stubEnv('SITE_ADDRESS', 'app.handy.example.invalid');
  vi.stubEnv('WEBSITE_BRAND_NAME', 'Handy Example');
  vi.stubEnv('WEBSITE_STREET_ADDRESS', '1 Example Street, Exampleton, NG1 1AA');
  vi.stubEnv('WEBSITE_MAIN_NUMBER', '+447700900123');
  vi.stubEnv('WEBSITE_BUSINESS_ID', BUSINESS);
});
afterEach(() => vi.unstubAllEnvs());

const built = async () => {
  const { buildSite } = await import('./site');
  return buildSite();
};

type Business = { address: { streetAddress: string; postalCode: string }; sameAs: string[] };

it("states the profile address and links in every page's business data (HAO-725)", async () => {
  vi.stubEnv('WEBSITE_STREET_ADDRESS', '75 Holden St, Radford, NG7 3QH');
  const files = await built();
  const businessOn = (path: string): Business => {
    const blocks = [
      ...String(files.get(path)).matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g),
    ];
    const all = blocks.flatMap((m) => [JSON.parse(m[1]!)].flat());
    return all.find((b) => b['@type'] === 'HomeAndConstructionBusiness') as Business;
  };
  for (const path of ['index.html', 'nottingham/index.html', 'derby/index.html']) {
    const business = businessOn(path);
    expect(business.address.streetAddress, path).toBe('75 Holden St, Radford');
    expect(business.address.postalCode, path).toBe('NG7 3QH');
    expect(business.sameAs, path).toEqual([
      'https://maps.example.invalid/profile',
      'https://www.instagram.com/handymannottingham/',
    ]);
  }
  expect(String(files.get('index.html'))).not.toContain('aggregateRating');
});

it('serves the offer page at its address with the join form, and no copy at the old one', async () => {
  const files = await built();
  const fresh = String(files.get('landlords/index.html'));

  // HAO-2068: the old address forwards here (src/routes.ts), so the build writes no second copy to be indexed.
  expect(files.has('property-managers/index.html')).toBe(false);
  const heading = /<h1[\s\S]*?<\/h1>/.exec(fresh)?.[0].replace(/<[^>]*>/g, ' ');
  expect(heading?.split(/\s+/).join(' ').trim()).toBe('Your tenants message us. You just say yes.');
  expect(fresh).toContain('<link rel="canonical" href="https://handy.example.invalid/landlords"');
  expect(fresh).toContain('<form class="enquiry" data-landlord-offer');
  expect(fresh).toContain(JSON.stringify(landlordOfferPath(BUSINESS)));
  expect(fresh).toContain('name="callFirst"');
  expect(fresh).toContain('name="hp"');
});

it('reads its figures from the plan: the fee, 12 months, 14 days and the first 50 homes', async () => {
  const html = String((await built()).get('landlords/index.html'));

  expect(html).toContain(`£${LANDLORD_PLAN.monthlyFeePence / 100} a month`);
  expect(html).toContain(`At least ${LANDLORD_PLAN.minimumMonths} months`);
  expect(html).toContain(`${LANDLORD_PLAN.coolingOffDays} days to change your mind`);
  expect(html).toContain(`The first ${FOUNDING_OFFER.homes} homes get their first month free`);
});

it('carries the approved plan’s evidence: both sourced renter facts, the Awaab’s Law news and the insurance', async () => {
  const html = String((await built()).get('landlords/index.html'));

  expect(html).toContain(
    'Of renters in agent-managed homes who reported an emergency repair, 68% waited more than 24 hours for a reply (Citizens Advice, 3 June 2026)',
  );
  expect(html).toContain('46% were unhappy with the answer (English Housing Survey 2024–25)');
  expect(html).toContain(
    'The government plans to extend Awaab’s Law to private rentals, and names 2027 as the earliest start.',
  );
  expect(html).toContain('£2M insured');
  // The Google rating and reviews come from the same public read as the city pages, whose team it shows.
  expect(html).toContain(`"showcasePath":${JSON.stringify(showcasePath(BUSINESS))}`);
  expect(html).toMatch(/<section id="team"[\s\S]*?alt="Craig, /);
  // The approved plan names Ben and the handymen, by name and photo, as the page's proof.
  expect(html).toMatch(/<section id="team"[\s\S]*?alt="Ben"[\s\S]*?Ben, from[\s\S]*?Handy Example/);
  expect(html).toContain('A free home’s first visit is booked once its first month is paid.');
});

// HAO-760: the problem section sits under the hero and still carries every message and both numbers with no script.
it('shows the go-between story under the hero with every message and both numbers, with no script', async () => {
  const html = String((await built()).get('landlords/index.html'));
  const story = /<section id="story"[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';
  const text = story
    .replace(/<script[\s\S]*?<\/script>/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');
  const { story: words } = landlordOffer.content;

  expect(html.indexOf('<section id="story"')).toBeGreaterThan(html.indexOf('id="hero"'));
  expect(html.indexOf('<section id="story"')).toBeLessThan(html.indexOf('<section id="demo"'));
  expect(text).toContain('Every repair makes you the go-between.');
  for (const message of words.usual.messages) expect(text).toContain(message.text);
  for (const line of words.handy.captions) expect(text).toContain(line);
  // The two numbers are the messages that go through the landlord and the one tap.
  expect(words.tiles.messages.figure).toBe(String(words.usual.messages.length));
  expect(text).toContain(`${words.tiles.messages.figure} ${words.tiles.messages.label}`);
  expect(text).toContain(`${words.tiles.tap.figure} ${words.tiles.tap.label}`);
  expect(text).toContain('An invented example.');
  expect(html).not.toContain('id="compare"');
});

// One simple example of a repair, with no price.
it('shows one invented repair from the tenant’s message to the home’s record, with no price', async () => {
  const html = String((await built()).get('landlords/index.html'));
  const demo = /<section id="demo"[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';
  const text = demo.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

  expect(text).toContain('The kitchen tap is leaking and it will not turn off.');
  expect(text).toContain('Yes, go ahead');
  expect(text).toContain('Photos and what it cost are on the home’s record');
  expect(text).toContain('An invented example.');
  expect(text).not.toMatch(/£\s?\d/);
});

it('has no limited-time words and no WhatsApp join link', async () => {
  const html = String((await built()).get('landlords/index.html'));
  const text = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ');

  expect(text).not.toMatch(
    /hurry|today only|limited time|offer ends|ends (today|soon|tonight)|last chance|act now|while stocks/i,
  );
  // Nothing on the page reaches WhatsApp: joining is the form or a call.
  expect(html).not.toContain('wa.me');
  expect(html).toContain('href="tel:+447700900123"');
});

it('loads its own script and stylesheet parts from the landing pages’ build', async () => {
  const files = await built();
  const html = String(files.get('landlords/index.html'));
  const assets = new Set(html.match(/\/assets\/[\w.-]+/g));

  expect([...assets].filter((asset) => asset.endsWith('.js'))).toEqual([
    expect.stringMatching(/^\/assets\/offer-/),
  ]);
  for (const asset of assets) expect(files.has(asset.slice(1)), asset).toBe(true);
});

it('lists the new address in the sitemap and not the old one', async () => {
  const sitemap = String((await built()).get('sitemap.xml'));

  expect(sitemap).toContain('https://handy.example.invalid/landlords<');
  expect(sitemap).not.toContain('/property-managers<');
});

const OPEN_DAY = new Date('2026-12-08T10:00:00Z');
const CLOSED_DAY = new Date('2026-12-21T10:00:00Z');

async function builtOn(day: Date): Promise<Map<string, string | Uint8Array>> {
  vi.useFakeTimers({ toFake: ['Date'], now: day });
  try {
    const { buildSite } = await import('./site');
    return await buildSite();
  } finally {
    vi.useRealTimers();
  }
}

it('writes the Christmas offer into the home page and both city pages while it is on (HAO-723)', async () => {
  const files = await builtOn(OPEN_DAY);
  const home = String(files.get('index.html'));
  expect(home).toContain('id="offer-strip"');
  expect(home).not.toMatch(/id="offer-strip"[^>]* hidden/);
  expect(home).toContain('Christmas offer: book a job over £100 by Sun 20 Dec');
  expect(home).toContain(`/public/v1/offer/${BUSINESS}`);
  for (const city of ['nottingham', 'derby']) {
    const html = String(files.get(`${city}/index.html`));
    expect(html).toContain('"liveOffer":{"key":"christmas-2026"');
    expect(html).toContain(`"offerPath":${JSON.stringify(`/public/v1/offer/${BUSINESS}`)}`);
    expect(html).toContain('Book by Sunday 20 December');
  }
});

it('writes no offer into a build made after the offer’s close: no strip, no built offer, no snow, no Christmas', async () => {
  const files = await builtOn(CLOSED_DAY);
  const pages = ['index.html', 'nottingham/index.html', 'derby/index.html'].map((p) => String(files.get(p)));
  expect(pages[0]).toMatch(/id="offer-strip"[^>]* hidden/);
  for (const html of pages) {
    expect(html).not.toContain('data-built');
    expect(html).not.toContain('liveOffer');
    expect(html).not.toMatch(/christmas/i);
    expect(html).not.toMatch(/snow/i);
  }
  expect(pages[1]).toContain('Local Handyman');
  expect(pages[2]).toContain('Local Handyman');
});

const NEW_YEAR_DAY = new Date('2027-01-10T10:00:00Z');
const FEBRUARY_DAY = new Date('2027-02-01T10:00:00Z');
const ROUTES = (files: Map<string, string | Uint8Array>) =>
  JSON.parse(String(files.get('_routes.json'))) as {
    offerClose?: { endsAt: string; folder: string; pages: string[] };
  };

it('writes the New Year offer with a list icon and no snow while it is on, and no Christmas', async () => {
  const files = await builtOn(NEW_YEAR_DAY);
  const home = String(files.get('index.html'));
  expect(home).toContain('New Year fix list: book a job over £100 by Sun 31 Jan');
  expect(home).not.toContain('❄');
  for (const city of ['nottingham', 'derby']) {
    const html = String(files.get(`${city}/index.html`));
    expect(html).toContain('"liveOffer":{"key":"new-year-2027"');
    expect(html).toContain('Book by Sunday 31 January');
    expect(html).toContain('in a different kind of work from the job you book');
    expect(html).toContain('lucide-list-checks');
    expect(html).not.toContain('lucide-snowflake');
    expect(html).not.toMatch(/christmas/i);
  }
});

it('writes each page that carries an offer again with none, and tells the web service when to send it', async () => {
  const files = await builtOn(NEW_YEAR_DAY);
  expect(ROUTES(files).offerClose).toEqual({
    endsAt: '2027-01-31T23:59:59.999Z',
    folder: 'no-offer',
    pages: ['/', '/nottingham', '/derby'],
  });
  const plain = {
    standard: {
      '': 'Local handyman and trades in',
      'nottingham/': 'Local Handyman',
      'derby/': 'Local Handyman',
    },
    'price-first': {
      '': 'Know your price before you book',
      'nottingham/': 'A fixed price before you book',
      'derby/': 'A fixed price before you book',
    },
  };
  for (const version of ['standard', 'price-first'] as const)
    for (const [path, heading] of Object.entries(plain[version])) {
      const file = `_v/no-offer/${version}/${path}index.html`;
      expect(files.has(file), file).toBe(true);
      const html = String(files.get(file));
      expect(html, file).toContain(heading);
      expect(html, file).not.toContain('data-built');
      expect(html, file).not.toContain('liveOffer');
      expect(html, file).not.toContain('New Year');
    }
});

it('writes no no-offer versions and no expiry list when the build holds no offer, in February too', async () => {
  for (const day of [CLOSED_DAY, FEBRUARY_DAY]) {
    const files = await builtOn(day);
    expect(ROUTES(files).offerClose, day.toISOString()).toBeUndefined();
    expect([...files.keys()].filter((path) => path.startsWith('_v/no-offer/'))).toEqual([]);
    for (const path of ['index.html', 'nottingham/index.html', 'derby/index.html']) {
      const html = String(files.get(path));
      expect(html, path).not.toContain('data-built');
      expect(html, path).not.toContain('liveOffer');
      expect(html, path).not.toMatch(/new year|christmas/i);
    }
  }
});

it('makes the offer’s key part of what the home page’s form posts', async () => {
  const home = String((await builtOn(OPEN_DAY)).get('index.html'));
  expect(home).toContain("form.getAttribute('data-offer')");
});
