/**
 * The town's picture reducer (Handy Street, phase 1). Pure: answers in, per-job state and the house
 * rank out.
 *
 * The desk's town read (`GET /v1/desk/town`) answers with each active job's standing and the events
 * recorded since a cursor. `foldTown` folds an answer into the state the screen keeps: a whole
 * answer replaces it, an answer from a cursor changes only the jobs its events touched. `pictureAt`
 * reads that state at a moment and says, for each job, what stage the picture shows, whether it
 * needs a person or is at risk, and its rank: whether it has earned a house, and how pressing it is.
 *
 * Who gets a house, most pressing first:
 *   0  has an open exception (needs a person)
 *   1  is at risk
 *   2  a handyman is on site
 *   3  a van is on the way to it
 *   4  an enquiry in flight today: conversation, scoping, quote being drafted, finding or with a handyman
 *   5  something else live today: quote sent, viewed or accepted today, booked today, a visit due today
 *   6  finished or paid today
 * Everything else has no house (`rank` is null): a quote quiet for days, a job booked for another
 * day. Those are found through the desk's lists.
 *
 * At risk is never a number made up here. Each test is a limit the business already keeps, carried
 * on the job's standing as the moment it passes: an offer's own expiry
 * (`matching.offer_timeout_minutes`), the booked start of a visit, the balance's due date, and the
 * desk's speed-to-lead flag (`call.speed_to_lead_minutes`).
 */
import type { TransitionStage } from './transition';

/** What the picture shows a job as. */
export const TOWN_STAGES = [
  'enquiry',
  'scoping',
  'quoting',
  'matching',
  'checking',
  'sent',
  'viewed',
  'accepted',
  'booked_later',
  'booked',
  'en_route',
  'on_site',
  'finished',
  'paid',
] as const;
export type TownStage = (typeof TOWN_STAGES)[number];

/** An open exception on a job: its queue key, its kind, and when it was raised. */
export interface TownException {
  id: string;
  kind: string;
  since: string;
}

/** A job's standing: what the rows say about it now. Ids, state words and times; never a person's words. */
export interface TownJobFacts {
  jobId: string;
  /** The postcode district the work is in; null while the enquiry has not said where. */
  district: string | null;
  /** The street's name alone, with no number; null when there is none on file. */
  street: string | null;
  stage: TransitionStage;
  /** The handyman's last tap. */
  progress: 'on_my_way' | 'arrived' | 'complete' | null;
  /** Who holds the job; null while nobody does. */
  handymanId: string | null;
  /** Its place in the diary once booked: the UK days it takes, and when the first one starts. */
  slot: { days: readonly string[]; startsAt: string | null; bookedAt: string | null } | null;
  /** How far the quote has got: none yet, drafted, sent to the customer, opened by them. */
  quote: 'none' | 'drafted' | 'sent' | 'viewed';
  /** When the offer in front of a handyman runs out; null when no offer is open. */
  offerExpiresAt: string | null;
  /** The open exceptions on the job, most urgent first. */
  exceptions: readonly TownException[];
  /** The moment an unpaid balance becomes overdue; null when no balance is owed. */
  balanceOverdueAt: string | null;
  /** When the balance was paid; null until it is. */
  paidAt: string | null;
  /** The desk's speed-to-lead flag: the enquiry has waited for a person past the business's limit. */
  waitingForPerson: boolean;
}

/** The least the reducer reads of an event. The read's rows carry more; they pass through untouched. */
export interface TownEventRow {
  id: string;
  jobId: string;
  type: string;
  at: string;
}

/** A handyman as the town knows him: a van number and the district he is based in. Never a name. */
export interface TownHandymanFacts {
  handymanId: string;
  van: number;
  baseDistrict: string | null;
}

/** One answer of the town read, as the reducer takes it. */
export interface TownAnswer<E extends TownEventRow = TownEventRow> {
  /** Where the event record had got to when this was answered. */
  cursor: string;
  /** True when this is the whole town; false when it is only what changed after a cursor. */
  full: boolean;
  jobs: readonly TownJobFacts[];
  /** Jobs the events touched that are no longer on the board (closed, cancelled). */
  gone: readonly string[];
  events: readonly E[];
  handymen: readonly TownHandymanFacts[];
}

export interface TownState<E extends TownEventRow = TownEventRow> {
  cursor: string | null;
  jobs: ReadonlyMap<string, TownJobFacts>;
  /** Today's events by job, oldest first. */
  events: ReadonlyMap<string, readonly E[]>;
  handymen: readonly TownHandymanFacts[];
}

export const emptyTown = <E extends TownEventRow = TownEventRow>(): TownState<E> => ({
  cursor: null,
  jobs: new Map(),
  events: new Map(),
  handymen: [],
});

