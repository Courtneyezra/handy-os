/**
 * What Today's Activity panel lists, in which groups and order: change 1 of the approved plan for
 * Ben's view (HAO-269).
 */
import type { DeskHomeView, ExceptionItem, FlowStage, HomeFlowJob } from '@handy-os/contracts';
import { describe, expect, it } from 'vitest';
import { emptyDeskHome, job, minutesAgo, NOW, unassigned, uuid } from '../test/fixtures';
import { activityGroups, type ActivitySort, type ActivityTab } from './activityRows';
import { pileAndNotes } from './deskStacks';

const complaint: ExceptionItem = {
  id: `complaint:${uuid(1)}`,
  kind: 'complaint',
  job: job(10, { title: 'Fit a new kitchen worktop' }),
  customerName: 'Test Worktop Customer',
  since: minutesAgo(40),
  urgency: 70,
  assignee: 'desk',
  reason: 'complaint',
  refundedPence: 0,
};
const nobody: ExceptionItem = {
  ...unassigned(20, 90, []),
  job: job(20, { title: 'Repair the garden fence' }),
};
const note = (n: number, jobN: number | null, minutes: number): ExceptionItem => ({
  id: `held:note-${n}`,
  kind: 'held',
  job: jobN === null ? null : job(jobN, { title: 'Paint the hall' }),
  conversationId: uuid(700 + n),
  customerPartyId: uuid(500 + n),
  customerName: 'Test Note Customer',
  since: minutesAgo(minutes),
  urgency: 30,
  assignee: 'desk',
  reason: 'regulated_work',
});

const live = (n: number, title: string, over: Partial<HomeFlowJob> = {}): HomeFlowJob => ({
  jobId: uuid(n),
  title,
  district: 'NG1',
  holder: 'Test Handyman',
  turn: 'handyman',
  stuck: false,
  ...over,
});
const flowing = (jobs: Partial<Record<FlowStage, HomeFlowJob[]>>) =>
  emptyDeskHome().flow.map((segment) => ({
    ...segment,
    count: jobs[segment.stage]?.length ?? 0,
    jobs: jobs[segment.stage] ?? [],
  }));

const booking = (n: number, title: string, bookedDay: string) => ({
  jobId: uuid(n),
  title,
  district: 'NG3',
  stage: 'scheduled' as const,
  progress: null,
  bookedDay,
  flag: null,
});
const man = (n: number, name: string, customers: DeskHomeView['team'][number]['customers']) => ({
  partyId: uuid(n),
  name,
  week: emptyDeskHome().week.map((day) => ({ day, am: false, pm: false, off: false })),
  bookedPercent: 20,
  bookedPence: 0,
  customers,
});

const read = (tab: ActivityTab, sort: ActivitySort, items: ExceptionItem[], home?: DeskHomeView) => {
  const { cards, notes } = pileAndNotes(items);
  return activityGroups(tab, sort, { home, queue: { items }, cards, notes, settings: null, spam: null }, NOW);
};
const titled = (groups: ReturnType<typeof read>) =>
  Object.fromEntries(groups.map((group) => [group.title, group.rows.map((row) => row.title)]));

