/**
 * A homeowner's page in Your homes, driven through the real routes as the customer, the payment
 * provider and the outbound gate drive it. Intent: the approved homeowner-portal plan. After paying,
 * the booked page offers one tap that keeps the job (the account, the customer role, a 30-day private
 * link texted to the number it was booked with); the link opens a page of their own on the landlords'
 * session, and only that page; asking for a link by number reopens it and answers the same for every
 * number; leaving ends it; and words about getting in are theirs only while they wrote them. Invented
 * people, an embedded Postgres, the fake payment provider and the fake gate.
 */
import {
  API_ROUTES,
  LANDLORD_SEND_LINK_API_PATH,
  LANDLORD_SESSION_API_PATH,
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  QuotePageView,
  systemActor,
  type ApiResponse,
  type QuoteCheckoutRequest,
} from '@handy-os/contracts';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  snapshotTestDatabase,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { addLandlord, createStubAuthProvider, loadPrincipal, setAccessNotes } from '@handy-os/identity';
import {
  createFakeDocumentStore,
  createFakePaymentProvider,
  memoryObjectStore,
  type FakePaymentProvider,
} from '@handy-os/money';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';
import { PAYMENT_SIGNATURE_HEADER } from './quote-page';

const API = 'https://api.handy.example.invalid';
const WEB = 'https://app.handy.example.invalid';
const SECRET = 'whsec_portal_test_only';
/** Tuesday 6 October 2026, 11:00 in the UK. */
const NOW = new Date('2026-10-06T10:00:00Z');
const MORNING: QuoteCheckoutRequest = {
  day: '2026-10-08',
  slot: 'am',
  paymentOption: 'deposit_then_balance',
};
const OFFICE = systemActor('portal-test');
const HOUR = 3_600_000;
/** The seeded customer's number, as the seed holds it. */
const HER_WORDS = { accessNotes: 'Side gate is open', parkingNotes: 'Park on the drive' };

let t: TestDatabase;
let seeded: SeededBusinesses;
let reset: () => Promise<void>;
let providers: FakeProviders;
let payments: FakePaymentProvider;
let app: ReturnType<typeof createApp>;
let clock = NOW;
const sending: Promise<void>[] = [];

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  reset = await snapshotTestDatabase(t);
}, 120_000);
afterAll(() => t.close());
beforeEach(async () => {
  await reset();
  clock = NOW;
  providers = createFakeProviders();
  payments = createFakePaymentProvider({ now: () => clock });
  app = createApp({
    auth: {
      db: t.db,
      now: () => clock,
      clerkWebhookSigningSecret: null,
      provider: createStubAuthProvider({}),
    },
    photos: memoryObjectStore(),
    providers,
    delivery: { providers, publicSiteOrigin: WEB },
    notices: { providers, now: () => clock },
    businessId: seeded.first.businessId,
    background: (work) => void sending.push(work),
    quotePage: {
      payments,
      documents: createFakeDocumentStore(),
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: API,
      webBaseUrl: WEB,
      now: () => clock,
    },
  });
});

const quotePath = (route: keyof typeof QUOTE_PAGE_ROUTES, token: string) =>
  QUOTE_PAGE_ROUTES[route].replace(':token', token);
