// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import '../../test/dom';
// Intent: HAO-611 piece 10 - on a link's first open, the screen before the quote recaps the real work
// done for the customer for five seconds after the final check; later opens keep the outline.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClockProvider } from '../../lib/clock';
import { expressView, fakeApi } from './fixtures';
import { picksView, withPicks } from '../picks/fixtures';
import { QuoteRouter } from './QuoteRouter';
import { recapOf } from './recap';
import { WINDOW_URGENCY } from '@handy-os/contracts';

const NOW = new Date('2026-10-06T10:00:00.000Z');
const SLOW = { toastAfterMs: 600_000, toastForMs: 600_000, nudgeAfterMs: 6_000_000 };

function show(
  page = expressView(),
  options: {
    firstVisit?: boolean;
    returned?: boolean;
    delay?: number;
    picks?: ReturnType<typeof picksView>;
  } = {},
) {
  const api = fakeApi(page);
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const { delay } = options;
  const client = delay
    ? {
        ...api.client,
        open: async () => (await wait(delay), api.client.open()),
        view: async () => (await wait(delay), api.client.view()),
      }
    : api.client;
  const withDays = options.picks ? withPicks(client, options.picks) : client;
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queries}>
      <ClockProvider value={() => NOW}>
        <QuoteRouter
          client={withDays}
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

const recapText = () => screen.getByRole('status').textContent ?? '';
const HI = () => screen.queryByRole('heading', { name: 'Hi Priya,' });

describe('the screen before a first-opened quote', () => {
  it('recaps the work from the quote’s record, then gives five seconds to read the completed list', async () => {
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
    expect(recapText()).toContain('Priya, your quote is ready');
    expect(recapText()).toContain('Priced from your 2 photos');
    expect(recapText()).toContain('Checked 2 open days');
    expect(HI()).toBeNull();
    await settle(4_800);
    expect(recapText()).toContain('your quote is ready');
    expect(HI()).toBeNull();
    await settle(200);
    expect(HI()).toBeInTheDocument();
  });

  it('does not count the time spent loading a slow quote as reading time', async () => {
    show(expressView(), { firstVisit: true, delay: 2_500 });
    await settle(2_400);
    expect(recapText()).toBe('Opening your quote');
    await settle(200);
    expect(recapText()).toContain('your quote is ready');
    await settle(4_800);
    expect(recapText()).toContain('your quote is ready');
    await settle(200);
    expect(HI()).toBeInTheDocument();
  });

  it('lets the customer open the quote as soon as the checks appear', async () => {
    show(expressView(), { firstVisit: true });
    await settle(100);
    fireEvent.click(screen.getByRole('button', { name: 'View quote' }));
    expect(HI()).toBeInTheDocument();
  });

  it('counts the days Handy’s price offers, which the page then shows, not the quote’s own list', async () => {
    const base = picksView();
    const picks = picksView({
      instant: { ...base.instant!, days: [{ day: '2026-10-14', slots: ['am'] }] },
    });
    show(expressView(), { firstVisit: true, picks });
    await settle(100);
    expect(recapText()).toContain('Checked 1 open day');
  });

  it('keeps the outline and draws the quote at once on a later open', async () => {
    show(expressView(), { firstVisit: false });
    await settle(100);
    expect(HI()).toBeInTheDocument();
    expect(screen.queryByText(/your quote is ready/)).toBeNull();
  });

  it('gives no recap to a customer back from paying, nor while a payment is under way', async () => {
    show(expressView(), { firstVisit: true, returned: true });
    await settle(100);
    expect(HI()).toBeInTheDocument();
    cleanup();
    show(
      expressView({
        checkout: {
          day: '2026-10-14',
          slot: 'am',
          paymentOption: 'deposit_then_balance',
          amountPence: 6_000,
          payUrl: 'https://pay.example.invalid/x',
          holdExpiresAt: '2026-10-06T10:20:00.000Z',
        },
      }),
      { firstVisit: true },
    );
    await settle(100);
    expect(screen.queryByText(/your quote is ready/)).toBeNull();
    expect(HI()).toBeInTheDocument();
  });

  it('gives no recap on the page test’s other arm', async () => {
    show(expressView({}, { variation: { page: 'live' } }), { firstVisit: true });
    await settle(100);
    expect(screen.queryByText(/your quote is ready/)).toBeNull();
  });

  it('gives a landlord’s first open no recap, as that page is outside the page test', async () => {
    const base = expressView();
    show(
      expressView({
        quote: { ...base.quote!, dateTiers: [] },
        landlord: {
          savedCard: null,
          limitPence: 15_000,
          withinLimit: true,
          tenantDays: [{ day: '2026-12-08', slot: 'am' }],
          bookedUnderLimit: false,
        },
      }),
      { firstVisit: true },
    );
    await settle(100);
    expect(screen.queryByText(/your quote is ready/)).toBeNull();
  });
});

