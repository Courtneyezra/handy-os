/**
 * The offer chain on a database: one handyman at a time, thirty working minutes each, a decline or
 * no answer to the next, then the operator; every step an event; and a decline held against nobody.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exceptionKey, partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  failure,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { setMaskedNumber } from '@handy-os/comms';
import { openException, raiseException, resolveException } from '@handy-os/desk';
import { loadPrincipal, PermissionDeniedError, type Principal } from '@handy-os/identity';
import { eq } from 'drizzle-orm';
import { loadQuoteForJob } from '@handy-os/quoting';
import { priceTestJob } from '@handy-os/quoting/testing';
import { JobNotFoundError, matchJob, type JobMatcher } from './matcher';
import {
  assignByOperator,
  expireOffer,
  JobAlreadyAssignedError,
  JobNotOpenError,
  OfferClosedError,
  OfferNotDueError,
  OfferNotFoundError,
  OfferStillOpenError,
  offerClockAt,
  reassignAcceptedJob,
  nextMorning,
  respondToOffer,
  retryOfferChain,
  draftRecheckAt,
  startDraftOfferChain,
  startOfferChain,
  unassignedJobs,
  type ChainStep,
} from './offers';
import { addTestHandyman, addTestJob, milesNorth, type TestHandyman, type TestJob } from './testing';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

/** Tuesday 6 October 2026, 10:00 in the UK. */
const NOW = new Date('2026-10-06T09:00:00Z');
const minutesAfter = (from: Date, minutes: number) => new Date(from.getTime() + minutes * 60_000);
const DESK = systemActor('desk');

let n = 0;
/** A skill no other test names, so each test's chain runs through only the handymen it made. */
const newSkill = () => `skill_${++n}`;

const within = <T>(business: SeededBusiness, work: (scope: BusinessScope) => Promise<T>) =>
  withBusiness(t.db, business, work);
const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => within(seeded.first, work);
const handyman = (h: Omit<TestHandyman, 'now'>, business: SeededBusiness = seeded.first) =>
  addTestHandyman(t.db, business, { ...h, now: NOW });
const job = (j: Omit<TestJob, 'customerPartyId'>, business: SeededBusiness = seeded.first) =>
  addTestJob(t.db, business, { priced: true, ...j, customerPartyId: business.parties.customer });
const who = async (partyId: string, business: SeededBusiness = seeded.first): Promise<Principal> =>
  (await within(business, (scope) => loadPrincipal(scope, partyId)))!;

const start = (jobId: string, now: Date = NOW, business: SeededBusiness = seeded.first) =>
  within(business, (scope) => startOfferChain(scope, { jobId, by: DESK }, now));
const answer = async (
  offerId: string,
  partyId: string,
  response: 'accepted' | 'declined',
  now: Date = minutesAfter(NOW, 5),
) => {
  const by = await who(partyId);
  return inFirst((scope) => respondToOffer(scope, { offerId, response, by }, now));
};
const expire = (offerId: string, now: Date) => inFirst((scope) => expireOffer(scope, { offerId }, now));

function offeredTo(step: ChainStep | null): Extract<ChainStep, { outcome: 'offered' }> {
  if (step?.outcome !== 'offered') throw new Error(`expected an offer, got ${JSON.stringify(step)}`);
  return step;
}
const eventsOf = (jobId: string) =>
  t.admin<{ type: string; actor: string; payload: Record<string, unknown> }>(
    `select type, actor, payload from events where job_id = $1 and type not in ('job.created', 'task.created') and type not like 'quote.%' order by seq`,
    [jobId],
  );
const queuedFor = async (key: string) =>
  (
    await t.admin<{ type: string; run_at: Date; payload: unknown }>(
      `select type, run_at, payload from queue.jobs where dedupe_key like $1 order by type`,
      [`%${key}%`],
    )
  ).map((r) => ({ ...r }));

/** A job only the two given handymen can do, the first of them nearer. */
async function twoHandymenAndAJob() {
  const skill = newSkill();
  const near = await handyman({ skills: [skill], base: milesNorth(1) });
  const far = await handyman({ skills: [skill], base: milesNorth(3) });
  return { skill, near, far, jobId: await job({ skills: [skill] }) };
}

describe('a job placed from its postcode district', () => {
  it('is offered like any other, and the offer records that the miles are from the district', async () => {
    const skill = newSkill();
    const near = await handyman({ skills: [skill], base: milesNorth(2) });
    const jobId = await job({ skills: [skill], locationSource: 'district' });
    const first = offeredTo(await start(jobId));
    expect(first).toMatchObject({ contractorPartyId: near, rank: 1 });
    const [row] = await t.admin<{ reasons: Record<string, unknown> }>(
      `select reasons from offers where id = $1`,
      [first.offerId],
    );
    expect(row?.reasons).toMatchObject({ distanceMiles: 2, distanceFromDistrict: true });
  });

  it('goes to Ben when its district could not be placed either', async () => {
    const skill = newSkill();
    await handyman({ skills: [skill], base: milesNorth(2) });
    const jobId = await job({ skills: [skill], location: null });
    expect(await start(jobId)).toEqual({ outcome: 'escalated', reason: 'no_match' });
  });
});

