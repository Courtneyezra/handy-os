/**
 * The offer chain run by the worker, end to end on a database, with a clock the test moves and a
 * notifier that sends nothing: lead matched, handyman told, thirty minutes, next handyman, operator.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createFakeProviders } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { loadPrincipal } from '@handy-os/identity';
import { createFakePaymentProvider } from '@handy-os/money';
import { and, eq } from 'drizzle-orm';
import { assignByOperator, respondToOffer, startOfferChain, type ChainStep } from '@handy-os/orchestration';
import {
  addTestHandyman,
  addTestJob,
  createFakeNotifier,
  milesNorth,
  type FakeNotifier,
} from '@handy-os/orchestration/testing';
import { draftQuoteFromIntake, approveOrEditQuote, deliverApprovedQuote } from '@handy-os/quoting';
import { createFakeModel, createFakeRunner } from '@handy-os/quoting/testing';
import { setStandingDay } from '@handy-os/scheduling';
import { queueHandlers } from './handlers';
import { createWorker, type DeadJob } from './queue';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());
// One queue serves every test in the file: what an earlier test left waiting (an open offer's clock)
// is put aside, so each test's worker runs only the work that test caused.
beforeEach(() => t.admin(`update queue.jobs set status = 'done' where status = 'pending'`));

/** Tuesday 6 October 2026, 10:00 in the UK. */
const T0 = new Date('2026-10-06T09:00:00Z');
const MINUTE = 60_000;
const after = (minutes: number) => new Date(T0.getTime() + minutes * MINUTE);
const DESK = systemActor('desk');

let n = 0;
const newSkill = () => `skill_${++n}`;

/** A worker as the process would run it, on a clock the test moves. A new one is a restart. */
function process(notifier: FakeNotifier, at: { now: Date }) {
  const dead: DeadJob[] = [];
  const worker = createWorker({
    db: t.db,
    handlers: queueHandlers({ db: t.db, notifier, payments: createFakePaymentProvider() }),
    clock: () => at.now,
    onDead: (job) => dead.push(job),
  });
  return { worker, dead };
}

async function twoHandymenAndAJob(business: SeededBusiness = seeded.first, priced = true) {
  const skill = newSkill();
  const near = await addTestHandyman(t.db, business, { skills: [skill], base: milesNorth(1), now: T0 });
  const far = await addTestHandyman(t.db, business, { skills: [skill], base: milesNorth(3), now: T0 });
  const jobId = await addTestJob(t.db, business, {
    priced,
    skills: [skill],
    customerPartyId: business.parties.customer,
  });
  return { near, far, jobId };
}
const start = (jobId: string, now: Date, business: SeededBusiness = seeded.first) =>
  withBusiness(t.db, business, (scope) => startOfferChain(scope, { jobId, by: DESK }, now));
const offerId = (step: ChainStep) => {
  if (step.outcome !== 'offered') throw new Error(`expected an offer, got ${step.outcome}`);
  return step.offerId;
};
const answer = async (id: string, partyId: string, response: 'accepted' | 'declined', now: Date) => {
  const by = (await withBusiness(t.db, seeded.first, (scope) => loadPrincipal(scope, partyId)))!;
  return withBusiness(t.db, seeded.first, (scope) =>
    respondToOffer(scope, { offerId: id, response, by }, now),
  );
};
const eventsOf = async (jobId: string) =>
  (
    await t.admin<{ type: string; payload: { response?: string; reason?: string; rank?: number } }>(
      `select type, payload from events where job_id = $1 and type not in ('job.created', 'task.created') and type not like 'quote.%' order by seq`,
      [jobId],
    )
  ).map((e) => [e.type, e.payload.response ?? e.payload.reason ?? e.payload.rank].filter(Boolean).join(' '));
// The chain's own work: a quoted job's posting to the Feed is queued beside it and is not counted.
const pending = async () =>
  (
    await t.admin<{ n: number }>(
      `select count(*)::int as n from queue.jobs where status = 'pending' and type <> 'feed.post_job'`,
    )
  )[0]!.n;

