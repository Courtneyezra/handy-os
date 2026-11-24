/**
 * Ben adds a handyman through the desk's routes: the party, the handyman's role, his profile and his
 * rates in one command; his invitation leaves by text through the one gate with a link; he signs in
 * with it on his phone and the link's claim makes his login his; he sets his own week; and the
 * matcher then offers him work. Then Ben edits him, and stops and restarts his work under #174's
 * leaver rule. An embedded Postgres, a stub login and fake providers; every person here is invented.
 */
import {
  API_ROUTES,
  BUSINESS_HEADER,
  INVITATION_CLAIM_PATH,
  systemActor,
  type ApiResponse,
} from '@handy-os/contracts';
import { handymanOnLine, setMaskedNumber } from '@handy-os/comms';
import { createFakeProviders, setTestSetting, type FakeProviders } from '@handy-os/comms/testing';
import { schema, withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { assignRole, createStubAuthProvider, linkLogin, loadPrincipal } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { matchJob, setContractorProfile } from '@handy-os/orchestration';
import { addTestJob } from '@handy-os/orchestration/testing';
import { rateCardFor } from '@handy-os/quoting';
import { and, eq } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';

/** Monday 26 October 2026, 10:00 in the UK (GMT). */
const NOW = new Date('2026-10-26T10:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
const APP_ORIGIN = 'https://app.handy-os.example.invalid';
const by = systemActor('handymen-test');

let t: Awaited<ReturnType<typeof createTestDatabase>>;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;
let providers: FakeProviders;
let clock = NOW;

const LOGINS = [
  'ben',
  'owner',
  'handyman',
  'newcomer',
  'stranger',
  'later',
  'correction_mobile',
  'correction_email',
] as const;
type Login = (typeof LOGINS)[number];

const appWith = (extra: Partial<Parameters<typeof createApp>[0]> = {}) =>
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
            { provider: 'clerk', subject: `user_${login}`, expiresAt: new Date('2026-12-31T00:00:00Z') },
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
    const logins = {
      ben: seeded.first.parties.operator,
      owner: seeded.first.parties.owner,
      handyman: seeded.first.parties.contractor,
    };
    for (const [login, partyId] of Object.entries(logins))
      await linkLogin(scope, { partyId, provider: 'clerk', subject: `user_${login}`, by });
  });
});
afterAll(() => t.close());

