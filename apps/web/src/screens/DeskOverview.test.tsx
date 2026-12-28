// @vitest-environment jsdom
/**
 * Ben's one screen: what needs him one card at a time in the order he works it, the Activity list and
 * the team's week. The layout is ruling 288's redesign (one column on a phone, ruling 98); one
 * customer's cards fold into one stack (the founder's instruction of 23 Nov 2026); the Activity
 * list, its tabs and the notes in it are change 1 of the approved plan for Ben's view (HAO-269).
 */
import {
  API_ROUTES,
  type DeskHomeView,
  type ExceptionItem,
  type FlowStage,
  type HomeFlowJob,
  type HomeHandyman,
  type HomeQuietQuote,
} from '@handy-os/contracts';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyDeskHome, job, meAs, minutesAgo, trail, unassigned, uuid } from '../test/fixtures';
import { answer, refusal, renderApp, type Answers } from '../test/harness';
import { pathOf } from '../api/client';
import { LIVE_REFRESH_MS } from '../api/hooks';
import { stacksOf } from './DeskOverview';

const ME = answer('me', meAs('operator', 'Test Operator'));

const complaint = (n: number, minutes: number, jobN = n): ExceptionItem => ({
  id: `complaint:${uuid(n)}`,
  kind: 'complaint',
  job: job(jobN, { title: 'Fit a new kitchen worktop' }),
  customerName: 'Test Customer',
  since: minutesAgo(minutes),
  urgency: 70,
  assignee: 'desk',
  reason: 'complaint',
  refundedPence: 0,
});
const unsent = (n: number, minutes: number, jobN: number): ExceptionItem => ({
  id: `message_unsent:${uuid(n)}`,
  kind: 'message_unsent',
  job: job(jobN, { title: 'Fit a new kitchen worktop' }),
  customerName: 'Test Customer',
  since: minutesAgo(minutes),
  urgency: 40,
  assignee: 'desk',
  reason: 'outside_window',
});
const call: ExceptionItem = {
  id: 'held:call-1',
  kind: 'held',
  job: job(30, { title: 'Clear and refix the gutter' }),
  customerName: 'Test Customer',
  since: minutesAgo(35),
  urgency: 30,
  assignee: 'desk',
  reason: 'call_fit_uncertain',
};

const week = (off: boolean[]): HomeHandyman['week'] =>
  ['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09'].map((day, index) => ({
    day,
    am: false,
    pm: false,
    off: off[index]!,
  })) as HomeHandyman['week'];

describe('stacksOf', () => {
  it('folds the cards about one job into one, newest first, in the order Ben works', () => {
    const stacks = stacksOf([unassigned(20, 90, []), unsent(2, 15 * 60, 10), call, complaint(1, 40, 10)]);
    expect(stacks.reply).toHaveLength(1);
    expect(stacks.reply[0]!.items.map((item) => item.id)).toEqual([
      complaint(1, 40, 10).id,
      unsent(2, 0, 10).id,
    ]);
    expect(stacks.call.map((stack) => stack.items[0]!.id)).toEqual([call.id]);
    expect(stacks.nobody.map((stack) => stack.items[0]!.id)).toEqual([unassigned(20, 90, []).id]);
    expect(stacks.other).toEqual([]);
  });
});

// The ask: Ben decides each quote left in draft, so Needs you lists them together.
describe('stacksOf with a quote never sent', () => {
  it('puts the customer under quotes not sent, with the card an offer left on the same job', () => {
    const offered = unassigned(20, 90, []);
    const draft: ExceptionItem = {
      id: `quote_not_sent:${uuid(5)}`,
      kind: 'held',
      job: offered.job,
      customerName: 'Test Customer',
      since: minutesAgo(1),
      urgency: 30,
      assignee: 'desk',
      reason: 'quote_not_sent',
    };
    const stacks = stacksOf([offered, draft]);
    expect(stacks.quotes.map((stack) => stack.items.map((item) => item.id))).toEqual([
      [draft.id, offered.id],
    ]);
    expect(stacks.nobody).toEqual([]);
    expect(stacks.other).toEqual([]);
    expect(stacksOf([draft]).quotes).toHaveLength(1);
  });
});

