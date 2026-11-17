/**
 * Held for his days (the founder's ruling of 16 Nov 2026): a handyman who fits a job but has opened
 * no working days is still chosen. The offer is held, not sent; he is told once to open his days;
 * saving days that fit sends it; and a hold nobody ends runs out into the operator's queue.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { loadPrincipal } from '@handy-os/identity';
import { loadQuoteForJob } from '@handy-os/quoting';
import { setStandingDay, setTypedDay } from '@handy-os/scheduling';
import { offerChainWork } from './clock';
import { routedDayMatch, suggestedDates } from './day';
import { offerPack } from './offer-pack';
import {
  assignByOperator,
  expireOffer,
  heldOffersOf,
  lapseOfferHold,
  OfferNotDueError,
  OfferNotFoundError,
  respondToOffer,
  startOfferChain,
  type ChainStep,
} from './offers';
import { DAYS_HOLD_SETTING, MatchingSettingError, readDaysHoldMinutes, setDaysHoldMinutes } from './settings';
import {
  addTestHandyman,
  addTestJob,
  createFakeNotifier,
  milesNorth,
  type TestHandyman,
  type TestJob,
} from './testing';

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
const TEST = systemActor('test');

let n = 0;
/** A skill no other test names, so each test's chain runs through only the handymen it made. */
const newSkill = () => `hold_skill_${++n}`;

const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);
const handyman = (h: Omit<TestHandyman, 'now'>) => addTestHandyman(t.db, seeded.first, { ...h, now: NOW });
const job = (j: Omit<TestJob, 'customerPartyId'>) =>
  addTestJob(t.db, seeded.first, { priced: true, ...j, customerPartyId: seeded.first.parties.customer });
const start = (jobId: string, now: Date = NOW) =>
  inFirst((scope) => startOfferChain(scope, { jobId, by: DESK }, now));

function heldFor(step: ChainStep | null): Extract<ChainStep, { outcome: 'held' }> {
  if (step?.outcome !== 'held') throw new Error(`expected a hold, got ${JSON.stringify(step)}`);
  return step;
}
function offeredTo(step: ChainStep | null): Extract<ChainStep, { outcome: 'offered' }> {
  if (step?.outcome !== 'offered') throw new Error(`expected an offer, got ${JSON.stringify(step)}`);
  return step;
}

const offerRow = async (offerId: string) =>
  (
    await t.admin<{ awaiting_days: boolean; response: string | null; offered_at: Date; expires_at: Date }>(
      `select awaiting_days, response, offered_at, expires_at from offers where id = $1`,
      [offerId],
    )
  )[0]!;
const eventTypes = async (jobId: string) =>
  (
    await t.admin<{ type: string }>(
      `select type from events where job_id = $1 and (type like 'offer.%' or type like 'job.escalated%') order by seq`,
      [jobId],
    )
  ).map((row) => row.type);
const queued = (like: string) =>
  t.admin<{ type: string; run_at: Date; payload: Record<string, unknown> }>(
    `select type, run_at, payload from queue.jobs where dedupe_key like $1 order by created_at`,
    [like],
  );
/** Ben's open unassigned card for the job: why it says the job is unassigned. */
const cardReason = async (jobId: string) =>
  (
    await t.admin<{ reason: string }>(
      `select reason from exceptions where job_id = $1 and kind = 'unassigned' and resolved_at is null`,
      [jobId],
    )
  ).map((row) => row.reason);

/** He saves a standing week, Monday to Friday, with these hours. */
const saveWeek = (partyId: string, now: Date, hours: { startTime: string; endTime: string }) =>
  inFirst(async (scope) => {
    for (const dayOfWeek of [1, 2, 3, 4, 5])
      await setStandingDay(scope, { partyId, dayOfWeek, ...hours, isActive: true, by: TEST }, now);
  });
const FULL_DAY = { startTime: '09:00', endTime: '18:00' };

/** The worker's side: the queue work `offer.days_saved` and `offer.hold_lapse` run. */
const work = () => offerChainWork(t.db, createFakeNotifier());
const daysSaved = (contractorPartyId: string, now: Date) =>
  work()['offer.days_saved'](
    { id: 'test', businessId: seeded.first.businessId, payload: { contractorPartyId } },
    now,
  );

