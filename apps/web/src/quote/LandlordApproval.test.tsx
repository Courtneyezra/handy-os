// @vitest-environment jsdom
/**
 * The landlord's page for a tenant's repair (HAO-568 piece 2): the price reassures and is approved
 * with the saved card; a homeowner's page is the page it was. The client answers the contract.
 */
import '@testing-library/jest-dom/vitest';
import '../test/dom';
import { QuotePageView, type QuotePageView as View } from '@handy-os/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { ClockProvider } from '../lib/clock';
import { QuoteFailure, type QuoteClient } from './api';
import { QuotePage } from './QuotePage';

const NOW = new Date('2026-12-04T10:00:00.000Z');

const OPEN = QuotePageView.parse({
  state: 'open',
  business: { name: 'Handy Services', vatNumber: 'GB000000009', whatsapp: '+447700900123' },
  customerFirstName: 'Robin',
  handymanName: 'Sam',
  jobTitle: 'Back door will not close',
  quote: {
    headline: null,
    message: null,
    bullets: ['Fixed price, no surprises', 'Photo report on completion'],
    lines: [
      {
        key: 'rehang_the_back_door',
        answer: null,
        description: 'Rehang the back door',
        pricePence: 9300,
        includesMaterials: true,
        notIncluded: [],
      },
    ],
    totalPence: 9300,
    vatPence: 1550,
    deposit: { duePence: 3100, balancePence: 6200 },
    payInFull: { duePence: 9000, discountPence: 300 },
    estimatedMinutes: 90,
    explanation: 'We will take the door off, ease the frame and hang it so it shuts cleanly.',
    answerable: false,
    dateTiers: [],
  },
  priceLockedUntil: '2026-12-06T10:00:00.000Z',
  canRefresh: false,
  dates: [{ day: '2026-12-08', slots: ['am'] }],
  checkout: null,
  booking: null,
  extraWork: null,
});

const LANDLORD = {
  savedCard: { brand: 'visa', last4: '4242' },
  limitPence: 15000,
  withinLimit: true,
  tenantDays: [{ day: '2026-12-08', slot: 'am' }],
  bookedUnderLimit: false,
} as const;

const asLandlord = (over: Partial<NonNullable<View['landlord']>> = {}): View =>
  QuotePageView.parse({
    ...OPEN,
    repairHome: '14 Test Road, Beeston, NG9 2AB',
    landlord: { ...LANDLORD, ...over },
  });

const BOOKED = QuotePageView.parse({
  ...OPEN,
  state: 'accepted',
  dates: [],
  repairHome: '14 Test Road, Beeston, NG9 2AB',
  landlord: { ...LANDLORD, bookedUnderLimit: true },
  booking: { days: ['2026-12-08'], slot: 'am', paidPence: 3100, balancePence: 6200, invoiceUrl: null },
});

afterEach(cleanup);

function show(page: View, extra: Partial<QuoteClient> = {}) {
  const calls = { approvals: 0, checkouts: 0 };
  let current = page;
  const client: QuoteClient = {
    open: async () => current,
    view: async () => current,
    checkout: async () => {
      calls.checkouts += 1;
      return { payUrl: 'https://pay.example.invalid/x', amountPence: 3100, holdExpiresAt: NOW.toISOString() };
    },
    refresh: async () => current,
    cancel: async () => current,
    acceptExtraWork: async () => current,
    declineExtraWork: async () => current,
    concern: async () => current,
    approveSavedCard: async () => {
      calls.approvals += 1;
      current = BOOKED;
      return current;
    },
    ...extra,
  };
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ClockProvider value={() => NOW}>
        <QuotePage client={client} />
      </ClockProvider>
    </QueryClientProvider>,
  );
  return calls;
}

describe('a landlord opening their tenant’s repair price', () => {
  it('reads as reassurance with the price, the day and one Approve, and no Handy AI or quote-hunting card', async () => {
    show(asLandlord());
    expect(await screen.findByRole('heading', { name: 'Back door will not close' })).toBeInTheDocument();
    expect(screen.getByText(/14 Test Road/)).toBeInTheDocument();
    expect(screen.getByText(/ease the frame/)).toBeInTheDocument();
    const price = screen.getByLabelText('The price');
    expect(price).toHaveTextContent('£93');
    expect(price).toHaveTextContent('£15.50 VAT');
    expect(price).toHaveTextContent('Sam will come on Tue 8 Dec, morning');
    expect(
      screen.getByRole('button', { name: 'Approve and pay £31 with visa ending 4242' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ask a question' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Not now' })).toBeInTheDocument();
    expect(screen.queryByText(/Handy AI/i)).toBeNull();
    expect(screen.queryByText(/quotes? from other|looking for (handyman )?quotes/i)).toBeNull();
    // The pay sheet waits until it is asked for.
    expect(screen.queryByRole('button', { name: /Tue 8 Dec/ })).toBeNull();
  });

  it('approves with the saved card once and then reads Booked under their limit', async () => {
    const user = userEvent.setup();
    const calls = show(asLandlord());
    await user.click(await screen.findByRole('button', { name: /Approve and pay/ }));
    expect(await screen.findByText('Booked under your £150 limit.')).toBeInTheDocument();
    expect(calls.approvals).toBe(1);
    expect(calls.checkouts).toBe(0);
  });

  it('says a lapsed price has expired and offers no way to pay it', async () => {
    const user = userEvent.setup();
    show(asLandlord(), {
      approveSavedCard: async () => {
        throw new QuoteFailure(409, 'price_expired');
      },
    });
    await user.click(await screen.findByRole('button', { name: /Approve and pay/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This price has expired');
    expect(screen.queryByRole('button', { name: /Tue 8 Dec/ })).toBeNull();
  });

  it('offers the pay sheet where there is no saved card, and where the card is declined', async () => {
    const user = userEvent.setup();
    show(asLandlord({ savedCard: null }));
    expect(await screen.findByRole('button', { name: /Tue 8 Dec/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Approve and pay/ })).toBeNull();
    cleanup();

    show(asLandlord(), {
      approveSavedCard: async () => {
        throw new QuoteFailure(402, 'card_declined');
      },
    });
    await user.click(await screen.findByRole('button', { name: /Approve and pay/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('declined');
    expect(await screen.findByRole('button', { name: /Tue 8 Dec/ })).toBeInTheDocument();
  });

  it('keeps the price open on Not now', async () => {
    const user = userEvent.setup();
    const calls = show(asLandlord());
    await user.click(await screen.findByRole('button', { name: 'Not now' }));
    expect(screen.getByRole('status')).toHaveTextContent('No problem');
    expect(screen.queryByRole('button', { name: /Approve and pay/ })).toBeNull();
    expect(calls.approvals).toBe(0);
  });
});

describe('a homeowner opening their own quote', () => {
  it('is the page it was: the pay button, and no landlord approval', async () => {
    show(OPEN);
    expect(await screen.findByRole('button', { name: /Tue 8 Dec/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Approve and pay/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull();
  });
});
