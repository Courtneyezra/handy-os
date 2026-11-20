/**
 * The queue's consumer on a database: work runs when its time comes and once, a timer outlives the
 * process that set it, a failure is tried again and then reported, and a dead worker's job is taken
 * up by another.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { QueueJobType } from '@handy-os/contracts';
import { enqueueJob, listDeadLetters, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  createWorker,
  defaultRetryDelayMs,
  SLOW_QUEUE_TYPES,
  type DeadJob,
  type QueueHandlers,
  type QueueWork,
  type WorkerOptions,
} from './queue';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const T0 = new Date('2026-10-06T09:00:00Z');
const after = (ms: number) => new Date(T0.getTime() + ms);
const MINUTE = 60_000;

/** A clock the test moves. */
function testClock(start: Date = T0) {
  let now = start;
  return { read: () => now, set: (to: Date) => void (now = to) };
}

/** Handlers that note what they were given; `on` replaces one of them. */
function recording(on: Partial<QueueHandlers> = {}) {
  const ran: Array<QueueWork & { at: Date }> = [];
  const note = (work: QueueWork, at: Date) => {
    ran.push({ ...work, at });
    return Promise.resolve();
  };
  const handlers: QueueHandlers = {
    'lead.nudges.start': note,
    'case.scoped': note,
    'case.released': note,
    'case.model_retry': note,
    'desk.holding_line': note,
    'desk.delivery_unknown_due': note,
    'desk.inbound_recovery_due': note,
    'quote.send_link': note,
    'booking.confirm_notice': note,
    'media.review_due': note,
    'communication.confirm_preference': note,
    'communication.stop_resume_check': note,
    'greeting.follow_up': note,
    'assignment.review': note,
    'masked.reassigned': note,
    'call.remind': note,
    'call.ben_missed': note,
    'offer.start': note,
    'quote.redraft': note,
    'quote.wait_update': note,
    'quote.wait_alert': note,
    'quote.refresh_flex': note,
    'quote.flex_refresh': note,
    'quote.flex_renew': note,
    'offer.notify': note,
    'offer.expire': note,
    'offer.retry': note,
    'offer.hold_lapse': note,
    'escalation.notify': note,
    'desk.waiting_notice': note,
    'masked.relay': note,
    'handyman.backstop': note,
    'booking.day_move': note,
    'handyman.notify': note,
    'customer.handyman_assigned': note,
    'checkout.expire': note,
    'checkout.cancel_payment': note,
    'invoice.remind': note,
    'feed.post_job': note,
    'media.prepare_video': note,
    'media.backfill_videos': note,
    'invoice.present': note,
    'call.recording.store': note,
    'payout.weekly_run': note,
    'materials.import': note,
    ...on,
  };
  return { ran, handlers };
}

const queue = (
  type: QueueJobType,
  options: { runAt?: Date; maxAttempts?: number; business?: SeededBusiness } = {},
) => {
  const offerId = randomUUID();
  const dedupeKey = `test:${offerId}`;
  return withBusiness(t.db, options.business ?? seeded.first, async (scope) => {
    await enqueueJob(
      scope,
      type === 'call.remind'
        ? { type, payload: { exceptionId: offerId }, dedupeKey, ...options }
        : type === 'call.ben_missed'
          ? { type, payload: { bridgeId: offerId }, dedupeKey, ...options }
          : type === 'escalation.notify'
            ? { type, payload: { jobId: offerId, reason: 'no_match' }, dedupeKey, ...options }
            : type === 'handyman.notify'
              ? {
                  type,
                  payload: {
                    jobId: offerId,
                    contractorPartyId: offerId,
                    kind: 'job_change',
                    subjectId: offerId,
                  },
                  dedupeKey,
                  ...options,
                }
              : type === 'checkout.expire' || type === 'checkout.cancel_payment'
                ? { type, payload: { checkoutId: offerId }, dedupeKey, ...options }
                : type === 'invoice.present'
                  ? { type, payload: { jobId: offerId }, dedupeKey, ...options }
                  : type === 'invoice.remind'
                    ? { type, payload: { invoiceId: offerId, step: 7 }, dedupeKey, ...options }
                    : { type, payload: { offerId }, dedupeKey, ...options },
      T0,
    );
    return { offerId, dedupeKey };
  });
};
const stateOf = async (dedupeKey: string) =>
  (
    await t.admin<{
      status: string;
      attempts: number;
      run_at: Date;
      locked_until: Date | null;
      last_error: string | null;
      finished_at: Date | null;
    }>(
      `select status, attempts, run_at, locked_until, last_error, finished_at from queue.jobs where dedupe_key = $1`,
      [dedupeKey],
    )
  )[0]!;