describe('stacksOf by customer', () => {
  const of = (item: ExceptionItem, customer: number): ExceptionItem => ({
    ...item,
    customerPartyId: uuid(customer),
  });

  it('folds one customer’s cards into one stack across her jobs and conversations', () => {
    const noJob: ExceptionItem = {
      id: 'held:lead-flag-1',
      kind: 'held',
      job: null,
      conversationId: uuid(71),
      customerName: 'Test Customer',
      since: minutesAgo(5),
      urgency: 30,
      assignee: 'desk',
      reason: 'lead_flag',
    };
    const stacks = stacksOf([
      of(complaint(1, 40, 10), 500),
      of(unassigned(20, 90, []), 500),
      of(noJob, 500),
      of(unsent(2, 30, 11), 501),
    ]);
    // Three cards about two jobs and a conversation with no job yet: one stack, newest first.
    expect(stacks.reply.map((stack) => stack.key)).toEqual([
      `customer:${uuid(500)}`,
      `customer:${uuid(501)}`,
    ]);
    expect(stacks.reply[0]!.items.map((item) => item.id)).toEqual([
      noJob.id,
      complaint(1, 40, 10).id,
      unassigned(20, 90, []).id,
    ]);
    // Another customer is her own stack, and nothing of the first customer's is left in another lane.
    expect(stacks.reply[1]!.items.map((item) => item.id)).toEqual([unsent(2, 30, 11).id]);
    expect(stacks.nobody).toEqual([]);
    expect(stacks.other).toEqual([]);
  });

  it('puts a refund hand-over in the reply lane, a card of its own beside a complaint', () => {
    const refund: ExceptionItem = {
      id: 'escalation:refund-1',
      kind: 'escalation',
      reason: 'refund',
      escalations: ['refund'],
      conversationId: uuid(72),
      job: null,
      customerName: 'Test Customer',
      since: minutesAgo(5),
      urgency: 87,
      assignee: 'desk',
    };
    const stacks = stacksOf([of(complaint(1, 10, 10), 500), of(refund, 501)]);
    expect(stacks.reply.map((stack) => stack.items.map((item) => item.id))).toEqual([
      [complaint(1, 10, 10).id],
      [refund.id],
    ]);
    expect(stacks.other).toEqual([]);
  });

  it('keeps the stack in the lane of its most urgent card, the first the API ranks', () => {
    // The unassigned job outranks the newer complaint: the stack is a job nobody can take.
    const stacks = stacksOf([of(unassigned(20, 90, []), 500), of(complaint(1, 10, 10), 500)]);
    expect(stacks.reply).toEqual([]);
    expect(stacks.nobody).toHaveLength(1);
    expect(stacks.nobody[0]!.items.map((item) => item.id)).toEqual([
      complaint(1, 10, 10).id,
      unassigned(20, 90, []).id,
    ]);
  });

  it('falls back to the job, then the conversation, then the card when no customer is named', () => {
    const bare = (id: string, conversationId?: string): ExceptionItem => ({
      id,
      kind: 'held',
      job: null,
      ...(conversationId ? { conversationId } : {}),
      customerName: 'Test Customer',
      since: minutesAgo(5),
      urgency: 30,
      assignee: 'desk',
      reason: 'lead_flag',
    });
    const stacks = stacksOf([
      complaint(1, 40, 10),
      unsent(2, 50, 10),
      bare('held:a', uuid(71)),
      bare('held:b', uuid(71)),
      bare('held:c'),
      bare('held:d'),
    ]);
    expect(Object.values(stacks).flatMap((group) => group.map((stack) => stack.items.length))).toEqual([
      2, 2, 1, 1,
    ]);
  });
});

const queueOf = (items: ExceptionItem[]) => answer('deskExceptions', { items });

const open = (items: ExceptionItem[], more: Answers = {}, home: DeskHomeView = emptyDeskHome()) => {
  const answers: Answers = {
    ...ME,
    ...queueOf(items),
    ...answer('deskHome', home),
    ...answer('settingProposals', { proposals: [] }),
    ...more,
  };
  return { ...renderApp({ at: '/desk', answers }), answers };
};

/** The one card in front of Ben. */
const card = () => screen.findByRole('region', { name: 'Needs you' });
const headingOf = (region: HTMLElement) => within(region).getByRole('heading', { level: 2 }).textContent;
const listed = async (name: string) =>
  within(await screen.findByRole('list', { name })).getAllByRole('listitem');
/** The cards' rows: the opening invoices stand under them whatever waits. */
const waitingRows = async () =>
  within(await screen.findByRole('list', { name: 'Waiting on you' }))
    .getAllByRole('button')
    .filter((row) => !row.textContent!.startsWith('Opening invoices'));
const activityPanel = () => screen.findByRole('region', { name: 'Activity' });
const tab = async (name: string) =>
  userEvent.click(within(await activityPanel()).getByRole('button', { name }));
const titles = (rows: HTMLElement[]) => rows.map((row) => row.querySelector('[title]')!.textContent);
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
const gasNote: ExceptionItem = {
  id: 'held:regulated-1',
  kind: 'held',
  job: null,
  conversationId: uuid(73),
  customerPartyId: uuid(503),
  customerName: 'Test Gas Customer',
  since: minutesAgo(20),
  urgency: 30,
  assignee: 'desk',
  reason: 'regulated_work',
};
const pager = () => screen.getByRole('group', { name: 'Cards' });

const reassignPath = (exceptionId: string) =>
  API_ROUTES.reassignException.path.replace(':exceptionId', encodeURIComponent(exceptionId));
const reoffer = (item: ExceptionItem) =>
  answer('reassignException', { id: item.id, outcome: 'escalated' }, { exceptionId: item.id });

