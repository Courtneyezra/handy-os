/**
 * A home's file (piece 4 of the approved landlord offer plan): where the stopcock, meters, fuse box,
 * boiler and alarms are, and an inventory, written by the landlord and by Ben and read on the
 * landlord's page, Ben's page and the job sheet. The checks are that nobody writes to another
 * landlord's home, that a handyman sees the file only once the job is his to do, that an item's photo
 * can be added and read only at its own home, and that a place's note is kept. What the desk tells a
 * tenant from the file is checked in the worker (apps/worker/src/tenant-intake.test.ts). The real
 * routes and an embedded Postgres; everyone here is invented, on Ofcom's drama numbers.
 */
import { createHash, randomUUID } from 'node:crypto';
import { receiveMessage } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { API_ROUTES, BUSINESS_HEADER, systemActor, type ApiResponse } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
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
  handRepairToLandlord,
  linkLogin,
  partyForTypedPhone,
} from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { joinedPlan } from '@handy-os/money/testing';
import { addTestJob } from '@handy-os/orchestration/testing';
import { planHomeVisits } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from './app';

const API = 'https://api.handy.example.invalid';
const WEB = 'https://app.handy.example.invalid';
/** Friday 4 December 2026, 10:00 in the UK. */
const NOW = new Date('2026-12-04T10:00:00Z');
const BY = systemActor('landlord-page-test');
const writing = { by: BY, createdFrom: 'staff' as const };
const PRIYA = '+447700900971';
const MAYA = '+447700900972';
const ROBIN = '+447700900973';
const TOM = '+447700900974';
const ELM = '14 Test Road, Beeston, NG9 2AB';
const ASH = '8 Test Close, Beeston, NG9 2AD';
const ROBINS = '3 Test Street, Beeston, NG9 2AC';
const LOGINS = ['ben', 'handyman', 'priya', 'stranger'] as const;
type Login = (typeof LOGINS)[number];

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
let app: ReturnType<typeof createApp>;
const priya = { landlordId: '', partyId: '', elm: '', ash: '' };
const robin = { landlordId: '', home: '' };
let jobId: string;
let robinsJobId: string;
let mayaPartyId: string;

const scoped = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, business, work);

const appWith = (publicSiteOrigin: string | null) =>
  createApp({
    photos: memoryObjectStore(),
    providers,
    delivery: { providers, ...(publicSiteOrigin ? { publicSiteOrigin } : {}) },
    auth: {
      db: t.db,
      now: () => new Date(),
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
  } as Parameters<typeof createApp>[0]);

const call = (as: Login, method: 'GET' | 'POST', path: string, body?: unknown, using = app) =>
  using.request(`${API}${path}`, {
    method,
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

const path = (route: keyof typeof API_ROUTES, params: Record<string, string> = {}) =>
  Object.entries(params).reduce<string>(
    (built, [name, value]) => built.replace(`:${name}`, value),
    API_ROUTES[route].path,
  );

const myPage = () => ok<ApiResponse<'myLandlord'>>(call('priya', 'GET', path('myLandlord')));
/** A repair a tenant reported at a landlord's home, handed to the landlord. */
async function aTenantRepair(propertyId: string, tenantPartyId: string, tenantPhone: string) {
  await says(tenantPhone, 'Hello, something here needs fixing.');
  const id = await addTestJob(t.db, business, {
    customerPartyId: tenantPartyId,
    postcode: 'NG9 2AB',
    skills: ['door_fitting'],
  });
  await scoped(async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({ propertyId })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, id)));
    await appendEvent(scope, {
      type: 'job.enquiry_projected',
      actor: BY,
      subjectId: id,
      payload: { scopeVersion: 1 },
      idempotencyKey: `landlord-page:moved:${id}`,
      jobId: id,
    });
    expect(await handRepairToLandlord(scope, { jobId: id, by: BY })).toBe(true);
  });
  return id;
}

