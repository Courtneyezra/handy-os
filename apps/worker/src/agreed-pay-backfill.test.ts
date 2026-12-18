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
import { appendEvent, withBusiness } from '@handy-os/db';
import { optionPurchaseCause } from '@handy-os/money';
import { HANDYMAN_NOTICE_REFUSAL, systemActor } from '@handy-os/contracts';
import { clearMessageUnsent, raiseMessageUnsent } from '@handy-os/desk';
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
  it('is queued again unchanged while Ben\u2019s card for it stands, and not once the card is gone', async () => {
    const dead = deadQueueHandlers({ db: t.db })['handyman.notify']!;
    const payload = {
      jobId: randomUUID(),
      contractorPartyId: randomUUID(),
      kind: 'work_changed' as const,
      subjectId: randomUUID(),
    };
    const at = new Date('2026-12-02T09:00:00Z');
    const key = `handyman.work_changed:${payload.subjectId}`;
    const run = (over: { kind?: 'job_change' } = {}, id = randomUUID()) =>
      withBusiness(t.db, seeded.first, (scope) =>
        dead(
          {
            id,
            type: 'handyman.notify',
            businessId: seeded.first.businessId,
            payload: { ...payload, ...over },
            attempt: 8,
          } as never,
          scope,
          at,
        ),
      );
    const queued = () =>
      t.admin(`select dedupe_key, run_at, payload from queue.jobs where dedupe_key like $1`, [
        `handyman.%:${payload.subjectId}:resume:%`,
      ]);
    // No card of Ben's: nothing is queued again.
    await run();
    expect(await queued()).toEqual([]);
    await withBusiness(t.db, seeded.first, (scope) =>
      raiseMessageUnsent(scope, {
        jobId: seeded.first.jobId,
        key,
        refusal: `${HANDYMAN_NOTICE_REFUSAL}pay_unresolved`,
        by: systemActor('handyman_notice'),
        at,
      }),
    );
    const id = randomUUID();
    await run({}, id);
    // The same payload (an older worker's strict schema accepts it), a new message of the queue, the same key at the gate.
    expect(await queued()).toEqual([
      expect.objectContaining({
        dedupe_key: `${key}:resume:${id}`,
        run_at: new Date('2026-12-02T10:00:00Z'),
        payload,
      }),
    ]);
    // A notice of another kind is never resumed.
    await run({ kind: 'job_change' });
    expect(await queued()).toHaveLength(1);
  });
});

describe('an identifiable notice that ran out of tries before any card was raised', () => {
  // HAO-1274, the captain's choice: resume identifiable pay-pending notices before a hold exists.
  it('is queued again while its own acceptance is unrecorded, and not once Ben closed its card or it is unmatched', async () => {
    const dead = deadQueueHandlers({ db: t.db })['handyman.notify']!;
    const jobId = seeded.first.jobId;
    const versionId = randomUUID();
    const subjectId = optionPurchaseCause(versionId, ['key_collection']);
    const payload = {
      jobId,
      contractorPartyId: randomUUID(),
      kind: 'work_changed' as const,
      subjectId,
    };
    const at = new Date('2026-12-03T09:00:00Z');
    const key = `handyman.work_changed:${subjectId}`;
    const run = (over: Partial<typeof payload> = {}, id = randomUUID()) =>
      withBusiness(t.db, seeded.first, (scope) =>
        dead(
          {
            id,
            type: 'handyman.notify',
            businessId: seeded.first.businessId,
            payload: { ...payload, ...over },
            attempt: 8,
          } as never,
          scope,
          at,
        ),
      );
    const queued = (id: string) =>
      t.admin(`select dedupe_key, run_at, payload from queue.jobs where dedupe_key = $1`, [
        `${key}:resume:${id}`,
      ]);
    // The purchase was accepted and nothing records its pay.
    await withBusiness(t.db, seeded.first, (scope) =>
      appendEvent(scope, {
        type: 'quote.service_options_chosen',
        actor: systemActor('test'),
        subjectId: versionId,
        payload: { quoteId: randomUUID(), versionNo: 2, options: ['key_collection'], optionsPence: 1_000 },
        idempotencyKey: `quote.service_options_chosen:${versionId}:key_collection`,
        jobId,
      }),
    );
    const first = randomUUID();
    await run({}, first);
    expect(await queued(first)).toEqual([
      expect.objectContaining({ run_at: new Date('2026-12-03T10:00:00Z'), payload }),
    ]);
    // An option notice no acceptance can be matched to is held for Ben, never retried on a guess.
    const unmatched = randomUUID();
    await run({ subjectId: randomUUID() }, unmatched);
    expect(
      await t.admin(`select 1 from queue.jobs where dedupe_key like $1`, [`%:resume:${unmatched}`]),
    ).toEqual([]);
    // Ben closed its card: he handled it.
    await withBusiness(t.db, seeded.first, async (scope) => {
      const raised = await raiseMessageUnsent(scope, {
        jobId,
        key,
        refusal: `${HANDYMAN_NOTICE_REFUSAL}pay_unresolved`,
        by: systemActor('handyman_notice'),
        at,
      });
      await clearMessageUnsent(scope, {
        key,
        refusal: `${HANDYMAN_NOTICE_REFUSAL}pay_unresolved`,
        by: systemActor('handyman_notice'),
        at,
      });
      return raised;
    });
    const closed = randomUUID();
    await run({}, closed);
    expect(await queued(closed)).toEqual([]);
  });
});
