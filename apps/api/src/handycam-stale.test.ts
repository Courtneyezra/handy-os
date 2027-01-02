/**
 * HandyCam's find sent from the phone against an older scope (HAO-2059 part offline-drafts, acceptance 2):
 * the find route refuses it with a 409 that says scope_changed and adds nothing, the handyman's list then
 * carries the latest scope for him to read, and the same find goes once it is sent against that. The
 * quote is a real one, drafted by the engine, approved, then raised to a newer version by extra work the
 * customer accepted. An embedded Postgres; everyone here is invented.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { JobCommandError, setHandycamEnabled } from '@handy-os/orchestration';
import { acceptOfferedQuote, approveOrEditQuote, loadQuoteForJob } from '@handy-os/quoting';
import { recordImportedBooking } from '@handy-os/scheduling';
import { loadPrincipal } from '@handy-os/identity';
import { and, eq } from 'drizzle-orm';
import { commandFailure, postExtraWork } from './commands';
import { seedQuoteFixture } from './quote-fixtures';
import { handymanHandycam } from './views/handycam';

const TEST = systemActor('test');
const NOW = new Date('2026-10-07T08:30:00Z');
const DAY = '2026-10-21';

let t: TestDatabase;
let seeded: SeededBusinesses;
let jobId: string;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  const { first } = seeded;
  await withBusiness(t.db, first, (scope) => setHandycamEnabled(scope, true, TEST));
  const fixture = await seedQuoteFixture(t.db, first, { handyman: first.parties.contractor });
  jobId = fixture.jobId;
  await withBusiness(t.db, first, async (scope) => {
    const made = await recordImportedBooking(
      scope,
      {
        jobId,
        contractorPartyId: first.parties.contractor,
        days: [DAY],
        slot: 'am',
        minutes: 120,
        by: TEST,
      },
      NOW,
    );
    expect(made.created).toBe(true);
    await scope.tx
      .update(schema.jobs)
      .set({ stage: 'scheduled', progressStep: 'arrived' })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: TEST,
      subjectId: jobId,
      payload: { from: 'quoted', to: 'scheduled' },
      idempotencyKey: `test:scheduled:${jobId}`,
      jobId,
    });
    await appendEvent(scope, {
      type: 'job.progress_reported',
      actor: TEST,
      subjectId: jobId,
      payload: { step: 'arrived' },
      idempotencyKey: `test:arrived:${jobId}`,
      jobId,
    });
  });
});
afterAll(async () => {
  await t.close();
});

const list = () =>
  withBusiness(t.db, seeded.first, (scope) => handymanHandycam(scope, seeded.first.parties.contractor, NOW));
const send = async (body: Record<string, unknown>) => {
  const principal = (await withBusiness(t.db, seeded.first, (scope) =>
    loadPrincipal(scope, seeded.first.parties.contractor),
  ))!;
  return postExtraWork(
    { db: t.db, photos: null as never },
    principal,
    jobId,
    new Request('http://api.invalid/x', { method: 'POST', body: JSON.stringify(body) }),
  );
};
const finds = () =>
  t.admin(`select count(*)::int as n from extra_work where job_id = $1`, [jobId]) as Promise<{ n: number }[]>;

describe('a find made against an older scope', () => {
  it('is refused with a 409 and adds nothing, and the list then shows the latest scope to read', async () => {
    const stood = (await list()).jobs.find((job) => job.jobId === jobId)!;
    expect(stood.scopeVersion).toBe(1);
    expect(stood.scopeLines.length).toBeGreaterThan(0);

    // The customer accepts extra work while his draft waits on his phone: version 2 now stands.
    const quote = (await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, jobId)))!;
    const offered = await approveOrEditQuote(t.db, seeded.first, {
      versionId: quote.current!.id,
      byPartyId: seeded.first.parties.contractor,
      kind: 'extra_work',
      edit: {
        lines: [
          {
            lineKey: 'extra-1',
            add: { title: 'Board over the hole', category: 'general_fixing', minutes: 30 },
          },
        ],
      },
    });
    await acceptOfferedQuote(t.db, seeded.first, {
      versionId: offered.versionId,
      byPartyId: seeded.first.parties.customer,
    });
    const effectKey = randomUUID();
    const refusal = await send({ effectKey, scopeVersion: 1, videoId: randomUUID() }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(refusal).toBeInstanceOf(JobCommandError);
    const response = commandFailure(refusal)!;
    expect([response.status, await response.json()]).toEqual([409, { error: 'scope_changed' }]);
    expect(await finds()).toEqual([{ n: 0 }]);

    const latest = (await list()).jobs.find((job) => job.jobId === jobId)!;
    expect(latest.scopeVersion).toBe(2);
    expect(latest.scopeLines.length).toBeGreaterThan(stood.scopeLines.length);
  });
});
