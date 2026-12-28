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
import { appendEvent, enqueueJob, withBusiness } from '@handy-os/db';
import { optionPurchaseCause } from '@handy-os/money';
import { HANDYMAN_NOTICE_REFUSAL, systemActor } from '@handy-os/contracts';
import { clearMessageUnsent, raiseMessageUnsent } from '@handy-os/desk';
import { notifyHandyman, receiveMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { createFakePaymentProvider } from '@handy-os/money';
import { deadQueueHandlers, queueHandlers } from './handlers';
import { createWorker } from './queue';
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

/** An accepted option purchase on the seed's job: the notice names its own acceptance, and nothing records its pay yet. */
async function purchase(jobId: string) {
  const versionId = randomUUID();
  const subjectId = optionPurchaseCause(versionId, ['key_collection']);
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
  return subjectId;
}

const recordResult = (jobId: string, contractorPartyId: string, causeId: string, changePence = 1_500) =>
  withBusiness(t.db, seeded.first, async (scope) => {
    const assignmentId = randomUUID();
    await appendEvent(scope, {
      type: 'pay.acceptance_settled',
      actor: systemActor('test'),
      subjectId: assignmentId,
      payload: { jobId, assignmentId, contractorPartyId, causeId, outcome: 'recovered', changePence },
      idempotencyKey: `pay.acceptance_settled:${assignmentId}:${causeId}`,
      jobId,
    });
  });

describe('which notices that ran out of tries are queued again (HAO-1274: resume the original notice)', () => {
  const at = new Date('2026-12-03T09:00:00Z');
  const PAY_WAIT = 'Error: the pay change of x is not recorded yet';
  const LEASE = 'Error: no worker survived an attempt at this job';

  it('queues an identifiable notice that waited on pay or lost its lease, and nothing else', async () => {
    const dead = deadQueueHandlers({ db: t.db })['handyman.notify']!;
    const jobId = seeded.first.jobId;
    const contractorPartyId = seeded.first.parties.contractor;
    const subjectId = await purchase(jobId);
    const key = `handyman.work_changed:${subjectId}`;
    const payload = { jobId, contractorPartyId, kind: 'work_changed' as const, subjectId };
    const run = (over: Partial<typeof payload> = {}, lastError?: string, id = randomUUID()) =>
      withBusiness(t.db, seeded.first, (scope) =>
        dead(
          {
            id,
            type: 'handyman.notify',
            businessId: seeded.first.businessId,
            payload: { ...payload, ...over },
            attempt: 8,
            ...(lastError ? { lastError } : {}),
          } as never,
          scope,
          at,
        ),
      ).then(() => id);
    const queued = (id: string, k = key) =>
      t.admin(`select dedupe_key, run_at, payload from queue.jobs where dedupe_key = $1`, [
        `${k}:resume:${id}`,
      ]);

    // Pay unrecorded and the tries ended waiting on it: queued again unchanged an hour later.
    const waited = await run({}, PAY_WAIT);
    expect(await queued(waited)).toEqual([
      expect.objectContaining({ run_at: new Date('2026-12-03T10:00:00Z'), payload }),
    ]);
    // A lost lease on an unrecorded acceptance is the same.
    expect(await queued(await run({}, LEASE))).toHaveLength(1);
    // A failure that is not pay's (the provider's) is not.
    expect(await queued(await run({}, 'Error: provider refused'))).toEqual([]);
    expect(await queued(await run())).toEqual([]);
    // An option notice no acceptance matches is held for Ben, never retried.
    const unmatched = randomUUID();
    expect(
      await queued(await run({ subjectId: unmatched }, PAY_WAIT), `handyman.work_changed:${unmatched}`),
    ).toEqual([]);
    // A notice of another kind is never resumed.
    expect(
      await queued(await run({ kind: 'job_change' } as never, PAY_WAIT), `handyman.job_change:${subjectId}`),
    ).toEqual([]);
    // Its result landed before the callback: still queued after a pay wait, and not after a provider failure.
    await recordResult(jobId, contractorPartyId, subjectId);
    expect(await queued(await run({}, PAY_WAIT))).toHaveLength(1);
    expect(await queued(await run({}, 'Error: provider refused'))).toEqual([]);
    // Ben closed its card: he handled it.
    await withBusiness(t.db, seeded.first, async (scope) => {
      await raiseMessageUnsent(scope, {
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
    });
    expect(await queued(await run({}, PAY_WAIT))).toEqual([]);
  });

  it('does not resume a lost lease for a notice of no accepted change', async () => {
    const dead = deadQueueHandlers({ db: t.db })['handyman.notify']!;
    const subjectId = randomUUID();
    const id = randomUUID();
    await withBusiness(t.db, seeded.first, (scope) =>
      dead(
        {
          id,
          type: 'handyman.notify',
          businessId: seeded.first.businessId,
          payload: {
            jobId: seeded.first.jobId,
            contractorPartyId: seeded.first.parties.contractor,
            kind: 'work_changed',
            subjectId,
          },
          attempt: 8,
          lastError: LEASE,
        } as never,
        scope,
        at,
      ),
    );
    expect(await t.admin(`select 1 from queue.jobs where dedupe_key like $1`, [`%:resume:${id}`])).toEqual(
      [],
    );
  });
});

describe('a notice that waited on pay until its tries ran out, through the real queue', () => {
  // HAO-1274: the original notice reaches the same handyman once, with its recorded amount, whether the
  // amount was recorded before or after the terminal callback, and whether or not Ben's card was raised.
  const at = new Date('2026-12-04T09:00:00Z');
  // One fake provider for the file: its delivery ids must not repeat in the shared database.
  const providers = createFakeProviders();

  async function expire(recordBeforeCallback: boolean, held: boolean, changePence: number) {
    const jobId = seeded.first.jobId;
    const contractorPartyId = seeded.first.parties.contractor;
    const subjectId = await purchase(jobId);
    const key = `handyman.work_changed:${subjectId}`;
    // Past the 30-minute wait of the acceptance, Ben's card is raised on the first try.
    const start = held ? new Date(Date.now() + 31 * 60_000) : at;
    const later = new Date(start.getTime() + 90 * 60_000);
    const sentBefore = providers.messaging.sent.length;
    // His WhatsApp window is open: he wrote to the business a little before.
    await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'whatsapp',
        from: `whatsapp:${seeded.first.contractorPhone}`,
        to: `whatsapp:${seeded.first.businessPhone}`,
        body: 'Ready for job updates.',
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now: () => start },
    );
    let now = start;
    const handlers = queueHandlers({ db: t.db, payments: createFakePaymentProvider(), providers });
    const real = handlers['handyman.notify'];
    handlers['handyman.notify'] = async (work, when) => {
      try {
        return await real(work, when);
      } catch (error) {
        if (recordBeforeCallback) await recordResult(jobId, contractorPartyId, subjectId, changePence);
        throw error;
      }
    };
    const worker = createWorker({
      db: t.db,
      handlers,
      deadHandlers: deadQueueHandlers({ db: t.db }),
      clock: () => now,
      retryDelayMs: () => 0,
    });
    await withBusiness(t.db, seeded.first, (scope) =>
      enqueueJob(
        scope,
        {
          type: 'handyman.notify',
          payload: { jobId, contractorPartyId, kind: 'work_changed', subjectId },
          dedupeKey: key,
          maxAttempts: 1,
        },
        start,
      ),
    );
    const open = () =>
      t.admin(`select 1 from exceptions where business_id = $1 and public_key = $2 and resolved_at is null`, [
        seeded.first.businessId,
        `message_unsent:${key}`,
      ]);
    expect(await worker.runDue()).toMatchObject({ dead: 1 });
    expect(providers.messaging.sent).toHaveLength(sentBefore);
    // The held case has Ben's card up until the notice is sent.
    expect(await open()).toHaveLength(held ? 1 : 0);
    if (!recordBeforeCallback) await recordResult(jobId, contractorPartyId, subjectId, changePence);
    now = later;
    await worker.runDue();
    // The same recipient, on the channel its window is open on, with the recorded amount.
    expect(providers.messaging.sent).toHaveLength(sentBefore + 1);
    expect(providers.messaging.sent[sentBefore]).toMatchObject({
      to: seeded.first.contractorPhone,
      channel: 'whatsapp',
      body: expect.stringContaining(`£${(changePence / 100).toFixed(2)}`),
    });
    expect(await open()).toEqual([]);
    // The same logical notice through the gate again: the message key repeats nothing.
    const replay = await notifyHandyman(
      t.db,
      seeded.first,
      { jobId, contractorPartyId, kind: 'work_changed', subjectId, idempotencyKey: key },
      { providers, now: () => now },
    );
    // Ben's closed card already marks the notice handled; otherwise the gate's message key answers it.
    expect(replay).toMatchObject(held ? { outcome: 'skipped', reason: 'pay_handled' } : { duplicate: true });
    expect(providers.messaging.sent).toHaveLength(sentBefore + 1);
  }

  it('does not queue a notice the gate already sent when a worker then lost its lease', async () => {
    const jobId = seeded.first.jobId;
    const contractorPartyId = seeded.first.parties.contractor;
    const subjectId = await purchase(jobId);
    const key = `handyman.work_changed:${subjectId}`;
    await recordResult(jobId, contractorPartyId, subjectId, 1_300);
    await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'whatsapp',
        from: `whatsapp:${seeded.first.contractorPhone}`,
        to: `whatsapp:${seeded.first.businessPhone}`,
        body: 'Ready for job updates.',
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now: () => at },
    );
    const sentBefore = providers.messaging.sent.length;
    const sent = await notifyHandyman(
      t.db,
      seeded.first,
      { jobId, contractorPartyId, kind: 'work_changed', subjectId, idempotencyKey: key },
      { providers, now: () => at },
    );
    expect(sent).toMatchObject({ outcome: 'sent' });
    expect(providers.messaging.sent).toHaveLength(sentBefore + 1);
    // The worker that ran it lost its lease after the send: the dead callback finds the gate's answer.
    await withBusiness(t.db, seeded.first, (scope) =>
      deadQueueHandlers({ db: t.db })['handyman.notify']!(
        {
          id: randomUUID(),
          type: 'handyman.notify',
          businessId: seeded.first.businessId,
          payload: { jobId, contractorPartyId, kind: 'work_changed', subjectId },
          attempt: 8,
          lastError: 'Error: no worker survived an attempt at this job',
        } as never,
        scope,
        at,
      ),
    );
    expect(await t.admin(`select 1 from queue.jobs where dedupe_key like $1`, [`${key}:resume:%`])).toEqual(
      [],
    );
  });

  it('sends it once with its amount when the result landed after the callback', () =>
    expire(false, false, 1_500));
  it('sends it once with its amount when the result landed before the callback', () =>
    expire(true, false, 1_700));
  it('sends it once, closing Ben’s held card, when the card was raised before the tries ran out', () =>
    expire(false, true, 1_900));
});