describe('nobody answers', () => {
  it('each handyman is told and given thirty minutes in turn, then the operator is told', async () => {
    const { near, far, jobId } = await twoHandymenAndAJob();
    const notifier = createFakeNotifier();
    const at = { now: T0 };
    const { worker, dead } = process(notifier, at);

    const first = offerId(await start(jobId, T0));
    await worker.runDue();
    expect(notifier.notices).toMatchObject([
      { kind: 'offer_made', contractorPartyId: near, jobId, offerId: first, expiresAt: after(30) },
    ]);

    // Twenty-nine minutes in, nothing moves.
    at.now = after(29);
    expect(await worker.runDue()).toEqual({ done: 0, retried: 0, dead: 0 });
    expect(notifier.notices).toHaveLength(1);

    // On the half hour the first offer lapses and the second handyman is told, in the same run.
    at.now = after(30);
    await worker.runDue();
    expect(notifier.notices.slice(1)).toMatchObject([
      { kind: 'offer_made', contractorPartyId: far, jobId, expiresAt: after(60) },
    ]);

    // He does not answer either: the job is the operator's.
    at.now = after(60);
    await worker.runDue();
    expect(notifier.notices.slice(2)).toMatchObject([
      { kind: 'job_unassigned', businessId: seeded.first.businessId, jobId, reason: 'chain_exhausted' },
    ]);

    expect(await eventsOf(jobId)).toEqual([
      'offer.made 1',
      'offer.responded timed_out',
      'offer.made 2',
      'offer.responded timed_out',
      'job.escalated_to_operator chain_exhausted',
      'exception.raised offers_ran_out',
    ]);
    expect(dead).toEqual([]);
    // Nobody declined, so the chain asks again once, at the next morning's opening (08:00 BST).
    const morning = new Date('2026-10-07T07:00:00Z');
    expect(
      // The quoted job's posting to the Feed is queued too; it is not the chain's.
      await t.admin(
        `select type, run_at from queue.jobs where status = 'pending' and type <> 'feed.post_job' and dedupe_key like $1`,
        [`%${jobId}%`],
      ),
    ).toEqual([{ type: 'offer.retry', run_at: morning }]);
    expect(await pending()).toBe(1);
    at.now = morning;
    await worker.runDue();
    expect(notifier.notices.slice(3)).toMatchObject([
      { kind: 'offer_made', contractorPartyId: near, jobId, answerWithinMinutes: 30 },
    ]);
    expect(dead).toEqual([]);
  });

  it('the clock keeps running across a restart of the worker', async () => {
    const { far, jobId } = await twoHandymenAndAJob();
    const notifier = createFakeNotifier();
    const at = { now: T0 };
    await start(jobId, T0);
    await process(notifier, at).worker.runDue();
    expect(notifier.notices).toHaveLength(1);

    // The process is gone. Forty minutes later another starts on the same database.
    at.now = after(40);
    await process(notifier, at).worker.runDue();
    expect(notifier.notices[1]).toMatchObject({
      kind: 'offer_made',
      contractorPartyId: far,
      // His thirty minutes run from when he was actually asked.
      expiresAt: after(70),
    });
    expect(await eventsOf(jobId)).toEqual(['offer.made 1', 'offer.responded timed_out', 'offer.made 2']);
  });

  it('a worker that comes back after an offer’s time is up does not tell that handyman', async () => {
    const { far, jobId } = await twoHandymenAndAJob();
    const notifier = createFakeNotifier();
    const first = offerId(await start(jobId, T0));
    // No worker ran while the offer was open: the first one starts forty minutes later.
    await process(notifier, { now: after(40) }).worker.runDue();
    expect(notifier.notices).toMatchObject([{ kind: 'offer_made', contractorPartyId: far }]);
    expect(notifier.notices.some((notice) => notice.kind === 'offer_made' && notice.offerId === first)).toBe(
      false,
    );
    expect(await eventsOf(jobId)).toEqual(['offer.made 1', 'offer.responded timed_out', 'offer.made 2']);
  });

  it('out of hours the offer waits for the morning before it lapses', async () => {
    const { far, jobId } = await twoHandymenAndAJob();
    const notifier = createFakeNotifier();
    const lateEvening = new Date('2026-10-06T22:15:00+01:00');
    const at = { now: lateEvening };
    const { worker } = process(notifier, at);
    await start(jobId, lateEvening);
    await worker.runDue();

    at.now = new Date('2026-10-07T07:59:00+01:00');
    await worker.runDue();
    expect(notifier.notices).toHaveLength(1);
    at.now = new Date('2026-10-07T08:30:00+01:00');
    await worker.runDue();
    expect(notifier.notices[1]).toMatchObject({ kind: 'offer_made', contractorPartyId: far });
  });
});

