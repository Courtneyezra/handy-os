/**
 * A signed-in landlord joins the plan, sets their limits and leaves. The intent is change 5 of the
 * approved landlord plan (monthly fee): "joining, a saved card, a monthly charge for each home,
 * leaving, the spending limit that lets small repairs go ahead", and "The first visit is offered at
 * joining"; the captain's rule that no landlord is charged before the agreement's wording is
 * approved. The real routes and payment webhook, an embedded Postgres, a stub login and the fake
 * card provider; everyone here is invented, on Ofcom's drama numbers.
 */
import {
  API_ROUTES,
  BUSINESS_HEADER,
  LANDLORD_AGREEMENT,
  systemActor,
  type ApiResponse,
} from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { addHome, addLandlord, createStubAuthProvider, linkLogin } from '@handy-os/identity';
import {
  createFakeDocumentStore,
  createFakePaymentProvider,
  leavePlan,
  memoryObjectStore,
  runLandlordPlanClock,
  setPlanHome,
  type FakePaymentProvider,
} from '@handy-os/money';
import { joinedPlan } from '@handy-os/money/testing';
import { correctLetRooms } from '@handy-os/orchestration';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from './app';
import { PAYMENT_SIGNATURE_HEADER } from './quote-page';

const API = 'https://api.handy.example.invalid';
const WEB = 'https://app.handy.example.invalid';
const SECRET = 'whsec_landlord_plan_test_only';
/** Friday 4 December 2026, 10:00 in the UK. */
const NOW = new Date('2026-12-04T10:00:00Z');
const BY = systemActor('landlord-plan-route-test');

let t: TestDatabase;
let business: SeededBusiness;
let payments: FakePaymentProvider;
let app: ReturnType<typeof createApp>;
let elm: string;

const scoped = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, business, work);

/**
 * The tests join under wording taken as approved, with no founding offer unless a test asks for one;
 * `null` leaves the app the agreement it ships with.
 */
const APPROVED = { version: LANDLORD_AGREEMENT.version, approvedOn: '2026-01-01' };
const appWith = (
  landlordAgreement: { version: number; approvedOn: string | null } | null = APPROVED,
  foundingHomes = 0,
) =>
  createApp({
    auth: {
      db: t.db,
      now: () => new Date(),
      clerkWebhookSigningSecret: null,
      provider: createStubAuthProvider(
        Object.fromEntries(
          ['priya', 'handyman', 'asha', 'ravi', 'mira', 'noor', 'lena', 'kit', 'jo', 'sam'].map((login) => [
            login,
            { provider: 'clerk', subject: `user_${login}`, expiresAt: new Date('2027-12-31T00:00:00Z') },
          ]),
        ),
      ),
    },
    photos: memoryObjectStore(),
    ...(landlordAgreement ? { landlordAgreement } : {}),
    landlordFoundingHomes: foundingHomes,
    quotePage: {
      payments,
      documents: createFakeDocumentStore(),
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: `${API}/`,
      webBaseUrl: WEB,
    },
  } as Parameters<typeof createApp>[0]);