const request = (method: 'GET' | 'POST', path: string, as: Login | null, body?: unknown, app = appWith()) =>
  app.request(`${ORIGIN}${path}`, {
    method,
    headers: {
      ...(as ? { authorization: `Bearer ${as}` } : {}),
      [BUSINESS_HEADER]: seeded.first.businessId,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const desk = async () => {
  const response = await request('GET', API_ROUTES.deskHandymen.path, 'ben');
  expect(response.status).toBe(200);
  return (await response.json()) as ApiResponse<'deskHandymen'>;
};
const personIn = async (partyId: string) =>
  (await desk()).people.find((person) => person.partyId === partyId);

const details = (over: Record<string, unknown> = {}) => ({
  name: 'Casey Example',
  mobile: '07700 900871',
  email: 'casey@example.invalid',
  skills: ['plumbing', 'general_fixing'],
  basePostcode: 'ng5 1ab',
  radiusMiles: 12,
  rates: { hourlyPence: 4000, minimumChargePence: 5000, materialsMarkupBps: 1500 },
  ...over,
});

/** The token in the last text sent to a number. */
const tokenSentTo = (to: string): string => {
  const sent = providers.messaging.sent.filter((message) => message.to === to).at(-1);
  const match = /\/join\/([A-Za-z0-9_-]{44})/.exec(sent?.body ?? '');
  expect(match, `an invitation link in the last message to ${to}`).not.toBeNull();
  return match![1]!;
};

const claim = (token: string, as: Login | null) =>
  appWith().request(`${ORIGIN}${INVITATION_CLAIM_PATH}`, {
    method: 'POST',
    headers: { ...(as ? { authorization: `Bearer ${as}` } : {}), 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });

const offeredTo = (jobId: string) =>
  withBusiness(t.db, seeded.first, async (scope) =>
    (await matchJob(scope, { jobId }, clock)).map((candidate) => candidate.contractorPartyId),
  );

describe('Ben adds a handyman, and he signs in from his phone and is offered work', () => {
  let casey: string;
  let token: string;

  it('adds his party, the handyman role, his profile and rates, and texts him his invitation', async () => {
    const response = await request('POST', API_ROUTES.deskAddHandyman.path, 'ben', {
      ...details(),
      invite: 'sms',
    });
    expect(response.status).toBe(200);
    const saved = (await response.json()) as ApiResponse<'deskAddHandyman'>;
    casey = saved.partyId;
    expect(saved.invitation).toEqual({
      partyId: casey,
      channel: 'sms',
      expiresAt: '2026-11-02T10:00:00.000Z',
      sent: true,
      reason: null,
    });

    const text = providers.messaging.sent.filter((message) => message.to === '+447700900871');
    expect(text).toHaveLength(1);
    expect(text[0]).toMatchObject({ channel: 'sms' });
    expect(text[0]!.body).toMatch(
      /^Hi Casey, Handy Services has invited you to take jobs as one of our handymen\. Sign in on your phone with this link: https:\/\/app\.handy-os\.example\.invalid\/join\/[A-Za-z0-9_-]{44}\nThe link works for 7 days\.$/,
    );
    token = tokenSentTo('+447700900871');

    expect(await personIn(casey)).toMatchObject({
      name: 'Casey Example',
      stage: 'onboarded',
      active: true,
      mobile: '+447700900871',
      email: 'casey@example.invalid',
      skills: ['general_fixing', 'plumbing'],
      basePostcode: 'NG5 1AB',
      radiusMiles: 12,
      rates: { hourlyPence: 4000, minimumChargePence: 5000, materialsMarkupBps: 1500 },
      login: { state: 'invited', expiresAt: '2026-11-02T10:00:00.000Z' },
      maskedNumber: null,
    });
    await withBusiness(t.db, seeded.first, async (scope) => {
      const [profile] = await scope.tx
        .select()
        .from(schema.contractorProfiles)
        .where(
          and(
            eq(schema.contractorProfiles.businessId, scope.businessId),
            eq(schema.contractorProfiles.partyId, casey),
          ),
        );
      // NG5's middle, not his door.
      expect(profile).toMatchObject({ baseLatitude: 52.987, baseLongitude: -1.1563, rating: null });
      expect((await rateCardFor(scope, casey)).hourlyPence).toBe(4000);
      expect((await loadPrincipal(scope, casey))?.roles).toEqual(['contractor']);
    });
  });

  it('only someone who manages handymen may add one: Ben and the founder, not a handyman', async () => {
    expect(
      (await request('POST', API_ROUTES.deskAddHandyman.path, 'handyman', { ...details(), invite: null }))
        .status,
    ).toBe(403);
    expect(
      (await request('POST', API_ROUTES.deskAddHandyman.path, null, { ...details(), invite: null })).status,
    ).toBe(401);
    const founder = await request('POST', API_ROUTES.deskAddHandyman.path, 'owner', {
      ...details({ name: 'Robin Example', mobile: '+447700900872', email: null }),
      invite: null,
    });
    expect(founder.status).toBe(200);
    expect(((await founder.json()) as ApiResponse<'deskAddHandyman'>).invitation).toBeNull();
  });

  it('refuses a number or address that is not one, or is someone else’s, and a base it cannot place', async () => {
    const refused = async (over: Record<string, unknown>) => {
      const response = await request('POST', API_ROUTES.deskAddHandyman.path, 'ben', {
        ...details({ name: 'Alex Example', mobile: '+447700900873', email: null, ...over }),
        invite: null,
      });
      return [response.status, ((await response.json()) as { error?: string }).error];
    };
    expect(await refused({ mobile: '12345' })).toEqual([422, 'mobile_invalid']);
    expect(await refused({ mobile: '+447700900871' })).toEqual([422, 'mobile_taken']);
    expect(await refused({ email: 'not an address' })).toEqual([422, 'email_invalid']);
    expect(await refused({ email: 'casey@example.invalid' })).toEqual([422, 'email_taken']);
    expect(await refused({ basePostcode: 'ZZ9 9ZZ' })).toEqual([422, 'base_unplaced']);
    expect(await refused({ skills: ['juggling'] })).toEqual([400, 'invalid']);
    // Nothing was half-written by any of them.
    expect((await desk()).people.some((person) => person.name === 'Alex Example')).toBe(false);
    // A district Handy cannot place is accepted with the point Ben read off a map.
    expect(
      await refused({ basePostcode: 'ZZ9 9ZZ', basePoint: { latitude: 52.9, longitude: -1.2 } }),
    ).toEqual([200, undefined]);
  });

  it('in staging, gives a handyman only the allowlisted test addresses', async () => {
    const staging = appWith({ stagingAllowlist: { phones: ['+447700900874'], emails: [] } });
    const add = (mobile: string) =>
      request(
        'POST',
        API_ROUTES.deskAddHandyman.path,
        'ben',
        { ...details({ name: 'Sam Example', mobile, email: null }), invite: null },
        staging,
      );
    const outside = await add('+447700900875');
    expect(outside.status).toBe(422);
    expect(await outside.json()).toEqual({ error: 'not_allowed_in_staging' });
    expect((await add('+447700900874')).status).toBe(200);
  });

  it('his link signs in his login, once: it is then his, with the handyman’s work', async () => {
    expect((await claim(token, null)).status).toBe(401);
    expect((await claim('x'.repeat(44), 'newcomer')).status).toBe(409);
    const claimed = await claim(token, 'newcomer');
    expect(claimed.status).toBe(200);
    expect(await claimed.json()).toEqual({ businessId: seeded.first.businessId });
    // The same login again changes nothing; another login with the same link is refused.
    expect((await claim(token, 'newcomer')).status).toBe(200);
    const stranger = await claim(token, 'stranger');
    expect(stranger.status).toBe(409);
    expect(await stranger.json()).toEqual({ error: 'invitation_refused' });

    const me = await request('GET', API_ROUTES.me.path, 'newcomer');
    expect(me.status).toBe(200);
    expect(((await me.json()) as ApiResponse<'me'>).capabilities).toEqual(
      expect.arrayContaining(['offers.respond', 'diary.manage_own']),
    );
    expect((await request('GET', API_ROUTES.me.path, 'stranger')).status).toBe(401);
    expect((await personIn(casey))?.login).toEqual({ state: 'signed_in', expiresAt: null });
  });

  it('is offered work once he has set his own week, and not before', async () => {
    const jobId = await addTestJob(t.db, seeded.first, {
      customerPartyId: seeded.first.parties.customer,
      postcode: 'NG5 2CD',
      skills: ['plumbing'],
      location: { latitude: 52.99, longitude: -1.15 },
    });
    // Nobody has vouched for a day of his yet: his diary takes nothing.
    expect(await offeredTo(jobId)).not.toContain(casey);
    clock = new Date(NOW.getTime() + 60_000);
    const week = await request('POST', `/v1/handymen/${casey}/availability`, 'newcomer', {
      week: [1, 2, 3, 4, 5].map((dayOfWeek) => ({
        dayOfWeek,
        isActive: true,
        startTime: '08:00',
        endTime: '17:00',
      })),
    });
    expect(week.status).toBe(200);
    expect(await offeredTo(jobId)).toContain(casey);
  });

  it('sends a new invitation on request, and the one before it no longer signs anyone in', async () => {
    const later = await request('POST', API_ROUTES.deskAddHandyman.path, 'ben', {
      ...details({ name: 'Jo Example', mobile: '+447700900876', email: null }),
      invite: 'sms',
    });
    const jo = ((await later.json()) as ApiResponse<'deskAddHandyman'>).partyId;
    const first = tokenSentTo('+447700900876');
    const again = await request('POST', `/v1/desk/handymen/${jo}/invitation`, 'ben', { channel: 'sms' });
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ partyId: jo, sent: true, reason: null });
    const second = tokenSentTo('+447700900876');
    expect(second).not.toBe(first);
    expect((await claim(first, 'later')).status).toBe(409);
    expect((await claim(second, 'later')).status).toBe(200);
  });

  it.each(['mobile', 'email'] as const)('withdraws invitations when Ben corrects the %s', async (field) => {
    const mobile = field === 'mobile' ? '+447700900891' : '+447700900893';
    const original = details({ mobile, email: `correction-${field}@example.invalid` });
    const added = await request('POST', API_ROUTES.deskAddHandyman.path, 'ben', {
      ...original,
      invite: 'sms',
    });
    expect(added.status).toBe(200);
    const { partyId } = (await added.json()) as ApiResponse<'deskAddHandyman'>;
    const old = tokenSentTo(mobile);
    const corrected = {
      ...original,
      [field]: field === 'mobile' ? '+447700900892' : 'corrected@example.invalid',
    };
    expect((await request('POST', `/v1/desk/handymen/${partyId}`, 'ben', corrected)).status).toBe(200);
    const refused = await claim(old, 'stranger');
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: 'invitation_refused' });
    expect(
      (await request('POST', `/v1/desk/handymen/${partyId}/invitation`, 'ben', { channel: 'sms' })).status,
    ).toBe(200);
    expect((await claim(tokenSentTo(corrected.mobile), `correction_${field}`)).status).toBe(200);
  });

  it('accepts a fresh invitation for his existing account and closes the invitation', async () => {
    expect(
      (await request('POST', `/v1/desk/handymen/${casey}/invitation`, 'ben', { channel: 'sms' })).status,
    ).toBe(200);
    const fresh = tokenSentTo('+447700900871');
    expect((await claim(fresh, 'ben')).status).toBe(409);
    expect((await claim(fresh, 'newcomer')).status).toBe(200);
    expect((await request('GET', API_ROUTES.me.path, 'newcomer')).status).toBe(200);
    expect((await claim(fresh, 'stranger')).status).toBe(409);
    expect((await claim(fresh, 'newcomer')).status).toBe(409);
    expect((await personIn(casey))?.login.state).toBe('signed_in');
  });

  it('says plainly when an invitation could not go by WhatsApp, and it stands to be sent again', async () => {
    const response = await request('POST', API_ROUTES.deskAddHandyman.path, 'ben', {
      ...details({ name: 'Nia Example', mobile: '+447700900877', email: null }),
      invite: 'whatsapp',
    });
    const saved = (await response.json()) as ApiResponse<'deskAddHandyman'>;
    // He has never written to the business, and the invitation's template is not approved yet.
    expect(saved.invitation).toMatchObject({ channel: 'whatsapp', sent: false, reason: 'window_shut' });
    expect((await personIn(saved.partyId))?.login.state).toBe('invited');
  });

  it('runs out after seven days, and then reads as expired', async () => {
    const response = await request('POST', API_ROUTES.deskAddHandyman.path, 'ben', {
      ...details({ name: 'Lee Example', mobile: '+447700900878', email: null }),
      invite: 'sms',
    });
    const lee = ((await response.json()) as ApiResponse<'deskAddHandyman'>).partyId;
    const link = tokenSentTo('+447700900878');
    const before = clock;
    clock = new Date(clock.getTime() + 8 * 86_400_000);
    try {
      expect((await personIn(lee))?.login).toEqual({ state: 'expired', expiresAt: null });
      expect((await claim(link, 'stranger')).status).toBe(409);
    } finally {
      clock = before;
    }
  });

  it.each(['ZZ9 9ZZ', 'NG5 1AB'])(
    'keeps a saved map point on unrelated edits at %s',
    async (basePostcode) => {
      const original = details({
        mobile: basePostcode === 'ZZ9 9ZZ' ? '+447700900895' : '+447700900896',
        email: null,
        basePostcode,
      });
      const basePoint = { latitude: 52.9, longitude: -1.2 };
      const added = await request('POST', API_ROUTES.deskAddHandyman.path, 'ben', {
        ...original,
        basePoint,
        invite: null,
      });
      expect(added.status).toBe(200);
      const { partyId } = (await added.json()) as ApiResponse<'deskAddHandyman'>;
      expect(await personIn(partyId)).toMatchObject({ basePostcode, basePoint });
      const path = `/v1/desk/handymen/${partyId}`;
      expect(
        (
          await request('POST', path, 'ben', {
            ...original,
            name: 'Updated Example',
            basePostcode: basePostcode.toLowerCase().replaceAll(' ', ''),
          })
        ).status,
      ).toBe(200);
      expect(await personIn(partyId)).toMatchObject({ name: 'Updated Example', basePostcode, basePoint });
      const replacement = { latitude: 53, longitude: -1 };
      expect((await request('POST', path, 'ben', { ...original, basePoint: replacement })).status).toBe(200);
      expect((await personIn(partyId))?.basePoint).toEqual(replacement);
      expect((await request('POST', path, 'ben', { ...original, basePostcode: 'NG7' })).status).toBe(200);
      expect((await personIn(partyId))?.basePoint).not.toEqual(replacement);
      const refused = await request('POST', path, 'ben', { ...original, basePostcode: 'ZZ8 8ZZ' });
      expect(refused.status).toBe(422);
      expect(await refused.json()).toEqual({ error: 'base_unplaced' });
      expect((await personIn(partyId))?.basePostcode).toBe('NG7');
    },
  );

  it('lets Ben change his details, keeping what he does not edit', async () => {
    // The business has rated his work and recorded an accreditation: neither is Ben's to edit here.
    await withBusiness(t.db, seeded.first, (scope) =>
      setContractorProfile(scope, {
        partyId: casey,
        skills: ['plumbing', 'general_fixing'],
        accreditations: ['part_p'],
        base: { latitude: 52.987, longitude: -1.1563 },
        radiusMiles: 12,
        rating: 4,
        by,
      }),
    );
    const edit = (over: Record<string, unknown>) =>
      request('POST', `/v1/desk/handymen/${casey}`, 'ben', details(over));
    const taken = await edit({ mobile: '+447700900872' });
    expect(taken.status).toBe(422);
    expect(await taken.json()).toEqual({ error: 'mobile_taken' });
    const saved = await edit({
      name: 'Casey Sample',
      mobile: '+447700900879',
      email: null,
      skills: ['tiling'],
      basePostcode: 'NG7',
      radiusMiles: 8,
      rates: null,
    });
    expect(saved.status).toBe(200);
    expect(await personIn(casey)).toMatchObject({
      name: 'Casey Sample',
      mobile: '+447700900879',
      // An email is changed, not removed; rates once set are kept.
      email: 'casey@example.invalid',
      rates: { hourlyPence: 4000 },
      skills: ['tiling'],
      basePostcode: 'NG7',
      radiusMiles: 8,
    });
    await withBusiness(t.db, seeded.first, async (scope) => {
      const [profile] = await scope.tx
        .select()
        .from(schema.contractorProfiles)
        .where(
          and(
            eq(schema.contractorProfiles.businessId, scope.businessId),
            eq(schema.contractorProfiles.partyId, casey),
          ),
        );
      expect(profile).toMatchObject({ rating: 4, accreditations: ['part_p'], basePostcode: 'NG7' });
    });
    expect(
      (await request('POST', `/v1/desk/handymen/${seeded.first.parties.customer}`, 'ben', details())).status,
    ).toBe(404);
  });

  it('stops his work: no offers, no sign-in, his number reaches the desk; restarting needs a new invitation', async () => {
    await setTestSetting(t.db, seeded.first, 'call.pool_numbers', ['+447700900881'], NOW);
    await withBusiness(t.db, seeded.first, (scope) =>
      setMaskedNumber(scope, { partyId: casey, maskedNumber: '+447700900881', by }, NOW),
    );
    const onLine = () => withBusiness(t.db, seeded.first, (scope) => handymanOnLine(scope, '+447700900881'));
    expect(await onLine()).toBe(casey);

    expect(
      (await request('POST', `/v1/desk/handymen/${casey}/active`, 'handyman', { active: false })).status,
    ).toBe(403);
    const stopped = await request('POST', `/v1/desk/handymen/${casey}/active`, 'ben', { active: false });
    expect(stopped.status).toBe(200);
    expect(await stopped.json()).toEqual({ partyId: casey, active: false, liveJobs: 0 });
    expect(await onLine()).toBeNull();
    expect((await request('GET', API_ROUTES.me.path, 'newcomer')).status).toBe(401);
    expect(await personIn(casey)).toMatchObject({
      active: false,
      login: { state: 'none' },
      maskedNumber: '+447700900881',
    });
    const jobId = await addTestJob(t.db, seeded.first, {
      customerPartyId: seeded.first.parties.customer,
      postcode: 'NG7 1AA',
      skills: ['tiling'],
      location: { latitude: 52.945, longitude: -1.186 },
    });
    expect(await offeredTo(jobId)).not.toContain(casey);
    const invite = await request('POST', `/v1/desk/handymen/${casey}/invitation`, 'ben', { channel: 'sms' });
    expect(invite.status).toBe(409);
    expect(await invite.json()).toEqual({ error: 'handyman_stopped' });

    const restarted = await request('POST', `/v1/desk/handymen/${casey}/active`, 'ben', { active: true });
    expect(await restarted.json()).toEqual({ partyId: casey, active: true, liveJobs: 0 });
    expect(await onLine()).toBe(casey);
    expect(await offeredTo(jobId)).toContain(casey);
    // His old login was revoked: he signs in again only with a new invitation.
    expect((await request('GET', API_ROUTES.me.path, 'newcomer')).status).toBe(401);
    expect(
      (await request('POST', `/v1/desk/handymen/${casey}/invitation`, 'ben', { channel: 'sms' })).status,
    ).toBe(200);
    expect((await claim(tokenSentTo('+447700900879'), 'newcomer')).status).toBe(200);
    expect((await request('GET', API_ROUTES.me.path, 'newcomer')).status).toBe(200);
  });

  it('does not stop a staff member’s own sign-in when his handyman role is stopped', async () => {
    const owner = seeded.first.parties.owner;
    await withBusiness(t.db, seeded.first, (scope) =>
      assignRole(scope, { partyId: owner, role: 'contractor', by }),
    );
    const stopped = await request('POST', `/v1/desk/handymen/${owner}/active`, 'ben', { active: false });
    expect(stopped.status).toBe(200);
    expect((await request('GET', API_ROUTES.me.path, 'owner')).status).toBe(200);
  });
});

