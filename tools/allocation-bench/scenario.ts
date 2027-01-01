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
  /** Days he is taken ill, in place of those drawn from `events.sickDay`. */
  illOn: z.array(day).default([]),
  /** Illness reported on the day, rather than the evening before. */
  illTodayOn: z.array(day).default([]),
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
  /** The customer asks for today, or for Priority's soonest day, at this time (UK) on the day it arrives. */
  ask: z.enum(['normal', 'today', 'priority']).default('normal'),
  askedAt: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .default('09:00'),
  /** The work needs a stop at a merchant's counter first, which keeps him this many minutes. */
  counterDelay: z.number().int().min(0).default(0),
  /** Fixed in place of the drawn factor and chances, so a case can be worked out by hand. */
  overrun: z.number().positive().optional(),
  moves: z.boolean().optional(),
  handsBackLate: z.boolean().optional(),
  runsLate: z.boolean().optional(),
  /** When a handyman who finishes early offers this customer his free time: yes, no or no answer. */
  earlyReply: z.enum(['yes', 'no', 'silence']).default('silence'),
  /** Holds a new day for a move and never confirms it. */
  lapsesReschedule: z.boolean().default(false),
  /** Ben cancels it after it is booked and before the work starts. */
  benCancels: z.boolean().default(false),
  /** Ben asks the customer to move to another day. */
  benMoves: z.boolean().optional(),
  benMoveTo: z.enum(['day', 'handyman']).optional(),
  /** Customer wrote shortly before a same-day illness. */
  sickRecentMessage: z.boolean().optional(),
  foundWork: z.object({ minutes: z.number().int().positive(), answer: z.enum(['yes', 'no']) }).optional(),
  /** Opens a checkout on the dearest other day and leaves it unpaid, before paying the day she chose. */
  abandonsEarlier: z.boolean().default(false),
  /** The handyman files a reimbursable receipt on the job's first quote line once it is booked. */
  receipt: z.object({ pence: z.number().int().positive() }).optional(),
  /** The desk places a lead on the job before the customer pays, with the first handyman in the scenario. */
  deskLeadFirst: z.boolean().default(false),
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
      sickToday: share.default(0),
      sickRecentMessageShare: share.default(0),
      /** A job's real time is its estimate times a factor drawn from this range. */
      overrun: z.tuple([z.number().positive(), z.number().positive()]).default([1, 1]),
      /** That a handyman taps a job they see up for grabs. */
      feedTap: share.default(0.6),
      /** Of the jobs in `mix`: asked for today (at a time drawn in the working day), or at Priority's price. */
      todayShare: share.default(0),
      priorityShare: share.default(0),
      /** Of the jobs in `mix`: those that need a merchant's counter first, and the minutes it keeps him. */
      materialsShare: share.default(0),
      counterDelay: z.tuple([z.number().int().min(0), z.number().int().min(0)]).default([10, 40]),
      /**
       * A visit that ends this many minutes before its estimate frees time he could offer a waiting
       * customer. Today's rules do not notice it: the handyman offers it himself, on this share of days.
       */
      earlyFinishMinutes: z.number().int().positive().default(45),
      handymanAsksShare: share.default(0.5),
      /** Of the customers asked: the rest do not answer. */
      earlyYesShare: share.default(0.4),
      earlyNoShare: share.default(0.3),
      /** Of the customers who move: that the new day they hold is never confirmed. */
      rescheduleLapsesShare: share.default(0),
      benCancelsShare: share.default(0),
      benMovesShare: share.default(0),
      foundWorkShare: share.default(0),
      foundWorkMinutes: z
        .tuple([z.number().int().positive(), z.number().int().positive()])
        .default([30, 120]),
      foundWorkYesShare: share.default(0.7),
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
  ask: 'normal' | 'today' | 'priority';
  /** The time asked, in minutes from midnight (UK). */
  askedAtMinute: number;
  counterDelay: number;
  earlyReply: 'yes' | 'no' | 'silence';
  lapsesReschedule: boolean;
  benCancels: boolean;
  benMoves: boolean;
  benMoveTo: 'day' | 'handyman';
  sickRecentMessage: boolean;
  foundWork: { minutes: number; answer: 'yes' | 'no' } | null;
  abandonsEarlier: boolean;
  receipt: { pence: number } | null;
  deskLeadFirst: boolean;
}

export interface Month {
  scenario: Scenario;
  seed: number;
  jobs: PlayedJob[];
  /** Days each handyman, by name, is taken ill. */
  sick: Map<string, Set<string>>;
  sickToday: Map<string, Set<string>>;
}

/** What a mix job is asked for and needs, drawn from an address of its own so older traits stay put. */
function drawnTraits(scenario: Scenario, seed: number, address: string) {
  const { events } = scenario;
  const next = draws(scenario.name, seed, 'traits', address);
  const roll = next();
  const ask: PlayedJob['ask'] =
    roll < events.todayShare
      ? 'today'
      : roll < events.todayShare + events.priorityShare
        ? 'priority'
        : 'normal';
  // Quarter hours between 07:00 and 16:30, in the hours people ask for the same day.
  const asked = 7 * 60 + Math.floor(next() * 38) * 15;
  const [low, high] = events.counterDelay;
  return {
    ask,
    askedAt: `${String(Math.floor(asked / 60)).padStart(2, '0')}:${String(asked % 60).padStart(2, '0')}`,
    counterDelay: next() < events.materialsShare ? Math.round(low + next() * (high - low)) : 0,
  };
}

