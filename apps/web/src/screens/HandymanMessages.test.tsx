// @vitest-environment jsdom
import type { HandymanConversation } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { job, meAs, minutesAgo, offerCard } from '../test/fixtures';
import { answer, refusal, renderApp } from '../test/harness';

const ME = answer('me', meAs('contractor'));
const WORK = answer('handymanWork', { offers: [offerCard(1)], toApprove: [], quoted: [], booked: [] });
const JOB = '00000000-0000-4000-8000-000000000004';
const row = (over: Partial<HandymanConversation> = {}): HandymanConversation => ({
  jobId: JOB,
  customerName: 'Alex Sample',
  title: 'Fix the tap',
  area: 'NG5',
  photoUrl: null,
  needsReply: true,
  lastMessage: {
    id: '00000000-0000-4000-8000-000000000701',
    at: minutesAgo(20),
    direction: 'in',
    from: 'customer',
    body: 'The side gate is unlocked.',
    status: 'received',
  },
  ...over,
});

describe('Messages inbox', () => {
  it('opens from the sticky bar and shows an honest empty state without a badge', async () => {
    const { path } = renderApp({
      at: '/work',
      answers: { ...ME, ...WORK, ...answer('handymanInbox', { conversations: [] }) },
    });
    const bar = await screen.findByRole('navigation', { name: 'Your app' });
    await userEvent.click(within(bar).getByRole('link', { name: 'Messages' }));
    expect(await screen.findByText('No conversations yet')).toBeInTheDocument();
    expect(path()).toBe('/messages');
    expect(within(bar).getByRole('link', { name: 'Messages' })).toHaveAttribute('aria-current', 'page');
    expect(within(bar).queryByLabelText(/need a reply/)).not.toBeInTheDocument();
    expect(screen.queryByText('Ben at Handy')).not.toBeInTheDocument();
  });

  it('shows reply groups, real previews and badges, and returns from the job thread to Messages', async () => {
    const first = row();
    const second = row({
      jobId: '00000000-0000-4000-8000-000000000005',
      customerName: 'Jordan Sample',
      photoUrl: 'https://example.invalid/job-photo.jpg',
      needsReply: false,
      lastMessage: {
        ...first.lastMessage,
        direction: 'out',
        from: 'handyman',
        body: 'See you shortly.',
        status: 'sent',
      },
    });
    const { path } = renderApp({
      at: '/messages',
      answers: {
        ...ME,
        ...WORK,
        ...answer('handymanInbox', { conversations: [first, second] }),
        ...answer(
          'handymanThread',
          {
            jobId: JOB,
            customerName: first.customerName,
            banner: 'Through the Handy number',
            window: { state: 'open', channel: 'sms', opensUntil: null, notice: null },
            presets: [],
            messages: [first.lastMessage],
            events: [],
          },
          { jobId: JOB },
        ),
      },
    });
    const needs = await screen.findByRole('region', { name: 'Needs a reply' });
    expect(needs).toHaveTextContent('Alex Sample');
    expect(needs).toHaveTextContent('Fix the tap · NG5');
    expect(screen.getByRole('region', { name: 'Everything else' })).toHaveTextContent(
      'You: See you shortly.',
    );
    expect(screen.getByRole('presentation')).toHaveAttribute('src', second.photoUrl);
    const bar = screen.getByRole('navigation', { name: 'Your app' });
    expect(within(bar).getByLabelText('1 need you')).toHaveTextContent('1');
    expect(within(bar).getByLabelText('1 need a reply')).toHaveTextContent('1');
    expect(screen.queryByLabelText('Unread')).not.toBeInTheDocument();
    await userEvent.click(within(needs).getByRole('link'));
    expect(await screen.findByText('Through the Handy number')).toBeInTheDocument();
    expect(within(bar).getByRole('link', { name: /Messages/ })).toHaveAttribute('aria-current', 'page');
    await userEvent.click(screen.getByRole('link', { name: 'Back to Messages' }));
    expect(path()).toBe('/messages');
  });

  it('offers retry on failure and omits an unknown count', async () => {
    renderApp({
      at: '/messages',
      answers: { ...ME, ...WORK, '/v1/handyman/messages': refusal(500, 'internal') },
    });
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
    const bar = screen.getByRole('navigation', { name: 'Your app' });
    expect(within(bar).queryByLabelText(/need a reply/)).not.toBeInTheDocument();
  });

  it('counts current offers and quotes, excludes expired offers, and opens My work from the account', async () => {
    const expired = offerCard(2, { expiresAt: minutesAgo(1) });
    const quote = { ...job(3), customerName: 'Test Customer', assignedAt: minutesAgo(30) };
    const { path } = renderApp({
      at: '/messages',
      answers: {
        ...ME,
        ...answer('handymanWork', {
          offers: [offerCard(1), expired],
          toApprove: [quote],
          quoted: [],
          booked: [],
        }),
        ...answer('handymanInbox', { conversations: [] }),
      },
    });
    expect(await screen.findByText('No conversations yet')).toBeInTheDocument();
    expect(screen.getByLabelText('2 need you')).toHaveTextContent('2');
    await userEvent.click(screen.getByRole('button', { name: 'Your account: profile and sign out' }));
    const account = screen.getByRole('dialog');
    expect(within(account).queryByText('Profile and picks')).not.toBeInTheDocument();
    await userEvent.click(within(account).getByRole('link', { name: 'My work' }));
    expect(await screen.findByRole('heading', { name: 'My work' })).toBeInTheDocument();
    expect(path()).toBe('/work');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('is unavailable to the desk and customer without asking for the inbox', async () => {
    for (const role of ['operator', 'customer'] as const) {
      const { calls, unmount } = renderApp({ at: '/messages', answers: answer('me', meAs(role)) });
      expect(await screen.findByText('There is nothing at this address')).toBeInTheDocument();
      expect(calls.map((call) => call.path)).toEqual(['/v1/me']);
      unmount();
    }
  });

  it('opens the quote check from the card of a customer whose quote is drafted', async () => {
    const drafted = row({ needsReply: false, quoteToCheck: true });
    const other = row({
      jobId: '00000000-0000-4000-8000-000000000005',
      customerName: 'Jordan Sample',
      needsReply: false,
    });
    renderApp({
      at: '/messages',
      answers: { ...ME, ...WORK, ...answer('handymanInbox', { conversations: [drafted, other] }) },
    });
    const open = await screen.findByRole('link', { name: /Your quote to Alex Sample is drafted/ });
    expect(open).toHaveTextContent('Open quote');
    expect(open).toHaveAttribute('href', `/jobs/${JOB}`);
    // Only the customer with a draft waiting carries it.
    expect(screen.getAllByRole('link', { name: /is drafted/ })).toHaveLength(1);
  });
});
