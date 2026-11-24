// @vitest-environment jsdom
/** The window the customer's dates were looked for in, and the button that widens it. */
import '@testing-library/jest-dom/vitest';
import '../../test/dom';
import type { QuoteWidenWindowRequest } from '@handy-os/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { ClockProvider } from '../../lib/clock';
import { widenLabel, windowLine } from '../WindowNote';
import { EXPRESS_VIEW, expressView, fakeApi } from './fixtures';
import { QuoteRouter } from './QuoteRouter';

const NOW = new Date('2026-10-06T10:00:00.000Z');
const SLOW = { toastAfterMs: 60_000, toastForMs: 60_000, nudgeAfterMs: 600_000 };

afterEach(() => cleanup());

function show(page: ReturnType<typeof expressView>, widened: ReturnType<typeof expressView> | null = null) {
  const api = fakeApi(page);
  const widens: QuoteWidenWindowRequest[] = [];
  api.client.widenWindow = async (request) => {
    widens.push(request);
    api.page = widened ?? api.page;
    return api.page;
  };
  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  render(
    <QueryClientProvider client={queries}>
      <ClockProvider value={() => NOW}>
        <QuoteRouter
          client={api.client}
          returnedFromPaying={false}
          onPay={() => undefined}
          firstVisit={false}
          onSeen={() => undefined}
          storedGift={null}
          onGiftChange={() => undefined}
          live={{ intro: false, gift: null }}
          pace={SLOW}
        />
      </ClockProvider>
    </QueryClientProvider>,
  );
  return { widens, user: userEvent.setup() };
}

const thisWeek = {
  urgency: 'this_week' as const,
  through: '2026-10-11',
  byDate: null,
  wider: 'next_two_weeks' as const,
  laterDates: false,
};

async function openChoices(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole('heading', { name: 'Hi Priya,' });
  await user.click(await screen.findByRole('button', { name: 'Change' }));
  return screen.findByRole('group', { name: 'The dates we looked for' });
}

describe('the window words', () => {
  it('says what was searched', () => {
    expect(windowLine({ ...thisWeek, urgency: 'urgent' })).toBe(
      'We looked for dates today and the next two days.',
    );
    expect(windowLine(thisWeek)).toBe('We looked for dates this week.');
    expect(windowLine({ ...thisWeek, urgency: 'next_two_weeks' })).toBe(
      'We looked for dates in the next two weeks.',
    );
    expect(windowLine({ ...thisWeek, urgency: 'by_date', byDate: '2026-10-30' })).toBe(
      'We looked for dates up to Friday 30 October.',
    );
  });

  it('words each widening, and stresses it when later dates are free', () => {
    expect(widenLabel('this_week', false)).toBe('Later this week is fine');
    expect(widenLabel('next_two_weeks', false)).toBe('Show the next two weeks');
    expect(widenLabel('flexible', false)).toBe('Show any date');
    expect(widenLabel('next_two_weeks', true)).toMatch(/^Later dates are free/);
  });
});

describe('widening the window on the quote page', () => {
  it('shows the window, posts the wider one and shows the dates it answers with', async () => {
    const wider = expressView({
      dates: EXPRESS_VIEW.dates.slice(0, 1),
      window: { ...thisWeek, urgency: 'next_two_weeks', through: '2026-10-18', wider: 'flexible' },
    });
    const { widens, user } = show(expressView({ window: thisWeek }), wider);
    const note = await openChoices(user);
    expect(note).toHaveTextContent('We looked for dates this week.');
    await user.click(within(note).getByRole('button', { name: 'Show the next two weeks' }));
    expect(widens).toEqual([{ to: 'next_two_weeks' }]);
    await waitFor(() =>
      expect(screen.getByRole('group', { name: 'The dates we looked for' })).toHaveTextContent(
        'We looked for dates in the next two weeks.',
      ),
    );
    expect(screen.getByRole('button', { name: 'Show any date' })).toBeInTheDocument();
  });

  it('stresses the button when later dates are free, and offers none once any date is shown', async () => {
    const { user } = show(expressView({ window: { ...thisWeek, laterDates: true } }));
    const note = await openChoices(user);
    expect(within(note).getByRole('button', { name: /Later dates are free/ })).toHaveAttribute(
      'data-emphasis',
      'true',
    );
    cleanup();
    const flexible = show(expressView({ window: { ...thisWeek, wider: null } }));
    const plain = await openChoices(flexible.user);
    expect(within(plain).queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows nothing about a window when the dates are not narrowed', async () => {
    const { user } = show(expressView());
    await screen.findByRole('heading', { name: 'Hi Priya,' });
    await user.click(await screen.findByRole('button', { name: 'Change' }));
    expect(screen.queryByRole('group', { name: 'The dates we looked for' })).not.toBeInTheDocument();
  });
});
