// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import '../../test/dom';
// Intent: HAO-611 piece 10 - on a link's first open, the screen before the quote recaps the real work
// done for the customer for about two seconds; later opens keep the outline.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClockProvider } from '../../lib/clock';
import { expressView, fakeApi } from './fixtures';
import { QuoteRouter, RECAP_HOLD_MS } from './QuoteRouter';
import { recapOf } from './recap';

const NOW = new Date('2026-10-06T10:00:00.000Z');
const SLOW = { toastAfterMs: 600_000, toastForMs: 600_000, nudgeAfterMs: 6_000_000 };

function show(page = expressView(), options: { firstVisit?: boolean; returned?: boolean } = {}) {
  const api = fakeApi(page);
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queries}>
      <ClockProvider value={() => NOW}>
        <QuoteRouter
          client={api.client}
          returnedFromPaying={options.returned ?? false}
          onPay={() => undefined}
          firstVisit={options.firstVisit ?? false}
          onSeen={() => undefined}
          storedGift={null}
          onGiftChange={() => undefined}
          live={{ intro: false, gift: null }}
          pace={SLOW}
        />
      </ClockProvider>
    </QueryClientProvider>,
  );
}
const settle = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: false }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('the screen before a first-opened quote', () => {
  it('recaps the work from the quote’s record, holds about two seconds, then shows the quote', async () => {
    show(
      expressView({
        customerMedia: [
          { url: 'https://x.invalid/a', media: 'photo' },
          { url: 'https://x.invalid/b', media: 'photo' },
        ],
      }),
      { firstVisit: true },
    );
    await settle(100);
    const recap = screen.getByRole('status', { name: 'Your quote' });
    expect(recap).toHaveTextContent('Priya, your quote is ready');
    expect(recap).toHaveTextContent('Priced from your 2 photos');
    expect(recap).toHaveTextContent('Checked 2 open days');
    expect(screen.queryByRole('heading', { name: 'Hi Priya,' })).toBeNull();
    await settle(RECAP_HOLD_MS - 500);
    expect(screen.queryByRole('heading', { name: 'Hi Priya,' })).toBeNull();
    await settle(1_000);
    expect(screen.getByRole('heading', { name: 'Hi Priya,' })).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Your quote' })).toBeNull();
  });

  it('keeps the outline and draws the quote at once on a later open', async () => {
    show(expressView(), { firstVisit: false });
    await settle(100);
    expect(screen.getByRole('heading', { name: 'Hi Priya,' })).toBeInTheDocument();
    expect(screen.queryByText(/your quote is ready/)).toBeNull();
  });

  it('gives no recap to a customer back from paying', async () => {
    show(expressView(), { firstVisit: true, returned: true });
    await settle(100);
    expect(screen.queryByText(/your quote is ready/)).toBeNull();
  });
});

describe('the recap’s words', () => {
  const words = (over: Parameters<typeof expressView>[0]) => {
    const recap = recapOf(expressView(over));
    return [recap.title, recap.line ?? '', ...recap.steps].join(' ');
  };
  it('says only what the record shows, and has no photo or payer step without them', () => {
    const recap = recapOf(expressView({ window: undefined, dates: [] }));
    expect(recap.line).toBeNull();
    expect(recap.steps).toEqual(['Priced from what you told us']);
  });
  it('reads the time frame and who pays from the record', () => {
    expect(
      recapOf(
        expressView({
          window: {
            urgency: 'this_week',
            through: '2026-10-11',
            byDate: null,
            wider: null,
            laterDates: false,
          },
        }),
      ).line,
    ).toBe('We looked for days this week.');
    expect(
      recapOf(
        expressView({
          window: {
            urgency: 'by_date',
            through: '2026-10-16',
            byDate: '2026-10-16',
            wider: null,
            laterDates: false,
          },
        }),
      ).line,
    ).toBe('We looked for days by Fri 16 Oct.');
    expect(recapOf(expressView({}, { presentation: { payerNote: 'confirm_both' } })).steps).toContain(
      'Ready to send to whoever approves and pays',
    );
  });
  it('never names AI, who priced it or anyone still looking', () => {
    const text = words({ customerMedia: [{ url: 'https://x.invalid/a', media: 'video' }] });
    expect(text).not.toMatch(/\bAI\b|handyman|still looking|artificial|looking for/i);
  });
});
