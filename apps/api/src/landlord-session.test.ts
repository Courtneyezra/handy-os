/**
 * A landlord's private link as their way in. The intent is piece 1 of the captain's approved plan for
 * landlords without a login: "the private link's token becomes a session cookie scoped to that
 * landlord, with the landlord role's rights", every tab works on it, Plan included, and a landlord
 * with no session can have their link sent to them "at most once an hour". The real routes and
 * payment webhook, an embedded Postgres and fake providers; everyone here is invented, on Ofcom's
 * drama numbers.
 */
import { receiveMessage } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  LANDLORD_AGREEMENT,
  LANDLORD_SEND_LINK_API_PATH,
  LANDLORD_SESSION_API_PATH,
  systemActor,
  type ApiResponse,
  type ApiRoute,
} from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { addHome, addLandlord, createStubAuthProvider, issueLandlordLink } from '@handy-os/identity';
import {
  createFakeDocumentStore,
  createFakePaymentProvider,
  memoryObjectStore,
  type FakePaymentProvider,
} from '@handy-os/money';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from './app';
import { PAYMENT_SIGNATURE_HEADER } from './quote-page';

const API = 'https://api.handy.example.invalid';
const WEB = 'https://app.handy.example.invalid';
const SECRET = 'whsec_landlord_session_test_only';
/** Friday 4 December 2026, 10:00 in the UK. */
const NOW = new Date('2026-12-04T10:00:00Z');
const BY = systemActor('landlord-session-test');
const MINUTE = 60_000;

let t: TestDatabase;
let first: SeededBusiness;
let second: SeededBusiness;
let providers: FakeProviders;
let payments: FakePaymentProvider;
let app: ReturnType<typeof createApp>;
const sending: Promise<void>[] = [];

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  t = await createTestDatabase();
  ({ first, second } = await seedTestBusinesses(t.db));
  providers = createFakeProviders();
  payments = createFakePaymentProvider({ now: () => new Date() });
  app = createApp({
    auth: {
      db: t.db,
      now: () => new Date(),
      clerkWebhookSigningSecret: null,
      provider: createStubAuthProvider({}),
    },
    photos: memoryObjectStore(),
    providers,
    delivery: { providers, publicSiteOrigin: WEB },
    privacyNotice: { businessId: first.businessId },
    background: (work) => void sending.push(work),
    // Wording taken as approved and no founding offer, so joining takes the first month at once.
    landlordAgreement: { version: LANDLORD_AGREEMENT.version, approvedOn: '2026-01-01' },
    landlordFoundingHomes: 0,
    quotePage: {
      payments,
      documents: createFakeDocumentStore(),
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: `${API}/`,
      webBaseUrl: WEB,
    },
  });
}, 300_000);
afterAll(async () => {
  await t?.close();
  vi.useRealTimers();
});

let serial = 600;
const mobile = () => `+447700900${serial++}`;

