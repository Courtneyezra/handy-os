// @vitest-environment jsdom
/**
 * The customer's quote page: the price, the handyman, the date, and one payment.
 * The client answers the contract, or refuses as the API would. No session, no network.
 */
import '@testing-library/jest-dom/vitest';
import { QuotePageView, type QuoteCheckoutRequest, type QuotePageView as View } from '@handy-os/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { ClockProvider } from '../lib/clock';
import { QuoteFailure, type QuoteClient } from './api';
import { QuoteApp, quoteTokenOf } from './QuoteApp';
import { QuotePage } from './QuotePage';

const NOW = new Date('2026-10-06T10:00:00.000Z');
const PAY_URL = 'https://pay.example.invalid/abc';

const OPEN = QuotePageView.parse({
  state: 'open',
  business: { name: 'Handy Services', vatNumber: 'GB000000009', whatsapp: '+447700900123' },
  customerFirstName: 'Test',
  handymanName: 'Sam',
  jobTitle: 'Fix the tap and put up shelves',
  quote: {
    headline: 'Taps Fixed, Shelves Up',
    message: 'We will sort the tap and put the shelves up.',
    bullets: ['Fixed price — no surprises', 'Photo report on completion'],
    lines: [
      {
        description: 'Fix the dripping kitchen tap',
        pricePence: 9300,
        includesMaterials: true,
        notIncluded: [],
      },
      {
        description: 'Put up three shelves',
        pricePence: 11100,
        includesMaterials: false,
        notIncluded: ['The shelves themselves'],
      },
    ],
    totalPence: 20400,
    vatPence: 3400,
    deposit: { duePence: 6900, balancePence: 13500 },
    payInFull: { duePence: 19788, discountPence: 612 },
    estimatedMinutes: 180,
  },
  priceLockedUntil: '2026-10-08T10:00:00.000Z',
  canRefresh: false,
  dates: [
    { day: '2026-10-07', slots: ['am', 'pm'] },
    { day: '2026-10-08', slots: ['full_day'] },
  ],
  checkout: null,
  booking: null,
  extraWork: null,
});

/** The open quote, with a field replaced. Parsed, so a test cannot invent a shape the API would never send. */
const EXTRA_ID = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b';

function view(over: Partial<View> = {}): View {
  return QuotePageView.parse({ ...OPEN, ...over });
}

function datesFrom(count: number): View['dates'] {
  return Array.from({ length: count }, (_, index) => {
    const day = new Date(Date.UTC(2026, 9, 7 + index)).toISOString().slice(0, 10);
    return { day, slots: ['am' as const] };
  });
}

/** A client that answers one quote and never takes a payment. */
function answering(page: View): QuoteClient {
  return {
    open: async () => page,
    view: async () => page,
    checkout: async () => {
      throw new Error('this test does not pay');
    },
    refresh: async () => page,
    cancel: async () => page,
    acceptExtraWork: async () => page,
    declineExtraWork: async () => page,
  };
}

function Holder({ children }: { children: ReactNode }) {
  const [queries] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } }),
  );
  return (
    <QueryClientProvider client={queries}>
      <ClockProvider value={() => NOW}>{children}</ClockProvider>
    </QueryClientProvider>
  );
}

interface Harness {
  checkouts: QuoteCheckoutRequest[];
  paid: string[];
  opens: number;
  views: number;
  refreshes: number;
  cancels: number;
  answers: string[];
}