describe('whose turn', () => {
  it('shows each job once, under the first of card, nudge, note, booking, quiet quote and turn', () => {
    const home = emptyDeskHome({
      flow: flowing({
        sent: [live(45, 'Ease the sticking door', { turn: 'desk', holder: null })],
        booked: [
          live(10, 'Fit a new kitchen worktop', { turn: 'you' }),
          live(43, 'Fix the gate latch', { turn: 'you' }),
          live(42, 'Paint the hall'),
          live(44, 'Seal the bath'),
        ],
      }),
      proposals: [10, 43].map((n) => ({
        kind: 'nudge' as const,
        jobId: uuid(n),
        title: n === 10 ? 'Fit a new kitchen worktop' : 'Fix the gate latch',
        district: 'NG5',
        handyman: { partyId: uuid(51), name: 'Craig Example' },
        waitingSince: minutesAgo(50),
      })),
      quietQuotes: [
        {
          jobId: uuid(45),
          title: 'Ease the sticking door',
          district: 'NG1',
          quotedAt: minutesAgo(3000),
          reach: 'unopened',
          stop: null,
          followUps: [],
        },
      ],
    });
    expect(titled(read('turn', 'urgent', [complaint, note(1, 42, 20)], home))).toEqual({
      'Waiting on you': ['Fit a new kitchen worktop', 'Opening invoices'],
      'Waiting on a handyman': ['Fix the gate latch'],
      'Waiting on a customer': ['Ease the sticking door'],
      'Booked this week': ['Seal the bath'],
      'Good to know': ['Paint the hall'],
    });
  });

  it('says a paid job with no day waits on a handyman, not on the customer', () => {
    const home = emptyDeskHome({
      flow: flowing({ sent: [live(46, 'Hang a mirror', { holder: null, turn: 'customer', paid: true })] }),
    });
    const [, handyman] = read('turn', 'urgent', [], home);
    expect(handyman).toMatchObject({
      title: 'Waiting on a handyman',
      rows: [{ title: 'Hang a mirror', about: 'NG1 · Paid, up for grabs' }],
    });
  });

  it('puts a customer’s note on her card when she has one', () => {
    const asked: ExceptionItem = { ...note(1, null, 20), customerPartyId: uuid(500) };
    const groups = read('turn', 'urgent', [{ ...complaint, customerPartyId: uuid(500) }, asked]);
    expect(titled(groups)).toEqual({ 'Waiting on you': ['Test Worktop Customer', 'Opening invoices'] });
  });

  it('shows a customer still waiting for a first reply once, and opens her note from that row', () => {
    const asked = note(1, null, 20);
    const lead = {
      conversationId: uuid(701),
      customerName: 'Test Note Customer',
      firstInboundAt: minutesAgo(20),
      firstHumanContactAt: null,
      elapsedMinutes: 20,
      workingMinutes: 20,
      overdue: true,
    };
    const { cards, notes } = pileAndNotes([asked]);
    const queue = { items: [asked], leads: [lead] };
    const groups = activityGroups(
      'turn',
      'urgent',
      { home: undefined, queue, cards, notes, settings: null, spam: null },
      NOW,
    );
    expect(titled(groups)).toEqual({ 'Waiting on you': ['Test Note Customer', 'Opening invoices'] });
    expect(groups[0]!.rows[0]).toMatchObject({
      about: 'Waiting for a first reply · 20 working minutes · work we don’t do',
      time: 'Overdue',
      opens: { kind: 'note', key: notes[0]!.key, title: 'Test Note Customer' },
    });
  });
});

describe('sorting', () => {
  // The pile ranks the complaint above the job nobody can take, which has waited longer.
  const items = [complaint, nobody];
  const mine = (sort: ActivitySort) => read('turn', sort, items)[0]!.rows.map((row) => [row.title, row.time]);

  it('keeps the order of the cards when most urgent', () => {
    expect(mine('urgent')).toEqual([
      ['Fit a new kitchen worktop', '40 min'],
      ['Repair the garden fence', '1h'],
      ['Opening invoices', ''],
    ]);
  });

  // The pile holds its cards that are no customer's behind the customers' (ruling 290), and most
  // urgent is the pile's own order: listed ahead of them, they read as the first thing to do.
  it('lists the payments due and the drafts to sign behind the customers’ cards when most urgent', () => {
    const { cards, notes } = pileAndNotes(items);
    const standing = [
      { key: 'payments', title: 'Payments due', about: '1 not finished' },
      { key: 'knowledge', title: 'Knowledge base', about: '2 drafts to sign' },
    ];
    const groups = activityGroups(
      'turn',
      'urgent',
      { home: undefined, queue: { items }, cards, notes, settings: null, spam: null, standing },
      NOW,
    );
    expect(groups[0]!.rows.map((row) => row.title)).toEqual([
      'Fit a new kitchen worktop',
      'Repair the garden fence',
      'Payments due',
      'Knowledge base',
      'Opening invoices',
    ]);
  });

  it('puts whoever has waited longest first, the invoices still at the foot', () => {
    expect(mine('longest').map(([title]) => title)).toEqual([
      'Repair the garden fence',
      'Fit a new kitchen worktop',
      'Opening invoices',
    ]);
  });

  it('orders by the last thing that happened when newest first, and times each row by it', () => {
    const home = emptyDeskHome({
      flow: flowing({
        chatting: [
          live(47, 'Mend the shed door', {
            turn: 'desk',
            waitingSince: minutesAgo(600),
            lastAt: minutesAgo(5),
          }),
          live(48, 'Refit the blind', {
            turn: 'desk',
            waitingSince: minutesAgo(30),
            lastAt: minutesAgo(25),
          }),
        ],
      }),
    });
    const desk = (sort: ActivitySort) =>
      read('turn', sort, [], home)[1]!.rows.map((row) => [row.title, row.time]);
    expect(desk('newest')).toEqual([
      ['Mend the shed door', '5 min'],
      ['Refit the blind', '25 min'],
    ]);
    expect(desk('longest')).toEqual([
      ['Mend the shed door', '10h'],
      ['Refit the blind', '30 min'],
    ]);
  });
});

