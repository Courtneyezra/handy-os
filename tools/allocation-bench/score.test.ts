/** Intent: HAO-876's plan asks the bench to score £ per handyman day, lone visits and drive minutes per job. */
import { expect, it } from 'vitest';
import { placeKey, type Drive } from './day-walk';
import { noChanges, score, type Outcome, type Visit } from './score';

const home = { latitude: 52.95, longitude: -1.15 };
const place = { latitude: 52.97, longitude: -1.12 };
const visit = (slot: Visit['slot'], jobIndex: number, payPence: number): Visit => ({
  handyman: 'Ash',
  day: '2027-03-01',
  slot,
  place,
  minutes: 60,
  overrun: 1,
  counterDelay: 0,
  payPence,
  premiumPence: 0,
  jobIndex,
});

it('scores a Monday of two jobs worked by hand', () => {
  const outcome: Outcome = {
    enquiries: 3,
    booked: 2,
    nobodyCouldTake: ['tiling NG16'],
    heldForBen: [],
    noDayInWindow: 0,
    paidWithoutHandyman: 0,
    daysToFirstDate: [2, 4],
    movedAfterSickness: 0,
    movedByCustomer: 0,
    handedBackLate: 0,
    problems: [],
    unplacedJobs: [],
    changes: noChanges(),
    visits: [visit('am', 0, 12_000), visit('pm', 1, 9_000)],
    homes: { Ash: home },
    readouts: {},
    itineraries: {},
    vroomReads: 0,
    roadReads: 0,
  };
  // Every leg is 10 minutes; at 1.3 only the 08:50 leg to the first job falls in the 07:30-09:30 peak.
  const scores = score(outcome, { start: '2027-03-01', weeks: 4 }, { planned: () => 10, real: () => 10 });
  expect(scores.poundsPerHandymanDay).toBe(210);
  expect(scores.daysToFirstDate).toBe(3);
  expect(scores.loneVisits).toBe(0);
  expect(scores.daysUnderAim).toBe(0);
  expect(scores.nobodyCouldTake).toBe(1);
  expect(scores['driveMinutesPerJob@1']).toBe(15);
  expect(scores['driveMinutesPerJob@1.3']).toBe(16.5);
});

it('counts a gap fill unsafe when the day it joins runs on past the part told and past six', () => {
  // Job 0 is estimated 3 hours and takes 6: 14:00 to 20:00. The gap fill, job 1, is reached at 20:10.
  const outcome: Outcome = {
    enquiries: 2,
    booked: 2,
    nobodyCouldTake: [],
    heldForBen: [],
    noDayInWindow: 0,
    paidWithoutHandyman: 0,
    daysToFirstDate: [],
    movedAfterSickness: 0,
    movedByCustomer: 0,
    handedBackLate: 0,
    problems: [],
    unplacedJobs: [],
    changes: { ...noChanges(), gapFilledJobs: [1], gapsFilled: 1, gapsOffered: 1 },
    visits: [{ ...visit('pm', 0, 12_000), minutes: 180, overrun: 2 }, visit('pm', 1, 9_000)],
    homes: { Ash: home },
    readouts: {},
    itineraries: {},
    vroomReads: 0,
    roadReads: 0,
  };
  const scores = score(outcome, { start: '2027-03-01', weeks: 4 }, { planned: () => 10, real: () => 10 });
  expect(scores.unsafeGapFills).toBe(1);
  expect(scores.gapsFilled).toBe(1);
  // Both jobs finish the day after the part told closed: job 1 is the one a customer waits for.
  expect(scores.paidPromisesBroken).toBe(1);
});

