/**
 * Ben's landlords through the desk's routes, and a landlord's own homes through their private link's
 * session: a landlord's homes
 * and tenants are added by Ben or by the landlord, one home at a time or from a pasted list; a number
 * Handy already knows never makes a second person; and a tenant moved out is a tenant no longer. The
 * intent is change 1 of the approved landlord plan (homes). An embedded Postgres, a stub login and
 * fake providers; every person and address here is invented.
 */
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { receiveMessage } from '@handy-os/comms';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  LANDLORD_SESSION_API_PATH,
  type ApiResponse,
} from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin, loadPrincipal } from '@handy-os/identity';
import { systemActor } from '@handy-os/contracts';
import { memoryObjectStore } from '@handy-os/money';
import { and, eq, isNull } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';

/** Monday 26 October 2026, 10:00 in the UK (GMT). */
const NOW = new Date('2026-10-26T10:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
const APP_ORIGIN = 'https://app.handy-os.example.invalid';

let t: Awaited<ReturnType<typeof createTestDatabase>>;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;
let providers: FakeProviders;
let clock = NOW;

const LOGINS = ['ben', 'handyman'] as const;
type Login = (typeof LOGINS)[number];

const app = (extra: Partial<Parameters<typeof createApp>[0]> = {}) =>
  createApp({
    photos: memoryObjectStore(),
    providers,
    delivery: { providers, publicSiteOrigin: APP_ORIGIN },
    auth: {
      db: t.db,
      now: () => clock,
      clerkWebhookSigningSecret: null,
      provider: createStubAuthProvider(
        Object.fromEntries(
          LOGINS.map((login) => [
            login,
            { provider: 'clerk', subject: `user_${login}`, expiresAt: new Date('2027-12-31T00:00:00Z') },
          ]),
        ),
      ),
    },
    ...extra,
  });

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  providers = createFakeProviders();
  await withBusiness(t.db, seeded.first, async (scope) => {
    const logins = { ben: seeded.first.parties.operator, handyman: seeded.first.parties.contractor };
    for (const [login, partyId] of Object.entries(logins))
      await linkLogin(scope, {
        partyId,
        provider: 'clerk',
        subject: `user_${login}`,
        by: systemActor('landlords-test'),
      });
  });
});
afterAll(() => t.close());