describe('offered and accepted', () => {
  it('puts the job to the nearest handyman for thirty minutes, and his yes makes him the job’s lead', async () => {
    const { near, jobId, skill } = await twoHandymenAndAJob();
    const versionId = (await inFirst((scope) => loadQuoteForJob(scope, jobId)))!.current!.id;
    const first = offeredTo(await start(jobId));
    expect(first).toMatchObject({ contractorPartyId: near, rank: 1, expiresAt: minutesAfter(NOW, 30) });

    const [row] = await t.admin(`select reasons, offered_at, response from offers where id = $1`, [
      first.offerId,
    ]);
    expect(row).toEqual({
      reasons: {
        skills: [skill],
        distanceMiles: 1,
        firstFreeDay: '2026-10-06',
        freeDays: 22,
        rating: null,
        daysSinceLastJob: null,
        outsideRadiusMiles: null,
      },
      offered_at: NOW,
      response: null,
    });
    // The notice to send now and the clock to run in thirty minutes are queued with the offer.
    expect(await queuedFor(first.offerId)).toEqual([
      { type: 'offer.expire', run_at: minutesAfter(NOW, 30), payload: { offerId: first.offerId } },
      { type: 'offer.notify', run_at: NOW, payload: { offerId: first.offerId } },
    ]);

    const accepted = await answer(first.offerId, near, 'accepted');
    expect(accepted).toMatchObject({ response: 'accepted', changed: true });
    expect(
      await t.admin(
        `select contractor_party_id, offer_id, role, released_at from assignments where job_id = $1`,
        [jobId],
      ),
    ).toEqual([{ contractor_party_id: near, offer_id: first.offerId, role: 'lead', released_at: null }]);

    expect(await eventsOf(jobId)).toEqual([
      {
        type: 'offer.made',
        actor: DESK,
        payload: { jobId, contractorPartyId: near, rank: 1, quoteVersionId: versionId },
      },
      { type: 'offer.responded', actor: partyActor(near), payload: { response: 'accepted' } },
      {
        type: 'assignment.made',
        actor: partyActor(near),
        payload: { jobId, contractorPartyId: near, role: 'lead' },
      },
      {
        type: 'conversation.control_changed',
        actor: partyActor(near),
        payload: { from: 'desk', to: 'handyman' },
      },
    ]);
  });

  it('asked to start again while an offer is open, it answers with that offer and changes nothing', async () => {
    const { jobId } = await twoHandymenAndAJob();
    const first = offeredTo(await start(jobId));
    expect(await start(jobId, minutesAfter(NOW, 10))).toEqual(first);
    expect(await t.admin(`select 1 from offers where job_id = $1`, [jobId])).toHaveLength(1);
  });

  it('the same answer given twice is recorded once', async () => {
    const { near, jobId } = await twoHandymenAndAJob();
    const first = offeredTo(await start(jobId));
    const once = await answer(first.offerId, near, 'accepted');
    const twice = await answer(first.offerId, near, 'accepted', minutesAfter(NOW, 9));
    expect(twice).toEqual({ ...once, changed: false });
    expect(await t.admin(`select 1 from assignments where job_id = $1`, [jobId])).toHaveLength(1);
    expect(await answer(first.offerId, near, 'declined')).toMatchObject({
      changed: true,
      response: 'declined',
    });
  });
});

describe('declined, or not answered', () => {
  it('a decline puts the job to the next handyman, and when nobody is left it goes to the operator', async () => {
    const { near, far, jobId } = await twoHandymenAndAJob();
    const first = offeredTo(await start(jobId));

    const declinedAt = minutesAfter(NOW, 12);
    const declined = await answer(first.offerId, near, 'declined', declinedAt);
    if (declined.response !== 'declined') throw new Error('expected a decline');
    const second = offeredTo(declined.next);
    // The next handyman gets his own thirty minutes, from the moment he is asked.
    expect(second).toMatchObject({
      contractorPartyId: far,
      rank: 2,
      expiresAt: minutesAfter(declinedAt, 30),
    });
    expect(
      await t.admin(`select response, next_offer_id from offers where id = $1`, [first.offerId]),
    ).toEqual([{ response: 'declined', next_offer_id: second.offerId }]);
    expect(await inFirst((scope) => unassignedJobs(scope))).not.toContainEqual(
      expect.objectContaining({ jobId }),
    );

    const lastAt = minutesAfter(NOW, 20);
    expect(await answer(second.offerId, far, 'declined', lastAt)).toEqual({
      response: 'declined',
      changed: true,
      next: { outcome: 'escalated', reason: 'chain_exhausted' },
    });
    expect(await t.admin(`select escalated_to_operator_at from jobs where id = $1`, [jobId])).toEqual([
      { escalated_to_operator_at: lastAt },
    ]);
    expect(await queuedFor(`escalation.notify:${jobId}`)).toEqual([
      { type: 'escalation.notify', run_at: lastAt, payload: { jobId, reason: 'chain_exhausted' } },
    ]);
    expect(await inFirst((scope) => unassignedJobs(scope))).toContainEqual({
      jobId,
      escalatedAt: lastAt,
      offersMade: 2,
    });

    expect(
      (await eventsOf(jobId)).map(
        (e) => `${e.type} by ${e.actor.split(':')[0]}:${e.actor.split(':')[1]?.slice(0, 11)}`,
      ),
    ).toEqual([
      'offer.made by system:desk',
      `offer.responded by party:${near.slice(0, 11)}`,
      'offer.made by system:offer-chain',
      `offer.responded by party:${far.slice(0, 11)}`,
      'job.escalated_to_operator by system:offer-chain',
      'exception.raised by system:offer-chain',
    ]);
  });

  it('no answer in thirty minutes times the offer out and puts the job to the next handyman', async () => {
    const { near, far, jobId } = await twoHandymenAndAJob();
    const first = offeredTo(await start(jobId));

    // The clock cannot be applied early.
    await expect(expire(first.offerId, minutesAfter(NOW, 29))).rejects.toThrow(OfferNotDueError);
    expect(await t.admin(`select response from offers where id = $1`, [first.offerId])).toEqual([
      { response: null },
    ]);

    const due = minutesAfter(NOW, 30);
    const timedOut = await expire(first.offerId, due);
    expect(timedOut.expired).toBe(true);
    expect(offeredTo(timedOut.next)).toMatchObject({
      contractorPartyId: far,
      rank: 2,
      expiresAt: minutesAfter(due, 30),
    });
    expect(await eventsOf(jobId)).toMatchObject([
      { type: 'offer.made' },
      { type: 'offer.responded', actor: 'system:offer-clock', payload: { response: 'timed_out' } },
      { type: 'offer.made', actor: 'system:offer-clock', payload: { contractorPartyId: far, rank: 2 } },
    ]);

    // The clock applied a second time does nothing; nor can he answer an offer that has moved on.
    expect(await expire(first.offerId, minutesAfter(due, 1))).toEqual({ expired: false, next: null });
    await expect(answer(first.offerId, near, 'accepted', minutesAfter(due, 2))).rejects.toThrow(
      OfferClosedError,
    );
    expect(await t.admin(`select 1 from offers where job_id = $1`, [jobId])).toHaveLength(2);
  });

  it('a yes after the time is up is refused, even before the clock is applied, and the job moves on', async () => {
    const { near, jobId } = await twoHandymenAndAJob();
    const first = offeredTo(await start(jobId));
    await expect(answer(first.offerId, near, 'accepted', first.expiresAt)).rejects.toThrow(OfferClosedError);
    expect(await t.admin(`select response from offers where id = $1`, [first.offerId])).toEqual([
      { response: null },
    ]);
    expect(await t.admin(`select 1 from assignments where job_id = $1`, [jobId])).toHaveLength(0);
    expect(await expire(first.offerId, minutesAfter(NOW, 32))).toMatchObject({ expired: true });
    expect(await t.admin(`select 1 from offers where job_id = $1`, [jobId])).toHaveLength(2);
  });

  it('a job nobody fits goes straight to the operator, once', async () => {
    const jobId = await job({ skills: [newSkill()] });
    expect(await start(jobId)).toEqual({ outcome: 'escalated', reason: 'no_match' });
    expect(await start(jobId, minutesAfter(NOW, 5))).toEqual({ outcome: 'escalated', reason: 'no_match' });
    expect(await eventsOf(jobId)).toEqual([
      { type: 'job.escalated_to_operator', actor: DESK, payload: { reason: 'no_match' } },
      {
        type: 'exception.raised',
        actor: DESK,
        payload: { jobId, kind: 'unassigned', reason: 'nobody_to_offer', urgency: 60, assignee: 'desk' },
      },
    ]);
    expect(await queuedFor(`escalation.notify:${jobId}`)).toHaveLength(1);
    expect(await inFirst((scope) => unassignedJobs(scope))).toContainEqual({
      jobId,
      escalatedAt: NOW,
      offersMade: 0,
    });
  });

  it('started again after it went to the operator, it tries a handyman who has since become free', async () => {
    const skill = newSkill();
    const jobId = await job({ skills: [skill] });
    expect(await start(jobId)).toEqual({ outcome: 'escalated', reason: 'no_match' });

    const newcomer = await handyman({ skills: [skill] });
    const later = minutesAfter(NOW, 60);
    expect(offeredTo(await start(jobId, later))).toMatchObject({ contractorPartyId: newcomer, rank: 1 });
    expect(await inFirst((scope) => unassignedJobs(scope))).not.toContainEqual(
      expect.objectContaining({ jobId }),
    );
    // He declines too: it is the operator's again, and that is a second hand-over, recorded as one.
    const [open] = await t.admin<{ id: string }>(`select id from offers where job_id = $1`, [jobId]);
    await answer(open!.id, newcomer, 'declined', minutesAfter(later, 5));
    expect((await eventsOf(jobId)).filter((e) => e.type === 'job.escalated_to_operator')).toEqual([
      { type: 'job.escalated_to_operator', actor: DESK, payload: { reason: 'no_match' } },
      {
        type: 'job.escalated_to_operator',
        actor: 'system:offer-chain',
        payload: { reason: 'chain_exhausted' },
      },
    ]);
  });
});