/** How many of a job's events the state keeps: the card shows the last few, the rest are on the job page. */
export const TOWN_EVENTS_KEPT_PER_JOB = 40;

/**
 * Fold one answer into the state. A whole answer replaces the jobs and the events; an answer from a
 * cursor sets the jobs it names, drops the ones it says have gone, and adds its events, each once.
 */
export function foldTown<E extends TownEventRow>(state: TownState<E>, answer: TownAnswer<E>): TownState<E> {
  const jobs = answer.full ? new Map<string, TownJobFacts>() : new Map(state.jobs);
  for (const job of answer.jobs) jobs.set(job.jobId, job);
  for (const jobId of answer.gone) jobs.delete(jobId);

  const events = new Map<string, readonly E[]>();
  if (!answer.full) for (const [jobId, list] of state.events) if (jobs.has(jobId)) events.set(jobId, list);
  const added = new Map<string, E[]>();
  for (const event of answer.events) {
    if (!jobs.has(event.jobId)) continue;
    const list = added.get(event.jobId);
    if (list) list.push(event);
    else added.set(event.jobId, [event]);
  }
  for (const [jobId, fresh] of added) {
    const kept = events.get(jobId) ?? [];
    const seen = new Set(kept.map((event) => event.id));
    const merged = [...kept];
    for (const event of fresh) {
      if (seen.has(event.id)) continue;
      seen.add(event.id);
      merged.push(event);
    }
    events.set(jobId, merged.slice(-TOWN_EVENTS_KEPT_PER_JOB));
  }
  return { cursor: answer.cursor, jobs, events, handymen: answer.handymen };
}

/** The moment the picture is read at. `today` is the UK date; `dayStart` is its midnight. */
export interface TownClock {
  now: number;
  today: string;
  dayStart: number;
}

export const TOWN_RISK_KINDS = ['unassigned', 'late', 'waiting', 'unpaid'] as const;
export type TownRiskKind = (typeof TOWN_RISK_KINDS)[number];

export interface TownRisk {
  kind: TownRiskKind;
  /** When it became at risk, where the limit is a moment; null for the desk's own flag. */
  since: number | null;
}

/** One job in the picture. `rank` is null when it has not earned a house. */
export interface TownHouse {
  jobId: string;
  district: string | null;
  street: string | null;
  stage: TownStage;
  handymanId: string | null;
  /** The most urgent open exception; null when nothing needs a person. */
  needs: TownException | null;
  risk: TownRisk | null;
  rank: number | null;
  /** When its current standing began: the exception's raising, else its last event today. */
  since: number;
}

/** A job booked for another day stays on the board this long after it is booked, then leaves. */
export const TOWN_BOOKED_LINGER_MS = 30 * 60_000;
/** A paid job stays this long after it was paid, or finished if that was later, then counts in done today. */
export const TOWN_PAID_LINGER_MS = 25 * 60_000;

const ms = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const at = Date.parse(iso);
  return Number.isFinite(at) ? at : null;
};

/** The stage the picture shows; null for a job that is over without having been done. */
export function townStageOf(facts: TownJobFacts, today: string): TownStage | null {
  switch (facts.stage) {
    case 'cancelled':
    case 'not_serviceable':
      return null;
    case 'closed':
      return 'paid';
    case 'done':
      return facts.paidAt ? 'paid' : 'finished';
    case 'verifying':
      return 'finished';
    case 'scheduled':
    case 'in_progress':
      if (facts.progress === 'arrived') return 'on_site';
      if (facts.progress === 'on_my_way') return 'en_route';
      if (facts.progress === 'complete') return 'finished';
      return facts.slot?.days.includes(today) ? 'booked' : 'booked_later';
    case 'accepted':
      return 'accepted';
    default:
      if (facts.quote === 'viewed') return 'viewed';
      if (facts.quote === 'sent') return 'sent';
      if (facts.offerExpiresAt) return 'matching';
      if (facts.quote === 'drafted') return facts.handymanId ? 'checking' : 'quoting';
      return facts.stage === 'enquiry' ? 'enquiry' : facts.stage === 'quoted' ? 'quoting' : 'scoping';
  }
}

const IN_FLIGHT: readonly TownStage[] = ['enquiry', 'scoping', 'quoting', 'matching', 'checking'];
const WITH_CUSTOMER: readonly TownStage[] = ['sent', 'viewed', 'accepted'];

/** Whether a handyman is out on a job now: on his way to one, or on site. */
const outOnAJob = (facts: TownJobFacts): boolean =>
  (facts.stage === 'scheduled' || facts.stage === 'in_progress') &&
  (facts.progress === 'on_my_way' || facts.progress === 'arrived');

