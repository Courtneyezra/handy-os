/**
 * What a tenant puts right or asks for, kept on the home and shown to its landlord. The intent is piece
 * 3 of the approved landlord plan: "when a tenant says the safe fix worked, the desk records the issue
 * as sorted; when a tenant asks for something not urgent, the desk records a wish on the home. Home
 * shows the count and each sorted issue; each home's page shows its sorted issues and the wish list,
 * with Next visit (inside the visit's hour) and Get a price. The tenant hears when a wish is booked or
 * done", checked by "a wish never reaches another home's landlord; Next visit is refused when the hour
 * is full; a return reopens as a repair". An embedded Postgres and a stub login; every person and
 * address is invented, on Ofcom's drama numbers.
 */
import { createHash } from 'node:crypto';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { eraseParty } from '@handy-os/compliance';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  systemActor,
  type ApiResponse,
  type SaveVisitCheckRequest,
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
  partyForTypedPhone,
} from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { joinedPlan } from '@handy-os/money/testing';
import {
  recordHomeIssue,
  reopenSortedIssue,
  setContractorProfile,
  vetHandyman,
} from '@handy-os/orchestration';
import { addTestJob, TEST_CENTRE } from '@handy-os/orchestration/testing';
import {
  planHomeVisits,
  sendHomeWishNotice,
  sendHomeVisitNotices,
  setStandingDay,
} from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';

const API = 'https://api.handy.example.invalid';
/** Monday 26 October 2026, 10:00 in the UK. The first visit day that leaves a tenant's notice is the 28th. */
const NOW = new Date('2026-10-26T10:00:00Z');
const BY = systemActor('home-issues-test');
const writing = { by: BY, createdFrom: 'staff' as const };
const LOGINS = ['ben', 'handyman', 'priya', 'robin'] as const;
type Login = (typeof LOGINS)[number];

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
let app: ReturnType<typeof createApp>;
let clock = NOW;
const photos = memoryObjectStore();
const priya = { landlordId: '', elm: '', mayaPartyId: '', mayaPhone: '+447700900981' };
const robin = { landlordId: '', home: '', tomPartyId: '' };

const scoped = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, business, work);

