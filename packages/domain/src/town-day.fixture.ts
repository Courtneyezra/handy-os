/**
 * A made-up day at any size, for the town's tests. Seeded, so the same volume always gives the same
 * day. Nothing here is real: the streets are invented and nobody is named. Times inside the day are
 * minutes since midnight; the answers it produces are the shape the town read gives.
 *
 * The day is the round 2 prototype's: each handyman's round of visits, enquiries that arrive and
 * move through the pipeline, quotes gone quiet, jobs booked for another day, and things that need a
 * person. `answersOf` plays it a minute at a time as the read would answer it: the whole town first,
 * then only what changed.
 */
import type { TransitionStage } from './transition';
import type { TownAnswer, TownEventRow, TownHandymanFacts, TownJobFacts } from './town-picture';

/** 5 November 2026 is GMT, so the UK day starts at midnight UTC. */
export const DAY_START = Date.UTC(2026, 10, 5);
export const TODAY = '2026-11-05';
export const DAY_OPENS = 450;
export const DAY_CLOSES = 1110;
export const at = (minute: number): number => DAY_START + minute * 60_000;
const iso = (minute: number): string => new Date(at(minute)).toISOString();

type Phase =
  | 'enquiry'
  | 'scoping'
  | 'quoting'
  | 'matching'
  | 'checking'
  | 'sent'
  | 'viewed'
  | 'bookedlater'
  | 'booked'
  | 'enroute'
  | 'onsite'
  | 'done'
  | 'paid';

interface DayJob {
  id: string;
  kind: 'visit' | 'enquiry' | 'quiet' | 'future';
  code: string;
  street: string;
  phases: [number, Phase][];
  handyman: string | null;
  /** The booked start of a visit. */
  slot: number | null;
  /** A balance that falls due this long after the work, for the visits paid late. */
  overdueAt: number | null;
  /** The desk's speed-to-lead flag, raised between these minutes. */
  waiting: [number, number] | null;
  exception: { kind: string; from: number; to: number } | null;
}

export interface TownDay {
  jobs: DayJob[];
  handymen: TownHandymanFacts[];
}

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const STREETS = [
  'Larkspur Lane',
  'Quarry Hill',
  'Tannery Row',
  'Mill Race',
  'Coppice Close',
  'Foundry Street',
];
const EXCEPTION_KINDS = [
  'unassigned',
  'held',
  'outside_guardrails',
  'complaint',
  'receipt_to_check',
  'refund',
];

