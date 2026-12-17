/**
 * What Today's Activity panel lists, and in which groups and order: Ben's cards and notes, and the
 * live jobs, under whose turn it is, the stage or the handyman; or what happened lately. Each tab
 * shows a job once. It decides nothing, and sorting here never moves a card of the pile.
 */
import {
  FLOW_STAGES,
  type DeskHomeView,
  type ExceptionsView,
  type FlowStage,
  type HomeDone,
  type HomeFlowJob,
  type HomeProposal,
  type HomeQuietQuote,
} from '@handy-os/contracts';
import { dayWords, plural, spanLabel } from '../lib/format';
import { aboutHandyman } from './deskFaces';
import { isGrave, rowWord, stackTitle, type LanedStack } from './deskStacks';
import { quietWords } from './quietWords';

export const ACTIVITY_TABS = [
  ['turn', 'Whose turn'],
  ['stage', 'Stage'],
  ['handyman', 'Handyman'],
  ['latest', 'Latest'],
] as const;
export type ActivityTab = (typeof ACTIVITY_TABS)[number][0];

export const ACTIVITY_SORTS = [
  ['urgent', 'Most urgent'],
  ['longest', 'Waiting longest'],
  ['newest', 'Newest first'],
] as const;
export type ActivitySort = (typeof ACTIVITY_SORTS)[number][0];

const TURN_GROUPS = [
  ['you', 'Waiting on you'],
  ['handyman', 'Waiting on a handyman'],
  ['customer', 'Waiting on a customer'],
  ['desk', 'The desk is on it'],
  ['booked', 'Booked this week'],
  ['note', 'Good to know'],
] as const;
type TurnGroup = (typeof TURN_GROUPS)[number][0];

const STAGE_NAMES: Record<FlowStage | 'else', string> = {
  new: 'New',
  chatting: 'Chatting',
  quote: 'Quote being priced',
  sent: 'Quote with customer',
  booked: 'Booked',
  else: 'Everything else',
};

export const DONE_WORDS: Record<HomeDone['kind'], (name: string | null, sure?: number) => string> = {
  scoped: () => 'Scoped',
  quote_drafted: () => 'Quote drafted',
  quote_sent: () => 'Quote sent',
  offered: (name) => (name ? `Offered to ${name}` : 'Offered'),
  booked: (name) => (name ? `Booked with ${name}` : 'Booked'),
  chased: () => 'Chased the customer',
  enquiry: () => 'Enquiry arrived',
  customer_wrote: () => 'Customer wrote',
  customer_called: () => 'Customer rang',
  stop_honoured: () => 'Asked us to stop: honoured',
  handoff_card_closed: () => 'Card closed by the desk',
  set_off: (name) => `${name ?? 'Handyman'} set off`,
  arrived: (name) => `${name ?? 'Handyman'} arrived`,
  finished: (name) => `${name ?? 'Handyman'} finished`,
  offer_card_closed: () => 'System closed offer card',
  notice_card_closed: () => 'System closed notice card',
  call_card_closed: () => 'System closed a call card',
  card_retired: () => 'Card closed by the system',
  spam_tagged: (_name, sure) => (sure === undefined ? 'Tagged as spam' : `Tagged as spam, ${sure}% sure`),
  spam_ignored: () => 'Wrote again, ignored',
  spam_unticked: () => 'Unticked by Ben',
};

/** What pressing a row puts in front of Ben. */
export type Opens =
  | { kind: 'card'; key: string }
  | { kind: 'note'; key: string; title: string }
  | { kind: 'job'; jobId: string }
  | { kind: 'customer'; partyId: string }
  | { kind: 'invoices' }
  /** Every spam tag, whether or not one waits to be checked. */
  | { kind: 'tags' };

export type Nudge = Extract<HomeProposal, { kind: 'nudge' }>;

export interface ActivityRow {
  key: string;
  /** Null on a row there is nothing to open for. */
  opens: Opens | null;
  tone?: 'warn' | 'danger' | 'ok' | 'ring';
  title: string;
  about: string;
  /** What stands at the row's end: an age, a booked day, or a word. */
  time: string;
  nudge?: Nudge;
  /** On a customer's row in Latest: the customer was active lately, so a green dot pulses. */
  live?: boolean;
  /** On a customer's row in Latest: every action of theirs this week, newest first. */
  actions?: ActivityRow[];
}