const desk = (method: 'GET' | 'POST', path: string, body?: unknown, as: Login = 'ben', using = app()) =>
  using.request(`${ORIGIN}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${as}`,
      [BUSINESS_HEADER]: seeded.first.businessId,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const ok = async <T>(response: Response | Promise<Response>): Promise<T> => {
  const answered = await response;
  const body = await answered.json();
  expect(answered.status, JSON.stringify(body)).toBe(200);
  return body as T;
};

const path = (route: keyof typeof API_ROUTES, params: Record<string, string> = {}) =>
  Object.entries(params).reduce<string>(
    (built, [name, value]) => built.replace(`:${name}`, value),
    API_ROUTES[route].path,
  );

let serial = 100;
const mobile = () => `07700 900${serial++}`;
const e164 = (typed: string) => `+44${typed.replace(/\s/g, '').slice(1)}`;

const addLandlord = async (name: string, kind: 'landlord' | 'manager' = 'landlord', phone = mobile()) => ({
  phone,
  ...(await ok<{ landlordId: string }>(desk('POST', path('deskAddLandlord'), { name, mobile: phone, kind }))),
});

const addHome = (landlordId: string, address: string, tenants: { name: string; mobile: string }[]) =>
  desk('POST', path('deskAddHome', { landlordId }), { address, ownerName: null, tenants });

const read = (landlordId: string) =>
  ok<ApiResponse<'deskLandlord'>>(desk('GET', path('deskLandlord', { landlordId })));

const partyOfPhone = (typed: string) =>
  withBusiness(t.db, seeded.first, async (scope) => {
    const rows = await scope.tx
      .select({ partyId: schema.partyIdentifiers.partyId })
      .from(schema.partyIdentifiers)
      .where(
        and(
          eq(schema.partyIdentifiers.businessId, scope.businessId),
          eq(schema.partyIdentifiers.value, e164(typed)),
        ),
      );
    return [...new Set(rows.map((row) => row.partyId))];
  });

const liveTenancies = (partyId: string) =>
  withBusiness(t.db, seeded.first, (scope) =>
    scope.tx
      .select()
      .from(schema.tenancies)
      .where(
        and(
          eq(schema.tenancies.businessId, scope.businessId),
          eq(schema.tenancies.tenantPartyId, partyId),
          isNull(schema.tenancies.endedAt),
        ),
      ),
  );

const rolesOf = (partyId: string) =>
  withBusiness(t.db, seeded.first, async (scope) => (await loadPrincipal(scope, partyId))?.roles ?? []);

describe("Ben's landlords", () => {
  it('keeps one person for a number Handy already knows, however often the tenant is added', async () => {
    const tenant = mobile();
    const arrived = await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'whatsapp',
        from: `whatsapp:${e164(tenant)}`,
        to: `whatsapp:${seeded.first.businessPhone}`,
        body: 'Hello, do you fix fences?',
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now: () => clock },
    );
    expect(arrived.outcome).toBe('recorded');
    const [known] = await partyOfPhone(tenant);
    const { landlordId } = await addLandlord('Robin Example');
    const address = '14 Test Road, Nottingham, NG1 1AA';

    await ok(addHome(landlordId, address, [{ name: 'Sam Example', mobile: tenant }]));
    await ok(addHome(landlordId, '14  test road, nottingham, ng11aa', [{ name: 'Sam', mobile: tenant }]));

    expect(await partyOfPhone(tenant)).toEqual([known]);
    expect(await liveTenancies(known!)).toHaveLength(1);
    expect((await read(landlordId)).homes).toMatchObject([
      { address, tenants: [{ name: 'Sam Example', mobile: e164(tenant), welcomedAt: null }] },
    ]);
    expect(await rolesOf(known!)).toContain('tenant');
  });

  it('holds several tenants to a home, and one who moved out is a tenant no longer', async () => {
    const { landlordId } = await addLandlord('Jo Example');
    const [first, second] = [mobile(), mobile()];
    await ok(
      addHome(landlordId, '2 Sample Street, Derby, DE1 1AA', [
        { name: 'Ash Example', mobile: first },
        { name: 'Blair Example', mobile: second },
      ]),
    );
    const [home] = (await read(landlordId)).homes;
    const leaving = home!.tenants.find((tenant) => tenant.name === 'Ash Example')!;

    await ok(desk('POST', path('deskMoveOut', { tenancyId: leaving.tenancyId })));

    expect((await read(landlordId)).homes).toMatchObject([
      { tenants: [{ name: 'Blair Example' }], movedOut: [{ name: 'Ash Example' }] },
    ]);
    const [gone] = await partyOfPhone(first);
    expect(await liveTenancies(gone!)).toHaveLength(0);
    expect(await rolesOf(gone!)).not.toContain('tenant');
  });

  it("refuses a home another landlord holds, the landlord's own number as a tenant, and half an address", async () => {
    const holder = await addLandlord('Kit Example');
    const other = await addLandlord('Lee Example');
    const address = '3 Sample Street, Derby, DE1 1AB';
    await ok(addHome(holder.landlordId, address, []));
    const refusal = async (response: Response | Promise<Response>) => {
      const answered = await response;
      return [answered.status, ((await answered.json()) as { error: string }).error];
    };

    expect(await refusal(addHome(other.landlordId, address, []))).toEqual([422, 'home_held_by_another']);
    expect(
      await refusal(
        addHome(other.landlordId, '4 Sample Street, Derby, DE1 1AB', [{ name: 'Lee', mobile: other.phone }]),
      ),
    ).toEqual([422, 'tenant_is_the_landlord']);
    expect(await refusal(addHome(other.landlordId, 'DE1 1AB', []))).toEqual([422, 'address_unread']);
    expect((await read(other.landlordId)).homes).toEqual([]);
  });

  it('lets only someone who manages landlords add one', async () => {
    const answered = await desk(
      'POST',
      path('deskAddLandlord'),
      { name: 'Nia Example', mobile: mobile(), kind: 'landlord' },
      'handyman',
    );
    expect(answered.status).toBe(403);
  });

  it('counts the next call from when Ben says he spoke to them', async () => {
    const { landlordId } = await addLandlord('Mo Example');
    expect(await read(landlordId)).toMatchObject({ lastSpokeAt: null, ring: { why: 'joined', due: true } });

    await ok(desk('POST', path('deskLandlordNote', { landlordId }), { text: 'Rang them.', spoke: true }));

    expect(await read(landlordId)).toMatchObject({
      lastSpokeAt: NOW.toISOString(),
      ring: { why: 'quarterly', due: false, dueAt: '2027-01-26T10:00:00.000Z' },
    });
  });
});

