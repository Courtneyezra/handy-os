/**
 * Matched inside the customer's window, and accepted by picking days (the founder's decision of
 * 18 Nov 2026, answer 288 (6), superseding 144 and 171): a job is offered only to a handyman with a free day
 * inside the window, or after all of them to one who has opened no working days at all. That offer is
 * sent like any other, and he accepts it only by picking a day inside the window, in the same tap,
 * which is saved as his working day. A hold made before the decision still drains.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor, type CustomerTimeframe } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { loadPrincipal } from '@handy-os/identity';
import { setTypedDay } from '@handy-os/scheduling';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { suggestedDates } from './day';
import { matchJob } from './matcher';
import { offerPack } from './offer-pack';
import {
  assignByOperator,
  expireOffer,
  lapseOfferHold,
  OfferDaysRefusedError,
  OfferNotFoundError,
  respondToOffer,
  startOfferChain,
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

/** Tuesday 6 October 2026, 10:00 in the UK. Urgent is the 6th to the 8th; he may pick the 7th or 8th. */
const NOW = new Date('2026-10-06T09:00:00Z');
const minutesAfter = (from: Date, minutes: number) => new Date(from.getTime() + minutes * 60_000);
const DESK = systemActor('desk');
const TEST = systemActor('test');
const URGENT: CustomerTimeframe = { urgency: 'urgent', byDate: null, label: 'invented urgent words' };

let n = 0;
/** A skill no other test names, so each test's chain runs through only the handymen it made. */
const newSkill = () => `window_skill_${++n}`;

const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);
const handyman = (h: Omit<TestHandyman, 'now'>) => addTestHandyman(t.db, seeded.first, { ...h, now: NOW });
const job = async (j: Omit<TestJob, 'customerPartyId'>, timeframe: CustomerTimeframe | null = URGENT) => {
  const jobId = await addTestJob(t.db, seeded.first, {
    priced: true,
    ...j,
    customerPartyId: seeded.first.parties.customer,
  });
  if (timeframe)
    await inFirst(async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ customerTimeframe: timeframe })
        .where(eq(schema.jobs.id, jobId));
      await appendEvent(scope, {
        type: 'job.customer_timeframe_recorded',
        actor: TEST,
        subjectId: jobId,
        payload: {},
        idempotencyKey: `test:timeframe:${jobId}`,
      });
    });
  return jobId;
};
const start = (jobId: string, now: Date = NOW) =>
  inFirst((scope) => startOfferChain(scope, { jobId, by: DESK }, now));
const principal = async (partyId: string) => (await inFirst((scope) => loadPrincipal(scope, partyId)))!;
const accept = async (offerId: string, partyId: string, days?: string[], now: Date = NOW) => {
  const by = await principal(partyId);
  return inFirst((scope) =>
    respondToOffer(scope, { offerId, response: 'accepted', by, ...(days ? { days } : {}) }, now),
  );
};
/** He has a working day open on `day` only: free, but on that day alone. */
const openOnly = (partyId: string, day: string) =>
  inFirst((scope) => setTypedDay(scope, { partyId, day, isAvailable: true, by: TEST }, NOW));

function offeredTo(step: ChainStep | null): Extract<ChainStep, { outcome: 'offered' }> {
  if (step?.outcome !== 'offered') throw new Error(`expected an offer, got ${JSON.stringify(step)}`);
  return step;
}
const typedDays = (partyId: string) =>
  t.admin<{ day: string; is_available: boolean; set_by: string }>(
    `select to_char(day, 'YYYY-MM-DD') as day, is_available, set_by from availability_exceptions
       where party_id = $1 and cleared_at is null order by day`,
    [partyId],
  );
const queued = (like: string) =>
  t.admin<{ type: string }>(`select type from queue.jobs where dedupe_key like $1`, [like]);
const cardReasons = async (jobId: string) =>
  (
    await t.admin<{ reason: string }>(
      `select reason from exceptions where job_id = $1 and kind = 'unassigned' and resolved_at is null`,
      [jobId],
    )
  ).map((row) => row.reason);
const leadOf = async (jobId: string) =>
  (
    await t.admin<{ contractor_party_id: string }>(
      `select contractor_party_id from assignments where job_id = $1 and released_at is null`,
      [jobId],
    )
  ).map((row) => row.contractor_party_id);