/** One handyman who fits and has opened no working days, and a job only he can do. */
async function aJobAndAHandymanWithNoDays(minutes = 60) {
  const skill = newSkill();
  const noDays = await handyman({ skills: [skill], days: [] });
  return { skill, noDays, jobId: await job({ skills: [skill], minutes }) };
}

describe('a handyman with no working days is chosen, and nothing is sent', () => {
  it('holds the job for him: an unsent offer, no offer notice, no answer clock, and one request to open his days', async () => {
    const { noDays, jobId } = await aJobAndAHandymanWithNoDays();
    const held = heldFor(await start(jobId));
    // Four working hours on the offer clock from 10:00: 14:00.
    expect(held).toMatchObject({ contractorPartyId: noDays, rank: 1, heldUntil: minutesAfter(NOW, 240) });
    expect(await offerRow(held.offerId)).toEqual({
      awaiting_days: true,
      response: null,
      offered_at: NOW,
      expires_at: minutesAfter(NOW, 240),
    });

    // The record says held, never made: no offer went anywhere.
    expect(await eventTypes(jobId)).toEqual(['offer.held']);
    expect(await queued(`offer.notify:${held.offerId}`)).toEqual([]);
    expect(await queued(`offer.expire:${held.offerId}`)).toEqual([]);
    expect(await queued(`offer.hold_lapse:${held.offerId}`)).toEqual([
      { type: 'offer.hold_lapse', run_at: minutesAfter(NOW, 240), payload: { offerId: held.offerId } },
    ]);
    expect(await queued(`handyman.open_days:${jobId}:${noDays}`)).toEqual([
      {
        type: 'handyman.notify',
        run_at: NOW,
        payload: { jobId, contractorPartyId: noDays, kind: 'open_days', subjectId: held.offerId },
      },
    ]);
    // The desk says what it is waiting for, and the operator was not told nobody could be offered it.
    expect(await cardReason(jobId)).toEqual(['awaiting_handyman_days']);
    expect(await queued(`escalation.notify:${jobId}%`)).toEqual([]);
  });

  it('gives him nothing to see or answer, and the offer clock does not run on it', async () => {
    const { noDays, jobId } = await aJobAndAHandymanWithNoDays();
    const held = heldFor(await start(jobId));
    const by = (await inFirst((scope) => loadPrincipal(scope, noDays)))!;
    await expect(
      inFirst((scope) => respondToOffer(scope, { offerId: held.offerId, response: 'accepted', by }, NOW)),
    ).rejects.toThrow(OfferNotFoundError);
    await expect(inFirst((scope) => offerPack(scope, { offerId: held.offerId, by }, NOW))).rejects.toThrow(
      OfferNotFoundError,
    );
    // Run at any time, the offer clock leaves a held offer alone.
    expect(
      await inFirst((scope) => expireOffer(scope, { offerId: held.offerId }, minutesAfter(NOW, 600))),
    ).toEqual({ expired: false, next: null });
    expect((await offerRow(held.offerId)).response).toBeNull();
    // No customer is shown a day from a diary nobody vouched for.
    expect(await inFirst((scope) => suggestedDates(scope, jobId, NOW))).toEqual([]);
  });

  it('asked again while held, it answers with the same hold and tells him nothing more', async () => {
    const { noDays, jobId } = await aJobAndAHandymanWithNoDays();
    const held = heldFor(await start(jobId));
    expect(await start(jobId, minutesAfter(NOW, 20))).toEqual(held);
    expect(await t.admin(`select 1 from offers where job_id = $1`, [jobId])).toHaveLength(1);
    expect(await queued(`handyman.open_days:${jobId}:${noDays}`)).toHaveLength(1);
  });

  it('tells him once for a job, even when the job comes to be held for him a second time', async () => {
    const { noDays, jobId } = await aJobAndAHandymanWithNoDays();
    const first = heldFor(await start(jobId));
    await inFirst((scope) => lapseOfferHold(scope, { offerId: first.offerId }, first.heldUntil));
    // With Ben, who offers it round again: the same handyman is the only one, still with no days.
    const again = heldFor(await start(jobId, minutesAfter(first.heldUntil, 30)));
    expect(again.offerId).not.toBe(first.offerId);
    expect(again).toMatchObject({ contractorPartyId: noDays, rank: 2 });
    expect(await queued(`handyman.open_days:${jobId}:%`)).toHaveLength(1);
  });
});