const request = (
  route: 'myPlan' | 'myPlanJoin' | 'myPlanLimits' | 'myPlanLeave',
  body?: unknown,
  { as = 'priya', using = app } = {},
) =>
  using.request(`${API}${API_ROUTES[route].path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      authorization: `Bearer ${as}`,
      [BUSINESS_HEADER]: business.businessId,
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

/** A landlord with one home and a sign-in. */
const landlordWithHome = (login: string, phone: string, address: string) =>
  scoped(async (scope) => {
    const writing = { by: BY, createdFrom: 'staff' as const };
    const landlord = await addLandlord(scope, { ...writing, name: 'Example', phone, kind: 'landlord' });
    await linkLogin(scope, {
      partyId: landlord.partyId,
      provider: 'clerk',
      subject: `user_${login}`,
      by: BY,
    });
    const home = await addHome(scope, {
      ...writing,
      landlordId: landlord.landlordId,
      address,
      tenants: [],
    });
    return { landlordId: landlord.landlordId, propertyId: home.propertyId };
  });

const plan = () => ok<ApiResponse<'myPlan'>>(request('myPlan'));
const join = () => ({ agreementVersion: LANDLORD_AGREEMENT.version, propertyIds: [elm] });

const visitsFor = (propertyId: string) =>
  scoped((scope) =>
    scope.tx
      .select({ id: schema.homeVisits.id })
      .from(schema.homeVisits)
      .where(
        and(eq(schema.homeVisits.businessId, scope.businessId), eq(schema.homeVisits.propertyId, propertyId)),
      ),
  );

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  payments = createFakePaymentProvider({ now: () => new Date() });
  app = appWith();
  await scoped(async (scope) => {
    await linkLogin(scope, {
      partyId: business.parties.contractor,
      provider: 'clerk',
      subject: 'user_handyman',
      by: BY,
    });
    const writing = { by: BY, createdFrom: 'staff' as const };
    const landlord = await addLandlord(scope, {
      ...writing,
      name: 'Priya Example',
      phone: '+447700900975',
      kind: 'landlord',
    });
    await linkLogin(scope, { partyId: landlord.partyId, provider: 'clerk', subject: 'user_priya', by: BY });
    elm = (
      await addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '14 Test Road, Beeston, NG9 2AB',
        tenants: [],
      })
    ).propertyId;
  });
}, 300_000);
afterAll(async () => {
  await t?.close();
  vi.useRealTimers();
});

describe("a landlord's plan on their own page", () => {
  it('opens no card page while the agreement’s wording is not approved', async () => {
    const closed = appWith({ version: LANDLORD_AGREEMENT.version, approvedOn: null });

    expect(await ok<ApiResponse<'myPlan'>>(request('myPlan', undefined, { using: closed }))).toMatchObject({
      open: false,
      status: 'none',
    });
    const refused = await request('myPlanJoin', join(), { using: closed });
    expect(refused.status).toBe(422);
    expect(await refused.json()).toEqual({ error: 'joining_closed' });
    expect(await plan()).toMatchObject({ open: true, status: 'none' });
  });

  it('refuses a landlord who agrees to version 1 after version 2 has shipped, and makes no plan', async () => {
    const refused = await request('myPlanJoin', { agreementVersion: 1, propertyIds: [elm] });

    expect(refused.status).toBe(422);
    expect(await refused.json()).toEqual({ error: 'agreement_changed' });
    expect(await plan()).toMatchObject({ status: 'none' });
  });

  it('is refused to somebody who is not a landlord', async () => {
    expect((await request('myPlan', undefined, { as: 'handyman' })).status).toBe(403);
  });

  it('is joined once the card page is completed: £30 taken, the next charge a month on, a visit offered', async () => {
    const { url } = await ok<ApiResponse<'myPlanJoin'>>(request('myPlanJoin', join()));
    expect(await plan()).toMatchObject({ status: 'joining', payments: [] });
    expect(await visitsFor(elm)).toEqual([]);

    const page = url.slice(url.lastIndexOf('/') + 1);
    payments.completeCardPage(page, new Date());
    const delivery = payments.cardPageWebhookFor(page, SECRET, new Date());
    const heard = await app.request(`${API}/webhooks/payments/${business.businessId}`, {
      method: 'POST',
      body: delivery.rawBody,
      headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
    });
    expect(await heard.json()).toEqual({ ok: true, outcome: 'card_page' });
    expect(await visitsFor(elm)).toHaveLength(1);

    expect(await plan()).toMatchObject({
      status: 'active',
      joinedOn: '2026-12-04',
      card: { last4: '4242' },
      nextCharge: { on: '2027-01-04', pence: 3000 },
      spendingLimitPence: 15_000,
      emergencyLimitPence: 25_000,
      homes: [{ propertyId: elm, onPlan: true }],
      leaving: { refundPence: 3000 },
      payments: [{ on: '2026-12-04', pence: 3000, homes: 1, status: 'paid' }],
    });
  });

  it('keeps the limits they set, and leaving inside 14 days pays the fee back', async () => {
    expect(
      await ok<ApiResponse<'myPlan'>>(
        request('myPlanLimits', { spendingLimitPence: 0, emergencyLimitPence: 10_000 }),
      ),
    ).toMatchObject({ spendingLimitPence: 0, emergencyLimitPence: 10_000 });

    const left = await ok<ApiResponse<'myPlan'>>(request('myPlanLeave', { leave: true }));

    expect(left).toMatchObject({
      status: 'ended',
      nextCharge: null,
      card: null,
      payments: [{ pence: 3000, status: 'refunded' }],
    });
  });
});

describe('a plan whose payment is failing', () => {
  it('shows the failed month with the months behind it that are taken once it is paid', async () => {
    const writing = { by: BY, createdFrom: 'staff' as const };
    const { landlordId, propertyId } = await scoped(async (scope) => {
      const landlord = await addLandlord(scope, {
        ...writing,
        name: 'Asha Example',
        phone: '+447700900976',
        kind: 'landlord',
      });
      await linkLogin(scope, { partyId: landlord.partyId, provider: 'clerk', subject: 'user_asha', by: BY });
      const home = await addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '22 Test Road, Beeston, NG9 2AB',
        tenants: [],
      });
      return { ...landlord, propertyId: home.propertyId };
    });
    await joinedPlan(t.db, business, { landlordId, propertyIds: [propertyId], at: NOW, provider: payments });
    payments.declineCards('insufficient_funds');
    const money = { db: t.db, context: business, provider: payments };
    for (const day of ['2027-01-04', '2027-01-07', '2027-01-11']) {
      vi.setSystemTime(new Date(`${day}T10:00:00Z`));
      await runLandlordPlanClock(money, new Date());
    }
    // February and March pass while January's £30 is out of tries.
    vi.setSystemTime(new Date('2027-03-05T10:00:00Z'));
    await runLandlordPlanClock(money, new Date());

    const shown = await ok<ApiResponse<'myPlan'>>(request('myPlan', undefined, { as: 'asha' }));
    expect(shown.owed).toEqual({
      pence: 3000,
      state: 'failed',
      nextTryOn: null,
      later: { months: 2, pence: 6000 },
    });
    // March is already among the months behind, so the next payment is April's.
    expect(shown.nextCharge).toEqual({ on: '2027-04-04', pence: 3000 });
    vi.setSystemTime(NOW);
  });
});

describe('a plan with a month passed over for having no homes', () => {
  it('shows the first month it will really be charged as the next payment, not the one that passed', async () => {
    const writing = { by: BY, createdFrom: 'staff' as const };
    const { landlordId, propertyId } = await scoped(async (scope) => {
      const landlord = await addLandlord(scope, {
        ...writing,
        name: 'Ravi Example',
        phone: '+447700900977',
        kind: 'landlord',
      });
      await linkLogin(scope, { partyId: landlord.partyId, provider: 'clerk', subject: 'user_ravi', by: BY });
      const home = await addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '24 Test Road, Beeston, NG9 2AB',
        tenants: [],
      });
      return { ...landlord, propertyId: home.propertyId };
    });
    const { planId } = await joinedPlan(t.db, business, {
      landlordId,
      propertyIds: [propertyId],
      at: NOW,
      provider: payments,
    });
    const change = (onPlan: boolean, day: string) =>
      scoped((scope) =>
        setPlanHome(scope, { planId, propertyId, onPlan, by: BY, now: new Date(`${day}T10:00:00Z`) }),
      );
    // No home on 4 January, so no charge is raised for it; a home comes back on 10 January.
    await change(false, '2026-12-20');
    vi.setSystemTime(new Date('2027-01-04T10:00:00Z'));
    await runLandlordPlanClock({ db: t.db, context: business, provider: payments }, new Date());
    await change(true, '2027-01-10');
    vi.setSystemTime(new Date('2027-01-11T10:00:00Z'));

    const shown = await ok<ApiResponse<'myPlan'>>(request('myPlan', undefined, { as: 'ravi' }));
    expect(shown.nextCharge).toEqual({ on: '2027-02-04', pence: 3000 });
    vi.setSystemTime(NOW);
  });
});

describe('the founding offer on the plan view', () => {
  const founding = () => appWith(APPROVED, 50);

  it('does not offer a second free month for a home that has had one', async () => {
    const { landlordId, propertyId } = await landlordWithHome(
      'noor',
      '+447700900982',
      '32 Test Road, Beeston, NG9 2AB',
    );
    const { planId } = await joinedPlan(t.db, business, {
      landlordId,
      propertyIds: [propertyId],
      at: NOW,
      provider: payments,
      foundingHomes: 50,
    });
    await scoped((scope) => leavePlan(scope, { planId, leave: true, by: BY, now: NOW }));

    const view = await ok<ApiResponse<'myPlan'>>(
      request('myPlan', undefined, { as: 'noor', using: founding() }),
    );

    expect(view.status).toBe('ended');
    expect(view.homes).toEqual([expect.objectContaining({ propertyId, freeMonthUsed: true })]);
    expect(view.foundingHomesLeft).toBe(49);
  });

  it('shows a try left past the hold as no plan, so the landlord joins again and is counted afresh', async () => {
    const { propertyId } = await landlordWithHome('mira', '+447700900981', '31 Test Road, Beeston, NG9 2AB');
    const using = founding();
    await ok(
      request(
        'myPlanJoin',
        { agreementVersion: LANDLORD_AGREEMENT.version, propertyIds: [propertyId] },
        { as: 'mira', using },
      ),
    );
    const view = () => ok<ApiResponse<'myPlan'>>(request('myPlan', undefined, { as: 'mira', using }));

    expect(await view()).toMatchObject({ status: 'joining', foundingHomesLeft: 48 });
    vi.setSystemTime(new Date(NOW.getTime() + 4 * 86_400_000));
    expect(await view()).toMatchObject({ status: 'none', foundingHomesLeft: 49 });
    vi.setSystemTime(NOW);
  });
});

describe('a home’s let rooms on the plan view (agreement version 4: £5 a month more for each let room after the first)', () => {
  const view = (as: string) => ok<ApiResponse<'myPlan'>>(request('myPlan', undefined, { as }));

  it('prices a home on the plan with the let rooms its landlord states, in its line and the next payment', async () => {
    const { landlordId, propertyId } = await landlordWithHome(
      'kit',
      '+447700900984',
      '34 Test Road, Beeston, NG9 2AB',
    );
    await joinedPlan(t.db, business, { landlordId, propertyIds: [propertyId], at: NOW, provider: payments });
    const stated = await app.request(`${API}/v1/landlord/homes/${propertyId}/facts`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer kit',
        [BUSINESS_HEADER]: business.businessId,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ bedrooms: 4, letRooms: 4, dwellingType: null, noGas: false }),
    });
    expect(stated.status).toBe(200);

    // £30 + 3 × £5.
    expect(await view('kit')).toMatchObject({
      homes: [{ propertyId, onPlan: true, letRooms: 4, monthlyPence: 4500 }],
      nextCharge: { on: '2027-01-04', pence: 4500 },
    });
  });

  it('prices a home not on a plan at what it would join at: with the room fee now, without it on a version 3 plan', async () => {
    const joining = await landlordWithHome('jo', '+447700900985', '35 Test Road, Beeston, NG9 2AB');
    const onVersion3 = await landlordWithHome('sam', '+447700900986', '36 Test Road, Beeston, NG9 2AB');
    await joinedPlan(t.db, business, {
      landlordId: onVersion3.landlordId,
      propertyIds: [onVersion3.propertyId],
      at: NOW,
      provider: payments,
      agreementVersion: 3,
    });
    const shared = await scoped(async (scope) => {
      const home = await addHome(scope, {
        by: BY,
        createdFrom: 'staff',
        landlordId: onVersion3.landlordId,
        address: '37 Test Road, Beeston, NG9 2AB',
        tenants: [],
      });
      return home.propertyId;
    });
    // Ben records the rooms, as he does from a home's record.
    await scoped((scope) =>
      correctLetRooms(scope, { propertyId: joining.propertyId, letRooms: 3, by: BY }, NOW),
    );
    await scoped((scope) => correctLetRooms(scope, { propertyId: shared, letRooms: 6, by: BY }, NOW));

    expect((await view('jo')).homes).toEqual([
      expect.objectContaining({
        propertyId: joining.propertyId,
        onPlan: false,
        letRooms: 3,
        monthlyPence: 4000,
      }),
    ]);
    // The clock stands still here, so both homes share one creation time and their order follows their random ids.
    const samHomes = (await view('sam')).homes;
    expect(samHomes).toHaveLength(2);
    expect(samHomes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ propertyId: onVersion3.propertyId, onPlan: true, monthlyPence: 3000 }),
        expect.objectContaining({ propertyId: shared, onPlan: false, letRooms: 6, monthlyPence: 3000 }),
      ]),
    );
  });
});

describe('the agreement as shipped', () => {
  it('keeps joining closed on the shipped version 4 until the captain approves its words', async () => {
    const { propertyId } = await landlordWithHome('lena', '+447700900983', '33 Test Road, Beeston, NG9 2AB');
    const shipped = appWith(null);
    const view = () =>
      ok<ApiResponse<'myPlan'>>(request('myPlan', undefined, { as: 'lena', using: shipped }));

    expect(await view()).toMatchObject({ open: false, agreementVersion: 4, status: 'none' });
    const refused = await request(
      'myPlanJoin',
      { agreementVersion: 4, propertyIds: [propertyId] },
      { as: 'lena', using: shipped },
    );
    expect(refused.status).toBe(422);
    expect(await refused.json()).toEqual({ error: 'joining_closed' });
  });
});