const nobody = unassigned(20, 90, [trail(1)]);

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the activity panel', () => {
  it('shows one row for a customer with cards on two jobs, under her name', async () => {
    open([
      { ...complaint(1, 40, 10), customerPartyId: uuid(500) },
      { ...unsent(2, 15 * 60, 11), customerPartyId: uuid(500) },
    ]);
    const [row, ...more] = await waitingRows();
    expect(more).toEqual([]);
    expect(row).toHaveTextContent('Test Customer');
    expect(await card()).toHaveTextContent('1 older card for this customer');
  });

  it('lists what needs Ben in the order he works, a job’s cards in one row, each with its kind', async () => {
    open([nobody, unsent(2, 15 * 60, 10), call, complaint(1, 40, 10)]);
    const rows = await listed('Waiting on you');
    expect(rows.map((row) => row.textContent)).toEqual([
      'Fit a new kitchen worktopTest Customer · complaint40 min',
      'Clear and refix the gutterTest Customer · call35 min',
      'Repair the garden fenceTest Customer · nobody1h',
      'Opening invoicesMoney owed from before',
    ]);
    expect(await activityPanel()).toHaveTextContent('3 waiting on you');
  });

  it('groups what moves without him under whose turn it is, each job once', async () => {
    const home = emptyDeskHome({
      flow: flowing({
        chatting: [live(44, 'Seal the bath', { holder: null, turn: 'desk' })],
        quote: [live(40, 'Hang a mirror'), live(10, 'Fit a new kitchen worktop', { turn: 'you' })],
        sent: [live(45, 'Ease the sticking door', { holder: null, turn: 'customer' })],
        booked: [live(42, 'Paint the hall')],
      }),
    });
    open([complaint(1, 40, 10), gasNote], {}, home);
    await screen.findByRole('list', { name: 'Good to know' });
    const panel = await activityPanel();
    expect(
      within(panel)
        .getAllByRole('heading', { level: 3 })
        .map((heading) => within(heading).getByRole('button').textContent),
    ).toEqual([
      'Waiting on you2›',
      'Waiting on a handyman1›',
      'Waiting on a customer1›',
      'The desk is on it1›',
      'Booked this week1›',
      'Good to know1›',
    ]);
    expect((await listed('Waiting on a handyman'))[0]).toHaveTextContent(
      'NG1 · Test Handyman to approve the quote',
    );
    expect(titles(await listed('Waiting on a customer'))).toEqual(['Ease the sticking door']);
    expect(titles(await listed('Booked this week'))).toEqual(['Paint the hall']);
    // The note asks nothing of him: it is not counted, and no card is up for it.
    expect(panel).toHaveTextContent('1 waiting on you');
    expect(headingOf(await card())).toBe('Fit a new kitchen worktop');
    expect(screen.queryByRole('group', { name: 'Cards' })).toBeNull();
  });

  it('opens a note on the stage, closed by Got it with nothing written', async () => {
    const { calls } = open(
      [gasNote],
      answer('resolveException', { id: gasNote.id, outcome: 'resolved' }, { exceptionId: gasNote.id }),
    );
    await userEvent.click((await listed('Good to know'))[0]!.querySelector('button')!);
    const shown = await card();
    expect(headingOf(shown)).toBe('Test Gas Customer');
    expect(within(shown).queryByLabelText('How you settled it')).toBeNull();
    await userEvent.click(within(shown).getByRole('button', { name: 'Got it' }));
    expect(calls.filter((one) => one.method === 'POST').map((one) => one.body)).toEqual([
      { resolution: 'cleared' },
    ]);
  });

  it('keeps the nudge on a job waiting on a handyman', async () => {
    const home = emptyDeskHome({
      proposals: [
        {
          kind: 'nudge',
          jobId: uuid(43),
          title: 'Fix the gate latch',
          district: 'NG5',
          handyman: { partyId: uuid(51), name: 'Craig Example' },
          waitingSince: minutesAgo(50),
        },
      ],
    });
    const { calls } = open([], answer('deskNudgeHandyman', { queued: true }, { jobId: uuid(43) }), home);
    await userEvent.click(
      within(await screen.findByRole('list', { name: 'Waiting on a handyman' })).getByRole('button', {
        name: 'Nudge Craig',
      }),
    );
    expect(await screen.findByText('Nudged.')).toBeVisible();
    expect(calls).toContainEqual(
      expect.objectContaining({
        method: 'POST',
        path: API_ROUTES.deskNudgeHandyman.path.replace(':jobId', uuid(43)),
      }),
    );
  });

  it('sends a line typed in the Ask the desk box and shows the desk’s answer', async () => {
    const { calls } = open(
      [],
      answer('deskAsk', { kind: 'answer', rows: [], text: '3 customers are waiting on you.' }),
    );
    await userEvent.type(await screen.findByRole('textbox', { name: 'Ask the desk' }), 'what is waiting');
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByText('3 customers are waiting on you.')).toBeVisible();
    expect(calls).toContainEqual(
      expect.objectContaining({
        method: 'POST',
        path: API_ROUTES.deskAsk.path,
        body: { text: 'what is waiting' },
      }),
    );
  });

  it('shows a proposal as a confirm line and sends the button’s own route only on Do it', async () => {
    const conversationId = uuid(77);
    const { calls } = open([], {
      ...answer('deskAsk', {
        kind: 'proposal',
        rows: [{ label: 'Sarah Patel', partyId: uuid(78) }],
        text: 'Take over Sarah Patel’s chat?',
        proposal: {
          action: 'take_thread',
          subjectName: 'Sarah Patel',
          params: { conversationId },
          words:
            'Take over Sarah Patel’s chat: the desk stops replying until you hand it back. Nothing is sent.',
        },
      }),
      ...answer(
        'deskTakeThread',
        {
          conversationId,
          jobId: null,
          control: 'human',
          held: true,
          by: null,
          since: null,
          partyId: uuid(78),
          stop: null,
          changed: true,
        },
        { conversationId },
      ),
    });
    await userEvent.type(
      await screen.findByRole('textbox', { name: 'Ask the desk' }),
      'take over Sarah Patel',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByText(/the desk stops replying until you hand it back/)).toBeVisible();
    const takes = () =>
      calls.filter(
        (call) => call.path === API_ROUTES.deskTakeThread.path.replace(':conversationId', conversationId),
      );
    expect(takes()).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Do it' }));
    expect(await screen.findByText('Done.')).toBeVisible();
    expect(takes()).toHaveLength(1);
  });

  it('sends nothing when Ben cancels a proposal', async () => {
    const { calls } = open(
      [],
      answer('deskAsk', {
        kind: 'proposal',
        rows: [],
        text: 'x',
        proposal: {
          action: 'take_thread',
          subjectName: 'Sarah Patel',
          params: { conversationId: uuid(77) },
          words: 'Take over Sarah Patel’s chat.',
        },
      }),
    );
    await userEvent.type(
      await screen.findByRole('textbox', { name: 'Ask the desk' }),
      'take over Sarah Patel',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('button', { name: 'Do it' })).toBeNull();
    expect(calls.filter((call) => call.path.includes('/take'))).toHaveLength(0);
  });

  it('remembers the tab and the sort in this browser', async () => {
    const first = open([nobody]);
    await userEvent.selectOptions(
      within(await activityPanel()).getByRole('combobox', { name: 'Sort by' }),
      'Newest first',
    );
    await tab('Stage');
    first.unmount();
    open([nobody]);
    const panel = await activityPanel();
    expect(within(panel).getByRole('button', { name: 'Stage' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(panel).getByRole('combobox', { name: 'Sort by' })).toHaveValue('newest');
  });

  it('changes tab and sort when the browser’s storage is shut', async () => {
    const shut = () => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    };
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(shut);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(shut);
    open([nobody]);
    const panel = await activityPanel();
    expect(within(panel).getByRole('button', { name: 'Whose turn' })).toHaveAttribute('aria-pressed', 'true');
    await tab('Latest');
    expect(within(panel).getByText('Sorted by Newest first')).toBeVisible();
    expect(within(panel).queryByRole('combobox')).toBeNull();
  });

  it('shows eight of a long group until he asks for the rest, and folds a group', async () => {
    const home = emptyDeskHome({
      flow: flowing({ booked: Array.from({ length: 11 }, (_, n) => live(60 + n, `Booked job ${n + 10}`)) }),
    });
    open([], {}, home);
    expect(await listed('Booked this week')).toHaveLength(8);
    await userEvent.click(screen.getByRole('button', { name: 'Show all 11' }));
    expect(await listed('Booked this week')).toHaveLength(11);
    const header = screen.getByRole('button', { name: /^Booked this week/ });
    await userEvent.click(header);
    expect(header).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('list', { name: 'Booked this week' })).toBeNull();
  });

  it('opens a latest row’s job, and says how far back the list goes', async () => {
    const home = emptyDeskHome({
      done: [
        {
          id: uuid(47),
          at: '2026-10-06T08:00:00.000Z',
          kind: 'arrived',
          jobId: uuid(46),
          title: 'Fix the gate latch',
          district: 'NG5',
          handymanName: 'Craig Example',
        },
      ],
      doneSince: '2026-10-05T09:00:00.000Z',
    });
    open([], {}, home);
    await tab('Latest');
    const panel = await activityPanel();
    expect(panel).toHaveTextContent('Goes back to Mon 5 Oct, 10:00. Older activity is not listed.');
    await userEvent.click(within(panel).getByRole('button', { name: /Craig Example arrived/ }));
    expect(await screen.findByRole('region', { name: 'Job' })).toBeVisible();
  });
});

