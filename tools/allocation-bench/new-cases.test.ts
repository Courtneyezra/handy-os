/** Intent (approved booking-engine plan): the bench plays found work, illness today and Ben's moves against today's rules. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openBench, type Bench } from './run';
import { Scenario, type ScenarioInput } from './scenario';
import { BASELINE } from './variants';

let bench: Bench;
beforeAll(async () => {
  bench = await openBench();
});
afterAll(() => bench.close());
const ash = { name: 'Ash', district: 'NG9', does: ['general_fixing'] as const, weekdays: [1] };
const job = {
  arrives: '2027-03-01',
  district: 'NG9',
  lines: [{ category: 'general_fixing' as const, minutes: 60 }],
  takesSoonest: true,
};
const play = (input: Partial<ScenarioInput>) =>
  bench.play(
    Scenario.parse({
      name: 'listed-new-cases',
      start: '2027-03-01',
      weeks: 2,
      handymen: [{ ...ash, does: [...ash.does] }],
      ...input,
    }),
    1,
    BASELINE,
  );

it('keeps accepted extra work in the empty half and leaves declined work out', async () => {
  const yes = await play({ jobs: [{ ...job, foundWork: { minutes: 30, answer: 'yes' } }] });
  const no = await play({ jobs: [{ ...job, foundWork: { minutes: 30, answer: 'no' } }] });
  expect(yes.outcome.problems).toEqual([]);
  expect(no.outcome.problems).toEqual([]);
  expect([yes.scores.extraSameDay, yes.scores.extraReturnVisits]).toEqual([1, 0]);
  expect([no.scores.extraSameDay, no.scores.extraReturnVisits]).toEqual([0, 0]);
}, 180_000);

it('does not play found work after the handyman hands the booking back', async () => {
  const result = await play({
    events: { feedTap: 0 },
    jobs: [{ ...job, handsBackLate: true, foundWork: { minutes: 30, answer: 'yes' } }],
  });
  expect(result.outcome.handedBackLate).toBe(1);
  expect(result.outcome.problems).toEqual([]);
  expect([result.scores.extraSameDay, result.scores.extraReturnVisits]).toEqual([0, 0]);
}, 180_000);

it('moves a customer after their handyman reports sick that morning', async () => {
  const result = await play({
    handymen: [{ ...ash, does: [...ash.does], illTodayOn: ['2027-03-08'] }],
    jobs: [job],
  });
  expect(result.outcome.problems).toEqual([]);
  // No recent WhatsApp message is present, so the picker notice cannot leave the gate.
  expect([result.scores.sickTodayCovered, result.scores.sickTodayMoved, result.scores.sickTodayTold]).toEqual(
    [0, 1, 0],
  );
}, 180_000);

it('plays Ben asking for another day through the move route', async () => {
  const result = await play({ jobs: [{ ...job, benMoves: true, benMoveTo: 'day' }] });
  expect(result.outcome.problems).toEqual([]);
  expect(result.scores.benMoves).toBe(1);
}, 180_000);

it('books only the extra on a later Monday when a second job fills the afternoon', async () => {
  const result = await play({
    jobs: [
      {
        ...job,
        lines: [{ category: 'general_fixing', minutes: 180 }],
        foundWork: { minutes: 120, answer: 'yes' },
      },
      job,
    ],
  });
  expect(result.outcome.problems).toEqual([]);
  expect([
    result.scores.extraSameDay,
    result.scores.extraReturnVisits,
    result.scores.daysToExtraVisit,
  ]).toEqual([0, 1, 7]);
  expect(result.outcome.visits.filter((visit) => visit.jobIndex === 0).map((visit) => visit.day)).toEqual([
    '2027-03-08',
    '2027-03-15',
  ]);
}, 180_000);

it('scores a single unbanded booking as one quiet-day job with no date saving', async () => {
  const result = await play({ jobs: [job] });
  expect(result.outcome.problems).toEqual([]);
  expect([
    result.scores.routeBandsPounds,
    result.scores.flexibleSavingsPounds,
    result.scores.jobsOnQuietDaysShare,
  ]).toEqual([0, 0, 1]);
}, 180_000);

it('puts Ben’s handyman move on the Feed without changing the booked day', async () => {
  const result = await play({
    handymen: [
      { ...ash, does: [...ash.does] },
      { ...ash, name: 'Bea', does: [...ash.does] },
    ],
    events: { feedTap: 1 },
    jobs: [{ ...job, benMoves: true, benMoveTo: 'handyman' }],
  });
  expect(result.outcome.problems).toEqual([]);
  expect(result.scores.benMoves).toBe(1);
  expect(result.outcome.visits.map(({ day }) => day)).toEqual(['2027-03-08']);
}, 180_000);

it('scores the £20 new-day route band from a paid redrafted quote', async () => {
  const result = await play({ jobs: [{ ...job, redrafted: true }] });
  expect(result.outcome.problems).toEqual([]);
  expect(result.outcome.visits.map(({ day }) => day)).toEqual(['2027-03-08']);
  expect(result.scores.routeBandsPounds).toBe(20);
  expect(result.scores.flexibleSavingsPounds).toBe(0);
}, 180_000);

it('records the saving on a paid flexible booking', async () => {
  const result = await play({ events: { feedTap: 1 }, jobs: [{ ...job, books: 'let_us_pick' }] });
  expect(result.outcome.problems).toEqual([]);
  expect(result.scores.jobsBooked).toBe(1);
  // The £95 one-hour minimum less 15% rounds to £81, a £14 saving.
  expect(result.scores.flexibleSavingsPounds).toBe(14);
}, 180_000);

it('does not hand back a booking already moved off its handyman', async () => {
  const result = await play({
    events: { feedTap: 0 },
    jobs: [{ ...job, benMoves: true, benMoveTo: 'handyman', handsBackLate: true }],
  });
  expect([result.scores.benMoves, result.outcome.handedBackLate]).toEqual([1, 0]);
  expect(result.outcome.problems).toEqual([]);
}, 180_000);

it('does not report running late from a booking being moved to another handyman', async () => {
  const result = await play({
    handymen: [
      { ...ash, does: [...ash.does] },
      { ...ash, name: 'Bea', does: [...ash.does] },
    ],
    events: { feedTap: 1 },
    jobs: [
      { ...job, overrun: 2 },
      { ...job, runsLate: true, benMoves: true, benMoveTo: 'handyman' },
    ],
  });
  expect(result.scores.benMoves).toBe(1);
  expect(result.outcome.problems).toEqual([]);
}, 180_000);