export function makeTownDay(
  districts: readonly string[],
  nJobs: number,
  nHandymen: number,
  seed = 7,
): TownDay {
  const R = rng(seed);
  const between = (a: number, b: number) => a + R() * (b - a);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(R() * list.length)]!;
  // Some districts are busier than others.
  const weight = districts.map((_, i) => 0.5 + ((i * 7) % 5) * 0.4);
  const total = weight.reduce((a, b) => a + b, 0);
  const district = (): string => {
    let x = R() * total;
    for (let i = 0; i < districts.length; i++) {
      x -= weight[i]!;
      if (x <= 0) return districts[i]!;
    }
    return districts[districts.length - 1]!;
  };

  const jobs: DayJob[] = [];
  const job = (kind: DayJob['kind'], code: string): DayJob => {
    const j: DayJob = {
      id: `j${jobs.length + 1}`,
      kind,
      code,
      street: pick(STREETS),
      phases: [],
      handyman: null,
      slot: null,
      overdueAt: null,
      waiting: null,
      exception: null,
    };
    jobs.push(j);
    return j;
  };

  const handymen: TownHandymanFacts[] = [];
  for (let i = 0; i < nHandymen; i++)
    handymen.push({ handymanId: `h${i + 1}`, van: i + 1, baseDistrict: district() });

  // Today's site visits: each handyman's round. One in eight starts his first job late.
  const nVisits = Math.max(1, Math.min(Math.round(nHandymen * 3.2), Math.round(nJobs * 0.5)));
  let left = nVisits;
  handymen.forEach((h, i) => {
    const share = Math.max(i < left ? 1 : 0, Math.min(4, Math.round(left / (nHandymen - i))));
    let t = 480 + between(0, 50);
    const late = R() < 0.12;
    for (let k = 0; k < share && left > 0; k++) {
      const travel = between(12, 30);
      const slot = t + travel;
      const depart = k === 0 && late ? slot + between(50, 75) : t;
      const arrive = depart + travel;
      if (arrive > 990) break;
      const j = job('visit', R() < 0.7 ? (h.baseDistrict ?? district()) : district());
      j.handyman = h.handymanId;
      j.slot = slot;
      const done = arrive + between(45, 150);
      const paidLate = R() < 0.1;
      const paid = done + (paidLate ? between(150, 230) : between(5, 40));
      if (paidLate) j.overdueAt = done + 120;
      j.phases.push(
        [DAY_OPENS, 'booked'],
        [depart, 'enroute'],
        [arrive, 'onsite'],
        [done, 'done'],
        [paid, 'paid'],
      );
      t = done + between(5, 20);
      left--;
    }
  });

  // Enquiries that arrive today and move through the pipeline.
  const nEnquiries = Math.max(2, Math.round(nJobs * 0.22));
  for (let i = 0; i < nEnquiries && jobs.length < nJobs; i++) {
    const j = job('enquiry', district());
    let t = between(460, 1050);
    const t0 = t;
    j.phases.push([t, 'enquiry']);
    j.phases.push([(t += between(3, 12)), 'scoping']);
    j.phases.push([(t += between(5, 18)), 'quoting']);
    if (R() < 0.15) j.waiting = [t0 + 5, t];
    if (R() >= 0.3) {
      j.phases.push([(t += between(2, 8)), 'matching']);
      // One in twelve is never taken: the offer runs out and, later, the chain ends with the operator.
      if (R() < 0.08) {
        j.exception = { kind: 'unassigned', from: t + between(45, 70), to: t + between(90, 160) };
        continue;
      }
      j.handyman = pick(handymen).handymanId;
      j.phases.push([(t += between(3, 25)), 'checking']);
    }
    j.phases.push([(t += between(5, 45)), 'sent']);
    if (R() < 0.75) {
      j.phases.push([(t += between(5, 100)), 'viewed']);
      if (R() < 0.6) j.phases.push([(t += between(10, 80)), 'bookedlater']);
    }
  }

  // Quotes sent on earlier days that have gone quiet, and jobs booked for another day.
  const rest = Math.max(0, nJobs - jobs.length);
  const nQuiet = Math.round(rest * 0.45);
  for (let i = 0; i < rest; i++) {
    const j = job(i < nQuiet ? 'quiet' : 'future', district());
    j.phases.push([DAY_OPENS - 2000, i < nQuiet ? 'sent' : 'booked']);
  }

  // What needs a person. Some were already waiting when the day began.
  const want = Math.max(2, Math.round(8 * Math.log10(Math.max(10, nJobs)) - 5));
  let have = jobs.filter((j) => j.exception).length;
  for (let guard = 0, k = 0; have < want && guard < 400; guard++) {
    const j = jobs[Math.floor(R() * jobs.length)]!;
    if (j.exception) continue;
    const kind = EXCEPTION_KINDS[k++ % EXCEPTION_KINDS.length]!;
    if (kind === 'unassigned') continue;
    const from = R() < 0.4 ? DAY_OPENS - between(30, 600) : between(470, 1000);
    j.exception = { kind, from, to: Math.max(from, DAY_OPENS) + between(25, 110) };
    have++;
  }
  return { jobs, handymen };
}

const STAGE: Record<Phase, TransitionStage> = {
  enquiry: 'enquiry',
  scoping: 'scoping',
  quoting: 'quoted',
  matching: 'quoted',
  checking: 'quoted',
  sent: 'quoted',
  viewed: 'quoted',
  bookedlater: 'scheduled',
  booked: 'scheduled',
  enroute: 'in_progress',
  onsite: 'in_progress',
  done: 'done',
  paid: 'done',
};

