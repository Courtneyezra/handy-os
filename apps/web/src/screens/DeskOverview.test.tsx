// @vitest-environment jsdom
/** Ben's one screen: what needs him in the order he works it, what moves on its own, and his team's week. */
import type { DeskLiveRow, ExceptionItem, HomeHandyman } from '@handy-os/contracts';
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

describe('the overview', () => {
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

  it('opens a card in place, slim, with buttons that say what they do and a way to the full card', async () => {
    renderApp({
      at: '/desk',
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [unassigned(20, 90, []), call] }),
        ...answer('deskHome', emptyDeskHome()),
      },
    });
    const row = await screen.findByRole('button', { name: /Replace a cracked window pane/ });
    expect(row).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(row);
    expect(row).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: 'Give it to this handyman' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Offer it round again' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Open the full card' })).toHaveAttribute(
      'href',
      `/desk/item/${encodeURIComponent(unassigned(20, 90, []).id)}`,
    );
  });

  it('lists every customer conversation in play, newest first, each opening its job or conversation', async () => {
    const row = (n: number, minutes: number, extra: Partial<DeskLiveRow>): DeskLiveRow => ({
      conversationId: uuid(60 + n),
      jobId: null,
      customerName: 'Test Customer',
      title: null,
      stage: 'new',
      quotePence: null,
      holder: 'desk',
      holderName: null,
      lastMessageAt: minutesAgo(minutes),
      lastFrom: 'customer',
      newToday: false,
      ...extra,
    });
    renderApp({
      at: '/desk',
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [] }),
        ...answer('deskHome', emptyDeskHome()),
        ...answer('deskLive', {
          at: minutesAgo(0),
          rows: [
            row(1, 2, { customerName: 'Robin Example', newToday: true }),
            row(2, 30, {
              jobId: uuid(70),
              customerName: 'Sam Example',
              title: 'Replace a kitchen worktop',
              stage: 'quote_viewed',
              quotePence: 253100,
              holder: 'handyman',
              holderName: 'Test Handyman',
              lastFrom: 'us',
            }),
          ],
        }),
      },
    });
    const lane = await screen.findByRole('region', { name: 'Moving on its own' });
    const list = await within(lane).findByRole('list', { name: 'Live now' });
    const links = within(list).getAllByRole('link');
    expect(links[0]).toHaveTextContent('New enquiry');
    expect(links[0]).toHaveTextContent('Today');
    expect(links[0]).toHaveTextContent('Robin Example');
    expect(links[0]).toHaveTextContent('AI · customer wrote');
    expect(links[0]).toHaveAttribute('href', `/desk/conversations/${uuid(61)}`);
    expect(links[1]).toHaveTextContent('Quote opened £2,531');
    expect(links[1]).toHaveTextContent('Sam Example · Replace a kitchen worktop');
    expect(links[1]).toHaveTextContent('Test Handyman · we replied');
    expect(links[1]).toHaveAttribute('href', `/jobs/${uuid(70)}`);
    expect(await screen.findByText('Nothing needs you.')).toBeVisible();
  });

  it('shows each handyman’s week, and asks for the days of one with none left', async () => {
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
    expect(within(lane).getByRole('button', { name: 'Set Craig’s days' })).toBeVisible();
    expect(within(lane).getByRole('button', { name: 'Change days' })).toBeVisible();
  });
});
