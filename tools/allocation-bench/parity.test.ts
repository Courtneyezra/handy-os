/**
 * Intent (HAO-912, the captain's off-path ruling): with `routing.lone_visit_charge` off, first quotes and
 * the handyman's pay are exactly main's. The golden file was played by the bench on main before the
 * lone-visit charge existed; each case replays on this branch under the variants that leave the charge off
 * and must give the same visits, pay, bands and scores. The scores the charge added must read zero.
 *
 * Regenerate only from a checkout without the charge: `PARITY_WRITE=1 pnpm test tools/allocation-bench/parity.test.ts`.
 * The golden was last played on main at 20a772c90: main's newer commits had moved the off-path output of the
 * small-and-large redrafted case, so the earlier golden no longer matched main. Its full_days entry was played
 * again once the day timeline let a job share a half with a paid visit: all three visits go to one handyman,
 * one lone visit instead of three. The other entries were left as played at 20a772c90.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openBench, type Bench } from './run';
import { Scenario } from './scenario';
import { VARIANTS } from './variants';

const GOLDEN = new URL('./parity.golden.json', import.meta.url);
const LEFT_OFF = ['as_built', 'full_days'];
const ADDED = [
  'loneChargesPounds',
  'loneTopUpsPounds',
  'smallJobsQuoted',
  'smallJobsBooked',
  'smallJobBookingRate',
];

const walker = (name: string, does: string[]) => ({
  name,
  district: 'NG9',
  does,
  weekdays: [0, 1, 2, 3, 4, 5, 6],
});
const fixing = (minutes: number) => [{ category: 'general_fixing', minutes }];

/** Small jobs alone on a day, a redraft with route bands, a Let us pick job, and two jobs that share a day. */
const CASES = [
  {
    name: 'small-and-large-redrafted',
    start: '2027-03-01',
    weeks: 2,
    handymen: [walker('Ash', ['general_fixing']), walker('Bea', ['general_fixing'])],
    jobs: [
      { arrives: '2027-03-03', district: 'NG9', lines: fixing(60), takesSoonest: false, redrafted: true },
      { arrives: '2027-03-03', district: 'NG9', lines: fixing(240), takesSoonest: true, redrafted: true },
      { arrives: '2027-03-04', district: 'NG9', lines: fixing(90), takesSoonest: false, redrafted: false },
    ],
  },
  {
    name: 'let-us-pick-small',
    start: '2027-03-01',
    weeks: 2,
    handymen: [walker('Cy', ['general_fixing'])],
    jobs: [
      { arrives: '2027-03-03', district: 'NG9', lines: fixing(150), redrafted: true, books: 'let_us_pick' },
      { arrives: '2027-03-03', district: 'NG9', lines: fixing(60), redrafted: true, books: 'pick_a_day' },
    ],
  },
];

let bench: Bench;
beforeAll(async () => {
  bench = await openBench();
});
afterAll(() => bench.close());

// Two handymen who tie on every rule are ordered by their random ids, so which of
// them takes a visit changes from run to run; the pattern of who works with whom does not.
function relabelled<T extends { visits?: { handyman: string }[]; [key: string]: unknown }>(run: T): T {
  const names = new Map<string, string>();
  const visits = (run.visits ?? []).map((v) => {
    if (!names.has(v.handyman)) names.set(v.handyman, `handyman ${names.size + 1}`);
    return { ...v, handyman: names.get(v.handyman)! };
  });
  return { ...run, visits };
}

async function replay() {
  const out: Record<string, unknown> = {};
  for (const scenario of CASES)
    for (const name of LEFT_OFF) {
      const variant = VARIANTS.find((v) => v.name === name)!;
      const { outcome, scores } = await bench.play(Scenario.parse(scenario), 1, variant);
      out[`${scenario.name}/${name}`] = {
        scores,
        visits: outcome.visits.map((v) => ({
          handyman: v.handyman,
          day: v.day,
          slot: v.slot,
          payPence: v.payPence,
          premiumPence: v.premiumPence,
        })),
        heldForBen: outcome.heldForBen,
        problems: outcome.problems,
      };
    }
  return out;
}

it('plays every case with the charge off exactly as main did', async () => {
  const now = await replay();
  if (process.env.PARITY_WRITE) {
    writeFileSync(GOLDEN, `${JSON.stringify(now, null, 2)}\n`);
    return;
  }
  const golden = JSON.parse(readFileSync(GOLDEN, 'utf8')) as Record<
    string,
    { scores: Record<string, unknown> }
  >;
  expect(Object.keys(now).sort()).toEqual(Object.keys(golden).sort());
  for (const [key, expected] of Object.entries(golden)) {
    const got = now[key] as { scores: Record<string, unknown> };
    const withoutAdded = (scores: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(scores).filter(([name]) => !ADDED.includes(name)));
    expect(relabelled({ ...got, scores: withoutAdded(got.scores) }), key).toEqual(
      relabelled({ ...expected, scores: withoutAdded(expected.scores) }),
    );
    // Main has no lone-visit charge, so its scores are absent here and read as zero; Part 2 adds them.
    for (const name of ['loneChargesPounds', 'loneTopUpsPounds'])
      expect(got.scores[name] ?? 0, `${key} ${name}`).toBe(0);
  }
}, 600_000);