export interface ActivityGroup {
  key: string;
  title: string;
  /** Whether it is what waits on Ben, which is marked. */
  mine?: boolean;
  rows: ActivityRow[];
}

/** A row before it is placed and timed. */
interface Entry extends Omit<ActivityRow, 'time'> {
  turn: TurnGroup | null;
  stage: FlowStage | 'else' | null;
  /** Null when nobody holds it; absent on what is no job of anybody's. */
  holder?: string | null;
  /** Its place in the order the pile is in; absent on what is on no card. */
  rank?: number;
  /** The age a card's row shows when sorted as the pile is: its newest card's. */
  since?: string;
  waitingSince?: string;
  lastAt?: string;
  /** The booked day, shown in place of an age. */
  day?: string;
  /** Shown in place of an age. */
  word?: string;
  /** Stays at the foot of its group however it is sorted. */
  foot?: boolean;
}

const SHORT_DAY = new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' });

function dayLabel(day: string, view: DeskHomeView): string {
  const at = new Date(`${day}T12:00:00Z`);
  if (day === view.day) return 'today';
  return view.week.includes(day) ? SHORT_DAY.format(at) : dayWords(at);
}

/** What the home knows of each live job, by its id. */
function jobsOf(home: DeskHomeView | undefined) {
  const flow = new Map<string, HomeFlowJob & { stage: FlowStage }>();
  for (const segment of home?.flow ?? [])
    for (const job of segment.jobs) flow.set(job.jobId, { ...job, stage: segment.stage });
  const rows = new Map(
    [
      ...(home?.team ?? []).flatMap((man) => man.customers.map((row) => ({ ...row, holder: man.name }))),
      ...(home?.unheld ?? []).map((row) => ({ ...row, holder: null })),
    ].map((row) => [row.jobId, row]),
  );
  return { flow, rows };
}

const join = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(' · ');

function stackEntry(
  stack: LanedStack,
  jobs: ReturnType<typeof jobsOf>,
): Omit<Entry, 'key' | 'opens' | 'turn'> {
  const first = stack.items[0]!;
  const title = stackTitle(stack.items);
  const job = first.job ? (jobs.flow.get(first.job.jobId) ?? jobs.rows.get(first.job.jobId)) : undefined;
  const flow = first.job ? jobs.flow.get(first.job.jobId) : undefined;
  const times = stack.items.map((item) => item.since).sort();
  const lastAt = [times.at(-1)!, flow?.lastAt ?? ''].sort().at(-1)!;
  return {
    title,
    about: join(
      aboutHandyman(first)
        ? 'Handyman'
        : title === first.customerName
          ? first.job
            ? first.job.area
            : 'New enquiry'
          : first.customerName,
      rowWord(stack),
    ),
    stage: aboutHandyman(first)
      ? 'else'
      : !first.job
        ? 'new'
        : flow
          ? flow.stage
          : jobs.rows.get(first.job.jobId)?.bookedDay
            ? 'booked'
            : 'else',
    holder: aboutHandyman(first) ? first.customerName : (job?.holder ?? null),
    since: first.since,
    waitingSince: times[0]!,
    lastAt,
  };
}

function jobWords(job: HomeFlowJob & { stage: FlowStage }, turn: TurnGroup): string {
  if (turn === 'booked') return job.holder ?? 'Nobody holds it';
  if (turn === 'customer')
    return job.stage === 'sent' && job.holder
      ? `${job.holder} · waiting on the customer`
      : 'Waiting on the customer';
  if (turn === 'desk') return job.stage === 'quote' ? 'Being priced' : 'The desk is replying';
  if (job.paid) return job.holder ? `${job.holder} · paid, no day yet` : 'Paid, up for grabs';
  if (!job.holder) return 'Offered round';
  return job.stage === 'quote' ? `${job.holder} to approve the quote` : `With ${job.holder}`;
}

/** Whose turn a job with no card, nudge or note is: the first rule that fits. */
function turnOfJob(job: HomeFlowJob & { stage: FlowStage }, quiet: HomeQuietQuote | undefined): TurnGroup {
  if (job.stage === 'booked') return 'booked';
  if (quiet) return 'customer';
  // Paid and not booked: the money is in and a handyman has to take a day.
  if (job.paid && job.stage === 'sent') return 'handyman';
  // A job on Ben's list is on a card; one that has lost its card is the desk's again.
  return job.turn === 'you' ? 'desk' : job.turn;
}