describe('somebody answers', () => {
  it('an accepted offer’s clock runs out to nothing: nobody else is asked and nobody is chased', async () => {
    const { near, jobId } = await twoHandymenAndAJob();
    const notifier = createFakeNotifier();
    const at = { now: T0 };
    const { worker, dead } = process(notifier, at);
    const first = offerId(await start(jobId, T0));
    await worker.runDue();
    await answer(first, near, 'accepted', after(10));

    at.now = after(30);
    // His notices and the customer's notice of his name (ruling 276) run too; with no channel
    // configured here, each is held for Ben.
    expect(await worker.runDue()).toEqual({ done: 4, retried: 0, dead: 0 });
    expect(notifier.notices).toHaveLength(1);
    expect(await eventsOf(jobId)).toEqual([
      'offer.made 1',
      'offer.responded accepted',
      'assignment.made',
      'conversation.control_changed',
      'exception.raised message_unsent',
      'exception.raised message_unsent',
      'exception.raised message_unsent',
    ]);
    expect(dead).toEqual([]);
  });

  it('a decline moves the chain at once, and the declined offer’s clock then does nothing', async () => {
    const { near, far, jobId } = await twoHandymenAndAJob();
    const notifier = createFakeNotifier();
    const at = { now: T0 };
    const { worker } = process(notifier, at);
    const first = offerId(await start(jobId, T0));
    await worker.runDue();

    at.now = after(5);
    await answer(first, near, 'declined', at.now);
    await worker.runDue();
    expect(notifier.notices[1]).toMatchObject({
      kind: 'offer_made',
      contractorPartyId: far,
      expiresAt: after(35),
    });

    // The first offer's half hour comes up: it was answered, so it is nothing. The second's is the one that counts.
    at.now = after(30);
    await worker.runDue();
    expect(notifier.notices).toHaveLength(2);
    at.now = after(35);
    await worker.runDue();
    expect(notifier.notices[2]).toMatchObject({ kind: 'job_unassigned', reason: 'chain_exhausted' });
  });

  it('a notice that comes up after the offer was answered is not sent', async () => {
    const { near, jobId } = await twoHandymenAndAJob();
    const notifier = createFakeNotifier();
    const first = offerId(await start(jobId, T0));
    // He answers (in the app) before the worker has got to the notice.
    await answer(first, near, 'accepted', after(1));
    // Among the work done: each handyman's saved days, looked at for jobs held for them (there are none).
    expect(await process(notifier, { now: after(2) }).worker.runDue()).toEqual({
      done: 6,
      retried: 0,
      dead: 0,
    });
    expect(notifier.notices).toEqual([]);
  });

  it('the operator is not told about a job somebody has since been given', async () => {
    const skill = newSkill();
    const jobId = await addTestJob(t.db, seeded.first, {
      priced: true,
      skills: [skill],
      customerPartyId: seeded.first.parties.customer,
    });
    expect(await start(jobId, T0)).toEqual({ outcome: 'escalated', reason: 'no_match' });
    const someone = await addTestHandyman(t.db, seeded.first, { skills: [newSkill()], now: T0 });
    const operator = (await withBusiness(t.db, seeded.first, (scope) =>
      loadPrincipal(scope, seeded.first.parties.operator),
    ))!;
    await withBusiness(t.db, seeded.first, (scope) =>
      assignByOperator(scope, { jobId, contractorPartyId: someone, by: operator }, after(1)),
    );
    const notifier = createFakeNotifier();
    await process(notifier, { now: after(2) }).worker.runDue();
    expect(notifier.notices).toEqual([]);
  });

  it('the operator is not told about a job a handyman is being asked about again', async () => {
    const skill = newSkill();
    const jobId = await addTestJob(t.db, seeded.first, {
      priced: true,
      skills: [skill],
      customerPartyId: seeded.first.parties.customer,
    });
    expect(await start(jobId, T0)).toEqual({ outcome: 'escalated', reason: 'no_match' });
    // The operator finds a handyman and starts the chain again before the worker is back.
    const someone = await addTestHandyman(t.db, seeded.first, { skills: [skill], now: T0 });
    const again = offerId(await start(jobId, after(1)));
    const notifier = createFakeNotifier();
    await process(notifier, { now: after(2) }).worker.runDue();
    expect(notifier.notices).toMatchObject([
      { kind: 'offer_made', contractorPartyId: someone, jobId, offerId: again },
    ]);
  });

  it('the operator is not told about a job cancelled since it was handed over', async () => {
    const jobId = await addTestJob(t.db, seeded.first, {
      priced: true,
      skills: [newSkill()],
      customerPartyId: seeded.first.parties.customer,
    });
    expect(await start(jobId, T0)).toEqual({ outcome: 'escalated', reason: 'no_match' });
    await withBusiness(t.db, seeded.first, async (scope) => {
      const [job] = await scope.tx
        .select({ stage: schema.jobs.stage })
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'cancelled' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: DESK,
        subjectId: jobId,
        payload: { from: job!.stage, to: 'cancelled' },
        idempotencyKey: `test:job.stage_changed:${jobId}:${randomUUID()}`,
        jobId,
      });
    });
    const notifier = createFakeNotifier();
    await process(notifier, { now: after(2) }).worker.runDue();
    expect(notifier.notices).toEqual([]);
  });
});