function riskOf(
  facts: TownJobFacts,
  stage: TownStage,
  clock: TownClock,
  busy: ReadonlySet<string>,
): TownRisk | null {
  // The offer in front of a handyman has run out of its own time and nobody holds the job.
  const offerEnds = ms(facts.offerExpiresAt);
  if (!facts.handymanId && offerEnds !== null && clock.now > offerEnds)
    return { kind: 'unassigned', since: offerEnds };
  // Today's visit has reached its booked start and he has not set off, and is not out on another job.
  const starts = ms(facts.slot?.startsAt);
  if (
    stage === 'booked' &&
    starts !== null &&
    starts >= clock.dayStart &&
    clock.now > starts &&
    !(facts.handymanId && busy.has(facts.handymanId))
  )
    return { kind: 'late', since: starts };
  if (facts.waitingForPerson && IN_FLIGHT.includes(stage)) return { kind: 'waiting', since: null };
  const overdue = ms(facts.balanceOverdueAt);
  if (!facts.paidAt && overdue !== null && clock.now >= overdue) return { kind: 'unpaid', since: overdue };
  return null;
}

/** Every job with a picture, read at a moment. A job that is over without being done is left out. */
export function pictureAt<E extends TownEventRow>(state: TownState<E>, clock: TownClock): TownHouse[] {
  const busy = new Set<string>();
  for (const facts of state.jobs.values())
    if (facts.handymanId && outOnAJob(facts)) busy.add(facts.handymanId);

  const houses: TownHouse[] = [];
  for (const facts of state.jobs.values()) {
    const stage = townStageOf(facts, clock.today);
    if (!stage) continue;
    let lastToday: number | null = null;
    for (const event of state.events.get(facts.jobId) ?? []) {
      const at = ms(event.at);
      if (at !== null && at >= clock.dayStart && (lastToday === null || at > lastToday)) lastToday = at;
    }
    const touchedToday = lastToday !== null;
    const needs = facts.exceptions[0] ?? null;
    const risk = needs ? null : riskOf(facts, stage, clock, busy);

    let rank: number | null = null;
    if (needs) rank = 0;
    else if (risk) rank = 1;
    else if (stage === 'on_site') rank = 2;
    else if (stage === 'en_route') rank = 3;
    else if (IN_FLIGHT.includes(stage) && touchedToday) rank = 4;
    else if (WITH_CUSTOMER.includes(stage) && touchedToday) rank = 5;
    else if (stage === 'booked') rank = 5;
    else if (stage === 'booked_later') {
      const booked = ms(facts.slot?.bookedAt);
      if (booked !== null && booked >= clock.dayStart && clock.now - booked < TOWN_BOOKED_LINGER_MS) rank = 5;
    } else if (stage === 'finished' && touchedToday) rank = 6;
    else if (stage === 'paid') {
      // From the later of the payment and the job's last event today: a job paid in full when it was
      // booked still shows as finished for a while after the work is done.
      const settled = Math.max(ms(facts.paidAt) ?? 0, lastToday ?? 0);
      if (settled >= clock.dayStart && clock.now - settled < TOWN_PAID_LINGER_MS) rank = 6;
    }

    houses.push({
      jobId: facts.jobId,
      district: facts.district,
      street: facts.street,
      stage,
      handymanId: facts.handymanId,
      needs,
      risk,
      rank,
      since: (needs ? ms(needs.since) : null) ?? risk?.since ?? lastToday ?? clock.dayStart,
    });
  }
  return houses;
}

/** Today's counts of what is on the board, for the line above the picture. */
export function townCounts(houses: readonly TownHouse[]): { live: number; needs: number; risk: number } {
  let live = 0;
  let needs = 0;
  let risk = 0;
  for (const house of houses) {
    if (house.rank === null) continue;
    live++;
    if (house.needs) needs++;
    else if (house.risk) risk++;
  }
  return { live, needs, risk };
}

export type TownVanMode = 'home' | 'drive' | 'site';

/** Where a van is: at its handyman's home, on the way to a job, or parked at one. */
export interface TownVan {
  handymanId: string;
  van: number;
  baseDistrict: string | null;
  mode: TownVanMode;
  /** The job he is driving to or is at; null at home. */
  jobId: string | null;
  /** When he tapped on my way, when the record has it. */
  setOffAt: number | null;
}

/** The event the handyman's taps write. The latest one on a job he is driving to is his setting off. */
const PROGRESS_EVENT = 'job.progress_reported';

/**
 * Where each van is. A van moves between the handyman's own taps: it leaves home on "on my way",
 * is at the job on "arrived", and is home again once the work is signed off.
 */
