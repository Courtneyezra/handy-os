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
    open: async () => page,
    view: async () => page,
    checkout: async (request) => {
      asked.checkouts.push(request);
      return {
        payUrl: 'https://pay.example.invalid/x',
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
          onPay={() => undefined}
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
    expect(asked.checkouts).toEqual([
      { paymentOption: 'deposit_then_balance', day: '2026-10-09', slot: 'pm', options: ['photo_report'] },
    ]);
  });

  // HAO-469, the captain's review choice: the out-of-hours promise follows the days the API offers once
  // it has priced the customer's choices, on the classic page as on the express one.
  it('drops the evenings or weekends promise once pricing the choice leaves no evening or weekend day', async () => {
    const user = userEvent.setup();
    const promised = QuotePageView.parse({
      ...OPEN,
      dates: [{ day: '2026-10-07', slots: ['pm', 'evening'] }],
      quote: {
        ...OPEN.quote!,
        eveningFeePence: 6500,
        presentation: {
          ...OPEN.quote!.presentation,
          fears: 'business',
          guaranteeOrder: ['out_of_hours_business'],
        },
      },
    });
    const base = client(promised, fresh());
    const api: QuoteClient = {
      ...base,
      price: async (request) => ({
        ...(await base.price!(request)),
        dates: [{ day: '2026-10-07', slots: ['pm'] }],
      }),
    };
    render(<Page page={promised} asked={fresh()} api={api} />);
    const guarantee = await screen.findByRole('region', { name: 'The Handy Guarantee' });
    expect(guarantee).toHaveTextContent('We can work evenings or weekends, so you need not close.');
    await user.click(await screen.findByRole('button', { name: /Add to your visit/ }));
    await user.click(
      within(screen.getByRole('list', { name: 'Add to your visit' })).getByRole('checkbox', {
        name: /Photo report/,
      }),
    );
    await waitFor(() =>
      expect(guarantee).not.toHaveTextContent('We can work evenings or weekends, so you need not close.'),
    );
    // The daytime day repriced onto the page is still there to book.
    expect(await screen.findByRole('button', { name: 'Wed 7 Oct' })).toBeEnabled();
  });

  // Review of HAO-469: a choice the API cannot price leaves no confirmed offer on the classic page either.
  it('drops the evenings or weekends promise when pricing the choice is refused', async () => {
    const user = userEvent.setup();
    const promised = QuotePageView.parse({
      ...OPEN,
      dates: [{ day: '2026-10-07', slots: ['pm', 'evening'] }],
      quote: {
        ...OPEN.quote!,
        eveningFeePence: 6500,
        presentation: {
          ...OPEN.quote!.presentation,
          fears: 'business',
          guaranteeOrder: ['out_of_hours_business'],
        },
      },
    });
    const base = client(promised, fresh());
    const api: QuoteClient = {
      ...base,
      price: async () => {
        throw new QuoteFailure(200, 'needs_confirmation');
      },
    };
    render(<Page page={promised} asked={fresh()} api={api} />);
    const guarantee = await screen.findByRole('region', { name: 'The Handy Guarantee' });
    expect(guarantee).toHaveTextContent('We can work evenings or weekends, so you need not close.');
    await user.click(await screen.findByRole('button', { name: /Add to your visit/ }));
    await user.click(
      within(screen.getByRole('list', { name: 'Add to your visit' })).getByRole('checkbox', {
        name: /Photo report/,
      }),
    );
    await waitFor(() =>
      expect(guarantee).not.toHaveTextContent('We can work evenings or weekends, so you need not close.'),
    );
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
        payUrl: 'https://pay.example.invalid/x',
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
    expect(asked.checkouts[0]).toMatchObject({ options: ['photo_report'] });
    expect(asked.prices).toEqual([]);
  });
});