describe('an urgent job is matched inside its window', () => {
  it('is never offered to a handyman free only outside the window, however near he is', async () => {
    const skill = newSkill();
    const nearButLater = await handyman({ skills: [skill], days: [], base: milesNorth(1) });
    await openOnly(nearButLater, '2026-10-27');
    const farButSoon = await handyman({ skills: [skill], days: [], base: milesNorth(8) });
    await openOnly(farButSoon, '2026-10-07');
    const jobId = await job({ skills: [skill] });

    const candidates = await inFirst((scope) => matchJob(scope, { jobId, includeAwaitingDays: true }, NOW));
    expect(candidates.map((c) => c.contractorPartyId)).toEqual([farButSoon]);
    expect(offeredTo(await start(jobId)).contractorPartyId).toBe(farButSoon);
  });

  it('goes to Ben, not to the handyman free only later, when nobody can do it inside the window', async () => {
    const skill = newSkill();
    const later = await handyman({ skills: [skill], days: [] });
    await openOnly(later, '2026-10-27');
    const jobId = await job({ skills: [skill] });
    expect(await start(jobId)).toEqual({ outcome: 'escalated', reason: 'no_match' });
    expect(await cardReasons(jobId)).toEqual(['nobody_to_offer']);
    expect(await t.admin(`select id from offers where job_id = $1`, [jobId])).toEqual([]);
  });

  it('offers the same handyman a flexible job, which has the whole horizon as its window', async () => {
    const skill = newSkill();
    const later = await handyman({ skills: [skill], days: [] });
    await openOnly(later, '2026-10-27');
    const jobId = await job({ skills: [skill] }, null);
    expect(offeredTo(await start(jobId)).contractorPartyId).toBe(later);
  });
});

describe('a handyman with no working days accepts by picking his days', () => {
  async function aJobOnlyHeCanDo(minutes = 60) {
    const skill = newSkill();
    const noDays = await handyman({ skills: [skill], days: [] });
    const jobId = await job({ skills: [skill], minutes });
    const offer = offeredTo(await start(jobId));
    return { skill, noDays, jobId, offer };
  }

  it('sends him the offer like any other: its event, its notice and its answer clock, and nothing on Ben', async () => {
    const { noDays, jobId, offer } = await aJobOnlyHeCanDo();
    expect(offer).toMatchObject({ contractorPartyId: noDays, rank: 1, expiresAt: minutesAfter(NOW, 30) });
    expect(
      await t.admin(`select awaiting_days, response from offers where id = $1`, [offer.offerId]),
    ).toEqual([{ awaiting_days: true, response: null }]);
    expect(await queued(`offer.notify:${offer.offerId}`)).toEqual([{ type: 'offer.notify' }]);
    expect(await queued(`offer.expire:${offer.offerId}`)).toEqual([{ type: 'offer.expire' }]);
    expect(await queued(`offer.hold_lapse:${offer.offerId}`)).toEqual([]);
    expect(await cardReasons(jobId)).toEqual([]);
  });

  it('shows him the days he may pick: tomorrow to the end of the customer’s window', async () => {
    const { noDays, offer } = await aJobOnlyHeCanDo();
    const by = await principal(noDays);
    const pack = await inFirst((scope) => offerPack(scope, { offerId: offer.offerId, by }, NOW));
    expect(pack.pickDays).toEqual({
      urgency: 'urgent',
      through: '2026-10-08',
      days: ['2026-10-07', '2026-10-08'],
    });
  });

  it('refuses an accept with no day picked, and saves nothing', async () => {
    const { noDays, offer, jobId } = await aJobOnlyHeCanDo();
    await expect(accept(offer.offerId, noDays)).rejects.toMatchObject({
      name: 'OfferDaysRefusedError',
      code: 'days_needed',
    });
    expect(await typedDays(noDays)).toEqual([]);
    expect(await leadOf(jobId)).toEqual([]);
  });

  it('refuses a day outside the customer’s window, and saves nothing', async () => {
    const { noDays, offer } = await aJobOnlyHeCanDo();
    await expect(accept(offer.offerId, noDays, ['2026-10-07', '2026-10-20'])).rejects.toMatchObject({
      code: 'days_outside_window',
    });
    expect(await typedDays(noDays)).toEqual([]);
  });

  it('refuses days the job does not fit, and saves none of them', async () => {
    // Two working days of work: one picked day cannot take it.
    const { noDays, offer } = await aJobOnlyHeCanDo(900);
    await expect(accept(offer.offerId, noDays, ['2026-10-08'])).rejects.toThrow(OfferDaysRefusedError);
    expect(await typedDays(noDays)).toEqual([]);
  });

  it('accepts with a day inside the window in the same tap: the day is his working day, and dates follow', async () => {
    const { noDays, offer, jobId } = await aJobOnlyHeCanDo();
    expect(await accept(offer.offerId, noDays, ['2026-10-07'])).toMatchObject({
      response: 'accepted',
      changed: true,
    });
    expect(await leadOf(jobId)).toEqual([noDays]);
    // Saved through the availability writer, vouched for by him.
    expect(await typedDays(noDays)).toEqual([
      { day: '2026-10-07', is_available: true, set_by: `party:${noDays}` },
    ]);
    // The day is in his diary now, so the customer's dates have it.
    expect((await inFirst((scope) => suggestedDates(scope, jobId, NOW))).map((d) => d.day)).toContain(
      '2026-10-07',
    );
  });

  it('takes days only with an accept, and only on an offer that asks for them', async () => {
    const skill = newSkill();
    const withDays = await handyman({ skills: [skill] });
    const jobId = await job({ skills: [skill] });
    const offer = offeredTo(await start(jobId));
    await expect(accept(offer.offerId, withDays, ['2026-10-07'])).rejects.toMatchObject({
      code: 'days_not_asked',
    });
    const declining = await aJobOnlyHeCanDo();
    const by = await principal(declining.noDays);
    await expect(
      inFirst((scope) =>
        respondToOffer(
          scope,
          { offerId: declining.offer.offerId, response: 'declined', by, days: ['2026-10-07'] },
          NOW,
        ),
      ),
    ).rejects.toMatchObject({ code: 'days_not_asked' });
  });

  it('comes after a handyman with a free day in the window', async () => {
    const skill = newSkill();
    await handyman({ skills: [skill], days: [], base: milesNorth(1) });
    const farWithDays = await handyman({ skills: [skill], base: milesNorth(8) });
    const jobId = await job({ skills: [skill] });
    expect(offeredTo(await start(jobId)).contractorPartyId).toBe(farWithDays);
  });

  it('runs out like any other offer when he does not answer, and the job moves on', async () => {
    const { offer, jobId } = await aJobOnlyHeCanDo();
    expect(
      await inFirst((scope) => expireOffer(scope, { offerId: offer.offerId }, minutesAfter(NOW, 31))),
    ).toEqual({ expired: true, next: { outcome: 'escalated', reason: 'chain_exhausted' } });
    expect(await cardReasons(jobId)).toEqual(['offers_ran_out']);
  });
});

