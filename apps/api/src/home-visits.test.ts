/**
 * Home visits through the desk's routes, the landlord's link, the handyman's app and the report's
 * link. The intent is change 4 of the approved landlord plan (home visits): "a visit is a job in the
 * handyman's app with a room-by-room checklist, and at £30 up to an hour of small fixes. The landlord
 * gets a report with photos", checked by "at least 24 hours' written notice to the tenant; no finish
 * with a room or alarm missed; before and after photos for each fix; the first visit is offered at
 * joining and later ones are planned by themselves". An embedded Postgres, a stub login and fake
 * providers; every person and address here is invented, on Ofcom's drama numbers.
 *
 * A second intent covers where a booked visit shows besides its own list: "home visits appear in the
 * handyman's Today tab, running-late messages, and Ben's brief and calendar labels".
 */
import { createHash } from 'node:crypto';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { HOME_VISIT_WALK } from '@handy-os/domain';
import { eraseParty } from '@handy-os/compliance';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  LANDLORD_SESSION_API_PATH,
  systemActor,
  VISIT_REPORT_API_PATH,
  type ApiResponse,
  type QueueJobPayload,
  type SaveVisitCheckRequest,
  type VisitReportView,
} from '@handy-os/contracts';
import { readClockActions } from '@handy-os/desk';
import { withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { memoryObjectStore, setMoneySetting } from '@handy-os/money';
import { joinedPlan } from '@handy-os/money/testing';
import {
  attachRoomVideo,
  recordRoomDraft,
  setUpkeepScoreEnabled,
  sendHomeVisitLateNotice,
  setContractorProfile,
  vetHandyman,
} from '@handy-os/orchestration';
import { TEST_CENTRE } from '@handy-os/orchestration/testing';
import {
  bookDueHomeVisits,
  HomeVisitNotFoundError,
  planHomeVisits,
  sendHomeVisitNotices,
  sendHomeVisitReport,
  setStandingDay,
  setTypedDay,
} from '@handy-os/scheduling';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';

/** Monday 26 October 2026, 10:00 in the UK (GMT). The first day a visit can be given is the 28th. */
const NOW = new Date('2026-10-26T10:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
const APP_ORIGIN = 'https://app.handy-os.example.invalid';

let t: Awaited<ReturnType<typeof createTestDatabase>>;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;
let providers: FakeProviders;
let clock = NOW;
const photos = memoryObjectStore();
const LOGINS = ['ben', 'handyman'] as const;
type Login = (typeof LOGINS)[number];

let built: ReturnType<typeof createApp>;
const handyman = () => seeded.first.parties.contractor;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  providers = createFakeProviders();
  const by = systemActor('home-visits-test');
  await withBusiness(t.db, seeded.first, async (scope) => {
    const logins = { ben: seeded.first.parties.operator, handyman: handyman() };
    for (const [login, partyId] of Object.entries(logins))
      await linkLogin(scope, { partyId, provider: 'clerk', subject: `user_${login}`, by });
    await setContractorProfile(
      scope,
      { partyId: handyman(), skills: [], base: TEST_CENTRE, radiusMiles: 20, by },
      NOW,
    );
    await vetHandyman(scope, { partyId: handyman(), approved: true, insuredUntil: '2028-12-31', by }, NOW);
  });
  await keepWeek(NOW);
  built = createApp({
    photos,
    providers,
    delivery: { providers, publicSiteOrigin: APP_ORIGIN },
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
  });
});
afterAll(() => t.close());

/** The handyman's standing week, weekdays 08:00 to 18:00, as he vouched for it at `now`. */
const keepWeek = (now: Date) =>
  withBusiness(t.db, seeded.first, async (scope) => {
    const by = systemActor('home-visits-test');
    for (const dayOfWeek of [1, 2, 3, 4, 5])
      await setStandingDay(
        scope,
        { partyId: handyman(), dayOfWeek, startTime: '08:00', endTime: '18:00', isActive: true, by },
        now,
      );
  });

