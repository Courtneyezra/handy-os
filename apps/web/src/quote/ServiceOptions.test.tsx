// @vitest-environment jsdom
/**
 * The priced service options on the quote page: shown before booking at the business's one price,
 * added and removed with the total following the API's price for the choice, and booked with the
 * visit. The client answers the contract. No session, no network. Every person and price is invented.
 */
import '@testing-library/jest-dom/vitest';
import '../test/dom';
import {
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
import { QuotePage } from './QuotePage';
import { optionPriceWords } from './ServiceOptions';
import { CLIENT_SECRET, fakeWallet, payInPlace, takingPayment } from './express/fixtures';

const NOW = new Date('2026-10-06T10:00:00.000Z');

const OPTIONS = [
  {
    option: 'photo_report',
    label: 'Photo report',
    summary: 'Before and after photos of the work, sent to you with a short written report.',
    fixedPence: 1_500,
    percentBps: 0,
    minutes: 15,
  },
  {
    option: 'arrival_window',
    label: 'Guaranteed 2-hour arrival window',
    summary: 'We arrive within a two-hour window we agree with you for the day.',
    fixedPence: 3_000,
    percentBps: 600,
    minutes: 0,
  },
] as const;

const LINES = [
  {
    key: 'shelves',
    answer: null,
    description: 'Put up three shelves',
    pricePence: 11_100,
    includesMaterials: false,
    notIncluded: [],
    category: 'shelving',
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
] as const;

const OPEN = QuotePageView.parse({
  state: 'open',
  business: { name: 'Handy Services', vatNumber: null, whatsapp: '+447700900123' },
  customerFirstName: 'Test',
  handymanName: 'Sam',
  jobTitle: 'Shelves and a TV',
  quote: {
    headline: null,
    message: null,
    bullets: [],
    lines: LINES,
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
  dates: [{ day: '2026-10-09', slots: ['pm'] }],
  checkout: null,
  booking: null,
  extraWork: null,
  serviceOptions: OPTIONS,
});

interface Asked {
  prices: QuoteChoicePriceRequest[];
  checkouts: QuoteCheckoutRequest[];
}

/** What the API would say: the work kept, then each option on it, the window at £30 and 6%. */
function client(page: View, asked: Asked, refuse = false): QuoteClient {
  return {
    open: async () => takingPayment(page),
    view: async () => takingPayment(page),
    checkout: async (request) => {
      asked.checkouts.push(request);
      return {
        clientSecret: CLIENT_SECRET,
        amountPence: 7_200,
        holdExpiresAt: NOW.toISOString(),
      };
    },
    price: async (request) => {
      asked.prices.push(request);
      if (refuse && request.options?.length) throw new QuoteFailure(409, 'option_unavailable');
      const declined = request.declined ?? [];
      const work = page
        .quote!.lines.filter((line) => !declined.includes(line.key))
        .reduce((sum, line) => sum + line.pricePence, 0);
      const prices = OPTIONS.map((o) => ({
        option: o.option,
        pricePence: o.fixedPence + Math.round((work * o.percentBps) / 10_000),
      }));
      const total =
        work +
        prices.filter((p) => request.options?.includes(p.option)).reduce((sum, p) => sum + p.pricePence, 0);
      const deposit = Math.round(total * 0.3);
      return {
        totalPence: total,
        discountPence: 0,
        vatPence: 0,
        deposit: { duePence: deposit, balancePence: total - deposit },
        dates: [{ day: '2026-10-09', slots: ['pm'] }],
        dateTiers: [],
        serviceOptions: prices,
      };
    },
    refresh: async () => takingPayment(page),
    cancel: async () => takingPayment(page),
    acceptExtraWork: async () => page,
    declineExtraWork: async () => page,
    concern: async () => page,
  };
}

function Page({
  page,
  asked,
  refuse = false,
  api,
}: {
  page: View;
  asked: Asked;
  refuse?: boolean;
  api?: QuoteClient;
}) {
  const [queries] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } }),
  );
  const [gift, setGift] = useState<string | null>(null);
  return (
    <QueryClientProvider client={queries}>
      <ClockProvider value={() => NOW}>
        <QuotePage
          client={api ?? client(page, asked, refuse)}
          loadWallet={fakeWallet(null).load}
          gift={gift}
          onGiftChange={setGift}
        />
      </ClockProvider>
    </QueryClientProvider>
  );
}

