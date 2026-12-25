/**
 * A landlord's own signed-in page. The intent is change 3 of the approved landlord plan (landlord
 * page): the landlord signs in by invitation, sees their repairs, homes and visits, reads the
 * tenant's repair messages, and downloads costs and papers; its checks are that no other landlord's
 * home can be reached and a former tenant's phone is hidden. The plan's rules: the tenant is told
 * the landlord sees their messages, and anything about the landlord's own behaviour goes to Ben only.
 * The real routes, an embedded Postgres, a stub login and fake providers; everyone here is invented,
 * on Ofcom's drama numbers.
 */
import { createHash, randomUUID } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { attributeTurnToJob, receiveMessage, sendTenantWelcomes } from '@handy-os/comms';
import {
  createFakeProviders,
  recordInboundTurn,
  setTestSetting,
  type FakeProviders,
} from '@handy-os/comms/testing';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  INVITATION_CLAIM_PATH,
  partyActor,
  systemActor,
  quotePagePath,
  type ApiResponse,
} from '@handy-os/contracts';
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
  endTenancy,
  handRepairToLandlord,
  linkLogin,
  liveTenanciesOf,
  partyForTypedPhone,
} from '@handy-os/identity';
import { issueInvoice, memoryObjectStore } from '@handy-os/money';
import { joinedPlan, pay, REPAIR_LINES } from '@handy-os/money/testing';
import {
  confirmCustomerCompletion,
  revalidateCustomerCompletion,
  setUpkeepScoreEnabled,
} from '@handy-os/orchestration';
import { addTestJob } from '@handy-os/orchestration/testing';
import { approveOrEditQuote, createQuoteLink, deliverApprovedQuote } from '@handy-os/quoting';
import { draftTestQuote } from '@handy-os/quoting/testing';
import { planHomeVisits } from '@handy-os/scheduling';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { raiseException, resolveException } from '@handy-os/desk';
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
let second: SeededBusiness;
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
const myRepair = (id = jobId) =>
  ok<ApiResponse<'myRepair'>>(call('priya', 'GET', path('myRepair', { jobId: id })));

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