const call = (as: Login, method: 'GET' | 'POST', path: string, body?: unknown) =>
  app.request(`${API}${path}`, {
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

const refused = async (response: Response | Promise<Response>) => {
  const answered = await response;
  return [answered.status, ((await answered.json()) as { error: string }).error];
};

const path = (route: keyof typeof API_ROUTES, params: Record<string, string> = {}) =>
  Object.entries(params).reduce<string>(
    (built, [name, value]) => built.replace(`:${name}`, value),
    API_ROUTES[route].path,
  );

const page = (as: 'priya' | 'robin') => ok<ApiResponse<'myLandlord'>>(call(as, 'GET', path('myLandlord')));
const act = (login: 'priya' | 'robin', route: keyof typeof API_ROUTES, issueId: string) =>
  call(login, 'POST', path(route, { issueId }), {});

/** What the tenant reported at their home, as the lead's tool keeps it. */
const keep = (
  tenantPartyId: string,
  propertyId: string,
  kind: 'sorted' | 'wish',
  title: string,
  jobId: string | null = null,
) =>
  scoped((scope) =>
    recordHomeIssue(scope, { tenantPartyId, propertyId, kind, title, jobId, by: BY, now: clock }),
  );

const events = (type: string, subjectId: string) =>
  t.admin<{ id: string }>('select id from events where type = $1 and subject_id = $2', [type, subjectId]);
const queued = (type: string, key: string) =>
  t.admin<{ id: string }>(`select id from queue.jobs where type = $1 and payload->>'issueId' = $2`, [
    type,
    key,
  ]);
const statusOf = async (issueId: string) =>
  (
    await scoped((scope) =>
      scope.tx
        .select({ status: schema.homeIssues.status })
        .from(schema.homeIssues)
        .where(and(eq(schema.homeIssues.businessId, scope.businessId), eq(schema.homeIssues.id, issueId))),
    )
  )[0]?.status;
const textsTo = (phone: string) =>
  providers.messaging.sent.filter((message) => message.to === phone).map((message) => message.body);

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
  const handyman = business.parties.contractor;
  await scoped(async (scope) => {
    for (const [login, partyId] of Object.entries({ ben: business.parties.operator, handyman }))
      await linkLogin(scope, { partyId, provider: 'clerk', subject: `user_${login}`, by: BY });
    await setContractorProfile(
      scope,
      { partyId: handyman, skills: [], base: TEST_CENTRE, radiusMiles: 20, by: BY },
      NOW,
    );
    await vetHandyman(scope, { partyId: handyman, approved: true, insuredUntil: '2028-12-31', by: BY }, NOW);
    for (const dayOfWeek of [1, 2, 3, 4, 5])
      await setStandingDay(
        scope,
        { partyId: handyman, dayOfWeek, startTime: '08:00', endTime: '18:00', isActive: true, by: BY },
        NOW,
      );
    const hers = await addLandlord(scope, {
      ...writing,
      name: 'Priya Example',
      phone: '+447700900980',
      kind: 'landlord',
    });
    priya.landlordId = hers.landlordId;
    await linkLogin(scope, { partyId: hers.partyId, provider: 'clerk', subject: 'user_priya', by: BY });
    priya.elm = (
      await addHome(scope, {
        ...writing,
        landlordId: hers.landlordId,
        address: '14 Test Road, Beeston, NG9 2AB',
        tenants: [{ name: 'Maya Example', phone: priya.mayaPhone }],
      })
    ).propertyId;
    const theirs = await addLandlord(scope, {
      ...writing,
      name: 'Robin Example',
      phone: '+447700900982',
      kind: 'landlord',
    });
    robin.landlordId = theirs.landlordId;
    await linkLogin(scope, { partyId: theirs.partyId, provider: 'clerk', subject: 'user_robin', by: BY });
    robin.home = (
      await addHome(scope, {
        ...writing,
        landlordId: theirs.landlordId,
        address: '3 Test Street, Beeston, NG9 2AC',
        tenants: [{ name: 'Tom Example', phone: '+447700900983' }],
      })
    ).propertyId;
    priya.mayaPartyId = (
      await partyForTypedPhone(scope, { ...writing, name: 'Maya Example', phone: priya.mayaPhone })
    ).partyId;
    robin.tomPartyId = (
      await partyForTypedPhone(scope, { ...writing, name: 'Tom Example', phone: '+447700900983' })
    ).partyId;
  });
  await joinedPlan(t.db, business, { landlordId: priya.landlordId, propertyIds: [priya.elm], at: NOW });
  await joinedPlan(t.db, business, { landlordId: robin.landlordId, propertyIds: [robin.home], at: NOW });
  app = createApp({
    photos,
    providers,
    delivery: { providers, publicSiteOrigin: 'https://app.handy.example.invalid' },
    notices: { providers, now: () => clock },
    auth: {
      db: t.db,
      now: () => clock,
      clerkWebhookSigningSecret: null,
      provider: createStubAuthProvider(
        Object.fromEntries(
          LOGINS.map((login) => [
            login,
            { provider: 'clerk', subject: `user_${login}`, expiresAt: new Date('2029-12-31T00:00:00Z') },
          ]),
        ),
      ),
    },
  } as Parameters<typeof createApp>[0]);
}, 300_000);
afterAll(() => t?.close());