export interface ActivityReads {
  home: DeskHomeView | undefined;
  /** Absent until the queue has been read. */
  queue: ExceptionsView | undefined;
  cards: readonly LanedStack[];
  notes: readonly LanedStack[];
  /** The key of the settings card, when settings wait for Ben. */
  settings: string | null;
  /** The spam check card and how many senders wait on it, while any does. */
  spam: { key: string; count: number } | null;
  /** The pile's other cards that are no customer's, such as the payments due: each a row under what waits on him. */
  standing?: readonly { key: string; title: string; about: string }[] | undefined;
}

function entriesOf({ home, queue, cards, notes, settings, spam, standing }: ActivityReads): Entry[] {
  const jobs = jobsOf(home);
  const out: Entry[] = [];
  /** The jobs already shown: on a card first, then a nudge, then a note. */
  const shown = new Set<string>();
  const cover = (stack: LanedStack) => {
    for (const item of stack.items) if (item.job) shown.add(item.job.jobId);
  };

  if (settings)
    out.push({
      key: settings,
      opens: { kind: 'card', key: settings },
      tone: 'warn',
      title: 'Settings to co-sign',
      about: 'Business settings',
      turn: 'you',
      stage: 'else',
      rank: -1,
    });
  if (spam)
    out.push({
      key: spam.key,
      opens: { kind: 'card', key: spam.key },
      tone: 'warn',
      title: 'Spam to check',
      about: `${plural(spam.count, 'sender')} tagged`,
      turn: 'you',
      stage: 'else',
      rank: -1,
    });
  cards.forEach((stack, rank) => {
    cover(stack);
    out.push({
      ...stackEntry(stack, jobs),
      key: stack.key,
      opens: { kind: 'card', key: stack.key },
      tone: isGrave(stack.items[0]!) ? 'danger' : 'warn',
      turn: 'you',
      rank,
    });
  });
  // The pile holds these behind the customers' cards, so their rows follow the customers' too.
  (standing ?? []).forEach((card, n) => {
    out.push({
      key: card.key,
      opens: { kind: 'card', key: card.key },
      tone: 'warn',
      title: card.title,
      about: card.about,
      turn: 'you',
      stage: 'else',
      rank: cards.length + n,
    });
  });

  // A customer who already has a card is shown once, on the card.
  const carded = new Set([
    ...cards.flatMap((stack) => stack.items.map((item) => item.conversationId)),
    ...cards.map((stack) => stack.key),
  ]);
  /** The note stacks a waiting customer's row opens, so they are not listed again. */
  const answered = new Set<string>();
  for (const lead of queue?.leads ?? []) {
    if (lead.firstHumanContactAt || carded.has(lead.conversationId)) continue;
    const noted = notes.find((stack) =>
      stack.items.some((item) => item.conversationId === lead.conversationId),
    );
    const waiting = `Waiting for a first reply · ${lead.workingMinutes} working minutes`;
    const base = {
      tone: lead.overdue ? ('danger' as const) : ('warn' as const),
      title: lead.customerName,
      turn: 'you' as const,
      waitingSince: lead.firstInboundAt,
      word: lead.overdue ? 'Overdue' : 'New',
    };
    if (!noted) {
      out.push({
        ...base,
        key: `lead:${lead.conversationId}`,
        opens: null,
        about: waiting,
        stage: 'new',
        holder: null,
        lastAt: lead.firstInboundAt,
      });
      continue;
    }
    answered.add(noted.key);
    cover(noted);
    const stack = stackEntry(noted, jobs);
    out.push({
      ...stack,
      ...base,
      key: noted.key,
      opens: { kind: 'note', key: noted.key, title: stackTitle(noted.items) },
      about: join(waiting, rowWord(noted)),
    });
  }
  if (queue)
    out.push({
      key: 'invoices',
      opens: { kind: 'invoices' },
      title: 'Opening invoices',
      about: 'Money owed from before',
      turn: 'you',
      stage: null,
      foot: true,
    });

  for (const nudge of home?.proposals.filter((one): one is Nudge => one.kind === 'nudge') ?? []) {
    if (shown.has(nudge.jobId)) continue;
    shown.add(nudge.jobId);
    const flow = jobs.flow.get(nudge.jobId);
    out.push({
      key: nudge.jobId,
      opens: { kind: 'job', jobId: nudge.jobId },
      tone: 'ring',
      title: nudge.title,
      about: join(nudge.district, `${nudge.handyman.name} to reply`),
      nudge,
      turn: 'handyman',
      stage: flow?.stage ?? 'booked',
      holder: nudge.handyman.name,
      waitingSince: nudge.waitingSince,
      lastAt: flow?.lastAt ?? nudge.waitingSince,
    });
  }

  for (const stack of notes) {
    if (answered.has(stack.key) || stack.items.every((item) => item.job && shown.has(item.job.jobId)))
      continue;
    cover(stack);
    const title = stackTitle(stack.items);
    out.push({
      ...stackEntry(stack, jobs),
      key: stack.key,
      opens: { kind: 'note', key: stack.key, title },
      tone: 'ring',
      turn: 'note',
    });
  }

  const quiet = new Map(home?.quietQuotes.map((quote) => [quote.jobId, quote]));
  for (const [jobId, job] of jobs.flow) {
    // Until the queue is read, a job on Ben's list waits to be shown on its card.
    if (shown.has(jobId) || (!queue && job.turn === 'you')) continue;
    const stalled = quiet.get(jobId);
    const turn = turnOfJob(job, stalled);
    out.push({
      key: jobId,
      opens: { kind: 'job', jobId },
      tone: turn === 'booked' ? (job.stuck ? 'warn' : 'ok') : 'ring',
      title: job.title,
      about: join(job.district, stalled && turn === 'customer' ? quietWords(stalled) : jobWords(job, turn)),
      turn,
      stage: job.stage,
      holder: job.holder,
      waitingSince: job.waitingSince ?? stalled?.quotedAt,
      lastAt: job.lastAt,
      day: job.stage === 'booked' ? (jobs.rows.get(jobId)?.bookedDay ?? undefined) : undefined,
    });
  }
  // A booking all in a later week is on no segment of the flow: it is listed by stage and handyman.
  for (const [jobId, row] of jobs.rows) {
    if (shown.has(jobId) || jobs.flow.has(jobId) || !row.bookedDay) continue;
    out.push({
      key: jobId,
      opens: { kind: 'job', jobId },
      tone: 'ok',
      title: row.title,
      about: join(row.district, row.holder ?? 'Nobody holds it'),
      turn: null,
      stage: 'booked',
      holder: row.holder,
      day: row.bookedDay,
    });
  }
  return out;
}