describe("a landlord's homes on their private link", () => {
  const tokenIn = (words: string) => /\/landlord\/([A-Za-z0-9_-]{44})/.exec(words)?.[1];
  const link = async (landlordId: string, send: boolean) => {
    const made = await ok<ApiResponse<'deskLandlordLink'>>(
      desk('POST', path('deskLandlordLink', { landlordId }), { send }),
    );
    return { ...made, token: tokenIn(made.url)! };
  };
  const post = (using: ReturnType<typeof app>, to: string, body: unknown, cookie = '') =>
    using.request(`${ORIGIN}${to}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify(body),
    });
  /** The link opened in a browser: the cookie it is given for what follows. */
  const opened = async (token: string, using = app()) => {
    const answered = await post(using, LANDLORD_SESSION_API_PATH, { token });
    expect(answered.status).toBe(200);
    return answered.headers.get('set-cookie')!.split(';')[0]!;
  };
  const page = (cookie: string) => app().request(`${ORIGIN}${path('myLandlord')}`, { headers: { cookie } });

  it('is texted to the landlord, and takes a pasted list', async () => {
    const landlord = await addLandlord('Pat Example', 'manager');
    const made = await link(landlord.landlordId, true);
    expect(made.sent).toBe(true);
    const text = providers.messaging.sent.filter((message) => message.to === e164(landlord.phone)).at(-1);
    expect(tokenIn(text!.body)).toBe(made.token);

    const cookie = await opened(made.token);
    const tenant = mobile();
    const list = await ok(
      post(
        app(),
        path('myAddHomeList'),
        {
          text: [
            `5 Sample Street, Derby, DE1 1AB, Rae Example, ${tenant}, owner: Olu Example`,
            '6 Sample Street, Derby, Rae Example',
          ].join('\n'),
        },
        cookie,
      ),
    );
    expect(list).toEqual({
      saved: 1,
      refused: [{ line: 2, text: '6 Sample Street, Derby, Rae Example', why: 'address' }],
    });

    expect(await ok(page(cookie))).toMatchObject({
      name: 'Pat Example',
      manager: true,
      homes: [
        {
          address: '5 Sample Street, Derby, DE1 1AB',
          ownerName: 'Olu Example',
          tenants: [{ name: 'Rae Example', mobile: e164(tenant) }],
        },
      ],
    });
  });

  it('stops opening once a newer link is made or thirty days have passed', async () => {
    const { landlordId } = await addLandlord('Quin Example');
    const first = await link(landlordId, false);
    const firstCookie = await opened(first.token);
    const second = await link(landlordId, false);
    const cookie = await opened(second.token);

    expect((await post(app(), LANDLORD_SESSION_API_PATH, { token: first.token })).status).toBe(404);
    expect((await page(firstCookie)).status).toBe(401);
    expect((await page(cookie)).status).toBe(200);
    const home = { address: '7 Sample Street, Derby, DE1 1AB', ownerName: null, tenants: [] };
    clock = new Date(NOW.getTime() + 31 * 24 * 60 * 60 * 1000);
    try {
      expect((await post(app(), LANDLORD_SESSION_API_PATH, { token: second.token })).status).toBe(404);
      expect((await page(cookie)).status).toBe(401);
      expect((await post(app(), path('myAddHome'), home, cookie)).status).toBe(401);
    } finally {
      clock = NOW;
    }
    expect((await read(landlordId)).homes).toEqual([]);
  });

  const inStaging = () => app({ stagingAllowlist: { phones: ['+447700900999'], emails: [] } });

  it('in staging refuses a number that is neither allowlisted nor invented', async () => {
    const { landlordId } = await addLandlord('Rio Example');
    const cookie = await opened((await link(landlordId, false)).token);
    const answered = await post(
      inStaging(),
      path('myAddHome'),
      {
        address: '8 Sample Street, Derby, DE1 1AB',
        ownerName: null,
        tenants: [{ name: 'Sky Example', mobile: '07911 123456' }],
      },
      cookie,
    );
    expect([answered.status, await answered.json()]).toEqual([422, { error: 'not_allowed_in_staging' }]);
  });

  // HAO-840: staging keeps invented tenants so the crew can walk a landlord's flow without a tester's phone.
  it('in staging keeps an invented test number that is not on the allowlist', async () => {
    const { landlordId } = await addLandlord('Tess Example');
    const cookie = await opened((await link(landlordId, false)).token);
    const answered = await post(
      inStaging(),
      path('myAddHome'),
      {
        address: '9 Sample Street, Derby, DE1 1AB',
        ownerName: null,
        tenants: [{ name: 'Ola Example', mobile: '01632 960123' }],
      },
      cookie,
    );
    expect(answered.status).toBe(200);
  });
});
