/**
 * The desk's reads under the report that "Could not load what needs you" most of the time and Ben
 * had to try again and wait (2 Dec 2026). They locked jobs and customers, each in its own order, so
 * the reads one screen opens together deadlocked; and they asked the database about one job and one
 * waiting quote at a time.
 *
 * A private real PostgreSQL, because the embedded one has a single session. Invented people only.
 */
import { randomUUID } from 'node:crypto';
import { API_ROUTES, BUSINESS_HEADER, ExceptionsView, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import { realPostgres, seedTestBusinesses, type RealPostgres } from '@handy-os/db/testing';
import { openEnquiryJob } from '@handy-os/desk';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { assignLead, watchUnsentQuotes } from '@handy-os/orchestration';
import { priceTestJob } from '@handy-os/quoting/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createApp } from './app';
import { seedDashboardFixtures } from './fixtures';
import { deskJobs, exceptionsQueue } from './views/desk';

// Drafts are dated by the database's clock, and are carded once they have stood two days.
const NOW = new Date(Date.now() + 4 * 86_400_000);
const BY = systemActor('desk-reads-test');
let t: RealPostgres;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;

/** Quoted jobs a handyman holds, each with a draft nobody sent, on Ben's queue. */
async function waitingQuotes(count: number) {
  for (let i = 0; i < count; i += 1)
    await withBusiness(t.db, seeded.first, async (scope) => {
      const party = randomUUID();
      await scope.tx.insert(schema.parties).values({
        id: party,
        businessId: scope.businessId,
        kind: 'person',
        displayName: 'Invented Customer',
        createdFrom: 'seed',
      });
      await appendEvent(scope, {
        type: 'party.created',
        actor: BY,
        subjectId: party,
        payload: { kind: 'person', createdFrom: 'seed' },
        idempotencyKey: `desk-reads:${party}`,
        partyId: party,
      });
      const { jobId } = await openEnquiryJob(scope, { customerPartyId: party, by: BY });
      await priceTestJob(scope, jobId);
      await assignLead(scope, { jobId, contractorPartyId: seeded.first.parties.contractor, by: BY }, NOW);
    });
  await watchUnsentQuotes(t.db, seeded.first, { now: NOW });
}

beforeAll(async () => {
  t = await realPostgres();
  seeded = await seedTestBusinesses(t.db);
  await seedDashboardFixtures(t.db, seeded.first, NOW);
  await withBusiness(t.db, seeded.first, (scope) =>
    linkLogin(scope, {
      partyId: seeded.first.parties.operator,
      provider: 'clerk',
      subject: 'user_ben',
      by: BY,
    }),
  );
  await waitingQuotes(2);
}, 120_000);
afterAll(() => t?.close());

const get = (path: string) =>
  createApp({
    photos: memoryObjectStore(),
    auth: {
      db: t.db,
      now: () => NOW,
      clerkWebhookSigningSecret: null,
      provider: createStubAuthProvider({
        ben: { provider: 'clerk', subject: 'user_ben', expiresAt: new Date(NOW.getTime() + 86_400_000) },
      }),
    },
  }).request(`https://api.handy-os.example.invalid${path}`, {
    headers: { authorization: 'Bearer ben', [BUSINESS_HEADER]: seeded.first.businessId },
  });

const waitingOnALock = async () =>
  (
    await t.admin<{ n: number }>(
      "select count(*)::int n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
    )
  )[0]!.n > 0;

it.each(['deskExceptions', 'deskHome', 'deskJobs', 'deskBrief'] as const)(
  '%s answers while another request holds the jobs and customers',
  async (route) => {
    let release!: () => void;
    const released = new Promise<void>((done) => (release = done));
    let taken!: () => void;
    const holding = new Promise<void>((done) => (taken = done));
    // EXCLUSIVE lets a plain read through and makes every row lock and write wait.
    const holder = withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx.execute(sql`lock table jobs, parties in exclusive mode`);
      taken();
      await released;
    });
    await holding;
    let status: number | undefined;
    const read = Promise.resolve(get(API_ROUTES[route].path)).then((response) => (status = response.status));
    let waited = false;
    try {
      while (status === undefined && !(waited = await waitingOnALock()));
    } finally {
      release();
      await Promise.all([holder, read]);
    }
    expect({ waited, status }).toEqual({ waited: false, status: 200 });
  },
);

it('asks the database no more for the queue or the jobs list when more quotes wait', async () => {
  const selects = (read: (scope: BusinessScope) => Promise<unknown>) =>
    withBusiness(t.db, seeded.first, async (scope) => {
      const spy = vi.spyOn(scope.tx, 'select');
      await read(scope);
      return spy.mock.calls.length;
    });
  const queue = (scope: BusinessScope) => exceptionsQueue(scope, NOW);
  const jobs = (scope: BusinessScope) =>
    deskJobs(scope, {
      businessId: seeded.first.businessId,
      partyId: seeded.first.parties.operator,
      roles: ['operator'],
    });
  const carded = async () =>
    ExceptionsView.parse(await (await get(API_ROUTES.deskExceptions.path)).json()).items.filter(
      (item) => item.kind === 'held' && item.reason === 'quote_not_sent' && item.unsentQuote,
    ).length;
  const before = { cards: await carded(), queue: await selects(queue), jobs: await selects(jobs) };
  await waitingQuotes(4);
  expect(await carded()).toBe(before.cards + 4);
  expect({ queue: await selects(queue), jobs: await selects(jobs) }).toEqual({
    queue: before.queue,
    jobs: before.jobs,
  });
});