describe('somebody who can take the job now comes first', () => {
  it('offers it to a handyman with a free day ahead of a nearer one waiting on his days', async () => {
    const skill = newSkill();
    const nearNoDays = await handyman({ skills: [skill], days: [], base: milesNorth(1) });
    const farWithDays = await handyman({ skills: [skill], base: milesNorth(8) });
    const jobId = await job({ skills: [skill] });
    expect(
      (await inFirst((scope) => routedDayMatch(scope, { jobId, includeAwaitingDays: true }, NOW))).map(
        (candidate) => candidate.contractorPartyId,
      ),
    ).toEqual([farWithDays, nearNoDays]);

    const first = offeredTo(await start(jobId));
    expect(first).toMatchObject({ contractorPartyId: farWithDays, rank: 1 });
    expect(await cardReason(jobId)).toEqual([]);

    // He declines: only then is the job held for the handyman with no days.
    const by = (await inFirst((scope) => loadPrincipal(scope, farWithDays)))!;
    const declined = await inFirst((scope) =>
      respondToOffer(scope, { offerId: first.offerId, response: 'declined', by }, minutesAfter(NOW, 5)),
    );
    expect(declined).toMatchObject({
      response: 'declined',
      next: { outcome: 'held', contractorPartyId: nearNoDays, rank: 2 },
    });
    expect(await cardReason(jobId)).toEqual(['awaiting_handyman_days']);
  });

  it('still skips a handyman who has opened days with none free for the job', async () => {
    const skill = newSkill();
    const shortDays = await handyman({ skills: [skill], days: [] });
    await saveWeek(shortDays, NOW, { startTime: '09:00', endTime: '10:00' });
    const jobId = await job({ skills: [skill], minutes: 300 });
    expect(await start(jobId)).toEqual({ outcome: 'escalated', reason: 'no_match' });
    expect(await t.admin(`select 1 from offers where job_id = $1`, [jobId])).toEqual([]);
    expect(await cardReason(jobId)).toEqual(['nobody_to_offer']);
  });
});