describe('a handyman who has opened no working days (the founder’s ruling of 16 Nov 2026)', () => {
  async function aJobHeldForHisDays() {
    const skill = newSkill();
    const noDays = await addTestHandyman(t.db, seeded.first, { skills: [skill], days: [], now: T0 });
    const jobId = await addTestJob(t.db, seeded.first, {
      priced: true,
      skills: [skill],
      customerPartyId: seeded.first.parties.customer,
    });
    const step = await start(jobId, T0);
    if (step.outcome !== 'held') throw new Error(`expected a hold, got ${step.outcome}`);
    return { noDays, jobId, held: step };
  }

  it('is sent nothing until he saves his days, then the worker puts the offer in front of him', async () => {
    const { noDays, jobId, held } = await aJobHeldForHisDays();
    const notifier = createFakeNotifier();
    const at = { now: T0 };
    const { worker, dead } = process(notifier, at);

    // The request to open his days is worked; no offer is made and the operator is not told.
    await worker.runDue();
    at.now = after(60);
    await worker.runDue();
    expect(notifier.notices).toEqual([]);

    // He saves a standing week: the same transaction queues the look at the jobs held for him.
    at.now = after(90);
    await withBusiness(t.db, seeded.first, async (scope) => {
      for (const dayOfWeek of [1, 2, 3, 4, 5])
        await setStandingDay(
          scope,
          { partyId: noDays, dayOfWeek, startTime: '09:00', endTime: '18:00', isActive: true, by: DESK },
          after(90),
        );
    });
    await worker.runDue();
    expect(notifier.notices).toMatchObject([
      { kind: 'offer_made', contractorPartyId: noDays, jobId, offerId: held.offerId, expiresAt: after(120) },
    ]);
    expect(await eventsOf(jobId)).toEqual([
      'offer.held 1',
      'exception.raised awaiting_handyman_days',
      // This worker has no channel providers, so his request to open his days is kept for Ben unsent.
      'exception.raised message_unsent',
      'offer.made 1',
      'exception.resolved',
    ]);

    // When the old hold's four hours come up, it is nothing: the offer's own clock is what runs.
    at.now = held.heldUntil;
    await worker.runDue();
    expect(notifier.notices.slice(1)).toMatchObject([{ kind: 'job_unassigned', reason: 'chain_exhausted' }]);
    expect(dead).toEqual([]);
  });

  it('who never saves any: the worker lapses the hold after four working hours, and the operator is told', async () => {
    const { jobId, held } = await aJobHeldForHisDays();
    const notifier = createFakeNotifier();
    const at = { now: T0 };
    const { worker, dead } = process(notifier, at);
    await worker.runDue();
    at.now = after(239);
    await worker.runDue();
    expect(notifier.notices).toEqual([]);

    at.now = after(240);
    expect(held.heldUntil).toEqual(after(240));
    await worker.runDue();
    expect(notifier.notices).toMatchObject([{ kind: 'job_unassigned', jobId, reason: 'no_match' }]);
    expect(await eventsOf(jobId)).toEqual([
      'offer.held 1',
      'exception.raised awaiting_handyman_days',
      // This worker has no channel providers, so his request to open his days is kept for Ben unsent.
      'exception.raised message_unsent',
      'offer.responded lapsed',
      'job.escalated_to_operator no_match',
      'exception.context_changed',
    ]);
    expect(dead).toEqual([]);
  });
});

