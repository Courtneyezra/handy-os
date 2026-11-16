// @vitest-environment jsdom
/** Ben's home: the report first, then the team. Every answer here is checked against the contract. */
import type { DeskHomeView, HomeCustomer, HomeFlowJob, HomeHandyman } from '@handy-os/contracts';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { emptyDeskHome, meAs, minutesAgo, uuid } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const ME = answer('me', meAs('operator', 'Test Operator'));

const customer = (n: number, over: Partial<HomeCustomer> = {}): HomeCustomer => ({
  jobId: uuid(500 + n),
  title: `Job number ${n}`,
  district: 'NG7',
  stage: 'quoted',
  progress: null,
  bookedDay: null,
  flag: null,
  ...over,
});

const week = (over: Partial<Record<number, { am?: boolean; pm?: boolean; off?: boolean }>> = {}) =>
  ['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09'].map((day, index) => ({
    day,
    am: false,
    pm: false,
    off: false,
    ...over[index],
  }));

const handyman = (n: number, over: Partial<HomeHandyman> = {}): HomeHandyman => ({
  partyId: uuid(100 + n),
  name: `Test Handyman ${n}`,
  week: week(),
  bookedPercent: 40,
  bookedPence: 25_000,
  customers: [],
  ...over,
});

const home = (over: Partial<DeskHomeView> = {}) => answer('deskHome', emptyDeskHome(over));
const openAt = (view: Partial<DeskHomeView>, at = '/desk') =>
  renderApp({ answers: { ...ME, ...home(view) }, at });

const open = openAt;

const flowOf = (
  counts: Partial<
    Record<'new' | 'chatting' | 'quote' | 'sent' | 'booked', { jobs?: HomeFlowJob[]; count?: number }>
  >,
): DeskHomeView['flow'] =>
  (['new', 'chatting', 'quote', 'sent', 'booked'] as const).map((stage) => {
    const jobs = counts[stage]?.jobs ?? [];
    return {
      stage,
      count: counts[stage]?.count ?? jobs.length,
      stuck: jobs.filter((job) => job.stuck).length,
      jobs,
    };
  });

const flowJob = (n: number, over: Partial<HomeFlowJob> = {}): HomeFlowJob => ({
  jobId: uuid(600 + n),
  title: `Flow job ${n}`,
  district: 'NG4',
  holder: 'Test Handyman 1',
  turn: 'handyman',
  stuck: false,
  ...over,
});

