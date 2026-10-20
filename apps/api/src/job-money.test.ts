import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import { MIGRATIONS_FOLDER, seedTestBusinesses } from '@handy-os/db/testing';
import {
  CisVerificationRequiredError,
  markPayoutPaid,
  runWeeklyPayouts,
  createRecordedBankProvider,
} from '@handy-os/money';
import { loadPrincipal } from '@handy-os/identity';
import {
  deskJobMoney,
  deskPayouts,
  deskPayoutRuns,
  jobPay,
  jobPays,
  recordManualFromDesk,
  signOffFromDesk,
} from './job-money';
import { seedQuoteFixture } from './quote-fixtures';
import { handymanWork, NO_DRAFT_QUOTES } from './views/handyman';
import { deskJobs } from './views/desk';

const client = new PGlite();
let queries = 0;
const db = drizzle(client, {
  schema,
  logger: {
    logQuery() {
      queries++;
    },
  },
});

beforeAll(async () => {
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
});
afterAll(() => client.close());

it('batches accumulated work with currentness locks and retains mutation locks and pay access', async () => {
  const by = systemActor('test');
  const now = new Date('2026-10-09T12:00:00Z');
  const { first, second } = await seedTestBusinesses(db);
  await withBusiness(db, first, async (scope) => {
    expect((await deskPayoutRuns(scope, new Date('2026-10-16T06:00:00Z'))).nextRunOn).toBe('2026-10-16');
    expect((await deskPayoutRuns(scope, new Date('2026-10-16T07:00:00Z'))).nextRunOn).toBe('2026-10-23');
    expect((await deskPayoutRuns(scope, new Date('2026-10-16T08:00:00Z'))).nextRunOn).toBe('2026-10-23');
  });
  const fixture = await seedQuoteFixture(db, first, { handyman: first.parties.contractor });
  const locks = async (scope: BusinessScope) => {
    const rows = await scope.tx.execute(sql`
      SELECT relation::regclass::text AS table_name FROM pg_locks
      WHERE pid = pg_backend_pid() AND mode = 'RowShareLock'
        AND relation IN ('jobs'::regclass, 'invoices'::regclass)
      ORDER BY table_name`);
    return (rows as { rows: { table_name: string }[] }).rows;
  };
  const approved = await withBusiness(db, first, (scope) =>
    jobPay(scope, first.parties.contractor, fixture.jobId),
  );
  expect(approved?.approvedPayPence).toBeGreaterThan(0);
  await withBusiness(db, first, async (scope) => {
    await scope.tx.update(schema.jobs).set({ stage: 'done' }).where(eq(schema.jobs.id, fixture.jobId));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: by,
      subjectId: fixture.jobId,
      payload: { from: 'quoted', to: 'done' },
      idempotencyKey: `test:done:${fixture.jobId}`,
    });
    const setting = randomUUID();
    await scope.tx.insert(schema.settings).values({
      id: setting,
      businessId: first.businessId,
      key: 'pricing.handyman_labour_share_percent',
      value: 99,
      changedBy: by,
    });
    await appendEvent(scope, {
      type: 'setting.changed',
      actor: by,
      subjectId: setting,
      payload: { key: 'pricing.handyman_labour_share_percent' },
      idempotencyKey: `test:setting:${setting}`,
    });
    const assignment = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id: assignment,
      businessId: first.businessId,
      jobId: fixture.jobId,
      contractorPartyId: first.parties.vatContractor,
      role: 'specialist',
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: by,
      subjectId: assignment,
      payload: { jobId: fixture.jobId, contractorPartyId: first.parties.vatContractor, role: 'specialist' },
      idempotencyKey: `test:support:${assignment}`,
    });
  });
  const readWork = () =>
    withBusiness(db, first, (scope) => handymanWork(scope, first.parties.contractor, now, NO_DRAFT_QUOTES));
  queries = 0;
  const small = await readWork();
  const smallQueries = queries;
  expect(small.completed?.find((job) => job.jobId === fixture.jobId)?.pay).toEqual(approved);
  const history: string[] = [];
  await withBusiness(db, first, async (scope) => {
    for (let n = 0; n < 20; n++) {
      const id = randomUUID();
      history.push(id);
      await scope.tx.insert(schema.jobs).values({
        id,
        businessId: first.businessId,
        objectiveId: first.objectiveId,
        customerPartyId: first.parties.customer,
        propertyId: first.propertyId,
        stage: 'closed',
      });
      await appendEvent(scope, {
        type: 'job.created',
        actor: by,
        subjectId: id,
        payload: { objectiveId: first.objectiveId, stage: 'closed' },
        idempotencyKey: `test:history:${id}`,
      });
      const assignment = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id: assignment,
        businessId: first.businessId,
        jobId: id,
        contractorPartyId: first.parties.contractor,
        role: 'lead',
      });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: by,
        subjectId: assignment,
        payload: { jobId: id, contractorPartyId: first.parties.contractor, role: 'lead' },
        idempotencyKey: `test:lead:${assignment}`,
      });
    }
  });
  queries = 0;
  const large = await readWork();
  expect(queries).toBe(smallQueries);
  expect(large.completed?.length).toBe((small.completed?.length ?? 0) + history.length);
  expect(large.completed?.find((job) => job.jobId === fixture.jobId)?.pay).toEqual(approved);
  await withBusiness(db, first, async (scope) => {
    expect(await jobPay(scope, first.parties.contractor, fixture.jobId)).toEqual(approved);
    expect((await deskJobMoney(scope, fixture.jobId)).approvedPayPence).toBe(approved?.approvedPayPence);
    await handymanWork(scope, first.parties.contractor, now, NO_DRAFT_QUOTES);
    // Quote currentness locks the job; invoice locks remain exclusive to money mutations.
    expect(await locks(scope)).toEqual([{ table_name: 'jobs' }]);
    expect(await jobPay(scope, first.parties.vatContractor, fixture.jobId)).toBeNull();
    expect(await jobPay(scope, second.parties.contractor, fixture.jobId)).toBeNull();
    expect((await jobPays(scope, first.parties.contractor, [second.jobId])).size).toBe(0);
  });
  await withBusiness(db, second, async (scope) => {
    expect(await jobPay(scope, first.parties.contractor, fixture.jobId)).toBeNull();
  });
  for (const command of ['signOff', 'record'] as const) {
    await withBusiness(db, first, async (scope) => {
      const principal = await loadPrincipal(scope, first.parties.operator);
      if (!principal) throw new Error('Missing fixture operator');
      const result =
        command === 'signOff'
          ? signOffFromDesk(scope, principal, fixture.jobId, now)
          : recordManualFromDesk(
              scope,
              principal,
              fixture.jobId,
              {
                reference: 'Synthetic transfer',
                paidOn: '2026-10-09',
                amountPence: 1,
                verified: true,
              },
              now,
            );
      await expect(result).rejects.toThrow();
      expect(await locks(scope)).toEqual([{ table_name: 'invoices' }, { table_name: 'jobs' }]);
    });
  }

  // A payable cannot bypass independent completion or photos just because it already exists.
  await withBusiness(db, first, async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({ stage: 'closed', closedAt: now })
      .where(eq(schema.jobs.id, first.jobId));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: by,
      subjectId: first.jobId,
      payload: { from: 'scoping', to: 'closed' },
      idempotencyKey: `test:closed:${first.jobId}`,
    });
    const principal = await loadPrincipal(scope, first.parties.operator);
    if (!principal) throw new Error('Missing fixture operator');
    const input = {
      reference: 'EXAMPLE-TRANSFER',
      paidOn: '2026-10-09',
      amountPence: 5000,
      verified: true as const,
    };
    const view = await deskJobMoney(scope, first.jobId, now);
    expect(view).toMatchObject({ customerPaid: true, status: 'owed', owedPence: 5000 });
    expect(view.blockers).toEqual(
      expect.arrayContaining(['completion_not_validated', 'no_completion_photos']),
    );
    await expect(recordManualFromDesk(scope, principal, first.jobId, input, now)).rejects.toThrow();

    const [completion] = await scope.tx
      .select()
      .from(schema.jobCompletions)
      .where(eq(schema.jobCompletions.jobId, first.jobId));
    await scope.tx
      .update(schema.jobCompletions)
      .set({
        customerSignedAt: now,
        customerSignedBy: `party:${first.parties.customer}`,
        validationStatus: 'passed',
        completedBy: `party:${first.parties.contractor}`,
      })
      .where(eq(schema.jobCompletions.id, completion!.id));
    await appendEvent(scope, {
      type: 'job.completion_validated',
      actor: by,
      subjectId: completion!.id,
      payload: { jobId: first.jobId, passed: true, failures: [] },
      idempotencyKey: `test:validated:${first.jobId}`,
    });
    expect((await deskJobMoney(scope, first.jobId, now)).blockers).toContain('no_completion_photos');
    await expect(recordManualFromDesk(scope, principal, first.jobId, input, now)).rejects.toThrow();

    // New enquiries can fill All jobs without hiding an older payment from Owed money.
    const [olderJob] = await scope.tx
      .select({ createdAt: schema.jobs.createdAt })
      .from(schema.jobs)
      .where(eq(schema.jobs.id, first.jobId));
    const newerCreatedAt = new Date(olderJob!.createdAt.getTime() + 1000);
    for (let n = 0; n < 201; n++) {
      const id = randomUUID();
      await scope.tx.insert(schema.jobs).values({
        id,
        businessId: scope.businessId,
        objectiveId: first.objectiveId,
        customerPartyId: first.parties.customer,
        propertyId: first.propertyId,
        stage: 'enquiry',
        createdAt: newerCreatedAt,
      });
      await appendEvent(scope, {
        type: 'job.created',
        actor: by,
        subjectId: id,
        payload: { objectiveId: first.objectiveId, stage: 'enquiry' },
        idempotencyKey: `test:newer:${id}`,
      });
    }
    expect((await deskJobs(scope)).jobs.some((job) => job.jobId === first.jobId)).toBe(false);
    const queue = await deskPayouts(scope, now);
    expect(queue.jobs.find((job) => job.jobId === first.jobId)?.money.owedPence).toBe(5000);
  });
  await withBusiness(db, first, async (scope) => {
    const [verification] = await scope.tx
      .select()
      .from(schema.cisVerifications)
      .where(eq(schema.cisVerifications.partyId, first.parties.contractor));
    await scope.tx
      .update(schema.cisVerifications)
      .set({ partyId: first.parties.landlordAgent })
      .where(eq(schema.cisVerifications.id, verification!.id));
    await appendEvent(scope, {
      type: 'contractor.cis_verified',
      actor: by,
      subjectId: verification!.id,
      payload: {
        partyId: first.parties.landlordAgent,
        cisStatus: verification!.cisStatus,
        rateBps: verification!.rateBps,
        verifiedOn: verification!.verifiedOn,
        source: verification!.source,
      },
      idempotencyKey: 'test:legacy-unverified',
    });
    expect((await deskJobMoney(scope, first.jobId, now)).blockers).toContain('cis_verification_missing');
    await expect(
      markPayoutPaid(scope, {
        payoutId: first.payoutId,
        provider: 'manual_bank_transfer',
        providerReference: 'legacy',
        paidAt: now,
        by,
      }),
    ).rejects.toBeInstanceOf(CisVerificationRequiredError);
    const principal = (await loadPrincipal(scope, first.parties.operator))!;
    await expect(
      recordManualFromDesk(
        scope,
        principal,
        first.jobId,
        { amountPence: 5000, reference: 'legacy', paidOn: '2026-10-09', verified: true },
        now,
      ),
    ).rejects.toThrow('cis_verification_missing');
  });
  const run = await runWeeklyPayouts(
    db,
    first,
    { weekEndingOn: '2026-10-09', now },
    { provider: createRecordedBankProvider({ provider: 'revolut', transfers: [] }) },
  );
  expect(run.skipped).toContainEqual(
    expect.objectContaining({ payoutId: first.payoutId, reason: 'cis_verification_missing' }),
  );
});