/** A business setting, as the operator would set it: the row and its event. */
const setSetting = (key: string, value: unknown) =>
  inFirst(async (scope) => {
    await writeSetting(scope, { key, value, by: DESK });
  });

/** A job only these handymen can do, nearest first: one a mile further north than the last. */
async function handymenInARow(count: number) {
  const skill = newSkill();
  const handymen: string[] = [];
  for (let i = 1; i <= count; i++) handymen.push(await handyman({ skills: [skill], base: milesNorth(i) }));
  return { handymen, jobId: await job({ skills: [skill] }) };
}

describe('three offers that run out of time go to Ben (PRD requirement 15)', () => {
  it('the third expiry hands the job to the operator although a fourth handyman fits', async () => {
    const { handymen, jobId } = await handymenInARow(4);
    let step = offeredTo(await start(jobId));
    for (let i = 0; i < 2; i++) {
      const lapsed = await expire(step.offerId, step.expiresAt);
      step = offeredTo(lapsed.next);
    }
    expect(step).toMatchObject({ contractorPartyId: handymen[2], rank: 3 });

    const third = await expire(step.offerId, step.expiresAt);
    expect(third).toEqual({ expired: true, next: { outcome: 'escalated', reason: 'expiries_exhausted' } });
    expect(await t.admin(`select contractor_party_id from offers where job_id = $1`, [jobId])).toHaveLength(
      3,
    );
    expect(await queuedFor(`escalation.notify:${jobId}`)).toEqual([
      {
        type: 'escalation.notify',
        run_at: step.expiresAt,
        payload: { jobId, reason: 'expiries_exhausted' },
      },
    ]);
    expect(
      await t.admin(`select kind, reason from exceptions where job_id = $1 and resolved_at is null`, [jobId]),
    ).toEqual([{ kind: 'unassigned', reason: 'offers_expired' }]);
    expect(await inFirst((scope) => unassignedJobs(scope))).toContainEqual({
      jobId,
      escalatedAt: step.expiresAt,
      offersMade: 3,
    });
  });

  it('a decline is not an expiry: it takes three lapsed offers, not three offers', async () => {
    const { handymen, jobId } = await handymenInARow(5);
    const first = offeredTo(await start(jobId));
    const declined = await answer(first.offerId, handymen[0]!, 'declined', minutesAfter(NOW, 2));
    if (declined.response !== 'declined') throw new Error('expected a decline');
    let step = offeredTo(declined.next);
    for (let i = 0; i < 2; i++) step = offeredTo((await expire(step.offerId, step.expiresAt)).next);
    // One decline and two expiries: the fourth handyman is still asked.
    expect(step).toMatchObject({ contractorPartyId: handymen[3], rank: 4 });
    expect((await expire(step.offerId, step.expiresAt)).next).toEqual({
      outcome: 'escalated',
      reason: 'expiries_exhausted',
    });
  });

  it('Ben offering it round again starts the count again at three', async () => {
    const { handymen, jobId } = await handymenInARow(4);
    let step = offeredTo(await start(jobId));
    for (let i = 0; i < 2; i++) step = offeredTo((await expire(step.offerId, step.expiresAt)).next);
    expect((await expire(step.offerId, step.expiresAt)).next).toMatchObject({ outcome: 'escalated' });

    const again = offeredTo(await start(jobId, minutesAfter(step.expiresAt, 60)));
    expect(again).toMatchObject({ contractorPartyId: handymen[3], rank: 4 });

    const other = await handymenInARow(4);
    let next = offeredTo(await start(other.jobId));
    for (let i = 0; i < 2; i++) next = offeredTo((await expire(next.offerId, next.expiresAt)).next);
    expect((await expire(next.offerId, next.expiresAt)).next).toEqual({
      outcome: 'escalated',
      reason: 'expiries_exhausted',
    });
  });
});

