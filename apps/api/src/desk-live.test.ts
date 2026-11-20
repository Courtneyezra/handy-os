/**
 * The live pipeline (`GET /v1/desk/live`): customer conversations in play, newest activity first,
 * with how far each has got and who is answering. An embedded Postgres with two businesses, the
 * dashboard fixtures, a fresh enquiry and quotes in flight. Every person here is invented.
 */
import { randomUUID } from 'node:crypto';
import { API_ROUTES, BUSINESS_HEADER, DeskLiveView, systemActor } from '@handy-os/contracts';
import { receiveMessage } from '@handy-os/comms';
import { withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { seedDashboardFixtures } from './fixtures';

/** Wednesday 7 October 2026, 11:00 in the UK. */
const NOW = new Date('2026-10-07T10:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
const by = systemActor('desk-live-test');

let t: Awaited<ReturnType<typeof createTestDatabase>>;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;
let enquiry: string;

const LOGINS = ['ben', 'handyman', 'customer'] as const;
type Login = (typeof LOGINS)[number];

const app = () =>
  createApp({
    photos: memoryObjectStore(),
    auth: {
      db: t.db,
      now: () => NOW,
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
  });

const read = (as: Login) =>
  app().request(`${ORIGIN}${API_ROUTES.deskLive.path}`, {
    headers: { authorization: `Bearer ${as}`, [BUSINESS_HEADER]: seeded.first.businessId },
  });

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await seedDashboardFixtures(t.db, seeded.first, NOW);
  await seedDashboardFixtures(t.db, seeded.second, NOW);
  await withBusiness(t.db, seeded.first, async (scope) => {
    for (const [login, partyId] of Object.entries({
      ben: seeded.first.parties.operator,
      handyman: seeded.first.parties.contractor,
      customer: seeded.first.parties.customer,
    }))
      await linkLogin(scope, { partyId, provider: 'clerk', subject: `user_${login}`, by });
  });
  const turn = await receiveMessage(
    t.db,
    seeded.first,
    {
      channel: 'whatsapp',
      from: 'whatsapp:+447700900411',
      to: `whatsapp:${seeded.first.businessPhone}`,
      body: 'Hi, could you put a TV up on the wall this week?',
      profileName: 'Robin Example',
      providerMessageId: randomUUID(),
    },
    { now: () => new Date(NOW.getTime() - 5 * 60_000) },
  );
  if (turn.outcome !== 'recorded') throw new Error(turn.outcome);
  enquiry = turn.conversationId;
});

afterAll(() => t.close());

describe('the live pipeline', () => {
  it('lists customer conversations in play, newest activity first, a fresh enquiry among them', async () => {
    const response = await read('ben');
    expect(response.status).toBe(200);
    const view = DeskLiveView.parse(await response.json());
    expect(view.rows.length).toBeGreaterThan(1);
    const times = view.rows.map((row) => row.lastMessageAt);
    expect(times).toEqual([...times].sort().reverse());
    expect(view.rows.find((row) => row.conversationId === enquiry)).toMatchObject({
      conversationId: enquiry,
      jobId: null,
      customerName: 'Robin Example',
      stage: 'new',
      holder: 'desk',
      lastFrom: 'customer',
      newToday: true,
      quotePence: null,
    });
    // A drafted quote carries its amount.
    expect(view.rows.find((row) => row.stage === 'quote_drafted')).toMatchObject({
      quotePence: expect.any(Number),
    });
  });

  it('never lists a handyman’s or a staff member’s own thread, or another business’s', async () => {
    const view = DeskLiveView.parse(await (await read('ben')).json());
    const staff = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx.query.conversations.findMany({ columns: { id: true, partyId: true } }),
    );
    const ours = new Set(staff.map((row) => row.id));
    const notCustomers = new Set(
      staff
        .filter((row) =>
          [seeded.first.parties.contractor, seeded.first.parties.operator].includes(row.partyId),
        )
        .map((row) => row.id),
    );
    for (const row of view.rows) {
      expect(ours.has(row.conversationId)).toBe(true);
      expect(notCustomers.has(row.conversationId)).toBe(false);
    }
  });

  it('is Ben’s: a handyman or a customer cannot read it', async () => {
    expect((await read('handyman')).status).toBe(403);
    expect((await read('customer')).status).toBe(403);
  });
});