describe('the recap’s words', () => {
  const FORBIDDEN = /\bAI\b|handyman|still looking|artificial|priced by|looking for/i;
  const window = (urgency: (typeof WINDOW_URGENCY)[number], byDate: string | null) => ({
    urgency,
    through: '2026-10-16',
    byDate,
    wider: null,
    laterDates: false,
  });
  const PAYERS = ['confirm_approval', 'confirm_payer', 'confirm_both'] as const;

  it('says only what the record shows, and has no frame or payer step without them', () => {
    const recap = recapOf(expressView({ window: undefined, dates: [] }));
    expect(recap.line).toBeNull();
    expect(recap.steps).toEqual(['Priced from what you told us']);
  });
  it('reads each time frame and each payer note from the record, in plain words', () => {
    const lines = WINDOW_URGENCY.map(
      (urgency) =>
        recapOf(expressView({ window: window(urgency, urgency === 'by_date' ? '2026-10-16' : null) })).line,
    );
    expect(lines).toEqual([
      'We looked for the soonest days for you.',
      'We looked for days this week.',
      'We looked for days in the next two weeks.',
      'We looked at days across the diary, whenever suits you.',
      'We looked for days by Fri 16 Oct.',
    ]);
    expect(recapOf(expressView({ window: window('by_date', null) })).line).toBe(
      'We looked for days in your time frame.',
    );
    expect(
      PAYERS.map((payerNote) => recapOf(expressView({}, { presentation: { payerNote } })).steps.at(-1)),
    ).toEqual([
      'Ready to send to whoever approves it',
      'Ready to send to whoever pays',
      'Ready to send to whoever approves and pays',
    ]);
  });
  // Intent: card-e63af4b7-cue-plan part 3 - the loading screen adds one step for the cue the page
  // leads with, only where the page shows the same fact, and none in the standard version.
  it('adds one step for the cue the page leads with, and none for the standard version', () => {
    const asked = {
      presentation: { leadWith: 'scope_certainty' as const, concernAnswers: ['reliability' as const] },
    };
    expect(recapOf(expressView({}, asked)).steps.at(-1)).toBe('Listed exactly the work your price covers');
    expect(
      recapOf(expressView({}, { presentation: { leadWith: 'standard', concernAnswers: [], showProof: [] } }))
        .steps,
    ).toEqual(recapOf(expressView({}, {})).steps);
  });
  it('says the lower Let us pick price only when the page offers it cheaper', () => {
    const price = { presentation: { leadWith: 'inclusions' as const } };
    expect(recapOf(expressView({}, price)).steps.at(-1)).toBe(
      'Found a lower price if you let us pick the day',
    );
    const base = expressView({}, price);
    const noSaving = {
      ...base,
      quote: { ...base.quote!, dateTiers: base.quote!.dateTiers.map((t) => ({ ...t, discountBps: 0 })) },
    };
    expect(recapOf(noSaving).steps).not.toContain('Found a lower price if you let us pick the day');
  });
  it('counts the days it is given, not the quote’s own list', () => {
    const view = expressView();
    expect(recapOf(view, view.dates.slice(0, 1)).steps).toContain('Checked 1 open day');
  });
  it('never names AI, who priced it or anyone still looking, in any case', () => {
    const texts = [undefined, ...WINDOW_URGENCY].flatMap((urgency) =>
      [undefined, ...PAYERS].map((payerNote) => {
        const recap = recapOf(
          expressView(
            {
              customerMedia: [{ url: 'https://x.invalid/a', media: 'video' }],
              ...(urgency ? { window: window(urgency, '2026-10-16') } : { window: undefined }),
            },
            payerNote ? { presentation: { payerNote } } : {},
          ),
        );
        return [recap.title, recap.line ?? '', ...recap.steps].join(' ');
      }),
    );
    expect(texts).toHaveLength(24);
    for (const text of texts) expect(text).not.toMatch(FORBIDDEN);
  });
});