describe('not answering is not declining (hos-offer-screen-matcher)', () => {
  it('Ben offering it round again asks who did not answer, never who declined', async () => {
    // The scout's Sherwood job: with every handyman asked once, a re-offer used to find nobody new.
    const { near, far, jobId } = await twoHandymenAndAJob();
    const first = offeredTo(await start(jobId));
    const declined = await answer(first.offerId, near, 'declined', minutesAfter(NOW, 2));
    if (declined.response !== 'declined') throw new Error('expected a decline');
    const second = offeredTo(declined.next);
    expect(second).toMatchObject({ contractorPartyId: far });
    expect((await expire(second.offerId, second.expiresAt)).next).toEqual({
      outcome: 'escalated',
      reason: 'chain_exhausted',
    });

    const again = offeredTo(await start(jobId, minutesAfter(second.expiresAt, 60)));
    expect(again).toMatchObject({ contractorPartyId: far, rank: 3 });
    expect(await inFirst((scope) => unassignedJobs(scope))).not.toContainEqual(
      expect.objectContaining({ jobId }),
    );
    // He declines this time: nobody is left who has not said no, so it is Ben's again.
    expect(await answer(again.offerId, far, 'declined', minutesAfter(second.expiresAt, 65))).toMatchObject({
      next: { outcome: 'escalated', reason: 'chain_exhausted' },
    });
  });

  it('within one round nobody is asked twice', async () => {
    const { near, far, jobId } = await twoHandymenAndAJob();
    const first = offeredTo(await start(jobId));
    const second = offeredTo((await expire(first.offerId, first.expiresAt)).next);
    expect(second).toMatchObject({ contractorPartyId: far });
    expect(second.contractorPartyId).not.toBe(near);
    expect((await expire(second.offerId, second.expiresAt)).next).toMatchObject({ outcome: 'escalated' });
  });

  it('asks again once by itself at the next morning’s opening, unless Ben has moved it since', async () => {
    const skill = newSkill();
    const only = await handyman({ skills: [skill] });
    const jobId = await job({ skills: [skill] });
    const first = offeredTo(await start(jobId));
    expect((await expire(first.offerId, first.expiresAt)).next).toEqual({
      outcome: 'escalated',
      reason: 'chain_exhausted',
    });
    // Tuesday 6 October, 10:30 BST: the next opening is Wednesday at 08:00 BST.
    const morning = new Date('2026-10-07T07:00:00Z');
    expect(nextMorning(first.expiresAt)).toEqual(morning);
    expect(await queuedFor(`offer.retry:${jobId}`)).toEqual([
      {
        type: 'offer.retry',
        run_at: morning,
        payload: { jobId, escalatedAt: first.expiresAt.toISOString() },
      },
    ]);

    const retried = offeredTo(
      await inFirst((scope) =>
        retryOfferChain(scope, { jobId, escalatedAt: first.expiresAt.toISOString() }, morning),
      ),
    );
    expect(retried).toMatchObject({ contractorPartyId: only, rank: 2 });
    expect((await eventsOf(jobId)).filter((e) => e.type === 'offer.made').map((e) => e.actor)).toEqual([
      'system:desk',
      'system:offer-retry',
    ]);
    // It runs out again: back to Ben, and no second morning retry is queued for the job.
    expect((await expire(retried.offerId, retried.expiresAt)).next).toMatchObject({ outcome: 'escalated' });
    expect(await queuedFor(`offer.retry:${jobId}`)).toHaveLength(1);

    // A retry for a hand-over that is no longer the latest one changes nothing.
    expect(
      await inFirst((scope) =>
        retryOfferChain(
          scope,
          { jobId, escalatedAt: first.expiresAt.toISOString() },
          minutesAfter(morning, 600),
        ),
      ),
    ).toEqual({ outcome: 'stopped' });
  });

  it('queues no retry when everyone asked declined', async () => {
    const skill = newSkill();
    const only = await handyman({ skills: [skill] });
    const jobId = await job({ skills: [skill] });
    const first = offeredTo(await start(jobId));
    await answer(first.offerId, only, 'declined');
    expect(await queuedFor(`offer.retry:${jobId}`)).toEqual([]);
  });

  it('nextMorning is today at 08:00 before the opening, otherwise tomorrow', () => {
    expect(nextMorning(new Date('2026-10-06T05:00:00Z'))).toEqual(new Date('2026-10-06T07:00:00Z'));
    expect(nextMorning(new Date('2026-10-06T19:30:00Z'))).toEqual(new Date('2026-10-07T07:00:00Z'));
    // After the clocks go back, 08:00 is 08:00Z.
    expect(nextMorning(new Date('2026-10-27T10:00:00Z'))).toEqual(new Date('2026-10-28T08:00:00Z'));
  });
});

describe('the reason he gives for declining', () => {
  it('is kept on the decline’s event, and the chain moves on as for any decline', async () => {
    const { near, far, jobId } = await twoHandymenAndAJob();
    const first = offeredTo(await start(jobId));
    const by = await who(near);
    const declined = await inFirst((scope) =>
      respondToOffer(
        scope,
        { offerId: first.offerId, response: 'declined', by, declineReason: 'too_far' },
        NOW,
      ),
    );
    if (declined.response !== 'declined') throw new Error('expected a decline');
    expect(offeredTo(declined.next)).toMatchObject({ contractorPartyId: far });
    expect((await eventsOf(jobId)).find((e) => e.type === 'offer.responded')?.payload).toEqual({
      response: 'declined',
      declineReason: 'too_far',
    });
  });

  it('is never read by matching: he is asked first for the next job as before', async () => {
    const { near, far, jobId } = await twoHandymenAndAJob();
    const first = offeredTo(await start(jobId));
    const by = await who(near);
    await inFirst((scope) =>
      respondToOffer(
        scope,
        { offerId: first.offerId, response: 'declined', by, declineReason: 'pay_too_low' },
        NOW,
      ),
    );
    const skill = (await inFirst((scope) => matchJob(scope, { jobId }, NOW)))[0]?.skills ?? [];
    const nextJob = await job({ skills: skill });
    expect(
      (await inFirst((scope) => matchJob(scope, { jobId: nextJob }, NOW))).map((c) => c.contractorPartyId),
    ).toEqual([near, far]);
  });
});

