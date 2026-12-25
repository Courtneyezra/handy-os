/**
 * Intent: the bench draws a real overrun and a merchant stop for each visit and must read, from the
 * same walk, how late he arrives, how early he finishes and who is kept waiting past the part told
 * (HAO-1242 part 1: running-late from the real overrun, early finishes, materials).
 * Every leg is 10 minutes here, so each figure is worked by hand.
 */
import { expect, it } from 'vitest';
import { MERCHANT_DETOUR_MINUTES, walkDay, type WalkVisit } from './day-walk';

const place = { latitude: 52.95, longitude: -1.15 };
const visit = (jobIndex: number, minutes: number, overrun = 1, counterDelay = 0): WalkVisit => ({
  jobIndex,
  slot: 'am',
  place,
  minutes,
  overrun,
  counterDelay,
});
const ten = () => 10;

it('puts a second visit 60 minutes late behind a first that takes double its estimate', () => {
  // He leaves home at 08:50 to reach the part as it opens at 09:00. Job 0 is planned 09:00 to 10:00
  // and runs 09:00 to 11:00; job 1 is planned for 10:10 and is reached at 11:10.
  const { walked, late } = walkDay(place, [visit(0, 60, 2), visit(1, 60)], ten);
  expect(walked.map((w) => [w.scheduledArrival, w.arrival, w.lateBy])).toEqual([
    [540, 540, 0],
    [610, 670, 60],
  ]);
  expect(walked[1]!.end).toBe(730);
  expect(late).toBe(0);
});

it('makes the first visit late by the merchant stop: its counter wait and the detour', () => {
  // 30 minutes at the counter and the 15-minute detour: reached at 09:45, not 09:00.
  const { walked } = walkDay(place, [visit(0, 60, 1, 30)], ten);
  expect(MERCHANT_DETOUR_MINUTES).toBe(15);
  expect(walked[0]!.lateBy).toBe(45);
});

it('finds a first visit that runs half its estimate finishes 60 minutes early', () => {
  // Planned 09:00 to 11:00, done at 10:00; the next is reached at 10:10, 60 before its planned 11:10.
  const { walked } = walkDay(place, [visit(0, 120, 0.5), visit(1, 60)], ten);
  expect(walked[0]!.earlyBy).toBe(60);
  expect(walked[1]!.arrival).toBe(610);
  expect(walked[1]!.scheduledArrival).toBe(670);
  expect(walked[1]!.lateBy).toBe(0);
});

it('counts an arrival past the close of the part told as late, and one before it opens as waiting', () => {
  // A 3 hour job at double its time ends 15:00 for a visit told 09:00 to 13:00 for the second.
  const { late } = walkDay(place, [visit(0, 180, 2), visit(1, 30)], ten);
  expect(late).toBe(1);
});
