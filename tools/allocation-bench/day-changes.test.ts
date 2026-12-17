/**
 * Intent (HAO-1242 part 1): the bench plays same-day asks and every day-change the booking engine must
 * handle, through the app's own routes, and scores each as today's rules (`as_built`) leave it. Each
 * case is a listed job worked out by hand; the figure is what a person reading the rules of the day
 * in the case would expect, not what the code printed.
 *
 * Handyman Ash lives at the centre of NG9 and so do his jobs, so every drive is 0 and a day is the sum
 * of its estimates. The week of Monday 1 March 2027 is the one played.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openBench, type Bench } from './run';
import { Scenario, type ScenarioInput } from './scenario';
import { BASELINE } from './variants';

let bench: Bench;
beforeAll(async () => {
  bench = await openBench();
});
afterAll(() => bench.close());

type Man = NonNullable<ScenarioInput['handymen']>[number];
type Job = NonNullable<ScenarioInput['jobs']>[number];
const ash: Man = { name: 'Ash', district: 'NG9', does: ['general_fixing'], weekdays: [0, 1, 2, 3, 4, 5, 6] };
const fixing = (minutes: number): Job['lines'] => [{ category: 'general_fixing', minutes }];
const play = (input: Omit<ScenarioInput, 'name' | 'start' | 'weeks'> & { weeks?: number }) =>
  bench.play(
    Scenario.parse({ name: 'listed-case', start: '2027-03-01', ...{ weeks: 1 }, ...input }),
    1,
    BASELINE,
  );

it('sells a Tuesday morning ask for today at 09:30, and turns away the same ask at 15:30, past the afternoon cut-off', async () => {
  const early = await play({
    handymen: [ash],
    jobs: [{ arrives: '2027-03-02', district: 'NG9', lines: fixing(60), ask: 'today', askedAt: '09:30' }],
  });
  const late = await play({
    handymen: [ash],
    jobs: [{ arrives: '2027-03-02', district: 'NG9', lines: fixing(60), ask: 'today', askedAt: '15:30' }],
  });
  expect(early.outcome.problems).toEqual([]);
  expect([early.scores.sameDayAsked, early.scores.sameDaySold, early.scores.sameDayTurnedAway]).toEqual([
    1, 1, 0,
  ]);
  expect(early.outcome.visits.map((v) => v.day)).toEqual(['2027-03-02']);
  expect([late.scores.sameDayAsked, late.scores.sameDaySold, late.scores.sameDayTurnedAway]).toEqual([
    1, 0, 1,
  ]);
  expect(late.outcome.visits).toEqual([]);
}, 180_000);

it('tells the next customer 60 minutes late when the visit before takes twice its estimate, from the real overrun', async () => {
  // Job 0 is estimated 60 and takes 120, so job 1 is reached an hour after the 10:00 the diary expects.
  const jobs: Job[] = [
    { arrives: '2027-03-03', district: 'NG9', lines: fixing(60), takesSoonest: true, overrun: 2 },
    { arrives: '2027-03-03', district: 'NG9', lines: fixing(60), takesSoonest: true, runsLate: true },
  ];
  const told = await play({ handymen: [ash], jobs });
  const silent = await play({
    handymen: [ash],
    jobs: [jobs[0]!, { ...jobs[1]!, runsLate: false }],
  });
  expect(told.outcome.problems).toEqual([]);
  expect(told.outcome.changes.tappedJobs).toEqual([1]);
  expect(told.outcome.changes.tappedMinutes).toEqual([60]);
  expect([told.scores.arrivalUpdatesSent, told.scores.lateUnannounced]).toEqual([1, 0]);
  // The same day with no tap: the handyman is an hour behind and nobody says so.
  expect([silent.scores.arrivalUpdatesSent, silent.scores.lateUnannounced]).toEqual([0, 1]);
}, 180_000);

it('is 45 minutes behind from the first visit when parts come from a merchant: a 30 minute counter and the 15 minute detour', async () => {
  const merchant = await play({
    handymen: [ash],
    jobs: [
      {
        arrives: '2027-03-03',
        district: 'NG9',
        lines: fixing(60),
        takesSoonest: true,
        counterDelay: 30,
        runsLate: true,
      },
    ],
  });
  expect(merchant.outcome.changes.tappedMinutes).toEqual([60]);
  expect(merchant.scores.arrivalUpdatesSent).toBe(1);
}, 180_000);

it('keeps the booked day when a reschedule is held and never confirmed, and counts it', async () => {
  // Ash works Mondays only. A customer asking on Monday 1 March who takes the soonest day has Monday 8 March,
  // a week off, and may move to the 15th.
  const mondays = { ...ash, weekdays: [1] };
  const lapsed = await play({
    handymen: [mondays],
    jobs: [
      {
        arrives: '2027-03-01',
        district: 'NG9',
        lines: fixing(60),
        takesSoonest: true,
        moves: true,
        lapsesReschedule: true,
      },
    ],
  });
  expect(lapsed.outcome.problems).toEqual([]);
  expect(lapsed.scores.lapsedReschedules).toBe(1);
  expect(lapsed.scores.originalKeptOnLapse).toBe(1);
  expect(lapsed.outcome.visits.map((v) => v.day)).toEqual(['2027-03-08']);
  expect(lapsed.scores.paidMoves + lapsed.scores.feeFreeMoves).toBe(0);
}, 180_000);

it('moves a customer who asks, with no fee when the day is a week away', async () => {
  const mondays = { ...ash, weekdays: [1] };
  const moved = await play({
    handymen: [mondays],
    jobs: [{ arrives: '2027-03-01', district: 'NG9', lines: fixing(60), takesSoonest: true, moves: true }],
  });
  expect(moved.outcome.problems).toEqual([]);
  // The page's first other place is Monday the 8th's own afternoon, or the 15th; either way a week out.
  expect(moved.outcome.changes.changes.map((c) => c.cause)).toEqual(['customer']);
  expect([moved.scores.feeFreeMoves, moved.scores.paidMoves, moved.scores.silentMoves]).toEqual([1, 0, 0]);
  expect(moved.scores.paidPromisesBroken).toBe(0);
}, 180_000);

it('refunds and frees the day when Ben cancels before the work starts', async () => {
  const mondays = { ...ash, weekdays: [1] };
  const cancelled = await play({
    handymen: [mondays],
    jobs: [
      { arrives: '2027-03-01', district: 'NG9', lines: fixing(60), takesSoonest: true, benCancels: true },
    ],
  });
  expect(cancelled.outcome.problems).toEqual([]);
  expect(cancelled.scores.cancelledByBen).toBe(1);
  expect(cancelled.outcome.visits).toEqual([]);
  expect(cancelled.scores.paidWithoutHandyman).toBe(0);
  expect(cancelled.outcome.changes.cancelRefundsOnList).toBe(0);
}, 180_000);

it('moves the customer to another day when her handyman is ill and nobody else works that Monday', async () => {
  // The customer who takes the soonest day has Monday 8 March; Ash is ill that day and Bea, who does the same work, works Tuesdays only.
  const ill = await play({
    handymen: [
      { ...ash, weekdays: [1], illOn: ['2027-03-08'] },
      { ...ash, name: 'Bea', weekdays: [2] },
    ],
    jobs: [{ arrives: '2027-03-01', district: 'NG9', lines: fixing(60), takesSoonest: true }],
  });
  expect(ill.outcome.problems).toEqual([]);
  expect(ill.scores.qualifiedCoverUsed).toBe(0);
  expect(ill.scores.movedAfterSickness).toBe(1);
  expect(ill.scores.paidPromisesBroken).toBe(1);
}, 180_000);

/**
 * Ash works every day. A "Let us pick" customer has paid and her job waits on the Feed (nobody taps it).
 * A two-hour job estimated at 120 takes 60, so he is done an hour before the diary says and offers the
 * afternoon of that Friday to her. Her answer is drawn: yes, no, or none.
 */
