/**
 * A home's record, a customer's record and what the office writes on them. The intent is the data
 * piece of the approved records plan: a home lists every job there with its quote, invoice, photos,
 * landlord and tenants; a customer's record holds their homes, photos, calls and emails; Ben writes
 * notes and access notes, and the handyman booked for a job reads them. The real routes and an
 * embedded Postgres; everyone here is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { recordCallRecording, recordCallStatus } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { API_ROUTES, BUSINESS_HEADER, systemActor, type ApiResponse } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin, noteLandlord, partyForTypedPhone } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { addTestJob } from '@handy-os/orchestration/testing';
import { draftTestQuote } from '@handy-os/quoting/testing';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';

const API = 'https://api.handy.example.invalid';
const BY = systemActor('records-test');
const CALLED_AT = new Date('2026-11-02T09:30:00Z');
const NOOR = '+447700900962';
const IVY = '+447700900961';
const LOGINS = ['ben', 'handyman'] as const;
type Login = (typeof LOGINS)[number];

let t: TestDatabase;
let business: SeededBusiness;
let other: SeededBusiness;
let app: ReturnType<typeof createApp>;
const store = memoryObjectStore();
const home = { propertyId: '', landlordId: '' };
const noor = { partyId: '', jobId: '' };
const ivy = { partyId: '', callId: '' };

const scoped = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, business, work);

const call = (as: Login, method: 'GET' | 'POST', path: string, body?: unknown, to = app) =>
  to.request(`${API}${path}`, {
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

const homeRecord = () => ok<ApiResponse<'deskHomeRecord'>>(call('ben', 'GET', path('deskHomeRecord', home)));
const customerRecord = (partyId: string) =>
  ok<ApiResponse<'deskCustomerRecord'>>(call('ben', 'GET', path('deskCustomerRecord', { partyId })));
const sheet = (as: Login) =>
  ok<ApiResponse<'jobSheet'>>(call(as, 'GET', path('jobSheet', { jobId: noor.jobId })));

const appOver = (photos: typeof store) =>
  createApp({
    photos,
    providers: createFakeProviders(),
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

beforeAll(async () => {
  t = await createTestDatabase();
  const seeded = await seedTestBusinesses(t.db);
  business = seeded.first;
  other = seeded.second;
  app = appOver(store);
  await scoped(async (scope) => {
    for (const [login, partyId] of Object.entries({
      ben: business.parties.operator,
      handyman: business.parties.contractor,
    }))
      await linkLogin(scope, { partyId, provider: 'clerk', subject: `user_${login}`, by: BY });
    const [held] = await scope.tx
      .select({ propertyId: schema.tenancies.propertyId, landlordId: schema.tenancies.landlordId })
      .from(schema.tenancies)
      .where(eq(schema.tenancies.businessId, scope.businessId));
    Object.assign(home, held);
    await noteLandlord(scope, {
      landlordId: home.landlordId,
      text: 'Landlord pays late.',
      spoke: false,
      by: BY,
    });
    noor.partyId = (
      await partyForTypedPhone(scope, { by: BY, createdFrom: 'staff', name: 'Noor Example', phone: NOOR })
    ).partyId;
  });

  // A second customer's job at the same address, booked for the handyman, with a quote never sent.
  noor.jobId = await addTestJob(t.db, business, {
    customerPartyId: noor.partyId,
    postcode: 'NG1 1AA',
    skills: ['plumbing_minor'],
    title: 'Hang a bathroom shelf',
  });
  await scoped(async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({ propertyId: home.propertyId, stage: 'scheduled' })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, noor.jobId)));
    await appendEvent(scope, {
      type: 'job.enquiry_projected',
      actor: BY,
      subjectId: noor.jobId,
      payload: { scopeVersion: 1 },
      idempotencyKey: `records:booked:${noor.jobId}`,
      jobId: noor.jobId,
    });
    await draftTestQuote(scope, noor.jobId, [
      { title: 'Hang a bathroom shelf', category: 'shelving', pricePence: 6_000 },
    ]);
    const assignmentId = randomUUID();
    const assigned = {
      jobId: noor.jobId,
      contractorPartyId: business.parties.contractor,
      role: 'lead',
    } as const;
    await scope.tx
      .insert(schema.assignments)
      .values({ id: assignmentId, businessId: scope.businessId, ...assigned });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: BY,
      subjectId: assignmentId,
      payload: assigned,
      idempotencyKey: `records:assignment:${assignmentId}`,
      jobId: noor.jobId,
    });
    const completionId = randomUUID();
    await scope.tx.insert(schema.jobCompletions).values({
      id: completionId,
      businessId: scope.businessId,
      jobId: noor.jobId,
      verdict: 'happy',
      snags: 'Wall by the bath is hollow.',
      completedBy: BY,
      completedAt: CALLED_AT,
    });
    await appendEvent(scope, {
      type: 'job.completed',
      actor: BY,
      subjectId: completionId,
      payload: { jobId: noor.jobId, signOff: 'happy' },
      idempotencyKey: `records:completed:${completionId}`,
      jobId: noor.jobId,
    });
  });
  await store.put(`seed/${business.businessId}/dripping-tap.jpg`, new Uint8Array([1, 2, 3]), 'image/jpeg');

  // Someone new rings, is recorded and transcribed, and has sent a photo no job holds yet.
  const reported = await recordCallStatus(
    t.db,
    business,
    {
      providerCallId: 'CArecords1',
      direction: 'inbound',
      status: 'completed',
      from: IVY,
      to: business.businessPhone,
      durationSeconds: 95,
    },
    { now: () => CALLED_AT },
  );
  if (reported.outcome !== 'recorded') throw new Error(`call ${reported.outcome}`);
  ivy.partyId = reported.partyId!;
  ivy.callId = reported.callId;
  await recordCallRecording(t.db, business, { providerCallId: 'CArecords1', recordingId: 'RErecords1' });
  await store.put('provider/twilio/recordings/RErecords1', new Uint8Array([4, 5, 6]), 'audio/mpeg');
  await scoped(async (scope) => {
    await scope.tx
      .update(schema.turns)
      .set({ body: 'Caller: the gate latch has broken.' })
      .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, reported.turnId!)));
    await appendEvent(scope, {
      type: 'turn.transcript_recorded',
      actor: BY,
      subjectId: reported.turnId!,
      payload: {},
      idempotencyKey: 'records:transcript',
    });
    const photoId = randomUUID();
    await scope.tx.insert(schema.documents).values({
      id: photoId,
      businessId: scope.businessId,
      kind: 'customer_photo',
      storageKey: 'records/latch.jpg',
      durability: 'local_only',
      retentionClass: 'job_record',
      partyId: ivy.partyId,
    });
    await appendEvent(scope, {
      type: 'document.recorded',
      actor: BY,
      subjectId: photoId,
      payload: { kind: 'customer_photo' },
      idempotencyKey: 'records:photo',
    });
    // Sent from the seeded customer's own address, in other capitals, and matched to nobody on arrival.
    const emailId = randomUUID();
    const [address] = await scope.tx
      .select({ value: schema.partyIdentifiers.value })
      .from(schema.partyIdentifiers)
      .where(
        and(
          eq(schema.partyIdentifiers.businessId, scope.businessId),
          eq(schema.partyIdentifiers.partyId, business.parties.customer),
          eq(schema.partyIdentifiers.kind, 'email'),
        ),
      );
    await scope.tx.insert(schema.emailLog).values({
      id: emailId,
      businessId: scope.businessId,
      providerEmailId: 'records-email',
      fromAddress: address!.value.toUpperCase(),
      toAddresses: ['team@example.invalid'],
      subject: 'About the tap',
      bodyText: 'It is dripping again.',
      receivedAt: CALLED_AT,
      source: 'webhook',
    });
    await appendEvent(scope, {
      type: 'email_log.kept',
      actor: BY,
      subjectId: emailId,
      payload: { source: 'webhook', unverified: false },
      idempotencyKey: 'records:email',
    });
  });
}, 300_000);
afterAll(() => t?.close());

describe('a home’s record', () => {
  it('lists the jobs of both customers there with quote, invoice, photos, leftovers and who lives there', async () => {
    const record = await homeRecord();

    expect(record.landlord?.name).toBe('Test Agent');
    expect(record.tenants).toMatchObject([{ name: 'Test Tenant', endedAt: null }]);
    const tap = record.jobs.find(
      (job) => job.title === 'Fix the dripping kitchen tap' && job.invoices.length,
    );
    expect(tap).toMatchObject({
      customer: { name: 'Test Customer' },
      quotes: [{ totalPence: 15_700, state: 'paid' }],
      photos: [{ media: 'photo', from: 'customer' }],
    });
    expect(tap!.photos[0]!.url).toContain('/object-reads/');
    const shelf = record.jobs.find((job) => job.jobId === noor.jobId);
    expect(shelf).toMatchObject({
      customer: { name: 'Noor Example' },
      // Drafted and never sent, so not part of the record.
      quotes: [],
      leftovers: [{ snags: 'Wall by the bath is hollow.' }],
    });
  });

  it('is the office’s: a handyman is refused and another business’s home is not there', async () => {
    expect((await call('handyman', 'GET', path('deskHomeRecord', home))).status).toBe(403);
    const [theirs] = await withBusiness(t.db, other, (scope) =>
      scope.tx
        .select({ id: schema.properties.id })
        .from(schema.properties)
        .where(eq(schema.properties.businessId, scope.businessId)),
    );
    const response = await call('ben', 'GET', path('deskHomeRecord', { propertyId: theirs!.id }));
    expect(response.status).toBe(404);
    const noted = await call('ben', 'POST', path('deskHomeNote', { propertyId: theirs!.id }), {
      text: 'Side gate sticks.',
    });
    expect(noted.status).toBe(404);
  });
});

describe('a customer’s record', () => {
  it('has the call with its transcript and audio, and the waiting photo', async () => {
    const record = await customerRecord(ivy.partyId);

    expect(record.calls).toMatchObject([
      {
        callId: ivy.callId,
        direction: 'inbound',
        durationSeconds: 95,
        transcript: 'Caller: the gate latch has broken.',
        recording: true,
      },
    ]);
    expect(record.photos).toMatchObject([{ jobId: null, from: 'customer' }]);

    const { url } = await ok<ApiResponse<'deskCallRecording'>>(
      call('ben', 'GET', path('deskCallRecording', ivy)),
    );
    const audio = await app.request(url);
    expect([...new Uint8Array(await audio.arrayBuffer())]).toEqual([4, 5, 6]);
    expect((await call('handyman', 'GET', path('deskCallRecording', ivy))).status).toBe(403);
  });

  it('offers no audio until a store that keeps files has copied it', async () => {
    const keeping = appOver(memoryObjectStore({ durability: 'stored' }));
    const record = await ok<ApiResponse<'deskCustomerRecord'>>(
      call('ben', 'GET', path('deskCustomerRecord', ivy), undefined, keeping),
    );

    expect(record.calls).toMatchObject([{ callId: ivy.callId, recording: false }]);
    const played = await call('ben', 'GET', path('deskCallRecording', ivy), undefined, keeping);
    expect(played.status).toBe(404);
  });

  it('names a tenant’s landlord and home, and finds mail sent from a customer’s own address', async () => {
    expect((await customerRecord(business.parties.tenant)).homes).toMatchObject([
      {
        propertyId: home.propertyId,
        address: '1 Test Street, Nottingham, NG1 1AA',
        as: ['tenant'],
        tenancies: [{ landlord: { name: 'Test Agent' }, endedAt: null }],
      },
    ]);
    const customer = await customerRecord(business.parties.customer);
    expect(customer.emails.map((email) => email.subject)).toEqual(['About the tap']);
    expect(customer.homes).toMatchObject([{ propertyId: home.propertyId, as: ['job'] }]);
    const theirs = path('deskCustomerRecord', { partyId: business.parties.customer });
    expect((await call('handyman', 'GET', theirs)).status).toBe(403);
    // A handyman is not a customer, so there is no record to open on one.
    const team = path('deskCustomerRecord', { partyId: business.parties.contractor });
    expect((await call('ben', 'GET', team)).status).toBe(404);
  });

  it('opens for a tenant or landlord with no job of their own, on both customer reads', async () => {
    const record = await homeRecord();

    for (const partyId of [record.tenants[0]!.partyId, record.landlord!.partyId]) {
      expect((await customerRecord(partyId)).partyId).toBe(partyId);
      const card = await ok<ApiResponse<'deskCustomer'>>(
        call('ben', 'GET', path('deskCustomer', { partyId })),
      );
      expect(card).toMatchObject({ partyId, jobs: [] });
    }
  });
});

describe('what Ben writes down', () => {
  it('reaches the booked handyman’s job sheet and the records, without the landlord notes', async () => {
    await ok(
      call('ben', 'POST', path('deskCustomerNote', { partyId: noor.partyId }), {
        text: 'Ring the top bell.',
      }),
    );
    await ok(call('ben', 'POST', path('deskHomeNote', home), { text: 'Side gate sticks.' }));
    await ok(
      call('ben', 'POST', path('deskHomeAccess', home), {
        accessNotes: 'Key safe by the porch.',
        parkingNotes: '',
      }),
    );

    const mine = await sheet('handyman');
    expect(mine.visit).toMatchObject({
      accessNotes: 'Key safe by the porch.',
      parkingNotes: null,
      notes: [
        { about: 'customer', text: 'Ring the top bell.' },
        { about: 'home', text: 'Side gate sticks.' },
      ],
    });
    expect(JSON.stringify(mine)).not.toContain('Landlord pays late.');
    expect((await sheet('ben')).visit?.notes).toBeUndefined();
    expect(await homeRecord()).toMatchObject({
      accessNotes: 'Key safe by the porch.',
      notes: [{ text: 'Side gate sticks.' }],
    });
    expect((await customerRecord(noor.partyId)).notes).toMatchObject([{ text: 'Ring the top bell.' }]);

    const refused = await call('handyman', 'POST', path('deskHomeNote', home), { text: 'Mine.' });
    expect(refused.status).toBe(403);
  });

  it('is gone from the sheet once the job is no longer booked', async () => {
    await scoped(async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'scoping' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, noor.jobId)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: BY,
        subjectId: noor.jobId,
        payload: { scopeVersion: 2 },
        idempotencyKey: `records:unbooked:${noor.jobId}`,
        jobId: noor.jobId,
      });
    });

    expect(JSON.stringify(await sheet('handyman'))).not.toContain('Side gate sticks.');
  });
});
