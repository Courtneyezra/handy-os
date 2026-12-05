// @vitest-environment jsdom
/**
 * The window the customer's dates were looked for in, and the ways to widen it. HAO-382: with nothing
 * chosen the bar's yellow button never does nothing.
 */
import '@testing-library/jest-dom/vitest';
import '../../test/dom';
import type { QuoteWidenWindowRequest } from '@handy-os/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { ClockProvider } from '../../lib/clock';
import { widenLabel, windowLine } from '../WindowNote';
import { EXPRESS_VIEW, expressView, fakeApi, GIFT_BATH } from './fixtures';
import { QuoteRouter } from './QuoteRouter';

const NOW = new Date('2026-10-06T10:00:00.000Z');
const SLOW = { toastAfterMs: 60_000, toastForMs: 60_000, nudgeAfterMs: 600_000 };

afterEach(() => cleanup());

function show(
  page: ReturnType<typeof expressView>,
  widened: ReturnType<typeof expressView> | null = null,
  storedGift: string | null = null,
) {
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
          storedGift={storedGift}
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

/** An urgent window on a quote with date tiers: the tiers named keep their days, the rest have none. */
function narrow(keeping: readonly string[], over: Parameters<typeof expressView>[0] = {}) {
  return expressView({
    quote: {
      ...EXPRESS_VIEW.quote!,
      dateTiers: EXPRESS_VIEW.quote!.dateTiers.map((tier) =>
        keeping.includes(tier.tier) ? tier : { ...tier, days: [] },
      ),
    },
    dates: [],
    window: {
      urgency: 'urgent',
      through: '2026-10-08',
      byDate: null,
      wider: 'next_two_weeks',
      laterDates: true,
    },
    ...over,
  });
}

const bar = () => screen.getByRole('region', { name: 'Book and pay' });

async function openBar(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole('heading', { name: 'Hi Priya,' });
  await user.click(await within(bar()).findByRole('button', { name: 'Book' }));
}

describe('the yellow button with nothing chosen', () => {
  // The gift makes the page price the choice through the API, which must price the wider window afresh.
  it.each([
    ['only Priority has a day inside the window', ['priority'], null],
    ['only Priority has a day and a gift is on the visit', ['priority'], GIFT_BATH],
    ['no day at all is inside the window', [], null],
  ] as const)('shows later dates when %s', async (_name, keeping, gift) => {
    const welcomeGift = gift ? EXPRESS_VIEW.welcomeGift : undefined;
    const wider = expressView({ welcomeGift, window: { ...thisWeek, urgency: 'next_two_weeks' } });
    const { widens, user } = show(narrow(keeping, { welcomeGift }), wider, gift);
    await openBar(user);
    expect(within(bar()).queryByRole('list', { name: 'Dates and prices' })).not.toBeInTheDocument();
    expect(bar()).not.toHaveTextContent('We have no dates to show online');
    await user.click(await within(bar()).findByRole('button', { name: 'Show later dates' }));
    expect(widens).toEqual([{ to: 'next_two_weeks' }]);
    expect(await within(bar()).findByRole('list', { name: 'Dates and prices' })).toBeInTheDocument();
  });

  it('points at the first day to tap when the calendar has days', async () => {
    const { widens, user } = show(
      expressView({ welcomeGift: undefined }, { variation: { defaultDay: 'required' } }),
    );
    await openBar(user);
    await user.click(within(bar()).getByRole('button', { name: 'Pick a day' }));
    expect(within(bar()).getByRole('status')).toHaveTextContent('Tap a day above to choose it.');
    const first = within(within(bar()).getByRole('list', { name: 'Dates and prices' }))
      .getAllByRole('button')
      .find((day) => !day.hasAttribute('disabled'))!;
    expect(first).toHaveFocus();
    await user.click(first);
    expect(within(bar()).queryByRole('status')).not.toBeInTheDocument();
    expect(widens).toEqual([]);
  });

  it('points at the choices when there is no day to tap and no later date', async () => {
    const view = narrow(['priority'], { welcomeGift: undefined, window: undefined });
    const { user } = show(view);
    await openBar(user);
    await user.click(within(bar()).getByRole('button', { name: 'Pick a day' }));
    expect(within(bar()).getByRole('status')).toHaveTextContent('Tap one of the choices above to continue.');
    expect(within(bar()).getByRole('button', { name: /^Priority/ })).toHaveFocus();
  });
});
