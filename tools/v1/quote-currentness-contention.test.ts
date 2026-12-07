import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import { seedTestBusinesses, type TestDatabase, type SeededBusiness } from '@handy-os/db/testing';
import { addTestJob } from '@handy-os/orchestration/testing';
import { loadQuoteForJob, loadCurrentQuoteVersions, assertQuoteScopeCurrent } from '@handy-os/quoting';
import {
  createFakeDocumentStore,
  createFakePaymentProvider,
  openCheckout,
  pricedLinesOfQuote,
} from '@handy-os/money';
import { quoteLinkPath, systemActor } from '@handy-os/contracts';
import { createQuotePageRoutes } from '@handy-os/api';
import { seedFixtureHandyman, seedQuoteFixture } from '@handy-os/api/testing';
import { realPostgres } from './postgres';

const NOW = new Date('2026-10-09T10:00:00Z');
const BY = systemActor('contention-test');
let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await realPostgres();
  business = (await seedTestBusinesses(t.db)).first;
}, 120000);
afterAll(async () => {
  await t?.close();
});
const latch = () => {
  let release!: () => void;
  const promise = new Promise<void>((done) => {
    release = done;
  });
  return { promise, release };
};

it.each(['single', 'bulk'] as const)(
  'orders %s quote-read/checkout locks behind approval without deadlock',
  async (kind) => {
    const jobId = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      skills: ['general'],
      priced: true,
    });
    const bookingId = randomUUID();
    await withBusiness(t.db, business, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ propertyId: business.propertyId })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        subjectId: jobId,
        actor: BY,
        payload: { scopeVersion: 1 },
        idempotencyKey: `test:${jobId}`,
        jobId,
      });
      await scope.tx.insert(schema.bookings).values({
        id: bookingId,
        businessId: scope.businessId,
        jobId,
        contractorPartyId: business.parties.contractor,
        status: 'held',
        slot: 'am',
        days: ['2026-10-12'],
        firstDay: '2026-10-12',
        lastDay: '2026-10-12',
        minutes: 60,
        heldBy: BY,
        heldAt: NOW,
        holdExpiresAt: new Date(NOW.getTime() + 1200000),
      });
      await appendEvent(scope, {
        type: 'booking.held',
        subjectId: bookingId,
        actor: BY,
        payload: {
          contractorPartyId: business.parties.contractor,
          day: '2026-10-12',
          slot: 'am',
          days: 1,
          holdExpiresAt: new Date(NOW.getTime() + 1200000).toISOString(),
        },
        idempotencyKey: `test:${bookingId}`,
        jobId,
      });
    });
    const version = (await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, jobId)))!.current!;
    const held = latch(),
      resume = latch();
    const approval = withBusiness(t.db, business, async (scope) => {
      await scope.tx.execute(sql`set local statement_timeout='10s'`);
      await scope.tx
        .select({ id: schema.jobs.id })
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)))
        .for('no key update');
      held.release();
      await resume.promise;
      await assertQuoteScopeCurrent(scope, version);
    });
    await held.promise;
    const checkout = withBusiness(t.db, business, async (scope) => {
      await scope.tx.execute(sql`set local statement_timeout='10s'`);
      const current =
        kind === 'single'
          ? (await loadQuoteForJob(scope, jobId))!.current!
          : (await loadCurrentQuoteVersions(scope, [jobId])).get(jobId)!;
      return openCheckout(
        scope,
        {
          jobId,
          quoteVersionId: current.id,
          lines: pricedLinesOfQuote(current.lines),
          bookingId,
          expiresAt: new Date(NOW.getTime() + 1200000),
          paymentOption: 'deposit_then_balance',
          by: BY,
        },
        NOW,
      );
    });
    try {
      await expect
        .poll(
          async () =>
            (
              await t.admin<{ n: number }>(
                'select count(*)::int n from pg_stat_activity where datname=current_database() and cardinality(pg_blocking_pids(pid))>0',
              )
            )[0]!.n,
          { timeout: 5000, interval: 25 },
        )
        .toBeGreaterThan(0);
    } finally {
      resume.release();
    }
    const outcomes = await Promise.allSettled([approval, checkout]);
    expect(outcomes.map((outcome) => outcome.status)).toEqual(['fulfilled', 'fulfilled']);
    const [row] = await t.admin('select status from checkouts where job_id=$1', [jobId]);
    expect(row).toEqual({ status: 'open' });
  },
);

