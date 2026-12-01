// @vitest-environment jsdom
/** Ben's one screen: what needs him in the order he works it, the agents' status, and his team's week. */
import type { ExceptionItem, HomeHandyman, HomeQuietQuote } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { emptyDeskHome, job, meAs, minutesAgo, unassigned, uuid } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';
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

describe('the overview', () => {
  it('shows one row for a customer with cards on two jobs, under her name', async () => {
    renderApp({
      at: '/desk',
      answers: {
        ...ME,
        ...answer('deskExceptions', {
          items: [
            { ...complaint(1, 40, 10), customerPartyId: uuid(500) },
            { ...unsent(2, 15 * 60, 11), customerPartyId: uuid(500) },
          ],
        }),
        ...answer('deskHome', emptyDeskHome()),
      },
    });
    const lane = await screen.findByRole('region', { name: 'Needs you' });
    const replies = within(lane).getByRole('list', { name: 'Customers waiting on a reply' });
    const [row, ...more] = within(replies).getAllByRole('button');
    expect(more).toEqual([]);
    expect(row).toHaveTextContent('Test Customer');
    expect(row).toHaveTextContent('+1 older card');
  });

  it('shows what needs Ben grouped in the order he works, a job’s cards folded into one row', async () => {
    renderApp({
      at: '/desk',
      answers: {
        ...ME,
        ...answer('deskExceptions', {
          items: [unassigned(20, 90, []), unsent(2, 15 * 60, 10), call, complaint(1, 40, 10)],
        }),
        ...answer('deskHome', emptyDeskHome()),
      },
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
    const lane = await screen.findByRole('region', { name: 'Needs you' });
    const groups = within(lane)
      .getAllByRole('heading', { level: 3 })
      .map((heading) => heading.textContent);
    expect(groups).toEqual([
      'Customers waiting on a reply · 1',
      'Calls to make or write up · 1',
      'Jobs nobody can take · 1',
    ]);
    const replies = within(lane).getByRole('list', { name: 'Customers waiting on a reply' });
    expect(within(replies).getAllByRole('button')).toHaveLength(1);
    expect(replies).toHaveTextContent('+1 older card');
  });

  it('opens a row as a card over the lanes, with what needs deciding and its buttons first', async () => {
    renderApp({
      at: '/desk',
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [unassigned(20, 90, []), call] }),
        ...answer('deskHome', emptyDeskHome()),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: /Replace a cracked window pane/ }));
    const card = await screen.findByRole('dialog', { name: 'Needs you' });
    expect(within(card).getByRole('button', { name: 'Give it to this handyman' })).toBeVisible();
    expect(within(card).getByRole('button', { name: 'Offer it round again' })).toBeVisible();
    await userEvent.click(within(card).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('counts what the agents have in hand, opens a count’s jobs, and leaves out what is on Ben’s list', async () => {
    const home = emptyDeskHome();
    home.flow = home.flow.map((segment) =>
      segment.stage === 'quote'
        ? {
            ...segment,
            count: 2,
            jobs: [
              {
                jobId: uuid(40),
                title: 'Hang a mirror',
                district: 'NG1',
                holder: 'Test Handyman',
                turn: 'handyman',
                stuck: false,
              },
              {
                jobId: uuid(41),
                title: 'Fix the flush',
                district: 'NG2',
                holder: null,
                turn: 'you',
                stuck: true,
              },
            ],
          }
        : segment,
    );
    renderApp({
      at: '/desk',
      answers: { ...ME, ...answer('deskExceptions', { items: [] }), ...answer('deskHome', home) },
    });
    const lane = await screen.findByRole('region', { name: 'Agent status' });
    const count = within(lane).getByRole('button', { name: /1 with a handyman/ });
    expect(count).toHaveAttribute('aria-expanded', 'false');
    expect(within(lane).queryByText('Hang a mirror')).toBeNull();
    await userEvent.click(count);
    expect(within(lane).getByRole('button', { name: /Hang a mirror/ })).toHaveTextContent(
      'Test Handyman to approve the quote',
    );
    expect(within(lane).queryByText('Fix the flush')).toBeNull();
    expect(await screen.findByText('Nothing needs you.')).toBeVisible();
  });

  it('shows each handyman’s week, flags one with no days left, and opens his card', async () => {
    const team: HomeHandyman[] = [
      {
        partyId: uuid(50),
        name: 'Test Handyman',
        week: week([false, false, false, false, false]),
        bookedPercent: 0,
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
    renderApp({
      at: '/desk',
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [] }),
        ...answer('deskHome', emptyDeskHome({ team })),
      },
    });
    const lane = await screen.findByRole('region', { name: 'Team this week' });
    expect(within(lane).getByRole('list', { name: 'Craig Example’s week' })).toBeVisible();
    expect(within(lane).getAllByLabelText('Mon: gone')).toHaveLength(2);
    const craig = within(lane).getByRole('button', { name: /Craig Example/ });
    expect(craig).toHaveTextContent('No working days left this week');
    await userEvent.click(craig);
    const card = await screen.findByRole('dialog', { name: 'Handyman' });
    expect(within(card).getByRole('tab', { name: /Diary/ })).toBeVisible();
  });
});

// The approved plan for Ben's view (quote follow-ups part 2): a quiet quote is a watched row that
// says how far they got and which follow-ups went, with nothing to decide.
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
  const show = (quietQuotes: HomeQuietQuote[]) =>
    renderApp({
      at: '/desk',
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [] }),
        ...answer('deskHome', emptyDeskHome({ quietQuotes })),
      },
    });

  it('are watched rows saying how far each got and which follow-ups went, beside nothing to do', async () => {
    show([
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
    ]);
    const watched = await screen.findByRole('region', { name: 'Quiet quotes' });
    const rows = within(watched).getAllByRole('button');
    const said = [
      "Tapped Book, didn't pay · Follow-ups 1 and 2 sent",
      'Card declined: not enough funds · Follow-up 2 and the day-3 reminder sent',
      'Never opened · No follow-ups sent',
      'Stopped: early start not agreed · Follow-up 1 sent',
      'Opened, not booked · Follow-ups 1 and 2 and the day-3 reminder sent',
      'Card declined · The day-3 reminder sent',
    ];
    expect(rows).toHaveLength(said.length);
    for (const [index, words] of said.entries()) expect(rows[index]).toHaveTextContent(words);
    expect(rows[0]).toHaveTextContent('WatchShelf fittingNG1 · Quoted Mon 5 Oct, 10:00');
    expect(watched).toHaveTextContent('Clears when they book or reply, or after 7 days.');
    expect(await screen.findByText('Nothing needs you.')).toBeVisible();

    await userEvent.click(rows[0]!);
    expect(await screen.findByRole('dialog', { name: 'Job' })).toBeVisible();
  });

  it('are not shown when there are none', async () => {
    show([]);
    expect(await screen.findByRole('region', { name: 'Team this week' })).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Quiet quotes' })).toBeNull();
  });
});