/** A WhatsApp from Maya, put on her repair as the desk puts it. */
async function mayaSays(body: string) {
  const turnId = await says(MAYA, body);
  await scoped((scope) => attributeTurnToJob(scope, { turnId, jobId, by: BY }));
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  t = await createTestDatabase();
  const seeded = await seedTestBusinesses(t.db);
  business = seeded.first;
  second = seeded.second;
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

/** A repair paid for: it stays the landlord's when its tenant leaves. */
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

describe("a landlord's sign-in", () => {
  const invite = (using = app) =>
    call('ben', 'POST', path('deskInviteLandlord', { landlordId: priya.landlordId }), {}, using);
  const signIn = async () =>
    (
      await ok<ApiResponse<'deskLandlord'>>(
        call('ben', 'GET', path('deskLandlord', { landlordId: priya.landlordId })),
      )
    ).signIn.state;

  it('makes no invitation while there is no web address to send', async () => {
    const answered = await invite(appWith(null));
    expect(answered.status).toBe(409);
    expect(await answered.json()).toEqual({ error: 'no_app_address' });
    expect(await signIn()).toBe('none');
  });

  it('texts a link that signs the landlord in once, to their own page', async () => {
    expect(await ok(invite())).toMatchObject({ sent: true });
    const [text] = providers.messaging.sent.filter((wire) => wire.to.endsWith(PRIYA));
    expect(text!.body).toContain('Hi Priya, your homes page with Handy Services is ready');
    const token = new RegExp(`${WEB}/join/(\\S+)`).exec(text!.body!)![1]!;
    expect(await signIn()).toBe('invited');

    const claimed = await call('priya', 'POST', INVITATION_CLAIM_PATH, { token });
    expect(claimed.status).toBe(200);
    const me = await ok<ApiResponse<'me'>>(call('priya', 'GET', path('me')));
    expect(me.partyId).toBe(priya.partyId);
    expect(me.capabilities).toContain('approvals.decide_own_properties');
    expect(await signIn()).toBe('signed_in');

    const again = await invite();
    expect(again.status).toBe(422);
    expect(await again.json()).toEqual({ error: 'already_signed_in' });
  });
});

describe("a landlord's own page", () => {
  it("shows their homes and repairs and nobody else's", async () => {
    const page = await myPage();
    expect(page.name).toBe('Priya Example');
    expect(page.homes.map((home) => home.address).sort()).toEqual([ELM, ASH].sort());
    expect(page.repairs.map((repair) => repair.jobId)).toEqual([jobId]);
    expect(page.visits.map((visit) => visit.address).sort()).toEqual([ELM, ASH].sort());
    const said = JSON.stringify(page);
    for (const theirs of [ROBINS, TOM, 'Tom Example', robinsJobId]) expect(said).not.toContain(theirs);

    expect((await call('priya', 'GET', path('myRepair', { jobId: robinsJobId }))).status).toBe(404);
  });

  it("cannot book the visit of another landlord's home", async () => {
    const [visit] = await scoped((scope) =>
      scope.tx
        .select({ id: schema.homeVisits.id })
        .from(schema.homeVisits)
        .where(
          and(
            eq(schema.homeVisits.businessId, scope.businessId),
            eq(schema.homeVisits.propertyId, robin.home),
          ),
        ),
    );
    const answered = await call('priya', 'POST', path('myBookVisit'), {
      visitId: visit!.id,
      day: '2026-12-15',
      slot: 'am',
    });
    expect(answered.status).toBe(404);
  });

  it('is not open to the people who run the business or do its work', async () => {
    for (const as of ['ben', 'handyman'] as const) {
      expect((await call(as, 'GET', path('myLandlord'))).status).toBe(403);
      expect((await call(as, 'GET', path('myRepair', { jobId }))).status).toBe(403);
    }
    expect((await call('stranger', 'GET', path('myLandlord'))).status).toBe(401);
  });

  it('adds a home to their own record', async () => {
    const added = await ok<{ propertyId: string }>(
      call('priya', 'POST', path('myAddHome'), {
        address: '9 Test Lane, Beeston, NG9 2AE',
        ownerName: null,
        tenants: [],
      }),
    );
    const page = await myPage();
    expect(page.homes.find((home) => home.propertyId === added.propertyId)).toMatchObject({
      address: '9 Test Lane, Beeston, NG9 2AE',
      tenants: [],
    });
    // Visits are paid for by the plan's fee: a home that is not on it has none to book.
    expect(page.visits.find((visit) => visit.propertyId === added.propertyId)?.open ?? null).toBeNull();
  });
});

describe("a home's certificates", () => {
  const pdf = (words: string) => Buffer.from(`%PDF-1.4 ${words}`);
  async function file(propertyId: string, kind: string, dueOn: string, landlordId = priya.landlordId) {
    const bytes = pdf(`${kind} ${dueOn}`);
    const params = { landlordId, propertyId };
    const asked = await call('ben', 'POST', path('deskPreparePaper', params), {
      contentType: 'application/pdf',
      byteLength: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
    if (asked.status !== 200) return asked.status;
    const granted = (await asked.json()) as ApiResponse<'deskPreparePaper'>;
    const put = await app.request(granted.url, { method: 'PUT', headers: granted.headers, body: bytes });
    expect(put.ok).toBe(true);
    await ok(
      call('ben', 'POST', path('deskAddPaper', params), { documentId: granted.documentId, kind, dueOn }),
    );
    return 200;
  }
  const papersAt = async (propertyId: string) =>
    (await myPage()).homes.find((home) => home.propertyId === propertyId)!.papers;

  it('calls a date due from 60 days before it and overdue after it, taking the latest of each kind', async () => {
    // 4 December to 2 February is 60 days.
    await file(priya.elm, 'gas_safety', '2027-02-02');
    // Last year's, filed afterwards, takes nothing's place.
    await file(priya.elm, 'gas_safety', '2026-02-01');
    await file(priya.elm, 'electrical', '2027-02-03');
    await file(priya.elm, 'energy', '2026-12-03');
    expect(
      (await papersAt(priya.elm)).map(({ kind, dueOn, due, overdue }) => ({ kind, dueOn, due, overdue })),
    ).toEqual([
      { kind: 'energy', dueOn: '2026-12-03', due: true, overdue: true },
      { kind: 'gas_safety', dueOn: '2027-02-02', due: true, overdue: false },
      { kind: 'electrical', dueOn: '2027-02-03', due: false, overdue: false },
    ]);
  });

  it('hands the landlord the file that was added', async () => {
    const gas = (await papersAt(priya.elm)).find((paper) => paper.kind === 'gas_safety')!;
    const downloaded = await app.request(gas.url!);
    expect(downloaded.status).toBe(200);
    expect(await downloaded.text()).toBe('%PDF-1.4 gas_safety 2027-02-02');
  });

  it("adds none to a home that is not that landlord's", async () => {
    expect(await file(robin.home, 'gas_safety', '2027-02-02')).toBe(404);
  });
});

describe("a tenant's messages about a repair", () => {
  const words = async () =>
    (await myRepair()).messages.map((message) => [message.from, message.kind, message.body]);

  it('are not shown until the tenant has been told the landlord sees them', async () => {
    await mayaSays('The back door sticks.');
    expect(await myRepair()).toMatchObject({ messagesHeld: 'tenant_not_welcomed', messages: [] });
  });

  it('start from the welcome, keeping back what may be about the landlord and what was said on a call', async () => {
    vi.advanceTimersByTime(60_000);
    await setTestSetting(t.db, business, 'comms.approved_templates', {
      tenant_welcome_v1: { approved: true, id: `HX${'e'.repeat(32)}` },
    });
    await sendTenantWelcomes(t.db, business, { providers, now: () => new Date() });
    await mayaSays('The hinge is loose now.');
    await mayaSays('Please do not tell my landlord, he lets himself in without asking.');
    vi.advanceTimersByTime(60_000);
    const [from] = await scoped((scope) =>
      scope.tx
        .select({ identifierId: schema.partyIdentifiers.id })
        .from(schema.partyIdentifiers)
        .where(
          and(
            eq(schema.partyIdentifiers.businessId, scope.businessId),
            eq(schema.partyIdentifiers.value, MAYA),
          ),
        ),
    );
    await scoped((scope) =>
      recordInboundTurn(scope, {
        from: { partyId: mayaPartyId, identifierId: from!.identifierId },
        channel: 'call',
        body: 'Words said on the phone.',
        deliveryId: randomUUID(),
        at: new Date(),
        jobId,
      } as Parameters<typeof recordInboundTurn>[1]),
    );

    expect((await myRepair()).messagesHeld).toBeNull();
    expect(await words()).toEqual([
      ['tenant', 'message', 'The hinge is loose now.'],
      ['tenant', 'withheld', ''],
      ['tenant', 'call', ''],
    ]);
  });

  it('stop, with their phone number, once the tenant has moved out', async () => {
    expect((await myPage()).repairs[0]!.tenant).toEqual({
      name: 'Maya Example',
      mobile: MAYA,
      movedOut: false,
    });
    await booked(jobId);
    vi.advanceTimersByTime(60_000);
    await scoped(async (scope) => {
      const [tenancy] = await liveTenanciesOf(scope, mayaPartyId);
      await endTenancy(scope, { tenancyId: tenancy!.tenancyId, by: BY, at: new Date() });
    });
    await mayaSays('I have moved to a new place.');

    const page = await myPage();
    expect(page.repairs[0]!.tenant).toEqual({ name: 'Maya Example', mobile: null, movedOut: true });
    expect(page.homes.find((home) => home.propertyId === priya.elm)!.tenants).toEqual([]);
    expect(JSON.stringify([page, await myRepair()])).not.toContain(MAYA);
    expect(await words()).toHaveLength(3);
  });
});

describe("a repair's price on the landlord's page", () => {
  it('opens the web app’s quote page to approve it', async () => {
    await says(PRIYA, 'The back gate needs rehanging.');
    const priced = await addTestJob(t.db, business, {
      customerPartyId: priya.partyId,
      postcode: 'NG9 2AD',
      skills: ['door_fitting'],
    });
    await scoped(async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ propertyId: priya.ash })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, priced)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: BY,
        subjectId: priced,
        payload: { scopeVersion: 1 },
        idempotencyKey: `landlord-page:priced:${priced}`,
        jobId: priced,
      });
    });
    const drafted = await scoped((scope) =>
      draftTestQuote(scope, priced, [
        { title: 'Rehang the back gate', category: 'door_fitting', pricePence: 9000 },
      ]),
    );
    await approveOrEditQuote(t.db, business, {
      versionId: drafted.versionId,
      byPartyId: business.parties.operator,
    });
    const { token } = await scoped((scope) => createQuoteLink(scope, { quoteId: drafted.quoteId, by: BY }));
    expect(
      await deliverApprovedQuote(t.db, business, {
        providers,
        publicSiteOrigin: WEB,
        now: new Date(),
        quoteId: drafted.quoteId,
        versionId: drafted.versionId,
        jobId: priced,
      }),
    ).toBe(true);

    const repair = (await myPage()).repairs.find((each) => each.jobId === priced);
    expect(repair).toMatchObject({ state: 'needs_yes', quotePath: quotePagePath(token) });
  });
});