describe('Ben vets a handyman for jobs, and his list reads it back', () => {
  const vetting = (partyId: string) => API_ROUTES.deskHandymanVetting.path.replace(':partyId', partyId);

  it('says neither once Ben takes them back, then when he approved him and his last insured day', async () => {
    const partyId = seeded.first.parties.contractor;
    const before = clock;
    try {
      // Each save is its own moment: the event's key is the profile and the time.
      clock = new Date(NOW.getTime() + 3_600_000);
      const taken = await request('POST', vetting(partyId), 'ben', { approved: false, insuredUntil: null });
      expect(taken.status).toBe(200);
      expect(await personIn(partyId)).toMatchObject({ approvedAt: null, insuredUntil: null });

      clock = new Date(NOW.getTime() + 7_200_000);
      const saved = await request('POST', vetting(partyId), 'ben', {
        approved: true,
        insuredUntil: '2027-11-01',
      });
      expect(saved.status).toBe(200);
      expect(await personIn(partyId)).toMatchObject({
        approvedAt: clock.toISOString(),
        insuredUntil: '2027-11-01',
      });

      const refused = await request('POST', vetting(partyId), 'handyman', {
        approved: true,
        insuredUntil: null,
      });
      expect(refused.status).toBe(403);
    } finally {
      clock = before;
    }
  });
});