describe('an issue the tenant sorted', () => {
  it('is kept once, with its event, and shown on its own landlord’s Home and nobody else’s', async () => {
    const jobId = crypto.randomUUID();
    const first = await keep(priya.mayaPartyId, priya.elm, 'sorted', 'Dripping tap under the sink', null);
    expect(first).toMatchObject({ created: true });
    expect(await events('home_issue.recorded', first!.issueId)).toHaveLength(1);

    const seen = await page('priya');
    expect(seen.sorted.map((issue) => issue.title)).toEqual(['Dripping tap under the sink']);
    expect(seen.sorted[0]).toMatchObject({ tenant: 'Maya Example', reopened: false });
    expect(JSON.stringify(seen)).not.toMatch(/\bAI\b/);
    expect((await page('robin')).sorted).toEqual([]);

    // A tenant who rents no such home records nothing, so no landlord is shown it.
    expect(await keep(robin.tomPartyId, priya.elm, 'sorted', 'Not their home', jobId)).toBeNull();
    expect((await page('priya')).sorted).toHaveLength(1);
  });

  it('is kept once for one job, however often it is said', async () => {
    const job = await addTestJob(t.db, business, {
      customerPartyId: priya.mayaPartyId,
      postcode: 'NG9 2AB',
      skills: ['door_fitting'],
    });
    const a = await keep(priya.mayaPartyId, priya.elm, 'sorted', 'Radiator cold at the top', job);
    const b = await keep(priya.mayaPartyId, priya.elm, 'sorted', 'Radiator cold at the top', job);
    expect(a).toMatchObject({ created: true });
    expect(b).toEqual({ issueId: a!.issueId, created: false });
    expect(await events('home_issue.recorded', a!.issueId)).toHaveLength(1);
  });

  it('reopens as one repair when the fix did not hold, and is not another landlord’s to reopen', async () => {
    const { issueId } = (await keep(priya.mayaPartyId, priya.elm, 'sorted', 'Bedroom door sticks'))!;
    expect(await refused(act('robin', 'myIssueRepair', issueId))).toEqual([404, 'not_found']);
    await ok(act('priya', 'myIssueRepair', issueId));
    expect(await statusOf(issueId)).toBe('reopened');
    expect(await refused(act('priya', 'myIssueRepair', issueId))).toEqual([422, 'wrong_state']);
    expect(await events('home_issue.repair_opened', issueId)).toHaveLength(1);
    expect(await queued('home_issue.price', issueId)).toHaveLength(1);
    const [row] = await scoped((scope) =>
      scope.tx
        .select({ jobId: schema.homeIssues.jobId })
        .from(schema.homeIssues)
        .where(and(eq(schema.homeIssues.businessId, scope.businessId), eq(schema.homeIssues.id, issueId))),
    );
    const repairs = await t.admin<{ id: string }>('select id from jobs where id = $1', [row!.jobId]);
    expect(repairs).toHaveLength(1);
    expect((await page('priya')).sorted.find((issue) => issue.issueId === issueId)).toMatchObject({
      reopened: true,
    });
  });
});

describe('a fix that stopped working, told to the desk', () => {
  it('reopens the sorted issue the tenant named on the chat’s own job, and opens no second repair', async () => {
    const stuck = (await keep(robin.tomPartyId, robin.home, 'sorted', 'Flush that stuck'))!.issueId;
    const dripping = (await keep(robin.tomPartyId, robin.home, 'sorted', 'Shower head drips'))!.issueId;
    const chat = await addTestJob(t.db, business, {
      customerPartyId: robin.tomPartyId,
      postcode: 'NG9 2AB',
      skills: ['door_fitting'],
    });
    const jobsBefore = await t.admin<{ id: string }>('select id from jobs');
    const reopen = (issueId: string) =>
      scoped((scope) =>
        reopenSortedIssue(scope, {
          issueId,
          tenantPartyId: robin.tomPartyId,
          propertyId: robin.home,
          jobId: chat,
          by: BY,
        }),
      );
    // A fix that worked in this same chat is kept on its job beside the reopened one.
    await keep(robin.tomPartyId, robin.home, 'sorted', 'Window latch loose', chat);
    expect(await reopen(stuck)).toEqual({ issueId: stuck });
    // The one they named reopens; the other is still counted as sorted.
    expect(await statusOf(stuck)).toBe('reopened');
    expect(await statusOf(dripping)).toBe('sorted');
    const home = (await page('robin')).sorted;
    expect(home.find((issue) => issue.issueId === stuck)).toMatchObject({ reopened: true });
    expect(home.find((issue) => issue.issueId === dripping)).toMatchObject({ reopened: false });
    // The event is the one record of which job carries the reopened issue: the chat's own.
    expect(
      (
        await t.admin<{ job: string }>(
          "select payload->>'jobId' as job from events where type = 'home_issue.repair_opened' and subject_id = $1",
          [stuck],
        )
      ).map((row) => row.job),
    ).toEqual([chat]);
    // No second job and no pricing job of its own: the tenant repair flow prices the chat's job.
    expect(await t.admin<{ id: string }>('select id from jobs')).toHaveLength(jobsBefore.length);
    expect(await queued('home_issue.price', stuck)).toEqual([]);
    // Said again, or for an issue that is not sorted, it reopens nothing more.
    expect(await reopen(stuck)).toBeNull();
    expect(await events('home_issue.repair_opened', stuck)).toHaveLength(1);
  });

  it('reopens nothing for an issue at another home or another tenant', async () => {
    const { issueId } = (await keep(robin.tomPartyId, robin.home, 'sorted', 'Cupboard door sags'))!;
    const chat = await addTestJob(t.db, business, {
      customerPartyId: priya.mayaPartyId,
      postcode: 'NG9 2AB',
      skills: ['door_fitting'],
    });
    const wrong = await scoped((scope) =>
      reopenSortedIssue(scope, {
        issueId,
        tenantPartyId: priya.mayaPartyId,
        propertyId: priya.elm,
        jobId: chat,
        by: BY,
      }),
    );
    expect(wrong).toBeNull();
    expect(await statusOf(issueId)).toBe('sorted');
  });
});

