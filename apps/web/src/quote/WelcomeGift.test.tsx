// @vitest-environment jsdom
/**
 * The old app's first impression, ported: the loading stage that lands on the assigned handyman,
 * the welcome offer on the same screen, and the gift as a £0 line of the quote, booked with it.
 * The client answers the contract. No session, no network. Every person and price is invented.
 */
import '@testing-library/jest-dom/vitest';
import '../test/dom';
import {
  EARLY_START_REQUEST,
  QuotePageView,
  type QuoteChoicePriceRequest,
  type QuoteCheckoutRequest,
  type QuotePageView as View,
} from '@handy-os/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { ClockProvider } from '../lib/clock';
import { QuoteFailure, type QuoteClient } from './api';
import { QuoteIntro } from './QuoteIntro';
import { QuotePage } from './QuotePage';

const NOW = new Date('2026-10-06T10:00:00.000Z');
const FAST = { openingMs: 5, resolveMs: 5 };
const SEALANT = '0b9e4a52-6c3d-4e1f-8a2b-3c4d5e6f7a81';
const HANDLE = '1c0f5b63-7d4e-4f20-9b3c-4d5e6f7a8b92';

const GIFTS = [
  { id: SEALANT, label: 'Reseal the bath', category: 'silicone_sealant', listPricePence: 5900, minutes: 40 },
  { id: HANDLE, label: 'Swap a door handle', category: 'door_fitting', listPricePence: 4500, minutes: 30 },
  {
    id: '2d1a6c74-8e5f-4031-8c4d-5e6f7a8b9ca3',
    label: 'Hang a mirror',
    category: 'general_fixing',
    listPricePence: 3900,
    minutes: 30,
  },
  {
    id: '3e2b7d85-9f60-4142-9d5e-6f7a8b9cadb4',
    label: 'Put up a blind',
    category: 'curtain_blinds',
    listPricePence: 4900,
    minutes: 45,
  },
  {
    id: '4f3c8e96-a071-4253-ae6f-7a8b9cadbec5',
    label: 'Fix a dripping tap',
    category: 'plumbing_minor',
    listPricePence: 5500,
    minutes: 40,
  },
] as const;

const OFFERED = QuotePageView.parse({
  state: 'open',
  business: { name: 'Handy Services', vatNumber: null, whatsapp: '+447700900123' },
  customerFirstName: 'Test',
  handymanName: 'Sam',
  jobTitle: 'Shelves and a TV',
  quote: {
    headline: 'Shelves Up, TV On The Wall',
    message: null,
    bullets: [],
    lines: [
      {
        key: 'shelves',
        answer: null,
        description: 'Put up three shelves',
        pricePence: 11_100,
        includesMaterials: true,
        notIncluded: ['The shelves themselves'],
        category: 'shelving',
        assumptions: ['Solid brick wall'],
        materials: [{ name: 'Wall plugs and screws', quantity: 12 }],
        materialsPence: 1_100,
      },
      {
        key: 'tv',
        answer: null,
        description: 'Mount the TV',
        pricePence: 12_900,
        includesMaterials: false,
        notIncluded: [],
        category: 'tv_mounting',
      },
    ],
    totalPence: 24_000,
    vatPence: 0,
    deposit: { duePence: 7_200, balancePence: 16_800 },
    payInFull: { duePence: 23_280, discountPence: 720 },
    estimatedMinutes: 180,
    explanation: null,
    answerable: true,
    dateTiers: [],
  },
  priceLockedUntil: '2026-10-08T10:00:00.000Z',
  canRefresh: false,
  dates: [{ day: '2026-10-07', slots: ['am', 'pm'] }],
  checkout: null,
  booking: null,
  extraWork: null,
  welcomeGift: { options: GIFTS, minQuotePence: 20_000 },
});

interface Asked {
  prices: QuoteChoicePriceRequest[];
  checkouts: QuoteCheckoutRequest[];
}