// What a screen reads locks nothing: the reads one screen opens together deadlocked on these rows
// (the report that "Could not load what needs you", 2 Dec 2026).
it('neither waits for a held job nor holds one in a multi-job read', async () => {
  const ids = (
    await Promise.all(
      [1, 2].map(() =>
        addTestJob(t.db, business, {
          customerPartyId: business.parties.customer,
          skills: ['general'],
          priced: true,
        }),
      ),
    )
  ).sort();
  const lockJobs = async (scope: BusinessScope) => {
    await scope.tx.execute(sql`set local statement_timeout='5s'`);
    await scope.tx
      .select({ id: schema.jobs.id })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), inArray(schema.jobs.id, ids)))
      .for('update');
    await scope.tx
      .select({ id: schema.parties.id })
      .from(schema.parties)
      .where(
        and(
          eq(schema.parties.businessId, scope.businessId),
          eq(schema.parties.id, business.parties.customer),
        ),
      )
      .for('update');
  };
  const read = async (scope: BusinessScope) => {
    await scope.tx.execute(sql`set local statement_timeout='5s'`);
    return [...(await loadCurrentQuoteVersions(scope, ids)).keys()].sort();
  };
  // A writer holds the rows while the screen reads them.
  await withBusiness(t.db, business, async (writer) => {
    await lockJobs(writer);
    expect(await withBusiness(t.db, business, read)).toEqual(ids);
  });
  // A screen has read them and not yet finished while a writer takes them.
  await withBusiness(t.db, business, async (screen) => {
    expect(await read(screen)).toEqual(ids);
    await withBusiness(t.db, business, lockJobs);
  });
});

// A messaging app fetches a quote link for its preview, or the customer opens it, while another step
// has touched her row (an event naming her share-locks it until that step commits) and then locks the
// job. The link's read took the job and then waited on her row, so each waited on the other, and the
// link failed with a deadlock (the production error sweep, 7 Dec 2026, route quotes/link).
it.each([
  ['link', ''],
  ['preview picture', '/preview.png'],
])('opens the quote %s while a step that touched the customer locks the job', async (_, suffix) => {
  const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
  const { jobId, token } = await seedQuoteFixture(t.db, business, { handyman });
  const errors: unknown[] = [];
  const api = 'https://api.example.invalid';
  const routes = createQuotePageRoutes({
    db: t.db,
    payments: createFakePaymentProvider({ now: () => NOW }),
    documents: createFakeDocumentStore(),
    paymentWebhookSecretFor: () => null,
    publicBaseUrl: api,
    webBaseUrl: 'https://web.example.invalid',
    now: () => NOW,
    onError: (error) => errors.push(error),
  });
  const touched = latch(),
    toTheJob = latch();
  const step = withBusiness(t.db, business, async (scope) => {
    await scope.tx.execute(sql`set local statement_timeout='10s'`);
    await scope.tx
      .select({ id: schema.parties.id })
      .from(schema.parties)
      .where(
        and(
          eq(schema.parties.businessId, scope.businessId),
          eq(schema.parties.id, business.parties.customer),
        ),
      )
      .for('key share');
    touched.release();
    await toTheJob.promise;
    await scope.tx
      .select({ id: schema.jobs.id })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)))
      .for('no key update');
  });
  await touched.promise;
  let answered = false;
  const opened = routes(new Request(`${api}${quoteLinkPath(token)}${suffix}`)).finally(() => {
    answered = true;
  });
  try {
    // The step reaches the job only once the link has answered or is waiting on a lock.
    await expect
      .poll(
        async () =>
          answered ||
          (
            await t.admin<{ n: number }>(
              'select count(*)::int n from pg_stat_activity where datname=current_database() and cardinality(pg_blocking_pids(pid))>0',
            )
          )[0]!.n > 0,
        { timeout: 5000, interval: 25 },
      )
      .toBe(true);
  } finally {
    toTheJob.release();
  }
  const [link, other] = await Promise.allSettled([opened, step]);
  expect(errors).toEqual([]);
  expect(other.status).toBe('fulfilled');
  expect(link.status === 'fulfilled' ? link.value.status : link.reason).toBe(200);
});
