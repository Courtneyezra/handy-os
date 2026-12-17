// @vitest-environment jsdom
/**
 * The desk's Team tab, as its approved plan draws it: Team is the third tab in the desk's top bar;
 * the handymen are listed with what each is doing and how full their week is, and under them the
 * paid jobs nobody has picked up; the chosen handyman's record has five numbers and six tabs, each
 * read when it is opened and a page at a time; a job on Now opens its card; Details opens each
 * fact's form in place (ruling 290); a phone shows the list, then the record, with All handymen to
 * go back.
 */
import type {
  DeskTeamJobsView,
  ExceptionItem,
  HandymanAvailabilityView,
  TeamJobRow,
} from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { deskHandyman, emptyDeskHome, job, meAs, minutesAgo, uuid } from '../test/fixtures';
import { answer, asPhone, renderApp, type Answers } from '../test/harness';

const RAVI = uuid(50);
const KOFI = uuid(51);
const complaint: ExceptionItem = {
  id: `complaint:${uuid(1)}`,
  kind: 'complaint',
  job: job(10, { title: 'Wardrobe' }),
  customerName: 'Grace Okafor',
  since: minutesAgo(60),
  urgency: 70,
  assignee: 'desk',
  reason: 'complaint',
  refundedPence: 0,
};

const row = (n: number, over: Partial<TeamJobRow>): TeamJobRow => ({
  jobId: uuid(n),
  title: 'Leaking tap',
  district: 'NG5',
  day: '2026-10-01',
  outcome: 'done',
  how: 'picked_up',
  beforeHandyPricing: false,
  allowedMinutes: 120,
  takenMinutes: 130,
  payPence: 8800,
  ...over,
});
const jobsPage: DeskTeamJobsView = {
  rows: [
    row(11, {}),
    row(12, {
      title: 'Loft ladder',
      day: '2026-09-28',
      outcome: 'given_back',
      takenMinutes: null,
      allowedMinutes: null,
      payPence: null,
    }),
    row(13, { title: 'Wardrobe', day: '2026-09-19', how: 'given', takenMinutes: 90, payPence: 5250 }),
    row(14, {
      title: 'Wall tiles',
      day: '2025-08-12',
      how: 'own_quote',
      beforeHandyPricing: true,
      allowedMinutes: null,
      takenMinutes: 180,
      payPence: 14000,
    }),
  ],
  next: 'cursor-2',
  more: 41,
};

