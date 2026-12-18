// Intent: HAO-1283, the agreed pay record's rollout. The older worker of a deploy marks a queue job of a kind it
// does not know dead for good, so the backfill is never a queue job: the worker runs it from its start, and it
// is safe to run again. The recovery of a lead the older build placed is in apps/api/src/agreed-pay.test.ts.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { randomUUID } from 'node:crypto';
import { withBusiness } from '@handy-os/db';
import { deadQueueHandlers } from './handlers';
import { runAgreedPayBackfill, startAgreedPayBackfill } from './agreed-pay-backfill';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 180_000);
afterAll(() => t.close());

describe('the agreed pay backfill at the worker’s start', () => {
  it('leaves nothing on the queue for an older worker to discard, and writes nothing for a lead on a job with no quote', async () => {
    const now = new Date('2026-12-02T09:00:00Z');
    // The seed's own job has a live lead and no quote at all.
    expect(await runAgreedPayBackfill(t.db, seeded.first, now)).toEqual({ written: 0 });
    expect(await runAgreedPayBackfill(t.db, seeded.first, now)).toEqual({ written: 0 });
    expect(
      await t.admin(
        `select 1 from queue.jobs where type = 'agreed_pay.backfill' or dedupe_key like 'agreed_pay%'`,
      ),
    ).toEqual([]);
  });

  it('tries a failed pass again until it has run, and a second pass follows the overlap', async () => {
    // The database refuses the worker's first attempts, as it can while a deploy restarts it.
    let attempts = 0;
    const flaky = new Proxy(t.db, {
      get(target, prop, receiver) {
        if (prop !== 'transaction') return Reflect.get(target, prop, receiver);
        return (...args: Parameters<typeof target.transaction>) => {
          attempts += 1;
          if (attempts <= 2) return Promise.reject(new Error('connection refused'));
          return target.transaction(...args);
        };
      },
    });
    const failures: unknown[] = [];
    const stop = startAgreedPayBackfill(flaky, seeded.first, (error) => failures.push(error), {
      retryMs: 20,
      secondPassMs: 300,
    });
    try {
      // Two refused attempts, a third that runs, then the second pass.
      await vi.waitFor(() => expect(attempts).toBe(4), { timeout: 5_000 });
      expect(failures).toHaveLength(2);
    } finally {
      stop();
    }
  });
});

describe('a changed-work notice that ran out of tries before its pay change was recorded', () => {
  // HAO-1274, the captain's choice: resume the original notice once its amount is recorded.
  it('is queued again, under the same message key, a limited number of times', async () => {
    const dead = deadQueueHandlers({ db: t.db })['handyman.notify']!;
    const payload = {
      jobId: randomUUID(),
      contractorPartyId: randomUUID(),
      kind: 'work_changed' as const,
      subjectId: randomUUID(),
    };
    const at = new Date('2026-12-02T09:00:00Z');
    const run = (resumes?: number) =>
      withBusiness(t.db, seeded.first, (scope) =>
        dead(
          {
            type: 'handyman.notify',
            businessId: seeded.first.businessId,
            payload: { ...payload, ...(resumes === undefined ? {} : { resumes }) },
            attempt: 8,
          } as never,
          scope,
          at,
        ),
      );
    await run();
    const queued = await t.admin(
      `select dedupe_key, run_at, payload from queue.jobs where dedupe_key like $1`,
      [`handyman.work_changed:${payload.subjectId}:resume:%`],
    );
    expect(queued).toEqual([
      expect.objectContaining({
        dedupe_key: `handyman.work_changed:${payload.subjectId}:resume:1`,
        run_at: new Date('2026-12-02T11:00:00Z'),
        payload: expect.objectContaining({ resumes: 1, subjectId: payload.subjectId }),
      }),
    ]);
    // The last allowed resume is not followed by another, and a notice of another kind is never resumed.
    await run(12);
    await withBusiness(t.db, seeded.first, (scope) =>
      dead(
        {
          type: 'handyman.notify',
          businessId: seeded.first.businessId,
          payload: { ...payload, kind: 'job_change' },
          attempt: 8,
        } as never,
        scope,
        at,
      ),
    );
    expect(
      await t.admin(`select 1 from queue.jobs where dedupe_key like $1`, [
        `handyman.%:${payload.subjectId}:resume:%`,
      ]),
    ).toHaveLength(1);
  });
});