async function says(from: string, body: string) {
  vi.advanceTimersByTime(60_000);
  const arrived = await receiveMessage(
    t.db,
    business,
    { channel: 'whatsapp', from, to: business.businessPhone, body, providerMessageId: `SM${randomUUID()}` },
    { now: () => new Date() },
  );
  if (arrived.outcome !== 'recorded') throw new Error(arrived.outcome);
  return arrived.turnId;
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
  app = appWith(WEB);
  await scoped(async (scope) => {
    for (const [login, partyId] of Object.entries({
      ben: business.parties.operator,
      handyman: business.parties.contractor,
    }))
      await linkLogin(scope, { partyId, provider: 'clerk', subject: `user_${login}`, by: BY });

    const hers = await addLandlord(scope, {
      ...writing,
      name: 'Priya Example',
      phone: PRIYA,
      kind: 'landlord',
    });
    await linkLogin(scope, { partyId: hers.partyId, provider: 'clerk', subject: 'user_priya', by: BY });
    priya.landlordId = hers.landlordId;
    priya.partyId = hers.partyId;
    priya.elm = (
      await addHome(scope, {
        ...writing,
        landlordId: hers.landlordId,
        address: ELM,
        tenants: [{ name: 'Maya Example', phone: MAYA }],
      })
    ).propertyId;
    priya.ash = (
      await addHome(scope, { ...writing, landlordId: hers.landlordId, address: ASH, tenants: [] })
    ).propertyId;
    const theirs = await addLandlord(scope, {
      ...writing,
      name: 'Robin Example',
      phone: ROBIN,
      kind: 'landlord',
    });
    robin.landlordId = theirs.landlordId;
    robin.home = (
      await addHome(scope, {
        ...writing,
        landlordId: theirs.landlordId,
        address: ROBINS,
        tenants: [{ name: 'Tom Example', phone: TOM }],
      })
    ).propertyId;
    mayaPartyId = (await partyForTypedPhone(scope, { ...writing, name: 'Maya Example', phone: MAYA }))
      .partyId;
  });
  for (const joining of [
    { landlordId: priya.landlordId, propertyIds: [priya.elm, priya.ash] },
    { landlordId: robin.landlordId, propertyIds: [robin.home] },
  ])
    await joinedPlan(t.db, business, { ...joining, at: new Date() });
  await scoped((scope) => planHomeVisits(scope, BY, new Date()));
  jobId = await aTenantRepair(priya.elm, mayaPartyId, MAYA);
  const tom = await scoped((scope) =>
    partyForTypedPhone(scope, { ...writing, name: 'Tom Example', phone: TOM }),
  );
  robinsJobId = await aTenantRepair(robin.home, tom.partyId, TOM);
}, 300_000);
afterAll(async () => {
  await t?.close();
  vi.useRealTimers();
});

/** A repair paid for: the job is scheduled, which is when a handyman may see the home's file. */
const booked = (id: string) =>
  scoped(async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({ stage: 'scheduled' })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, id)));
    await appendEvent(scope, {
      type: 'job.enquiry_projected',
      actor: BY,
      subjectId: id,
      payload: { scopeVersion: 2 },
      idempotencyKey: `landlord-page:booked:${id}`,
      jobId: id,
    });
  });

/** Gives the test handyman the repair, as the desk does once he has accepted it. */
async function assignHandyman(id: string) {
  await scoped(async (scope) => {
    const assignmentId = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id: assignmentId,
      businessId: scope.businessId,
      jobId: id,
      contractorPartyId: business.parties.contractor,
      role: 'lead',
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: BY,
      subjectId: assignmentId,
      payload: { jobId: id, contractorPartyId: business.parties.contractor, role: 'lead' },
      idempotencyKey: `home-file:assignment:${assignmentId}`,
      jobId: id,
    });
  });
}

const fileOf = async (propertyId: string) =>
  (await myPage()).homes.find((home) => home.propertyId === propertyId)!.file;
const mine = (propertyId: string, route: 'myHomeSetPlace' | 'myHomeAddItem', body: unknown) => (
  vi.advanceTimersByTime(1000),
  call('priya', 'POST', path(route, { propertyId }), body)
);

