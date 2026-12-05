/**
 * The address form's search through our own API. Intent: piece 3 of the approved checkout plan. The
 * page asks our server, which asks the provider; only a job being asked for an address may ask; only
 * the address the customer confirms is kept; and a booking never depends on the provider answering.
 * Invented people, an embedded Postgres, a fake provider.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  QUOTE_PAGE_ROUTES,
  QuoteAddressPicked,
  QuoteAddressSuggestions,
  QuotePageView,
} from '@handy-os/contracts';
import {
  createTestDatabase,
  seedTestBusinesses,
  snapshotTestDatabase,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import type { AddressLookup } from '@handy-os/identity';
import { createFakeDocumentStore, createFakePaymentProvider } from '@handy-os/money';
import { givePostcodeOnly, seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';
import { createQuotePageRoutes } from './quote-page';

const API = 'https://api.handy.example.invalid';
/** Tuesday 6 October 2026, 11:00 in the UK. */
const NOW = new Date('2026-10-06T10:00:00Z');
const TYPED = '7 Fiction R';
const SUGGESTION = { id: 'place-fiction-row-7', main: '7 Fiction Row', secondary: 'Nottingham, UK' };
const FOUND = { line1: '7 Fiction Row', line2: '', town: 'Nottingham', postcode: 'NG1 1AA' };

const FOUND_ADDRESS = { line1: FOUND.line1, town: FOUND.town, postcode: FOUND.postcode };

let t: TestDatabase;
let seeded: SeededBusinesses;
let reset: () => Promise<void>;
let now: Date;
let routes: (request: Request) => Promise<Response>;
let asked: unknown[];
let failures: { message: string; where: string }[];
let lookup: AddressLookup;

const fakeLookup = (): AddressLookup => ({
  suggest: async (search) => {
    asked.push(search);
    return [SUGGESTION];
  },
  address: async (pick) => {
    asked.push(pick);
    return FOUND;
  },
});

const app = (addressLookup: AddressLookup | null) =>
  createQuotePageRoutes({
    db: t.db,
    payments: createFakePaymentProvider({ now: () => now }),
    documents: createFakeDocumentStore(),
    paymentWebhookSecretFor: () => 'whsec_address_search_test_only',
    publicBaseUrl: API,
    webBaseUrl: 'https://app.handy.example.invalid',
    now: () => now,
    onError: (error, where) => failures.push({ message: (error as Error).message, where }),
    addressLookup,
  });

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  reset = await snapshotTestDatabase(t);
}, 120_000);
afterAll(() => t.close());
beforeEach(async () => {
  await reset();
  now = NOW;
  asked = [];
  failures = [];
  lookup = fakeLookup();
  routes = app(lookup);
});

const path = (route: keyof typeof QUOTE_PAGE_ROUTES, token: string) =>
  QUOTE_PAGE_ROUTES[route].replace(':token', token);