describe('declining costs nothing', () => {
  it('a handyman who declined and let offers lapse is still asked first for the next job', async () => {
    const skill = newSkill();
    const near = await handyman({ skills: [skill], base: milesNorth(1) });
    const far = await handyman({ skills: [skill], base: milesNorth(3) });
    const firstJob = await job({ skills: [skill] });
    const before = await inFirst((scope) => matchJob(scope, { jobId: firstJob }, NOW));

    for (let i = 0; i < 3; i++) {
      const declined = offeredTo(await start(await job({ skills: [skill] })));
      await answer(declined.offerId, near, 'declined');
      const lapsed = offeredTo(await start(await job({ skills: [skill] })));
      await expire(lapsed.offerId, minutesAfter(NOW, 30));
    }

    const nextJob = await job({ skills: [skill] });
    const after = await inFirst((scope) => matchJob(scope, { jobId: nextJob }, NOW));
    expect(after).toEqual(before);
    expect(after.map((c) => c.contractorPartyId)).toEqual([near, far]);
    expect(offeredTo(await start(nextJob))).toMatchObject({ contractorPartyId: near, rank: 1 });
  });

  it('the chain does not put the same job to the same handyman twice', async () => {
    const skill = newSkill();
    const only = await handyman({ skills: [skill] });
    const jobId = await job({ skills: [skill] });
    const first = offeredTo(await start(jobId));
    expect(await answer(first.offerId, only, 'declined')).toMatchObject({
      next: { outcome: 'escalated', reason: 'chain_exhausted' },
    });
    expect(await start(jobId, minutesAfter(NOW, 90))).toEqual({
      outcome: 'escalated',
      reason: 'chain_exhausted',
    });
    expect(await t.admin(`select 1 from offers where job_id = $1`, [jobId])).toHaveLength(1);
  });
});

describe('the clock', () => {
  const uk = (iso: string) => new Date(`${iso}+01:00`);

  it('out of hours the thirty minutes wait for 08:00', async () => {
    const { jobId } = await twoHandymenAndAJob();
    const lateEvening = uk('2026-10-06T22:15:00');
    const first = offeredTo(await start(jobId, lateEvening));
    expect(first.expiresAt).toEqual(uk('2026-10-07T08:30:00'));
    // At 08:29 the next morning he still has a minute.
    await expect(expire(first.offerId, uk('2026-10-07T08:29:00'))).rejects.toThrow(OfferNotDueError);
    expect((await expire(first.offerId, uk('2026-10-07T08:30:00'))).expired).toBe(true);
  });

  it('an offer made near the end of the day carries what is left of its thirty minutes to the morning', async () => {
    const { jobId } = await twoHandymenAndAJob();
    expect(offeredTo(await start(jobId, uk('2026-10-06T19:50:00'))).expiresAt).toEqual(
      uk('2026-10-07T08:20:00'),
    );
  });

  it('early in the morning the count starts at 08:00 the same day', async () => {
    const { jobId } = await twoHandymenAndAJob();
    expect(offeredTo(await start(jobId, uk('2026-10-07T06:10:00'))).expiresAt).toEqual(
      uk('2026-10-07T08:30:00'),
    );
  });

  it("gives the business's own time to answer when it has set one, and reads the clock from the offer", async () => {
    await setSetting('matching.offer_timeout_minutes', 45);
    try {
      const { jobId } = await twoHandymenAndAJob();
      const offeredAt = uk('2026-10-07T10:00:00');
      const first = { ...offeredTo(await start(jobId, offeredAt)), offeredAt };
      expect(first.expiresAt).toEqual(uk('2026-10-07T10:45:00'));
      expect(offerClockAt(first, uk('2026-10-07T10:15:00'))).toEqual({
        paused: false,
        workingSecondsLeft: 30 * 60,
        workingSecondsTotal: 45 * 60,
      });
    } finally {
      await setSetting('matching.offer_timeout_minutes', 30);
    }
  });

  it('reads an overnight offer as paused with all thirty working minutes left', async () => {
    const { jobId } = await twoHandymenAndAJob();
    const offeredAt = uk('2026-10-06T22:15:00');
    const first = { ...offeredTo(await start(jobId, offeredAt)), offeredAt };
    expect(offerClockAt(first, uk('2026-10-06T22:15:00'))).toEqual({
      paused: true,
      workingSecondsLeft: 1800,
      workingSecondsTotal: 1800,
    });
  });

  it('reads an offer carried to the morning by its working minutes, running or paused', async () => {
    const { jobId } = await twoHandymenAndAJob();
    const offeredAt = uk('2026-10-06T19:50:00');
    const first = { ...offeredTo(await start(jobId, offeredAt)), offeredAt };
    expect(offerClockAt(first, uk('2026-10-06T19:55:00'))).toMatchObject({
      paused: false,
      workingSecondsLeft: 25 * 60,
    });
    expect(offerClockAt(first, uk('2026-10-06T21:00:00'))).toMatchObject({
      paused: true,
      workingSecondsLeft: 20 * 60,
    });
    expect(offerClockAt(first, uk('2026-10-07T08:10:00'))).toMatchObject({
      paused: false,
      workingSecondsLeft: 10 * 60,
    });
  });
});