/** Finish whatever earlier tests left pending, so each test starts from an empty queue. */
const drain = () => t.admin(`update queue.jobs set status = 'done' where status = 'pending'`);
const worker = (options: Omit<WorkerOptions, 'db'>) => createWorker({ db: t.db, ...options });

describe('running due work', () => {
  it('runs a job once its time has come, in its own business, and never again', async () => {
    await drain();
    const clock = testClock();
    const { ran, handlers } = recording();
    const w = worker({ handlers, clock: clock.read });
    const now = await queue('offer.notify');
    const timer = await queue('offer.expire', { runAt: after(30 * MINUTE), business: seeded.second });

    expect(await w.runDue()).toEqual({ done: 1, retried: 0, dead: 0 });
    expect(ran).toMatchObject([
      {
        businessId: seeded.first.businessId,
        type: 'offer.notify',
        payload: { offerId: now.offerId },
        attempt: 1,
        at: T0,
      },
    ]);
    expect(await stateOf(now.dedupeKey)).toMatchObject({ status: 'done', attempts: 1, finished_at: T0 });

    // A minute before its time the timer is still waiting; on the minute it runs.
    clock.set(after(29 * MINUTE));
    expect(await w.runDue()).toEqual({ done: 0, retried: 0, dead: 0 });
    clock.set(after(30 * MINUTE));
    expect(await w.runDue()).toEqual({ done: 1, retried: 0, dead: 0 });
    expect(ran[1]).toMatchObject({
      businessId: seeded.second.businessId,
      type: 'offer.expire',
      payload: { offerId: timer.offerId },
      attempt: 1,
    });

    clock.set(after(24 * 60 * MINUTE));
    expect(await w.runDue()).toEqual({ done: 0, retried: 0, dead: 0 });
    expect(ran).toHaveLength(2);
  });

  it('keeps slow work in a lane of its own, so nothing quick waits behind it', async () => {
    await drain();
    const clock = testClock();
    const quick = recording();
    const slow = recording();
    const documentId = randomUUID();
    await withBusiness(t.db, seeded.first, (scope) =>
      enqueueJob(
        scope,
        { type: 'media.prepare_video', payload: { documentId }, dedupeKey: `test:video:${documentId}` },
        T0,
      ),
    );
    const notice = await queue('offer.notify');

    // The everyday worker passes the video over and runs the notice queued after it.
    const everyday = worker({
      handlers: quick.handlers,
      clock: clock.read,
      lane: { except: SLOW_QUEUE_TYPES },
    });
    expect(await everyday.runDue()).toEqual({ done: 1, retried: 0, dead: 0 });
    expect(quick.ran).toMatchObject([{ type: 'offer.notify', payload: { offerId: notice.offerId } }]);
    expect(await stateOf(`test:video:${documentId}`)).toMatchObject({ status: 'pending', attempts: 0 });

    // The slow worker takes only the video.
    await queue('offer.notify');
    const videos = worker({ handlers: slow.handlers, clock: clock.read, lane: { only: SLOW_QUEUE_TYPES } });
    expect(await videos.runDue()).toEqual({ done: 1, retried: 0, dead: 0 });
    expect(slow.ran).toMatchObject([{ type: 'media.prepare_video', payload: { documentId } }]);
  });

  it('runs the oldest due work first, and work a handler queues for now in the same run', async () => {
    await drain();
    const second = await queue('offer.notify', { runAt: after(2 * MINUTE) });
    const first = await queue('offer.notify', { runAt: after(1 * MINUTE) });
    let followUp: string | undefined;
    const { ran, handlers } = recording();
    const chained: QueueHandlers = {
      ...handlers,
      'offer.notify': async (work, now) => {
        await handlers['offer.notify'](work, now);
        if (work.payload.offerId !== first.offerId) return;
        followUp = (await queue('escalation.notify', { runAt: now })).offerId;
      },
    };
    const w = worker({ handlers: chained, clock: () => after(5 * MINUTE), batchSize: 1 });
    expect(await w.runDue()).toEqual({ done: 3, retried: 0, dead: 0 });
    expect(ran.map((r) => r.type)).toEqual(['offer.notify', 'offer.notify', 'escalation.notify']);
    expect(
      ran.map((r) =>
        'offerId' in r.payload ? r.payload.offerId : 'jobId' in r.payload ? r.payload.jobId : null,
      ),
    ).toEqual([first.offerId, second.offerId, followUp]);
  });
});

