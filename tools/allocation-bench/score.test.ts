/** Intent: HAO-876's plan asks the bench to score £ per handyman day, lone visits and drive minutes per job. */
import { expect, it } from 'vitest';
import { placeKey, type Drive } from './day-walk';
import type { MoneyReadout } from './readout';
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
    unverifiedRoadTraces: [],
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
    unverifiedRoadTraces: [],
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
    unverifiedRoadTraces: [],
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
// scored on the handyman's Day as the app returned it, its order, starts, durations and drives, with
// no clock rebuilt from the part's opening and no re-sorting into booking order.
it("walks a day on the app's own Day: its order, its start times and its drives, against the real roads", () => {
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
    readouts: {},
    itineraries: {
      'Ash\n2027-03-01': {
        stops: [
          { jobIndex: 1, startMinute: 11 * 60, durationMinutes: 60, driveMinutesBefore: 0 },
          { jobIndex: 0, startMinute: 12 * 60 + 50, durationMinutes: 60, driveMinutesBefore: 35 },
        ],
        legs: keys.flatMap((from) =>
          keys.flatMap((to): Array<[string, string, number]> =>
            from === to ? [] : [[from, to, from === keys[2] && to === keys[1] ? 35 : 10]],
          ),
        ),
      },
    },
    vroomReads: 0,
    unverifiedRoadTraces: [],
  };
  // The Day has job 1 at 11:00 for an hour, then job 0 at 12:50 after a 35-minute drive: leave home
  // 10:50, job 1 11:00 to 12:00, set off at 12:15 as the Day says. That road really takes 55, so job 0
  // is reached at 13:10, past the morning's 13:00 and 20 minutes behind the Day with nobody told;
  // 10 + 55 + 10 = 75 minutes driven for two jobs. In booking order, or from a 09:00 start, or setting
  // off at 12:00 as job 1 ends, nobody is late.
  const real: Drive = (from, to) => (placeKey(from) === keys[2] && placeKey(to) === keys[1] ? 55 : 10);
  const scores = score(outcome, { start: '2027-03-01', weeks: 4 }, { planned: null, real });
  expect(scores['lateArrivals@1']).toBe(1);
  expect(scores.lateUnannounced).toBe(1);
  expect(scores['driveMinutesPerJob@1']).toBe(37.5);
});

it('scores the lone top-ups of the live jobs in whole pence, never rounded to the pound', () => {
  // HAO-1908 acceptance 9: a 1,234p and a 567p top-up are £18.01, not £18.
  const readout = (topUpPence: number) => ({ agreed: { topUpPence } }) as unknown as MoneyReadout;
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
    visits: [visit('am', 0, 12_000), visit('pm', 1, 9_000)],
    homes: { Ash: home },
    readouts: { 0: readout(1234), 1: readout(567) },
    itineraries: {},
    vroomReads: 0,
    unverifiedRoadTraces: [],
  };
  const drives = { planned: () => 10, real: () => 10 };
  expect(score(outcome, { start: '2027-03-01', weeks: 4 }, drives).loneTopUpsPounds).toBe(18.01);
});