const call = (as: Login, method: 'GET' | 'POST', path: string, body?: unknown) =>
  built.request(`${ORIGIN}${path}`, {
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

const refused = async (response: Response | Promise<Response>) => {
  const answered = await response;
  return [answered.status, ((await answered.json()) as { error: string }).error];
};

const path = (route: keyof typeof API_ROUTES, params: Record<string, string> = {}) =>
  Object.entries(params).reduce<string>(
    (built, [name, value]) => built.replace(`:${name}`, value),
    API_ROUTES[route].path,
  );

let serial = 300;
const mobile = () => `07700 900${serial++}`;
const e164 = (typed: string) => `+44${typed.replace(/\s/g, '').slice(1)}`;

/**
 * A landlord with one tenanted home, and an empty one where asked for, added by Ben and paid for on the
 * landlord plan.
 */
async function aLetHome(line: string, { alsoEmpty = false } = {}) {
  const landlordPhone = mobile();
  const tenantPhone = mobile();
  const { landlordId } = await ok<{ landlordId: string }>(
    call('ben', 'POST', path('deskAddLandlord'), {
      name: 'Robin Example',
      mobile: landlordPhone,
      kind: 'landlord',
    }),
  );
  const { propertyId } = await ok<{ propertyId: string }>(
    call('ben', 'POST', path('deskAddHome', { landlordId }), {
      address: `${line} Test Road, Beeston, NG9 2AB`,
      ownerName: null,
      tenants: [{ name: 'Sam Example', mobile: tenantPhone }],
    }),
  );
  const propertyIds = [propertyId];
  if (alsoEmpty)
    propertyIds.push(
      (
        await ok<{ propertyId: string }>(
          call('ben', 'POST', path('deskAddHome', { landlordId }), {
            address: `${line}b Test Road, Beeston, NG9 2AB`,
            ownerName: null,
            tenants: [],
          }),
        )
      ).propertyId,
    );
  await joinedPlan(t.db, seeded.first, { landlordId, propertyIds, at: clock });
  await withBusiness(t.db, seeded.first, (scope) =>
    planHomeVisits(scope, systemActor('home-visits-test'), clock),
  );
  return { landlordId, landlordPhone: e164(landlordPhone), tenantPhone: e164(tenantPhone) };
}

const homeOf = async (landlordId: string) =>
  (await ok<ApiResponse<'deskLandlord'>>(call('ben', 'GET', path('deskLandlord', { landlordId })))).homes[0]!;

const textsTo = (phone: string) =>
  providers.messaging.sent.filter((message) => message.to === phone).map((message) => message.body);

const homeRecordOf = async (propertyId: string) =>
  ok<ApiResponse<'deskHomeRecord'>>(call('ben', 'GET', path('deskHomeRecord', { propertyId })));
const notices = () => sendHomeVisitNotices(t.db, seeded.first, { providers, now: () => clock });

const visit = (visitId: string) =>
  ok<ApiResponse<'handymanVisit'>>(call('handyman', 'GET', path('handymanVisit', { visitId })));

const post = (route: keyof typeof API_ROUTES, params: Record<string, string>, body?: unknown) =>
  call('handyman', 'POST', path(route, params), body);

let shot = 0;
/** One photo of the visit, up through the three steps the app takes. */
async function photo(visitId: string): Promise<string> {
  const bytes = Uint8Array.from(Buffer.from(`a photo ${shot++}`));
  const granted = await ok<ApiResponse<'handymanVisitPhoto'>>(
    post(
      'handymanVisitPhoto',
      { visitId },
      {
        contentType: 'image/jpeg',
        byteLength: bytes.byteLength,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      },
    ),
  );
  if (!('uploadUrl' in granted)) return granted.documentId;
  const put = await built.request(granted.uploadUrl, {
    method: 'PUT',
    headers: granted.headers,
    body: bytes,
  });
  expect(put.status).toBeLessThan(300);
  await ok(post('handymanVisitPhotoStored', { visitId, documentId: granted.documentId }));
  return granted.documentId;
}

let clipNo = 0;
/** A clip up through the three steps the app takes: asked for, put, and put on the room. */
async function clip(visitId: string, checkId: string, contentType = 'video/mp4'): Promise<string> {
  const bytes = Uint8Array.from(Buffer.from(`a clip ${clipNo++}`));
  const granted = await ok<ApiResponse<'handymanVisitVideo'>>(
    post(
      'handymanVisitVideo',
      { visitId },
      {
        contentType,
        byteLength: bytes.byteLength,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      },
    ),
  );
  if (!('uploadUrl' in granted)) throw new Error('a new clip is not stored yet');
  const put = await built.request(granted.uploadUrl, {
    method: 'PUT',
    headers: granted.headers,
    body: bytes,
  });
  expect(put.status).toBeLessThan(300);
  await ok(post('handymanVisitVideoStored', { visitId, documentId: granted.documentId }));
  await ok(post('handymanVisitCheckVideo', { visitId, checkId }, { videoId: granted.documentId }));
  return granted.documentId;
}

const blank: SaveVisitCheckRequest = {
  state: 'good',
  note: '',
  fixMinutes: 0,
  photoId: null,
  beforeId: null,
  afterId: null,
};

const save = (visitId: string, checkId: string, answer: Partial<SaveVisitCheckRequest>) =>
  post('handymanVisitCheck', { visitId, checkId }, { ...blank, ...answer });

const missingNames = (view: ApiResponse<'handymanVisit'>) =>
  Object.fromEntries(view.missing.map((line) => [line.name, line.needs]));

describe('a home’s visits', () => {
  it('offers the first visit at joining, and the landlord picks its day from their link', async () => {
    clock = NOW;
    const home = await aLetHome('11');
    const open = (await homeOf(home.landlordId)).visits.open!;
    expect(open).toMatchObject({ status: 'planned', first: true, dueOn: '2026-10-26' });
    expect(open.options[0]).toEqual({ day: '2026-10-28', slot: 'am' });

    const link = await ok<{ url: string }>(
      call('ben', 'POST', path('deskLandlordLink', { landlordId: home.landlordId }), { send: false }),
    );
    const session = await built.request(`${ORIGIN}${LANDLORD_SESSION_API_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: link.url.split('/').at(-1) }),
    });
    const cookie = session.headers.get('set-cookie')!.split(';')[0]!;
    const book = (body: unknown) =>
      built.request(`${ORIGIN}${path('myBookVisit')}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify(body),
      });
    // Tomorrow leaves no time for the tenant's notice.
    expect(await refused(book({ visitId: open.visitId, day: '2026-10-27', slot: 'am' }))).toEqual([
      422,
      'day_taken',
    ]);
    await ok(book({ visitId: open.visitId, day: '2026-10-28', slot: 'am' }));
    const theirPage = await ok<ApiResponse<'myLandlord'>>(
      built.request(`${ORIGIN}${path('myLandlord')}`, { headers: { cookie } }),
    );
    expect(theirPage.visits[0]!.open).toMatchObject({ status: 'booked', day: '2026-10-28', slot: 'am' });

    // Another landlord's visit is not theirs to book.
    const other = await aLetHome('12');
    const theirs = (await homeOf(other.landlordId)).visits.open!;
    expect(await refused(book({ visitId: theirs.visitId, day: '2026-10-29', slot: 'am' }))).toEqual([
      404,
      'not_found',
    ]);
  });

  it('starts only on the day, and only once the tenant has had a day’s written notice', async () => {
    clock = NOW;
    const home = await aLetHome('21');
    const { visitId } = (await homeOf(home.landlordId)).visits.open!;
    await ok(call('ben', 'POST', path('deskBookVisit', { visitId }), { day: '2026-10-29', slot: 'am' }));
    expect((await homeOf(home.landlordId)).visits.open).toMatchObject({ tenantsTold: false });
    expect(await refused(post('handymanVisitStart', { visitId }))).toEqual([422, 'not_the_day']);

    // The notice leaves at 10:00 the day before, under 24 hours ahead of an 08:00 start.
    clock = new Date('2026-10-28T10:00:00Z');
    await notices();
    expect(textsTo(home.tenantPhone).at(-1)).toContain('Thursday 29 October');
    clock = new Date('2026-10-29T08:30:00Z');
    expect(await refused(post('handymanVisitStart', { visitId }))).toEqual([422, 'tenant_not_told']);

    // Moved to the next week, the tenant is told the old day is off and given the new one in time.
    await ok(call('ben', 'POST', path('deskBookVisit', { visitId }), { day: '2026-11-05', slot: 'am' }));
    await notices();
    expect(textsTo(home.tenantPhone).at(-1)).toContain('Thursday 5 November');
    expect(textsTo(home.landlordPhone).at(-1)).toContain('Thursday 5 November');
    expect((await homeOf(home.landlordId)).visits.open).toMatchObject({ tenantsTold: true });
    clock = new Date('2026-11-05T08:30:00Z');
    await ok(post('handymanVisitStart', { visitId }));
    expect((await visit(visitId)).checks.map((check) => check.name)).toEqual([
      'Kitchen',
      'Bathroom',
      'Living room',
      'Bedroom',
      'Hall and stairs',
      'Outside',
      // The first visit adds a walk that films where the stopcock, meters, fuse box and boiler are.
      HOME_VISIT_WALK,
      'Smoke alarms',
      'Carbon monoxide alarm',
      'Signs of damp',
    ]);
  });

  it('lists a line for each let room Ben says there are, and tells him how many the handyman found (HAO-1043 part 2)', async () => {
    clock = NOW;
    const home = await aLetHome('95');
    const { visitId } = (await homeOf(home.landlordId)).visits.open!;
    const [row] = await t.admin<{ property_id: string }>(
      'select property_id from home_visits where id = $1',
      [visitId],
    );
    const propertyId = row!.property_id;
    await ok(call('ben', 'POST', path('deskHomeLetRooms', { propertyId }), { letRooms: 3 }));
    expect(
      (await call('ben', 'POST', path('deskHomeLetRooms', { propertyId }), { letRooms: 1 })).status,
    ).toBe(400);
    await ok(call('ben', 'POST', path('deskBookVisit', { visitId }), { day: '2026-10-30', slot: 'pm' }));
    await notices();
    clock = new Date('2026-10-30T13:00:00Z');
    await ok(post('handymanVisitStart', { visitId }));
    const started = await visit(visitId);
    expect(started.checks.map((check) => check.name).slice(0, 6)).toEqual([
      'Kitchen',
      'Bathroom',
      'Living room',
      'Let room 1',
      'Let room 2',
      'Let room 3',
    ]);
    // He finds only two rooms let on their own.
    for (const check of started.checks) {
      const gone = check.name === 'Let room 3';
      await ok(
        save(visitId, check.checkId, {
          state: gone ? 'not_here' : 'good',
          note: 'Seen',
          photoId: check.kind === 'room' && !gone ? await photo(visitId) : null,
        }),
      );
    }
    await ok(post('handymanVisitFinish', { visitId }));
    expect(await homeRecordOf(propertyId)).toMatchObject({ letRooms: 3, letRoomsSeen: 2 });
  });

  it('keeps a booked visit’s half day: the diary cannot be shut over it, and handing it back frees it', async () => {
    clock = NOW;
    const home = await aLetHome('31');
    const { visitId } = (await homeOf(home.landlordId)).visits.open!;
    await ok(call('ben', 'POST', path('deskBookVisit', { visitId }), { day: '2026-11-10', slot: 'pm' }));
    const work = await ok<ApiResponse<'handymanWork'>>(call('handyman', 'GET', path('handymanWork')));
    expect(work.visits).toContainEqual({
      visitId,
      address: '31 Test Road, Beeston, NG9 2AB',
      day: '2026-11-10',
      slot: 'pm',
      finished: false,
      payPence: 6000,
      owedPence: 0,
      paidPence: 0,
    });
    const shut = await call('handyman', 'POST', path('setHandymanAvailability', { partyId: handyman() }), {
      days: [{ day: '2026-11-10', isAvailable: false }],
    });
    expect(await refused(shut)).toEqual([422, 'home_visit']);

    await ok(post('handymanVisitCannotMake', { visitId }));
    expect((await homeOf(home.landlordId)).visits.open).toMatchObject({ status: 'planned', day: null });
  });

  it('will not finish with anything missed, wants a photo before and after each fix, and reports to the landlord', async () => {
    clock = NOW;
    const home = await aLetHome('41');
    const { visitId } = (await homeOf(home.landlordId)).visits.open!;
    await ok(call('ben', 'POST', path('deskBookVisit', { visitId }), { day: '2026-10-28', slot: 'pm' }));
    await notices();
    clock = new Date('2026-10-28T13:00:00Z');
    await ok(post('handymanVisitStart', { visitId }));
    const started = await visit(visitId);
    const at = (name: string) => started.checks.find((check) => check.name === name)!.checkId;

    for (const name of ['Living room', 'Bedroom', 'Hall and stairs'])
      await ok(save(visitId, at(name), { photoId: await photo(visitId) }));
    await ok(save(visitId, at('Outside'), { state: 'not_here' }));
    await ok(save(visitId, at('Smoke alarms'), {}));
    await ok(save(visitId, at('Carbon monoxide alarm'), {}));
    // Smoke alarms and damp are always there to be checked.
    expect(await refused(save(visitId, at('Signs of damp'), { state: 'not_here' }))).toEqual([
      422,
      'not_finished',
    ]);
    const before = await photo(visitId);
    await ok(
      save(visitId, at('Bathroom'), {
        state: 'fixed',
        note: 'Worn seal round the bath replaced',
        fixMinutes: 45,
        beforeId: before,
      }),
    );
    // The visit includes an hour of small fixes in all.
    expect(
      await refused(save(visitId, at('Kitchen'), { state: 'fixed', note: 'Hinge', fixMinutes: 20 })),
    ).toEqual([422, 'too_much_fixing']);

    expect(missingNames(await visit(visitId))).toEqual({
      Kitchen: ['answer'],
      [HOME_VISIT_WALK]: ['answer'],
      Bathroom: ['after_photo'],
      'Signs of damp': ['answer'],
    });
    expect(await refused(post('handymanVisitFinish', { visitId }))).toEqual([422, 'not_finished']);

    await ok(
      save(visitId, at('Bathroom'), {
        state: 'fixed',
        note: 'Worn seal round the bath replaced',
        fixMinutes: 45,
        beforeId: before,
        afterId: await photo(visitId),
      }),
    );
    await ok(
      save(visitId, at('Kitchen'), {
        state: 'needs_work',
        note: 'Back door does not lock',
        photoId: await photo(visitId),
      }),
    );
    await ok(save(visitId, at('Signs of damp'), {}));
    await ok(save(visitId, at(HOME_VISIT_WALK), { state: 'not_here' }));
    await ok(post('handymanVisitFinish', { visitId }));

    const after = await homeOf(home.landlordId);
    expect(after.visits.open).toMatchObject({ status: 'planned', first: false, dueOn: '2027-04-28' });
    expect(after.visits.done[0]).toMatchObject({
      visitId,
      reportSentAt: null,
      findings: [{ name: 'Kitchen', note: 'Back door does not lock', jobId: null }],
    });

    await sendHomeVisitReport(
      t.db,
      seeded.first,
      { visitId, attempt: 1 },
      { providers, now: () => clock, publicSiteOrigin: APP_ORIGIN },
    );
    const token = /\/visit-report\/([A-Za-z0-9_-]{44})/.exec(textsTo(home.landlordPhone).at(-1)!)![1]!;
    const report = await ok<VisitReportView>(built.request(`${ORIGIN}${VISIT_REPORT_API_PATH}/${token}`));
    expect(report).toMatchObject({
      address: '41 Test Road, Beeston, NG9 2AB',
      visitedOn: '2026-10-28',
      nextVisitDue: '2027-04-28',
    });
    const bathroom = report.checks.find((check) => check.name === 'Bathroom')!;
    expect(bathroom).toMatchObject({ state: 'fixed', note: 'Worn seal round the bath replaced' });
    expect(bathroom.photos.map((each) => each.of)).toEqual(['before', 'after']);
    expect((await built.request(bathroom.photos[0]!.url)).status).toBe(200);

    // A new link from Ben's page replaces the texted one.
    await ok(call('ben', 'POST', path('deskVisitReportLink', { visitId })));
    expect((await built.request(`${ORIGIN}${VISIT_REPORT_API_PATH}/${token}`)).status).toBe(404);

    // The next visit is given its day by itself as it falls due: not months ahead, then the day it is due.
    const early = new Date('2027-03-01T10:00:00Z');
    await withBusiness(t.db, seeded.first, (scope) => bookDueHomeVisits(scope, early));
    clock = early;
    expect((await homeOf(home.landlordId)).visits.open).toMatchObject({ status: 'planned' });
    // By then the handyman has vouched for his week again: an old week offers nobody a day.
    clock = new Date('2027-04-08T09:00:00Z');
    await keepWeek(clock);
    await withBusiness(t.db, seeded.first, (scope) => bookDueHomeVisits(scope, clock));
    expect((await homeOf(home.landlordId)).visits.open).toMatchObject({
      status: 'booked',
      day: '2027-04-28',
      slot: 'am',
    });
    // That booking is the home-visit clock's own, so the decision reader names it from its event.
    const clockActions = await withBusiness(t.db, seeded.first, (scope) =>
      readClockActions(scope, { from: new Date(0), to: new Date('2100-01-01T00:00:00Z') }),
    );
    expect(
      clockActions
        .filter((action) => action.type === 'home_visit.booked')
        .map((action) => [action.skill, action.reason]),
    ).toEqual([['landlord', 'home_visit_clock']]);
  });
});

/** A first visit on the morning of `day`, finished with every room photographed and all found good. */
async function aFinishedVisit(line: string, day: string, homes?: { alsoEmpty?: boolean; scored?: boolean }) {
  clock = NOW;
  const home = await aLetHome(line, homes);
  const { visitId } = (await homeOf(home.landlordId)).visits.open!;
  await ok(call('ben', 'POST', path('deskBookVisit', { visitId }), { day, slot: 'am' }));
  await notices();
  clock = new Date(`${day}T09:00:00Z`);
  await ok(post('handymanVisitStart', { visitId }));
  const taken: string[] = [];
  for (const check of (await visit(visitId)).checks) {
    const photoId = check.kind === 'room' ? await photo(visitId) : null;
    if (photoId) taken.push(photoId);
    // The first room is filmed twice: both clips go when someone is erased, the replaced one too, and so
    // does Handy's reading of the second.
    if (check.name === 'Kitchen') {
      taken.push(await clip(visitId, check.checkId));
      const second = await clip(visitId, check.checkId);
      taken.push(second);
      await withBusiness(t.db, seeded.first, (scope) =>
        recordRoomDraft(
          scope,
          {
            checkId: check.checkId,
            draft: {
              videoId: second,
              state: 'good',
              note: '',
              said: 'Said: all fine.',
              upkeep: 4,
              items: [],
              places: [],
            },
          },
          systemActor('home-visits-test'),
        ),
      );
    }
    await ok(save(visitId, check.checkId, { note: `Seen by the handyman at ${line}`, photoId }));
  }
  if (homes?.scored) {
    await withBusiness(t.db, seeded.first, (scope) =>
      setUpkeepScoreEnabled(scope, true, systemActor('home-visits-test')),
    );
    await ok(post('handymanVisitUpkeep', { visitId }, { score: 3 }));
  }
  await ok(post('handymanVisitFinish', { visitId }));
  return { ...home, visitId, taken };
}

const storedFiles = async (documentIds: string[]) => {
  const rows = await t.admin<{ storage_key: string }>(
    'select storage_key from documents where id = any($1::uuid[])',
    [documentIds],
  );
  const held = await Promise.all(rows.map((row) => photos.get(row.storage_key)));
  return held.filter((file) => file !== null).length;
};

const notesOn = async (visitId: string) =>
  (
    await t.admin<{ note: string }>('select note from home_visit_checks where visit_id = $1', [visitId])
  ).filter((row) => row.note.includes('Seen by the handyman'));

describe('a booked visit beside the jobs', () => {
  /** A home's first visit, booked by Ben for `day` while the week is vouched for. */
  async function bookedVisit(line: string, day: string, slot: 'am' | 'pm') {
    const home = await aLetHome(line);
    const { visitId } = (await homeOf(home.landlordId)).visits.open!;
    await ok(call('ben', 'POST', path('deskBookVisit', { visitId }), { day, slot }));
    return { ...home, visitId };
  }

  // Home visits show wherever jobs do: a finished job keeps its day on both screens, so a visit does.
  it('stays marked on the handyman’s diary and Ben’s Team tab once it is finished', async () => {
    const done = await aFinishedVisit('84', '2026-11-12');

    const diary = await ok<ApiResponse<'handymanAvailability'>>(
      call('handyman', 'GET', path('handymanAvailability', { partyId: handyman() })),
    );
    expect(diary.homeVisits!.filter((each) => each.day === '2026-11-12')).toMatchObject([
      { visitId: done.visitId, minutes: 120 },
    ]);
    const team = await ok<ApiResponse<'deskTeamList'>>(call('ben', 'GET', path('deskTeamList')));
    expect(team.handymen.find((each) => each.partyId === handyman())?.doing).toBe('booked_today');
  });

  it('is on the handyman’s Today tab and calendar, in Ben’s brief, and in what running late tells', async () => {
    clock = new Date('2027-01-04T10:00:00Z');
    await keepWeek(clock);
    // A short Monday, 9am to 4pm: three hours' delay leaves no room for the afternoon's visit.
    await withBusiness(t.db, seeded.first, (scope) =>
      setTypedDay(
        scope,
        {
          partyId: handyman(),
          day: '2027-01-11',
          isAvailable: true,
          startTime: '09:00',
          endTime: '16:00',
          by: systemActor('home-visits-test'),
        },
        clock,
      ),
    );
    const morning = await bookedVisit('81', '2027-01-11', 'am');
    const afternoon = await bookedVisit('82', '2027-01-11', 'pm');
    const tomorrow = await bookedVisit('83', '2027-01-12', 'am');
    clock = new Date('2027-01-11T08:30:00Z');

    const day = await ok<ApiResponse<'handymanDay'>>(call('handyman', 'GET', path('handymanDay')));
    expect(day.stops.filter((stop) => stop.visitId)).toMatchObject(
      [morning.visitId, afternoon.visitId].map((visitId) => ({
        jobId: null,
        visitId,
        title: 'Home visit',
        state: 'accepted',
        durationMinutes: 120,
        payPence: 6000,
        booking: 'confirmed',
      })),
    );
    // A follow-up intent: the Today tab counts what a booked visit pays in the day's total against
    // the aim, as it does a job's. Nothing else is booked that day, so the total is the two visits.
    expect(day.stops).toHaveLength(2);
    expect(day.totalPayPence).toBe(12_000);

    const diary = await ok<ApiResponse<'handymanAvailability'>>(
      call('handyman', 'GET', path('handymanAvailability', { partyId: handyman() })),
    );
    expect(diary.homeVisits!.filter((each) => each.day === '2027-01-11')).toMatchObject([
      { visitId: morning.visitId, landlordId: morning.landlordId, startTime: '09:00', minutes: 120 },
      { visitId: afternoon.visitId, landlordId: afternoon.landlordId, startTime: '13:00', minutes: 120 },
    ]);

    const brief = await ok<ApiResponse<'deskBrief'>>(call('ben', 'GET', path('deskBrief')));
    expect(brief.today.homeVisits).toBe(2);
    expect(brief.lines.join(' ')).toContain('2 home visits are booked today.');

    const late = (visitId: string) => post('handymanVisitRunningLate', { visitId }, { minutes: 180 });
    expect(await refused(late(tomorrow.visitId))).toEqual([422, 'not_the_day']);
    expect(await ok(late(morning.visitId))).toEqual({ told: 1, toMove: 1 });

    const queued = await t.admin<{ payload: QueueJobPayload<'home_visit.late_notice'> }>(
      `select payload from queue.jobs where type = 'home_visit.late_notice'`,
    );
    for (const { payload } of queued)
      await sendHomeVisitLateNotice(t.db, seeded.first, payload, { gate: { providers }, now: clock });
    expect(textsTo(morning.tenantPhone)).toContain(
      'Hi Sam, Test is running about 3 hours late today. Your new arrival time for the home check is between 12pm and 4pm. Sorry for the wait.',
    );

    const { items } = await ok<ApiResponse<'deskExceptions'>>(call('ben', 'GET', path('deskExceptions')));
    expect(items.flatMap((item) => (item.kind === 'held' && item.homeVisit ? [item] : []))).toMatchObject([
      {
        reason: 'late_visit',
        homeVisit: {
          visitId: afternoon.visitId,
          landlordId: afternoon.landlordId,
          address: expect.stringContaining('82 Test Road'),
          day: '2027-01-11',
        },
      },
    ]);
  });
});

/** Under the standing erasure rule: a verified request removes what identifies the person. */
describe('erasing someone whose home was visited', () => {
  it.each([
    { who: 'landlord', line: '51', day: '2026-11-16', next: '2026-11-30' },
    { who: 'tenant', line: '61', day: '2026-11-18', next: '2026-12-02' },
  ])(
    'removes the photos and words of a visit when its $who is erased',
    async ({ who, line, day, next: nextDay }) => {
      // Someone else's finished visit, with its clips and photos, is not touched by this erasure.
      const bystander = await aFinishedVisit(`${line}9`, who === 'landlord' ? '2026-11-11' : '2026-11-13');
      const done = await aFinishedVisit(line, day, { alsoEmpty: who === 'landlord', scored: true });
      const dueLater = (await homeOf(done.landlordId)).visits.open!.visitId;
      // Booked ahead: the landlord's second home's first visit, or the visited home's next one.
      let booked = dueLater;
      if (who === 'landlord') {
        const homes = await ok<ApiResponse<'deskLandlord'>>(
          call('ben', 'GET', path('deskLandlord', { landlordId: done.landlordId })),
        );
        booked = homes.homes.map((home) => home.visits.open!.visitId).find((open) => open !== dueLater)!;
      }
      await ok(call('ben', 'POST', path('deskBookVisit', { visitId: booked }), { day: nextDay, slot: 'am' }));
      const link = await ok<{ url: string }>(
        call('ben', 'POST', path('deskVisitReportLink', { visitId: done.visitId })),
      );
      const report = `${ORIGIN}${VISIT_REPORT_API_PATH}/${link.url.split('/').at(-1)}`;
      expect(await storedFiles(done.taken)).toBe(done.taken.length);
      const drafts = () =>
        t.admin<{ draft: unknown }>(
          'select draft from home_visit_checks where visit_id = $1 and draft is not null',
          [done.visitId],
        );
      expect(await drafts()).toHaveLength(1);
      const scores = () =>
        t.admin<{ upkeep_score: number | null }>('select upkeep_score from home_visits where id = $1', [
          done.visitId,
        ]);
      expect(await scores()).toEqual([{ upkeep_score: 3 }]);

      const [person] = await t.admin<{ id: string }>(
        "select party_id as id from party_identifiers where kind = 'phone_e164' and value = $1",
        [who === 'landlord' ? done.landlordPhone : done.tenantPhone],
      );
      expect(
        await eraseParty(
          t.db,
          seeded.first,
          { partyId: person!.id, verifiedBy: 'call_back', by: systemActor('home-visits-test'), now: clock },
          { files: photos },
        ),
      ).toMatchObject({ outcome: 'erased' });

      expect(await storedFiles(done.taken)).toBe(0);
      expect(await storedFiles(bystander.taken)).toBe(bystander.taken.length);
      expect(await drafts()).toEqual([]);
      // The tenant's upkeep score goes with them, and a landlord's visit keeps none of it either.
      expect(await scores()).toEqual([{ upkeep_score: null }]);
      expect(await notesOn(done.visitId)).toEqual([]);
      const statusOf = async (visitId: string) =>
        (await t.admin<{ status: string }>('select status from home_visits where id = $1', [visitId]))[0]!
          .status;
      // The landlord's visits leave the diary and their reports close; a tenant is only somebody else.
      expect([await statusOf(booked), (await built.request(report)).status]).toEqual(
        who === 'landlord' ? ['planned', 404] : ['booked', 200],
      );
      if (who === 'landlord') {
        // Nor is the visit falling due six months on ever given a day.
        const due = new Date('2027-04-26T09:00:00Z');
        await keepWeek(due);
        await withBusiness(t.db, seeded.first, (scope) => bookDueHomeVisits(scope, due));
        expect(await statusOf(dueLater)).toBe('planned');
      }
    },
  );
});

/**
 * A finished home visit records and pays the handyman £60, the visit with its hour of small fixes
 * that the approved landlord plan assumes, through the same ledger and payout as other jobs.
 */
describe('a finished visit’s pay', () => {
  beforeAll(() =>
    withBusiness(t.db, seeded.first, (scope) =>
      setMoneySetting(scope, 'cis.employer_reference', '000/XX00000', systemActor('home-visits-test')),
    ),
  );

  it('is owed once he finishes, approved and paid by Ben, and shown on his statements', async () => {
    const { visitId } = await aFinishedVisit('71', '2026-11-23');
    expect((await visit(visitId)).pay).toMatchObject({
      approvedPayPence: 6000,
      owedPence: 6000,
      paidPence: 0,
      status: 'awaiting_sign_off',
    });
    const listed = async () =>
      (await ok<ApiResponse<'deskPayouts'>>(call('ben', 'GET', path('deskPayouts')))).visits.find(
        (each) => each.visitId === visitId,
      );
    expect(await listed()).toMatchObject({
      address: '71 Test Road, Beeston, NG9 2AB',
      visitedOn: '2026-11-23',
      money: { owedPence: 6000, payoutId: null, blockers: [] },
    });

    const card = async () =>
      (await ok<ApiResponse<'handymanWork'>>(call('handyman', 'GET', path('handymanWork')))).visits!.find(
        (each) => each.visitId === visitId,
      );
    expect(await card()).toMatchObject({ finished: true, owedPence: 6000, paidPence: 0 });

    const transfer = { reference: 'TEST-VISIT-71', paidOn: '2026-11-23', verified: true };
    // Nothing is recorded as paid before Ben has approved it, and the handyman approves nothing.
    expect(
      await refused(
        call('ben', 'POST', path('recordManualVisitPayout', { visitId }), { ...transfer, amountPence: 4800 }),
      ),
    ).toEqual([422, 'money_not_ready']);
    expect((await call('handyman', 'POST', path('signOffVisit', { visitId }), {})).status).toBe(403);

    const teamPay = () =>
      ok<ApiResponse<'deskTeamPay'>>(call('ben', 'GET', path('deskTeamPay', { partyId: handyman() })));
    expect((await teamPay()).toCome).toContainEqual({
      jobId: null,
      homeVisitId: visitId,
      title: 'Home visit, 71 Test Road, Beeston, NG9 2AB',
      amountPence: 6000,
      blockers: [],
    });

    // Registered at the 20% rate: £12 of the £60 goes to HMRC.
    const approved = await ok<ApiResponse<'signOffVisit'>>(
      call('ben', 'POST', path('signOffVisit', { visitId }), {}),
    );
    expect(approved.money).toMatchObject({ status: 'owed', owedPence: 4800, taxDeductionPence: 1200 });
    expect(await card()).toMatchObject({ owedPence: 4800, paidPence: 0 });
    expect(
      await refused(
        call('ben', 'POST', path('recordManualVisitPayout', { visitId }), { ...transfer, amountPence: 6000 }),
      ),
    ).toEqual([422, 'money_not_ready']);
    const paid = await ok<ApiResponse<'recordManualVisitPayout'>>(
      call('ben', 'POST', path('recordManualVisitPayout', { visitId }), { ...transfer, amountPence: 4800 }),
    );
    expect(paid.money).toMatchObject({
      status: 'paid',
      owedPence: 0,
      paidPence: 4800,
      paidOn: '2026-11-23',
      transferReference: 'TEST-VISIT-71',
    });
    expect(await listed()).toBeUndefined();
    expect(await card()).toMatchObject({ owedPence: 0, paidPence: 4800 });
    expect((await teamPay()).statements.rows).toContainEqual(
      expect.objectContaining({
        jobId: null,
        title: 'Home visit, 71 Test Road, Beeston, NG9 2AB',
        netPence: 4800,
        status: 'paid',
      }),
    );
    expect((await visit(visitId)).pay).toMatchObject({ status: 'paid', paidPence: 4800 });

    const statements = await ok<ApiResponse<'handymanStatements'>>(
      call('handyman', 'GET', path('handymanStatements')),
    );
    const mine = statements.jobs.find((each) => each.homeVisitId === visitId)!;
    expect(mine).toMatchObject({ jobId: null, labourPence: 6000, netPence: 4800, status: 'paid' });
    expect(mine.text).toContain(`Home visit: ${visitId}`);
    const weekly = await ok<ApiResponse<'handymanWeeklyStatements'>>(
      call('handyman', 'GET', path('handymanWeeklyStatements')),
    );
    expect(weekly.weeks.flatMap((week) => week.lines)).toContainEqual(
      expect.objectContaining({ homeVisitId: visitId, jobId: null, netPence: 4800 }),
    );
  });

  it('has nothing to pay or approve for a visit that is not finished', async () => {
    clock = NOW;
    const home = await aLetHome('72');
    const { visitId } = (await homeOf(home.landlordId)).visits.open!;
    await ok(call('ben', 'POST', path('deskBookVisit', { visitId }), { day: '2026-11-24', slot: 'am' }));
    expect((await visit(visitId)).pay).toMatchObject({ owedPence: 0, status: 'not_approved' });
    expect(await refused(call('ben', 'POST', path('signOffVisit', { visitId }), {}))).toEqual([
      404,
      'not_found',
    ]);
  });
});

/**
 * Piece 5 of the approved landlord offer plan (video visit): a clip of each room up to 20 MiB,
 * Handy's draft confirmed in one tap, and the captain's pick "the tenant's upkeep, 1 to 5, shown to the
 * landlord". Handy's reading of a clip is the worker's (apps/worker home-visit-room.test.ts): here it
 * is written as the worker writes it.
 */
describe('a room’s clip', () => {
  it('is drafted, confirmed with one tap and shown with the tenant’s upkeep in the landlord’s report', async () => {
    clock = NOW;
    // Off is how a business starts: an earlier test here switched it on.
    await withBusiness(t.db, seeded.first, (scope) =>
      setUpkeepScoreEnabled(scope, false, systemActor('home-visits-test')),
    );
    const home = await aLetHome('91');
    const { visitId } = (await homeOf(home.landlordId)).visits.open!;
    await ok(call('ben', 'POST', path('deskBookVisit', { visitId }), { day: '2026-11-17', slot: 'am' }));
    await notices();
    clock = new Date('2026-11-17T09:00:00Z');
    await ok(post('handymanVisitStart', { visitId }));
    const checks = (await visit(visitId)).checks;
    const kitchen = checks.find((check) => check.name === 'Kitchen')!;

    // A clip over 20 MiB or not a video is refused before anything is stored; one on an alarm, when attached.
    expect(
      (
        await post(
          'handymanVisitVideo',
          { visitId },
          { contentType: 'video/mp4', byteLength: 20 * 1024 * 1024 + 1, sha256: 'a'.repeat(64) },
        )
      ).status,
    ).toBe(400);
    expect(
      await refused(
        post(
          'handymanVisitVideo',
          { visitId },
          { contentType: 'image/jpeg', byteLength: 10, sha256: 'a'.repeat(64) },
        ),
      ),
    ).toEqual([422, 'video_missing']);
    const alarm = checks.find((check) => check.kind === 'smoke_alarm')!;
    await expect(clip(visitId, alarm.checkId)).rejects.toThrow();

    const videoId = await clip(visitId, kitchen.checkId);
    // A draft is nothing until Handy has read the clip, and nothing is filed until it is confirmed.
    expect(
      await refused(post('handymanVisitConfirmRoom', { visitId, checkId: kitchen.checkId }, {})),
    ).toEqual([422, 'no_draft']);
    await withBusiness(t.db, seeded.first, (scope) =>
      recordRoomDraft(
        scope,
        {
          checkId: kitchen.checkId,
          draft: {
            videoId,
            state: 'good',
            note: '',
            said: 'Said: all fine.',
            upkeep: 4,
            items: [{ item: 'Hob', make: 'Bosch', model: '', year: null }],
            places: [],
          },
        },
        systemActor('home-visits-test'),
      ),
    );
    expect((await visit(visitId)).checks.find((check) => check.checkId === kitchen.checkId)!).toMatchObject({
      state: null,
      draft: { state: 'good', upkeep: 4 },
    });
    await ok(post('handymanVisitConfirmRoom', { visitId, checkId: kitchen.checkId }, {}));
    // The business has not switched the score on: nothing is suggested and none can be set.
    expect((await visit(visitId)).upkeep).toEqual({ enabled: false, score: null, suggested: null });
    expect(await refused(post('handymanVisitUpkeep', { visitId }, { score: 3 }))).toEqual([
      422,
      'upkeep_off',
    ]);
    await withBusiness(t.db, seeded.first, (scope) =>
      setUpkeepScoreEnabled(scope, true, systemActor('home-visits-test')),
    );
    expect((await visit(visitId)).upkeep).toEqual({ enabled: true, score: null, suggested: 4 });
    expect(await refused(post('handymanVisitUpkeep', { visitId }, { score: 6 }))).toEqual([400, 'invalid']);

    for (const check of checks.filter((each) => each.checkId !== kitchen.checkId))
      await ok(
        save(visitId, check.checkId, { photoId: check.kind === 'room' ? await photo(visitId) : null }),
      );
    await ok(post('handymanVisitFinish', { visitId }));

    await sendHomeVisitReport(
      t.db,
      seeded.first,
      { visitId, attempt: 1 },
      { providers, now: () => clock, publicSiteOrigin: APP_ORIGIN },
    );
    const token = /\/visit-report\/([A-Za-z0-9_-]{44})/.exec(textsTo(home.landlordPhone).at(-1)!)![1]!;
    const report = await ok<VisitReportView>(built.request(`${ORIGIN}${VISIT_REPORT_API_PATH}/${token}`));
    expect(report.upkeep).toBe(4);
    // Switched off again, the landlord is shown no score, though one was kept.
    await withBusiness(t.db, seeded.first, (scope) =>
      setUpkeepScoreEnabled(scope, false, systemActor('home-visits-test')),
    );
    expect(
      (await ok<VisitReportView>(built.request(`${ORIGIN}${VISIT_REPORT_API_PATH}/${token}`))).upkeep,
    ).toBeNull();
    await withBusiness(t.db, seeded.first, (scope) =>
      setUpkeepScoreEnabled(scope, true, systemActor('home-visits-test')),
    );
    const shown = report.checks.find((check) => check.name === 'Kitchen')!;
    expect((await built.request(shown.video!)).status).toBe(200);
    // A room with no clip has none to show.
    expect(report.checks.find((check) => check.name === 'Bedroom')!.video).toBeNull();
    // The tenant's own text names no score.
    expect(textsTo(home.tenantPhone).join(' ')).not.toMatch(/upkeep|score/i);
    expect(textsTo(home.tenantPhone).join(' ')).toContain('We film the rooms, never the people.');
    const stored = await t.admin<{ kind: string; retention_class: string }>(
      'select kind, retention_class from documents where id = $1',
      [videoId],
    );
    expect(stored).toEqual([{ kind: 'visit_video', retention_class: 'job_record' }]);
  });

  it('is filed on a room only when it is this visit’s own clip, uploaded, and the handyman’s own visit', async () => {
    clock = NOW;
    const [first, second] = [await aLetHome('93'), await aLetHome('94')];
    const visits = [] as { visitId: string; kitchen: string }[];
    for (const [home, slot] of [
      [first, 'am'],
      [second, 'pm'],
    ] as const) {
      const { visitId } = (await homeOf(home.landlordId)).visits.open!;
      await ok(call('ben', 'POST', path('deskBookVisit', { visitId }), { day: '2026-11-19', slot }));
      visits.push({ visitId, kitchen: '' });
    }
    await notices();
    for (const [index, hour] of ['09', '13'].entries()) {
      clock = new Date(`2026-11-19T${hour}:00:00Z`);
      await ok(post('handymanVisitStart', { visitId: visits[index]!.visitId }));
      visits[index]!.kitchen = (await visit(visits[index]!.visitId)).checks.find(
        (check) => check.name === 'Kitchen',
      )!.checkId;
    }
    const [mine, other] = visits as [(typeof visits)[number], (typeof visits)[number]];
    const attach = (on: (typeof visits)[number], videoId: string) =>
      refused(post('handymanVisitCheckVideo', { visitId: on.visitId, checkId: on.kitchen }, { videoId }));

    // A clip asked for and never put is not a clip.
    const asked = await ok<ApiResponse<'handymanVisitVideo'>>(
      post(
        'handymanVisitVideo',
        { visitId: mine.visitId },
        { contentType: 'video/mp4', byteLength: 5, sha256: 'b'.repeat(64) },
      ),
    );
    expect(await attach(mine, (asked as { documentId: string }).documentId)).toEqual([422, 'video_missing']);
    // Nor is a photo of the visit, nor a file that is not there at all.
    expect(await attach(mine, await photo(mine.visitId))).toEqual([422, 'video_missing']);
    expect(await attach(mine, '00000000-0000-4000-8000-000000000999')).toEqual([422, 'photo_missing']);
    // Another visit's clip is not this visit's.
    const theirs = await clip(other.visitId, other.kitchen);
    expect(await attach(mine, theirs)).toEqual([422, 'video_missing']);
    // And the visit of another handyman is not his to film, even with a clip this visit would take:
    // one stored on another of the visit's rooms, so only the ownership check can refuse it.
    const spare = (await visit(mine.visitId)).checks.find(
      (check) => check.checkId !== mine.kitchen && check.name !== HOME_VISIT_WALK,
    )!;
    const own = await clip(mine.visitId, spare.checkId);
    const stranger = '00000000-0000-4000-8000-000000000998';
    await expect(
      withBusiness(t.db, seeded.first, (scope) =>
        attachRoomVideo(
          scope,
          { visitId: mine.visitId, partyId: stranger, checkId: mine.kitchen, videoId: own },
          photos,
        ),
      ),
    ).rejects.toBeInstanceOf(HomeVisitNotFoundError);
    // Nothing was put on the room by any of it.
    expect(
      await t.admin<{ video_id: string | null }>('select video_id from home_visit_checks where id = $1', [
        mine.kitchen,
      ]),
    ).toEqual([{ video_id: null }]);
  });
});