function client(page: View, asked: Asked, refuseGift = false): QuoteClient {
  return {
    open: async () => page,
    view: async () => page,
    checkout: async (request) => {
      asked.checkouts.push(request);
      return {
        payUrl: 'https://pay.example.invalid/x',
        amountPence: 7_200,
        holdExpiresAt: '2026-10-06T10:20:00.000Z',
      };
    },
    price: async (request) => {
      asked.prices.push(request);
      if (refuseGift && request.gift) throw new QuoteFailure(409, 'gift_unavailable');
      const declined = request.declined ?? [];
      const total = page
        .quote!.lines.filter((line) => !declined.includes(line.key))
        .reduce((sum, line) => sum + line.pricePence, 0);
      return {
        totalPence: total,
        discountPence: 0,
        vatPence: 0,
        deposit: { duePence: Math.round(total * 0.3), balancePence: total - Math.round(total * 0.3) },
        dates: [{ day: '2026-10-09', slots: ['pm'] }],
        dateTiers: [],
      };
    },
    refresh: async () => page,
    cancel: async () => page,
    acceptExtraWork: async () => page,
    declineExtraWork: async () => page,
    concern: async () => page,
  };
}

function Page({
  page,
  asked,
  intro = false,
  start = null,
  refuseGift = false,
}: {
  page: View;
  asked: Asked;
  intro?: boolean;
  start?: string | null;
  refuseGift?: boolean;
}) {
  const [queries] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } }),
  );
  const [staging, setStaging] = useState(intro);
  const [gift, setGift] = useState<string | null>(start);
  return (
    <QueryClientProvider client={queries}>
      <ClockProvider value={() => NOW}>
        <QuotePage
          client={client(page, asked, refuseGift)}
          onPay={() => undefined}
          intro={staging}
          introPace={FAST}
          onIntroDone={(picked) => {
            setGift(picked);
            setStaging(false);
          }}
          gift={gift}
          onGiftChange={setGift}
        />
      </ClockProvider>
    </QueryClientProvider>
  );
}

const fresh = (): Asked => ({ prices: [], checkouts: [] });

/** The request to start inside the cancellation period, which every day these quotes offer waits for. */
const earlyStartTick = () => screen.getByRole('checkbox', { name: EARLY_START_REQUEST.wording });

afterEach(cleanup);

describe('the opening stage', () => {
  it('opens the checked quote, lands on the assigned handyman, and invents no proof', async () => {
    const { rerender } = render(<QuoteIntro view={null} onDone={() => undefined} pace={FAST} />);
    expect(screen.getByRole('heading', { name: 'One moment.' })).toBeInTheDocument();
    expect(screen.getByText('Opening your checked quote…')).toBeInTheDocument();
    // Nothing resolves until the quote itself is here, however long the beat has run.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.queryByText(/got your job/)).not.toBeInTheDocument();

    const done: (string | null)[] = [];
    const page = QuotePageView.parse({ ...OFFERED, welcomeGift: undefined });
    rerender(<QuoteIntro view={page} onDone={(gift) => done.push(gift)} pace={FAST} />);
    expect(await screen.findByRole('heading', { name: 'Sam’s got your job, Test' })).toBeInTheDocument();
    await waitFor(() => expect(done).toEqual([null]));
    // No rating, insurer, review count or job count the business has not set.
    expect(document.body.textContent).not.toMatch(/reviews|insured|DBS|jobs completed|4\.9/i);
  });

  it('says only the trust the business has set', async () => {
    const page = QuotePageView.parse({
      ...OFFERED,
      welcomeGift: undefined,
      trust: { rating: 'Rated 4.8 on Google', insured: 'Public liability insured' },
    });
    render(<QuoteIntro view={page} onDone={() => undefined} pace={FAST} />);
    // The old stage's trust strip, in the business's own words and nothing else.
    expect(await screen.findByText('Rated 4.8 on Google')).toBeInTheDocument();
    expect(screen.getByText(/Public liability insured/)).toBeInTheDocument();
  });
});