const post = (to: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(`${API}${to}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const page = async (token: string) =>
  QuotePageView.parse(await (await app.request(`${API}${quotePath('view', token)}`)).json());

async function pay(token: string) {
  const started = await post(quotePath('checkout', token), MORNING);
  expect(started.status).toBe(200);
  const reference = QuoteCheckoutStarted.parse(await started.json())
    .payUrl.split('/')
    .at(-1)!;
  payments.settlePayment(reference, clock);
  const delivery = payments.webhookFor(reference, SECRET, clock);
  const paid = await app.request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
    method: 'POST',
    body: delivery.rawBody,
    headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
  });
  expect(await paid.json()).toEqual({ ok: true, outcome: 'booked' });
}

/** A quoted job of the seeded customer, led by its handyman, at the seeded home. */
async function quoted() {
  const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  return { ...(await seedQuoteFixture(t.db, seeded.first, { handyman })), handyman };
}

const sentToHer = () => providers.messaging.sent.filter((message) => message.body.includes('/landlord/'));
const linkIn = (body: string) => /\/landlord\/([A-Za-z0-9_-]+)/.exec(body)![1]!;

/** The link opened in a browser: the cookie it is given for what follows. */
async function opened(token: string) {
  const answered = await post(LANDLORD_SESSION_API_PATH, { token });
  expect(answered.status).toBe(200);
  return { cookie: answered.headers.get('set-cookie')!.split(';')[0]!, body: await answered.json() };
}
const getWith = (path: string, cookie: string) => app.request(`${API}${path}`, { headers: { cookie } });
const myPage = async (cookie: string) =>
  (await (await getWith(API_ROUTES.myPortal.path, cookie)).json()) as ApiResponse<'myPortal'>;

async function keptAndOpened() {
  const job = await quoted();
  await pay(job.token);
  const kept = await post(quotePath('portal', job.token));
  expect(kept.status).toBe(200);
  const [message] = sentToHer();
  return { ...job, ...(await opened(linkIn(message!.body))), link: linkIn(message!.body) };
}

describe('keeping a paid job from the booked page', () => {
  it('offers it only once the job is paid for, then records the account and texts one private link', async () => {
    const { token, jobId } = await quoted();
    expect(await page(token)).not.toHaveProperty('portal');
    const early = await post(quotePath('portal', token));
    expect(early.status).toBe(409);
    expect(await early.json()).toEqual({ error: 'not_available' });

    await pay(token);
    expect((await page(token)).portal).toEqual({ state: 'offer' });
    const kept = await post(quotePath('portal', token));
    expect(kept.status).toBe(200);
    expect(QuotePageView.parse(await kept.json()).portal).toEqual({ state: 'kept' });

    const texts = sentToHer();
    expect(texts).toHaveLength(1);
    expect(texts[0]!.body).toContain('30 days');
    expect(texts[0]!.body).toContain(`${WEB}/landlord/`);

    const principal = await withBusiness(t.db, seeded.first, (scope) =>
      loadPrincipal(scope, seeded.first.parties.customer),
    );
    expect(principal?.roles).toEqual(['customer']);
    const events = await t.admin(
      `select type from events where business_id = $1 and type like 'portal.%' order by seq`,
      [seeded.first.businessId],
    );
    expect(events.map((row) => row.type).slice(-2)).toEqual(['portal.joined', 'portal.link_issued']);

    // A second tap makes nothing and sends nothing.
    expect((await post(quotePath('portal', token))).status).toBe(200);
    expect(sentToHer()).toHaveLength(1);
  });

  it('is not offered to a landlord, whose pages have their own door', async () => {
    const { token } = await quoted();
    await pay(token);
    const [{ value }] = await t.admin(
      `select value from party_identifiers where business_id = $1 and party_id = $2 and kind = 'phone_e164'`,
      [seeded.first.businessId, seeded.first.parties.customer],
    );
    await withBusiness(t.db, seeded.first, (scope) =>
      addLandlord(scope, { name: 'Pat Landlord', phone: value, kind: 'landlord', by: OFFICE }),
    );
    expect(await page(token)).not.toHaveProperty('portal');
    expect((await post(quotePath('portal', token))).status).toBe(409);
    expect(sentToHer()).toHaveLength(0);
  });
});

describe('the homeowner’s own page', () => {
  it('opens on the link with their jobs, their next visit and their home, and no other route', async () => {
    const { jobId, token, cookie, body, handyman } = await keptAndOpened();
    expect(body).toEqual({ ok: true, portal: true });

    const mine = await myPage(cookie);
    expect(mine.jobs.map((job) => job.jobId)).toEqual([jobId]);
    expect(mine.jobs[0]).toMatchObject({ state: 'booked', day: '2026-10-08', quotePath: `/quote/${token}` });
    expect(mine.next).toMatchObject({ jobId, day: '2026-10-08' });
    expect(mine.homes).toHaveLength(1);
    expect(handyman).toBeTruthy();

    // Every landlord route is closed to the customer role, and the cookie reaches nothing else.
    for (const route of Object.values(API_ROUTES)) {
      if (!route.path.startsWith('/v1/landlord') || route.path.startsWith('/v1/landlord/portal')) continue;
      const answered = await app.request(
        `${API}${route.path.replace(/:\w+/g, '00000000-0000-4000-8000-000000000000')}`,
        {
          method: route.method ?? 'GET',
          headers: { cookie, 'content-type': 'application/json' },
          ...(route.method === 'POST' ? { body: '{}' } : {}),
        },
      );
      expect(answered.status, route.path).not.toBe(200);
    }
    expect((await getWith(API_ROUTES.me.path, cookie)).status).toBe(401);
  });

  it('keeps how to get in on the home for the handyman, and never shows or replaces the office’s words', async () => {
    const { cookie } = await keptAndOpened();
    const propertyId = (await myPage(cookie)).homes[0]!.propertyId;
    const url = API_ROUTES.myPortalAccess.path.replace(':propertyId', propertyId);
    const saved = await post(url, HER_WORDS, { cookie });
    expect(saved.status).toBe(200);
    const home = ((await saved.json()) as ApiResponse<'myPortal'>).homes[0]!;
    expect(home).toMatchObject({ ...HER_WORDS, editable: true });
    const row = await t.admin(
      `select access_notes, parking_notes from properties where business_id = $1 and id = $2`,
      [seeded.first.businessId, propertyId],
    );
    expect(row).toEqual([{ access_notes: HER_WORDS.accessNotes, parking_notes: HER_WORDS.parkingNotes }]);

    await withBusiness(t.db, seeded.first, (scope) =>
      setAccessNotes(scope, {
        propertyId,
        accessNotes: 'Alarm code with the office.',
        parkingNotes: '',
        by: OFFICE,
      }),
    );
    const after = (await myPage(cookie)).homes[0]!;
    expect(after).toMatchObject({ accessNotes: null, parkingNotes: null, editable: false });
    expect(JSON.stringify(after)).not.toContain('Alarm');
    expect((await post(url, { accessNotes: 'Mine again', parkingNotes: '' }, { cookie })).status).toBe(409);
  });

  it('reads a home of another business as nothing', async () => {
    const { cookie } = await keptAndOpened();
    const url = API_ROUTES.myPortalAccess.path.replace(':propertyId', seeded.second.propertyId);
    expect((await post(url, HER_WORDS, { cookie })).status).toBe(404);
    const row = await t.admin(`select access_notes from properties where id = $1`, [
      seeded.second.propertyId,
    ]);
    expect(row[0]!.access_notes).toBeNull();
  });
});

describe('asking for a link by number', () => {
  it('answers the same for every number, sends only to an open account, and renews no more than hourly', async () => {
    const { link, cookie } = await keptAndOpened();
    const before = providers.messaging.sent.length;
    const known = '07700 900200';
    // The seeded customer's own number, as the seed holds it.
    const [{ value }] = await t.admin(
      `select value from party_identifiers where business_id = $1 and party_id = $2 and kind = 'phone_e164'`,
      [seeded.first.businessId, seeded.first.parties.customer],
    );
    void known;
    const stranger = await post(LANDLORD_SEND_LINK_API_PATH, { mobile: '07700 900999' });
    const asked = await post(LANDLORD_SEND_LINK_API_PATH, { mobile: value });
    expect(await stranger.json()).toEqual(await asked.json());
    await Promise.all(sending);
    // Within the hour of the first link: nothing new is made, and the first still opens.
    expect(providers.messaging.sent).toHaveLength(before);
    expect((await getWith(API_ROUTES.myPortal.path, cookie)).status).toBe(200);

    clock = new Date(NOW.getTime() + 2 * HOUR);
    await post(LANDLORD_SEND_LINK_API_PATH, { mobile: value });
    await Promise.all(sending);
    const fresh = sentToHer().at(-1)!;
    expect(linkIn(fresh.body)).not.toBe(link);
    expect((await post(LANDLORD_SESSION_API_PATH, { token: link })).status).toBe(404);
    expect((await opened(linkIn(fresh.body))).body).toEqual({ ok: true, portal: true });
  });
});

describe('leaving', () => {
  it('ends the link and the customer role, and leaves the job and its own link as they were', async () => {
    const { cookie, link, token, jobId } = await keptAndOpened();
    const left = await post(API_ROUTES.myPortalLeave.path, undefined, { cookie });
    expect(await left.json()).toEqual({ ok: true });
    expect((await getWith(API_ROUTES.myPortal.path, cookie)).status).toBe(401);
    expect((await post(LANDLORD_SESSION_API_PATH, { token: link })).status).toBe(404);
    const principal = await withBusiness(t.db, seeded.first, (scope) =>
      loadPrincipal(scope, seeded.first.parties.customer),
    );
    expect(principal?.roles).toEqual([]);
    expect((await page(token)).portal).toEqual({ state: 'offer' });
    const [job] = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select({ id: schema.jobs.id })
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId))),
    );
    expect(job?.id).toBe(jobId);
  });
});