describe('who may answer', () => {
  it('only the handyman the offer was made to: to anybody else it does not exist', async () => {
    const { near, far, jobId } = await twoHandymenAndAJob();
    const first = offeredTo(await start(jobId));
    await expect(answer(first.offerId, far, 'accepted')).rejects.toThrow(OfferNotFoundError);
    await expect(answer(randomUUID(), near, 'accepted')).rejects.toThrow(OfferNotFoundError);
    await expect(answer('not-an-offer', near, 'accepted')).rejects.toThrow(OfferNotFoundError);
    expect(await t.admin(`select response from offers where id = $1`, [first.offerId])).toEqual([
      { response: null },
    ]);
  });

  it('nobody without the capability to answer offers, whoever they are', async () => {
    const { jobId } = await twoHandymenAndAJob();
    const first = offeredTo(await start(jobId));
    for (const partyId of [seeded.first.parties.customer, seeded.first.parties.operator])
      await expect(answer(first.offerId, partyId, 'accepted')).rejects.toThrow(PermissionDeniedError);
  });

  it('a principal of another business cannot answer an offer here', async () => {
    const { near, jobId } = await twoHandymenAndAJob();
    const first = offeredTo(await start(jobId));
    const forged: Principal = { ...(await who(near)), businessId: seeded.second.businessId };
    await expect(
      inFirst((scope) =>
        respondToOffer(scope, { offerId: first.offerId, response: 'accepted', by: forged }, NOW),
      ),
    ).rejects.toThrow(OfferNotFoundError);
    // And from inside the other business the offer is not there at all.
    await expect(
      within(seeded.second, (scope) =>
        respondToOffer(scope, { offerId: first.offerId, response: 'accepted', by: forged }, NOW),
      ),
    ).rejects.toThrow(OfferNotFoundError);
    await expect(start(jobId, NOW, seeded.second)).rejects.toThrow(JobNotFoundError);
  });

  it('an answer is a yes or a no', async () => {
    const { near, jobId } = await twoHandymenAndAJob();
    const first = offeredTo(await start(jobId));
    await expect(answer(first.offerId, near, 'timed_out' as 'declined')).rejects.toThrow(
      /accepted or declined/,
    );
  });
});

describe('a job that is not looking for a handyman', () => {
  const setStage = (jobId: string, to: 'cancelled' | 'scoping') =>
    inFirst(async (scope) => {
      await scope.tx.update(schema.jobs).set({ stage: to }).where(eq(schema.jobs.id, jobId));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: DESK,
        subjectId: jobId,
        payload: { from: to === 'cancelled' ? 'scoping' : 'cancelled', to },
        idempotencyKey: `test:job.stage_changed:${jobId}:${to}:${randomUUID()}`,
        jobId,
      });
    });

  it('is not offered again once it has a handyman', async () => {
    const { near, jobId } = await twoHandymenAndAJob();
    await answer(offeredTo(await start(jobId)).offerId, near, 'accepted');
    await expect(start(jobId, minutesAfter(NOW, 40))).rejects.toThrow(JobAlreadyAssignedError);
  });

  it('a cancelled job is not offered, cannot be accepted, and a decline goes no further', async () => {
    const { near, far, jobId } = await twoHandymenAndAJob();
    const first = offeredTo(await start(jobId));
    await setStage(jobId, 'cancelled');
    await expect(answer(first.offerId, near, 'accepted')).rejects.toThrow(JobNotOpenError);
    expect(await answer(first.offerId, near, 'declined')).toEqual({
      response: 'declined',
      changed: true,
      next: { outcome: 'stopped' },
    });
    await expect(start(jobId, minutesAfter(NOW, 40))).rejects.toThrow(JobNotOpenError);
    expect(await t.admin(`select contractor_party_id from offers where job_id = $1`, [jobId])).toEqual([
      { contractor_party_id: near },
    ]);
    expect(far).not.toBe(near);
  });

  it('the database itself refuses a second open offer on a job', async () => {
    const { far, jobId } = await twoHandymenAndAJob();
    await start(jobId);
    const reason = await failure(
      inFirst(async (scope) => {
        const id = randomUUID();
        await scope.tx.insert(schema.offers).values({
          id,
          businessId: scope.businessId,
          jobId,
          contractorPartyId: far,
          rank: 2,
          offeredAt: NOW,
          expiresAt: minutesAfter(NOW, 30),
        });
        await appendEvent(scope, {
          type: 'offer.made',
          actor: DESK,
          subjectId: id,
          payload: { jobId, contractorPartyId: far, rank: 2 },
          idempotencyKey: `test:offer.made:${id}`,
        });
      }),
    );
    expect(reason).toMatch(/offers_open_key/);
  });
});

describe('the operator places a job by hand', () => {
  it('once the chain has stopped, to a handyman of the business, and the job leaves the list', async () => {
    const skill = newSkill();
    const only = await handyman({ skills: [skill] });
    const elsewhere = await handyman({ skills: [newSkill()] });
    const jobId = await job({ skills: [skill] });
    const first = offeredTo(await start(jobId));
    const operator = await who(seeded.first.parties.operator);
    const place = (contractorPartyId: string, by: Principal = operator) =>
      inFirst((scope) => assignByOperator(scope, { jobId, contractorPartyId, by }, minutesAfter(NOW, 50)));

    // Not while it is in front of a handyman.
    await expect(place(elsewhere)).rejects.toThrow(OfferStillOpenError);
    await answer(first.offerId, only, 'declined');
    expect(await inFirst((scope) => unassignedJobs(scope))).toContainEqual(
      expect.objectContaining({ jobId }),
    );

    // Not by somebody who does not decide exceptions, and not to somebody who is not a handyman.
    await expect(place(elsewhere, await who(only))).rejects.toThrow(PermissionDeniedError);
    await expect(place(seeded.first.parties.customer)).rejects.toThrow(/not a handyman/);
    await expect(place(seeded.second.parties.contractor)).rejects.toThrow(/not a handyman/);

    const { assignmentId } = await place(elsewhere);
    expect(
      await t.admin(`select contractor_party_id, offer_id from assignments where id = $1`, [assignmentId]),
    ).toEqual([{ contractor_party_id: elsewhere, offer_id: null }]);
    expect((await eventsOf(jobId)).find((event) => event.type === 'assignment.made')).toEqual({
      type: 'assignment.made',
      actor: partyActor(operator.partyId),
      payload: { jobId, contractorPartyId: elsewhere, role: 'lead' },
    });
    expect(await inFirst((scope) => unassignedJobs(scope))).not.toContainEqual(
      expect.objectContaining({ jobId }),
    );
    await expect(place(elsewhere)).rejects.toThrow(JobAlreadyAssignedError);
  });

  it('each business sees only its own unassigned jobs', async () => {
    const jobId = await job({ skills: [newSkill()] });
    await start(jobId);
    const mine = await inFirst((scope) => unassignedJobs(scope));
    const theirs = await within(seeded.second, (scope) => unassignedJobs(scope));
    expect(mine.map((j) => j.jobId)).toContain(jobId);
    expect(theirs.map((j) => j.jobId)).not.toContain(jobId);
  });
});