describe('he opens his working days', () => {
  it('queues the held jobs to be looked at again, in the transaction that saves the days', async () => {
    const { noDays } = await aJobAndAHandymanWithNoDays();
    const saved = minutesAfter(NOW, 40);
    await saveWeek(noDays, saved, FULL_DAY);
    // Five weekdays saved at one moment are one piece of work.
    expect(await queued(`offer.days_saved:${noDays}:${saved.toISOString()}`)).toEqual([
      { type: 'offer.days_saved', run_at: saved, payload: { contractorPartyId: noDays } },
    ]);
    const dayOff = minutesAfter(NOW, 50);
    await inFirst((scope) =>
      setTypedDay(scope, { partyId: noDays, day: '2026-10-09', isAvailable: false, by: TEST }, dayOff),
    );
    expect(await queued(`offer.days_saved:${noDays}:${dayOff.toISOString()}`)).toHaveLength(1);
  });

  it('sends the held job as a real offer, its notice and its clock starting then', async () => {
    const { noDays, jobId } = await aJobAndAHandymanWithNoDays();
    const held = heldFor(await start(jobId));
    const versionId = (await inFirst((scope) => loadQuoteForJob(scope, jobId)))!.current!.id;
    expect(await inFirst((scope) => heldOffersOf(scope, noDays))).toEqual([held.offerId]);

    const saved = minutesAfter(NOW, 90);
    await saveWeek(noDays, saved, FULL_DAY);
    const [step] = await daysSaved(noDays, saved);
    // The same offer, now sent: thirty working minutes to answer from when he saved his days.
    expect(offeredTo(step!)).toEqual({
      outcome: 'offered',
      offerId: held.offerId,
      contractorPartyId: noDays,
      rank: 1,
      expiresAt: minutesAfter(saved, 30),
    });
    expect(await offerRow(held.offerId)).toEqual({
      awaiting_days: false,
      response: null,
      offered_at: saved,
      expires_at: minutesAfter(saved, 30),
    });
    expect(await eventTypes(jobId)).toEqual(['offer.held', 'offer.made']);
    expect(
      await t.admin(`select payload from events where subject_id = $1 and type = 'offer.made'`, [
        held.offerId,
      ]),
    ).toEqual([{ payload: { jobId, contractorPartyId: noDays, rank: 1, quoteVersionId: versionId } }]);
    expect(await queued(`offer.notify:${held.offerId}`)).toHaveLength(1);
    expect(await queued(`offer.expire:${held.offerId}`)).toMatchObject([{ run_at: minutesAfter(saved, 30) }]);
    // It is in front of a handyman: off Ben's list.
    expect(await cardReason(jobId)).toEqual([]);
    expect(await inFirst((scope) => heldOffersOf(scope, noDays))).toEqual([]);

    // Run again, and when the old hold's time comes, nothing changes.
    expect(await daysSaved(noDays, minutesAfter(saved, 1))).toEqual([]);
    expect(
      await inFirst((scope) => lapseOfferHold(scope, { offerId: held.offerId }, held.heldUntil)),
    ).toEqual({ lapsed: false, next: null });

    // He takes it like any other offer.
    const by = (await inFirst((scope) => loadPrincipal(scope, noDays)))!;
    expect(
      await inFirst((scope) =>
        respondToOffer(scope, { offerId: held.offerId, response: 'accepted', by }, minutesAfter(saved, 5)),
      ),
    ).toMatchObject({ response: 'accepted', changed: true });
  });

  it('releases every job held for him, each as its own offer', async () => {
    const skill = newSkill();
    const noDays = await handyman({ skills: [skill], days: [] });
    const jobs = [await job({ skills: [skill] }), await job({ skills: [skill] })];
    for (const jobId of jobs) heldFor(await start(jobId));
    const saved = minutesAfter(NOW, 30);
    await saveWeek(noDays, saved, FULL_DAY);
    expect((await daysSaved(noDays, saved)).map((step) => step.outcome)).toEqual(['offered', 'offered']);
    for (const jobId of jobs) expect(await eventTypes(jobId)).toEqual(['offer.held', 'offer.made']);
  });

  it('moves the chain on when the days he opened do not fit the job', async () => {
    const { noDays, jobId } = await aJobAndAHandymanWithNoDays(300);
    const held = heldFor(await start(jobId));
    const saved = minutesAfter(NOW, 30);
    // An hour each weekday: days opened, none that holds a five-hour job.
    await saveWeek(noDays, saved, { startTime: '09:00', endTime: '10:00' });
    expect(await daysSaved(noDays, saved)).toEqual([{ outcome: 'escalated', reason: 'no_match' }]);
    expect(await offerRow(held.offerId)).toMatchObject({ awaiting_days: true, response: 'lapsed' });
    expect(await eventTypes(jobId)).toEqual(['offer.held', 'offer.responded', 'job.escalated_to_operator']);
    expect(await queued(`offer.notify:${held.offerId}`)).toEqual([]);
    // With nobody else, it is the card Ben has always had for a job nobody can be offered.
    expect(await cardReason(jobId)).toEqual(['nobody_to_offer']);
    expect(await queued(`escalation.notify:${jobId}%`)).toHaveLength(1);
  });

  it('moves on to the next handyman waiting on his days when there is one', async () => {
    const skill = newSkill();
    const near = await handyman({ skills: [skill], days: [], base: milesNorth(1) });
    const far = await handyman({ skills: [skill], days: [], base: milesNorth(4) });
    const jobId = await job({ skills: [skill], minutes: 300 });
    expect(heldFor(await start(jobId)).contractorPartyId).toBe(near);
    const saved = minutesAfter(NOW, 30);
    await saveWeek(near, saved, { startTime: '09:00', endTime: '10:00' });
    expect(await daysSaved(near, saved)).toMatchObject([
      { outcome: 'held', contractorPartyId: far, rank: 2 },
    ]);
    expect(await cardReason(jobId)).toEqual(['awaiting_handyman_days']);
  });

  it('keeps holding when what he saved opens no working day', async () => {
    const { noDays, jobId } = await aJobAndAHandymanWithNoDays();
    const held = heldFor(await start(jobId));
    const saved = minutesAfter(NOW, 30);
    await inFirst((scope) =>
      setTypedDay(scope, { partyId: noDays, day: '2026-10-08', isAvailable: false, by: TEST }, saved),
    );
    expect(await daysSaved(noDays, saved)).toEqual([held]);
    expect(await offerRow(held.offerId)).toMatchObject({ awaiting_days: true, response: null });
    expect(await cardReason(jobId)).toEqual(['awaiting_handyman_days']);
  });
});