describe('the card stack', () => {
  it('puts up one card at a time, the first in Ben’s order, and pages round them', async () => {
    open([nobody, complaint(1, 40, 10)]);
    expect(headingOf(await card())).toBe('Fit a new kitchen worktop');
    expect(screen.getAllByRole('region', { name: 'Needs you' })).toHaveLength(1);
    expect(pager()).toHaveTextContent('1 / 2');
    const next = within(pager()).getByRole('button', { name: 'Next card' });
    await userEvent.click(next);
    expect(headingOf(await card())).toBe('Repair the garden fence');
    expect(pager()).toHaveTextContent('2 / 2');
    await userEvent.click(next);
    expect(pager()).toHaveTextContent('1 / 2');
    await userEvent.click(within(pager()).getByRole('button', { name: 'Previous card' }));
    expect(headingOf(await card())).toBe('Repair the garden fence');
  });

  it('opens a row’s card on the stage, its buttons posting the routes they always posted', async () => {
    const { calls } = open([complaint(1, 40, 10), nobody], reoffer(nobody));
    await userEvent.click(await screen.findByRole('button', { name: /Repair the garden fence/ }));
    const shown = await card();
    expect(headingOf(shown)).toBe('Repair the garden fence');
    expect(shown).toHaveFocus();
    const assign = within(shown).getByRole('button', { name: 'Give it to this handyman' });
    expect(assign).toBeDisabled();
    await userEvent.selectOptions(within(shown).getByLabelText('Handyman'), uuid(901));
    await userEvent.click(assign);
    await userEvent.click(within(shown).getByRole('button', { name: 'Offer it round again' }));
    expect(calls.filter((one) => one.method === 'POST').map(({ path, body }) => ({ path, body }))).toEqual([
      { path: reassignPath(nobody.id), body: { contractorPartyId: uuid(901) } },
      { path: reassignPath(nobody.id), body: { reoffer: true } },
    ]);
  });

  it('opens the row he pressed even while the settings are still being read', async () => {
    let settle: (view: unknown) => void = () => {};
    const settings = new Promise((resolve) => (settle = resolve));
    open([complaint(1, 40, 10), nobody], {
      [API_ROUTES.settingProposals.path]: settings,
    });
    await userEvent.click((await waitingRows())[1]!);
    settle({ proposals: [] });
    expect(headingOf(await card())).toBe('Repair the garden fence');
    expect(pager()).toHaveTextContent('2 / 2');
  });

  it('puts a card aside, brings up the next, and brings it back from its row', async () => {
    const { calls } = open([complaint(1, 40, 10), nobody]);
    await userEvent.click(within(await card()).getByRole('button', { name: 'Put aside' }));
    expect(headingOf(await card())).toBe('Repair the garden fence');
    expect(screen.queryByRole('group', { name: 'Cards' })).toBeNull();
    // Putting a card away decides nothing, and its row stays.
    expect(calls.every((one) => one.method === 'GET')).toBe(true);
    const rows = await waitingRows();
    expect(rows).toHaveLength(2);
    await userEvent.click(rows[0]!);
    expect(headingOf(await card())).toBe('Fit a new kitchen worktop');
    expect(pager()).toHaveTextContent('1 / 2');
  });

  it('keeps the card Ben is on when something new arrives ahead of it, and marks the new one', async () => {
    const { answers } = open([nobody], reoffer(nobody));
    const before = await card();
    Object.assign(answers, queueOf([call, nobody]));
    // Acting on a card reads the queue again.
    await userEvent.click(within(before).getByRole('button', { name: 'Offer it round again' }));
    const fresh = await screen.findByRole('button', { name: '1 new' });
    expect(headingOf(await card())).toBe('Repair the garden fence');
    expect(pager()).toHaveTextContent('2 / 2');
    await userEvent.click(fresh);
    expect(headingOf(await card())).toBe('Clear and refix the gutter');
    expect(screen.queryByRole('button', { name: '1 new' })).toBeNull();
  });

  it('holds a resolved card’s place until Ben moves on, then shows the brief', async () => {
    const { answers } = open([nobody], reoffer(nobody));
    const before = await card();
    Object.assign(answers, queueOf([]));
    await userEvent.click(within(before).getByRole('button', { name: 'Offer it round again' }));
    expect(await screen.findByText('Done. Nothing more needs you here.')).toBeVisible();
    expect(headingOf(await card())).toBe('Repair the garden fence');
    await userEvent.click(screen.getByRole('button', { name: 'Show the morning brief' }));
    expect(screen.getByRole('region', { name: "This morning's brief" })).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Needs you' })).toBeNull();
  });

  it('shows the morning brief when no card is up', async () => {
    open(
      [],
      answer('deskBrief', {
        available: true,
        day: '2026-10-06',
        needsYou: 0,
        runningFine: 37,
        lines: [],
        overnight: { enquiries: 3, scoped: 3, waiting: 0 },
        today: { jobs: 2, everyOneHasAHandyman: true },
        items: [],
      }),
    );
    const brief = await screen.findByRole('region', { name: "This morning's brief" });
    expect(await within(brief).findByRole('heading', { name: 'Morning, Test' })).toBeVisible();
    expect(within(brief).getByRole('img', { name: '100% of the work is running without you' })).toBeVisible();
    expect(brief).toHaveTextContent(
      '3 new enquiries overnight, all handled. 2 jobs on today, all covered. Nothing needs you right now.',
    );
  });

  // The approved desk layout: Chat only reads until it can be answered from there; taking it over is under More.
  it('opens the chat beside the card to read, takes it over under More, and Escape shuts the chat alone', async () => {
    const worktop = complaint(1, 40, 10);
    const conversationId = uuid(61);
    const thread = {
      conversationId,
      jobId: worktop.job!.jobId,
      control: 'desk' as const,
      held: false,
      by: null,
      since: null,
      partyId: uuid(500),
      stop: null,
    };
    const { calls } = open([worktop], {
      ...answer('deskJobThread', thread, { jobId: worktop.job!.jobId }),
      ...answer(
        'deskThread',
        {
          ...thread,
          messages: [
            {
              id: 'turn-worktop',
              at: minutesAgo(40),
              direction: 'inbound',
              writer: { kind: 'customer', name: 'Test' },
              body: 'The invented worktop has a chip in it.',
            },
          ],
        },
        { conversationId },
      ),
      ...answer(
        'deskTakeThread',
        { ...thread, control: 'human', held: true, by: 'Test Operator', since: minutesAgo(0), changed: true },
        { conversationId },
      ),
    });
    const toggle = within(await card()).getByRole('button', { name: 'Chat' });
    expect(screen.queryByRole('complementary')).toBeNull();
    await userEvent.click(toggle);
    const side = screen.getByRole('complementary', { name: 'Conversation with Test Customer' });
    expect(await within(side).findByText('The invented worktop has a chip in it.')).toBeVisible();
    expect(await card()).toBeVisible();
    expect(within(side).queryByRole('button', { name: /Take over/ })).toBeNull();
    await userEvent.click(within(await card()).getByRole('button', { name: 'More' }));
    await userEvent.click(await within(await card()).findByRole('button', { name: 'Take over the chat' }));
    expect(calls).toContainEqual(
      expect.objectContaining({
        method: 'POST',
        path: API_ROUTES.deskTakeThread.path.replace(':conversationId', conversationId),
      }),
    );
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(headingOf(await card())).toBe('Fit a new kitchen worktop');
  });
});