describe('a wish on a home', () => {
  it('never reaches, or is acted on by, another home’s landlord', async () => {
    const { issueId } = (await keep(priya.mayaPartyId, priya.elm, 'wish', 'Re-grout the bathroom'))!;
    expect((await page('robin')).wishes).toEqual([]);
    for (const route of ['myWishNextVisit', 'myIssueRepair', 'myWishDismiss'] as const)
      expect(await refused(act('robin', route, issueId))).toEqual([404, 'not_found']);
    expect(await statusOf(issueId)).toBe('wished');
    expect((await page('priya')).wishes.find((wish) => wish.issueId === issueId)).toMatchObject({
      state: 'wished',
      tenant: 'Maya Example',
    });
  });

  it('is refused Next visit when the home has no visit planned', async () => {
    const { issueId } = (await keep(robin.tomPartyId, robin.home, 'wish', 'Fit a shelf'))!;
    expect(await refused(act('robin', 'myWishNextVisit', issueId))).toEqual([422, 'no_visit']);
    expect(await statusOf(issueId)).toBe('wished');
  });

  it('is priced once, as a repair for the landlord, when they ask for a price', async () => {
    const { issueId } = (await keep(robin.tomPartyId, robin.home, 'wish', 'Replace the bath seal'))!;
    await ok(act('robin', 'myIssueRepair', issueId));
    await refused(act('robin', 'myIssueRepair', issueId));
    expect(await statusOf(issueId)).toBe('priced');
    expect(await queued('home_issue.price', issueId)).toHaveLength(1);
    expect(await refused(act('robin', 'myWishNextVisit', issueId))).toEqual([422, 'wrong_state']);
    expect((await page('robin')).wishes.find((wish) => wish.issueId === issueId)).toMatchObject({
      state: 'priced',
    });
  });
});

