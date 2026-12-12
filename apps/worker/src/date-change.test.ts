/**
 * The desk's date picker is sent only where the quote page shows it: a booked job paid for through
 * its checkout. A booking brought over at cutover, with no checkout, stays the handyman's.
 *
 * Fakes only: the embedded database and the seeded businesses.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor, type JobStage } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import type { CaseFile } from '@handy-os/desk';
import { addTestJob } from '@handy-os/orchestration/testing';
import { recordImportedQuote } from '@handy-os/quoting';
import { recordImportedBooking } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { dateChangeLane } from './date-change';

const TEST = systemActor('test');
/** Tuesday 6 October 2026, 11:00 in the UK: the seeded booking is Wednesday morning, 21 hours away. */
const NOW = new Date('2026-10-06T10:00:00Z');
/** A case that no stored file backs. */
const NO_FILE = { id: '00000000-0000-4000-8000-000000000000' } as CaseFile;

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());

async function schedule(jobId: string) {
  await withBusiness(t.db, business, async (scope) => {
    const [job] = await scope.tx
      .select({ stage: schema.jobs.stage })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await scope.tx
      .update(schema.jobs)
      .set({ stage: 'scheduled' })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: TEST,
      subjectId: jobId,
      payload: { from: job!.stage as JobStage, to: 'scheduled' },
      idempotencyKey: `test:scheduled:${jobId}`,
      jobId,
    });
  });
}

describe('the date picker lane', () => {
  it('links a booked job paid for through its checkout to its picker, with the late fee', async () => {
    await schedule(business.jobId);
    const lane = dateChangeLane(t.db, business, 'https://app.example.invalid');
    const picker = await lane(NO_FILE, business.jobId, NOW);
    expect(picker?.url).toMatch(/^https:\/\/app\.example\.invalid\/.+#change-date$/);
    expect(picker?.feePence).toBe(1500);
  });

  it('sends no picker for a booking brought over with no checkout, so the turn stays the handyman’s', async () => {
    const jobId = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      skills: [],
    });
    await withBusiness(t.db, business, async (scope) => {
      await recordImportedQuote(scope, {
        jobId,
        sourceKey: `test:${randomUUID()}`,
        standing: 'approved',
        approvedByPartyId: business.parties.contractor,
        agreedLabourSharePercent: 60,
        lines: [
          {
            description: 'Imported work',
            category: 'other',
            minutes: 120,
            labourPence: 9000,
            materialsPence: 0,
          },
        ],
        depositPence: 2700,
        by: TEST,
      });
      const booked = await recordImportedBooking(
        scope,
        {
          jobId,
          contractorPartyId: business.parties.contractor,
          days: ['2026-10-12'],
          slot: 'am',
          minutes: 120,
          by: TEST,
        },
        NOW,
      );
      expect(booked.created).toBe(true);
    });
    await schedule(jobId);
    const lane = dateChangeLane(t.db, business, 'https://app.example.invalid');
    expect(await lane(NO_FILE, jobId, NOW)).toBeNull();
  });
});