describe('when telling people fails', () => {
  it('the notice is tried again with the same key, and the offer’s clock runs regardless', async () => {
    const { near, far, jobId } = await twoHandymenAndAJob();
    const notifier = createFakeNotifier();
    const at = { now: T0 };
    const { worker, dead } = process(notifier, at);
    const first = offerId(await start(jobId, T0));

    notifier.failNext(2);
    // Done: the two handymen's saved days, looked at for jobs held for them. Retried: the notice.
    expect(await worker.runDue()).toEqual({ done: 2, retried: 1, dead: 0 });
    at.now = after(0.5);
    expect(await worker.runDue()).toEqual({ done: 0, retried: 1, dead: 0 });
    expect(notifier.notices).toEqual([]);
    at.now = after(1.5);
    expect(await worker.runDue()).toEqual({ done: 1, retried: 0, dead: 0 });
    expect(notifier.notices).toMatchObject([
      { kind: 'offer_made', contractorPartyId: near, idempotencyKey: `offer.notify:${first}` },
    ]);

    // The half hour is counted from the offer, not from when the notice got through.
    at.now = after(30);
    await worker.runDue();
    expect(notifier.notices[1]).toMatchObject({ kind: 'offer_made', contractorPartyId: far });
    expect(dead).toEqual([]);
  });

  it('a notice handed over twice carries one key, so a channel sends it once', async () => {
    const { jobId } = await twoHandymenAndAJob();
    const notifier = createFakeNotifier();
    const first = offerId(await start(jobId, T0));
    // The worker hands the notice over and dies before it can mark the job done.
    await t.admin(`update queue.jobs set locked_until = $1, attempts = 1 where dedupe_key = $2`, [
      after(5),
      `offer.notify:${first}`,
    ]);
    await notifier.offerMade({
      businessId: seeded.first.businessId,
      offerId: first,
      jobId,
      contractorPartyId: 'whoever',
      expiresAt: after(30),
      answerWithinMinutes: 30,
      idempotencyKey: `offer.notify:${first}`,
    });
    await process(notifier, { now: after(6) }).worker.runDue();
    expect(notifier.notices).toHaveLength(2);
    expect(notifier.delivered()).toHaveLength(1);
  });
});

describe('two businesses on one queue', () => {
  it('each job’s work is done in its own business, in the same run', async () => {
    const mine = await twoHandymenAndAJob(seeded.first);
    const theirs = await twoHandymenAndAJob(seeded.second);
    const notifier = createFakeNotifier();
    const at = { now: T0 };
    const { worker, dead } = process(notifier, at);
    await start(mine.jobId, T0, seeded.first);
    await start(theirs.jobId, T0, seeded.second);
    await worker.runDue();
    at.now = after(30);
    await worker.runDue();

    const told = notifier.notices.map((notice) =>
      notice.kind === 'offer_made' ? `${notice.businessId} ${notice.contractorPartyId}` : notice.kind,
    );
    expect(told.sort()).toEqual(
      [
        `${seeded.first.businessId} ${mine.near}`,
        `${seeded.first.businessId} ${mine.far}`,
        `${seeded.second.businessId} ${theirs.near}`,
        `${seeded.second.businessId} ${theirs.far}`,
      ].sort(),
    );
    expect(dead).toEqual([]);
  });
});

