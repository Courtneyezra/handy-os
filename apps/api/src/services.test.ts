/**
 * The Services chip's route: HAO-753 piece 2. The levels are the alarms' own (Twilio 5 and 20,
 * Deepgram 3 and 10, OpenRouter 3 and 10); a read is reused for 5 minutes; Ben and the founder see
 * it and a handyman does not. Invented people only.
 */
import { BalanceReadError } from '@handy-os/comms';
import { BUSINESS_HEADER } from '@handy-os/contracts';
import { createTestDatabase, seedTestBusinesses, type TestDatabase } from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createApp } from './app';
import { servicesReader, stateOf } from './views/services';

let t: TestDatabase;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;
const NOW = new Date('2026-12-09T09:00:00Z');

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  const by = systemActor('services-test');
  for (const [who, partyId] of [
    ['ben', seeded.first.parties.operator],
    ['hank', seeded.first.parties.contractor],
  ] as const)
    await withBusiness(t.db, seeded.first, (scope) =>
      linkLogin(scope, { partyId, provider: 'clerk', subject: `user_${who}`, by }),
    );
}, 120_000);
afterAll(() => t?.close());

const get = (
  who: 'ben' | 'hank',
  now: Date,
  readers: Record<string, () => Promise<{ amount: number; currency: string }>>,
) =>
  createApp({
    serviceReaders: readers,
    auth: {
      db: t.db,
      now: () => now,
      clerkWebhookSigningSecret: null,
      provider: createStubAuthProvider({
        [who]: { provider: 'clerk', subject: `user_${who}`, expiresAt: new Date(now.getTime() + 86_400_000) },
      }),
    },
  }).request('https://api.handy-os.example.invalid/v1/desk/services', {
    headers: { authorization: `Bearer ${who}`, [BUSINESS_HEADER]: seeded.first.businessId },
  });

it('reads state from each service’s own levels, and zero as out', () => {
  expect(stateOf('Twilio', { amount: 25, currency: 'USD' })).toBe('fine');
  expect(stateOf('Twilio', { amount: 19.99, currency: 'USD' })).toBe('low');
  expect(stateOf('Twilio', { amount: 4.5, currency: 'USD' })).toBe('very_low');
  expect(stateOf('Deepgram', { amount: 9, currency: 'USD' })).toBe('low');
  expect(stateOf('OpenRouter', { amount: 2, currency: 'USD' })).toBe('very_low');
  expect(stateOf('OpenRouter', { amount: 0, currency: 'USD' })).toBe('out');
});

it('answers Ben with each balance, a suspended account as out and an unreachable one as cannot_read', async () => {
  const response = await get('ben', NOW, {
    Twilio: async () => {
      throw new BalanceReadError('suspended', 20005, 401);
    },
    OpenRouter: async () => ({ amount: 7.5, currency: 'USD' }),
    Deepgram: async () => {
      throw new BalanceReadError('timeout');
    },
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    services: Array<Record<string, unknown>>;
    billedByPlan: string[];
  };
  expect(body.services.map(({ name, state, amount }) => ({ name, state, amount }))).toEqual([
    { name: 'Twilio', state: 'out', amount: null },
    { name: 'OpenRouter', state: 'low', amount: 7.5 },
    { name: 'Deepgram', state: 'cannot_read', amount: null },
  ]);
  expect(body.billedByPlan).toContain('Stripe');
  expect(body.billedByPlan).not.toContain('Twilio');
});

it('refuses a handyman', async () => {
  expect((await get('hank', NOW, {})).status).toBe(403);
});

it('reads the providers once in 5 minutes and again after', async () => {
  const read = vi.fn(async () => ({ amount: 50, currency: 'USD' }));
  let now = NOW;
  const view = servicesReader({ Twilio: read }, () => now);
  await view();
  now = new Date(NOW.getTime() + 4 * 60_000);
  await view();
  expect(read).toHaveBeenCalledTimes(1);
  now = new Date(NOW.getTime() + 5 * 60_000);
  await view();
  expect(read).toHaveBeenCalledTimes(2);
});
