/**
 * Intent (ruling 141, "the delay rule"): when our own delay lapsed a quote, Ben issues it again at the
 * price it had, and the record says who did it and why. The customer's own refresh stays at five per
 * cent more (ruling 142). An embedded Postgres, a stand-in login provider, no model call.
 */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { API_ROUTES, BUSINESS_HEADER, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  snapshotTestDatabase,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { loadQuoteForJob, recordQuoteOpened, reissueQuote } from '@handy-os/quoting';
import { createApp } from './app';
import type { Auth } from './auth';
import { seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';

const NOW = new Date('2026-12-01T10:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
const hoursOn = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000);

let t: TestDatabase;
let business: SeededBusiness;
let auth: Auth;
let now: Date;
let reset: () => Promise<void>;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  await withBusiness(t.db, business, (scope) =>
    linkLogin(scope, {
      partyId: business.parties.operator,
      provider: 'clerk',
      subject: 'user_reissueoperator',
      by: systemActor('test'),
    }),
  );
  auth = {
    db: t.db,
    provider: createStubAuthProvider({
      operator: {
        provider: 'clerk',
        subject: 'user_reissueoperator',
        expiresAt: new Date(NOW.getTime() + 30 * 24 * 3_600_000),
      },
    }),
    clerkWebhookSigningSecret: null,
    now: () => now,
  };
  reset = await snapshotTestDatabase(t);
}, 180_000);
beforeEach(async () => {
  await reset();
  now = NOW;
});
afterAll(() => t.close());

const reissueHeld = (jobId: string) =>
  createApp({ auth }).request(`${ORIGIN}${API_ROUTES.deskReissueQuoteHeld.path.replace(':jobId', jobId)}`, {
    method: 'POST',
    headers: {
      authorization: 'Bearer operator',
      [BUSINESS_HEADER]: business.businessId,
      'content-type': 'application/json',
    },
    body: '{}',
  });

async function openedQuote() {
  const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
  const fixture = await seedQuoteFixture(t.db, business, { handyman });
  await withBusiness(t.db, business, async (scope) => {
    const current = (await loadQuoteForJob(scope, fixture.jobId))!.current!;
    await recordQuoteOpened(scope, current, NOW);
  });
  return fixture;
}

const current = (jobId: string) =>
  withBusiness(t.db, business, async (scope) => (await loadQuoteForJob(scope, jobId))!.current!);

it('reissues a lapsed quote at the price that lapsed, as Ben', async () => {
  const fixture = await openedQuote();
  const before = await current(fixture.jobId);
  now = hoursOn(49);
  const response = await reissueHeld(fixture.jobId);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    jobId: fixture.jobId,
    versionId: expect.any(String),
    kind: 'held',
    previousTotalPence: before.totalPence,
    totalPence: before.totalPence,
  });
  const after = await current(fixture.jobId);
  expect(after).toMatchObject({
    totalPence: before.totalPence,
    reissueKind: 'held',
    createdBy: `party:${business.parties.operator}`,
  });
});

it('refuses a quote whose price still stands, and one already reissued and renewed', async () => {
  const fixture = await openedQuote();
  now = hoursOn(1);
  expect((await reissueHeld(fixture.jobId)).status).toBe(409);
  now = hoursOn(49);
  expect((await reissueHeld(fixture.jobId)).status).toBe(200);
  const first = await current(fixture.jobId);
  await withBusiness(t.db, business, (scope) => recordQuoteOpened(scope, first, hoursOn(49)));
  now = hoursOn(49 + 49);
  expect((await reissueHeld(fixture.jobId)).status).toBe(200);
  const renewed = await current(fixture.jobId);
  expect(renewed.reissueKind).toBe('renewal');
  await withBusiness(t.db, business, (scope) => recordQuoteOpened(scope, renewed, hoursOn(98)));
  now = hoursOn(98 + 49);
  expect((await reissueHeld(fixture.jobId)).status).toBe(409);
});

it('keeps the customer refresh at five per cent more', async () => {
  const fixture = await openedQuote();
  const before = await current(fixture.jobId);
  now = hoursOn(49);
  const made = await reissueQuote(t.db, business, { versionId: before.id, by: systemActor('test') }, now);
  expect(made.kind).toBe('uplift');
  expect(made.totalPence).toBeGreaterThan(before.totalPence);
});