describe("the landlord writing their home's file", () => {
  it('writes where things are, and writing the same words again records nothing more', async () => {
    await ok(mine(priya.elm, 'myHomeSetPlace', { kind: 'stopcock', where: 'Under the kitchen sink' }));
    await ok(mine(priya.elm, 'myHomeSetPlace', { kind: 'stopcock', where: 'Under the kitchen sink' }));
    await ok(
      mine(priya.elm, 'myHomeSetPlace', {
        kind: 'fuse_box',
        where: 'Cupboard under the stairs',
        note: 'Blue door',
      }),
    );
    const file = await fileOf(priya.elm);
    expect(file.places.map(({ kind, where, note }) => ({ kind, where, note }))).toEqual([
      { kind: 'stopcock', where: 'Under the kitchen sink', note: '' },
      { kind: 'fuse_box', where: 'Cupboard under the stairs', note: 'Blue door' },
    ]);
    const recorded = await scoped((scope) =>
      scope.tx
        .select({ id: schema.homePlaces.id })
        .from(schema.homePlaces)
        .innerJoin(
          schema.events,
          and(
            eq(schema.events.businessId, schema.homePlaces.businessId),
            eq(schema.events.subjectId, schema.homePlaces.id),
          ),
        )
        .where(eq(schema.homePlaces.propertyId, priya.elm)),
    );
    expect(recorded).toHaveLength(2);
  });

  it('changes where a thing is by writing it again', async () => {
    await ok(mine(priya.elm, 'myHomeSetPlace', { kind: 'stopcock', where: 'Behind the washing machine' }));
    expect((await fileOf(priya.elm)).places.find((place) => place.kind === 'stopcock')!.where).toBe(
      'Behind the washing machine',
    );
  });

  it('keeps an inventory, and taking an item off hides it but keeps its row', async () => {
    await ok(
      mine(priya.elm, 'myHomeAddItem', {
        item: 'Boiler',
        make: 'Worcester',
        model: 'Greenstar 30i',
        year: 2019,
      }),
    );
    await ok(mine(priya.elm, 'myHomeAddItem', { item: 'Washing machine' }));
    const [boiler, washer] = (await fileOf(priya.elm)).inventory;
    expect(boiler).toMatchObject({ item: 'Boiler', make: 'Worcester', model: 'Greenstar 30i', year: 2019 });
    expect(washer).toMatchObject({ item: 'Washing machine', make: '', year: null });
    await ok(
      call('priya', 'POST', path('myHomeRemoveItem', { propertyId: priya.elm, itemId: washer!.itemId }), {}),
    );
    expect((await fileOf(priya.elm)).inventory.map((each) => each.item)).toEqual(['Boiler']);
    const kept = await scoped((scope) =>
      scope.tx
        .select({ id: schema.homeItems.id })
        .from(schema.homeItems)
        .where(eq(schema.homeItems.propertyId, priya.elm)),
    );
    expect(kept).toHaveLength(2);
    const again = await call(
      'priya',
      'POST',
      path('myHomeRemoveItem', { propertyId: priya.elm, itemId: washer!.itemId }),
      {},
    );
    expect(again.status).toBe(404);
  });

  it('refuses words that are empty or a year that cannot be', async () => {
    expect((await mine(priya.elm, 'myHomeSetPlace', { kind: 'boiler', where: '   ' })).status).toBe(400);
    expect((await mine(priya.elm, 'myHomeAddItem', { item: 'Oven', year: 1850 })).status).toBe(400);
    expect((await mine(priya.elm, 'myHomeSetPlace', { kind: 'attic', where: 'Up' })).status).toBe(400);
  });

  it("writes nothing to another landlord's home, by the landlord's route or Ben's", async () => {
    expect((await mine(robin.home, 'myHomeSetPlace', { kind: 'boiler', where: 'Loft' })).status).toBe(404);
    const asBen = await call(
      'ben',
      'POST',
      path('deskHomeSetPlace', { landlordId: priya.landlordId, propertyId: robin.home }),
      { kind: 'boiler', where: 'Loft' },
    );
    expect(asBen.status).toBe(404);
    const theirs = await scoped((scope) =>
      scope.tx.select().from(schema.homePlaces).where(eq(schema.homePlaces.propertyId, robin.home)),
    );
    expect(theirs).toEqual([]);
  });

  it('is not writable by a handyman, by Ben on the landlord route, or by a login with no one behind it', async () => {
    const write = (login: Login) =>
      call(login, 'POST', path('myHomeSetPlace', { propertyId: priya.elm }), {
        kind: 'boiler',
        where: 'Loft',
      });
    expect((await write('handyman')).status).toBe(403);
    expect((await write('ben')).status).toBe(403);
    expect((await write('stranger')).status).toBe(401);
  });
});