describe('the team panel', () => {
  it('shows each handyman’s week, flags one with no days left, and opens them on the Team tab', async () => {
    const team: HomeHandyman[] = [
      {
        partyId: uuid(50),
        name: 'Test Handyman',
        week: week([false, false, false, false, false]),
        bookedPercent: 40,
        bookedPence: 0,
        customers: [],
      },
      {
        partyId: uuid(51),
        name: 'Craig Example',
        // Monday was open; it is gone. Nothing open from today.
        week: week([false, true, true, true, true]),
        bookedPercent: 0,
        bookedPence: 0,
        customers: [],
      },
    ];
    const { path } = open([nobody], {}, emptyDeskHome({ team }));
    const panel = await screen.findByRole('region', { name: 'Team this week' });
    expect(await within(panel).findByRole('list', { name: 'Craig Example’s week' })).toBeVisible();
    expect(within(panel).getAllByLabelText('Mon: gone')).toHaveLength(2);
    expect(panel).toHaveTextContent('1 working this week');
    expect(within(panel).getByRole('button', { name: /Test Handyman/ })).toHaveTextContent('40%');
    const craig = within(panel).getByRole('button', { name: /Craig Example/ });
    expect(craig).toHaveTextContent('No working days left this week');
    await userEvent.click(craig);
    expect(path()).toBe(`/desk/team/${uuid(51)}`);
    const views = screen.getByRole('navigation', { name: 'Desk views' });
    expect(within(views).getByRole('link', { name: 'Team' })).toHaveAttribute('aria-current', 'page');
  });
});