/** Traits of the customers, each from its own address, so adding one never moves another's draw. */
function drawnLater(scenario: Scenario, seed: number, index: number, events: Scenario['events']) {
  const reply = draws(scenario.name, seed, 'earlyReply', index)();
  return {
    earlyReply: (reply < events.earlyYesShare
      ? 'yes'
      : reply < events.earlyYesShare + events.earlyNoShare
        ? 'no'
        : 'silence') as PlayedJob['earlyReply'],
    lapsesReschedule: draws(scenario.name, seed, 'lapses', index)() < events.rescheduleLapsesShare,
    benCancels: draws(scenario.name, seed, 'benCancels', index)() < events.benCancelsShare,
    benMoves: draws(scenario.name, seed, 'benMoves', index)() < events.benMovesShare,
    sickRecentMessage:
      draws(scenario.name, seed, 'sickRecentMessage', index)() < events.sickRecentMessageShare,
    benMoveTo: (draws(scenario.name, seed, 'benMoveTo', index)() < 0.5 ? 'day' : 'handyman') as
      'day' | 'handyman',
    foundWork:
      draws(scenario.name, seed, 'foundWork', index)() < events.foundWorkShare
        ? {
            minutes: Math.max(
              15,
              Math.round(
                (events.foundWorkMinutes[0] +
                  draws(scenario.name, seed, 'foundMinutes', index)() *
                    (events.foundWorkMinutes[1] - events.foundWorkMinutes[0])) /
                  15,
              ) * 15,
            ),
            answer: (draws(scenario.name, seed, 'foundAnswer', index)() < events.foundWorkYesShare
              ? 'yes'
              : 'no') as 'yes' | 'no',
          }
        : null,
  };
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
    | 'askedAtMinute'
    | 'earlyReply'
    | 'lapsesReschedule'
    | 'benCancels'
    | 'benMoves'
    | 'benMoveTo'
    | 'sickRecentMessage'
    | 'foundWork'
    | 'abandonsEarlier'
    | 'receipt'
    | 'deskLeadFirst'
  > & {
    abandonsEarlier?: boolean;
    receipt?: PlayedJob['receipt'];
    deskLeadFirst?: boolean;
    redrafted?: boolean;
    askedAt?: string;
    overrun?: number;
    moves?: boolean;
    handsBackLate?: boolean;
    runsLate?: boolean;
    earlyReply?: PlayedJob['earlyReply'];
    lapsesReschedule?: boolean;
    benCancels?: boolean;
    benMoves?: boolean;
    benMoveTo?: PlayedJob['benMoveTo'];
    sickRecentMessage?: boolean;
    foundWork?: PlayedJob['foundWork'];
  };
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
          ...drawnTraits(scenario, seed, `mix/${r}/${week}/${n}`),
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
      askedAtMinute: Number(job.askedAt!.slice(0, 2)) * 60 + Number(job.askedAt!.slice(3)),
      index,
      latitude: centre.latitude + (next() - 0.5) * spread,
      longitude: centre.longitude + (next() - 0.5) * spread,
      postcode: `${job.district} 9ZZ`,
      ...(({ moves, handsBackLate, runsLate, overrun }) => ({
        moves: job.moves ?? moves,
        handsBackLate: job.handsBackLate ?? handsBackLate,
        runsLate: job.runsLate ?? runsLate,
        overrun: job.overrun ?? overrun,
      }))({
        moves: next() < scenario.events.customerMoves,
        handsBackLate: next() < scenario.events.lateHandBack,
        runsLate: next() < scenario.events.runningLate,
        overrun: low + next() * (high - low),
      }),
      ...(({
        earlyReply,
        lapsesReschedule,
        benCancels,
        benMoves,
        benMoveTo,
        sickRecentMessage,
        foundWork,
      }) => ({
        earlyReply: job.earlyReply ?? earlyReply,
        lapsesReschedule: job.lapsesReschedule ?? lapsesReschedule,
        benCancels: job.benCancels ?? benCancels,
        benMoves: job.benMoves ?? benMoves,
        benMoveTo: job.benMoveTo ?? benMoveTo,
        sickRecentMessage: job.sickRecentMessage ?? sickRecentMessage,
        foundWork: job.foundWork ?? foundWork,
      }))(drawnLater(scenario, seed, index, scenario.events)),
      // A generator of its own, so a month drawn before this trait existed is drawn the same.
      redrafted:
        job.redrafted ?? draws(scenario.name, seed, 'redrafted', index)() < scenario.customers.redraftedShare,
      abandonsEarlier: job.abandonsEarlier ?? false,
      receipt: job.receipt ?? null,
      deskLeadFirst: job.deskLeadFirst ?? false,
    };
  });
  const sick = new Map(
    scenario.handymen.map((handyman) => {
      const next = draws(scenario.name, seed, 'sick', handyman.name);
      const days = new Set<string>(handyman.illOn);
      for (let d = 0; d < scenario.weeks * 7; d += 1) {
        const on = addDays(scenario.start, d);
        if (handyman.weekdays.includes(weekdayOf(on)) && next() < scenario.events.sickDay) days.add(on);
      }
      return [handyman.name, days];
    }),
  );
  const sickToday = new Map(
    scenario.handymen.map((handyman) => {
      const days = new Set(handyman.illTodayOn);
      for (let d = 0; d < scenario.weeks * 7; d += 1) {
        const on = addDays(scenario.start, d);
        if (
          handyman.weekdays.includes(weekdayOf(on)) &&
          draws(scenario.name, seed, 'sickToday', handyman.name, on)() < scenario.events.sickToday
        )
          days.add(on);
      }
      return [handyman.name, days];
    }),
  );
  return { scenario, seed, jobs, sick, sickToday };
}
