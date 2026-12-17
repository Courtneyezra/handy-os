/**
 * What Ben's proof strip counts. The intent is piece 3 of the approved landlord plan (HAO-895): the
 * from tag is kept on the landlord's record, and the Landlords page says who sent the form, confirmed,
 * added a home, joined and paid a full month, and how many founding homes are taken and paying. The
 * captain's proof line: "50 founding homes paying a full month after the free one". The real form and
 * desk routes over an embedded Postgres with two businesses; everyone here is invented, on Ofcom's
 * drama numbers.
 */
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  landlordOfferPath,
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
import {
  addHome,
  addLandlord,
  createStubAuthProvider,
  linkLogin,
  partyArrivedFrom,
} from '@handy-os/identity';
import { createFakePaymentProvider, memoryObjectStore, runLandlordPlanClock } from '@handy-os/money';
import { joinedPlan } from '@handy-os/money/testing';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createApp } from './app';

const ORIGIN = 'https://api.handy-os.example.invalid';
const JOINED = new Date('2026-12-07T10:00:00Z');
/** A month and a day on, when a founding home's first charged month falls due. */
const A_MONTH_ON = new Date('2027-01-08T10:00:00Z');
const BY = systemActor('landlord-proof-test');

let t: TestDatabase;
let businesses: { first: SeededBusiness; second: SeededBusiness };

beforeAll(async () => {
  t = await createTestDatabase();
  businesses = await seedTestBusinesses(t.db);
  for (const [login, business] of Object.entries(businesses))
    await withBusiness(t.db, business, (scope) =>
      linkLogin(scope, {
        partyId: business.parties.operator,
        provider: 'clerk',
        subject: `user_${login}`,
        by: BY,
      }),
    );
});
afterAll(() => t.close());

const app = () => {
  const providers = createFakeProviders();
  return createApp({
    photos: memoryObjectStore(),
    providers,
    delivery: { providers, publicSiteOrigin: 'https://app.handy-os.example.invalid' },
    auth: {
      db: t.db,
      now: () => JOINED,
      clerkWebhookSigningSecret: null,
      provider: createStubAuthProvider(
        Object.fromEntries(
          Object.keys(businesses).map((login) => [
            login,
            { provider: 'clerk', subject: `user_${login}`, expiresAt: new Date('2027-12-31T00:00:00Z') },
          ]),
        ),
      ),
    },
  });
};

const send = async (business: SeededBusiness, name: string, mobile: string, from?: string) => {
  const answered = await app().request(`${ORIGIN}${landlordOfferPath(business.businessId)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      submissionId: randomUUID(),
      name,
      mobile,
      kind: 'landlord',
      homes: 1,
      callFirst: true,
      elapsedMs: 9000,
      ...(from === undefined ? {} : { from }),
    }),
  });
  expect(answered.status).toBe(200);
};

const list = async (login: 'first' | 'second') => {
  const answered = await app().request(`${ORIGIN}${API_ROUTES.deskLandlords.path}`, {
    headers: { authorization: `Bearer ${login}`, [BUSINESS_HEADER]: businesses[login].businessId },
  });
  expect(answered.status).toBe(200);
  const { landlords } = (await answered.json()) as ApiResponse<'deskLandlords'>;
  return Object.fromEntries(
    landlords.map(
      ({ name, from, sent, confirmed, homes, joined, paidMonth, foundingHomes, foundingPaying }) => [
        name,
        { from, sent, confirmed, homes, joined, paidMonth, foundingHomes, foundingPaying },
      ],
    ),
  );
};

/** A landlord Ben added, with homes, who joined the plan under this much of the founding offer. */
const onPlan = async (
  business: SeededBusiness,
  name: string,
  phone: string,
  street: string,
  foundingHomes: number,
) => {
  const added = await withBusiness(t.db, business, async (scope) => {
    const writing = { by: BY, createdFrom: 'staff' as const, at: JOINED };
    const { landlordId } = await addLandlord(scope, { ...writing, name, phone, kind: 'landlord' });
    const { propertyId } = await addHome(scope, {
      ...writing,
      landlordId,
      address: `1 ${street}, Nottingham, NG5 1AA`,
      tenants: [],
    });
    return { landlordId, propertyIds: [propertyId] };
  });
  const provider = createFakePaymentProvider({ now: () => JOINED });
  await joinedPlan(t.db, business, { ...added, at: JOINED, foundingHomes, provider });
  return provider;
};

const untouched = {
  from: null,
  sent: false,
  confirmed: false,
  homes: 0,
  joined: false,
  paidMonth: false,
  foundingHomes: 0,
  foundingPaying: 0,
};

it('counts each landlord’s steps and first tag, within one business', async () => {
  const { first, second } = businesses;
  await send(first, 'Asha Example', '07700 900401', ' Ben ');
  await send(first, 'Asha Example', '07700 900401', 'empo');
  await send(first, 'Ravi Example', '07700 900402', '07700900999');
  await withBusiness(t.db, first, (scope) =>
    partyArrivedFrom(scope, {
      address: { kind: 'phone_e164', value: '+447700900401' },
      channel: 'whatsapp',
      createdFrom: 'whatsapp',
      by: BY,
    }),
  );
  const founding = await onPlan(first, 'Mira Example', '07700 900403', 'Elm Road', 50);
  await onPlan(first, 'Noor Example', '07700 900404', 'Oak Road', 0);
  await send(second, 'Lena Example', '07700 900405', 'pin');

  const asha = { ...untouched, from: 'ben', sent: true, confirmed: true };
  const ravi = { ...untouched, sent: true };
  const mira = { ...untouched, homes: 1, joined: true, foundingHomes: 1 };
  const noor = { ...untouched, homes: 1, joined: true, paidMonth: true };
  // Every seeded business already has one landlord of its own, with a home.
  const seededLandlord = { 'Test Agent': { ...untouched, homes: 1 } };
  expect(await list('first')).toEqual({
    ...seededLandlord,
    'Asha Example': asha,
    'Ravi Example': ravi,
    'Mira Example': mira,
    'Noor Example': noor,
  });
  expect(await list('second')).toEqual({
    ...seededLandlord,
    'Lena Example': { ...untouched, from: 'pin', sent: true },
  });

  // The founding home's free month ends, and its first charged month is taken from the saved card.
  await runLandlordPlanClock({ db: t.db, context: first, provider: founding }, A_MONTH_ON);
  expect((await list('first'))['Mira Example']).toEqual({ ...mira, paidMonth: true, foundingPaying: 1 });

  const notes = await withBusiness(t.db, first, (scope) =>
    scope.tx
      .select({ body: schema.landlordNotes.body })
      .from(schema.landlordNotes)
      .where(eq(schema.landlordNotes.businessId, scope.businessId)),
  );
  expect(notes.filter((note) => note.body.endsWith(', from ben.'))).toHaveLength(1);
});