const answers = (): Answers => ({
  ...answer('me', meAs('operator', 'Test Operator')),
  ...answer('deskExceptions', { items: [complaint] }),
  ...answer('deskHome', emptyDeskHome()),
  ...answer('settingProposals', { proposals: [] }),
  ...answer('deskTeamList', {
    at: minutesAgo(0),
    handymen: [
      {
        partyId: RAVI,
        name: 'Ravi Example',
        doing: 'on_site',
        bookedPercent: 80,
        approvedAt: '2026-09-01T09:00:00.000Z',
        insuredUntil: '2027-06-30',
      },
      {
        partyId: KOFI,
        name: 'Kofi Example',
        doing: 'free_today',
        bookedPercent: null,
        approvedAt: '2026-09-01T09:00:00.000Z',
        insuredUntil: '2026-10-12',
      },
    ],
    unpicked: [{ jobId: uuid(20), title: 'Coat hooks', district: 'NG1', since: minutesAgo(60) }],
  }),
  ...answer(
    'deskTeamRecord',
    {
      partyId: RAVI,
      name: 'Ravi Example',
      skills: ['plumbing', 'tiling'],
      district: 'NG1',
      numbers: {
        days: 30,
        jobsDone: 3,
        pickedUp: 4,
        toldAbout: 6,
        givenBack: 1,
        happy: 2,
        answered: 3,
        payPence: 18800,
      },
    },
    { partyId: RAVI },
  ),
  ...answer(
    'deskTeamNow',
    {
      needsYou: [
        {
          jobId: complaint.job!.jobId,
          title: 'Wardrobe',
          district: 'NG5',
          standing: 'booked',
          card: { exceptionId: complaint.id, kind: 'complaint', reason: 'complaint' },
          since: minutesAgo(60),
          bookedDay: '2026-10-09',
        },
      ],
      withHim: [
        {
          jobId: uuid(15),
          title: 'Door lock',
          district: 'NG3',
          standing: 'customer_waiting',
          card: null,
          since: minutesAgo(180),
          bookedDay: null,
        },
      ],
    },
    { partyId: RAVI },
  ),
  ...answer('deskTeamJobs', jobsPage, { partyId: RAVI }),
  [`/v1/desk/team/${RAVI}/jobs?after=cursor-2`]: {
    rows: [row(16, { title: 'Gutter clear', day: '2025-07-20', how: 'offered', beforeHandyPricing: true })],
    next: null,
    more: 0,
  } satisfies DeskTeamJobsView,
  ...answer(
    'deskTeamPickups',
    {
      rows: [
        {
          jobId: uuid(11),
          title: 'Leaking tap',
          district: 'NG5',
          day: '2026-09-28',
          outcome: 'picked_up',
          pickedUpInMinutes: 4,
          daysBefore: null,
        },
        {
          jobId: uuid(12),
          title: 'Loft ladder',
          district: 'NG5',
          day: '2026-09-25',
          outcome: 'given_back',
          pickedUpInMinutes: null,
          daysBefore: 3,
        },
        {
          jobId: uuid(15),
          title: 'Door lock',
          district: 'NG3',
          day: '2026-09-29',
          outcome: 'another_first',
          pickedUpInMinutes: null,
          daysBefore: null,
        },
      ],
      next: null,
      more: 0,
    },
    { partyId: RAVI },
  ),
  ...answer(
    'deskTeamFeedback',
    {
      rows: [
        {
          jobId: uuid(17),
          title: 'Fence panel',
          district: 'NG5',
          key: 'complaint:1',
          day: '2026-10-02',
          kind: 'complaint',
          words: 'Put right free.',
          resolution: 'checked',
          minutesLate: null,
        },
        {
          jobId: uuid(17),
          title: 'Fence panel',
          district: 'NG5',
          key: 'late:1',
          day: '2026-09-30',
          kind: 'late_start',
          words: null,
          resolution: null,
          minutesLate: 20,
        },
      ],
      next: null,
      more: 0,
    },
    { partyId: RAVI },
  ),
  ...answer(
    'deskTeamPay',
    {
      toCome: [{ jobId: uuid(17), title: 'Fence panel', amountPence: 8800, blockers: [] }],
      goingOut: [
        {
          payoutId: uuid(30),
          jobId: uuid(11),
          title: 'Leaking tap',
          statementNumber: 41,
          netPence: 5200,
          status: 'due',
          day: '2026-10-03',
        },
      ],
      statements: { rows: [], next: null, more: 0 },
    },
    { partyId: RAVI },
  ),
  ...answer('deskHandymen', {
    people: [
      deskHandyman({
        partyId: RAVI,
        name: 'Ravi Example',
        skills: ['plumbing', 'tiling'],
        basePostcode: 'NG1 4BU',
        radiusMiles: 12,
        approvedAt: '2026-09-01T09:00:00.000Z',
        insuredUntil: '2027-06-30',
      }),
    ],
    spareMaskedNumbers: [],
  }),
});

const open = (at = '/desk/team') => renderApp({ at, answers: answers() });
const record = () => screen.findByRole('region', { name: 'Ravi Example' });
const tab = async (name: string) => {
  await userEvent.click(within(await record()).getByRole('tab', { name }));
  return screen.getByRole('tabpanel', { name });
};
/** A row's words as they are read, each part apart. */
const lines = (region: HTMLElement) =>
  within(region)
    .getAllByRole('listitem')
    .map((item) => [...item.querySelectorAll('.dtm-title, .dtm-about, .dtm-end')])
    .map((parts) => parts.map((part) => part.textContent).join(' | '));