/** Ascending, with what has no value last. */
const first = <T extends string | number>(a: T | undefined, b: T | undefined): number =>
  a === b ? 0 : a === undefined ? 1 : b === undefined ? -1 : a < b ? -1 : 1;

const ORDERS: Record<ActivitySort, (a: Entry, b: Entry) => number> = {
  // The pile's own order for what is on it; then whoever has waited longest.
  urgent: (a, b) => first(a.rank, b.rank) || first(a.waitingSince, b.waitingSince) || first(a.day, b.day),
  longest: (a, b) => first(a.waitingSince, b.waitingSince) || first(a.day, b.day),
  newest: (a, b) =>
    a.lastAt && b.lastAt ? first(b.lastAt, a.lastAt) : first(a.lastAt, b.lastAt) || first(a.day, b.day),
};

function rowOf(entry: Entry, sort: ActivitySort, home: DeskHomeView | undefined, now: Date): ActivityRow {
  const at =
    sort === 'newest'
      ? entry.lastAt
      : sort === 'urgent'
        ? (entry.since ?? entry.waitingSince)
        : entry.waitingSince;
  const { key, opens, tone, title, about, nudge } = entry;
  return {
    key,
    opens,
    ...(tone ? { tone } : {}),
    title,
    about,
    ...(nudge ? { nudge } : {}),
    time:
      entry.word ?? (entry.day && home ? dayLabel(entry.day, home) : at ? spanLabel(new Date(at), now) : ''),
  };
}

const LONDON_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' });

/** The customer's own doings; the dot pulses while the newest of them is this recent. */
const CUSTOMER_KINDS: ReadonlySet<HomeDone['kind']> = new Set([
  'enquiry',
  'customer_wrote',
  'customer_called',
]);
export const LATELY_MINUTES = 60;