describe('the welcome offer', () => {
  it('rises in on the same screen with the first small job picked, its price struck through and FREE', async () => {
    const user = userEvent.setup();
    const done: (string | null)[] = [];
    render(<QuoteIntro view={OFFERED} onDone={(gift) => done.push(gift)} pace={FAST} />);
    const offer = await screen.findByRole('region', { name: /pick one small job/ });
    expect(within(offer).getByRole('heading')).toHaveTextContent(
      'While Sam’s there, pick one small job — on us',
    );
    const tiles = within(offer).getAllByRole('radio');
    expect(tiles).toHaveLength(4);
    expect(tiles[0]).toHaveAttribute('aria-checked', 'true');
    expect(tiles[0]).toHaveTextContent('Reseal the bath£59FREE');
    await user.click(within(offer).getByRole('button', { name: 'See 1 more option' }));
    expect(within(offer).getAllByRole('radio')).toHaveLength(5);
    expect(offer).toHaveTextContent('You’ll see it on your quote as a £0 line.');

    await user.click(within(offer).getByRole('radio', { name: /Swap a door handle/ }));
    await user.click(within(offer).getByRole('button', { name: /Claim my free task/ }));
    expect(done).toEqual([HANDLE]);
  });

  // HAO-723: a seasonal offer's gift is named for the offer on the page, a welcome gift is not.
  it('names the gift for the seasonal offer when the API sends its name, and for the welcome gift when it does not', async () => {
    const seasonal = QuotePageView.parse({
      ...OFFERED,
      welcomeGift: { options: GIFTS, minQuotePence: 10_000, offerName: 'Christmas offer' },
    });
    const first = render(<QuoteIntro view={seasonal} onDone={() => {}} pace={FAST} />);
    const offer = await screen.findByRole('region', { name: /pick one small job/ });
    expect(offer).toHaveTextContent('Christmas offer: your gift, done on the same visit');
    first.unmount();
    render(<QuoteIntro view={OFFERED} onDone={() => {}} pace={FAST} />);
    expect(await screen.findByText(/Your welcome gift, done on the same visit/)).toBeInTheDocument();
  });

  it('lets the customer go straight to the price with no gift', async () => {
    const user = userEvent.setup();
    const done: (string | null)[] = [];
    render(<QuoteIntro view={OFFERED} onDone={(gift) => done.push(gift)} pace={FAST} />);
    await user.click(await screen.findByRole('button', { name: 'No thanks, just my quote' }));
    expect(done).toEqual([null]);
  });
});