describe('automatic scoped draft handoff', () => {
  it('matches without a manual start, survives replay, and gives the accepting handyman the draft', async () => {
    const { jobId, near } = await twoHandymenAndAJob(seeded.first, false);
    const input = {
      jobId,
      intakeLines: [{ lineId: 'tap', title: 'Repair tap', category: 'plumbing_minor' as const }],
    };
    const deps = {
      llm: createFakeModel(),
      runner: createFakeRunner(async (call) => {
        await call('submit_build', { lines: [{ lineIndex: 0, time: { minutes: 60, confidence: 'high' } }] });
      }),
      retryDelayMs: 0,
    };
    const draft = await draftQuoteFromIntake(t.db, seeded.first, input, deps);
    expect((await draftQuoteFromIntake(t.db, seeded.first, input, deps)).versionId).toBe(draft.versionId);
    const notifier = createFakeNotifier();
    const at = { now: new Date() };
    const { worker, dead } = process(notifier, at);
    await worker.runDue();
    expect(dead).toEqual([]);
    expect(notifier.notices).toHaveLength(1);
    const [offer] = await t.admin<{ id: string }>('select id from offers where job_id = $1', [jobId]);
    expect(offer).toBeDefined();
    await t.admin(
      "update queue.jobs set status = 'pending' where type = 'offer.start' and payload->>'jobId' = $1",
      [jobId],
    );
    await worker.runDue();
    expect(notifier.notices).toHaveLength(1);
    expect(await t.admin('select id from offers where job_id = $1', [jobId])).toHaveLength(1);
    await answer(offer!.id, near, 'accepted', at.now);
    await answer(offer!.id, near, 'accepted', at.now);
    const notices = await t.admin<{ payload: unknown }>(
      "select payload from queue.jobs where type = 'handyman.notify' and payload->>'jobId' = $1 and payload->>'kind' = 'quote_to_approve'",
      [jobId],
    );
    expect(notices).toEqual([
      { payload: { jobId, contractorPartyId: near, kind: 'quote_to_approve', subjectId: draft.versionId } },
    ]);
    const approved = await approveOrEditQuote(t.db, seeded.first, {
      versionId: draft.versionId,
      byPartyId: near,
    });
    expect(approved).toMatchObject({ status: 'approved' });
    const providers = createFakeProviders();
    const delivery = {
      publicSiteOrigin: 'https://quotes.example.invalid',
      providers,
      now: new Date(Date.now() + 48 * 60 * 60 * 1000),
      jobId,
      quoteId: draft.quoteId,
      versionId: approved.versionId,
    };
    expect(await deliverApprovedQuote(t.db, seeded.first, delivery)).toBe(true);
    expect(await deliverApprovedQuote(t.db, seeded.first, delivery)).toBe(true);
    expect(providers.messaging.sent).toHaveLength(1);
    await t.admin(
      "update queue.jobs set status = 'pending' where type = 'offer.start' and payload->>'jobId' = $1",
      [jobId],
    );
    await worker.runDue();
    expect(await t.admin('select id from offers where job_id = $1', [jobId])).toHaveLength(1);
  });

  it('a delayed draft handoff still tells the accepted lead', async () => {
    const { jobId, near } = await twoHandymenAndAJob(seeded.first, false);
    const deps = {
      llm: createFakeModel(),
      runner: createFakeRunner(async (call) => {
        await call('submit_build', { lines: [{ lineIndex: 0, time: { minutes: 60, confidence: 'high' } }] });
      }),
      retryDelayMs: 0,
    };
    // The draft is written with no lead yet, so it hands over to the chain.
    const draft = await draftQuoteFromIntake(
      t.db,
      seeded.first,
      { jobId, intakeLines: [{ lineId: 'tap', title: 'Repair tap', category: 'plumbing_minor' }] },
      deps,
    );
    const first = offerId(await start(jobId, T0));
    await answer(first, near, 'accepted', after(1));
    // Simulate a missing approval notification; the delayed durable handoff must restore it.
    await t.admin(`delete from queue.jobs where dedupe_key = $1`, [
      `handyman.quote_to_approve:${draft.versionId}`,
    ]);
    const { worker, dead } = process(createFakeNotifier(), { now: new Date() });
    await worker.runDue();
    expect(dead).toEqual([]);
    expect(
      await t.admin<{ payload: unknown }>(`select payload from queue.jobs where dedupe_key = $1`, [
        `handyman.quote_to_approve:${draft.versionId}`,
      ]),
    ).toEqual([
      { payload: { jobId, contractorPartyId: near, kind: 'quote_to_approve', subjectId: draft.versionId } },
    ]);
    expect(await t.admin('select id from offers where job_id = $1', [jobId])).toHaveLength(1);
  });
});
