/**
 * Ben's one-tap takeover and release (WP9, PRD.md requirement 11, non-negotiable 7): he takes a
 * customer's thread and a person holds it until he releases it, when it goes back to the assigned
 * handyman or, with no live job led, to the desk. A handyman cannot take a thread, and another
 * business's conversation is not there to take.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API_ROUTES, BUSINESS_HEADER, systemActor, type ApiRouteKey } from '@handy-os/contracts';
import { ensureConversation } from '@handy-os/comms';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createParty, createStubAuthProvider, linkLogin, type AuthIdentity } from '@handy-os/identity';
import { createApp } from '../app';
import type { Auth } from '../auth';

const NOW = new Date('2026-10-06T10:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
const by = systemActor('test');
let t: TestDatabase;
let seeded: SeededBusinesses;
let auth: Auth;
/** A customer with no job: a released thread of theirs goes back to the desk. */
let enquiryConversation: string;

const identity = (subject: string): AuthIdentity => ({
  provider: 'clerk',
  subject,
  expiresAt: new Date(NOW.getTime() + 3_600_000),
});

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await withBusiness(t.db, seeded.first, async (scope) => {
    await linkLogin(scope, {
      partyId: seeded.first.parties.operator,
      provider: 'clerk',
      subject: 'user_ben',
      by,
    });
    await linkLogin(scope, {
      partyId: seeded.first.parties.contractor,
      provider: 'clerk',
      subject: 'user_handy',
      by,
    });
    const partyId = await createParty(scope, { displayName: 'Imogen Testwell', createdFrom: 'staff', by });
    enquiryConversation = (await ensureConversation(scope, partyId, by)).conversationId;
  });
  auth = {
    db: t.db,
    provider: createStubAuthProvider({ operator: identity('user_ben'), handyman: identity('user_handy') }),
    clerkWebhookSigningSecret: null,
    now: () => NOW,
  };
}, 180_000);
afterAll(() => t.close());

const ask = (key: ApiRouteKey, params: Record<string, string>, as = 'operator') => {
  const route = API_ROUTES[key];
  const path = route.path.replace(/:([a-zA-Z]+)/g, (_, name: string) => params[name]!);
  const post = 'method' in route && route.method === 'POST';
  return createApp({ auth }).request(`${ORIGIN}${path}`, {
    method: post ? 'POST' : 'GET',
    headers: {
      authorization: `Bearer ${as}`,
      [BUSINESS_HEADER]: seeded.first.businessId,
      ...(post ? { 'content-type': 'application/json' } : {}),
    },
    ...(post ? { body: '{}' } : {}),
  });
};

describe('taking and releasing a thread', () => {
  it('holds the thread for Ben, then hands it to the assigned handyman', async () => {
    const conversationId = seeded.first.conversationId;
    const before = API_ROUTES.deskThread.response.parse(
      await (await ask('deskThread', { conversationId })).json(),
    );
    expect(before).toMatchObject({ conversationId, held: false });

    const taken = await ask('deskTakeThread', { conversationId });
    expect(taken.status).toBe(200);
    expect(API_ROUTES.deskTakeThread.response.parse(await taken.json())).toMatchObject({
      held: true,
      control: 'human',
      changed: true,
      since: NOW.toISOString(),
    });
    // One tap is enough; a second changes nothing.
    expect(await (await ask('deskTakeThread', { conversationId })).json()).toMatchObject({
      held: true,
      changed: false,
    });
    // The card knows the job: the same thread is found from it.
    expect(await (await ask('deskJobThread', { jobId: seeded.first.jobId })).json()).toMatchObject({
      conversationId,
      held: true,
    });

    const released = await ask('deskReleaseThread', { conversationId });
    expect(API_ROUTES.deskReleaseThread.response.parse(await released.json())).toMatchObject({
      held: false,
      // The seeded job is live and has a lead.
      control: 'handyman',
      changed: true,
    });
    expect(await (await ask('deskReleaseThread', { conversationId })).json()).toMatchObject({
      changed: false,
    });
  });

  it('hands a released enquiry back to the desk', async () => {
    await ask('deskTakeThread', { conversationId: enquiryConversation });
    const released = await (await ask('deskReleaseThread', { conversationId: enquiryConversation })).json();
    expect(released).toMatchObject({ held: false, control: 'desk', changed: true });
  });

  it("is Ben's to do, and only in his own business", async () => {
    const conversationId = seeded.first.conversationId;
    expect((await ask('deskTakeThread', { conversationId }, 'handyman')).status).toBe(403);
    expect((await ask('deskThread', { conversationId }, 'handyman')).status).toBe(403);
    const elsewhere = seeded.second.conversationId;
    expect((await ask('deskThread', { conversationId: elsewhere })).status).toBe(404);
    expect((await ask('deskTakeThread', { conversationId: elsewhere })).status).toBe(404);
    expect((await ask('deskTakeThread', { conversationId: 'not-a-uuid' })).status).toBe(404);
  });
});