describe("the tenant's day picker on a landlord's own job", () => {
  const PICKER = {
    option: 'tenant_liaison',
    label: 'Your tenant picks the day',
    summary: 'We text your tenant a link with no price on it.',
    fixedPence: 0,
    percentBps: 0,
    minutes: 15,
    free: 'first_job',
  } as const;
  const landlordPage = (tenantAtHome: boolean) =>
    QuotePageView.parse({
      ...OPEN,
      repairHome: '14 Test Road, Beeston, NG9 2AB',
      serviceOptions: [OPTIONS[0], PICKER],
      landlord: {
        savedCard: null,
        limitPence: 0,
        withinLimit: false,
        tenantDays: [],
        bookedUnderLimit: false,
        ownJob: true,
        ...(tenantAtHome ? { tenantAtHome: true } : {}),
      },
    });
  /** The API prices the picker at nothing and the photo report at £15, as for a landlord's first job. */
  const withPicker = (page: View, asked: Asked): QuoteClient => ({
    ...client(page, asked),
    price: async (request) => {
      asked.prices.push(request);
      const work = 24_000;
      const total = work + (request.options?.includes('photo_report') ? 1_500 : 0);
      return {
        totalPence: total,
        discountPence: 0,
        vatPence: 0,
        deposit: { duePence: Math.round(total * 0.3), balancePence: total - Math.round(total * 0.3) },
        dates: [{ day: '2026-10-09', slots: ['pm'] }],
        dateTiers: [],
        serviceOptions: [
          { option: 'photo_report', pricePence: 1_500 },
          { option: 'tenant_liaison', pricePence: 0 },
        ],
      };
    },
  });

  it('is offered beside the pay sheet, free on the first job, and not listed again under Add to your visit', async () => {
    const user = userEvent.setup();
    render(<Page page={landlordPage(true)} asked={fresh()} api={withPicker(landlordPage(true), fresh())} />);
    expect(await screen.findByRole('checkbox', { name: /Your tenant picks the day/ })).not.toBeChecked();
    expect(screen.getByText(/Free on your first job/)).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: /Add to your visit/ }));
    const extras = screen.getByRole('list', { name: 'Add to your visit' });
    expect(within(extras).queryByText(/tenant picks/i)).toBeNull();
  });

  it('asks who lives there when nobody is on record, holds payment until it has them, and sends them with the extra', async () => {
    const user = userEvent.setup();
    const asked = fresh();
    render(<Page page={landlordPage(false)} asked={asked} api={withPicker(landlordPage(false), asked)} />);
    await user.click(await screen.findByRole('checkbox', { name: /Your tenant picks the day/ }));
    await user.click(await screen.findByRole('button', { name: 'Fri 9 Oct' }));
    expect(screen.queryByRole('button', { name: /Book Fri 9 Oct/ })).toBeNull();
    expect(screen.getByText(/Give your tenant’s first name and mobile number/)).toBeInTheDocument();
    await user.type(screen.getByLabelText(/first name/i), ' Priya ');
    await user.type(screen.getByLabelText(/mobile number/i), '07700 900 881');
    await user.click(await screen.findByRole('button', { name: /Book Fri 9 Oct/ }));
    expect(asked.checkouts).toEqual([
      {
        paymentOption: 'deposit_then_balance',
        day: '2026-10-09',
        slot: 'pm',
        options: ['tenant_liaison'],
        tenant: { firstName: 'Priya', mobile: '07700 900 881' },
      },
    ]);
  });

  it('asks for no tenant where one is on record', async () => {
    const user = userEvent.setup();
    const asked = fresh();
    render(<Page page={landlordPage(true)} asked={asked} api={withPicker(landlordPage(true), asked)} />);
    await user.click(await screen.findByRole('checkbox', { name: /Your tenant picks the day/ }));
    expect(screen.queryByLabelText(/first name/i)).toBeNull();
    await user.click(await screen.findByRole('button', { name: 'Fri 9 Oct' }));
    await user.click(await screen.findByRole('button', { name: /Book Fri 9 Oct/ }));
    expect(asked.checkouts).toEqual([
      { paymentOption: 'deposit_then_balance', day: '2026-10-09', slot: 'pm', options: ['tenant_liaison'] },
    ]);
  });
});