describe('the Team tab', () => {
  it('lists the team, the jobs nobody has picked up, and the first handyman’s record', async () => {
    const { calls } = open();
    const views = await screen.findByRole('navigation', { name: 'Desk views' });
    expect(within(views).getByRole('link', { name: 'Team' })).toHaveAttribute('aria-current', 'page');

    const team = await screen.findByRole('region', { name: 'Handymen' });
    expect(within(team).getByRole('button', { name: /Ravi/ })).toHaveTextContent('On site now');
    expect(within(team).getByRole('button', { name: /Ravi/ })).toHaveTextContent('80%');
    expect(within(team).getByRole('button', { name: /Kofi/ })).toHaveTextContent('Insurance ends in 6 days');
    expect(screen.getByRole('region', { name: 'Nobody has picked up' })).toHaveTextContent(
      'Coat hooks1hNG1 · paid, up for grabs',
    );

    const numbers = (await record()).querySelectorAll('dl > div');
    expect([...numbers].map((one) => one.textContent)).toEqual([
      'Jobs done3',
      'Picked up4 of 6',
      'Given back1',
      'Happy2 of 3',
      'Pay£188',
    ]);
    const now = await screen.findByRole('region', { name: 'With Ravi' });
    expect(lines(screen.getByRole('region', { name: 'Needs you' }))).toEqual([
      'Wardrobe | NG5 · complaint | 1h',
    ]);
    expect(lines(now)).toEqual(['Door lock | NG3 · Ravi to reply | 3h']);
    // A history is read when its tab is opened, not before.
    expect(
      calls
        .map((call) => call.path)
        .filter((path) => /\/team\/[^/]+\/(jobs|pickups|feedback|pay)/.test(path)),
    ).toEqual([]);
  });

  it('shows jobs by month and those from before Handy’s pricing apart, a page at a time', async () => {
    open();
    const panel = await tab('Jobs');
    expect(lines(await within(panel).findByRole('region', { name: 'October' }))).toEqual([
      'Leaking tap | 1 Oct · Picked up · 2h allowed, 2h 10m taken | £88',
    ]);
    expect(lines(within(panel).getByRole('region', { name: 'September' }))).toEqual([
      'Loft ladder | 28 Sept · Picked up, then given back | No pay',
      'Wardrobe | 19 Sept · Given by you · 2h allowed, 1h 30m taken | £52.50',
    ]);
    const before = () => within(panel).getByRole('region', { name: 'Before Handy priced jobs' });
    expect(lines(before())).toEqual(["Wall tiles | 12 Aug 2025 · Ravi's own quote · 3h taken | £140"]);

    await userEvent.click(within(panel).getByRole('button', { name: '41 older jobs' }));
    await within(panel).findByText('Gutter clear');
    expect(lines(before())).toHaveLength(2);
    expect(within(panel).queryByRole('button', { name: /older/ })).toBeNull();
  });

  it('says what came of each pick-up, what was said, and where the pay stands', async () => {
    open();
    const pickups = await tab('Pick-ups');
    expect(lines(await within(pickups).findByRole('region', { name: 'Paid jobs told about' }))).toEqual([
      'Leaking tap | NG5 · Picked up in 4 min | 28 Sept',
      'Loft ladder | NG5 · Given back 3 days before | 25 Sept',
      'Door lock | NG3 · Another handyman was first | 29 Sept',
    ]);
    const feedback = await tab('Feedback');
    expect(lines(await within(feedback).findByRole('region', { name: 'Customers' }))).toEqual([
      'Fence panel | NG5 · Complaint, settled after a check: “Put right free.” | 2 Oct',
    ]);
    expect(lines(within(feedback).getByRole('region', { name: 'On the day' }))).toEqual([
      'Fence panel | NG5 · 20 minutes late | 30 Sept',
    ]);
    const pay = await tab('Pay');
    expect(lines(await within(pay).findByRole('region', { name: 'To come' }))).toEqual([
      'Fence panel | Ready for you to approve | £88',
      // No bank is connected: an approved statement waits for Ben's own transfer.
      'Statement 41 | 3 Oct · Leaking tap · Approved, to pay by bank transfer | £52',
    ]);
  });

  it('opens a job’s card among the cards when it is pressed on Now', async () => {
    const { path } = open();
    const needs = await within(await record()).findByRole('region', { name: 'Needs you' });
    await userEvent.click(within(needs).getByRole('button', { name: /Wardrobe/ }));
    expect(path()).toBe('/desk');
    const card = await screen.findByRole('region', { name: 'Needs you' });
    expect(within(card).getByRole('heading', { level: 2 })).toHaveTextContent('Wardrobe');
  });

  // Ruling 290: Details changes each fact in place, one at a time; only his working days open in
  // the record's place.
  it('keeps the facts under Details, each opening the form that changes it in place', async () => {
    open(`/desk/team/${RAVI}`);
    const details = await tab('Details');
    const about = await within(details).findByRole('region', { name: 'About Ravi' });
    const titles = (group: HTMLElement) =>
      [...group.querySelectorAll('.dtm-title')].map((title) => title.textContent);
    expect(titles(within(details).getByRole('region', { name: 'Can pick up jobs' }))).toEqual([
      'Approved',
      'Insurance',
      'Sign-in',
      'Gas Safe card',
    ]);
    expect(titles(about)).toEqual([
      'Trades and area',
      'Working days',
      'Number customers see',
      'HMRC verification',
      'Bank payee',
      'Paperwork',
    ]);
    expect(titles(within(details).getByRole('region', { name: "Ravi's work" }))).toEqual([
      'Working',
      'What he can do',
    ]);
    expect(about).toHaveTextContent('Plumbing, Tiling · NG1 4BU · travels 12 miles');
    expect(within(about).getByRole('link', { name: /^Working days/ })).toHaveAttribute(
      'href',
      `/desk/team/${RAVI}/days`,
    );

    const trades = within(about).getByRole('button', { name: /^Trades and area/ });
    expect(trades).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(trades);
    expect(trades).toHaveAttribute('aria-expanded', 'true');
    expect(within(about).getByRole('form', { name: 'Details for Ravi Example' })).toBeVisible();
    // Opening another fact shuts the one that was open.
    await userEvent.click(within(about).getByRole('button', { name: /^Bank payee/ }));
    expect(within(about).getByRole('form', { name: 'Bank payee for Ravi Example' })).toBeVisible();
    expect(within(about).queryByRole('form', { name: 'Details for Ravi Example' })).toBeNull();
    expect(trades).toHaveAttribute('aria-expanded', 'false');
  });
});