describe('a repair kept in view from its approved price', () => {
  /** A job of Priya's at her second home, with an invented gate repair drafted at £90. */
  async function gateJob(note: string) {
    await says(PRIYA, note);
    const id = await addTestJob(t.db, business, {
      customerPartyId: priya.partyId,
      postcode: 'NG9 2AD',
      skills: ['door_fitting'],
    });
    await scoped(async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ propertyId: priya.ash })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, id)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: BY,
        subjectId: id,
        payload: { scopeVersion: 1 },
        idempotencyKey: `landlord-page:kept:${id}`,
        jobId: id,
      });
    });
    const drafted = await scoped((scope) =>
      draftTestQuote(scope, id, [{ title: 'Rehang the gate', category: 'door_fitting', pricePence: 9000 }]),
    );
    return { id, ...drafted };
  }
  const repairOfJob = async (id: string) => (await myPage()).repairs.find((each) => each.jobId === id);
  const linksOf = (using: SeededBusiness, quoteId: string) =>
    withBusiness(t.db, using, (scope) =>
      scope.tx
        .select({ token: schema.quoteLinks.token })
        .from(schema.quoteLinks)
        .where(
          and(eq(schema.quoteLinks.businessId, scope.businessId), eq(schema.quoteLinks.quoteId, quoteId)),
        ),
    );

  it('shows a held draft for nobody until Handy approves its price', async () => {
    const gate = await gateJob('The gate drags on the ground.');
    expect(await repairOfJob(gate.id)).toBeUndefined();
    expect(await linksOf(business, gate.quoteId)).toEqual([]);
  });

  it('shows an approved price whose message was refused, with Approve, and makes its link', async () => {
    const gate = await gateJob('The gate latch has gone.');
    await approveOrEditQuote(t.db, business, {
      versionId: gate.versionId,
      byPartyId: business.parties.operator,
    });
    expect(await linksOf(business, gate.quoteId)).toEqual([]);

    const repair = await repairOfJob(gate.id);
    const [link] = await linksOf(business, gate.quoteId);
    expect(link).toBeDefined();
    expect(repair).toMatchObject({
      state: 'needs_yes',
      step: 'priced',
      quotePath: quotePagePath(link!.token),
      price: { totalPence: expect.any(Number) },
    });
    expect(repair!.price!.totalPence).toBeGreaterThan(0);
    expect(await linksOf(second, gate.quoteId)).toEqual([]);
    expect((await myRepair(gate.id)).repair.quotePath).toBe(quotePagePath(link!.token));
  });

  it('shows a finished repair with its link to confirm the work, though no message went', async () => {
    const gate = await gateJob('The gate post is loose.');
    await approveOrEditQuote(t.db, business, {
      versionId: gate.versionId,
      byPartyId: business.parties.operator,
    });
    const completionId = randomUUID();
    await scoped(async (scope) => {
      await scope.tx.insert(schema.jobCompletions).values({
        id: completionId,
        businessId: scope.businessId,
        jobId: gate.id,
        completedBy: BY,
        completedAt: new Date(),
        verdict: 'happy',
        nothingToReport: true,
        validationStatus: 'awaiting_customer',
      });
      await appendEvent(scope, {
        type: 'job.completed',
        actor: BY,
        subjectId: completionId,
        jobId: gate.id,
        payload: { jobId: gate.id, signOff: 'happy' },
        idempotencyKey: `completed:${gate.id}`,
      });
    });
    const repair = await repairOfJob(gate.id);
    const [link] = await linksOf(business, gate.quoteId);
    expect(repair).toMatchObject({
      toConfirm: true,
      state: 'needs_yes',
      quotePath: quotePagePath(link!.token),
    });
  });
});

