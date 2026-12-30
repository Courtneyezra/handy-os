/**
 * Intent: the captain's direction that the agent does outreach and a person only names who to reach
 * (HAO-1113 piece 7; the partner and referral journeys ticked on HAO-1128). Staff who may reply to
 * customers name a partner or a friend a customer asked us to contact; a handyman may not; one
 * business cannot name a referrer from another; and an address the business already holds is refused.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API_ROUTES, BUSINESS_HEADER, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin, type AuthIdentity } from '@handy-os/identity';
import { createApp } from '../app';
import type { Auth } from '../auth';

const NOW = new Date('2027-06-08T10:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
let t: TestDatabase;
let seeded: SeededBusinesses;
let auth: Auth;

const identity = (subject: string): AuthIdentity => ({
  provider: 'clerk',
  subject,
  expiresAt: new Date(NOW.getTime() + 3_600_000),
});

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await withBusiness(t.db, seeded.first, async (scope) => {
    for (const [partyId, subject] of [
      [seeded.first.parties.operator, 'user_ben'],
      [seeded.first.parties.contractor, 'user_handyman'],
    ] as const)
      await linkLogin(scope, { partyId, provider: 'clerk', subject, by: systemActor('test') });
  });
  auth = {
    db: t.db,
    provider: createStubAuthProvider({
      operator: identity('user_ben'),
      contractor: identity('user_handyman'),
    }),
    clerkWebhookSigningSecret: null,
    now: () => NOW,
  };
}, 180_000);
afterAll(() => t.close());

const name = (as: string, body: unknown) =>
  createApp({ auth }).request(`${ORIGIN}${API_ROUTES.outreachProspect.path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${as}`,
      [BUSINESS_HEADER]: seeded.first.businessId,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
const started = () =>
  t.admin<{ payload: { kind: string; referredByPartyId?: string }; actor: string }>(
    `select payload, actor from events where business_id = $1 and type = 'outreach.prospect_added' order by seq`,
    [seeded.first.businessId],
  );

describe('naming a prospect', () => {
  it('lets Ben name a letting agent, who becomes a partner prospect under his name', async () => {
    const res = await name('operator', {
      kind: 'partner',
      name: 'Priya Nair',
      email: 'priya@nair.example.invalid',
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, partyId: expect.any(String) });
    const [event] = await started();
    expect(event).toMatchObject({
      payload: { kind: 'partner' },
      actor: `party:${seeded.first.parties.operator}`,
    });
  });

  it('records a friend a customer referred with the customer who asked, and refuses one with no customer', async () => {
    const friend = {
      kind: 'referral',
      name: 'Sam Okafor',
      email: 'sam@friends.example.invalid',
    };
    expect(await (await name('operator', friend)).json()).toEqual({ ok: false, refusal: 'referrer_needed' });
    const res = await name('operator', { ...friend, referredByPartyId: seeded.first.parties.customer });
    expect(await res.json()).toEqual({ ok: true, partyId: expect.any(String) });
    expect((await started()).at(-1)?.payload).toEqual({
      kind: 'referral',
      referredByPartyId: seeded.first.parties.customer,
    });
  });

  it('refuses an address the business already holds, and a referrer from the other business', async () => {
    expect(
      await (
        await name('operator', { kind: 'partner', name: 'Dana', email: seeded.first.customerEmail })
      ).json(),
    ).toEqual({ ok: false, refusal: 'already_known' });
    expect(
      await (
        await name('operator', {
          kind: 'referral',
          name: 'Lee',
          email: 'lee@friends.example.invalid',
          referredByPartyId: seeded.second.parties.customer,
        })
      ).json(),
    ).toEqual({ ok: false, refusal: 'referrer_unknown' });
  });

  it('refuses a handyman, and a body naming a kind outreach does not take', async () => {
    const body = { kind: 'partner', name: 'Priya', email: 'p2@nair.example.invalid' };
    expect((await name('contractor', body)).status).toBe(403);
    expect((await name('operator', { ...body, kind: 'win_back' })).status).toBe(400);
  });
});
