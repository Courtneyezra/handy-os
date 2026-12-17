/**
 * Intent: HAO-1117 review, "the owner of a job with two open cards is the same whichever was raised
 * first": the job takes the seat of the card the desk ranks first (most urgent, then oldest).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { raiseComplaint, raisePaymentFailed } from './exceptions';
import { liveJobIds, recordJobOwner } from './job-owners';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());

describe('the owner of a job with two open cards', () => {
  it('is the same seat whichever card was raised first', async () => {
    const by = systemActor('test');
    const [first, second] = await withBusiness(t.db, seeded.first, (scope) => liveJobIds(scope));
    expect(second, 'the seed has two live jobs').toBeTruthy();
    const payment = (jobId: string, at: Date) =>
      withBusiness(t.db, seeded.first, (scope) =>
        raisePaymentFailed(scope, {
          jobId,
          stage: 'deposit',
          amountPence: 5000,
          paymentKey: `k-${jobId}`,
          by,
          at,
        }),
      );
    const complaint = (jobId: string, at: Date) =>
      withBusiness(t.db, seeded.first, (scope) => raiseComplaint(scope, { jobId, subjectId: jobId, by, at }));
    const early = new Date('2026-12-14T09:00:00Z');
    const late = new Date('2026-12-14T10:00:00Z');
    await complaint(first!, early);
    await payment(first!, late);
    await payment(second!, early);
    await complaint(second!, late);
    const owner = (jobId: string) =>
      withBusiness(t.db, seeded.first, (scope) => recordJobOwner(scope, jobId));
    const a = await owner(first!);
    const b = await owner(second!);
    expect(a).toMatch(/^seat:/);
    expect(b).toBe(a);
  });
});