describe('the hold does not last for ever', () => {
  it('lapses after four working hours into the card for a job nobody can be offered', async () => {
    const { jobId } = await aJobAndAHandymanWithNoDays();
    const held = heldFor(await start(jobId));
    const lapse = (now: Date) => inFirst((scope) => lapseOfferHold(scope, { offerId: held.offerId }, now));
    await expect(lapse(minutesAfter(NOW, 239))).rejects.toThrow(OfferNotDueError);
    expect(await cardReason(jobId)).toEqual(['awaiting_handyman_days']);

    expect(await lapse(held.heldUntil)).toEqual({
      lapsed: true,
      next: { outcome: 'escalated', reason: 'no_match' },
    });
    expect(await offerRow(held.offerId)).toMatchObject({ awaiting_days: true, response: 'lapsed' });
    expect(await cardReason(jobId)).toEqual(['nobody_to_offer']);
    expect(await queued(`escalation.notify:${jobId}%`)).toHaveLength(1);
    // A hold that lapsed is not an offer he left unanswered: nothing asks him again in the morning.
    expect(await queued(`offer.retry:${jobId}`)).toEqual([]);
    expect(await lapse(minutesAfter(held.heldUntil, 5))).toEqual({ lapsed: false, next: null });
  });

  it('counts only working time: a job held in the evening waits into the next morning', async () => {
    const { jobId } = await aJobAndAHandymanWithNoDays();
    // 18:30 in the UK: ninety minutes to the 20:00 close, then two and a half hours from 08:00.
    const evening = new Date('2026-10-06T17:30:00Z');
    expect(heldFor(await start(jobId, evening)).heldUntil).toEqual(new Date('2026-10-07T09:30:00Z'));
  });

  it("waits the business's own time when it has set one, through the one settings writer", async () => {
    expect(await inFirst((scope) => readDaysHoldMinutes(scope))).toBe(240);
    await expect(inFirst((scope) => setDaysHoldMinutes(scope, 5, TEST))).rejects.toThrow(
      MatchingSettingError,
    );
    await expect(inFirst((scope) => setDaysHoldMinutes(scope, '60', TEST))).rejects.toThrow(
      MatchingSettingError,
    );
    expect(await inFirst((scope) => setDaysHoldMinutes(scope, 60, TEST))).toEqual({ changed: true });
    try {
      expect(
        await t.admin(`select value from settings where business_id = $1 and key = $2`, [
          seeded.first.businessId,
          DAYS_HOLD_SETTING,
        ]),
      ).toEqual([{ value: 60 }]);
      const { jobId } = await aJobAndAHandymanWithNoDays();
      expect(heldFor(await start(jobId)).heldUntil).toEqual(minutesAfter(NOW, 60));
    } finally {
      await inFirst((scope) => setDaysHoldMinutes(scope, 240, TEST));
    }
  });
});

describe('Ben can still act on a held job', () => {
  it('gives it to somebody else by hand, and the hold lapses unsent', async () => {
    const { skill, jobId } = await aJobAndAHandymanWithNoDays();
    const held = heldFor(await start(jobId));
    const other = await handyman({ skills: [skill], base: milesNorth(30) });
    const ben = (await inFirst((scope) => loadPrincipal(scope, seeded.first.parties.owner)))!;
    await inFirst((scope) =>
      assignByOperator(scope, { jobId, contractorPartyId: other, by: ben }, minutesAfter(NOW, 10)),
    );
    expect(await offerRow(held.offerId)).toMatchObject({ awaiting_days: true, response: 'lapsed' });
    expect(await cardReason(jobId)).toEqual([]);
    expect(
      await t.admin(`select contractor_party_id from assignments where job_id = $1 and released_at is null`, [
        jobId,
      ]),
    ).toEqual([{ contractor_party_id: other }]);
  });

  it('offers it round: the job leaves the handyman it was held for and goes to the next', async () => {
    const { jobId } = await aJobAndAHandymanWithNoDays();
    const held = heldFor(await start(jobId));
    const round = (now: Date) =>
      inFirst((scope) => startOfferChain(scope, { jobId, by: DESK, pastHold: true }, now));
    expect(await round(minutesAfter(NOW, 10))).toEqual({ outcome: 'escalated', reason: 'no_match' });
    expect(await offerRow(held.offerId)).toMatchObject({ response: 'lapsed' });
    expect(await cardReason(jobId)).toEqual(['nobody_to_offer']);
  });
});
