/**
 * The dead-letter route: the operator sees the work the worker gave up on for their business and
 * no other, a handyman cannot read it, and a job still being tried is not on it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API_ROUTES, BUSINESS_HEADER, systemActor } from '@handy-os/contracts';
import { enqueueJob, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin, type AuthIdentity } from '@handy-os/identity';
import { createApp } from './app';
import type { Auth } from './auth';

const NOW = new Date('2026-10-06T10:00:00Z');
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
  const by = systemActor('test');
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
  });
  auth = {
    db: t.db,
    provider: createStubAuthProvider({ operator: identity('user_ben'), handyman: identity('user_handy') }),
    clerkWebhookSigningSecret: null,
    now: () => NOW,
  };
  // Two jobs of the first business, one of them dead; one dead job of the second.
  const queue = (business: typeof seeded.first, key: string) =>
    withBusiness(t.db, business, (scope) =>
      enqueueJob(scope, {
        type: 'checkout.expire',
        payload: { checkoutId: business.offerId },
        dedupeKey: key,
        maxAttempts: 3,
      }),
    );
  await queue(seeded.first, 'dead-letters:dead');
  await queue(seeded.first, 'dead-letters:pending');
  await queue(seeded.second, 'dead-letters:other');
  await t.admin(
    `update queue.jobs set status = 'dead', attempts = 3, last_error = 'TypeError: no such checkout', finished_at = $1 where dedupe_key in ('dead-letters:dead', 'dead-letters:other')`,
    [NOW],
  );
}, 180_000);
afterAll(() => t.close());

const ask = (as: string | null, business = seeded.first) =>
  createApp({ auth }).request(`${ORIGIN}${API_ROUTES.deskDeadLetters.path}`, {
    headers: { ...(as ? { authorization: `Bearer ${as}` } : {}), [BUSINESS_HEADER]: business.businessId },
  });

describe('GET /v1/desk/queue/dead', () => {
  it("lists the dead work of the business, newest first, in the contract's shape", async () => {
    const response = await ask('operator');
    expect(response.status).toBe(200);
    const view = API_ROUTES.deskDeadLetters.response.parse(await response.json());
    expect(view.jobs).toHaveLength(1);
    expect(view.jobs[0]).toMatchObject({
      type: 'checkout.expire',
      payload: { checkoutId: seeded.first.offerId },
      attempts: 3,
      maxAttempts: 3,
      lastError: 'TypeError: no such checkout',
      diedAt: NOW.toISOString(),
    });
  });

  it("is the operator's to read and nobody else's", async () => {
    expect((await ask('handyman')).status).toBe(403);
    expect((await ask(null)).status).toBe(401);
  });
});