describe('a hold made before 18 Nov 2026', () => {
  /** An offer row held unsent for his days, as the chain used to make it. */
  async function aLegacyHold() {
    const skill = newSkill();
    const noDays = await handyman({ skills: [skill], days: [] });
    const jobId = await job({ skills: [skill] });
    const offerId = randomUUID();
    await inFirst(async (scope) => {
      await scope.tx.insert(schema.offers).values({
        id: offerId,
        businessId: scope.businessId,
        jobId,
        contractorPartyId: noDays,
        rank: 1,
        reasons: {},
        offeredAt: NOW,
        expiresAt: minutesAfter(NOW, 240),
        awaitingDays: true,
      });
      await appendEvent(scope, {
        type: 'offer.held',
        actor: DESK,
        subjectId: offerId,
        payload: { jobId, contractorPartyId: noDays, rank: 1 },
        idempotencyKey: `offer.held:${offerId}`,
      });
    });
    return { skill, noDays, jobId, offerId };
  }

  it('cannot be answered, and lapses at its limit so the chain moves on', async () => {
    const { noDays, jobId, offerId } = await aLegacyHold();
    await expect(accept(offerId, noDays, ['2026-10-07'])).rejects.toThrow(OfferNotFoundError);
    expect(await inFirst((scope) => lapseOfferHold(scope, { offerId }, minutesAfter(NOW, 240)))).toEqual({
      lapsed: true,
      next: { outcome: 'escalated', reason: 'no_match' },
    });
    expect(await cardReasons(jobId)).toEqual(['nobody_to_offer']);
  });

  it('never lapses an offer that was sent', async () => {
    const skill = newSkill();
    await handyman({ skills: [skill], days: [] });
    const jobId = await job({ skills: [skill] });
    const offer = offeredTo(await start(jobId));
    expect(
      await inFirst((scope) => lapseOfferHold(scope, { offerId: offer.offerId }, minutesAfter(NOW, 600))),
    ).toEqual({ lapsed: false, next: null });
  });

  it('lets Ben place the job by hand, and the hold lapses', async () => {
    const { skill, jobId, offerId } = await aLegacyHold();
    const other = await handyman({ skills: [skill], base: milesNorth(30) });
    const ben = await principal(seeded.first.parties.owner);
    await inFirst((scope) =>
      assignByOperator(scope, { jobId, contractorPartyId: other, by: ben }, minutesAfter(NOW, 10)),
    );
    expect(await t.admin(`select response from offers where id = $1`, [offerId])).toEqual([
      { response: 'lapsed' },
    ]);
    expect(await leadOf(jobId)).toEqual([other]);
  });
});