describe('the rental database pack', () => {
  const pdfBytes = (words: string) => Buffer.from(`%PDF-1.4 ${words}`);
  /** The landlord's own filing: a signed upload, the bytes, then the paper. Returns the status of the first refusal. */
  async function fileOwn(
    propertyId: string,
    paper: Record<string, unknown>,
    as: Login = 'priya',
    words = JSON.stringify(paper),
  ) {
    const bytes = pdfBytes(words);
    const params = { propertyId };
    const asked = await call(as, 'POST', path('myPreparePaper', params), {
      contentType: 'application/pdf',
      byteLength: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
    if (asked.status !== 200) return asked.status;
    const granted = (await asked.json()) as ApiResponse<'myPreparePaper'>;
    const put = await app.request(granted.url, { method: 'PUT', headers: granted.headers, body: bytes });
    expect(put.ok).toBe(true);
    return (await call(as, 'POST', path('myAddPaper', params), { documentId: granted.documentId, ...paper }))
      .status;
  }
  /** The words a PDF draws: its page streams inflated, and each hex-encoded string read back. */
  const pdfWords = (pdf: Buffer): string[] =>
    [...pdf.toString('latin1').matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].flatMap(([, stream]) => {
      try {
        const content = inflateSync(Buffer.from(stream!, 'latin1')).toString('latin1');
        return [...content.matchAll(/<([0-9A-Fa-f]+)>/g)].map(([, hex]) =>
          Buffer.from(hex!, 'hex').toString('latin1'),
        );
      } catch {
        return [];
      }
    });
  const answersAt = async (propertyId: string) =>
    Object.fromEntries(
      (await myPage()).homes
        .find((home) => home.propertyId === propertyId)!
        .rental!.map((row) => [row.id, row.answer]),
    );
  let notOnPlan: string;

  it("answers the database's questions from the landlord's own filing and facts, for a home on the plan", async () => {
    expect(
      await fileOwn(priya.ash, { kind: 'gas_safety', issuedOn: '2026-03-16', dueOn: '2027-03-15' }),
    ).toBe(200);
    expect(await fileOwn(priya.ash, { kind: 'electrical', dueOn: '2030-06-01' })).toBe(200);
    expect(
      await fileOwn(priya.ash, {
        kind: 'energy',
        dueOn: '2034-01-09',
        reference: '1234-5678-9012-3456-7890',
        givenToTenant: true,
      }),
    ).toBe(200);
    expect(
      await fileOwn(priya.ash, { kind: 'licence', dueOn: '2031-05-04', reference: 'LIC/2026/0042' }),
    ).toBe(200);
    await ok(
      call('priya', 'POST', path('myHomeSetFacts', { propertyId: priya.ash }), {
        bedrooms: 3,
        letRooms: null,
        dwellingType: 'Terraced house',
        noGas: false,
      }),
    );
    expect(await answersAt(priya.ash)).toEqual({
      address: ASH,
      dwelling_type: 'Terraced house',
      bedrooms: '3',
      let: 'No',
      gas: '16 March 2026',
      electrical: '1 June 2030',
      epc_reference: '1234-5678-9012-3456-7890',
      epc_given: 'Yes',
      licence: 'LIC/2026/0042',
    });
  });

  it('answers a home with no gas supply as that, whatever gas paper is filed', async () => {
    await ok(
      call('priya', 'POST', path('myHomeSetFacts', { propertyId: priya.ash }), {
        bedrooms: 3,
        letRooms: null,
        dwellingType: 'Terraced house',
        noGas: true,
      }),
    );
    expect((await answersAt(priya.ash)).gas).toBe('No gas supply');
    await ok(
      call('priya', 'POST', path('myHomeSetFacts', { propertyId: priya.ash }), {
        bedrooms: 3,
        letRooms: null,
        dwellingType: 'Terraced house',
        noGas: false,
      }),
    );
  });

  it('says what is missing for a home with no papers, and keeps the answers to a home on the plan', async () => {
    const page = await myPage();
    const elm = page.homes.find((home) => home.propertyId === priya.elm)!;
    const energy = elm.rental!.find((row) => row.id === 'epc_reference')!;
    expect(elm.rental!.find((row) => row.id === 'bedrooms')).toMatchObject({
      answer: null,
      missing: 'Add the number of bedrooms.',
    });
    // Maya's tenancy at the Elm ended earlier in this file.
    expect(elm.rental!.find((row) => row.id === 'let')!.answer).toBe('No');
    expect(energy.answer).toBeNull();
  });

  it('gives no answers, and takes no filing, no facts and no record, for a home that is not on the plan', async () => {
    notOnPlan = (
      await ok<{ propertyId: string }>(
        call('priya', 'POST', path('myAddHome'), {
          address: '21 Test Avenue, Beeston, NG9 2AF',
          ownerName: null,
          tenants: [],
        }),
      )
    ).propertyId;
    expect((await myPage()).homes.find((home) => home.propertyId === notOnPlan)!.rental).toBeNull();
    const refused = await call('priya', 'POST', path('myHomeSetFacts', { propertyId: notOnPlan }), {
      bedrooms: 2,
      letRooms: null,
      dwellingType: null,
      noGas: false,
    });
    expect([refused.status, await refused.json()]).toEqual([422, { error: 'not_on_plan' }]);
    expect(await fileOwn(notOnPlan, { kind: 'electrical', dueOn: '2030-06-01' })).toBe(422);
    expect((await call('priya', 'GET', path('myHomeRecord', { propertyId: notOnPlan }))).status).toBe(404);
  });

  it('keeps the rooms a landlord says are let on their own, and refuses a single let room', async () => {
    const facts = (letRooms: number | null) => ({
      bedrooms: 5,
      letRooms,
      dwellingType: null,
      noGas: false,
    });
    await ok(call('priya', 'POST', path('myHomeSetFacts', { propertyId: priya.ash }), facts(5)));
    expect((await myPage()).homes.find((home) => home.propertyId === priya.ash)!.letRooms).toBe(5);
    expect(
      (await call('priya', 'POST', path('myHomeSetFacts', { propertyId: priya.ash }), facts(1))).status,
    ).toBe(400);
    await ok(call('priya', 'POST', path('myHomeSetFacts', { propertyId: priya.ash }), facts(null)));
    expect((await myPage()).homes.find((home) => home.propertyId === priya.ash)!.letRooms).toBeNull();
  });

  it("is closed to another landlord's home", async () => {
    expect(await fileOwn(robin.home, { kind: 'electrical', dueOn: '2030-06-01' })).toBe(404);
    expect(
      (
        await call('priya', 'POST', path('myHomeSetFacts', { propertyId: robin.home }), {
          bedrooms: 2,
          letRooms: null,
          dwellingType: null,
          noGas: false,
        })
      ).status,
    ).toBe(404);
    expect((await call('priya', 'GET', path('myHomeRecord', { propertyId: robin.home }))).status).toBe(404);
  });

  it('refuses a licence with no number, a mistyped certificate reference and an impossible bedroom count', async () => {
    expect(await fileOwn(priya.ash, { kind: 'licence', dueOn: '2031-05-04' })).toBe(400);
    expect(await fileOwn(priya.ash, { kind: 'energy', dueOn: '2034-01-09', reference: '12345' })).toBe(400);
    expect(
      await fileOwn(priya.ash, { kind: 'electrical', dueOn: '2030-06-01', issuedOn: '2026-01-01' }),
    ).toBe(400);
    expect(
      (
        await call('priya', 'POST', path('myHomeSetFacts', { propertyId: priya.ash }), {
          bedrooms: 99,
          letRooms: null,
          dwellingType: null,
          noGas: false,
        })
      ).status,
    ).toBe(400);
    for (const facts of [
      { bedrooms: -1, letRooms: null, dwellingType: null, noGas: false },
      { bedrooms: 2, letRooms: null, dwellingType: 'Castle', noGas: false },
    ])
      expect(
        (await call('priya', 'POST', path('myHomeSetFacts', { propertyId: priya.ash }), facts)).status,
      ).toBe(400);
  });

  it("makes a PDF of the home's record holding the same answers", async () => {
    const record = await ok<ApiResponse<'myHomeRecord'>>(
      call('priya', 'GET', path('myHomeRecord', { propertyId: priya.ash })),
    );
    const bytes = Buffer.from(record.pdfBase64, 'base64');
    expect(record.filename).toBe('home-record.pdf');
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdfWords(bytes)).toEqual(
      expect.arrayContaining(['16 March 2026', '1234-5678-9012-3456-7890', 'LIC/2026/0042', ASH]),
    );
  });

  it('keeps a correction filed with the same file and date, on the panel and in the PDF alike', async () => {
    expect(
      await fileOwn(
        priya.ash,
        { kind: 'licence', dueOn: '2031-05-04', reference: 'LIC/2026/0043' },
        'priya',
        'the licence scan',
      ),
    ).toBe(200);
    vi.advanceTimersByTime(1000);
    expect(
      await fileOwn(
        priya.ash,
        { kind: 'licence', dueOn: '2031-05-04', reference: 'LIC/2026/0044' },
        'priya',
        'the licence scan',
      ),
    ).toBe(200);
    expect((await answersAt(priya.ash)).licence).toBe('LIC/2026/0044');
    const record = await ok<ApiResponse<'myHomeRecord'>>(
      call('priya', 'GET', path('myHomeRecord', { propertyId: priya.ash })),
    );
    const words = pdfWords(Buffer.from(record.pdfBase64, 'base64'));
    expect(words).toContain('LIC/2026/0044');
    expect(words).not.toContain('LIC/2026/0043');
    const rows = async () =>
      (
        (await scoped((scope) =>
          scope.tx.execute<{ n: number }>(
            sql`select count(*)::int as n from home_papers where property_id = ${priya.ash} and kind = 'licence'`,
          ),
        )) as { rows: Array<{ n: number }> }
      ).rows[0]!.n;
    const before = await rows();
    expect(
      await fileOwn(
        priya.ash,
        { kind: 'licence', dueOn: '2031-05-04', reference: 'LIC/2026/0044' },
        'priya',
        'the licence scan',
      ),
    ).toBe(200);
    expect(await rows()).toBe(before);
  });

  it("marks a paper's entry updated, once and only on the landlord's own home", async () => {
    const paperOf = async () =>
      (await myPage()).homes
        .find((home) => home.propertyId === priya.ash)!
        .papers.find((paper) => paper.kind === 'licence')!;
    const paper = await paperOf();
    expect(paper.updatePending).toBe(true);
    const params = { propertyId: priya.ash, paperId: paper.paperId };
    await ok(call('priya', 'POST', path('myPaperEntryUpdated', params)));
    await ok(call('priya', 'POST', path('myPaperEntryUpdated', params)));
    expect((await paperOf()).updatePending).toBe(false);
    const events = async () =>
      (
        (await scoped((scope) =>
          scope.tx.execute<{ n: number }>(
            sql`select count(*)::int as n from events where type = 'home_paper.entry_updated' and subject_id = ${paper.paperId}`,
          ),
        )) as { rows: Array<{ n: number }> }
      ).rows[0]!.n;
    expect(await events()).toBe(1);
    const offPlan = await call(
      'priya',
      'POST',
      path('myPaperEntryUpdated', { propertyId: notOnPlan, paperId: paper.paperId }),
    );
    expect([offPlan.status, await offPlan.json()]).toEqual([422, { error: 'not_on_plan' }]);
    expect(
      (await call('priya', 'POST', path('myPaperEntryUpdated', { ...params, propertyId: robin.home })))
        .status,
    ).toBe(404);
  });

  it('queues, for a paper filed, the message at once and the reminder 21 days on', async () => {
    const queued = (await scoped((scope) =>
      scope.tx.execute<{ notice: string; run_at: Date }>(
        sql`select j.payload->>'notice' as notice, j.run_at from queue.jobs j
          join home_papers p on (j.payload->>'paperId')::uuid = p.id
          where j.type = 'home_paper.notice' and p.property_id = ${priya.ash} and p.kind = 'gas_safety'
          order by j.run_at`,
      ),
    )) as { rows: Array<{ notice: string; run_at: Date }> };
    const [filed, update] = queued.rows;
    expect([filed?.notice, update?.notice]).toEqual(['filed', 'update_due']);
    expect(new Date(update!.run_at).getTime() - new Date(filed!.run_at).getTime()).toBe(21 * 86_400_000);
  });
});

/**
 * The captain's pick for piece 5 of the landlord offer plan: the tenant's upkeep score, 1 to 5, is shown
 * to the landlord, off until the business switches it on. The finished visit is written as a row, since
 * the visit's own journey is the handyman's (home-visits.test.ts).
 */
describe('the tenant’s upkeep on a landlord’s page', () => {
  const lastVisit = async () => (await myPage()).visits.find((visit) => visit.propertyId === priya.ash)!.last;
  const switchTo = (on: boolean) =>
    scoped((scope) => setUpkeepScoreEnabled(scope, on, systemActor('landlord-page-test')));

  it('is shown while the score is switched on, hidden while it is off, and kept through both', async () => {
    await scoped(async (scope) => {
      const [visit] = await scope.tx
        .select({ id: schema.homeVisits.id })
        .from(schema.homeVisits)
        .where(
          and(
            eq(schema.homeVisits.businessId, scope.businessId),
            eq(schema.homeVisits.propertyId, priya.ash),
          ),
        );
      await scope.tx
        .update(schema.homeVisits)
        .set({
          status: 'done',
          day: '2026-12-01',
          slot: 'am',
          contractorPartyId: business.parties.contractor,
          bookedBy: partyActor(business.parties.operator),
          bookedAt: NOW,
          bookingNo: 1,
          startedAt: NOW,
          finishedAt: NOW,
          finishedBy: business.parties.contractor,
          upkeepScore: 4,
        })
        .where(and(eq(schema.homeVisits.businessId, scope.businessId), eq(schema.homeVisits.id, visit!.id)));
      await appendEvent(scope, {
        type: 'home_visit.finished',
        actor: BY,
        subjectId: visit!.id,
        payload: { payPence: 6000 },
        idempotencyKey: `landlord-page:visit-finished:${visit!.id}`,
      });
    });
    // A business starts with the score off: the landlord sees the visit and no score.
    expect(await lastVisit()).toMatchObject({ upkeep: null });
    await switchTo(true);
    expect(await lastVisit()).toMatchObject({ upkeep: 4 });
    await switchTo(false);
    expect(await lastVisit()).toMatchObject({ upkeep: null });
    // Hidden, not deleted: switched on again, the same score is read back.
    await switchTo(true);
    expect(await lastVisit()).toMatchObject({ upkeep: 4 });
    expect(
      await t.admin('select upkeep_score from home_visits where business_id = $1 and property_id = $2', [
        business.businessId,
        priya.ash,
      ]),
    ).toEqual([{ upkeep_score: 4 }]);
  });
});

describe("where a landlord's confirmed repair stands", () => {
  const JO = '+447700900975';
  const larch = { home: '', tenantPartyId: '' };
  const store = memoryObjectStore({ durability: 'stored' });

  beforeAll(async () => {
    // Maya's tenancy is ended by an earlier test, so these repairs are a new tenant's.
    await scoped(async (scope) => {
      larch.home = (
        await addHome(scope, {
          ...writing,
          landlordId: priya.landlordId,
          address: '17 Test Grove, Beeston, NG9 2AE',
          tenants: [{ name: 'Jo Example', phone: JO }],
        })
      ).propertyId;
      larch.tenantPartyId = (
        await partyForTypedPhone(scope, { ...writing, name: 'Jo Example', phone: JO })
      ).partyId;
    });
  });

  /** A repair of Priya's the handyman has finished, with his photos and sign-off, awaiting her answer. */
  async function finishedByHandyman() {
    const id = await aTenantRepair(larch.home, larch.tenantPartyId, JO);
    const completionId = randomUUID();
    await scoped(async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'verifying', progressStep: 'complete' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, id)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: BY,
        subjectId: id,
        payload: { scopeVersion: 2 },
        idempotencyKey: `landlord-page:finished:${id}`,
        jobId: id,
      });
      await scope.tx.insert(schema.jobCompletions).values({
        id: completionId,
        businessId: scope.businessId,
        jobId: id,
        completedBy: partyActor(business.parties.contractor),
        completedAt: new Date(),
        verdict: 'happy',
        nothingToReport: true,
      });
      await appendEvent(scope, {
        type: 'job.completed',
        actor: BY,
        subjectId: completionId,
        jobId: id,
        payload: { jobId: id, signOff: 'happy' },
        idempotencyKey: `landlord-page:handyman-done:${id}`,
      });
      const tasks = await scope.tx
        .select({ id: schema.tasks.id })
        .from(schema.tasks)
        .where(and(eq(schema.tasks.businessId, scope.businessId), eq(schema.tasks.jobId, id)));
      for (const taskId of tasks.map((task) => task.id))
        for (const kind of ['before', 'after'] as const) {
          const documentId = randomUUID();
          await scope.tx.insert(schema.documents).values({
            id: documentId,
            businessId: scope.businessId,
            kind,
            storageKey: `landlord-page/${documentId}.jpg`,
            durability: 'stored',
            retentionClass: 'job_record',
            jobId: id,
            taskId,
          });
          await appendEvent(scope, {
            type: 'document.recorded',
            actor: BY,
            subjectId: documentId,
            payload: { kind },
            idempotencyKey: `landlord-page:photo:${documentId}`,
            jobId: id,
          });
        }
    });
    return id;
  }
  const answers = (id: string, verdict: 'happy' | 'not_happy', reason?: string) =>
    confirmCustomerCompletion(
      t.db,
      business,
      { verdict, ...(reason ? { reason } : {}), jobId: id, byPartyId: priya.partyId },
      store,
    );
  const holdWithAnotherCard = (id: string) =>
    scoped((scope) =>
      raiseException(scope, {
        kind: 'held',
        reason: 'test_issue',
        key: `test_issue:${id}`,
        context: {},
        jobId: id,
        by: BY,
      }),
    );
  const repairOnPage = async (id: string) => (await myPage()).repairs.find((each) => each.jobId === id)!;

  it('is not done while another card holds a confirm, and is done once the check passes by itself', async () => {
    const id = await finishedByHandyman();
    expect(await repairOnPage(id)).toMatchObject({ toConfirm: true, signOff: 'none', state: 'needs_yes' });
    await holdWithAnotherCard(id);
    expect(await answers(id, 'happy')).toEqual({ status: 'failed' });
    expect(await repairOnPage(id)).toMatchObject({
      state: 'booked',
      step: 'booked',
      signOff: 'checking',
      confirmed: true,
      toConfirm: false,
      invoicePence: null,
      owedPence: 0,
      payUrl: null,
    });
    expect((await myRepair(id)).invoice).toBeNull();

    await scoped((scope) =>
      resolveException(scope, { key: `test_issue:${id}`, resolution: 'cleared', by: BY }),
    );
    await revalidateCustomerCompletion(t.db, business, id, store);
    expect(await repairOnPage(id)).toMatchObject({ state: 'done', step: 'done', signOff: 'none' });
  });

  it('reads a dispute as asking Handy to look at it, refuses one with no reason, and is not done', async () => {
    const id = await finishedByHandyman();
    await expect(answers(id, 'not_happy')).rejects.toThrow();
    expect(await repairOnPage(id)).toMatchObject({ toConfirm: true, signOff: 'none' });
    await answers(id, 'not_happy', 'The fan still rattles.');
    expect(await repairOnPage(id)).toMatchObject({
      state: 'booked',
      signOff: 'asked',
      confirmed: false,
      invoicePence: null,
    });
  });

  it('shows what is owed, first with no pay link and then with it, and owing nothing once settled', async () => {
    const id = await finishedByHandyman();
    await answers(id, 'happy');
    expect(await repairOnPage(id)).toMatchObject({ state: 'done', signOff: 'none', invoicePence: null });
    const invoice = await scoped(async (scope) => {
      const issued = await issueInvoice(scope, {
        jobId: id,
        lines: REPAIR_LINES,
        paymentOption: 'deposit_then_balance',
        by: BY,
      });
      await pay(scope, issued.invoiceId, issued.dueOnAcceptancePence, new Date());
      return issued;
    });
    expect(invoice.balancePence).toBeGreaterThan(0);
    expect(await repairOnPage(id)).toMatchObject({
      state: 'done',
      invoicePence: invoice.totalGrossPence,
      owedPence: invoice.balancePence,
      payUrl: null,
    });

    const payUrl = 'https://pay.example.invalid/balance/larch';
    await scoped(async (scope) => {
      await scope.tx
        .update(schema.invoices)
        .set({
          balancePresentedAt: new Date(),
          balanceDueOn: '2026-12-18',
          balanceProvider: 'fixture',
          balanceProviderReference: `ref-${invoice.invoiceId}`,
          balancePayUrl: payUrl,
        })
        .where(
          and(eq(schema.invoices.businessId, scope.businessId), eq(schema.invoices.id, invoice.invoiceId)),
        );
      await appendEvent(scope, {
        type: 'invoice.balance_presented',
        actor: BY,
        subjectId: invoice.invoiceId,
        jobId: id,
        payload: { jobId: id, balancePence: invoice.balancePence, dueOn: '2026-12-18' },
        idempotencyKey: `landlord-page:presented:${invoice.invoiceId}`,
      });
    });
    expect(await repairOnPage(id)).toMatchObject({ owedPence: invoice.balancePence, payUrl });

    await scoped((scope) => pay(scope, invoice.invoiceId, invoice.balancePence, new Date()));
    expect(await repairOnPage(id)).toMatchObject({
      state: 'done',
      invoicePence: invoice.totalGrossPence,
      owedPence: 0,
      payUrl: null,
    });
    expect((await myRepair(id)).invoice).toMatchObject({ totalPence: invoice.totalGrossPence });
  });

  it('still asks for the confirm on an older closed job whose check awaits the landlord', async () => {
    const id = await finishedByHandyman();
    await scoped(async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ closedAt: new Date() })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, id)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: BY,
        subjectId: id,
        payload: { scopeVersion: 4 },
        idempotencyKey: `landlord-page:closed:${id}`,
        jobId: id,
      });
    });
    expect(await repairOnPage(id)).toMatchObject({ toConfirm: true, state: 'needs_yes', signOff: 'none' });
  });

  it('does not call a held repair done because its job stage reads done, while the check has not passed', async () => {
    const id = await finishedByHandyman();
    await holdWithAnotherCard(id);
    await answers(id, 'happy');
    await scoped(async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'done' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, id)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: BY,
        subjectId: id,
        payload: { scopeVersion: 3 },
        idempotencyKey: `landlord-page:stage-done:${id}`,
        jobId: id,
      });
    });
    expect(await repairOnPage(id)).toMatchObject({ state: 'booked', signOff: 'checking' });
  });
});