export function vansAt<E extends TownEventRow>(state: TownState<E>, clock: TownClock): TownVan[] {
  const out = new Map<string, TownVan>();
  for (const h of state.handymen) out.set(h.handymanId, { ...h, mode: 'home', jobId: null, setOffAt: null });
  const jobs = [...state.jobs.values()].sort((a, b) => (a.jobId < b.jobId ? -1 : 1));
  for (const facts of jobs) {
    if (!facts.handymanId || !outOnAJob(facts)) continue;
    const van = out.get(facts.handymanId);
    // On site wins over a second job he has tapped on his way to: he is where he arrived.
    if (!van || van.mode === 'site') continue;
    if (facts.progress === 'arrived') {
      van.mode = 'site';
      van.jobId = facts.jobId;
      van.setOffAt = null;
      continue;
    }
    if (van.mode === 'drive') continue;
    let setOff: number | null = null;
    for (const event of state.events.get(facts.jobId) ?? [])
      if (event.type === PROGRESS_EVENT) setOff = ms(event.at) ?? setOff;
    van.mode = 'drive';
    van.jobId = facts.jobId;
    van.setOffAt = setOff !== null && setOff <= clock.now ? setOff : null;
  }
  return [...out.values()].sort((a, b) => a.van - b.van);
}

/** How long a van takes to cover half of what is left of its way. A drawing pace, not an arrival time. */
export const TOWN_DRIVE_HALF_MS = 10 * 60_000;

/**
 * How far along its way a driving van is drawn, 0 to 1. Nothing says when he will arrive, so the van
 * closes on the house without ever reaching it: only his "arrived" tap parks it there.
 */
export function driveShare(setOffAt: number | null, now: number): number {
  if (setOffAt === null) return 0.5;
  const gone = Math.max(0, now - setOffAt);
  return gone / (gone + TOWN_DRIVE_HALF_MS);
}

/** A handymen's home: the district they are based in and their van numbers. District level only. */
export interface TownHome {
  /** The base districts this home stands for: one, or several where a cell has run out of home plots. */
  districts: readonly string[];
  /** True when it holds the handymen whose base nobody has set. */
  unset: boolean;
  vans: readonly number[];
}

/**
 * The homes to draw: one for each district a handyman is based in, at most `max`. Past that the last
 * home holds the rest. A handyman with no base on file is in a home of his own kind, last.
 */
export function homesOf(handymen: readonly TownHandymanFacts[], max: number): TownHome[] {
  const byDistrict = new Map<string, number[]>();
  for (const h of handymen) {
    const key = h.baseDistrict ?? '';
    const list = byDistrict.get(key);
    if (list) list.push(h.van);
    else byDistrict.set(key, [h.van]);
  }
  const homes: TownHome[] = [...byDistrict.entries()]
    .sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a < b ? -1 : 1))
    .map(([district, vans]) => ({
      districts: district ? [district] : [],
      unset: !district,
      vans: [...vans].sort((a, b) => a - b),
    }));
  if (max <= 0) return [];
  if (homes.length <= max) return homes;
  const rest = homes.slice(max - 1);
  return [
    ...homes.slice(0, max - 1),
    {
      districts: rest.flatMap((home) => home.districts),
      unset: rest.every((home) => home.unset),
      vans: rest.flatMap((home) => home.vans).sort((a, b) => a - b),
    },
  ];
}

const UNIT = /^(?:flat|apartment|apt|unit|room|suite|studio)\s+[a-z0-9]+\b[\s,]*/i;
const HOUSE_NUMBER = /^\d+[a-z]?(?:\s*[-/]\s*\d+[a-z]?)?\s+/i;
const STREET_WORD =
  /\b(?:road|street|lane|avenue|drive|close|way|court|place|crescent|grove|gardens|terrace|walk|rise|row|hill|square|mews|green|view|bank|yard|vale|croft|parade|boulevard|drove|wharf|mead|meadow|fields|path|passage|chase|approach)$/i;

/**
 * The street's name alone, from the first line of an address: the house number, the flat and any
 * house name are left behind. Null when the line does not plainly hold a street, so a house's own
 * name is never shown in its place.
 */
export function streetNameOf(line: string | null | undefined): string | null {
  if (!line) return null;
  for (const part of line.split(',')) {
    let rest = part.trim().replace(UNIT, '');
    const numbered = HOUSE_NUMBER.test(rest);
    rest = rest.replace(HOUSE_NUMBER, '').trim();
    if (!rest || rest.length > 40 || /\d/.test(rest) || !/^[A-Za-z][A-Za-z' .-]*$/.test(rest)) continue;
    if (numbered || STREET_WORD.test(rest)) return rest;
  }
  return null;
}
