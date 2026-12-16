/**
 * A scenario is the invented world a month is played in: the handymen, the jobs (listed, or drawn
 * from a weekly mix) and how often things go wrong. Everyone in it is invented.
 *
 * Every random choice is drawn here, before anything is played, from a generator of its own per job
 * and per handyman. So two variants of a comparison meet the same customers on the same days with
 * the same bad luck, and differ only in what the variant changes.
 */
import { JOB_CATEGORIES } from '@handy-os/contracts';
import { z } from 'zod';
import { BENCH_DISTRICTS } from '../bench/postcodes';

const district = z.string().refine((d) => d in BENCH_DISTRICTS, 'not a district the bench can place');
const category = z.enum(JOB_CATEGORIES);
const day = z.iso.date();
const share = z.number().min(0).max(1);

const Handyman = z.strictObject({
  name: z.string().min(1),
  district,
  /** The categories this handyman says yes to. */
  does: z.array(category).min(1),
  /** The standing week, 0 Sunday to 6 Saturday. */
  weekdays: z.array(z.number().int().min(0).max(6)).default([1, 2, 3, 4, 5]),
  daysOff: z.array(day).default([]),
  radiusMiles: z.number().positive().default(10),
  rating: z.number().min(1).max(5).nullable().default(null),
});
export type ScenarioHandyman = z.infer<typeof Handyman>;

const Line = z.strictObject({ category, minutes: z.number().int().positive() });

/** A job written out in full, for a case worked out by hand. */
const ListedJob = z.strictObject({
  arrives: day,
  district,
  lines: z.array(Line).min(1),
  books: z.enum(['pick_a_day', 'let_us_pick']).default('pick_a_day'),
  /** The soonest day in the window, in place of the cheapest. */
  takesSoonest: z.boolean().default(false),
  windowDays: z.number().int().positive().default(14),
  /** Sent a redraft of the quote, not the first draft: see `customers.redraftedShare`. */
  redrafted: z.boolean().default(false),
});

export const Scenario = z.strictObject({
  name: z.string().min(1),
  /** The first day of the month; a Monday keeps its weeks whole. */
  start: day,
  weeks: z.number().int().min(1).max(8),
  handymen: z.array(Handyman).min(1),
  /** Enquiries a week by category and district, rounded; `minutes` is the range on site. */
  mix: z
    .array(
      z.strictObject({
        category,
        district,
        perWeek: z.number().nonnegative(),
        minutes: z.tuple([z.number().int().positive(), z.number().int().positive()]),
      }),
    )
    .default([]),
  jobs: z.array(ListedJob).default([]),
  customers: z
    .strictObject({
      /** Take the soonest day; the rest take the cheapest day in their window. */
      soonestShare: share.default(0),
      letUsPickShare: share.default(0),
      windowDays: z.number().int().positive().default(14),
      /**
       * Sent a redraft, as when the first draft's questions waited for her answers. Only a redraft is
       * priced for a handyman, so only its Pick a day days carry route bands: a first draft matches
       * nobody, since a job names no trade before it has a quote.
       */
      redraftedShare: share.default(0),
    })
    .prefault({}),
  /** The chance, per booked job unless said otherwise, of each thing that goes wrong. */
  events: z
    .strictObject({
      customerMoves: share.default(0),
      lateHandBack: share.default(0),
      runningLate: share.default(0),
      /** Per handyman per working day. */
      sickDay: share.default(0),
      /** A job's real time is its estimate times a factor drawn from this range. */
      overrun: z.tuple([z.number().positive(), z.number().positive()]).default([1, 1]),
      /** That a handyman taps a job they see up for grabs. */
      feedTap: share.default(0.6),
    })
    .prefault({}),
});
export type Scenario = z.infer<typeof Scenario>;
export type ScenarioInput = z.input<typeof Scenario>;

