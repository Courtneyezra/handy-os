/**
 * The queue's consumer on a database: work runs when its time comes and once, a timer outlives the
 * process that set it, a failure is tried again and then reported, and a dead worker's job is taken
 * up by another.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { keepInboundForRetry, retryInboundReceipt } from '@handy-os/comms';
import { appendEvent, enqueueJob, listDeadLetters, withBusiness } from '@handy-os/db';
import { systemActor } from '@handy-os/contracts';
import {
  createTestDatabase,
  refuseInserts,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  createWorker,
  defaultRetryDelayMs,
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
    'call.missed_check': note,
    'case.model_retry': note,
    'case.staff_return': note,
    'case.draft_retry': note,
    'inbound.message.retry': note,
    'desk.holding_line': note,
    'extra.price': note,
    'extra.chase': note,
    'extra.alert': note,
    'desk.delivery_unknown_due': note,
    'desk.inbound_recovery_due': note,
    'quote.send_link': note,
    'landlord.price_reminder': note,
    'landlord.emergency_notice': note,
    'landlord.finished_notice': note,
    'landlord_plan.notice': note,
    'night_visit.tick': note,
    'night_visit.told': note,
    'night_visit.alert_ben': note,
    'night_visit.refund_charge': note,
    'night_visit.price_rest': note,
    'landlord_plan.auto_book': note,
    'landlord_plan.booked_notice': note,
    'quote.follow_up': note,
    'landlord.join': note,
    'booking.confirm_notice': note,
    'job.cancelled_notice': note,
    'tenant_picks.link_notice': note,
    'tenant_picks.window_end': note,
    'booking.reminder_run': note,
    'booking.reminder': note,
    'availability.nudge_run': note,
    'availability.nudge': note,
    'availability.week_confirmed': note,
    'picks.no_offer_alert': note,
    'picks.offers_close': note,
    'picks.ben_owns': note,
    'picks.unclaimed': note,
    'picks.flex_due': note,
    'picks.gap_ask': note,
    'picks.gap_lapse': note,
    'picks.offer_lapse': note,
    'picks.tell_customer': note,
    'picks.alert': note,
    'media.review_due': note,
    'communication.confirm_preference': note,
    'communication.stop_resume_check': note,
    'greeting.follow_up': note,
    'masked.reassigned': note,
    'call.remind': note,
    'call.follow_up': note,
    'call.ben_missed': note,
    'call.ready_check': note,
    'call.line_check': note,
    'call.line_notice': note,
    'call.ring': note,
    'call.alert': note,
    'quote.redraft': note,
    'quote.restart': note,
    'quote.wait_update': note,
    'quote.wait_alert': note,
    'quote.tell_availability': note,
    'quote.refresh_flex': note,
    'quote.flex_refresh': note,
    'quote.flex_renew': note,
    'desk.waiting_notice': note,
    'masked.relay': note,
    'handyman.backstop': note,
    'booking.day_move': note,
    'booking.address_ask': note,
    'booking.address_check': note,
    'booking.paid_day_ask': note,
    'booking.paid_day_fallback': note,
    'booking.late_notice': note,
    'job.early_start_door_wait': note,
    'handyman.notify': note,
    'customer.handyman_assigned': note,
    'checkout.expire': note,
    'checkout.cancel_payment': note,
    'invoice.remind': note,
    'feed.post_job': note,
    'invoice.present': note,
    'call.recording.store': note,
    'call.summarise': note,
    'payout.weekly_run': note,
    'desk_score.nightly': note,
    'measuring_agent.weekly': note,
    'growth.draft_lapse': note,
    'growth.weekly': note,
    'growth.preview_clear': note,
    'growth.search_console': note,
    'growth.maps_rank': note,
    'growth.ad_scan': note,
    'growth.page_indexing': note,
    'materials.import': note,
    'lone_pay.recheck': note,
    'gas_card.renewal': note,
    'team.paper_returned': note,
    'home_paper.notice': note,
    'home_visit.report': note,
    'home_visit.called_off': note,
    'home_visit.finding': note,
    'home_issue.price': note,
    'home_issue.tenant_notice': note,
    'home_visit.room_read': note,
    'home_visit.late_notice': note,
    ...on,
  };
  return { ran, handlers };
}

const queue = (
  type: 'checkout.expire' | 'checkout.cancel_payment' | 'invoice.present',
  options: { runAt?: Date; maxAttempts?: number; business?: SeededBusiness } = {},
) => {
  const id = randomUUID();
  const dedupeKey = `test:${id}`;
  return withBusiness(t.db, options.business ?? seeded.first, async (scope) => {
    await enqueueJob(
      scope,
      type === 'invoice.present'
        ? { type, payload: { jobId: id }, dedupeKey, ...options }
        : { type, payload: { checkoutId: id }, dedupeKey, ...options },
      T0,
    );
    return { id, dedupeKey };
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

describe('a rule on the decision record', () => {
  // Intent: HAO-1117, "every action of each rule is on the decision record with its skill and reason".
  const recorded = (queueDedupeKey: string) =>
    t.admin<{ payload: unknown; type: string }>(
      `select e.type, e.payload from events e join queue.jobs q on e.idempotency_key = 'rule.acted:' || q.id::text
       where q.dedupe_key = $1`,
      [queueDedupeKey],
    );

  it('is recorded once the work has run, with the rule and its skill', async () => {
    await drain();
    const clock = testClock();
    const { handlers } = recording();
    const w = worker({ handlers, clock: clock.read });
    const { dedupeKey } = await queue('checkout.expire');
    await w.runDue();
    expect(await recorded(dedupeKey)).toEqual([
      { type: 'rule.acted', payload: { rule: 'checkout.expire', skill: 'money' } },
    ]);
  });

  it('is not recorded for work that failed, and a record that fails does not undo the work', async () => {
    await drain();
    const clock = testClock();
    const failing = recording({ 'checkout.expire': () => Promise.reject(new Error('boom')) });
    const w = worker({ handlers: failing.handlers, clock: clock.read, retryDelayMs: () => 60 * MINUTE });
    const { dedupeKey } = await queue('checkout.expire');
    await w.runDue();
    expect(await recorded(dedupeKey)).toEqual([]);

    await drain();
    const told: unknown[] = [];
    const ok = recording();
    const w2 = worker({ handlers: ok.handlers, clock: clock.read, onError: (error) => told.push(error) });
    const second = await queue('invoice.present');
    expect(await w2.runDue()).toEqual({ done: 1, retried: 0, dead: 0 });
    expect(await stateOf(second.dedupeKey)).toMatchObject({ status: 'done' });
    // The job id the work names is no job, so its record is refused and told, not retried.
    expect(told).toHaveLength(1);
  });
});

describe('a rule on the decision record, under the claim lock', () => {
  // Intent: HAO-1117 review, "the record is written under the claim's lock, at the settling clock".
  const stamped = (dedupeKey: string) =>
    t.admin<{ at: Date }>(
      `select e.occurred_at as at from events e join queue.jobs q on e.idempotency_key = 'rule.acted:' || q.id::text
       where q.dedupe_key = $1`,
      [dedupeKey],
    );

  it('is stamped with the clock the queue settles at, not the one the work started at', async () => {
    await drain();
    const clock = testClock();
    const { handlers } = recording({
      'checkout.expire': async () => {
        clock.set(after(2 * MINUTE));
      },
    });
    const w = worker({ handlers, clock: clock.read, leaseMs: 5 * MINUTE });
    const { dedupeKey } = await queue('checkout.expire');
    await w.runDue();
    expect((await stamped(dedupeKey)).map((row) => row.at)).toEqual([after(2 * MINUTE)]);
  });

  it('is not written by an attempt whose lease lapsed during the work; the attempt that settles writes it', async () => {
    await drain();
    const clock = testClock();
    let attempts = 0;
    const { handlers } = recording({
      'checkout.expire': async () => {
        attempts += 1;
        // The first attempt outlives its lease; the second settles a minute later, inside its own.
        clock.set(after(attempts === 1 ? 10 * MINUTE : 11 * MINUTE));
      },
    });
    const w = worker({ handlers, clock: clock.read, leaseMs: 5 * MINUTE });
    const { dedupeKey } = await queue('checkout.expire');
    await w.runDue();
    expect(attempts).toBe(2);
    expect(await stateOf(dedupeKey)).toMatchObject({ status: 'done', attempts: 2 });
    expect((await stamped(dedupeKey)).map((row) => row.at)).toEqual([after(11 * MINUTE)]);
  });
});

describe('running due work', () => {
  it('runs a job once its time has come, in its own business, and never again', async () => {
    await drain();
    const clock = testClock();
    const { ran, handlers } = recording();
    const w = worker({ handlers, clock: clock.read });
    const now = await queue('checkout.expire');
    const timer = await queue('checkout.cancel_payment', {
      runAt: after(30 * MINUTE),
      business: seeded.second,
    });

    expect(await w.runDue()).toEqual({ done: 1, retried: 0, dead: 0 });
    expect(ran).toMatchObject([
      {
        businessId: seeded.first.businessId,
        type: 'checkout.expire',
        payload: { checkoutId: now.id },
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
      type: 'checkout.cancel_payment',
      payload: { checkoutId: timer.id },
      attempt: 1,
    });

    clock.set(after(24 * 60 * MINUTE));
    expect(await w.runDue()).toEqual({ done: 0, retried: 0, dead: 0 });
    expect(ran).toHaveLength(2);
  });

  it('runs the oldest due work first, and work a handler queues for now in the same run', async () => {
    await drain();
    const second = await queue('checkout.expire', { runAt: after(2 * MINUTE) });
    const first = await queue('checkout.expire', { runAt: after(1 * MINUTE) });
    let followUp: string | undefined;
    const { ran, handlers } = recording();
    const chained: QueueHandlers = {
      ...handlers,
      'checkout.expire': async (work, now) => {
        await handlers['checkout.expire'](work, now);
        if (work.payload.checkoutId !== first.id) return;
        followUp = (await queue('invoice.present', { runAt: now })).id;
      },
    };
    const w = worker({ handlers: chained, clock: () => after(5 * MINUTE), batchSize: 1 });
    expect(await w.runDue()).toEqual({ done: 3, retried: 0, dead: 0 });
    expect(ran.map((r) => r.type)).toEqual(['checkout.expire', 'checkout.expire', 'invoice.present']);
    expect(
      ran.map((r) =>
        'checkoutId' in r.payload ? r.payload.checkoutId : 'jobId' in r.payload ? r.payload.jobId : null,
      ),
    ).toEqual([first.id, second.id, followUp]);
  });
});

describe('a worker with its own lane', () => {
  it('takes only its lane’s jobs, and the worker for the rest never takes them, so a slow type cannot delay the others', async () => {
    await drain();
    const slow = await queue('invoice.present');
    const other = await queue('checkout.expire');
    const clock = () => after(MINUTE);
    const mainRan = recording();
    const main = worker({ handlers: mainRan.handlers, clock, lane: { except: ['invoice.present'] } });
    expect(await main.runDue()).toEqual({ done: 1, retried: 0, dead: 0 });
    expect(mainRan.ran.map((r) => r.type)).toEqual(['checkout.expire']);
    expect((await stateOf(slow.dedupeKey)).status).toBe('pending');
    const laneRan = recording();
    const lane = worker({ handlers: laneRan.handlers, clock, lane: { only: ['invoice.present'] } });
    expect(await lane.runDue()).toEqual({ done: 1, retried: 0, dead: 0 });
    expect(laneRan.ran.map((r) => r.type)).toEqual(['invoice.present']);
    expect((await stateOf(other.dedupeKey)).status).toBe('done');
    expect((await stateOf(slow.dedupeKey)).status).toBe('done');
  });
});

describe('timers survive a restart', () => {
  it('a timer set before the process stopped fires in the process that replaces it', async () => {
    await drain();
    const timer = await queue('checkout.cancel_payment', { runAt: after(30 * MINUTE) });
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
    expect(afterRestart.ran).toMatchObject([
      { type: 'checkout.cancel_payment', payload: { checkoutId: timer.id } },
    ]);
  });

  it('a job whose worker died mid-run is taken up by another once its lease lapses, and not before', async () => {
    await drain();
    const job = await queue('checkout.expire');
    // A worker that claims the job and never comes back.
    const died = worker({
      handlers: recording({ 'checkout.expire': () => new Promise<never>(() => undefined) }).handlers,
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
    expect(survivor.ran).toMatchObject([{ payload: { checkoutId: job.id }, attempt: 2 }]);
    expect(await stateOf(job.dedupeKey)).toMatchObject({ status: 'done', attempts: 2, locked_until: null });
  });
});

describe('work that fails', () => {
  it('is tried again later, backing off, and finishes when the handler recovers', async () => {
    await drain();
    const job = await queue('checkout.expire');
    let failures = 2;
    const { ran, handlers } = recording({
      'checkout.expire': () => {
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
    const job = await queue('checkout.expire', { maxAttempts: 2 });
    const dead: DeadJob[] = [];
    const { handlers } = recording({
      'checkout.expire': () => Promise.reject(new TypeError('no such checkout')),
    });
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
        type: 'checkout.expire',
        attempts: 2,
        error: 'TypeError: no such checkout',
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
        type: 'checkout.expire',
        attempts: 2,
        maxAttempts: 2,
        lastError: 'TypeError: no such checkout',
        diedAt: after(MINUTE),
      },
    ]);
    expect(await withBusiness(t.db, seeded.second, (scope) => listDeadLetters(scope))).toEqual([]);
    // Dead is the end: it is not picked up again.
    clock.set(after(24 * 60 * MINUTE));
    expect(await w.runDue()).toEqual({ done: 0, retried: 0, dead: 0 });
  });

  // A bug fix: neither erasure nor retention reaches a queue row, so the error stored on one must not
  // carry a failed query's values, which can be a person's words.
  it('stores and reports a failed query without the values it carried', async () => {
    await drain();
    const words = 'Water is coming through the kitchen ceiling.';
    const message = {
      channel: 'whatsapp' as const,
      from: '+447700900871',
      to: seeded.first.businessPhone,
      body: words,
      providerMessageId: 'SMqueueerrortext',
    };
    await keepInboundForRetry(t.db, seeded.first, message, new Error('the database was away'), {
      now: () => T0,
    });
    const dead: DeadJob[] = [];
    const { handlers } = recording({
      'inbound.message.retry': (work, now) =>
        retryInboundReceipt(t.db, { businessId: work.businessId }, work.payload.receiptId, {
          now: () => now,
        }),
    });
    const clock = testClock();
    const w = worker({
      handlers,
      clock: clock.read,
      retryDelayMs: () => MINUTE,
      onDead: (j) => dead.push(j),
    });
    const stored: Awaited<ReturnType<typeof stateOf>>[] = [];
    const lift = await refuseInserts(t, 'turns', `new.body = '${words}'`);
    try {
      for (let minute = 1; minute <= 5; minute++) {
        clock.set(after(minute * MINUTE));
        await w.runDue();
        stored.push(await stateOf(`inbound.message.retry:whatsapp:${message.providerMessageId}`));
      }
    } finally {
      await lift();
    }

    expect(stored.map((row) => row.status)).toEqual(['pending', 'pending', 'pending', 'pending', 'dead']);
    for (const text of [...stored.map((row) => row.last_error), ...dead.map((job) => job.error)]) {
      expect(text).toContain('Failed query: insert into "turns"');
      expect(text).not.toContain(words);
    }
    expect(dead).toHaveLength(1);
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
    await insert('checkout.forget', {}, unknown);
    await insert('checkout.expire', { checkoutId: 'not-a-uuid' }, misshapen);
    const dead: DeadJob[] = [];
    const { ran, handlers } = recording();
    expect(await worker({ handlers, clock: () => T0, onDead: (j) => dead.push(j) }).runDue()).toEqual({
      done: 0,
      retried: 0,
      dead: 2,
    });
    expect(ran).toEqual([]);
    expect(dead.map((j) => j.error).sort()).toEqual([
      'Error: checkout.forget is not in the queue vocabulary',
      'Error: the payload is not a checkout.expire payload',
    ]);
    expect(await stateOf(unknown)).toMatchObject({ status: 'dead', attempts: 1 });
  });

  it('a job that outlives every worker that takes it is given up on, not run for ever', async () => {
    await drain();
    const job = await queue('checkout.expire', { maxAttempts: 2 });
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
    const survived = await queue('checkout.expire', { maxAttempts: 1 });
    await t.admin(`update queue.jobs set attempts = 1, locked_until = $1 where dedupe_key = $2`, [
      after(MINUTE),
      survived.dedupeKey,
    ]);
    const failing = await queue('checkout.expire', { maxAttempts: 1 });
    const given: QueueWork[] = [];
    const { handlers } = recording({
      'checkout.expire': (work) =>
        work.payload.checkoutId === failing.id ? Promise.reject(new Error('no')) : Promise.resolve(),
    });
    const w = worker({
      handlers,
      deadHandlers: { 'checkout.expire': async (work) => void given.push(work) },
      clock: () => after(2 * MINUTE),
    });
    expect(await w.runDue()).toEqual({ done: 0, retried: 0, dead: 2 });
    expect(given.map((work) => work.payload)).toEqual(
      expect.arrayContaining([{ checkoutId: survived.id }, { checkoutId: failing.id }]),
    );
    expect(given).toHaveLength(2);
  });

  it.each([false, true])('retries failed dead handling after a lease expires (%s)', async (exhausted) => {
    await drain();
    const job = await queue('checkout.cancel_payment', { maxAttempts: 1 });
    if (exhausted) await t.admin('update queue.jobs set attempts = 1 where dedupe_key = $1', [job.dedupeKey]);
    const checkout = await queue('checkout.expire', { maxAttempts: 8, runAt: after(1) });
    await t.admin('update queue.jobs set attempts = 7 where dedupe_key = $1', [checkout.dedupeKey]);
    const { ran, handlers } = recording({
      'checkout.cancel_payment': async () => {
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
        'checkout.cancel_payment': async () => {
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
    const first = await queue('checkout.expire');
    await expect.poll(() => ran.length).toBe(1);
    await w.stop();

    const second = await queue('checkout.expire');
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(ran.map((r) => 'checkoutId' in r.payload && r.payload.checkoutId)).toEqual([first.id]);
    expect(await stateOf(second.dedupeKey)).toMatchObject({ status: 'pending', attempts: 0 });
  });

  it('a stop lets the batch in hand finish and takes no further batch', async () => {
    await drain();
    let release = () => {};
    const { ran, handlers } = recording();
    const held: QueueHandlers = {
      ...handlers,
      'checkout.expire': async (work, now) => {
        await handlers['checkout.expire'](work, now);
        await new Promise<void>((resolve) => (release = resolve));
      },
    };
    const first = await queue('checkout.expire', { runAt: after(1 * MINUTE) });
    const second = await queue('checkout.expire', { runAt: after(2 * MINUTE) });
    const w = worker({ handlers: held, clock: () => after(5 * MINUTE), batchSize: 1 });
    w.start(5);
    await expect.poll(() => ran.length).toBe(1);
    const stopped = w.stop();
    release();
    await stopped;

    expect(ran.map((r) => 'checkoutId' in r.payload && r.payload.checkoutId)).toEqual([first.id]);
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
    const job = await queue('checkout.expire');
    const clock = testClock();
    const entered = latch(),
      release = latch();
    const executions: number[] = [];
    const { handlers } = recording({
      'checkout.expire': async (work) => {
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
      const job = await queue('checkout.expire', { maxAttempts: 2 });
      const clock = testClock();
      const enteredA = latch(),
        releaseA = latch(),
        enteredB = latch(),
        releaseB = latch();
      const dead = vi.fn(),
        recovery = vi.fn();
      const executions: number[] = [];
      const { handlers } = recording({
        'checkout.expire': async (work) => {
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
        deadHandlers: { 'checkout.expire': recovery },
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
      const job = await queue('checkout.expire', { maxAttempts: 2 });
      const clock = testClock();
      const entered = latch(),
        release = latch();
      const dead = vi.fn(),
        recovery = vi.fn();
      const { handlers } = recording({
        'checkout.expire': async (work) => {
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
        deadHandlers: { 'checkout.expire': recovery },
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
    const first = await queue('checkout.expire');
    const second = await queue('checkout.expire', { runAt: after(1) });
    const clock = testClock(after(2));
    const ran: string[] = [];
    const w = worker({
      clock: clock.read,
      leaseMs: 100,
      handlers: recording({
        'checkout.expire': async (work) => {
          ran.push(work.payload.checkoutId);
          clock.set(after(102));
          await w.stop();
        },
      }).handlers,
    });
    expect(await w.runDue()).toEqual({ done: 0, retried: 0, dead: 0 });
    expect(ran).toEqual([first.id]);
    expect(await stateOf(second.dedupeKey)).toMatchObject({ status: 'pending', attempts: 1 });
  });
});

it('commits durable terminal work and dead status together, rolling both back when recovery fails', async () => {
  await drain();
  const job = await queue('checkout.expire', { maxAttempts: 1 });
  const childKey = `terminal:${job.id}`;
  const clock = testClock();
  const dead = vi.fn();
  let recoveryAttempts = 0;
  const w = worker({
    clock: clock.read,
    leaseMs: 100,
    onDead: dead,
    handlers: recording({
      'checkout.expire': async () => {
        throw new Error('job failed');
      },
    }).handlers,
    deadHandlers: {
      'checkout.expire': async (work, scope) => {
        expect(scope.businessId).toBe(work.businessId);
        await enqueueJob(
          scope,
          { type: 'checkout.cancel_payment', payload: { checkoutId: job.id }, dedupeKey: childKey },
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

describe('a rule’s recovery on the decision record', () => {
  // Intent: HAO-1117 review, "a recovery is its own recorded action, and a refused record never undoes it".
  const recovered = (dedupeKey: string) =>
    t.admin<{ payload: unknown }>(
      `select e.payload from events e join queue.jobs q on e.idempotency_key = 'rule.acted:' || q.id::text || ':recovered'
       where q.dedupe_key = $1`,
      [dedupeKey],
    );
  const effects = (key: string) =>
    t.admin(`select id from events where idempotency_key = $1`, [`test:recovery:${key}`]);

  const dying = async () => {
    await drain();
    const job = await queue('checkout.expire', { maxAttempts: 1 });
    const failing = recording({ 'checkout.expire': () => Promise.reject(new Error('no')) });
    const deadHandlers = {
      'checkout.expire': (work: QueueWork<'checkout.expire'>, scope: Parameters<typeof appendEvent>[0]) =>
        appendEvent(scope, {
          type: 'job.stage_changed',
          actor: systemActor('test'),
          subjectId: seeded.first.jobId,
          payload: { from: 'quoted', to: 'quoted' },
          idempotencyKey: `test:recovery:${work.payload.checkoutId}`,
        }),
    };
    return { job, failing, deadHandlers };
  };

  it('is recorded as the recovery, apart from the work, when the queue gave the work up', async () => {
    const { job, failing, deadHandlers } = await dying();
    const w = worker({ handlers: failing.handlers, deadHandlers, clock: testClock().read });
    expect(await w.runDue()).toEqual({ done: 0, retried: 0, dead: 1 });
    expect(await recovered(job.dedupeKey)).toEqual([
      { payload: { rule: 'checkout.expire', skill: 'money', phase: 'recovered' } },
    ]);
  });

  it('keeps the recovery and the dead status when its record is refused', async () => {
    const { job, failing, deadHandlers } = await dying();
    await t.admin(
      `create function refuse_rule_record() returns trigger language plpgsql as $$
         begin if new.type = 'rule.acted' then raise exception 'refused'; end if; return new; end $$`,
    );
    await t.admin(
      `create trigger refuse_rule_record before insert on events for each row execute function refuse_rule_record()`,
    );
    const told: unknown[] = [];
    try {
      const w = worker({
        handlers: failing.handlers,
        deadHandlers,
        clock: testClock().read,
        onError: (error) => told.push(error),
      });
      expect(await w.runDue()).toEqual({ done: 0, retried: 0, dead: 1 });
    } finally {
      await t.admin(`drop trigger refuse_rule_record on events`);
      await t.admin(`drop function refuse_rule_record()`);
    }
    expect(told).toHaveLength(1);
    expect(await stateOf(job.dedupeKey)).toMatchObject({ status: 'dead' });
    expect(await effects(job.id)).toHaveLength(1);
    expect(await recovered(job.dedupeKey)).toEqual([]);
  });
});