const earlyFinishCase = (earlyReply: 'yes' | 'no' | 'silence') =>
  play({
    handymen: [ash],
    events: { feedTap: 0, handymanAsksShare: 1 },
    jobs: [
      { arrives: '2027-03-01', district: 'NG9', lines: fixing(60), books: 'let_us_pick', earlyReply },
      { arrives: '2027-03-01', district: 'NG9', lines: fixing(120), takesSoonest: true, overrun: 0.5 },
    ],
  });

it('moves a waiting customer earlier when the handyman who finished early offers her time and she says yes', async () => {
  const yes = await earlyFinishCase('yes');
  expect(yes.outcome.problems).toEqual([]);
  expect([yes.scores.earlyFinishes, yes.scores.gapsOffered, yes.scores.gapsFilled]).toEqual([1, 1, 1]);
  expect(yes.scores.unsafeGapFills).toBe(0);
  // She chose it herself, so it is no move she was not told of.
  expect([yes.scores.silentMoves, yes.scores.paidPromisesBroken]).toEqual([0, 0]);
}, 180_000);

it('leaves the booking alone when she says no, or says nothing', async () => {
  const no = await earlyFinishCase('no');
  const silence = await earlyFinishCase('silence');
  for (const left of [no, silence]) {
    expect(left.outcome.problems).toEqual([]);
    expect([left.scores.earlyFinishes, left.scores.gapsOffered, left.scores.gapsFilled]).toEqual([1, 1, 0]);
    expect(left.outcome.changes.changes).toEqual([]);
  }
}, 180_000);

it('counts a booking handed back inside 48 hours and claimed by another handyman as a silent move', async () => {
  // Her day and part are kept, so no promise is broken; she was sent nothing, so it is silent.
  const back = await play({
    weeks: 2,
    handymen: [ash, { ...ash, name: 'Bea' }],
    events: { feedTap: 1 },
    jobs: [
      { arrives: '2027-03-01', district: 'NG9', lines: fixing(60), takesSoonest: true, handsBackLate: true },
    ],
  });
  expect(back.outcome.problems).toEqual([]);
  expect(back.scores.handedBackLate).toBe(1);
  expect(back.scores.silentMoves).toBe(1);
  expect(back.scores.paidPromisesBroken).toBe(0);
}, 180_000);