function renderQuote(
  sequence: View[],
  options: { fail?: QuoteFailure; returned?: boolean; app?: { search: string } } = {},
): Harness {
  const harness: Harness = {
    checkouts: [],
    paid: [],
    opens: 0,
    views: 0,
    refreshes: 0,
    cancels: 0,
    answers: [],
  };
  let read = 0;
  const next = () => sequence[Math.min(read++, sequence.length - 1)]!;
  const client: QuoteClient = {
    open: async () => {
      harness.opens += 1;
      return next();
    },
    view: async () => {
      harness.views += 1;
      return next();
    },
    checkout: async (request) => {
      harness.checkouts.push(request);
      if (options.fail) throw options.fail;
      return { payUrl: PAY_URL, amountPence: 6900, holdExpiresAt: '2026-10-06T10:20:00.000Z' };
    },
    refresh: async () => {
      harness.refreshes += 1;
      return next();
    },
    cancel: async () => {
      harness.cancels += 1;
      return next();
    },
    acceptExtraWork: async ({ extraWorkId }) => {
      harness.answers.push(`accept:${extraWorkId}`);
      return next();
    },
    declineExtraWork: async ({ extraWorkId }) => {
      harness.answers.push(`decline:${extraWorkId}`);
      return next();
    },
  };
  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  if (options.app) {
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body =
        init?.method === 'POST' && url.endsWith('/checkout')
          ? await client.checkout(JSON.parse(String(init.body)))
          : null;
      if (body) return Response.json(body);
      if (init?.method === 'POST') return Response.json(await client.open());
      return Response.json(await client.view());
    }) as typeof globalThis.fetch;
    render(
      <ClockProvider value={() => NOW}>
        <QuoteApp
          token="quote-token-1"
          search={options.app.search}
          api={{ fetch }}
          onPay={(url) => harness.paid.push(url)}
        />
      </ClockProvider>,
    );
  } else {
    render(
      <QueryClientProvider client={queries}>
        <ClockProvider value={() => NOW}>
          <QuotePage
            client={client}
            returnedFromPaying={options.returned}
            onPay={(url) => harness.paid.push(url)}
          />
        </ClockProvider>
      </QueryClientProvider>,
    );
  }
  return harness;
}

afterEach(() => {
  cleanup();
});

const payButton = () => screen.getByRole('button', { name: /Pay £/ });

describe('the address', () => {
  it('is a quote page only when it carries a token', () => {
    expect(quoteTokenOf('/quote/abc_Def-1')).toBe('abc_Def-1');
    expect(quoteTokenOf('/quote/abc_Def-1/')).toBe('abc_Def-1');
    expect(quoteTokenOf('/quote/')).toBeNull();
    expect(quoteTokenOf('/quote/abc/extra')).toBeNull();
    expect(quoteTokenOf('/work')).toBeNull();
  });
});