describe('a place note, a water heater, the access notes and an item photo', () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  async function photoFor(propertyId: string, as: Login = 'priya') {
    const params = { propertyId };
    const asked = await call(as, 'POST', path('myHomePrepareItemPhoto', params), {
      contentType: 'image/png',
      byteLength: png.length,
      sha256: createHash('sha256').update(png).digest('hex'),
    });
    if (asked.status !== 200) return { status: asked.status };
    const granted = (await asked.json()) as ApiResponse<'myHomePrepareItemPhoto'>;
    const put = await app.request(granted.url, { method: 'PUT', headers: granted.headers, body: png });
    expect(put.ok).toBe(true);
    return { status: 200, documentId: granted.documentId };
  }

  it('keeps the note written with a place and lists a water heater', async () => {
    await ok(
      mine(priya.elm, 'myHomeSetPlace', {
        kind: 'water_heater',
        where: 'Airing cupboard',
        note: 'Switch on the left',
      }),
    );
    expect((await fileOf(priya.elm)).places.find((place) => place.kind === 'water_heater')).toMatchObject({
      where: 'Airing cupboard',
      note: 'Switch on the left',
    });
    await ok(
      mine(priya.elm, 'myHomeSetPlace', {
        kind: 'water_heater',
        where: 'Airing cupboard',
        note: 'Switch on the right',
      }),
    );
    expect((await fileOf(priya.elm)).places.find((place) => place.kind === 'water_heater')!.note).toBe(
      'Switch on the right',
    );
  });

  it("shows the home's own access and parking notes in its file", async () => {
    await scoped(async (scope) => {
      await scope.tx
        .update(schema.properties)
        .set({ accessNotes: 'Key safe by the gate', parkingNotes: 'Bay 3' })
        .where(and(eq(schema.properties.businessId, scope.businessId), eq(schema.properties.id, priya.ash)));
      await appendEvent(scope, {
        type: 'property.address_recorded',
        actor: BY,
        subjectId: priya.ash,
        payload: {},
        idempotencyKey: `home-file:access:${priya.ash}`,
      });
    });
    expect((await fileOf(priya.ash)).access).toEqual({
      getting_in: 'Key safe by the gate',
      parking: 'Bay 3',
    });
  });

  it("adds an item with a photo that opens, and refuses another home's photo", async () => {
    const granted = await photoFor(priya.elm);
    await ok(
      mine(priya.elm, 'myHomeAddItem', {
        item: 'Fuse board',
        photoDocumentId: granted.documentId,
      }),
    );
    const item = (await fileOf(priya.elm)).inventory.find((each) => each.item === 'Fuse board')!;
    const shown = await app.request(item.photoUrl!);
    expect(shown.status).toBe(200);
    expect(Buffer.from(await shown.arrayBuffer())).toEqual(png);
    expect(
      (await mine(priya.ash, 'myHomeAddItem', { item: 'Fuse board', photoDocumentId: granted.documentId }))
        .status,
    ).toBe(404);
  });

  it("does not sign a photo for another landlord's home", async () => {
    expect((await photoFor(robin.home)).status).toBe(404);
  });
});

describe("Ben's desk and the job sheet", () => {
  it("lets Ben write and read a home's file", async () => {
    await ok(
      call('ben', 'POST', path('deskHomeSetPlace', { landlordId: priya.landlordId, propertyId: priya.elm }), {
        kind: 'gas_meter',
        where: 'Outside, by the front door',
      }),
    );
    const view = await ok<ApiResponse<'deskLandlord'>>(
      call('ben', 'GET', path('deskLandlord', { landlordId: priya.landlordId })),
    );
    const home = view.homes.find((each) => each.propertyId === priya.elm)!;
    expect(home.file.places.map((place) => place.kind)).toEqual([
      'stopcock',
      'gas_meter',
      'fuse_box',
      'water_heater',
    ]);
    expect(home.file.inventory.map((each) => each.item)).toEqual(['Boiler', 'Fuse board']);
  });

  it('shows the handyman the file only once the job is booked for him, and Ben always', async () => {
    await assignHandyman(jobId);
    const sheet = (as: Login) => ok<ApiResponse<'jobSheet'>>(call(as, 'GET', path('jobSheet', { jobId })));
    expect((await sheet('handyman')).homeFile).toBeUndefined();
    expect((await sheet('ben')).homeFile?.places.map((place) => place.kind)).toContain('gas_meter');
    await booked(jobId);
    const seen = (await sheet('handyman')).homeFile;
    expect(seen?.places.find((place) => place.kind === 'stopcock')?.where).toBe('Behind the washing machine');
    expect(seen?.inventory.map((each) => each.item)).toEqual(['Boiler', 'Fuse board']);
  });

  it("gives a job at a home with no file an empty one, not another home's", async () => {
    await assignHandyman(robinsJobId);
    await booked(robinsJobId);
    const sheet = await ok<ApiResponse<'jobSheet'>>(
      call('handyman', 'GET', path('jobSheet', { jobId: robinsJobId })),
    );
    expect(sheet.homeFile).toMatchObject({ places: [], inventory: [] });
  });
});