describe('Ben completes a handyman’s profile: his photo and introduction for the quote page', () => {
  const photos = memoryObjectStore();
  let app: ReturnType<typeof appWith>;
  beforeAll(() => {
    app = appWith({ photos });
  });
  const bytes = new TextEncoder().encode('an invented face');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  let drew: string;

  it('lists what a new handyman’s profile still lacks, in the order Ben fixes it', async () => {
    const added = await request(
      'POST',
      API_ROUTES.deskAddHandyman.path,
      'ben',
      { ...details({ name: 'Drew Example', mobile: '+447700900861', email: null }), invite: null },
      app,
    );
    expect(added.status).toBe(200);
    drew = ((await added.json()) as { partyId: string }).partyId;
    expect(await personIn(drew)).toMatchObject({
      photoUrl: null,
      intro: null,
      profileGaps: [
        'photo',
        'intro',
        'working_week',
        'sign_in',
        'masked_number',
        'tax_profile',
        'cis',
        'payout_recipient',
      ],
    });
  });

  it('saves his introduction with his details, and an edit without one keeps it', async () => {
    const path = `/v1/desk/handymen/${drew}`;
    const base = details({ name: 'Drew Example', mobile: '+447700900861', email: null });
    expect(
      (await request('POST', path, 'ben', { ...base, intro: '  Careful with old houses.  ' }, app)).status,
    ).toBe(200);
    expect(await personIn(drew)).toMatchObject({ intro: 'Careful with old houses.' });
    expect((await request('POST', path, 'ben', base, app)).status).toBe(200);
    expect((await personIn(drew))?.intro).toBe('Careful with old houses.');
    expect((await personIn(drew))?.profileGaps).not.toContain('intro');
  });

  it('uploads his photo to the store, not through the API, and it is then his', async () => {
    const asked = await request(
      'POST',
      `/v1/desk/handymen/${drew}/photo`,
      'ben',
      { contentType: 'image/jpeg', byteLength: bytes.byteLength, sha256 },
      app,
    );
    expect(asked.status).toBe(200);
    const { documentId, uploadUrl, headers } = (await asked.json()) as ApiResponse<'deskHandymanPhoto'>;
    expect(uploadUrl.startsWith(`${ORIGIN}/object-uploads/`)).toBe(true);
    expect(headers).toEqual({ 'content-type': 'image/jpeg' });

    // Confirming before the bytes are in is refused.
    const early = await request(
      'POST',
      `/v1/desk/handymen/${drew}/photo/${documentId}/stored`,
      'ben',
      {},
      app,
    );
    expect(early.status).toBe(409);
    expect(await early.json()).toEqual({ error: 'not_uploaded' });

    expect(await photos.receive(uploadUrl.split('/').at(-1)!, bytes, 'image/jpeg')).toBe(true);
    const stored = await request(
      'POST',
      `/v1/desk/handymen/${drew}/photo/${documentId}/stored`,
      'ben',
      {},
      app,
    );
    expect(stored.status).toBe(200);
    const view = (await stored.json()) as ApiResponse<'deskHandymanPhotoStored'>;
    expect(view.partyId).toBe(drew);
    expect(view.photoUrl?.startsWith(`${ORIGIN}/object-reads/`)).toBe(true);

    const desk = (await (
      await request('GET', API_ROUTES.deskHandymen.path, 'ben', undefined, app)
    ).json()) as ApiResponse<'deskHandymen'>;
    const person = desk.people.find((one) => one.partyId === drew)!;
    expect(person.photoUrl?.startsWith(`${ORIGIN}/object-reads/`)).toBe(true);
    expect(person.profileGaps).not.toContain('photo');
  });

  it('refuses a file that is not a photo, a document of someone else, and anyone but Ben or the founder', async () => {
    const ask = (body: unknown, as: Login = 'ben', partyId = drew) =>
      request('POST', `/v1/desk/handymen/${partyId}/photo`, as, body, app);
    expect((await ask({ contentType: 'application/pdf', byteLength: 10, sha256 })).status).toBe(400);
    expect((await ask({ contentType: 'image/jpeg', byteLength: 9 * 1024 * 1024, sha256 })).status).toBe(400);
    expect((await ask({ contentType: 'image/jpeg', byteLength: 10, sha256 }, 'handyman')).status).toBe(403);
    expect(
      (await ask({ contentType: 'image/jpeg', byteLength: 10, sha256 }, 'ben', seeded.first.parties.customer))
        .status,
    ).toBe(404);
    const stranger = await request(
      'POST',
      `/v1/desk/handymen/${seeded.first.parties.contractor}/photo/${randomUUID()}/stored`,
      'ben',
      {},
      app,
    );
    expect(stranger.status).toBe(404);
  });
});

