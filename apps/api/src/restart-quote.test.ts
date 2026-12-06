// Intent: the captain's ask of 6 Dec 2026 for a way to restart the quote draft of a customer an
// earlier fault left waiting. The route only queues one restart for a job of the business, for
// someone who may approve quotes; it sends nothing and calls no model.
import { API_ROUTES, BUSINESS_HEADER, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { addTestHandyman, addTestJob } from '@handy-os/orchestration/testing';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createApp } from './app';

const NOW = new Date('2026-12-06T10:00:00Z');
const FAR = new Date('2099-01-01');
let t: TestDatabase;
let seeded: SeededBusinesses;
let handyman: string;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  handyman = await addTestHandyman(t.db, seeded.first, { skills: ['general'], radiusMiles: 15, now: NOW });
  await withBusiness(t.db, seeded.first, (scope) =>
    linkLogin(scope, { partyId: handyman, provider: 'clerk', subject: handyman, by: systemActor('test') }),
  );
}, 120_000);
afterAll(() => t.close());

const restart = (jobId: string, who: string) =>
  createApp({
    auth: {
      db: t.db,
      provider: createStubAuthProvider({
        operator: { provider: 'clerk', subject: seeded.first.operatorLogin.subject, expiresAt: FAR },
        handyman: { provider: 'clerk', subject: handyman, expiresAt: FAR },
      }),
      clerkWebhookSigningSecret: null,
      now: () => NOW,
    },
  }).request(API_ROUTES.deskRestartQuote.path.replace(':jobId', jobId), {
    method: 'POST',
    headers: {
      authorization: `Bearer ${who}`,
      [BUSINESS_HEADER]: seeded.first.businessId,
      'content-type': 'application/json',
    },
    body: '{}',
  });

const restarts = async (jobId: string) =>
  (
    await t.admin<{ n: string }>(
      "select count(*) as n from queue.jobs where type = 'quote.restart' and payload->>'jobId' = $1",
      [jobId],
    )
  )[0]!.n;

it('queues one restart for the operator, however often they press it, and sends nothing', async () => {
  const jobId = await addTestJob(t.db, seeded.first, {
    customerPartyId: seeded.first.parties.customer,
    skills: ['general'],
    postcode: 'NG1 1AA',
    priced: false,
  });
  const outbound = async () =>
    (await t.admin<{ n: number }>("select count(*) as n from turns where direction = 'outbound'"))[0]!.n;
  const before = await outbound();
  for (let press = 0; press < 2; press++) {
    const response = await restart(jobId, 'operator');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ queued: true });
  }
  expect(await restarts(jobId)).toBe(1);
  expect(await outbound()).toBe(before);
});

it('refuses a handyman and a job that is not in the business', async () => {
  const jobId = await addTestJob(t.db, seeded.first, {
    customerPartyId: seeded.first.parties.customer,
    skills: ['general'],
    postcode: 'NG1 1AA',
    priced: false,
  });
  expect((await restart(jobId, 'handyman')).status).toBe(403);
  expect(await restarts(jobId)).toBe(0);
  expect((await restart('00000000-0000-4000-8000-000000000000', 'operator')).status).toBe(404);
});