describe('timers survive a restart', () => {
  it('a timer set before the process stopped fires in the process that replaces it', async () => {
    await drain();
    const timer = await queue('offer.expire', { runAt: after(30 * MINUTE) });
    // The first process sees nothing due and goes away, taking everything it held in memory with it.
    const before = recording();
    expect(await worker({ handlers: before.handlers, clock: () => after(10 * MINUTE) }).runDue()).toEqual({
      done: 0,
      retried: 0,
      dead: 0,
    });

    const afterRestart = recording();
    const replacement = worker({ handlers: afterRestart.handlers, clock: () => after(31 * MINUTE) });
    expect(await replacement.runDue()).toEqual({ done: 1, retried: 0, dead: 0 });
    expect(before.ran).toEqual([]);
    expect(afterRestart.ran).toMatchObject([{ type: 'offer.expire', payload: { offerId: timer.offerId } }]);
  });

  it('a job whose worker died mid-run is taken up by another once its lease lapses, and not before', async () => {
    await drain();
    const job = await queue('offer.notify');
    // A worker that claims the job and never comes back.
    const died = worker({
      handlers: recording({ 'offer.notify': () => new Promise<never>(() => undefined) }).handlers,
      clock: () => T0,
      leaseMs: 5 * MINUTE,
    });
    void died.runDue();
    await expect.poll(async () => (await stateOf(job.dedupeKey)).attempts).toBe(1);
    expect(await stateOf(job.dedupeKey)).toMatchObject({
      status: 'pending',
      locked_until: after(5 * MINUTE),
    });

    const survivor = recording();
    const clock = testClock(after(4 * MINUTE));
    const w = worker({ handlers: survivor.handlers, clock: clock.read });
    expect(await w.runDue()).toEqual({ done: 0, retried: 0, dead: 0 });
    clock.set(after(5 * MINUTE + 1));
    expect(await w.runDue()).toEqual({ done: 1, retried: 0, dead: 0 });
    expect(survivor.ran).toMatchObject([{ payload: { offerId: job.offerId }, attempt: 2 }]);
    expect(await stateOf(job.dedupeKey)).toMatchObject({ status: 'done', attempts: 2, locked_until: null });
  });
});