describe('a handyman chooses the free extra his quotes carry', () => {
  const path = API_ROUTES.feedFreeExtra.path;

  it('reads Handy’s list with nothing chosen, saves his choice first in it, and refuses what is not his to do', async () => {
    const before = await request('GET', path, 'handyman');
    expect(before.status).toBe(200);
    const { extras, chosen } = (await before.json()) as ApiResponse<'feedFreeExtra'>;
    expect(chosen).toBeNull();
    expect(extras.length).toBeGreaterThan(1);

    const saved = await request('POST', path, 'handyman', { extra: extras[1] });
    expect(saved.status).toBe(200);
    const view = { extras: [extras[1], ...extras.filter((line) => line !== extras[1])], chosen: extras[1] };
    expect(await saved.json()).toEqual(view);
    expect(await (await request('GET', path, 'handyman')).json()).toEqual(view);

    // A line that is not on Handy's list is refused in a word, and his choice stands.
    const off = await request('POST', path, 'handyman', { extra: 'Paint the whole house' });
    expect(off.status).toBe(422);
    expect(await off.json()).toEqual({ error: 'extra_not_listed' });
    expect(await (await request('GET', path, 'handyman')).json()).toEqual(view);

    // An empty line never reaches the rule; nobody signed out reads or sets it.
    expect((await request('POST', path, 'handyman', { extra: ' ' })).status).toBe(400);
    expect((await request('GET', path, null)).status).toBe(401);
    expect((await request('POST', path, null, { extra: extras[0] })).status).toBe(401);
    // It is for those who take part in the Feed: Ben keeps the list, he does not quote from it.
    expect((await request('GET', path, 'ben')).status).toBe(403);
    expect((await request('POST', path, 'ben', { extra: extras[0] })).status).toBe(403);
  });
});