const fresh = (): Asked => ({ prices: [], checkouts: [] });

afterEach(cleanup);

describe('the service options on the quote', () => {
  it('words each price as the business set it, until the API prices the choice', () => {
    expect(optionPriceWords(OPTIONS[0])).toBe('+£15');
    expect(optionPriceWords(OPTIONS[1])).toBe('+£30 and 6% of the work');
    expect(optionPriceWords(OPTIONS[1], 4_440)).toBe('+£44.40');
  });

  it('adds and removes an option, the total following the API’s price, and books it with the visit', async () => {
    const user = userEvent.setup();
    const asked = fresh();
    render(<Page page={OPEN} asked={asked} />);
    // The old card's dashed slot opens to the options.
    await user.click(await screen.findByRole('button', { name: /Add to your visit/ }));
    const extras = screen.getByRole('list', { name: 'Add to your visit' });
    expect(within(extras).getAllByRole('checkbox')).toHaveLength(2);
    expect(extras).toHaveTextContent('Guaranteed 2-hour arrival window');
    expect(extras).toHaveTextContent('+£30 and 6% of the work');
    expect(asked.prices).toEqual([]);

    await user.click(within(extras).getByRole('checkbox', { name: /arrival window/ }));
    await waitFor(() => expect(asked.prices.at(-1)).toEqual({ declined: [], options: ['arrival_window'] }));
    // £240 of work, then £30 and 6% of it: £284.40, and its deposit.
    expect(await within(extras).findByText('+£44.40')).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Fri 9 Oct' }));
    expect(screen.getByRole('button', { name: /Book Fri 9 Oct · pay £85.32 deposit/ })).toBeInTheDocument();

    await user.click(within(extras).getByRole('checkbox', { name: /Photo report/ }));
    expect(screen.getByRole('region', { name: 'Meet your handyman' })).toHaveTextContent(
      'about 3.5 hours on site',
    );
    await user.click(within(extras).getByRole('checkbox', { name: /Photo report/ }));
    expect(screen.getByRole('region', { name: 'Meet your handyman' })).toHaveTextContent(
      'about 3 hours on site',
    );
    await user.click(within(extras).getByRole('checkbox', { name: /Photo report/ }));
    await user.click(within(extras).getByRole('checkbox', { name: /arrival window/ }));
    await waitFor(() => expect(asked.prices.at(-1)).toEqual({ declined: [], options: ['photo_report'] }));
    // Repricing the extras keeps the selected day when it is still available.
    expect(screen.getByRole('button', { name: 'Fri 9 Oct' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(await screen.findByRole('button', { name: /Book Fri 9 Oct · pay £76.50 deposit/ }));
    await payInPlace(user);
    expect(asked.checkouts).toEqual([
      { paymentOption: 'deposit_then_balance', day: '2026-10-09', slot: 'pm', options: ['photo_report'] },
    ]);
  });

  it('drops an option the API no longer offers, and says so', async () => {
    const user = userEvent.setup();
    render(<Page page={OPEN} asked={fresh()} refuse />);
    // The old card's dashed slot opens to the options.
    await user.click(await screen.findByRole('button', { name: /Add to your visit/ }));
    const extras = screen.getByRole('list', { name: 'Add to your visit' });
    await user.click(within(extras).getByRole('checkbox', { name: /Photo report/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'One of the extras you added is no longer on offer.',
    );
    await waitFor(() =>
      expect(within(extras).getByRole('checkbox', { name: /Photo report/ })).not.toBeChecked(),
    );
    expect(screen.getByRole('region', { name: 'Meet your handyman' })).toHaveTextContent(
      'about 3 hours on site',
    );
  });

  it('keeps recorded options when cancelling payment and then picking a welcome gift', async () => {
    const user = userEvent.setup();
    const asked = fresh();
    const gift = '0b9e4a52-6c3d-4e1f-8a2b-3c4d5e6f7a81';
    const answered = QuotePageView.parse({
      ...OPEN,
      welcomeGift: {
        minQuotePence: 20_000,
        options: [
          {
            id: gift,
            label: 'Reseal the bath',
            category: 'silicone_sealant',
            listPricePence: 5900,
            minutes: 40,
          },
        ],
      },
      quote: {
        ...OPEN.quote,
        answerable: false,
        totalPence: 25_500,
        deposit: { duePence: 7_650, balancePence: 17_850 },
        lines: [
          ...LINES.map((line) => ({ ...line, answer: 'accepted' })),
          {
            key: 'service_option:photo_report',
            answer: 'accepted',
            description: 'Photo report',
            pricePence: 1_500,
            includesMaterials: false,
            notIncluded: [],
            category: 'other',
            serviceOption: 'photo_report',
          },
        ],
      },
    });
    const held = QuotePageView.parse({
      ...answered,
      dates: [],
      checkout: {
        day: '2026-10-09',
        slot: 'pm',
        paymentOption: 'deposit_then_balance',
        amountPence: 7_650,
        clientSecret: CLIENT_SECRET,
        holdExpiresAt: '2026-10-06T10:20:00.000Z',
      },
    });
    const api = client(answered, asked);
    api.open = async () => held;
    api.price = async (request) => {
      asked.prices.push(request);
      if (request.options?.join(',') !== 'photo_report') throw new QuoteFailure(409, 'lines_fixed');
      return {
        totalPence: 25_500,
        discountPence: 0,
        vatPence: 0,
        deposit: { duePence: 7_650, balancePence: 17_850 },
        dates: [{ day: '2026-10-09', slots: ['pm'] }],
        dateTiers: [],
      };
    };
    render(<Page page={held} asked={asked} api={api} />);
    await user.click(await screen.findByRole('button', { name: 'Cancel this payment and choose again' }));
    await user.click(await screen.findByRole('button', { name: /still yours/ }));
    await user.click(await screen.findByRole('button', { name: /Reseal the bath/ }));
    await waitFor(() =>
      expect(asked.prices.at(-1)).toEqual({ declined: [], gift, options: ['photo_report'] }),
    );
    await user.click(await screen.findByRole('button', { name: 'Fri 9 Oct' }));
    await user.click(screen.getByRole('button', { name: /Book Fri 9 Oct · pay £76.50 deposit/ }));
    await payInPlace(user);
    expect(asked.checkouts[0]).toMatchObject({ gift, options: ['photo_report'] });
  });

  it('shows options already chosen as lines of the quote, and books them as they stand', async () => {
    const user = userEvent.setup();
    const asked = fresh();
    const answered = QuotePageView.parse({
      ...OPEN,
      serviceOptions: undefined,
      quote: {
        ...OPEN.quote,
        answerable: false,
        totalPence: 25_500,
        deposit: { duePence: 7_650, balancePence: 17_850 },
        lines: [
          ...LINES.map((line) => ({ ...line, answer: 'accepted' })),
          {
            key: 'service_option:photo_report',
            answer: 'accepted',
            description: 'Photo report',
            pricePence: 1_500,
            includesMaterials: false,
            notIncluded: [],
            category: 'other',
            serviceOption: 'photo_report',
          },
        ],
      },
    });
    render(<Page page={answered} asked={asked} />);
    const jobs = await screen.findByRole('list', { name: 'The jobs on your quote' });
    expect(jobs).toHaveTextContent('Photo reportAdded to your visit£15');
    expect(screen.queryByRole('list', { name: 'Add to your visit' })).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Fri 9 Oct' }));
    await user.click(screen.getByRole('button', { name: /Book Fri 9 Oct · pay £76.50 deposit/ }));
    await payInPlace(user);
    expect(asked.checkouts[0]).toMatchObject({ options: ['photo_report'] });
    expect(asked.prices).toEqual([]);
  });
});