describe('the customer’s quote', () => {
  it('shows the price, the jobs, the handyman and the two ways to pay', async () => {
    renderQuote([OPEN]);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Taps Fixed, Shelves Up' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Your quote, Test')).toBeInTheDocument();
    expect(screen.getByText('We will sort the tap and put the shelves up.')).toBeInTheDocument();

    const price = screen.getByRole('region', { name: 'Your price' });
    expect(price).toHaveTextContent('£204');
    expect(price).toHaveTextContent('Includes £34 VAT');
    expect(price).toHaveTextContent('Price held for 48h 0m');
    expect(price).toHaveTextContent('Fix the dripping kitchen tap');
    expect(price).toHaveTextContent('£93');
    expect(price).toHaveTextContent('Materials included');
    expect(price).toHaveTextContent('Put up three shelves');
    expect(price).toHaveTextContent('Not included: The shelves themselves');
    expect(price).toHaveTextContent('Sam will do the work, about 3 hours on site.');

    const handyman = screen.getByRole('region', { name: 'Your handyman' });
    expect(handyman).toHaveTextContent('Sam');
    expect(handyman).toHaveTextContent('Looked over your job: about 3 hours on site.');
    expect(screen.getByRole('region', { name: 'What is included' })).toHaveTextContent(
      'Fixed price — no surprises',
    );

    expect(screen.getByRole('radio', { name: /I'll reserve it/ })).toHaveTextContent('£69 now');
    expect(screen.getByRole('radio', { name: /I'll reserve it/ })).toHaveTextContent('£135 later');
    expect(screen.getByRole('radio', { name: /I'll pay in full/ })).toHaveTextContent('£197.88 now');
    expect(screen.getByRole('radio', { name: /I'll pay in full/ })).toHaveTextContent('save £6.12');
    expect(screen.getByRole('link', { name: 'Message us' })).toHaveAttribute(
      'href',
      'https://wa.me/447700900123',
    );
    expect(screen.getByText(/VAT registration GB000000009/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('ID checked');
    expect(document.body.textContent).not.toContain('rated 4.9');
    // The page offers a date and a payment. It never asks the customer to type a price.
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(payButton()).toBeDisabled();
  });

  it('books the date and pays the deposit in one step', async () => {
    const user = userEvent.setup();
    const harness = renderQuote([OPEN]);
    await screen.findByRole('heading', { name: 'Taps Fixed, Shelves Up' });
    expect(harness.opens).toBe(1);
    expect(harness.views).toBe(0);

    await user.click(screen.getByRole('button', { name: 'Wed 7 Oct' }));
    expect(payButton()).toBeDisabled();
    await user.click(screen.getByRole('button', { name: /Morning/ }));
    expect(payButton()).toHaveTextContent('Pay £69 deposit');
    expect(
      screen.getByText('Books Wed 7 Oct, morning. We keep it for you while you pay.'),
    ).toBeInTheDocument();

    await user.click(payButton());
    expect(harness.checkouts).toEqual([
      { day: '2026-10-07', slot: 'am', paymentOption: 'deposit_then_balance' },
    ]);
    expect(harness.paid).toEqual([PAY_URL]);
  });

  it('needs no second tap when the day has one part, and pays it all when that is chosen', async () => {
    const user = userEvent.setup();
    const harness = renderQuote([OPEN]);
    await screen.findByRole('button', { name: 'Thu 8 Oct' });
    await user.click(screen.getByRole('button', { name: 'Thu 8 Oct' }));
    expect(screen.getByRole('button', { name: /All day/ })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('radio', { name: /I'll pay in full/ }));
    expect(payButton()).toHaveTextContent('Pay £197.88 now');
    expect(
      screen.getByText('Paid in full today: nothing more to pay when the job is done.'),
    ).toBeInTheDocument();
    await user.click(payButton());
    expect(harness.checkouts).toEqual([
      { day: '2026-10-08', slot: 'full_day', paymentOption: 'pay_in_full' },
    ]);
  });

  it('offers more dates when they ask, and says when none can be offered', async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <Holder>
        <QuotePage client={answering(view({ dates: datesFrom(12) }))} />
      </Holder>,
    );
    expect(await screen.findByRole('button', { name: 'Fri 16 Oct' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sat 17 Oct' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show more dates' }));
    expect(screen.getByRole('button', { name: 'Sat 17 Oct' })).toBeInTheDocument();
    unmount();

    renderQuote([view({ dates: [], priceLockedUntil: null })]);
    expect(await screen.findByText(/no dates to show online just now/)).toBeInTheDocument();
    expect(payButton()).toBeDisabled();
  });

  it('says when that time was just taken, and when the payment could not be started', async () => {
    const user = userEvent.setup();
    const taken = renderQuote([OPEN], { fail: new QuoteFailure(409, 'slot_unavailable') });
    await screen.findByRole('button', { name: 'Wed 7 Oct' });
    await user.click(screen.getByRole('button', { name: 'Wed 7 Oct' }));
    await user.click(screen.getByRole('button', { name: /Morning/ }));
    await user.click(payButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('That time was just taken');
    expect(taken.views).toBe(1);

    cleanup();
    renderQuote([OPEN], { fail: new QuoteFailure(500, 'internal') });
    await screen.findByRole('button', { name: 'Wed 7 Oct' });
    await user.click(screen.getByRole('button', { name: 'Wed 7 Oct' }));
    await user.click(screen.getByRole('button', { name: /Morning/ }));
    await user.click(payButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not start your payment');
  });

  it('drops the form when the price has lapsed or the quote has just changed under them', async () => {
    const user = userEvent.setup();
    const lapsed = view({ state: 'expired', dates: [], checkout: null });
    renderQuote([OPEN, lapsed], { fail: new QuoteFailure(409, 'quote_expired') });
    await screen.findByRole('button', { name: 'Wed 7 Oct' });
    await user.click(screen.getByRole('button', { name: 'Wed 7 Oct' }));
    await user.click(screen.getByRole('button', { name: /Morning/ }));
    await user.click(payButton());
    expect(await screen.findByRole('heading', { name: 'This quote has expired' })).toBeInTheDocument();
    expect(screen.getByText(/held your price of £204/)).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'What was quoted' })).toHaveTextContent(
      'Fix the dripping kitchen tap',
    );
    expect(screen.queryByRole('button', { name: /Pay £/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // Its one refresh was used: the business issues it again.
    expect(screen.queryByRole('button', { name: 'Refresh my quote' })).not.toBeInTheDocument();
    expect(screen.getByText(/Message us and we will issue your quote again/)).toBeInTheDocument();
  });

  it('refreshes an expired quote once, and shows the new price open to book', async () => {
    const user = userEvent.setup();
    const lapsed = view({ state: 'expired', dates: [], checkout: null, canRefresh: true });
    const refreshed = view({
      quote: { ...OPEN.quote!, totalPence: 21500 },
      priceLockedUntil: '2026-10-08T10:00:00.000Z',
    });
    const harness = renderQuote([lapsed, refreshed]);
    expect(await screen.findByRole('heading', { name: 'This quote has expired' })).toBeInTheDocument();
    expect(screen.getByText(/five per cent more, rounded up to the pound/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Refresh my quote' }));
    expect(await screen.findByRole('button', { name: 'Wed 7 Oct' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'This quote has expired' })).not.toBeInTheDocument();
    expect(screen.getAllByText(/£215/).length).toBeGreaterThan(0);
    expect(harness.refreshes).toBe(1);
  });

  it('shows the booking once the payment has landed, and says when the date could not be kept', async () => {
    const booked = view({
      state: 'accepted',
      dates: [],
      checkout: null,
      booking: {
        days: ['2026-10-07'],
        slot: 'am',
        paidPence: 6900,
        balancePence: 13500,
        invoiceUrl: null,
      },
    });
    const { unmount } = render(
      <Holder>
        <QuotePage client={answering(booked)} />
      </Holder>,
    );
    expect(await screen.findByRole('heading', { name: "You're booked in, Test" })).toBeInTheDocument();
    const booking = screen.getByRole('region', { name: 'Your booking' });
    expect(booking).toHaveTextContent('Wed 7 Oct, morning, with Sam.');
    expect(booking).toHaveTextContent('£69');
    expect(booking).toHaveTextContent('Due when the job is done');
    expect(booking).toHaveTextContent('£135');
    expect(screen.queryByRole('link', { name: 'Your invoice (PDF)' })).not.toBeInTheDocument();
    unmount();

    const lost = view({
      state: 'accepted',
      dates: [],
      checkout: null,
      booking: {
        days: [],
        slot: null,
        paidPence: 19788,
        balancePence: 0,
        invoiceUrl: 'https://api.example.invalid/public/v1/invoices/token.pdf',
      },
    });
    renderQuote([lost]);
    expect(await screen.findByRole('heading', { name: 'We have your payment' })).toBeInTheDocument();
    expect(screen.getByText(/was taken while your payment went through/)).toBeInTheDocument();
    expect(screen.getByText('Nothing')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Your invoice (PDF)' })).toHaveAttribute(
      'href',
      'https://api.example.invalid/public/v1/invoices/token.pdf',
    );
  });

  it('puts extra work found on site to the customer, and takes their answer', async () => {
    const user = userEvent.setup();
    const booking = {
      days: ['2026-10-07'],
      slot: 'am' as const,
      paidPence: 6900,
      balancePence: 13500,
      invoiceUrl: null,
    };
    const asked = view({
      state: 'accepted',
      dates: [],
      checkout: null,
      booking,
      extraWork: {
        extraWorkId: EXTRA_ID,
        title: 'Board over the hole',
        pricePence: 12_000,
        otherWorkChanged: true,
        lines: [
          {
            description: 'Fix the dripping tap',
            pricePence: 9_000,
            includesMaterials: false,
            notIncluded: [],
          },
          {
            description: 'Board over the hole',
            pricePence: 12_000,
            includesMaterials: false,
            notIncluded: [],
          },
        ],
        totalPence: 40_000,
      },
    });
    const answered = view({ state: 'accepted', dates: [], checkout: null, booking, extraWork: null });
    const harness = renderQuote([asked, answered]);
    const extra = await screen.findByRole('region', { name: 'Extra work' });
    expect(extra).toHaveTextContent('Extra work: Board over the hole, £120');
    expect(extra).toHaveTextContent('The time for the other work has been updated too.');
    expect(extra).toHaveTextContent('New job total £400');
    await user.click(screen.getByRole('button', { name: 'Accept the extra work' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Extra work' })).not.toBeInTheDocument());
    expect(harness.answers).toEqual([`accept:${EXTRA_ID}`]);
  });

  it('says when the quote is being updated, and when it is not registered for VAT', async () => {
    renderQuote([
      view({
        state: 'unavailable',
        quote: null,
        dates: [],
        priceLockedUntil: null,
        handymanName: null,
      }),
    ]);
    expect(await screen.findByRole('heading', { name: 'Your quote is being updated' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Pay £/ })).not.toBeInTheDocument();

    cleanup();
    renderQuote([
      view({
        business: { name: 'Handy Services', vatNumber: null, whatsapp: null },
        quote: { ...OPEN.quote!, vatPence: 0 },
      }),
    ]);
    expect(await screen.findByText('No VAT to add')).toBeInTheDocument();
    expect(screen.getByText(/Not registered for VAT/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Message us' })).not.toBeInTheDocument();
  });

  it('says when the link opens nothing, and offers another try when the page simply did not load', async () => {
    const user = userEvent.setup();
    let attempts = 0;
    const client: QuoteClient = {
      open: async () => {
        attempts += 1;
        if (attempts === 1) throw new QuoteFailure(500, 'internal');
        return OPEN;
      },
      view: async () => OPEN,
      checkout: async () => {
        throw new Error('not paying');
      },
      refresh: async () => {
        throw new Error('not refreshing');
      },
      cancel: async () => {
        throw new Error('not cancelling');
      },
      acceptExtraWork: async () => {
        throw new Error('not answering');
      },
      declineExtraWork: async () => {
        throw new Error('not answering');
      },
    };
    render(
      <Holder>
        <QuotePage client={client} />
      </Holder>,
    );
    expect(await screen.findByRole('heading', { name: 'We could not load your quote' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Taps Fixed, Shelves Up' })).toBeInTheDocument();

    cleanup();
    const missing: QuoteClient = {
      open: async () => {
        throw new QuoteFailure(404, 'not_found');
      },
      view: async () => {
        throw new QuoteFailure(404, 'not_found');
      },
      checkout: async () => {
        throw new Error('not paying');
      },
      refresh: async () => {
        throw new Error('not refreshing');
      },
      cancel: async () => {
        throw new Error('not cancelling');
      },
      acceptExtraWork: async () => {
        throw new Error('not answering');
      },
      declineExtraWork: async () => {
        throw new Error('not answering');
      },
    };
    render(
      <Holder>
        <QuotePage client={missing} />
      </Holder>,
    );
    expect(
      await screen.findByRole('heading', { name: 'This link does not open a quote' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('shows a payment in progress and nothing else to choose, and checks again when they come back', async () => {
    const held = view({
      dates: [],
      checkout: {
        day: '2026-10-07',
        slot: 'am',
        paymentOption: 'deposit_then_balance',
        amountPence: 6900,
        payUrl: PAY_URL,
        holdExpiresAt: '2026-10-06T10:20:00.000Z',
      },
    });
    renderQuote([held]);
    const payment = await screen.findByRole('region', { name: 'Your payment' });
    expect(within(payment).getByRole('heading', { name: 'Payment in progress' })).toBeInTheDocument();
    expect(payment).toHaveTextContent(
      'Your payment for Wed 7 Oct, morning is under way. It stays open until 11:20; after that, or if you cancel it, you can choose again at the same price.',
    );
    expect(screen.getByRole('link', { name: 'Finish paying £69' })).toHaveAttribute('href', PAY_URL);
    // No other date or way to pay is offered until it ends.
    expect(screen.queryByRole('heading', { name: 'When suits you?' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Pay £/ })).not.toBeInTheDocument();

    cleanup();
    const harness = renderQuote([OPEN], { returned: true });
    expect(await screen.findByRole('status')).toHaveTextContent('Checking your payment');
    expect(harness.opens).toBe(1);
  });

  it('cancels a payment in progress, and offers the dates again', async () => {
    const user = userEvent.setup();
    const held = view({
      dates: [],
      checkout: {
        day: '2026-10-07',
        slot: 'am',
        paymentOption: 'deposit_then_balance',
        amountPence: 6900,
        payUrl: PAY_URL,
        holdExpiresAt: '2026-10-06T10:20:00.000Z',
      },
    });
    const harness = renderQuote([held, OPEN]);
    await user.click(await screen.findByRole('button', { name: 'Cancel this payment and choose again' }));
    expect(await screen.findByRole('button', { name: 'Wed 7 Oct' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Your payment' })).not.toBeInTheDocument();
    expect(harness.cancels).toBe(1);
  });

  it('comes back from paying through the address, and follows the payment the API started', async () => {
    const harness = renderQuote([OPEN], { app: { search: '?paid=1' } });
    expect(await screen.findByRole('status')).toHaveTextContent('Checking your payment');
    expect(harness.opens).toBe(1);
    expect(harness.views).toBe(0);
  });
});