const EVENT: Record<Phase, string> = {
  enquiry: 'job.created',
  scoping: 'job.stage_changed',
  quoting: 'quote.version_drafted',
  matching: 'offer.made',
  checking: 'assignment.made',
  sent: 'quote.link_created',
  viewed: 'quote.price_locked',
  bookedlater: 'booking.confirmed',
  booked: 'booking.confirmed',
  enroute: 'job.progress_reported',
  onsite: 'job.progress_reported',
  done: 'job.completed',
  paid: 'invoice.paid',
};

/** The offer in front of a handyman runs out this long after it is made, in the made-up day. */
const OFFER_MINUTES = 30;

interface Standing {
  phase: number;
  excepted: boolean;
  waiting: boolean;
}

const standingAt = (j: DayJob, t: number): Standing => {
  let phase = -1;
  for (let n = 0; n < j.phases.length && j.phases[n]![0] <= t; n++) phase = n;
  return {
    phase,
    excepted: !!j.exception && j.exception.from <= t && t < j.exception.to,
    waiting: !!j.waiting && j.waiting[0] <= t && t < j.waiting[1],
  };
};

function factsOf(j: DayJob, s: Standing): TownJobFacts {
  const [since, phase] = j.phases[s.phase]!;
  const before = (p: Phase) => j.phases.findIndex(([, name]) => name === p);
  const reached = (p: Phase) => before(p) >= 0 && before(p) <= s.phase;
  const visit = j.kind === 'visit';
  return {
    jobId: j.id,
    district: j.code,
    street: j.street,
    stage: STAGE[phase],
    progress:
      phase === 'enroute'
        ? 'on_my_way'
        : phase === 'onsite'
          ? 'arrived'
          : reached('done')
            ? 'complete'
            : null,
    handymanId: visit || reached('checking') ? j.handyman : null,
    slot:
      phase === 'bookedlater'
        ? { days: ['2026-11-09'], startsAt: null, bookedAt: iso(since) }
        : visit
          ? { days: [TODAY], startsAt: iso(j.slot!), bookedAt: iso(DAY_OPENS - 3000) }
          : phase === 'booked'
            ? { days: ['2026-11-10'], startsAt: null, bookedAt: iso(since) }
            : null,
    quote: reached('viewed')
      ? 'viewed'
      : reached('sent') || visit || j.kind !== 'enquiry'
        ? 'sent'
        : reached('quoting')
          ? 'drafted'
          : 'none',
    offerExpiresAt: phase === 'matching' ? iso(since + OFFER_MINUTES) : null,
    exceptions: s.excepted
      ? [{ id: `${j.exception!.kind}:${j.id}`, kind: j.exception!.kind, since: iso(j.exception!.from) }]
      : [],
    balanceOverdueAt: j.overdueAt !== null && reached('done') ? iso(j.overdueAt) : null,
    paidAt: phase === 'paid' ? iso(since) : null,
    waitingForPerson: s.waiting,
  };
}

/**
 * The day as the read answers it: the whole town at the first minute, then, minute by minute, the
 * standing of each job that changed and the events that say so.
 */
export function* answersOf(
  day: TownDay,
  from = DAY_OPENS,
  to = DAY_CLOSES,
): Generator<{ minute: number; answer: TownAnswer }> {
  const last = new Map<string, Standing>();
  let seq = 0;
  for (let minute = from; minute <= to; minute++) {
    const jobs: TownJobFacts[] = [];
    const events: TownEventRow[] = [];
    for (const j of day.jobs) {
      const now = standingAt(j, minute);
      if (now.phase < 0) continue;
      const was = last.get(j.id);
      if (was && was.phase === now.phase && was.excepted === now.excepted && was.waiting === now.waiting)
        continue;
      last.set(j.id, now);
      jobs.push(factsOf(j, now));
      const [since, phase] = j.phases[now.phase]!;
      if ((!was || was.phase !== now.phase) && since >= 0)
        events.push({ id: `e${++seq}`, jobId: j.id, type: EVENT[phase], at: iso(since) });
      if (was && was.excepted !== now.excepted)
        events.push({
          id: `e${++seq}`,
          jobId: j.id,
          type: now.excepted ? 'exception.raised' : 'exception.resolved',
          at: iso(minute),
        });
    }
    yield {
      minute,
      answer: { cursor: String(seq), full: minute === from, jobs, gone: [], events, handymen: day.handymen },
    };
  }
}