describe('by stage and by handyman', () => {
  const home = emptyDeskHome({
    flow: flowing({
      quote: [live(40, 'Hang a mirror', { holder: 'Zed Example' })],
      booked: [live(42, 'Paint the hall', { holder: 'Craig Example' })],
    }),
    team: [
      man(51, 'Craig Example', [
        booking(42, 'Paint the hall', '2026-10-08'),
        booking(49, 'Lay the patio', '2026-10-20'),
      ]),
    ],
  });
  const enquiry: ExceptionItem = {
    id: 'held:call-9',
    kind: 'held',
    job: null,
    conversationId: uuid(79),
    customerName: 'Test New Caller',
    since: minutesAgo(15),
    urgency: 30,
    assignee: 'desk',
    reason: 'call_fit_uncertain',
  };

  it('lists an enquiry with no job as new, and a later week’s booking as booked', () => {
    const groups = read('stage', 'urgent', [enquiry], home);
    expect(titled(groups)).toEqual({
      New: ['Test New Caller'],
      Chatting: [],
      'Quote being priced': ['Hang a mirror'],
      'Quote with customer': [],
      Booked: ['Paint the hall', 'Lay the patio'],
    });
    expect(groups.at(-1)!.rows.map((row) => row.time)).toEqual(['Thu', 'Tue 20 Oct']);
  });

  it('lists nobody’s first, then each handyman by name', () => {
    expect(titled(read('handyman', 'urgent', [enquiry], home))).toEqual({
      'Nobody yet': ['Test New Caller'],
      'Craig Example': ['Paint the hall', 'Lay the patio'],
      'Zed Example': ['Hang a mirror'],
    });
  });
});

describe('latest', () => {
  const happened = (n: number, at: string, over: Partial<DeskHomeView['done'][number]> = {}) => ({
    id: uuid(n),
    at,
    kind: 'booked' as const,
    jobId: uuid(40),
    customerPartyId: uuid(500),
    customerName: 'Test Customer',
    title: 'Hang a mirror',
    district: 'NG1',
    handymanName: 'Craig Example',
    ...over,
  });
  const latest = (done: DeskHomeView['done'], now: string) =>
    activityGroups(
      'latest',
      'longest',
      {
        home: emptyDeskHome({ day: '2026-10-07', done }),
        queue: undefined,
        cards: [],
        notes: [],
        settings: null,
        spam: null,
      },
      new Date(now),
    );

  it('shows one row per customer under the day of their newest action, with every action beneath', () => {
    const groups = latest(
      [
        // Half past midnight in London, in summer time: the 7th, though not yet by UTC.
        happened(1, '2026-10-06T23:30:00.000Z', { kind: 'customer_wrote' }),
        happened(2, '2026-10-06T12:00:00.000Z'),
        happened(3, '2026-10-05T12:00:00.000Z', { kind: 'set_off' }),
        happened(4, '2026-10-05T09:00:00.000Z', {
          customerPartyId: uuid(501),
          customerName: 'Other Customer',
          jobId: uuid(41),
        }),
      ],
      '2026-10-07T10:00:00Z',
    );
    expect(
      groups.map((group) => [
        group.title,
        group.rows.map((row) => [row.title, row.about, row.opens, row.actions?.length]),
      ]),
    ).toEqual([
      [
        'Today',
        [
          [
            'Test Customer',
            'Customer wrote · Hang a mirror · NG1',
            { kind: 'customer', partyId: uuid(500) },
            3,
          ],
        ],
      ],
      [
        'Earlier this week',
        [
          [
            'Other Customer',
            'Booked with Craig Example · Hang a mirror · NG1',
            { kind: 'customer', partyId: uuid(501) },
            1,
          ],
        ],
      ],
    ]);
    expect(groups[0]!.rows[0]!.actions!.map((action) => [action.title, action.opens])).toEqual([
      ['Customer wrote', { kind: 'job', jobId: uuid(40) }],
      ['Booked with Craig Example', { kind: 'job', jobId: uuid(40) }],
      ['Craig Example set off', { kind: 'job', jobId: uuid(40) }],
    ]);
  });

  it('marks a customer live only for their own action in the last 60 minutes', () => {
    const rows = (done: DeskHomeView['done'], now: string) => latest(done, now).flatMap((g) => g.rows);
    const wrote = happened(1, '2026-10-07T09:30:00.000Z', { kind: 'customer_wrote' });
    expect(rows([wrote], '2026-10-07T10:00:00Z')[0]!.live).toBe(true);
    expect(rows([wrote], '2026-10-07T10:31:00Z')[0]!.live).toBe(false);
    // The desk's own recent action says nothing of the customer.
    const desk = happened(2, '2026-10-07T09:55:00.000Z', { kind: 'quote_sent' });
    expect(rows([desk], '2026-10-07T10:00:00Z')[0]!.live).toBe(false);
  });
});