describe('work that fails', () => {
  it('is tried again later, backing off, and finishes when the handler recovers', async () => {
    await drain();
    const job = await queue('offer.notify');
    let failures = 2;
    const { ran, handlers } = recording({
      'offer.notify': () => {
        if (failures-- > 0) return Promise.reject(new Error('the channel is down'));
        return Promise.resolve();
      },
    });
    const clock = testClock();
    const w = worker({ handlers, clock: clock.read });

    expect(await w.runDue()).toEqual({ done: 0, retried: 1, dead: 0 });
    expect(await stateOf(job.dedupeKey)).toMatchObject({
      status: 'pending',
      attempts: 1,
      run_at: after(30_000),
      locked_until: null,
      last_error: 'Error: the channel is down',
    });
    // Not before the wait is over.
    clock.set(after(29_000));
    expect(await w.runDue()).toEqual({ done: 0, retried: 0, dead: 0 });
    clock.set(after(30_000));
    expect(await w.runDue()).toEqual({ done: 0, retried: 1, dead: 0 });
    expect(await stateOf(job.dedupeKey)).toMatchObject({ attempts: 2, run_at: after(30_000 + 60_000) });
    clock.set(after(90_000));
    expect(await w.runDue()).toEqual({ done: 1, retried: 0, dead: 0 });
    expect(await stateOf(job.dedupeKey)).toMatchObject({ status: 'done', attempts: 3, last_error: null });
    expect(ran).toEqual([]);
  });

  it('after its last attempt is dead, and somebody is told', async () => {
    await drain();
    const job = await queue('offer.notify', { maxAttempts: 2 });
    const dead: DeadJob[] = [];
    const { handlers } = recording({ 'offer.notify': () => Promise.reject(new TypeError('no such offer')) });
    const clock = testClock();
    const w = worker({
      handlers,
      clock: clock.read,
      retryDelayMs: () => MINUTE,
      onDead: (j) => dead.push(j),
    });

    expect(await w.runDue()).toEqual({ done: 0, retried: 1, dead: 0 });
    expect(dead).toEqual([]);
    clock.set(after(MINUTE));
    expect(await w.runDue()).toEqual({ done: 0, retried: 0, dead: 1 });
    expect(dead).toMatchObject([
      {
        businessId: seeded.first.businessId,
        type: 'offer.notify',
        attempts: 2,
        error: 'TypeError: no such offer',
      },
    ]);
    expect(await stateOf(job.dedupeKey)).toMatchObject({
      status: 'dead',
      attempts: 2,
      finished_at: after(MINUTE),
    });
    // And it is on the console's dead-letter list, for its business only (WP0 done-when).
    const listed = await withBusiness(t.db, seeded.first, (scope) => listDeadLetters(scope));
    expect(listed).toMatchObject([
      {
        type: 'offer.notify',
        attempts: 2,
        maxAttempts: 2,
        lastError: 'TypeError: no such offer',
        diedAt: after(MINUTE),
      },
    ]);
    expect(await withBusiness(t.db, seeded.second, (scope) => listDeadLetters(scope))).toEqual([]);
    // Dead is the end: it is not picked up again.
    clock.set(after(24 * 60 * MINUTE));
    expect(await w.runDue()).toEqual({ done: 0, retried: 0, dead: 0 });
  });

  it('work the vocabulary does not know is dead at once: it could never succeed', async () => {
    await drain();
    const insert = (type: string, payload: object, key: string) =>
      t.admin(
        `insert into queue.jobs (business_id, type, payload, dedupe_key, run_at, max_attempts) values ($1, $2, $3, $4, $5, 8)`,
        [seeded.first.businessId, type, JSON.stringify(payload), key, T0],
      );
    const unknown = `test:${randomUUID()}`;
    const misshapen = `test:${randomUUID()}`;
    await insert('offer.forget', {}, unknown);
    await insert('offer.notify', { offerId: 'not-a-uuid' }, misshapen);
    const dead: DeadJob[] = [];
    const { ran, handlers } = recording();
    expect(await worker({ handlers, clock: () => T0, onDead: (j) => dead.push(j) }).runDue()).toEqual({
      done: 0,
      retried: 0,
      dead: 2,
    });
    expect(ran).toEqual([]);
    expect(dead.map((j) => j.error).sort()).toEqual([
      'Error: offer.forget is not in the queue vocabulary',
      'Error: the payload is not a offer.notify payload',
    ]);
    expect(await stateOf(unknown)).toMatchObject({ status: 'dead', attempts: 1 });
  });

  it('a job that outlives every worker that takes it is given up on, not run for ever', async () => {
    await drain();
    const job = await queue('offer.notify', { maxAttempts: 2 });
    // Two workers have claimed it and died; their leases have lapsed.
    await t.admin(`update queue.jobs set attempts = 2, locked_until = $1 where dedupe_key = $2`, [
      after(MINUTE),
      job.dedupeKey,
    ]);
    const dead: DeadJob[] = [];
    const { ran, handlers } = recording();
    const w = worker({ handlers, clock: () => after(2 * MINUTE), onDead: (j) => dead.push(j) });
    expect(await w.runDue()).toEqual({ done: 0, retried: 0, dead: 1 });
    expect(ran).toEqual([]);
    expect(dead).toMatchObject([{ attempts: 3, error: 'Error: no worker survived an attempt at this job' }]);
  });

  it("runs a type's dead handler once its job is given up on, however it died", async () => {
    await drain();
    const survived = await queue('offer.notify', { maxAttempts: 1 });
    await t.admin(`update queue.jobs set attempts = 1, locked_until = $1 where dedupe_key = $2`, [
      after(MINUTE),
      survived.dedupeKey,
    ]);
    const failing = await queue('offer.notify', { maxAttempts: 1 });
    const given: QueueWork[] = [];
    const { handlers } = recording({
      'offer.notify': (work) =>
        work.payload.offerId === failing.offerId ? Promise.reject(new Error('no')) : Promise.resolve(),
    });
    const w = worker({
      handlers,
      deadHandlers: { 'offer.notify': async (work) => void given.push(work) },
      clock: () => after(2 * MINUTE),
    });
    expect(await w.runDue()).toEqual({ done: 0, retried: 0, dead: 2 });
    expect(given.map((work) => work.payload)).toEqual(
      expect.arrayContaining([{ offerId: survived.offerId }, { offerId: failing.offerId }]),
    );
    expect(given).toHaveLength(2);
  });

  it.each([false, true])('retries failed dead handling after a lease expires (%s)', async (exhausted) => {
    await drain();
    const job = await queue('offer.notify', { maxAttempts: 1 });
    if (exhausted) await t.admin('update queue.jobs set attempts = 1 where dedupe_key = $1', [job.dedupeKey]);
    const checkout = await queue('checkout.expire', { maxAttempts: 8, runAt: after(1) });
    await t.admin('update queue.jobs set attempts = 7 where dedupe_key = $1', [checkout.dedupeKey]);
    const { ran, handlers } = recording({
      'offer.notify': async () => {
        throw new Error('failed');
      },
    });
    let now = after(2);
    let attempts = 0;
    const errors: unknown[] = [];
    const dead: DeadJob[] = [];
    const w = worker({
      handlers,
      clock: () => now,
      leaseMs: MINUTE,
      onError: (error) => void errors.push(error),
      onDead: (job) => void dead.push(job),
      deadHandlers: {
        'offer.notify': async () => {
          if (++attempts === 1) throw new Error('desk unavailable');
        },
      },
    });
    expect(await w.runDue()).toEqual({ done: 1, retried: 1, dead: 0 });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ message: 'desk unavailable' });
    expect(dead).toHaveLength(0);
    expect(await stateOf(job.dedupeKey)).toMatchObject({
      status: 'pending',
      locked_until: new Date(now.getTime() + MINUTE),
      finished_at: null,
    });
    expect(ran).toMatchObject([{ type: 'checkout.expire', attempt: 8 }]);
    expect(await stateOf(checkout.dedupeKey)).toMatchObject({ status: 'done', attempts: 8 });
    expect(await w.runDue()).toEqual({ done: 0, retried: 0, dead: 0 });
    now = after(2 * MINUTE);
    expect(await w.runDue()).toEqual({ done: 0, retried: 0, dead: 1 });
    expect(attempts).toBe(2);
    expect(dead).toHaveLength(1);
    expect(await stateOf(job.dedupeKey)).toMatchObject({ status: 'dead' });
  });

  it('waits half a minute, then doubles, to an hour at most', () => {
    expect([1, 2, 3, 8, 20].map(defaultRetryDelayMs)).toEqual([
      30_000, 60_000, 120_000, 3_600_000, 3_600_000,
    ]);
  });
});