const post = (to: string, body: unknown, type = 'application/json') =>
  routes(
    new Request(`${API}${to}`, {
      method: 'POST',
      headers: { 'content-type': type },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  );
const answer = async (response: Response) => [response.status, await response.json()];
const page = async (token: string) =>
  QuotePageView.parse(await (await routes(new Request(`${API}${path('view', token)}`))).json());
const session = randomUUID();
const search = (token: string, input = TYPED) => post(path('addressSearch', token), { input, session });
const pick = (token: string) => post(path('addressPick', token), { id: SUGGESTION.id, session });

/** A quoted job whose enquiry gave only the postcode, and roughly where that is. */
async function postcodeOnlyQuote() {
  const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  const fixture = await seedQuoteFixture(t.db, seeded.first, { handyman });
  await givePostcodeOnly(t.db, seeded.first, fixture.jobId, 'NG1 1AA', {
    latitude: 52.954783,
    longitude: -1.158109,
  });
  return fixture;
}

const eventCount = async () => (await t.admin<{ n: string }>('select count(*) as n from events'))[0]!.n;

describe('searching for the address of a quoted job', () => {
  it('is offered on the page only when a provider is configured', async () => {
    const { token } = await postcodeOnlyQuote();
    expect((await page(token)).serviceAddress).toEqual({ needed: false, postcode: 'NG1 1AA', search: true });
    routes = app(null);
    expect((await page(token)).serviceAddress).toEqual({ needed: false, postcode: 'NG1 1AA' });
    expect(await answer(await search(token))).toEqual([503, { error: 'search_unavailable' }]);
  });

  it('passes the words and a rounded place to the provider, and keeps nothing', async () => {
    const { token } = await postcodeOnlyQuote();
    const before = await eventCount();
    const listed = await search(token);
    expect(listed.status).toBe(200);
    expect(QuoteAddressSuggestions.parse(await listed.json())).toEqual({ suggestions: [SUGGESTION] });
    const picked = await pick(token);
    expect(picked.status).toBe(200);
    expect(QuoteAddressPicked.parse(await picked.json())).toEqual(FOUND);
    // About a kilometre: enough to favour its streets, without handing over the door.
    expect(asked).toEqual([
      { input: TYPED, session, near: { latitude: 52.95, longitude: -1.16 } },
      { id: SUGGESTION.id, session },
    ]);
    // A pick records nothing: only the address she then sends is kept.
    expect(await eventCount()).toBe(before);
    expect((await page(token)).serviceAddress).toEqual({ needed: false, postcode: 'NG1 1AA', search: true });
    expect(await t.admin("select 1 from properties where address->>'line1' = '7 Fiction Row'")).toEqual([]);
  });

  it('answers only for a job still wanting an address', async () => {
    const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
    const full = await seedQuoteFixture(t.db, seeded.first, { handyman });
    expect(await answer(await search(full.token))).toEqual([409, { error: 'not_needed' }]);

    const { token } = await postcodeOnlyQuote();
    expect((await post(path('serviceAddress', token), FOUND_ADDRESS)).status).toBe(200);
    expect(await answer(await pick(token))).toEqual([409, { error: 'not_needed' }]);
    expect(asked).toEqual([]);
  });

  it('stops once an unpaid quote’s price has lapsed', async () => {
    const { token } = await postcodeOnlyQuote();
    // Opening the quote starts its price lock.
    expect((await post(path('open', token), {})).status).toBe(200);
    now = new Date('2027-06-01T10:00:00Z');
    expect(await answer(await search(token))).toEqual([409, { error: 'not_needed' }]);
    expect(asked).toEqual([]);
  });

  it('asks nothing for a link it does not know or a request it cannot read', async () => {
    const { token } = await postcodeOnlyQuote();
    expect((await search(`${token.slice(0, -4)}AAAA`)).status).toBe(404);
    expect(await answer(await search(token, ' 7 '))).toEqual([422, { error: 'invalid' }]);
    expect(
      await answer(await post(path('addressSearch', token), { input: TYPED, session: 'not-a-session' })),
    ).toEqual([422, { error: 'invalid' }]);
    expect(await answer(await post(path('addressPick', token), { id: '../places', session }))).toEqual([
      422,
      { error: 'invalid' },
    ]);
    expect(await answer(await post(path('addressSearch', token), '{'))).toEqual([400, { error: 'invalid' }]);
    expect((await post(path('addressSearch', token), '{}', 'text/plain')).status).toBe(415);
    expect(asked).toEqual([]);
  });

  it('allows one link sixty searches an hour, then starts again', async () => {
    const { token } = await postcodeOnlyQuote();
    for (let n = 0; n < 60; n += 1) expect((await search(token)).status).toBe(200);
    expect(await answer(await search(token))).toEqual([429, { error: 'search_limit' }]);
    expect(asked).toHaveLength(60);
    // A pick is counted on its own, and the typed address is still taken.
    expect((await pick(token)).status).toBe(200);
    now = new Date(NOW.getTime() + 60 * 60_000);
    expect((await search(token)).status).toBe(200);
  });

  it('answers that the search is unavailable when the provider fails, and still takes a typed address', async () => {
    const { token } = await postcodeOnlyQuote();
    lookup.suggest = async () => {
      throw new Error('the address provider did not answer suggest: status 500');
    };
    lookup.address = async () => null;
    expect(await answer(await search(token))).toEqual([503, { error: 'search_unavailable' }]);
    expect(await answer(await pick(token))).toEqual([503, { error: 'search_unavailable' }]);
    expect(failures).toEqual([
      { message: 'the address provider did not answer suggest: status 500', where: 'quotes/address/search' },
    ]);
    expect((await post(path('serviceAddress', token), FOUND_ADDRESS)).status).toBe(200);
  });
});
