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
const VERSION = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b';

const OPEN = QuotePageView.parse({
  state: 'open',
  business: { name: 'Handy Services', vatNumber: 'GB000000009', whatsapp: '+447700900123' },
  customerFirstName: 'Robin',
  handymanName: 'Sam',
  jobTitle: 'Back door will not close',
  quote: {
    versionId: VERSION,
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

/** What the API returns once Approve has booked it: the landlord pressed it, so it is not the plan's own booking. */
const booked = (bookedUnderLimit: boolean) =>
  QuotePageView.parse({
    ...OPEN,
    state: 'accepted',
    dates: [],
    repairHome: '14 Test Road, Beeston, NG9 2AB',
    landlord: { ...LANDLORD, bookedUnderLimit },
    booking: { days: ['2026-12-08'], slot: 'am', paidPence: 3100, balancePence: 6200, invoiceUrl: null },
  });

afterEach(cleanup);

function show(page: View, extra: Partial<QuoteClient> = {}) {
  const calls = { approvals: [] as string[], tenantPicks: [] as boolean[], checkouts: 0 };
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
    approveSavedCard: async ({ versionId, tenantPicks }) => {
      calls.approvals.push(versionId);
      calls.tenantPicks.push(tenantPicks === true);
      current = booked(false);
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

  it('approves the version it shows with the saved card, and then reads the booked page', async () => {
    const user = userEvent.setup();
    const calls = show(asLandlord());
    await user.click(await screen.findByRole('button', { name: /Approve and pay/ }));
    expect(await screen.findByRole('heading', { name: /booked in/i })).toBeInTheDocument();
    expect(calls.approvals).toEqual([VERSION]);
    expect(calls.checkouts).toBe(0);
    // Pressed by the landlord, not booked by the plan: no claim of the plan's limit.
    expect(screen.queryByText(/Booked under your/)).toBeNull();
  });

  it('leaves the day to the tenant when the landlord picks that half, and says so in the price', async () => {
    const user = userEvent.setup();
    const calls = show(asLandlord());
    const both = await screen.findAllByRole('radio');
    expect(both.map((half) => half.textContent)).toEqual([
      expect.stringContaining('The days they gave'),
      expect.stringContaining('My tenant picks'),
    ]);
    // The tenant gave days, so those are the default and the request carries no pick.
    expect(both[0]).toHaveAttribute('aria-checked', 'true');
    await user.click(both[1]!);
    expect(screen.getByText(/a weekday your tenant picks/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Approve and pay/ }));
    await screen.findByRole('heading', { name: /booked in/i });
    expect(calls.tenantPicks).toEqual([true]);
  });

  it('reads Booked under their limit when the plan booked it without them', async () => {
    show(booked(true));
    expect(await screen.findByText('Booked under your £150 limit.')).toBeInTheDocument();
  });

  it('offers no Approve while a payment is under way, so none is started twice', async () => {
    show(
      QuotePageView.parse({
        ...asLandlord(),
        checkout: {
          day: '2026-12-08',
          slot: 'am',
          paymentOption: 'deposit_then_balance',
          amountPence: 3100,
          payUrl: 'https://pay.example.invalid/x',
          holdExpiresAt: '2026-12-04T10:20:00.000Z',
        },
      }),
    );
    expect(await screen.findByRole('heading', { name: 'Back door will not close' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Approve and pay/ })).toBeNull();
  });

  it('shows the tenant’s videos as well as photos', async () => {
    show(
      QuotePageView.parse({
        ...asLandlord(),
        customerMedia: [
          { url: 'https://api.example.invalid/m/1', media: 'photo' },
          { url: 'https://api.example.invalid/m/2', media: 'video' },
        ],
      }),
    );
    expect(await screen.findByRole('button', { name: 'Video 2 of 2, view full size' })).toBeInTheDocument();
  });

  it('asks the landlord to look again when the price has changed since they opened it', async () => {
    const user = userEvent.setup();
    show(asLandlord(), {
      approveSavedCard: async () => {
        throw new QuoteFailure(409, 'quote_changed');
      },
    });
    await user.click(await screen.findByRole('button', { name: /Approve and pay/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('price has just changed');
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

  it('says a payment is already being taken, and offers no second way to pay', async () => {
    const user = userEvent.setup();
    show(asLandlord(), {
      approveSavedCard: async () => {
        throw new QuoteFailure(409, 'payment_in_progress');
      },
    });
    await user.click(await screen.findByRole('button', { name: /Approve and pay/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('already being taken');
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
    // Held until the lock lapses, not until they decide: the page does not promise more than it keeps.
    expect(screen.getByRole('status')).toHaveTextContent('held until Sun 6 Dec');
    expect(screen.queryByRole('button', { name: /Approve and pay/ })).toBeNull();
    expect(calls.approvals).toEqual([]);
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