function actionRow(item: HomeDone, now: Date): ActivityRow {
  return {
    key: item.id,
    opens: item.jobId ? { kind: 'job', jobId: item.jobId } : null,
    tone: item.kind === 'booked' || item.kind === 'finished' ? 'ok' : 'ring',
    title: DONE_WORDS[item.kind](item.handymanName, item.sure),
    about: join(item.title, item.district),
    time: spanLabel(new Date(item.at), now),
  };
}

/** One row per customer, in the day group of their newest action. An item with no customer stays alone. */
function latestGroups(home: DeskHomeView, now: Date): ActivityGroup[] {
  const before = new Date(`${home.day}T12:00:00Z`);
  before.setUTCDate(before.getUTCDate() - 1);
  const yesterday = before.toISOString().slice(0, 10);
  const groups: ActivityGroup[] = [
    { key: 'today', title: 'Today', rows: [] },
    { key: 'yesterday', title: 'Yesterday', rows: [] },
    { key: 'earlier', title: 'Earlier this week', rows: [] },
  ];
  // `done` is newest first, so the first item of a customer is their newest.
  const byCustomer = new Map<string, HomeDone[]>();
  const lone: HomeDone[][] = [];
  for (const item of home.done) {
    if (!item.customerPartyId) {
      lone.push([item]);
      continue;
    }
    const mine = byCustomer.get(item.customerPartyId);
    if (mine) mine.push(item);
    else byCustomer.set(item.customerPartyId, [item]);
  }
  const lately = now.getTime() - LATELY_MINUTES * 60_000;
  for (const items of [...byCustomer.values(), ...lone].sort((a, b) => first(b[0]!.at, a[0]!.at))) {
    const newest = items[0]!;
    const day = LONDON_DAY.format(new Date(newest.at));
    const action = actionRow(newest, now);
    const row: ActivityRow = {
      ...action,
      key: newest.customerPartyId ?? newest.id,
      opens: newest.customerPartyId ? { kind: 'customer', partyId: newest.customerPartyId } : action.opens,
    };
    if (newest.customerPartyId) {
      row.title = newest.customerName ?? action.title;
      row.about = join(action.title, newest.title, newest.district);
      row.live = items.some((item) => CUSTOMER_KINDS.has(item.kind) && new Date(item.at).getTime() >= lately);
      row.actions = items.map((item) => actionRow(item, now));
    }
    groups[day === home.day ? 0 : day === yesterday ? 1 : 2]!.rows.push(row);
  }
  return groups.filter((group) => group.rows.length);
}

/**
 * A tab's groups, each in the chosen order. An empty one is left out, except the five stages and what
 * waits on Ben, which says so itself. Latest is always newest first.
 */
export function activityGroups(
  tab: ActivityTab,
  sort: ActivitySort,
  reads: ActivityReads,
  now: Date,
): ActivityGroup[] {
  if (tab === 'latest') return reads.home ? latestGroups(reads.home, now) : [];
  const entries = entriesOf(reads).sort(
    (a, b) => Number(!!a.foot) - Number(!!b.foot) || ORDERS[sort](a, b) || a.title.localeCompare(b.title),
  );
  const group = (key: string, title: string, of: (entry: Entry) => boolean): ActivityGroup => ({
    key,
    title,
    rows: entries.filter(of).map((entry) => rowOf(entry, sort, reads.home, now)),
  });
  if (tab === 'turn')
    return TURN_GROUPS.map(([key, title]) => ({
      ...group(key, title, (entry) => entry.turn === key),
      ...(key === 'you' ? { mine: true } : {}),
    })).filter((one) => one.mine || one.rows.length);
  if (!reads.home) return [];
  if (tab === 'stage')
    return ([...FLOW_STAGES, 'else'] as const)
      .map((key) => group(key, STAGE_NAMES[key], (entry) => entry.stage === key))
      .filter((one) => one.key !== 'else' || one.rows.length);
  const names = [...new Set(entries.flatMap((entry) => (entry.holder ? [entry.holder] : [])))].sort((a, b) =>
    a.localeCompare(b),
  );
  return [
    group('nobody', 'Nobody yet', (entry) => entry.holder === null),
    ...names.map((name) => group(`man:${name}`, name, (entry) => entry.holder === name)),
  ].filter((one) => one.rows.length);
}