describe('on a phone', () => {
  // One column at a time (ruling 98): the card first, each panel behind its header.
  beforeEach(() =>
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 899.98px)',
      addEventListener() {},
      removeEventListener() {},
    })),
  );

  it('shows the card first and opens one panel at a time in its place', async () => {
    open([complaint(1, 40, 10), nobody]);
    expect(headingOf(await card())).toBe('Fit a new kitchen worktop');
    expect(screen.queryByRole('region', { name: 'Activity' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Team this week' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /^Activity\s*2 waiting/ }));
    expect(screen.getByRole('region', { name: 'Activity' })).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Needs you' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Team this week' })).toBeNull();
    await userEvent.click((await waitingRows())[1]!);
    expect(headingOf(await card())).toBe('Repair the garden fence');
    expect(screen.queryByRole('region', { name: 'Activity' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /^Team/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Back to cards' }));
    expect(headingOf(await card())).toBe('Repair the garden fence');
  });
});

describe('the top bar', () => {
  const labels = (within_: HTMLElement) =>
    within(within_)
      .getAllByRole('link')
      .map((link) => link.textContent);
  const OUTSIDE = [
    'The week',
    'Who books',
    'Settings',
    'Scoreboard',
    'CIS return',
    'Quote page',
    'Feed',
    'Config',
    'Evals',
    'Autonomy',
    'Review',
    'Metrics',
    'Stuck work',
  ];

  // Ruling 290: the gear's Settings is the desk's one menu, and the pages outside the desk are the
  // founder's, listed under The business.
  it.each([
    ['operator', ['Calendar and offers', 'Knowledge base', 'Erase a person'], ['Review']],
    ['admin', ['Knowledge base', 'Erase a person'], ['Settings', 'Review']],
    ['owner', ['Calendar and offers', 'Knowledge base', 'Erase a person'], OUTSIDE],
  ] as const)(
    'opens Settings from the gear, listing only what an %s may open',
    async (role, pages, outside) => {
      const { path } = open([], answer('me', meAs(role)));
      await userEvent.click(await screen.findByRole('link', { name: 'Settings' }));
      expect(path()).toBe('/desk/settings');
      const menu = await screen.findByRole('navigation', { name: 'Settings' });
      const business = within(menu).queryByRole('group', { name: 'The business' });
      expect(business ? labels(business) : []).toEqual(outside);
      expect(labels(menu)).toEqual([...pages, ...outside]);
      expect(screen.getByRole('button', { name: 'Sign out' })).toBeVisible();
      await userEvent.click(
        within(screen.getByRole('region', { name: 'Settings' })).getByRole('button', { name: 'Close' }),
      );
      expect(path()).toBe('/desk');
    },
  );

  it('is dark until Ben asks for light colours in Settings, and remembers which', async () => {
    const first = open([]);
    await screen.findByRole('heading', { level: 1, name: 'Today' });
    const theme = () => document.querySelector('.hs-bens-desk')!.getAttribute('data-theme');
    expect(theme()).toBe('dark');
    await userEvent.click(screen.getByRole('link', { name: 'Settings' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Light colours' }));
    expect(theme()).toBe('light');
    first.unmount();
    open([]);
    await screen.findByRole('heading', { level: 1, name: 'Today' });
    expect(theme()).toBe('light');
  });
});

// The approved plan for Ben's view (quote follow-ups part 2): a quiet quote says how far they got
// and which follow-ups went, with nothing to decide; HAO-269 lists it as waiting on the customer.
describe('the quiet quotes', () => {
  const quiet = (
    n: number,
    title: string,
    over: Pick<HomeQuietQuote, 'reach' | 'stop' | 'followUps'>,
  ): HomeQuietQuote => ({
    jobId: uuid(n),
    title,
    district: 'NG1',
    quotedAt: '2026-10-05T09:00:00.000Z',
    ...over,
  });
  it('say how far each got and which follow-ups went, waiting on the customer', async () => {
    const quietQuotes = [
      quiet(60, 'Shelf fitting', { reach: 'book', stop: null, followUps: ['first', 'second'] }),
      quiet(61, 'Bathroom sealant', {
        reach: 'book',
        stop: { step: 'card_declined', reason: 'insufficient_funds' },
        followUps: ['second', 'day_three'],
      }),
      quiet(62, 'Fence panel repair', { reach: 'unopened', stop: null, followUps: [] }),
      quiet(63, 'Dripping tap', {
        reach: 'book',
        stop: { step: 'book_blocked', reason: 'early_start' },
        followUps: ['first'],
      }),
      quiet(64, 'Curtain rail', {
        reach: 'opened',
        stop: null,
        followUps: ['first', 'second', 'day_three'],
      }),
      quiet(65, 'Door handle', {
        reach: 'book',
        stop: { step: 'card_declined', reason: 'declined' },
        followUps: ['day_three'],
      }),
    ];
    const sent = quietQuotes.map((quote, index) =>
      live(60 + index, quote.title, {
        holder: null,
        turn: 'customer',
        waitingSince: minutesAgo(600 - index),
      }),
    );
    open([], {}, emptyDeskHome({ quietQuotes, flow: flowing({ sent }) }));
    const rows = await listed('Waiting on a customer');
    const said = [
      "Tapped Book, didn't pay · Follow-ups 1 and 2 sent",
      'Card declined: not enough funds · Follow-up 2 and the day-3 reminder sent',
      'Never opened · No follow-ups sent',
      'Stopped: early start not agreed · Follow-up 1 sent',
      'Opened, not booked · Follow-ups 1 and 2 and the day-3 reminder sent',
      'Card declined · The day-3 reminder sent',
    ];
    expect(rows).toHaveLength(said.length);
    for (const [index, words] of said.entries()) expect(rows[index]).toHaveTextContent(`NG1 · ${words}`);
    expect(screen.getByText('Nothing needs you.')).toBeVisible();

    await userEvent.click(within(rows[0]!).getByRole('button'));
    expect(await screen.findByRole('region', { name: 'Job' })).toBeVisible();
  });

  it('list nobody as waiting on the customer when there are none', async () => {
    open([]);
    expect(await screen.findByText('0 working this week')).toBeVisible();
    expect(await screen.findByText('Nothing needs you.')).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Waiting on a customer' })).toBeNull();
  });
});

// The report that "Could not load what needs you" came up most of the time, that Team stayed empty
// and that Activity held nothing (2 Dec 2026).
describe('the desk’s sections when a read fails', () => {
  const refresh = () => act(() => vi.advanceTimersByTimeAsync(LIVE_REFRESH_MS + 1_000));
  const asked = (calls: { path: string }[], key: 'deskExceptions' | 'deskHome') =>
    calls.filter((one) => one.path === API_ROUTES[key].path).length;
  const activity = () => screen.getByRole('region', { name: 'Activity' });
  const booked = emptyDeskHome({ flow: flowing({ booked: [live(42, 'Paint the hall')] }) });

  afterEach(() => vi.useRealTimers());

  it('keeps what loaded in Needs you, Team and Activity when a refresh fails', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { calls, answers } = open([nobody], {}, booked);
    await waitingRows();
    await screen.findByRole('list', { name: 'Booked this week' });
    const before = [asked(calls, 'deskExceptions'), asked(calls, 'deskHome')];
    answers[API_ROUTES.deskExceptions.path] = refusal(500, 'internal');
    answers[API_ROUTES.deskHome.path] = refusal(500, 'internal');
    await refresh();
    expect(asked(calls, 'deskExceptions')).toBeGreaterThan(before[0]!);
    expect(asked(calls, 'deskHome')).toBeGreaterThan(before[1]!);
    expect(await waitingRows()).toHaveLength(1);
    expect(activity()).toHaveTextContent('Paint the hall');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says Activity is loading while its first read is on the way', async () => {
    open([nobody], { [API_ROUTES.deskHome.path]: new Promise(() => {}) });
    expect(
      await within(await screen.findByRole('region', { name: 'Activity' })).findByRole('status'),
    ).toHaveTextContent('Loading the activity');
  });

  it('says Activity could not load, and asks again on Try again', async () => {
    const { answers } = open([nobody], { [API_ROUTES.deskHome.path]: refusal(500, 'internal') });
    const failed = await within(await screen.findByRole('region', { name: 'Activity' })).findByRole('alert');
    expect(failed).toHaveTextContent('Could not load the activity.');
    Object.assign(answers, answer('deskHome', booked));
    await userEvent.click(within(failed).getByRole('button', { name: 'Try again' }));
    expect(await within(activity()).findByText('Paint the hall')).toBeVisible();
  });
});

// Intent: the reported defect that cleared desk cards come back.
describe('a card Ben put aside stays aside unless something newer arrives', () => {
  const customers = (n: number, item: ExceptionItem): ExceptionItem => ({
    ...item,
    customerPartyId: uuid(n),
  });

  it('after the page is loaded again', async () => {
    const worktop = complaint(1, 40, 10);
    const first = open([worktop, nobody]);
    await userEvent.click(within(await card()).getByRole('button', { name: 'Put aside' }));
    expect(headingOf(await card())).toBe('Repair the garden fence');
    first.unmount();
    open([worktop, nobody]);
    expect(headingOf(await card()), 'the card put aside is back').toBe('Repair the garden fence');
  });

  it('control: after the queue is read again with nothing changed', async () => {
    const worktop = complaint(1, 40, 10);
    open([worktop, nobody], reoffer(nobody));
    await userEvent.click(within(await card()).getByRole('button', { name: 'Put aside' }));
    await userEvent.click(within(await card()).getByRole('button', { name: 'Offer it round again' }));
    await act(() => new Promise((done) => setTimeout(done, 200)));
    expect(screen.queryByRole('group', { name: 'Cards' })).toBeNull();
  });

  it('after Ben leaves Today and comes back', async () => {
    open([complaint(1, 40, 10), nobody]);
    await userEvent.click(within(await card()).getByRole('button', { name: 'Put aside' }));
    expect(headingOf(await card())).toBe('Repair the garden fence');
    await userEvent.click(
      screen.getAllByRole('link').find((link) => link.getAttribute('href') === '/desk/activity')!,
    );
    await userEvent.click(screen.getAllByRole('link').find((link) => link.getAttribute('href') === '/desk')!);
    expect(headingOf(await card()), 'the card put aside is back').toBe('Repair the garden fence');
  });

  // The controls: what is new on a card put aside brings it back.
  const worktop = () => customers(500, complaint(1, 40, 10));
  it.each<[string, () => ExceptionItem[]]>([
    ['another card for that customer', () => [worktop(), customers(500, unsent(2, 45, 10))]],
    ['a message from that customer', () => [{ ...worktop(), customerHeardAt: minutesAgo(1) }]],
    ['the same card raised again', () => [{ ...worktop(), since: minutesAgo(1) }]],
  ])('comes back with %s', async (_name, later) => {
    const first = open([worktop(), nobody]);
    await userEvent.click(within(await card()).getByRole('button', { name: 'Put aside' }));
    expect(headingOf(await card())).toBe('Repair the garden fence');
    first.unmount();
    open([...later(), nobody]);
    await card();
    expect(within(pager()).getByText('1 / 2')).toBeVisible();
    expect(headingOf(await card())).toBe('Fit a new kitchen worktop');
  });

  it('until its row is pressed, which brings it back for good', async () => {
    const items = [complaint(1, 40, 10), nobody];
    const first = open(items);
    await userEvent.click(within(await card()).getByRole('button', { name: 'Put aside' }));
    await userEvent.click((await waitingRows())[0]!);
    expect(headingOf(await card())).toBe('Fit a new kitchen worktop');
    first.unmount();
    open(items);
    expect(headingOf(await card())).toBe('Fit a new kitchen worktop');
  });

  it('after the newest of that customer’s cards clears and only the older one is left', async () => {
    const older = customers(500, complaint(1, 40, 10));
    const newest = customers(500, unsent(2, 5, 10));
    const other = customers(501, nobody);
    const { answers } = open([older, newest, other], reoffer(nobody));
    const front = await card();
    await userEvent.click(within(front).getByRole('button', { name: 'Put aside' }));
    const shown = await card();
    expect(headingOf(shown)).toBe('Repair the garden fence');
    expect(screen.queryByRole('group', { name: 'Cards' })).toBeNull();
    // The newest clears itself; nothing arrives.
    Object.assign(answers, queueOf([older, other]));
    await userEvent.click(within(shown).getByRole('button', { name: 'Offer it round again' }));
    await act(() => new Promise((done) => setTimeout(done, 200)));
    expect(
      screen.queryByRole('group', { name: 'Cards' }),
      'the card put aside is back in the pile',
    ).toBeNull();
  });
});

// Intent (HAO-544, part 2): Ben has a list of customers to ring on his Today screen. Ring places the
// call from the customer's conversation and then records that he rang; No need records that alone.
describe("Ben's ring list", () => {
  const conversationId = uuid(61);
  const versionId = uuid(62);
  const ring = {
    versionId,
    jobId: uuid(63),
    conversationId,
    title: 'Loft boarding',
    totalPence: 142_000,
    reach: 'book' as const,
    quotedAt: minutesAgo(300),
    dueAt: minutesAgo(30),
    spoke: true,
    lines: ['Board the loft', 'Fit a hatch'],
    chat: [{ from: 'customer' as const, at: minutesAgo(200), text: 'Can you do Thursday?' }],
    call: 'They want it done before Christmas.',
  };
  const withRing = () => ({ ...emptyDeskHome(), rings: [ring] });

  it('shows the price, how far they got and that they already spoke to us, with the three ways to answer', async () => {
    open([], {}, withRing());
    const list = await screen.findByRole('region', { name: 'Customers to ring' });
    expect(list).toHaveTextContent('Loft boarding');
    expect(list).toHaveTextContent('£1420.00');
    expect(list).toHaveTextContent('tapped Book and did not pay');
    expect(list).toHaveTextContent('already spoken to us');
    expect(within(list).getByRole('link', { name: 'Change the quote' })).toHaveAttribute(
      'href',
      `/desk/jobs/${ring.jobId}/manual-quote`,
    );
  });

  it('places the call from the conversation, then records that Ben rang', async () => {
    const { calls } = open(
      [],
      {
        ...answer('deskLeadCall', { bridgeId: uuid(64), status: 'ringing_assignee' }, { conversationId }),
        ...answer('deskRingResolve', { status: 'closed' }, { versionId }),
      },
      withRing(),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Ring' }));
    await vi.waitFor(() =>
      expect(calls.filter((call) => call.method === 'POST').map((call) => call.path)).toEqual([
        pathOf('deskLeadCall', { conversationId }),
        pathOf('deskRingResolve', { versionId }),
      ]),
    );
  });

  it('shows the quote lines, the chat and the earlier call, and opens the job', async () => {
    open([], {}, withRing());
    const list = await screen.findByRole('region', { name: 'Customers to ring' });
    expect(list).toHaveTextContent('Board the loft');
    expect(list).toHaveTextContent('Customer: Can you do Thursday?');
    expect(list).toHaveTextContent('They want it done before Christmas.');
    expect(within(list).getByRole('link', { name: 'Open the job' })).toHaveAttribute(
      'href',
      `/jobs/${ring.jobId}`,
    );
  });

  it('keeps the item and records nothing when the call is refused', async () => {
    const { calls } = open(
      [],
      { [`POST ${pathOf('deskLeadCall', { conversationId })}`]: refusal(503, 'unavailable') },
      withRing(),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Ring' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That did not go through');
    expect(calls.filter((call) => call.method === 'POST').map((call) => call.path)).toEqual([
      pathOf('deskLeadCall', { conversationId }),
    ]);
  });

  it('records no need without placing a call', async () => {
    const { calls } = open([], answer('deskRingResolve', { status: 'closed' }, { versionId }), withRing());
    await userEvent.click(await screen.findByRole('button', { name: 'No need' }));
    await vi.waitFor(() =>
      expect(calls.filter((call) => call.method === 'POST').map((call) => call.path)).toEqual([
        pathOf('deskRingResolve', { versionId }),
      ]),
    );
  });

  it('shows no list when nobody is to be rung', async () => {
    open([]);
    await screen.findByRole('heading', { level: 1, name: 'Today' });
    expect(screen.queryByRole('region', { name: 'Customers to ring' })).toBeNull();
  });
});
