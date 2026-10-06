/**
 * The handyman's thread and the message he sends, over the HTTP routes.
 *
 * Two seeded businesses, the dashboard fixtures, a stand-in login and in-memory providers.
 * No keys and no network.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { API_ROUTES, BUSINESS_HEADER, HandymanMessageResult, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin, type AuthIdentity } from '@handy-os/identity';
import { createApp } from './app';
import type { Auth } from './auth';
import { seedDashboardFixtures, type DashboardFixtures } from './fixtures';

const ORIGIN = 'https://api.handy-os.example.invalid';
const DAY = 24 * 60 * 60 * 1000;

let t: TestDatabase;
let seeded: SeededBusinesses;
let fixtures: DashboardFixtures;
let providers: FakeProviders;
let auth: Auth;
let opened = new Date();

const PEOPLE = {
  handyman: 'user_testhandyman',
  other: 'user_testhandymantwo',
  operator: 'user_seedoperator',
  customer: 'user_testcustomer',
} as const;
type Person = keyof typeof PEOPLE;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  fixtures = await seedDashboardFixtures(t.db, seeded.first);
  opened = new Date();
  const by = systemActor('test');
  await withBusiness(t.db, seeded.first, async (scope) => {
    const partyOf: Record<Exclude<Person, 'operator'>, string> = {
      handyman: seeded.first.parties.contractor,
      other: fixtures.otherHandyman,
      customer: seeded.first.parties.customer,
    };
    for (const [person, partyId] of Object.entries(partyOf))
      await linkLogin(scope, { partyId, provider: 'clerk', subject: PEOPLE[person as Person], by });
  });
  const identities: Record<string, AuthIdentity> = { stranger: identity('user_nobodyinvited') };
  for (const [person, subject] of Object.entries(PEOPLE)) identities[person] = identity(subject);
  auth = {
    db: t.db,
    provider: createStubAuthProvider(identities),
    clerkWebhookSigningSecret: null,
    now: () => opened,
  };
  providers = createFakeProviders();
});
afterAll(() => t.close());

const identity = (subject: string): AuthIdentity => ({
  provider: 'clerk',
  subject,
  // Past the shut-window clock, which is a day after the seed. A login that has expired is nobody.
  expiresAt: new Date(opened.getTime() + 7 * DAY),
});

const headers = (as?: Person | 'stranger', business: SeededBusiness = seeded.first) => ({
  ...(as ? { authorization: `Bearer ${as}` } : {}),
  [BUSINESS_HEADER]: business.businessId,
});

const app = (over: { providers?: FakeProviders; now?: Date } = {}) =>
  createApp({
    auth: over.now ? { ...auth, now: () => over.now! } : auth,
    ...(over.providers ? { providers: over.providers } : {}),
  });

const thread = (jobId: string, as?: Person | 'stranger', business?: SeededBusiness) =>
  app({ providers }).request(`${ORIGIN}/v1/jobs/${jobId}/thread`, { headers: headers(as, business) });

const post = (
  jobId: string,
  body: unknown,
  as: Person | 'stranger' = 'handyman',
  over: { providers?: FakeProviders | null; now?: Date; business?: SeededBusiness; raw?: string } = {},
) =>
  app({
    ...(over.providers ? { providers: over.providers } : {}),
    ...(over.now ? { now: over.now } : {}),
  }).request(`${ORIGIN}/v1/jobs/${jobId}/messages`, {
    method: 'POST',
    headers: { ...headers(as, over.business), 'content-type': 'application/json' },
    body: over.raw ?? JSON.stringify(body),
  });

describe('GET /v1/jobs/:jobId/thread', () => {
  it('is the job’s messages for the handyman who holds it, and for the desk, with no number on it', async () => {
    const response = await thread(seeded.first.jobId, 'handyman');
    expect(response.status).toBe(200);
    const view = API_ROUTES.handymanThread.response.parse(await response.json());
    expect(view).toMatchObject({
      jobId: seeded.first.jobId,
      customerName: 'Test Customer',
      banner: 'She sees the business number, never yours. This thread is kept on the job.',
      window: { state: 'open', channel: 'whatsapp', notice: null },
    });
    expect(view.presets.map((preset: { id: string }) => preset.id)).toEqual([
      'on_my_way',
      'running_late',
      'arrived',
      'need_access',
    ]);
    expect(view.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          body: 'Hi, my kitchen tap is dripping. Can you take a look?',
          from: 'customer',
          direction: 'in',
        }),
        expect.objectContaining({
          body: 'Thanks for getting in touch. Is it dripping from the spout or the base?',
          from: 'desk',
          direction: 'out',
        }),
      ]),
    );
    const json = JSON.stringify(view);
    for (const hidden of [
      seeded.first.customerPhone,
      seeded.first.contractorPhone,
      seeded.first.businessPhone,
      seeded.first.customerEmail,
    ])
      expect(json).not.toContain(hidden);

    const desk = await thread(seeded.first.jobId, 'operator');
    expect(desk.status).toBe(200);
    expect(API_ROUTES.handymanThread.response.parse(await desk.json()).jobId).toBe(seeded.first.jobId);
  });

  it('answers 404 for a job that is not his, including one only offered, and one in another business', async () => {
    expect((await thread(fixtures.jobs.doors, 'handyman')).status).toBe(404);
    expect((await thread(seeded.first.jobId, 'other')).status).toBe(404);
    expect((await thread(seeded.second.jobId, 'handyman')).status).toBe(404);
    expect((await thread('not-a-uuid', 'handyman')).status).toBe(404);
    expect(await (await thread(seeded.first.jobId, 'customer')).json()).toEqual({ error: 'forbidden' });
    expect((await thread(seeded.first.jobId, 'customer')).status).toBe(403);
    expect((await thread(seeded.first.jobId)).status).toBe(401);
    expect((await thread(seeded.first.jobId, 'stranger')).status).toBe(401);
  });

  it('can be read when nothing is configured to send', async () => {
    const response = await app().request(`${ORIGIN}/v1/jobs/${seeded.first.jobId}/thread`, {
      headers: headers('handyman'),
    });
    expect(response.status).toBe(200);
  });
});

describe('POST /v1/jobs/:jobId/messages', () => {
  it('sends his words through the business number', async () => {
    const response = await post(
      seeded.first.jobId,
      { text: 'Morning, the isolator is under the sink.', idempotencyKey: 'msg-1' },
      'handyman',
      { providers },
    );
    expect(response.status).toBe(200);
    const sent = HandymanMessageResult.parse(await response.json());
    expect(sent).toMatchObject({
      outcome: 'sent',
      channel: 'whatsapp',
      fellBackToSms: false,
      body: 'Morning, the isolator is under the sink.',
    });
    expect(providers.messaging.sent.at(-1)).toMatchObject({
      channel: 'whatsapp',
      from: seeded.first.businessPhone,
      to: seeded.first.customerPhone,
      body: 'Morning, the isolator is under the sink.',
    });
    expect(JSON.stringify(providers.messaging.sent.at(-1))).not.toContain(seeded.first.contractorPhone);

    const again = await post(
      seeded.first.jobId,
      { text: 'Morning, the isolator is under the sink.', idempotencyKey: 'msg-1' },
      'handyman',
      { providers },
    );
    const duplicate = HandymanMessageResult.parse(await again.json());
    expect(duplicate).toMatchObject({ outcome: 'sent', turnId: sent.outcome === 'sent' ? sent.turnId : '' });
    expect(
      providers.messaging.sent.filter(
        (message) => message.body === 'Morning, the isolator is under the sink.',
      ),
    ).toHaveLength(1);

    const view = API_ROUTES.handymanThread.response.parse(
      await (await thread(seeded.first.jobId, 'handyman')).json(),
    );
    expect(view.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          body: 'Morning, the isolator is under the sink.',
          from: 'handyman',
          status: 'sent',
        }),
      ]),
    );
  });

  it('stops a price in plain words and sends nothing', async () => {
    const before = providers.messaging.sent.length;
    const response = await post(
      seeded.first.jobId,
      { text: 'I can do it for £60 cash if that suits', idempotencyKey: 'msg-blocked' },
      'handyman',
      { providers },
    );
    expect(response.status).toBe(200);
    const blocked = HandymanMessageResult.parse(await response.json());
    expect(blocked.outcome).toBe('blocked');
    if (blocked.outcome !== 'blocked') return;
    expect(blocked.explanations[0]).toBe(
      'We can\'t send "£60" because only the price on the quote can be sent.',
    );
    expect(blocked.explanations).toContain(
      'We can\'t send "cash" because the customer pays Handy, not you directly.',
    );
    expect(blocked.explanations.join(' ')).not.toMatch(/ben|held for/i);
    expect(providers.messaging.sent).toHaveLength(before);
    expect(JSON.stringify(blocked)).not.toContain(seeded.first.contractorPhone);
  });

  it('refuses typed words once WhatsApp is shut, and sends a quick message as that template', async () => {
    const shut = new Date(opened.getTime() + DAY + 60 * 60 * 1000);
    const before = providers.messaging.sent.length;
    const typed = await post(
      seeded.first.jobId,
      { text: 'See you shortly.', idempotencyKey: 'msg-shut' },
      'handyman',
      { providers, now: shut },
    );
    expect(typed.status).toBe(200);
    expect(HandymanMessageResult.parse(await typed.json())).toMatchObject({
      outcome: 'blocked',
      explanations: [
        'WhatsApp is closed until they message. Pick a quick message. A message you type does not go by text instead.',
      ],
    });
    expect(providers.messaging.sent).toHaveLength(before);

    const preset = await post(
      seeded.first.jobId,
      { preset: 'on_my_way', text: 'I can do it for £60', idempotencyKey: 'msg-preset' },
      'handyman',
      { providers, now: shut },
    );
    const sent = HandymanMessageResult.parse(await preset.json());
    expect(sent).toMatchObject({
      outcome: 'sent',
      channel: 'whatsapp',
      body: 'On my way.',
      fellBackToSms: false,
    });
    expect(providers.messaging.sent.at(-1)).toMatchObject({
      channel: 'whatsapp',
      from: seeded.first.businessPhone,
      body: 'On my way.',
      template: { id: 'on_my_way' },
    });
  });

  it('falls back to SMS when she is not on WhatsApp', async () => {
    providers.messaging.failNext('whatsapp', seeded.first.customerPhone, 63003);
    const response = await post(
      seeded.first.jobId,
      { text: 'The isolator is the red one.', idempotencyKey: 'msg-fallback' },
      'handyman',
      { providers },
    );
    const sent = HandymanMessageResult.parse(await response.json());
    expect(sent).toMatchObject({ outcome: 'sent', channel: 'sms', fellBackToSms: true });
    expect(providers.messaging.sent.at(-1)).toMatchObject({
      channel: 'sms',
      from: seeded.first.businessPhone,
      to: seeded.first.customerPhone,
      body: 'The isolator is the red one.',
    });
  });

  it('refuses the wrong person, a bad body, a missing sender, and a job that is not his', async () => {
    expect(
      (await post(seeded.first.jobId, { text: 'Morning', idempotencyKey: 'x' }, 'operator', { providers }))
        .status,
    ).toBe(403);
    expect(
      (await post(fixtures.jobs.doors, { text: 'Morning', idempotencyKey: 'x' }, 'handyman', { providers }))
        .status,
    ).toBe(404);
    expect(
      (await post(seeded.second.jobId, { text: 'Morning', idempotencyKey: 'x' }, 'handyman', { providers }))
        .status,
    ).toBe(404);
    expect(
      (await post('not-a-uuid', { text: 'Morning', idempotencyKey: 'x' }, 'handyman', { providers })).status,
    ).toBe(404);
    expect((await post(seeded.first.jobId, { text: 'Morning' }, 'handyman', { providers })).status).toBe(400);
    expect((await post(seeded.first.jobId, {}, 'handyman', { providers, raw: 'not json' })).status).toBe(400);
    expect(
      (await post(seeded.first.jobId, { preset: 'nope', idempotencyKey: 'x' }, 'handyman', { providers }))
        .status,
    ).toBe(400);
    const unavailable = await post(seeded.first.jobId, { text: 'Morning', idempotencyKey: 'no-provider' });
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({ error: 'unavailable' });
    const anonymous = await app({ providers }).request(`${ORIGIN}/v1/jobs/${seeded.first.jobId}/messages`, {
      method: 'POST',
      headers: { [BUSINESS_HEADER]: seeded.first.businessId, 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Morning', idempotencyKey: 'x' }),
    });
    expect(anonymous.status).toBe(401);
    expect(
      (await post(seeded.first.jobId, { text: 'Morning', idempotencyKey: 'x' }, 'stranger', { providers }))
        .status,
    ).toBe(401);
  });
});
