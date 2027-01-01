/**
 * Intent (HAO-1908 Part 1, the approved plan): each played job's money is read from what the customer
 * settled and its live agreed pay, never from the quote's guide pay or a released lead's row. Each case
 * is played through the app's routes and the worker's queue, then read after the queue drains.
 */
import { DEFAULT_PAY_TIERS, roundToWholePounds } from '@handy-os/domain';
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
const bea = { ...ash, name: 'Bea' };
const job = {
  arrives: '2027-03-01',
  district: 'NG9',
  lines: [{ category: 'general_fixing' as const, minutes: 60 }],
  takesSoonest: true,
};
const play = (input: Partial<ScenarioInput>) =>
  bench.play(
    Scenario.parse({
      name: 'money-cases',
      start: '2027-03-01',
      weeks: 2,
      handymen: [{ ...ash, does: [...ash.does] }],
      ...input,
    }),
    1,
    BASELINE,
  );

/**
 * His labour on a general-fixing job, as the tier rule works it out: his share of the labour the customer
 * is charged (with no line's floor reached on one hour), or the visit minimum, to the whole pound.
 */
const general = DEFAULT_PAY_TIERS.tiers.general;
const labourOf = (chargedPence: number) =>
  roundToWholePounds(Math.max((chargedPence * general.shareBps) / 10_000, general.visitMinimumPence));

it('reads a job moved to another handyman as the live lead’s pay, with the visit and its readout agreeing', async () => {
  const plain = await play({ jobs: [job] });
  const moved = await play({
    handymen: [
      { ...ash, does: [...ash.does] },
      { ...bea, does: [...bea.does] },
    ],
    events: { feedTap: 1 },
    jobs: [{ ...job, benMoves: true, benMoveTo: 'handyman' }],
  });
  expect(moved.outcome.problems).toEqual([]);
  expect(moved.scores.benMoves).toBe(1);
  const [visit] = moved.outcome.visits;
  const money = moved.outcome.readouts[0]!;
  expect(moved.outcome.visits).toHaveLength(1);
  expect(visit?.payPence).toBe(money.agreed?.totalPence);
  expect(visit?.premiumPence).toBe(money.agreed?.routeBandPence);
  expect(money.agreed?.labourPence).toBe(plain.outcome.readouts[0]?.agreed?.labourPence);
}, 180_000);

it('reads live agreed labour without a reimbursable receipt on the line', async () => {
  const plain = await play({ jobs: [job] });
  const receipt = await play({ jobs: [{ ...job, receipt: { pence: 4_000 } }] });
  expect(plain.outcome.problems).toEqual([]);
  expect(receipt.outcome.problems).toEqual([]);
  const settled = receipt.outcome.readouts[0]!.settled!;
  const labour = receipt.outcome.readouts[0]!.agreed!.labourPence;
  expect(labour).toBe(labourOf(settled.labourPence));
  expect(labour).toBe(plain.outcome.readouts[0]!.agreed!.labourPence);
  expect(receipt.outcome.visits[0]?.payPence).toBe(receipt.outcome.readouts[0]!.agreed!.totalPence);
}, 180_000);

it('shows only the paid checkout’s route band after a checkout was abandoned on another day', async () => {
  const result = await play({ jobs: [{ ...job, takesSoonest: false, abandonsEarlier: true }] });
  expect(result.outcome.problems).toEqual([]);
  const money = result.outcome.readouts[0]!;
  expect(result.outcome.booked).toBe(1);
  expect(money.settled?.routeBandPence).toBe(money.agreed?.routeBandPence);
  expect(result.outcome.visits[0]?.premiumPence).toBe(money.agreed?.routeBandPence);
}, 180_000);

it('books a Let us pick job paid with no day once a handyman takes it from the Feed, with one live agreed pay row', async () => {
  const result = await play({ events: { feedTap: 1 }, jobs: [{ ...job, books: 'let_us_pick' }] });
  expect(result.outcome.problems).toEqual([]);
  expect(result.outcome.booked).toBe(1);
  expect(result.outcome.visits).toHaveLength(1);
  const money = result.outcome.readouts[0]!;
  expect(money.settled).not.toBeNull();
  expect(money.agreed?.handymanPartyId).toBeTruthy();
  expect(result.outcome.visits[0]?.payPence).toBe(money.agreed?.totalPence);
}, 180_000);

it('pays the lead the desk placed before payment, with one live agreed pay row', async () => {
  const result = await play({ jobs: [{ ...job, deskLeadFirst: true }] });
  expect(result.outcome.problems).toEqual([]);
  expect(result.outcome.booked).toBe(1);
  expect(result.outcome.visits).toHaveLength(1);
  expect(result.outcome.visits[0]?.handyman).toBe(ash.name);
  expect(result.outcome.readouts[0]?.agreed?.totalPence).toBe(result.outcome.visits[0]?.payPence);
}, 180_000);