describe('the seam for the routed day', () => {
  it('the chain asks whatever matcher it is given, each time it moves on', async () => {
    const { near, far, jobId } = await twoHandymenAndAJob();
    const asked: string[][] = [];
    // A matcher that wraps the usual one and turns its order round, as a day-fit ranking might.
    const farFirst: JobMatcher = async (scope, query, now) => {
      asked.push([...(query.exclude ?? [])]);
      return (await matchJob(scope, query, now)).reverse();
    };
    const first = offeredTo(
      await inFirst((scope) => startOfferChain(scope, { jobId, by: DESK }, NOW, { match: farFirst })),
    );
    expect(first.contractorPartyId).toBe(far);
    const by = await who(far);
    const declined = await inFirst((scope) =>
      respondToOffer(scope, { offerId: first.offerId, response: 'declined', by }, NOW, { match: farFirst }),
    );
    expect(declined).toMatchObject({ next: { outcome: 'offered', contractorPartyId: near, rank: 2 } });
    expect(asked).toEqual([[], [far]]);
  });
});

// V1 C04: preference uses the existing offer chain and preserves a free decline.
describe('V1 repeat offer chain', () => {
  it('offers the eligible previous handyman first, then falls back after a free decline', async () => {
    const { near, far, jobId } = await twoHandymenAndAJob();
    const source = await job({ skills: [] });
    const operator = await who(seeded.first.parties.operator);
    await inFirst((scope) =>
      assignByOperator(scope, { jobId: source, contractorPartyId: far, by: operator }, NOW),
    );
    await inFirst(async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ scope: { repeatJobId: source } })
        .where(eq(schema.jobs.id, jobId));
      await appendEvent(scope, {
        type: 'job.created',
        actor: DESK,
        subjectId: jobId,
        payload: { objectiveId: seeded.first.objectiveId, stage: 'enquiry' },
        idempotencyKey: `test:repeat:${jobId}`,
        jobId,
      });
    });
    const preferred = offeredTo(await start(jobId));
    expect(preferred.contractorPartyId).toBe(far);
    const declined = await answer(preferred.offerId, far, 'declined');
    expect(declined.response).toBe('declined');
    if (declined.response !== 'declined') throw new Error('expected decline');
    expect(offeredTo(declined.next).contractorPartyId).toBe(near);
  });
});

describe('repeat timeframe preference', () => {
  it('offers a handyman within the preference before a later previous handyman', async () => {
    const skill = newSkill();
    const previous = await handyman({ skills: [skill], days: [3] });
    const available = await handyman({ skills: [skill], days: [2] });
    const source = await job({ skills: [] });
    const jobId = await job({ skills: [skill] });
    const operator = await who(seeded.first.parties.operator);
    await inFirst((scope) =>
      assignByOperator(scope, { jobId: source, contractorPartyId: previous, by: operator }, NOW),
    );
    await inFirst(async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({
          scope: { repeatJobId: source },
          customerTimeframe: { urgency: 'by_date', byDate: '2026-10-06', label: 'Invented preference' },
        })
        .where(eq(schema.jobs.id, jobId));
      await appendEvent(scope, {
        type: 'job.customer_timeframe_recorded',
        actor: DESK,
        subjectId: jobId,
        payload: {},
        idempotencyKey: `test:repeat-timeframe:${jobId}`,
      });
    });
    const first = offeredTo(await start(jobId));
    expect(first.contractorPartyId).toBe(available);
    const declined = await answer(first.offerId, available, 'declined');
    if (declined.response !== 'declined') throw new Error('expected decline');
    expect(offeredTo(declined.next).contractorPartyId).toBe(previous);
  });
});

describe('pricing before an offer', () => {
  it('leaves an unpriced manual re-offer waiting without any offer or notification', async () => {
    const skill = newSkill();
    await handyman({ skills: [skill] });
    const jobId = await job({ skills: [skill], priced: false });
    expect(await start(jobId)).toEqual({ outcome: 'stopped' });
    expect(await t.admin('select id from offers where job_id = $1', [jobId])).toEqual([]);
    expect(await queuedFor(jobId)).toEqual([]);
    expect(
      await failure(
        inFirst(async (scope) => {
          const id = randomUUID();
          await scope.tx.insert(schema.offers).values({
            id,
            businessId: scope.businessId,
            jobId,
            contractorPartyId: seeded.first.parties.contractor,
            rank: 1,
            offeredAt: NOW,
            expiresAt: minutesAfter(NOW, 30),
          });
          await appendEvent(scope, {
            type: 'offer.made',
            actor: DESK,
            subjectId: id,
            payload: { jobId, contractorPartyId: seeded.first.parties.contractor, rank: 1 },
            idempotencyKey: `test:${id}`,
          });
        }),
      ),
    ).toMatch(/offer_requires_priced_quote/);
    await inFirst((scope) => priceTestJob(scope, jobId));
    expect(await start(jobId)).toMatchObject({ outcome: 'offered' });
  });
});

describe('the masked number follows the job’s handyman (PRD requirement 18)', () => {
  it('his yes opens the job’s session on his number; Ben placing it elsewhere moves it, and the customer is told once', async () => {
    await setSetting('call.pool_numbers', ['+447700900941', '+447700900942']);
    const { near, far, jobId } = await twoHandymenAndAJob();
    await inFirst(async (scope) => {
      await setMaskedNumber(scope, { partyId: near, maskedNumber: '+447700900941', by: DESK }, NOW);
      await setMaskedNumber(scope, { partyId: far, maskedNumber: '+447700900942', by: DESK }, NOW);
    });
    const first = offeredTo(await start(jobId));
    await answer(first.offerId, near, 'accepted');
    const sessions = () =>
      t.admin<{ contractor_party_id: string; state: string; closed_reason: string | null }>(
        `select contractor_party_id, state, closed_reason from masked_sessions where job_id = $1 order by opened_at, state desc`,
        [jobId],
      );
    expect(await sessions()).toEqual([{ contractor_party_id: near, state: 'open', closed_reason: null }]);

    const ben = await who(seeded.first.parties.operator);
    await inFirst((scope) =>
      reassignAcceptedJob(scope, { jobId, contractorPartyId: far, by: ben }, minutesAfter(NOW, 10)),
    );
    expect(await sessions()).toEqual([
      { contractor_party_id: near, state: 'closed', closed_reason: 'released' },
      { contractor_party_id: far, state: 'open', closed_reason: null },
    ]);
    expect(
      await t.admin<{ number: string }>(
        `select pool_number as number from masked_sessions where job_id = $1 and state = 'open'`,
        [jobId],
      ),
    ).toEqual([{ number: '+447700900942' }]);
    expect(
      await t.admin(`select type from queue.jobs where type = 'masked.reassigned' and business_id = $1`, [
        seeded.first.businessId,
      ]),
    ).toEqual([{ type: 'masked.reassigned' }]);
  });
});