describe('Ben’s home', () => {
  it('says all clear on an empty day, with no Needs you list', async () => {
    open({});
    expect(await screen.findByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
    expect(screen.getByText('All clear')).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Needs you' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Team' })).toHaveAttribute('href', '/desk/team');
    expect(screen.getByRole('link', { name: 'Activity' })).toHaveAttribute('href', '/desk/activity');
  });

  it('draws five segments in order with their captions, red only where stuck, green for Booked', async () => {
    open({
      flow: flowOf({
        new: { count: 2 },
        chatting: { count: 2 },
        quote: { jobs: [flowJob(1, { stuck: true }), flowJob(2)] },
        sent: { count: 2 },
        booked: { count: 3 },
      }),
    });
    const bar = await screen.findByRole('region', { name: 'Jobs by stage' });
    const segments = within(bar).getAllByRole('button');
    expect(segments.map((one) => one.getAttribute('aria-label'))).toEqual([
      '2 in New',
      '2 in Chatting',
      '2 in Quote, 1 stuck',
      '2 in Sent',
      '3 in Booked',
    ]);
    expect(segments.map((one) => one.dataset.stuck)).toEqual(['false', 'false', 'true', 'false', 'false']);
    expect(segments[2]).toHaveClass('dh-stuck');
    expect(segments[4]).toHaveClass('dh-booked');
    for (const caption of ['2 new', '2 chatting', '2 quote', '2 sent', '3 booked'])
      expect(within(bar).getByText(caption)).toBeVisible();
    expect(within(bar).getByText('2 quote')).toHaveAttribute('data-stuck', 'true');
    expect(within(bar).getByText('2 new')).toHaveAttribute('data-stuck', 'false');
  });

  it('turns Booked red when something in it is stuck', async () => {
    open({ flow: flowOf({ booked: { jobs: [flowJob(3, { stuck: true })] } }) });
    expect(await screen.findByRole('button', { name: '1 in Booked, 1 stuck' })).toHaveClass('dh-stuck');
  });

  it('opens a stage’s jobs with holder and turn, and closes them again', async () => {
    open({
      flow: flowOf({
        quote: {
          jobs: [
            flowJob(1, { stuck: true, holder: null, turn: 'you' }),
            flowJob(2, { turn: 'customer' }),
            flowJob(3, { turn: 'handyman' }),
            flowJob(4, { holder: null, turn: 'handyman' }),
            flowJob(5, { turn: 'desk' }),
          ],
        },
      }),
    });
    const segment = await screen.findByRole('button', { name: '5 in Quote, 1 stuck' });
    expect(segment).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(segment);
    expect(segment).toHaveAttribute('aria-expanded', 'true');
    const list = screen.getByRole('list', { name: 'Jobs in Quote' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(5);
    expect(within(rows[0]!).getByRole('link', { name: 'Flow job 1 Stuck' })).toHaveAttribute(
      'href',
      `/jobs/${uuid(601)}`,
    );
    expect(rows[0]).toHaveTextContent('Stuck');
    expect(rows[0]).toHaveTextContent('NG4 · Nobody · Your turn');
    expect(rows[0]).toHaveAttribute('data-stuck', 'true');
    expect(rows[1]).toHaveTextContent('Test Handyman 1 · Customer’s turn');
    expect(rows[2]).toHaveTextContent('Test Handyman 1 · Test Handyman 1’s turn');
    expect(rows[3]).toHaveTextContent('Nobody · Handyman’s turn');
    expect(rows[4]).toHaveTextContent('Desk’s turn');
    await userEvent.click(segment);
    expect(screen.queryByRole('list', { name: 'Jobs in Quote' })).toBeNull();
  });

  describe('Needs you', () => {
    const offer = (over: Record<string, unknown> = {}) =>
      ({
        kind: 'offer_again',
        exceptionId: 'unassigned:job-1',
        jobId: uuid(900),
        title: 'Fix a leaking tap',
        district: 'NG2',
        reason: 'offers_ran_out',
        since: minutesAgo(90),
        giveTo: { partyId: uuid(101), name: 'Alex Tester' },
        ...over,
      }) as DeskHomeView['proposals'][number];
    const reassign = 'unassigned%3Ajob-1';

    it('counts the rows, one line and one button each', async () => {
      open({
        proposals: [
          offer(),
          {
            kind: 'nudge',
            jobId: uuid(902),
            title: 'Mount a television',
            district: null,
            handyman: { partyId: uuid(101), name: 'Alex Tester' },
            waitingSince: minutesAgo(180),
          },
        ],
        judgement: [
          {
            exceptionId: 'complaint:complaint-1',
            kind: 'complaint',
            reason: 'complaint',
            jobId: uuid(904),
            title: 'Repaint the hall',
            district: 'NG5',
            since: minutesAgo(300),
            assignee: 'desk',
          },
          {
            exceptionId: 'complaint:founder-1',
            kind: 'complaint',
            reason: 'complaint',
            jobId: uuid(905),
            title: 'Founder matter',
            district: null,
            since: minutesAgo(30),
            assignee: 'founder',
          },
        ],
      });
      expect(await screen.findByText('3 need you')).toBeVisible();
      const list = within(screen.getByRole('region', { name: 'Needs you' })).getByRole('list');
      const rows = within(list).getAllByRole('listitem');
      expect(rows).toHaveLength(3);
      expect(rows[0]).toHaveTextContent('Fix a leaking tap · nobody took it');
      expect(rows[1]).toHaveTextContent('Mount a television · waiting 3h on Alex');
      expect(rows[2]).toHaveTextContent('Repaint the hall · complaint');
      for (const row of rows)
        expect(within(row).queryAllByRole('button').length + within(row).queryAllByRole('link').length).toBe(
          1,
        );
      expect(screen.queryByText(/Founder matter/)).toBeNull();
      const open_ = within(rows[2]!).getByRole('link', { name: 'Open' });
      expect(open_).toHaveAttribute('href', '/desk/item/complaint%3Acomplaint-1');
    });

    it('gives the job to the handyman with room', async () => {
      const { calls } = renderApp({
        answers: {
          ...ME,
          ...home({ proposals: [offer()] }),
          ...answer(
            'reassignException',
            { id: 'unassigned:job-1', outcome: 'reassigned' },
            { exceptionId: 'unassigned:job-1' },
          ),
        },
        at: '/desk',
      });
      await userEvent.click(await screen.findByRole('button', { name: 'Give to Alex Tester' }));
      expect(await screen.findByText('Given to Alex Tester.')).toBeVisible();
      expect(screen.queryByRole('button', { name: /Give to/ })).toBeNull();
      const post = calls.find((call) => call.method === 'POST')!;
      expect([post.path, post.body]).toEqual([
        `/v1/desk/exceptions/${reassign}/reassign`,
        { contractorPartyId: uuid(101) },
      ]);
    });

    it('offers again when there is nobody to give it to, and says when nobody new came of it', async () => {
      const { calls } = renderApp({
        answers: {
          ...ME,
          ...home({ proposals: [offer({ reason: 'nobody_to_offer', giveTo: null })] }),
          ...answer(
            'reassignException',
            { id: 'unassigned:job-1', outcome: 'escalated' },
            { exceptionId: 'unassigned:job-1' },
          ),
        },
        at: '/desk',
      });
      expect(await screen.findByText('Fix a leaking tap · nobody to offer it to')).toBeVisible();
      await userEvent.click(screen.getByRole('button', { name: 'Offer again' }));
      expect(await screen.findByText('Nobody new to offer it to.')).toBeVisible();
      expect(calls.find((call) => call.method === 'POST')!.body).toEqual({ reoffer: true });
    });

    it('says the job is held when offering it again finds a handyman with no working days', async () => {
      renderApp({
        answers: {
          ...ME,
          ...home({ proposals: [offer({ reason: 'nobody_to_offer', giveTo: null })] }),
          ...answer(
            'reassignException',
            { id: 'unassigned:job-1', outcome: 'held' },
            { exceptionId: 'unassigned:job-1' },
          ),
        },
        at: '/desk',
      });
      await userEvent.click(await screen.findByRole('button', { name: 'Offer again' }));
      expect(await screen.findByText('Held until he opens his working days.')).toBeVisible();
    });

    it('nudges the handyman, or says he was nudged already', async () => {
      const nudge = (jobId: string): DeskHomeView['proposals'][number] => ({
        kind: 'nudge',
        jobId,
        title: 'Mount a television',
        district: null,
        handyman: { partyId: uuid(101), name: 'Alex Tester' },
        waitingSince: minutesAgo(130),
      });
      const first = renderApp({
        answers: {
          ...ME,
          ...home({ proposals: [nudge(uuid(902))] }),
          ...answer('deskNudgeHandyman', { queued: true }, { jobId: uuid(902) }),
        },
        at: '/desk',
      });
      await userEvent.click(await screen.findByRole('button', { name: 'Nudge' }));
      expect(await screen.findByText('Nudged.')).toBeVisible();
      const post = first.calls.find((call) => call.method === 'POST')!;
      expect([post.path, post.body]).toEqual([`/v1/desk/jobs/${uuid(902)}/nudge`, {}]);
      first.unmount();
      renderApp({
        answers: {
          ...ME,
          ...home({ proposals: [nudge(uuid(903))] }),
          ...answer('deskNudgeHandyman', { queued: false }, { jobId: uuid(903) }),
        },
        at: '/desk',
      });
      await userEvent.click(await screen.findByRole('button', { name: 'Nudge' }));
      expect(await screen.findByText('Already nudged this hour.')).toBeVisible();
    });

    it('words a held item by its reason', async () => {
      open({
        judgement: [
          {
            exceptionId: 'held:hold-1',
            kind: 'held',
            reason: 'refund_request',
            jobId: uuid(906),
            title: 'Fit a shelf',
            district: null,
            since: minutesAgo(30),
            assignee: 'desk',
          },
        ],
      });
      expect(await screen.findByText('Fit a shelf · refund request')).toBeVisible();
    });
  });

  describe('the team board', () => {
    const open = (view: Partial<DeskHomeView>) => openAt(view, '/desk/team');
    const team = [
      handyman(1, {
        name: 'Test Handyman Busy',
        week: week({ 0: { am: true, pm: true }, 1: { am: true }, 2: { pm: true }, 4: { off: true } }),
        bookedPercent: 75,
        bookedPence: 48_000,
        customers: [
          customer(1, {
            stage: 'scheduled',
            bookedDay: '2026-10-08',
            flag: { tone: 'amber', watch: 'late_start' },
          }),
          customer(2, {
            stage: 'in_progress',
            progress: 'on_my_way',
            flag: { tone: 'red', kind: 'complaint', exceptionId: 'complaint:c-1' },
          }),
          customer(3, { stage: 'enquiry', flag: { tone: 'amber', watch: 'customer_waiting' } }),
        ],
      }),
      handyman(2, { name: 'Test Handyman Quiet', bookedPercent: null, bookedPence: 0 }),
    ];

    it('keeps the order it was given, with each handyman’s money and week', async () => {
      open({ team });
      const board = await screen.findByRole('region', { name: 'Team' });
      expect(board).toHaveAttribute('id', 'team');
      expect(
        within(board)
          .getAllByRole('heading', { level: 3 })
          .map((h) => h.textContent),
      ).toEqual(['Test Handyman Busy', 'Test Handyman Quiet', 'Not with a handyman yet']);
      const [busy, quiet] = within(board)
        .getAllByRole('listitem')
        .filter((li) => li.classList.contains('dh-man'));
      expect(busy).toHaveTextContent('75% booked');
      expect(busy).toHaveTextContent('£480.00 this week');
      expect(quiet).toHaveTextContent('– booked');
      const days = within(busy!).getByRole('list', { name: 'Test Handyman Busy’s week' });
      expect(
        within(days)
          .getAllByRole('listitem')
          .map((li) => li.getAttribute('aria-label')),
      ).toEqual([
        'Monday: booked',
        'Tuesday: morning booked',
        'Wednesday: afternoon booked',
        'Thursday: free',
        'Friday: off',
      ]);
      const [monday, tuesday, , , friday] = within(days).getAllByRole('listitem');
      expect(monday).toHaveClass('t-booked', 'b-booked');
      expect(tuesday).toHaveClass('today');
      expect(friday).toHaveClass('off');
    });

    it('words each customer’s status and shows red and amber flags', async () => {
      open({ team });
      const board = await screen.findByRole('region', { name: 'Team' });
      const rows = within(board).getByRole('list', { name: 'Test Handyman Busy’s customers' });
      const [late, onWay, waiting] = within(rows).getAllByRole('listitem') as [
        HTMLElement,
        HTMLElement,
        HTMLElement,
      ];
      expect(late).toHaveTextContent('Job number 1');
      expect(late).toHaveTextContent('NG7 · Booked Thursday');
      expect(late).toHaveTextContent('Late start');
      expect(onWay).toHaveTextContent('On his way');
      expect(onWay).toHaveTextContent('Complaint');
      expect(onWay.querySelector('.dh-dot')).not.toBeNull();
      expect(waiting).toHaveTextContent('Enquiry');
      expect(waiting).toHaveTextContent('Customer waiting');
      expect(within(late).getByRole('link')).toHaveAttribute('href', `/jobs/${uuid(501)}`);
      expect(within(board).getByText('No live customers.')).toBeVisible();
    });

    it('folds past six customers to the flagged ones, until Show all', async () => {
      const many = Array.from({ length: 8 }, (_, index) =>
        customer(10 + index, index === 2 ? { flag: { tone: 'amber', watch: 'late_start' } } : {}),
      );
      open({ team: [handyman(1, { customers: many })] });
      const card = (await screen.findByRole('region', { name: 'Team' })).querySelector<HTMLElement>(
        '.dh-man',
      )!;
      const rows = within(card).getByRole('list', { name: 'Test Handyman 1’s customers' });
      expect(within(rows).getAllByRole('listitem')).toHaveLength(1);
      expect(rows).toHaveTextContent('Job number 12');
      await userEvent.click(within(card).getByRole('button', { name: 'Show all 8' }));
      expect(within(rows).getAllByRole('listitem')).toHaveLength(8);
      await userEvent.click(within(card).getByRole('button', { name: 'Show fewer' }));
      expect(within(rows).getAllByRole('listitem')).toHaveLength(1);
    });

    it('does not fold six customers or fewer', async () => {
      const six = Array.from({ length: 6 }, (_, index) => customer(20 + index));
      open({ team: [handyman(1, { customers: six })] });
      const card = (await screen.findByRole('region', { name: 'Team' })).querySelector<HTMLElement>(
        '.dh-man',
      )!;
      const rows = within(card).getByRole('list', { name: 'Test Handyman 1’s customers' });
      expect(within(rows).getAllByRole('listitem')).toHaveLength(6);
      expect(within(card).queryByRole('button')).toBeNull();
    });

    it('lists the jobs nobody holds in a card of their own', async () => {
      open({
        team: [handyman(1)],
        unheld: [
          customer(30, { stage: 'quoted' }),
          customer(31, {
            stage: 'accepted',
            flag: { tone: 'red', kind: 'unassigned', exceptionId: 'unassigned:x' },
          }),
        ],
      });
      const board = await screen.findByRole('region', { name: 'Team' });
      const rows = within(board).getByRole('list', { name: 'Not with a handyman yet' });
      expect(within(rows).getAllByRole('listitem')).toHaveLength(2);
      expect(rows).toHaveTextContent('Quoted');
      expect(rows).toHaveTextContent('Accepted');
      expect(rows).toHaveTextContent('Unassigned');
    });

    it('flags a job held for a handyman’s working days amber, as waiting for his days', async () => {
      open({
        team: [handyman(1)],
        unheld: [customer(32, { stage: 'quoted', flag: { tone: 'amber', watch: 'awaiting_handyman_days' } })],
      });
      const board = await screen.findByRole('region', { name: 'Team' });
      const rows = within(board).getByRole('list', { name: 'Not with a handyman yet' });
      expect(rows).toHaveTextContent('Waiting for his days');
      expect(rows).not.toHaveTextContent('Unassigned');
      expect(rows.querySelector('.dh-dot')).toBeNull();
    });
  });

  it('lists a stage’s stuck jobs first and marks them, even when the read puts them later', async () => {
    open({
      flow: flowOf({
        sent: {
          jobs: [flowJob(1, { turn: 'customer' }), flowJob(2, { stuck: true, holder: null, turn: 'you' })],
        },
      }),
    });
    await userEvent.click(await screen.findByRole('button', { name: /in Sent/ }));
    const rows = within(screen.getByRole('list', { name: 'Jobs in Sent' })).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Flow job 2');
    expect(rows[0]).toHaveTextContent('Stuck');
    expect(rows[0]).toHaveAttribute('data-stuck', 'true');
    expect(rows[1]).toHaveTextContent('Flow job 1');
    expect(rows[1]).not.toHaveTextContent('Stuck');
    expect(rows[1]).toHaveAttribute('data-stuck', 'false');
  });

  it('reaches Needs me from the count on the home', async () => {
    open({
      judgement: [
        {
          exceptionId: 'complaint:complaint-1',
          kind: 'complaint',
          reason: 'complaint',
          jobId: uuid(904),
          title: 'Repaint the hall',
          district: null,
          since: minutesAgo(30),
          assignee: 'desk',
        },
      ],
    });
    expect(await screen.findByRole('link', { name: '1 need you' })).toHaveAttribute('href', '/desk/needs');
  });

  describe('editing a handyman’s week', () => {
    it('links his name and a Working days link to his availability screen', async () => {
      openAt({ team: [handyman(1, { name: 'Test Handyman One' })] }, '/desk/team');
      const board = await screen.findByRole('region', { name: 'Team' });
      const href = `/desk/handymen/${uuid(101)}/availability`;
      expect(await within(board).findByRole('link', { name: 'Test Handyman One' })).toHaveAttribute(
        'href',
        href,
      );
      expect(within(board).getByRole('link', { name: 'Working days for Test Handyman One' })).toHaveAttribute(
        'href',
        href,
      );
      expect(within(board).getByText('Working days')).toBeVisible();
    });

    it('shows no link to a viewer who cannot open the screen', async () => {
      const { QueryClientProvider } = await import('@tanstack/react-query');
      const { ApiProvider, createQueryClient } = await import('../api/hooks');
      const { createApiClient } = await import('../api/client');
      const { fakeApi } = await import('../test/harness');
      const { fakeSignedIn } = await import('../session/fake');
      const { DeskTeam } = await import('./DeskHome');
      const answers = {
        ...answer('me', { ...meAs('operator', 'Test Operator'), capabilities: ['desk.view_all'] }),
        ...home({ team: [handyman(1, { name: 'Test Handyman One' })] }),
      };
      const api = createApiClient({ session: fakeSignedIn(), fetch: fakeApi(answers).fetch });
      render(
        <ApiProvider value={api}>
          <QueryClientProvider client={createQueryClient()}>
            <DeskTeam />
          </QueryClientProvider>
        </ApiProvider>,
      );
      expect(await screen.findByRole('heading', { level: 3, name: 'Test Handyman One' })).toBeVisible();
      expect(screen.queryByRole('link', { name: /Test Handyman One|Working days/ })).toBeNull();
    });
  });

  it('renders just the team board at /desk/team', async () => {
    const { calls } = open({ team: [handyman(1)] }, '/desk/team');
    expect(await screen.findByRole('heading', { level: 1, name: 'Team' })).toBeVisible();
    expect(screen.getByRole('region', { name: 'Team' })).toHaveTextContent('Test Handyman 1');
    expect(screen.queryByRole('region', { name: 'Jobs by stage' })).toBeNull();
    expect(calls.map((call) => call.path)).toContain('/v1/desk/home');
  });

  it('puts the home first in the desk’s sections', async () => {
    open({});
    const desk = await screen.findByRole('navigation', { name: 'Desk' });
    expect(
      within(desk)
        .getAllByRole('link')
        .slice(0, 3)
        .map((link) => link.textContent),
    ).toEqual(['Today', 'Jobs', 'Team']);
    expect(within(desk).getByRole('link', { name: 'Today' })).toHaveAttribute('aria-current', 'page');
  });
  it('renders what the desk did on its own at /desk/activity, five at a time', async () => {
    const kinds = ['scoped', 'quote_drafted', 'quote_sent', 'offered', 'booked', 'chased'] as const;
    open(
      {
        done: kinds.map((kind, index) => ({
          id: uuid(700 + index),
          at: minutesAgo(10 + index * 60),
          kind,
          jobId: uuid(800 + index),
          title: `Done job ${index}`,
          district: 'NG1',
          handymanName: kind === 'offered' || kind === 'booked' ? 'Test Handyman 1' : null,
        })),
      },
      '/desk/activity',
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'Activity' })).toBeVisible();
    const section = screen.getByRole('region', { name: 'Done for you' });
    expect(within(section).getAllByRole('listitem')).toHaveLength(5);
    expect(within(section).getByText('Offered to Test Handyman 1')).toBeVisible();
    expect(within(section).getByText('10 min ago')).toBeVisible();
    expect(within(section).queryByText('Chased the customer')).toBeNull();
    await userEvent.click(within(section).getByRole('button', { name: 'See all' }));
    expect(within(section).getAllByRole('listitem')).toHaveLength(6);
    expect(screen.queryByRole('region', { name: 'Jobs by stage' })).toBeNull();
  });
});
