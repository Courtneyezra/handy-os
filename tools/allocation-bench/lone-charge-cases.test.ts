/**
 * Intent (HAO-1908 Part pick-a-day-charge, the approved plan; HAO-876's captain answer "charge"): with the
 * packer and `routing.lone_visit_charge` on, a Pick a Day day the priced handyman has no other work on
 * carries a band that lifts his live agreed work pay to the floor. Each case is played through the
 * app's routes and the worker's queue, then read from the paid checkout and `liveAgreedPayOf`.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openBench, type Bench } from './run';
import { Scenario, type ScenarioInput } from './scenario';
import { VARIANTS } from './variants';

const FLOOR_PENCE = 7_500;
const CHARGED = VARIANTS.find((variant) => variant.name === 'full_days_lone_charge')!;
const UNCHARGED = VARIANTS.find((variant) => variant.name === 'full_days')!;

let bench: Bench;
beforeAll(async () => {
  bench = await openBench();
});
afterAll(() => bench.close());

const ash = { name: 'Ash', district: 'NG9', does: ['general_fixing' as const], weekdays: [1] };
const job = {
  arrives: '2027-03-01',
  district: 'NG9',
  lines: [{ category: 'general_fixing' as const, minutes: 60 }],
  takesSoonest: true,
  redrafted: true,
};
const play = (input: Partial<ScenarioInput>, variant = CHARGED) =>
  bench.play(
    Scenario.parse({ name: 'lone-charge', start: '2027-03-01', weeks: 2, handymen: [ash], ...input }),
    1,
    variant,
  );
const workPay = (agreed: { labourPence: number; routeBandPence: number; giftPence: number }) =>
  agreed.labourPence + agreed.routeBandPence + agreed.giftPence;

it('lifts an empty day picked to the floor: labour, band and gift pay it, and the customer paid the stored band', async () => {
  const result = await play({ jobs: [job] });
  expect(result.outcome.problems).toEqual([]);
  expect(result.outcome.booked).toBe(1);
  const { settled, agreed } = result.outcome.readouts[0]!;
  expect(workPay(agreed!)).toBe(FLOOR_PENCE);
  expect(settled!.choice!.lonePence).toBeGreaterThan(0);
  // What the page showed for the chosen day is what the customer paid.
  expect(settled!.choice!.bandPence).toBe(result.outcome.pageBands[0]!.bandPence);
  expect(settled!.routeBandPence).toBe(settled!.choice!.bandPence);
  expect(result.scores.loneChargesPounds).toBe(settled!.choice!.lonePence / 100);
}, 180_000);

it('leaves the floor alone when a reimbursable receipt is filed: the receipt is repaid on top', async () => {
  const result = await play({ jobs: [{ ...job, receipt: { pence: 4_000 } }] });
  expect(result.outcome.problems).toEqual([]);
  const { agreed } = result.outcome.readouts[0]!;
  expect(workPay(agreed!)).toBe(FLOOR_PENCE);
  // The handyman's own pay page: the floor as his agreed pay, and the £40 receipt repaid separately on top.
  expect(result.outcome.jobPays[0]).toEqual({ agreedPayPence: FLOOR_PENCE, materialsPence: 4_000 });
}, 180_000);

it('takes the floor from the paid band alone after a checkout was abandoned on another day', async () => {
  const result = await play({
    handymen: [{ ...ash, weekdays: [1, 2, 3, 4, 5] }],
    jobs: [{ ...job, takesSoonest: false, abandonsEarlier: true }],
  });
  expect(result.outcome.problems).toEqual([]);
  const page = result.outcome.pageBands[0]!;
  expect(page.abandoned, 'a second day was offered and left').toBeDefined();
  expect(page.abandoned!.day).not.toBe(page.day);
  const { settled, agreed } = result.outcome.readouts[0]!;
  // The paid event carries the chosen day's band, not the abandoned day's.
  expect(settled!.choice!.day).toBe(page.day);
  expect(settled!.choice!.bandPence).toBe(page.bandPence);
  expect(settled!.routeBandPence).toBe(page.bandPence);
  expect(workPay(agreed!)).toBe(FLOOR_PENCE);
  // The score counts the paid checkout's own event once, never the abandoned day's band.
  expect(result.scores.loneChargesPounds).toBe(settled!.choice!.lonePence / 100);
}, 180_000);

it('charges nothing with the switch off: the same job is priced at its route band alone', async () => {
  const result = await play({ jobs: [job] }, UNCHARGED);
  const { settled } = result.outcome.readouts[0]!;
  expect(settled!.choice!.lonePence).toBe(0);
  expect(result.scores.loneChargesPounds).toBe(0);
}, 180_000);