describe('a priced draft never stalls unseen', () => {
  const versionOf = async (jobId: string) =>
    (await inFirst((scope) => loadQuoteForJob(scope, jobId)))!.current!.id;
  const startDraft = (jobId: string, versionId: string, now: Date = NOW) =>
    inFirst((scope) => startDraftOfferChain(scope, { jobId, versionId }, now));
  const rechecks = (jobId: string) =>
    t.admin<{ run_at: Date; payload: unknown }>(
      `select run_at, payload from queue.jobs where type = 'offer.start' and dedupe_key like $1 order by run_at`,
      [`offer.start:${jobId}:%:recheck:%`],
    );
  const draftedAt = async (versionId: string) =>
    (
      await t.admin<{ created_at: Date }>(`select created_at from quote_versions where id = $1`, [versionId])
    )[0]!.created_at;
  /** Ben holds a message from the customer that names no job: the draft waits on it (`hasPendingQuoteInput`). */
  const holdCustomerWords = (jobId: string) =>
    inFirst((scope) =>
      raiseException(scope, {
        jobId,
        kind: 'held',
        reason: 'which_job',
        context: {
          recovery: {
            sourceId: `which-job:${jobId}`,
            failureKind: 'unresolved_hold',
            nextAction: 'inspect_and_answer',
          },
        },
        key: `test_which_job:${jobId}`,
        by: DESK,
        at: NOW,
      }),
    );
  const releaseCustomerWords = (jobId: string) =>
    inFirst((scope) =>
      resolveException(scope, { key: `test_which_job:${jobId}`, resolution: 'cleared', by: DESK, at: NOW }),
    );
  const openUnassigned = (jobId: string) =>
    inFirst((scope) => openException(scope, exceptionKey.unassigned(jobId)));

  it('a draft held back by the customer’s newer words is looked at again, and offered once they are dealt with', async () => {
    const skill = newSkill();
    const near = await handyman({ skills: [skill], base: milesNorth(1) });
    const jobId = await job({ skills: [skill] });
    const versionId = await versionOf(jobId);
    await holdCustomerWords(jobId);

    expect(await startDraft(jobId, versionId)).toBeNull();
    expect(await t.admin('select id from offers where job_id = $1', [jobId])).toEqual([]);
    expect(await rechecks(jobId)).toEqual([
      { run_at: draftRecheckAt(await draftedAt(versionId), NOW), payload: { jobId, versionId } },
    ]);
    // Asked again while the words still wait: one more look, no offer, and nothing raised for Ben.
    expect(await startDraft(jobId, versionId, minutesAfter(NOW, 10))).toBeNull();
    expect(await openUnassigned(jobId)).toBeNull();

    await releaseCustomerWords(jobId);
    expect(await startDraft(jobId, versionId, minutesAfter(NOW, 20))).toMatchObject({
      outcome: 'offered',
      contractorPartyId: near,
    });
  });

  it('a chain that stops mid-way on the customer’s newer words picks up again once they are dealt with', async () => {
    const { near, far, jobId } = await twoHandymenAndAJob();
    const versionId = await versionOf(jobId);
    const first = offeredTo(await startDraft(jobId, versionId));
    expect(first.contractorPartyId).toBe(near);
    await holdCustomerWords(jobId);

    const declined = await answer(first.offerId, near, 'declined');
    expect(declined).toMatchObject({ changed: true, next: { outcome: 'stopped' } });
    expect(await rechecks(jobId)).toHaveLength(1);

    await releaseCustomerWords(jobId);
    expect(await startDraft(jobId, versionId, minutesAfter(NOW, 20))).toMatchObject({
      outcome: 'offered',
      contractorPartyId: far,
    });
  });

  it('a new draft for a job Ben closed without placing goes back on his list, once', async () => {
    const jobId = await job({ skills: [newSkill()] });
    const versionId = await versionOf(jobId);
    expect(await start(jobId)).toEqual({ outcome: 'escalated', reason: 'no_match' });
    // With his card open, a draft changes nothing.
    expect(await startDraft(jobId, versionId)).toBeNull();
    const raised = () =>
      t.admin(`select 1 from events where job_id = $1 and type = 'exception.raised'`, [jobId]);
    expect(await raised()).toHaveLength(1);

    await inFirst((scope) =>
      resolveException(scope, {
        key: exceptionKey.unassigned(jobId),
        resolution: 'cleared',
        by: DESK,
        at: minutesAfter(NOW, 5),
      }),
    );
    expect(await startDraft(jobId, versionId, minutesAfter(NOW, 10))).toBeNull();
    expect(await openUnassigned(jobId)).toMatchObject({ kind: 'unassigned', reason: 'nobody_to_offer' });
    expect(await startDraft(jobId, versionId, minutesAfter(NOW, 15))).toBeNull();
    expect(await raised()).toHaveLength(2);
    expect(await t.admin('select id from offers where job_id = $1', [jobId])).toEqual([]);
  });

  it('looks again at half the draft’s age, between ten minutes and six hours, on a ten-minute grid', () => {
    const drafted = new Date('2026-10-06T09:00:00Z');
    expect(draftRecheckAt(drafted, drafted)).toEqual(new Date('2026-10-06T09:10:00Z'));
    expect(draftRecheckAt(drafted, new Date('2026-10-06T10:00:00Z'))).toEqual(
      new Date('2026-10-06T10:30:00Z'),
    );
    expect(draftRecheckAt(drafted, new Date('2026-10-06T09:03:00Z'))).toEqual(
      new Date('2026-10-06T09:20:00Z'),
    );
    expect(draftRecheckAt(drafted, new Date('2026-10-08T09:00:00Z'))).toEqual(
      new Date('2026-10-08T15:00:00Z'),
    );
  });
});