/** A seeded generator (mulberry32 over an FNV hash of its names), so a draw has a fixed address. */
export function draws(...address: Array<string | number>): () => number {
  let state = 2166136261;
  for (const char of address.join('/')) state = Math.imul(state ^ char.charCodeAt(0), 16777619);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const addDays = (from: string, days: number): string =>
  new Date(Date.parse(`${from}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export const weekdayOf = (on: string): number => new Date(`${on}T12:00:00Z`).getUTCDay();

export interface PlayedJob {
  index: number;
  arrives: string;
  district: string;
  latitude: number;
  longitude: number;
  postcode: string;
  lines: Array<z.infer<typeof Line>>;
  books: 'pick_a_day' | 'let_us_pick';
  takesSoonest: boolean;
  windowDays: number;
  redrafted: boolean;
  moves: boolean;
  handsBackLate: boolean;
  runsLate: boolean;
  overrun: number;
}

export interface Month {
  scenario: Scenario;
  seed: number;
  jobs: PlayedJob[];
  /** Days each handyman, by name, is taken ill. */
  sick: Map<string, Set<string>>;
}

export function drawMonth(scenario: Scenario, seed: number): Month {
  type Base = Omit<
    PlayedJob,
    | 'index'
    | 'latitude'
    | 'longitude'
    | 'postcode'
    | 'redrafted'
    | 'moves'
    | 'handsBackLate'
    | 'runsLate'
    | 'overrun'
  > & { redrafted?: boolean };
  const base: Base[] = scenario.jobs.map((job) => ({ ...job }));
  scenario.mix.forEach((row, r) => {
    for (let week = 0; week < scenario.weeks; week += 1) {
      const next = draws(scenario.name, seed, 'mix', r, week);
      const count = Math.floor(row.perWeek) + (next() < row.perWeek % 1 ? 1 : 0);
      for (let n = 0; n < count; n += 1) {
        const [low, high] = row.minutes;
        base.push({
          arrives: addDays(scenario.start, week * 7 + Math.floor(next() * 7)),
          district: row.district,
          // Quarter hours, as an estimate is.
          lines: [{ category: row.category, minutes: Math.round((low + next() * (high - low)) / 15) * 15 }],
          books: next() < scenario.customers.letUsPickShare ? 'let_us_pick' : 'pick_a_day',
          takesSoonest: next() < scenario.customers.soonestShare,
          windowDays: scenario.customers.windowDays,
        });
      }
    }
  });
  base.sort((a, b) => a.arrives.localeCompare(b.arrives));
  const jobs = base.map((job, index): PlayedJob => {
    const next = draws(scenario.name, seed, 'job', index);
    const centre = BENCH_DISTRICTS[job.district]!;
    // A listed job sits at its district's centre, so a drive can be worked out by hand.
    const spread = scenario.jobs.length ? 0 : 0.012;
    const [low, high] = scenario.events.overrun;
    return {
      ...job,
      index,
      latitude: centre.latitude + (next() - 0.5) * spread,
      longitude: centre.longitude + (next() - 0.5) * spread,
      postcode: `${job.district} 9ZZ`,
      moves: next() < scenario.events.customerMoves,
      handsBackLate: next() < scenario.events.lateHandBack,
      runsLate: next() < scenario.events.runningLate,
      overrun: low + next() * (high - low),
      // A generator of its own, so a month drawn before this trait existed is drawn the same.
      redrafted:
        job.redrafted ?? draws(scenario.name, seed, 'redrafted', index)() < scenario.customers.redraftedShare,
    };
  });
  const sick = new Map(
    scenario.handymen.map((handyman) => {
      const next = draws(scenario.name, seed, 'sick', handyman.name);
      const days = new Set<string>();
      for (let d = 0; d < scenario.weeks * 7; d += 1) {
        const on = addDays(scenario.start, d);
        if (handyman.weekdays.includes(weekdayOf(on)) && next() < scenario.events.sickDay) days.add(on);
      }
      return [handyman.name, days];
    }),
  );
  return { scenario, seed, jobs, sick };
}
