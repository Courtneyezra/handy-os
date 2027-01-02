/**
 * Intent: HAO-2130, part review-drafts. The daily Google reviews read runs on the queue at 07:00 UTC, puts
 * the next day's read on the queue before it reads, and ends as skipped while treg is not wired (the caller
 * ships inactive), asking nobody.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, seedTestBusinesses, type TestDatabase } from '@handy-os/db/testing';
import type { GoogleReviewsConfig } from '@handy-os/orchestration';
import { googleReviewsRun, nextReviewsRun } from './google-reviews-run';

let t: TestDatabase;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());

describe('when the daily Google reviews read runs', () => {
  it('is the next 07:00 UTC, today before it and tomorrow from it on', () => {
    expect(nextReviewsRun(new Date('2027-02-01T06:59:59Z'))).toMatchObject({ runOn: '2027-02-01' });
    expect(nextReviewsRun(new Date('2027-02-01T07:00:00Z'))).toMatchObject({ runOn: '2027-02-02' });
    expect(nextReviewsRun(new Date('2027-02-28T23:00:00Z')).at.toISOString()).toBe(
      '2027-03-01T07:00:00.000Z',
    );
  });
});

describe('the daily Google reviews job', () => {
  const queued = () =>
    t.admin<{ dedupe_key: string; run_at: Date }>(
      `select dedupe_key, run_at from queue.jobs where business_id = $1 and type = 'growth.reviews' order by run_at`,
      [seeded.first.businessId],
    );

  it('ends as skipped with no treg caller, and has put the next day’s read on the queue once', async () => {
    const now = new Date('2027-02-01T07:00:00Z');
    const first = await googleReviewsRun(t.db, seeded.first, null, now, '2027-02-01');
    expect(first).toEqual({ outcome: 'skipped', next: '2027-02-02' });
    await googleReviewsRun(t.db, seeded.first, null, now, '2027-02-01');
    expect((await queued()).map((j) => j.dedupe_key)).toEqual(['growth.reviews:2027-02-02']);
  });

  it('asks treg nothing while the founder’s switch is off', async () => {
    let asked = 0;
    const config = {
      location: 'accounts/1/locations/2',
      caller: {
        call: async () => {
          asked += 1;
          throw new Error('not expected');
        },
      },
    } as unknown as GoogleReviewsConfig;
    const report = await googleReviewsRun(
      t.db,
      seeded.first,
      config,
      new Date('2027-02-02T07:00:00Z'),
      '2027-02-02',
    );
    expect(report).toMatchObject({ status: 'off', next: '2027-02-03' });
    expect(asked).toBe(0);
  });
});