/** A landlord with one home, and a link to their page. */
const landlordAt = (business: SeededBusiness, address: string, phone = mobile()) =>
  withBusiness(t.db, business, async (scope) => {
    const writing = { by: BY, createdFrom: 'staff' as const };
    const landlord = await addLandlord(scope, { ...writing, name: 'Example', phone, kind: 'landlord' });
    const home = await addHome(scope, {
      ...writing,
      landlordId: landlord.landlordId,
      address,
      tenants: [],
    });
    const link = await issueLandlordLink(scope, { landlordId: landlord.landlordId, by: BY, now: new Date() });
    return { ...landlord, propertyId: home.propertyId, phone, token: link.token };
  });

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(`${API}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

const get = (path: string, headers: Record<string, string>) => app.request(`${API}${path}`, { headers });

/** The link opened in a browser: the cookie it is given for what follows. */
const opened = async (token: string) => {
  const answered = await post(LANDLORD_SESSION_API_PATH, { token });
  expect(answered.status).toBe(200);
  const header = answered.headers.get('set-cookie')!;
  return { cookie: header.split(';')[0]!, header };
};

const ok = async <T>(response: Response | Promise<Response>): Promise<T> => {
  const answered = await response;
  const body = await answered.json();
  expect(answered.status, JSON.stringify(body)).toBe(200);
  return body as T;
};

const homesSeen = async (cookie: string, headers: Record<string, string> = {}) =>
  (await ok<ApiResponse<'myLandlord'>>(get(API_ROUTES.myLandlord.path, { cookie, ...headers }))).homes.map(
    (home) => home.address,
  );

describe('a private link’s session', () => {
  it('is a cookie for the landlord’s own routes, which no script can read, until the link runs out', async () => {
    const landlord = await landlordAt(first, '1 Cookie Road, Beeston, NG9 2AB');

    const { header } = await opened(landlord.token);

    expect(header.split('; ').slice(1)).toEqual([
      'Path=/v1/landlord',
      // Thirty days, in seconds.
      'Max-Age=2592000',
      'HttpOnly',
      'SameSite=Lax',
      'Secure',
    ]);
    const closed = await app.request(`${API}${LANDLORD_SESSION_API_PATH}`, { method: 'DELETE' });
    expect(closed.headers.get('set-cookie')).toContain('handy_landlord=; Path=/v1/landlord; Max-Age=0;');
  });

  it('reads only its own landlord, across two landlords and two businesses', async () => {
    const mine = await landlordAt(first, '2 Own Street, Derby, DE1 1AA');
    const neighbour = await landlordAt(first, '3 Neighbour Street, Derby, DE1 1AA');
    const elsewhere = await landlordAt(second, '4 Elsewhere Street, Derby, DE1 1AA');
    const sessions = await Promise.all([mine, neighbour, elsewhere].map((one) => opened(one.token)));

    expect(await homesSeen(sessions[0]!.cookie)).toEqual(['2 Own Street, Derby, DE1 1AA']);
    expect(await homesSeen(sessions[1]!.cookie)).toEqual(['3 Neighbour Street, Derby, DE1 1AA']);
    expect(await homesSeen(sessions[2]!.cookie)).toEqual(['4 Elsewhere Street, Derby, DE1 1AA']);
    // Naming another business moves nothing: the link says whose it is.
    expect(await homesSeen(sessions[0]!.cookie, { [BUSINESS_HEADER]: second.businessId })).toEqual([
      '2 Own Street, Derby, DE1 1AA',
    ]);
  });

  it('opens no route but the landlord’s own', async () => {
    const landlord = await landlordAt(first, '5 Desk Street, Derby, DE1 1AA');
    const { cookie } = await opened(landlord.token);
    const others = (Object.values(API_ROUTES) as ApiRoute[]).filter(
      (route) => route.path.startsWith('/v1/') && !/^\/v1\/landlord(\/|$)/.test(route.path),
    );
    expect(others.some((route) => route.path.startsWith('/v1/desk/'))).toBe(true);

    const let_in: string[] = [];
    for (const route of others) {
      const answered = await app.request(`${API}${route.path.replace(/:\w+/g, randomUUID())}`, {
        method: route.method ?? 'GET',
        headers: { cookie, 'content-type': 'application/json', [BUSINESS_HEADER]: first.businessId },
        ...(route.method && route.method !== 'GET' ? { body: '{}' } : {}),
      });
      if (answered.status !== 401) let_in.push(`${route.method ?? 'GET'} ${route.path} ${answered.status}`);
    }
    expect(let_in).toEqual([]);
  });

  it('refuses a change sent as a form, which another page could send with the cookie', async () => {
    const landlord = await landlordAt(first, '6 Form Street, Derby, DE1 1AA');
    const { cookie } = await opened(landlord.token);

    const answered = await app.request(`${API}${API_ROUTES.myAddHome.path}`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'text/plain' },
      body: JSON.stringify({ address: '7 Form Street, Derby, DE1 1AA', ownerName: null, tenants: [] }),
    });

    expect(answered.status).toBe(415);
    expect(await homesSeen(cookie)).toEqual(['6 Form Street, Derby, DE1 1AA']);
  });

  it('joins the plan on the card page, keeps its limits and leaves', async () => {
    const landlord = await landlordAt(first, '8 Plan Street, Derby, DE1 1AA');
    const { cookie } = await opened(landlord.token);

    const { url } = await ok<ApiResponse<'myPlanJoin'>>(
      post(
        API_ROUTES.myPlanJoin.path,
        { agreementVersion: LANDLORD_AGREEMENT.version, propertyIds: [landlord.propertyId] },
        { cookie },
      ),
    );
    const page = url.slice(url.lastIndexOf('/') + 1);
    payments.completeCardPage(page, new Date());
    const delivery = payments.cardPageWebhookFor(page, SECRET, new Date());
    await ok(
      app.request(`${API}/webhooks/payments/${first.businessId}`, {
        method: 'POST',
        body: delivery.rawBody,
        headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
      }),
    );

    expect(await ok(get(API_ROUTES.myPlan.path, { cookie }))).toMatchObject({
      status: 'active',
      card: { last4: '4242' },
      payments: [{ pence: 3000, status: 'paid' }],
    });
    expect(
      await ok(
        post(
          API_ROUTES.myPlanLimits.path,
          { spendingLimitPence: 0, emergencyLimitPence: 10_000 },
          { cookie },
        ),
      ),
    ).toMatchObject({ spendingLimitPence: 0, emergencyLimitPence: 10_000 });
    expect(await ok(post(API_ROUTES.myPlanLeave.path, { leave: true }, { cookie }))).toMatchObject({
      status: 'ended',
    });
  });
});

describe('asking for a private link by number', () => {
  /** Ask, then wait for what the answer did not. */
  const ask = async (number: string) => {
    const answered = await post(LANDLORD_SEND_LINK_API_PATH, { mobile: number });
    await Promise.all(sending.splice(0));
    return [answered.status, await answered.json()] as const;
  };
  const sentTo = (phone: string) => providers.messaging.sent.filter((message) => message.to.endsWith(phone));
  const tokenIn = (words: string) => /\/landlord\/([A-Za-z0-9_-]{44})/.exec(words)![1]!;
  const wait = (minutes: number) => vi.setSystemTime(new Date(Date.now() + minutes * MINUTE));

  it('texts a landlord a link that opens their page, at most once an hour', async () => {
    vi.setSystemTime(NOW);
    const phone = mobile();
    await withBusiness(t.db, first, (scope) =>
      addLandlord(scope, { by: BY, createdFrom: 'staff', name: 'Robin Example', phone, kind: 'landlord' }),
    );

    // Typed as a person types it.
    expect(await ask(`0${phone.slice(3)}`)).toEqual([200, { ok: true }]);
    expect(sentTo(phone)).toMatchObject([{ channel: 'sms' }]);
    await opened(tokenIn(sentTo(phone)[0]!.body));

    wait(59);
    expect(await ask(phone)).toEqual([200, { ok: true }]);
    expect(sentTo(phone)).toHaveLength(1);
    // The link already sent still opens.
    await opened(tokenIn(sentTo(phone)[0]!.body));

    wait(2);
    await ask(phone);
    expect(sentTo(phone)).toHaveLength(2);
    await opened(tokenIn(sentTo(phone)[1]!.body));
  });

  it('answers a number that is no landlord’s the same way, and sends it nothing', async () => {
    const before = providers.messaging.sent.length;

    expect(await ask(mobile())).toEqual([200, { ok: true }]);

    expect(providers.messaging.sent).toHaveLength(before);
  });

  it('sends on WhatsApp while the landlord’s window is open', async () => {
    vi.setSystemTime(NOW);
    const phone = mobile();
    await withBusiness(t.db, first, (scope) =>
      addLandlord(scope, { by: BY, createdFrom: 'staff', name: 'Jo Example', phone, kind: 'landlord' }),
    );
    await receiveMessage(
      t.db,
      first,
      {
        channel: 'whatsapp',
        from: `whatsapp:${phone}`,
        to: `whatsapp:${first.businessPhone}`,
        body: 'Can I see my homes?',
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now: () => new Date() },
    );

    await ask(phone);

    expect(sentTo(phone)).toMatchObject([{ channel: 'whatsapp' }]);
  });
});