// Intent (the road-times step, STRATEGY.md booking engine step 6): a run on the road table is scored
// on its road times, not the straight line. The day is believed on the drive it was booked with and
// driven on the real one.
it('drives a day believed at ten-minute legs on its forty-minute roads: both visits late and untold', () => {
  const outcome: Outcome = {
    enquiries: 2,
    booked: 2,
    nobodyCouldTake: [],
    heldForBen: [],
    noDayInWindow: 0,
    paidWithoutHandyman: 0,
    daysToFirstDate: [],
    movedAfterSickness: 0,
    movedByCustomer: 0,
    handedBackLate: 0,
    problems: [],
    unplacedJobs: [],
    changes: noChanges(),
    visits: [visit('am', 0, 12_000), visit('am', 1, 9_000)],
    homes: { Ash: home },
    readouts: {},
    itineraries: {},
    vroomReads: 0,
    roadReads: 0,
  };
  // Believed: leave 08:50, at job 0 09:00 to 10:00, at job 1 10:10. Really: job 0 at 09:30 (30 late)
  // to 10:30, job 1 at 11:10 (60 late), home at 12:50: 120 minutes driven for two jobs.
  const roads = score(outcome, { start: '2027-03-01', weeks: 4 }, { planned: () => 10, real: () => 40 });
  expect(roads.lateUnannounced).toBe(2);
  expect(roads['driveMinutesPerJob@1']).toBe(60);
  // At 1.3 only the 08:50 leg is in the morning peak: 52 + 40 + 40 = 132 for two jobs.
  expect(roads['driveMinutesPerJob@1.3']).toBe(66);
  expect(roads['lateArrivals@1.6']).toBe(0);
  const believed = score(outcome, { start: '2027-03-01', weeks: 4 }, { planned: () => 10, real: () => 10 });
  expect(believed.lateUnannounced).toBe(0);
  expect(believed['driveMinutesPerJob@1']).toBe(15);
});

// Intent (the road-times step, STRATEGY.md booking engine step 6): on the road table each day is
// scored as the app itself planned it, in its visit order and on the drives it believed, not re-sorted
// into booking order.
it('walks a day in the order the app planned, on the drives it believed, against the real roads', () => {
  const first = { latitude: 52.97, longitude: -1.12 };
  const second = { latitude: 52.93, longitude: -1.18 };
  const keys = [home, first, second].map(placeKey);
  const outcome: Outcome = {
    enquiries: 2,
    booked: 2,
    nobodyCouldTake: [],
    heldForBen: [],
    noDayInWindow: 0,
    paidWithoutHandyman: 0,
    daysToFirstDate: [],
    movedAfterSickness: 0,
    movedByCustomer: 0,
    handedBackLate: 0,
    problems: [],
    unplacedJobs: [],
    changes: noChanges(),
    visits: [
      { ...visit('am', 0, 12_000), place: first },
      { ...visit('am', 1, 9_000), place: second },
    ],
    homes: { Ash: home },
    itineraries: {
      'Ash\n2027-03-01': {
        order: [1, 0],
        legs: keys.flatMap((from) =>
          keys.flatMap((to): Array<[string, string, number]> =>
            from === to ? [] : [[from, to, from === keys[2] && to === keys[1] ? 35 : 10]],
          ),
        ),
      },
    },
    vroomReads: 0,
    roadReads: 0,
  };
  // The app visits job 1 first, believing the drive on to job 0 takes 35 minutes and every other 10:
  // leave 08:50, job 1 09:00 to 10:00, job 0 at 10:35. That road really takes 40, so job 0 is reached
  // at 10:40, five minutes behind, too few to be a late nobody was told of; 10 + 40 + 10 = 60 minutes
  // driven for two jobs. Believed at 10 minutes, job 0 would be 30 late; in booking order, 30 driven.
  const real: Drive = (from, to) => (placeKey(from) === keys[2] && placeKey(to) === keys[1] ? 40 : 10);
  const scores = score(outcome, { start: '2027-03-01', weeks: 4 }, { planned: null, real });
  expect(scores.lateUnannounced).toBe(0);
  expect(scores['driveMinutesPerJob@1']).toBe(30);
});