describe('a wish on the next visit', () => {
  it('is refused when the visit’s hour is full, then done, told to the tenant, and returned when undone', async () => {
    clock = NOW;
    await scoped((scope) => planHomeVisits(scope, BY, clock));
    const wishes: string[] = [];
    for (const title of ['Hang a curtain pole', 'Fit a door stop', 'Seal a window frame', 'Tighten a hinge'])
      wishes.push((await keep(priya.mayaPartyId, priya.elm, 'wish', title))!.issueId);

    for (const issueId of wishes.slice(0, 3)) await ok(act('priya', 'myWishNextVisit', issueId));
    expect(await refused(act('priya', 'myWishNextVisit', wishes[3]!))).toEqual([422, 'hour_full']);
    expect(await statusOf(wishes[3]!)).toBe('wished');
    expect(await statusOf(wishes[0]!)).toBe('next_visit');
    expect(await queued('home_issue.tenant_notice', wishes[0]!)).toHaveLength(1);

    // The tenant hears the wish is booked, once, in the fixed words.
    const deps = { providers, now: () => clock };
    expect(await sendHomeWishNotice(t.db, business, { issueId: wishes[0]!, what: 'planned' }, deps)).toBe(
      'sent',
    );
    await sendHomeWishNotice(t.db, business, { issueId: wishes[0]!, what: 'planned' }, deps);
    const planned = textsTo(priya.mayaPhone).filter((body) => body.includes('Hang a curtain pole'));
    expect(planned).toHaveLength(1);
    expect(planned[0]).not.toMatch(/\bAI\b/);
    // No text speaks of "done" for a wish that is only booked.
    expect(await sendHomeWishNotice(t.db, business, { issueId: wishes[0]!, what: 'done' }, deps)).toBe(
      'skipped',
    );

    const open = (
      await ok<ApiResponse<'deskLandlord'>>(
        call('ben', 'GET', path('deskLandlord', { landlordId: priya.landlordId })),
      )
    ).homes[0]!.visits.open!;
    const day = '2026-11-05';
    await ok(call('ben', 'POST', path('deskBookVisit', { visitId: open.visitId }), { day, slot: 'am' }));
    await sendHomeVisitNotices(t.db, business, { providers, now: () => new Date('2026-11-02T10:00:00Z') });
    clock = new Date(`${day}T09:00:00Z`);
    const visitId = open.visitId;
    await ok(call('handyman', 'POST', path('handymanVisitStart', { visitId })));

    const view = await ok<ApiResponse<'handymanVisit'>>(
      call('handyman', 'GET', path('handymanVisit', { visitId })),
    );
    expect(view.wishes.map((wish) => wish.title).sort()).toEqual([
      'Fit a door stop',
      'Hang a curtain pole',
      'Seal a window frame',
    ]);

    // The handyman does one inside the hour: it is settled and the tenant is told it is done.
    await ok(call('handyman', 'POST', path('handymanVisitWishDone', { visitId, issueId: wishes[0]! })));
    expect(await statusOf(wishes[0]!)).toBe('done');
    expect(await events('home_issue.done', wishes[0]!)).toHaveLength(1);
    expect(await queued('home_issue.tenant_notice', wishes[0]!)).toHaveLength(2);
    await sendHomeWishNotice(
      t.db,
      business,
      { issueId: wishes[0]!, what: 'done' },
      { providers, now: () => clock },
    );
    expect(textsTo(priya.mayaPhone).filter((body) => body.includes('Hang a curtain pole'))).toHaveLength(2);

    // Finishing the visit with two wishes undone puts them back on the home's list.
    const checks = (
      await ok<ApiResponse<'handymanVisit'>>(call('handyman', 'GET', path('handymanVisit', { visitId })))
    ).checks;
    let shot = 0;
    for (const check of checks) {
      let photoId: string | null = null;
      if (check.kind === 'room') {
        const bytes = Uint8Array.from(Buffer.from(`a photo ${shot++}`));
        const granted = await ok<ApiResponse<'handymanVisitPhoto'>>(
          call('handyman', 'POST', path('handymanVisitPhoto', { visitId }), {
            contentType: 'image/jpeg',
            byteLength: bytes.byteLength,
            sha256: createHash('sha256').update(bytes).digest('hex'),
          }),
        );
        if ('uploadUrl' in granted) {
          await app.request(granted.uploadUrl, { method: 'PUT', headers: granted.headers, body: bytes });
          await ok(
            call(
              'handyman',
              'POST',
              path('handymanVisitPhotoStored', { visitId, documentId: granted.documentId }),
            ),
          );
        }
        photoId = granted.documentId;
      }
      const answer: SaveVisitCheckRequest = {
        state: 'good',
        note: 'Seen',
        fixMinutes: 0,
        photoId,
        beforeId: null,
        afterId: null,
      };
      await ok(
        call('handyman', 'POST', path('handymanVisitCheck', { visitId, checkId: check.checkId }), answer),
      );
    }
    await ok(call('handyman', 'POST', path('handymanVisitFinish', { visitId }), {}));
    expect(await statusOf(wishes[1]!)).toBe('wished');
    expect(await statusOf(wishes[2]!)).toBe('wished');
    expect(await statusOf(wishes[0]!)).toBe('done');
    const afterwards = (await page('priya')).wishes.map((wish) => wish.title);
    expect(afterwards).toEqual(expect.arrayContaining(['Fit a door stop', 'Seal a window frame']));
    expect(afterwards).not.toContain('Hang a curtain pole');
  });
});

describe('a tenant who has been erased', () => {
  it('leaves no words of theirs on the landlord’s page', async () => {
    const { issueId } = (await keep(robin.tomPartyId, robin.home, 'wish', 'Words from Tom'))!;
    expect(
      await eraseParty(
        t.db,
        business,
        { partyId: robin.tomPartyId, verifiedBy: 'call_back', by: BY, now: clock },
        { files: photos },
      ),
    ).toMatchObject({ outcome: 'erased' });
    const wishes = (await page('robin')).wishes.map((wish) => wish.title);
    expect(wishes).not.toContain('Words from Tom');
    expect(await events('home_issue.redacted', issueId)).toHaveLength(1);
  });
});