describe('polling', () => {
  it('picks up due work by itself until it is stopped', async () => {
    await drain();
    const { ran, handlers } = recording();
    const w = worker({ handlers, clock: () => T0 });
    w.start(5);
    w.start(5); // a second start is the same loop, not a second one
    const first = await queue('offer.notify');
    await expect.poll(() => ran.length).toBe(1);
    await w.stop();

    const second = await queue('offer.notify');
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(ran.map((r) => 'offerId' in r.payload && r.payload.offerId)).toEqual([first.offerId]);
    expect(await stateOf(second.dedupeKey)).toMatchObject({ status: 'pending', attempts: 0 });
  });

  it('a stop lets the batch in hand finish and takes no further batch', async () => {
    await drain();
    let release = () => {};
    const { ran, handlers } = recording();
    const held: QueueHandlers = {
      ...handlers,
      'offer.notify': async (work, now) => {
        await handlers['offer.notify'](work, now);
        await new Promise<void>((resolve) => (release = resolve));
      },
    };
    const first = await queue('offer.notify', { runAt: after(1 * MINUTE) });
    const second = await queue('offer.notify', { runAt: after(2 * MINUTE) });
    const w = worker({ handlers: held, clock: () => after(5 * MINUTE), batchSize: 1 });
    w.start(5);
    await expect.poll(() => ran.length).toBe(1);
    const stopped = w.stop();
    release();
    await stopped;

    expect(ran.map((r) => 'offerId' in r.payload && r.payload.offerId)).toEqual([first.offerId]);
    expect(await stateOf(first.dedupeKey)).toMatchObject({ status: 'done', attempts: 1 });
    expect(await stateOf(second.dedupeKey)).toMatchObject({ status: 'pending', attempts: 0 });
  });

  it('carries on when a poll fails, and says so', async () => {
    const errors: unknown[] = [];
    let polls = 0;
    const flaky = worker({
      handlers: recording().handlers,
      clock: () => {
        if (polls++ === 0) throw new Error('the database is away');
        return T0;
      },
      onError: (error) => errors.push(error),
    });
    flaky.start(5);
    await expect.poll(() => polls).toBeGreaterThan(2);
    await flaky.stop();
    expect(errors).toHaveLength(1);
  });
});