// Intent (approved plan for evening work): Ben switches a handyman's evening on for a date from the
// diary under Details.
describe('a date’s evening under Details', () => {
  const diary: HandymanAvailabilityView = {
    partyId: RAVI,
    name: 'Ravi Example',
    state: 'published',
    week: [1, 2, 3, 4, 5].map((dayOfWeek) => ({
      dayOfWeek,
      isActive: true,
      evening: false,
      startTime: '08:00',
      endTime: '17:00',
      vouchedBy: 'Test Operator',
      vouchedAt: '2026-10-01T09:00:00.000Z',
      lapsed: false,
    })),
    typedDays: [],
    onCallNights: [],
    diary: [],
    bookings: [],
  };

  it('is switched on by itself, naming only the evening', async () => {
    const { calls } = renderApp({
      at: `/desk/team/${RAVI}`,
      answers: {
        ...answers(),
        ...answer('handymanAvailability', diary, { partyId: RAVI }),
        ...answer('setHandymanAvailability', { saved: true, clashes: [], diary }, { partyId: RAVI }),
      },
    });
    const details = await tab('Details');
    await userEvent.click(await within(details).findByRole('button', { name: 'Fri 9 Oct, full day' }));
    const evening = within(details).getByRole('button', { name: 'Evening 6–9pm' });
    expect(evening).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(evening);
    expect(await within(details).findByRole('status')).toHaveTextContent('Saved: Fri 9 Oct, evening on.');
    expect(calls.filter((call) => call.method === 'POST').map((call) => call.body)).toEqual([
      { days: [{ day: '2026-10-09', evening: true }] },
    ]);
  });
});

describe('the Team tab on a phone', () => {
  // The approved card plan: Call buttons show on a phone and never on a computer.
  it('offers the call to his mobile under Details', async () => {
    asPhone();
    open(`/desk/team/${RAVI}`);
    const details = await tab('Details');
    const call = await within(details).findByRole('link', { name: /Call Ravi/ });
    expect(call).toHaveAttribute('href', 'tel:+447700900111');
  });

  it('shows the list, then the record, with All handymen to go back', async () => {
    asPhone();
    const { path } = open();
    const team = await screen.findByRole('region', { name: 'Handymen' });
    expect(screen.queryByRole('tablist')).toBeNull();
    await userEvent.click(within(team).getByRole('button', { name: /Ravi/ }));
    expect(path()).toBe(`/desk/team/${RAVI}`);
    expect(await record()).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Handymen' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'All handymen' }));
    expect(path()).toBe('/desk/team');
    expect(await screen.findByRole('region', { name: 'Handymen' })).toBeVisible();
  });
});