describe('the gift on the quote', () => {
  it('goes from loading to the offer to the quote, and books the gift with the deposit', async () => {
    const user = userEvent.setup();
    const asked = fresh();
    render(<Page page={OFFERED} asked={asked} intro />);
    await user.click(await screen.findByRole('button', { name: /Claim my free task/ }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Hi Test,' })).toBeInTheDocument();
    const gift = screen.getByRole('listitem', { name: 'Your welcome gift' });
    expect(gift).toHaveTextContent('Reseal the bath');
    expect(gift).toHaveTextContent('£59FREE');
    // The price is the quote's: the gift adds nothing.
    expect(screen.getByRole('region', { name: 'Your price' })).toHaveTextContent('£240');
    // Its minutes are the visit's: the days on offer are the API's for the work with the gift.
    await waitFor(() => expect(asked.prices).toEqual([{ declined: [], gift: SEALANT }]));

    // A day with one part on offer needs no second tap.
    await user.click(await screen.findByRole('button', { name: 'Fri 9 Oct' }));
    await user.click(earlyStartTick());
    await user.click(screen.getByRole('button', { name: /Book Fri 9 Oct · pay £72 deposit/ }));
    expect(asked.checkouts).toEqual([
      {
        paymentOption: 'deposit_then_balance',
        day: '2026-10-09',
        slot: 'pm',
        gift: SEALANT,
        startWithinCancellationPeriod: true,
      },
    ]);
  });

  it('names the gift on the quote for the seasonal offer when the API sends its name (HAO-723)', async () => {
    const user = userEvent.setup();
    const seasonal = QuotePageView.parse({
      ...OFFERED,
      welcomeGift: { options: GIFTS, minQuotePence: 10_000, offerName: 'Christmas offer' },
    });
    render(<Page page={seasonal} asked={fresh()} intro />);
    await user.click(await screen.findByRole('button', { name: /Claim my free task/ }));
    const gift = await screen.findByRole('listitem', { name: 'Christmas offer' });
    expect(gift).toHaveTextContent('Reseal the bath');
    expect(screen.queryByRole('listitem', { name: 'Your welcome gift' })).not.toBeInTheDocument();
  });

  it('includes only an active gift in every displayed visit duration', async () => {
    const user = userEvent.setup();
    render(<Page page={OFFERED} asked={fresh()} start={SEALANT} />);
    await screen.findByRole('region', { name: 'Your price' });
    // The visit's length is said once, on the handyman's profile, as the old page said his rating.
    expect(screen.getAllByText(/about 3.5 hours/)).toHaveLength(1);
    await user.click(
      screen.getByRole('button', { name: 'Cross off Mount the TV: save it for another visit' }),
    );
    expect(screen.queryByText(/about 3.5 hours/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/about 3 hours/)).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Add Mount the TV back to this visit' }));
    expect(screen.getAllByText(/about 3.5 hours/)).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Remove my gift' }));
    expect(screen.queryByText(/about 3.5 hours/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/about 3 hours/)).toHaveLength(1);
  });

  it('shows what the price assumes, what is not included, and the materials by name only', async () => {
    render(<Page page={OFFERED} asked={fresh()} />);
    const price = await screen.findByRole('region', { name: 'Your price' });
    // What the price assumes and leaves out sit in the job's Details fold, closed until she taps it.
    const details = within(price).getByRole('button', { name: /^Details for Put up three shelves/ });
    expect(details).toHaveAttribute('aria-expanded', 'false');
    expect(price).not.toHaveTextContent('Priced assuming');
    await userEvent.setup().click(details);
    expect(details).toHaveAttribute('aria-expanded', 'true');
    expect(price).toHaveTextContent('Priced assuming');
    expect(price).toHaveTextContent('Solid brick wall');
    expect(
      within(price).getByRole('list', { name: 'Not included: The shelves themselves' }),
    ).toBeInTheDocument();
    expect(price).toHaveTextContent('Labour £100 · Materials £11');
    const materials = within(price).getByRole('region', { name: 'Materials' });
    expect(materials).toHaveTextContent('Wall plugs and screws × 12');
  });

  it('pauses the gift when the jobs kept come to less than its floor, and books without it', async () => {
    const user = userEvent.setup();
    const asked = fresh();
    render(<Page page={OFFERED} asked={asked} start={SEALANT} />);
    await user.click(
      await screen.findByRole('button', { name: 'Cross off Mount the TV: save it for another visit' }),
    );
    expect(
      await screen.findByText(/Gift paused — add a job back to keep it \(visits £200\+\)/),
    ).toBeInTheDocument();
    await waitFor(() => expect(asked.prices.at(-1)).toEqual({ declined: ['tv'] }));

    // A day with one part on offer needs no second tap.
    await user.click(await screen.findByRole('button', { name: 'Fri 9 Oct' }));
    await user.click(earlyStartTick());
    await user.click(screen.getByRole('button', { name: /Book Fri 9 Oct/ }));
    expect(asked.checkouts[0]).not.toHaveProperty('gift');
  });

  it('drops a gift the API no longer offers and says the quote is unchanged', async () => {
    render(<Page page={OFFERED} asked={fresh()} start={SEALANT} refuseGift />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Your welcome gift is no longer on offer. Your quote is unchanged.',
    );
    await waitFor(() =>
      expect(screen.queryByRole('listitem', { name: 'Your welcome gift' })).not.toBeInTheDocument(),
    );
  });

  it('keeps the gift on the card for a customer who passed it over at the start', async () => {
    const user = userEvent.setup();
    render(<Page page={OFFERED} asked={fresh()} />);
    await user.click(await screen.findByRole('button', { name: /still yours/ }));
    await user.click(screen.getByRole('button', { name: /Hang a mirror/ }));
    expect(screen.getByRole('listitem', { name: 'Your welcome gift' })).toHaveTextContent('Hang a mirror');
  });

  it('shows a booked gift as a £0 line of the agreed job', async () => {
    const page = QuotePageView.parse({
      ...OFFERED,
      state: 'accepted',
      welcomeGift: undefined,
      quote: {
        ...OFFERED.quote,
        answerable: false,
        lines: [
          ...OFFERED.quote!.lines.map((line) => ({ ...line, answer: 'accepted' })),
          {
            key: 'welcome_gift',
            answer: 'accepted',
            description: 'Reseal the bath',
            pricePence: 0,
            includesMaterials: false,
            notIncluded: [],
            category: 'silicone_sealant',
            giftListPricePence: 5900,
          },
        ],
      },
      booking: { days: ['2026-10-09'], slot: 'pm', paidPence: 7_200, balancePence: 16_800, invoiceUrl: null },
      visit: 'booked',
      dates: [],
    });
    render(<Page page={page} asked={fresh()} />);
    expect(await screen.findByRole('heading', { name: "You're booked in, Test" })).toBeInTheDocument();
    const jobs = screen.getByRole('list', { name: 'The jobs on your quote' });
    expect(jobs).toHaveTextContent('Your welcome giftReseal the bath£59FREE');
  });
});