describe('starting the worker', () => {
  it('refuses a routing table that is not ours', () => {
    vi.stubEnv('HANDY_OSRM_URL', 'https://api.tomtom.com');
    try {
      expect(() => worker({ handlers: recording().handlers })).toThrow(/HANDY_OSRM_ALLOWED_HOSTS/);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

/** Deterministic schedules from the reliability investigation: no real timers or provider IO. */
const latch = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

describe('claim ownership across expired and overlapping workers', () => {
  it('Q1 keeps the completed result unchanged after an old nonterminal failure; no resurrection', async () => {
    await drain();
    const job = await queue('offer.notify');
    const clock = testClock();
    const entered = latch(),
      release = latch();
    const executions: number[] = [];
    const { handlers } = recording({
      'offer.notify': async (work) => {
        executions.push(work.attempt);
        if (work.attempt === 1) {
          entered.resolve();
          await release.promise;
          throw new Error('late failure');
        }
      },
    });
    const options = { handlers, clock: clock.read, leaseMs: 100, retryDelayMs: () => 0 };
    const stale = worker(options).runDue();
    await entered.promise;
    expect(await worker(options).runDue()).toEqual({ done: 0, retried: 0, dead: 0 });
    clock.set(after(100));
    expect(await worker(options).runDue()).toEqual({ done: 1, retried: 0, dead: 0 });
    const completed = await stateOf(job.dedupeKey);
    release.resolve();
    expect(await stale).toEqual({ done: 0, retried: 0, dead: 0 });
    expect(await stateOf(job.dedupeKey)).toEqual(completed);
    clock.set(after(1000));
    expect(await worker(options).runDue()).toEqual({ done: 0, retried: 0, dead: 0 });
    expect(executions).toEqual([1, 2]);
  });

  it.each(['success', 'failure'] as const)(
    'Q2 late %s cannot clear a successor lease or exhaust its active job',
    async (late) => {
      await drain();
      const job = await queue('offer.notify', { maxAttempts: 2 });
      const clock = testClock();
      const enteredA = latch(),
        releaseA = latch(),
        enteredB = latch(),
        releaseB = latch();
      const dead = vi.fn(),
        recovery = vi.fn();
      const executions: number[] = [];
      const { handlers } = recording({
        'offer.notify': async (work) => {
          executions.push(work.attempt);
          if (work.attempt === 1) {
            enteredA.resolve();
            await releaseA.promise;
            if (late === 'failure') throw new Error('old failure');
          } else {
            enteredB.resolve();
            await releaseB.promise;
          }
        },
      });
      const options = {
        handlers,
        clock: clock.read,
        leaseMs: 100,
        retryDelayMs: () => 0,
        onDead: dead,
        deadHandlers: { 'offer.notify': recovery },
      };
      const stale = worker(options).runDue();
      await enteredA.promise;
      clock.set(after(101));
      const successor = worker(options).runDue();
      await enteredB.promise;
      const owned = await stateOf(job.dedupeKey);
      expect(owned).toMatchObject({ status: 'pending', attempts: 2, locked_until: after(201) });
      releaseA.resolve();
      expect(await stale).toEqual({ done: 0, retried: 0, dead: 0 });
      expect(await stateOf(job.dedupeKey)).toEqual(owned);
      expect(await worker(options).runDue()).toEqual({ done: 0, retried: 0, dead: 0 });
      expect(dead).not.toHaveBeenCalled();
      expect(recovery).not.toHaveBeenCalled();
      releaseB.resolve();
      expect(await successor).toEqual({ done: 1, retried: 0, dead: 0 });
      expect(await stateOf(job.dedupeKey)).toMatchObject({ status: 'done', attempts: 2, last_error: null });
      expect(executions).toEqual([1, 2]);
    },
  );

  it.each(['success', 'failure'] as const)(
    'an old %s cannot replace a newer dead result or call recovery',
    async (late) => {
      await drain();
      const job = await queue('offer.notify', { maxAttempts: 2 });
      const clock = testClock();
      const entered = latch(),
        release = latch();
      const dead = vi.fn(),
        recovery = vi.fn();
      const { handlers } = recording({
        'offer.notify': async (work) => {
          if (work.attempt === 1) {
            entered.resolve();
            await release.promise;
            if (late === 'success') return;
          }
          throw new Error(work.attempt === 1 ? 'old failure' : 'current failure');
        },
      });
      const options = {
        handlers,
        clock: clock.read,
        leaseMs: 100,
        onDead: dead,
        deadHandlers: { 'offer.notify': recovery },
      };
      const stale = worker(options).runDue();
      await entered.promise;
      clock.set(after(101));
      expect(await worker(options).runDue()).toEqual({ done: 0, retried: 0, dead: 1 });
      const terminal = await stateOf(job.dedupeKey);
      expect(terminal).toMatchObject({ status: 'dead', attempts: 2, last_error: 'Error: current failure' });
      expect(recovery).toHaveBeenCalledTimes(1);
      expect(recovery.mock.calls[0]?.[1]).toMatchObject({ businessId: seeded.first.businessId });
      release.resolve();
      expect(await stale).toEqual({ done: 0, retried: 0, dead: 0 });
      expect(await stateOf(job.dedupeKey)).toEqual(terminal);
      expect(dead).toHaveBeenCalledTimes(1);
      expect(recovery).toHaveBeenCalledTimes(1);
    },
  );

  it('does not execute a batch row that expired while waiting for the preceding handler', async () => {
    await drain();
    const first = await queue('offer.notify');
    const second = await queue('offer.notify', { runAt: after(1) });
    const clock = testClock(after(2));
    const ran: string[] = [];
    const w = worker({
      clock: clock.read,
      leaseMs: 100,
      handlers: recording({
        'offer.notify': async (work) => {
          ran.push(work.payload.offerId);
          clock.set(after(102));
          await w.stop();
        },
      }).handlers,
    });
    expect(await w.runDue()).toEqual({ done: 0, retried: 0, dead: 0 });
    expect(ran).toEqual([first.offerId]);
    expect(await stateOf(second.dedupeKey)).toMatchObject({ status: 'pending', attempts: 1 });
  });
});

it('commits durable terminal work and dead status together, rolling both back when recovery fails', async () => {
  await drain();
  const job = await queue('offer.notify', { maxAttempts: 1 });
  const childKey = `terminal:${job.offerId}`;
  const clock = testClock();
  const dead = vi.fn();
  let recoveryAttempts = 0;
  const w = worker({
    clock: clock.read,
    leaseMs: 100,
    onDead: dead,
    handlers: recording({
      'offer.notify': async () => {
        throw new Error('job failed');
      },
    }).handlers,
    deadHandlers: {
      'offer.notify': async (work, scope) => {
        expect(scope.businessId).toBe(work.businessId);
        await enqueueJob(
          scope,
          { type: 'offer.expire', payload: { offerId: job.offerId }, dedupeKey: childKey },
          clock.read(),
        );
        if (++recoveryAttempts === 1) throw new Error('recovery not committed');
      },
    },
  });
  expect(await w.runDue()).toEqual({ done: 0, retried: 1, dead: 0 });
  expect(await t.admin('select id from queue.jobs where dedupe_key=$1', [childKey])).toEqual([]);
  expect(await stateOf(job.dedupeKey)).toMatchObject({
    status: 'pending',
    attempts: 1,
    locked_until: after(100),
  });
  expect(dead).not.toHaveBeenCalled();
  clock.set(after(101));
  expect(await w.runDue()).toEqual({ done: 1, retried: 0, dead: 1 });
  expect(await stateOf(job.dedupeKey)).toMatchObject({ status: 'dead', attempts: 2 });
  expect(await stateOf(childKey)).toMatchObject({ status: 'done', attempts: 1 });
  expect(recoveryAttempts).toBe(2);
  expect(dead).toHaveBeenCalledTimes(1);
});
