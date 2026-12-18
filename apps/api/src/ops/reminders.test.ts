/**
 * The Offers page's seasonal reminders. Intent: the approved perks answer, reminders "drafted for the
 * founder's yes as other offers are": every reminder starts as a draft that sends to no one, the founder
 * and Ben approve or pause one, the setting's version records who said yes, and nobody else may.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  systemActor,
  type ApiRouteKey,
  type DeskRemindersView,
} from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin, type AuthIdentity } from '@handy-os/identity';
import { approvedReminders } from '@handy-os/quoting';
import { createApp } from '../app';
import type { Auth } from '../auth';

const NOW = new Date('2026-12-08T10:00:00Z');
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
      [seeded.first.parties.owner, 'user_owner'],
      [seeded.first.parties.admin, 'user_admin'],
      [seeded.first.parties.operator, 'user_operator'],
      [seeded.first.parties.contractor, 'user_handy'],
    ] as const)
      await linkLogin(scope, { partyId, provider: 'clerk', subject, by: systemActor('test') });
  });
  auth = {
    db: t.db,
    provider: createStubAuthProvider({
      owner: identity('user_owner'),
      admin: identity('user_admin'),
      operator: identity('user_operator'),
      handyman: identity('user_handy'),
    }),
    clerkWebhookSigningSecret: null,
    now: () => NOW,
  };
}, 180_000);
afterAll(() => t.close());

const ask = (key: ApiRouteKey, as: string, params: Record<string, string> = {}, body?: unknown) => {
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
    ...(post ? { body: JSON.stringify(body ?? {}) } : {}),
  });
};
const autumn = (view: DeskRemindersView) => view.reminders.find((r) => r.key === 'autumn-draughts')!;

describe('the seasonal reminders', () => {
  it('lists four drafts that send to no one, approves one on the founder’s yes and pauses it again', async () => {
    const listed = (await (await ask('deskReminders', 'owner')).json()) as DeskRemindersView;
    expect(listed.reminders.map((r) => [r.key, r.status])).toEqual([
      ['spring-outdoors', 'draft'],
      ['summer-doors-windows', 'draft'],
      ['autumn-draughts', 'draft'],
      ['winter-pipes', 'draft'],
    ]);
    expect(await withBusiness(t.db, seeded.first, (scope) => approvedReminders(scope))).toEqual([]);

    const approved = await ask(
      'deskReminderDecide',
      'owner',
      { key: 'autumn-draughts' },
      { decision: 'approve' },
    );
    expect(approved.status).toBe(200);
    expect(autumn((await approved.json()) as DeskRemindersView).status).toBe('approved');
    const sendable = await withBusiness(t.db, seeded.first, (scope) => approvedReminders(scope));
    expect(sendable.map((r) => [r.key, r.approvedBy])).toEqual([
      ['autumn-draughts', `party:${seeded.first.parties.owner}`],
    ]);
    const versions = await t.admin(
      `select v.id from setting_versions v where v.business_id = $1 and v.key = 'marketing.reminders'`,
      [seeded.first.businessId],
    );
    expect(versions).toHaveLength(1);

    const paused = await ask(
      'deskReminderDecide',
      'owner',
      { key: 'autumn-draughts' },
      { decision: 'pause' },
    );
    expect(autumn((await paused.json()) as DeskRemindersView).status).toBe('paused');
    expect(await withBusiness(t.db, seeded.first, (scope) => approvedReminders(scope))).toEqual([]);
  });

  // Intent: the review's finding that Ben holds offers.manage but a reminder is the founder's yes alone.
  it('lets the office read the reminders but never approve or pause one: that is the founder’s', async () => {
    expect((await ask('deskReminders', 'operator')).status).toBe(200);
    const refused = await ask(
      'deskReminderDecide',
      'operator',
      { key: 'winter-pipes' },
      { decision: 'approve' },
    );
    expect(refused.status).toBe(403);
    const listed = (await (await ask('deskReminders', 'owner')).json()) as DeskRemindersView;
    expect(listed.reminders.find((r) => r.key === 'winter-pipes')!.status).toBe('draft');
  });

  it('says whether the message template is set up, so an approved reminder is not mistaken for a live one', async () => {
    const listed = (await (await ask('deskReminders', 'owner')).json()) as DeskRemindersView;
    expect(listed.templateConfigured).toBe(false);
  });

  it('refuses an unknown reminder, a bad decision, and anyone without the offers capability', async () => {
    expect(
      (await ask('deskReminderDecide', 'owner', { key: 'no-such-one' }, { decision: 'approve' })).status,
    ).toBe(404);
    expect(
      (await ask('deskReminderDecide', 'owner', { key: 'autumn-draughts' }, { decision: 'send' })).status,
    ).toBe(400);
    for (const as of ['admin', 'handyman']) {
      expect((await ask('deskReminders', as)).status).toBe(403);
      expect(
        (await ask('deskReminderDecide', as, { key: 'autumn-draughts' }, { decision: 'approve' })).status,
      ).toBe(403);
    }
  });
});
