// Intent (the approved perks answer, "Book again in one tap", and the review's finding that two taps at
// once made two jobs): the portal and the job link tapped together open exactly one repeat. Real
// PostgreSQL, because the two taps are two sessions; the single-connection test database cannot overlap them.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startBookAgain, type BookAgainResult } from '@handy-os/comms';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type Database } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { keepJobInPortal } from '@handy-os/identity';
import { and, eq } from 'drizzle-orm';

const NOW = new Date('2026-10-06T12:00:00Z');
let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await realPostgres('book_again_at_once');
  business = (await seedTestBusinesses(t.db)).first;
  const by = systemActor('test');
  await withBusiness(t.db, business, async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({ stage: 'done' })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, business.jobId)));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: by,
      subjectId: business.jobId,
      payload: { from: 'scoping', to: 'done' },
      idempotencyKey: `test:job.stage_changed:${business.jobId}:done`,
      jobId: business.jobId,
    });
    await keepJobInPortal(scope, { jobId: business.jobId, by, now: NOW, issueLink: false });
  });
}, 120_000);
afterAll(async () => t?.close());

function latch() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/** The database, with the first transaction held open after its work until `release`, uncommitted. */
function holdingFirstCommit(db: Database) {
  const reached = latch();
  const released = latch();
  let held = false;
  const holding = new Proxy(db, {
    get(target, key) {
      if (key === 'transaction')
        return (
          work: Parameters<Database['transaction']>[0],
          config?: Parameters<Database['transaction']>[1],
        ) =>
          target.transaction(async (tx) => {
            const result = await work(tx);
            if (!held) {
              held = true;
              reached.release();
              await released.promise;
            }
            return result;
          }, config);
      const value: unknown = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { db: holding, reached: reached.promise, release: released.release };
}

const blockedSessions = async () =>
  (
    await t.admin<{ n: number }>(
      'select count(*)::int n from pg_stat_activity where datname=current_database() and cardinality(pg_blocking_pids(pid))>0',
    )
  )[0]!.n;

it('opens one repeat, one turn and no second job when two taps arrive together', async () => {
  const tap = (db: Database) =>
    withBusiness(db, business, (scope) =>
      startBookAgain(scope, {
        partyId: business.parties.customer,
        fromJobId: business.jobId,
        note: 'Again please',
        now: NOW,
      }),
    );
  const holding = holdingFirstCommit(t.db);
  const first = tap(holding.db);
  await Promise.race([holding.reached, first]);
  const second = tap(t.db);
  try {
    // The second tap reached the customer's row while the first had not committed, and waits for it.
    await expect.poll(blockedSessions, { timeout: 10_000, interval: 25 }).toBeGreaterThan(0);
  } finally {
    holding.release();
  }
  const answers: BookAgainResult[] = await Promise.all([first, second]);

  expect(answers.map((answer) => answer.outcome)).toEqual(['started', 'started']);
  const created = answers.filter((answer) => answer.outcome === 'started' && answer.created);
  expect(created).toHaveLength(1);
  const repeats = await t.admin<{ id: string }>(
    "select id from jobs where business_id = $1 and scope ? 'repeatJobId'",
    [business.businessId],
  );
  expect(repeats).toHaveLength(1);
  const turns = await t.admin<{ n: number }>(
    "select count(*)::int n from turns where business_id = $1 and job_id = $2 and channel = 'form'",
    [business.businessId, repeats[0]!.id],
  );
  expect(turns[0]!.n).toBe(1);
});
