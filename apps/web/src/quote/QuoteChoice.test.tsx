// @vitest-environment jsdom
/**
 * The customer's choices on the quote page (PRD requirements 20 to 22): the explanation first, each
 * line approved or declined, the date tier and its days, the hold and the deposit, and the job's
 * status with "message us". The client answers the contract; no session, no network.
 */
import '@testing-library/jest-dom/vitest';
import '../test/dom';
import {
  QuotePageView,
  type QuoteCheckoutRequest,
  type QuoteChoicePriceRequest,
  type QuotePageView as View,
} from '@handy-os/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { ClockProvider } from '../lib/clock';
import { QuoteFailure, type QuoteClient } from './api';
import { QuotePage } from './QuotePage';

const NOW = new Date('2026-10-06T10:00:00.000Z');
const line = (key: string, description: string, pricePence: number) => ({
  key,
  answer: null,
  description,
  pricePence,
  includesMaterials: false,
  notIncluded: [],
});
const tier = (over: Record<string, unknown>) => ({
  label: 'Pick a Day',
  summary: 'Pick the exact date',
  chooser: 'exact_date',
  discountBps: 0,
  discountLabel: '',
  maxDates: 1,
  windowDays: 1,
  confirmNoticeHours: 0,
  popular: false,
  totalPence: 26_400,
  discountPence: 0,
  depositPence: 8_800,
  days: [],
  ...over,
});

const CHOOSING = QuotePageView.parse({
  state: 'open',
  business: { name: 'Handy Services', vatNumber: null, whatsapp: '+447700900123' },
  customerFirstName: 'Dana',
  handymanName: 'Sam',
  jobTitle: 'Three small jobs',
  quote: {
    explanation: 'Three small jobs in one visit: the tap, the shelves and the back door.',
    answerable: true,
    headline: 'Three jobs, one visit',
    message: null,
    bullets: [],
    lines: [
      line('line_1', 'Fix the dripping kitchen tap', 9_300),
      line('line_2', 'Put up three shelves', 11_100),
      line('line_3', 'Ease the sticking back door', 6_000),
    ],
    totalPence: 26_400,
    vatPence: 0,
    deposit: { duePence: 8_800, balancePence: 17_600 },
    payInFull: { duePence: 25_608, discountPence: 792 },
    estimatedMinutes: 240,
    dateTiers: [
      tier({
        tier: 'pick_a_day',
        days: [
          { day: '2026-10-07', slots: ['am', 'pm'], reason: null },
          { day: '2026-10-08', slots: ['am'], reason: null },
        ],
      }),
      tier({
        tier: 'flex',
        label: 'Flex',
        summary: 'Up to 3 dates within 7 days',
        chooser: 'up_to_dates',
        discountBps: 1000,
        discountLabel: '−10% on labour',
        maxDates: 3,
        windowDays: 7,
        popular: true,
        totalPence: 23_800,
        discountPence: 2_600,
        depositPence: 8_000,
        days: [
          { day: '2026-10-09', slots: ['am'], reason: 'Already nearby that morning' },
          { day: '2026-10-07', slots: ['pm'], reason: 'On his way back from a job' },
          { day: '2026-10-12', slots: ['am'], reason: 'First job of his day' },
          { day: '2026-10-13', slots: ['am'], reason: 'Next door to his next job' },
        ],
      }),
      tier({
        tier: 'relax',
        label: 'Relax',
        summary: 'Any 14-day window, we pick the day',
        chooser: 'business_picks',
        discountBps: 1500,
        discountLabel: '−15% on labour',
        windowDays: 14,
        confirmNoticeHours: 24,
        totalPence: 22_400,
        discountPence: 4_000,
        depositPence: 7_600,
      }),
    ],
  },
  priceLockedUntil: '2026-10-08T10:00:00.000Z',
  canRefresh: false,
  dates: [
    { day: '2026-10-07', slots: ['am', 'pm'] },
    { day: '2026-10-08', slots: ['am'] },
  ],
  checkout: null,
  booking: null,
  extraWork: null,
});

const BANDED = {
  ...CHOOSING,
  quote: {
    ...CHOOSING.quote!,
    dateTiers: CHOOSING.quote!.dateTiers.map((tier) =>
      tier.tier === 'pick_a_day'
        ? {
            ...tier,
            days: [
              {
                day: '2026-10-07',
                slots: ['am', 'pm'] as Array<'am' | 'pm'>,
                reason: null,
                band: { kind: 'nearby' as const, pence: 0, label: 'We’re nearby' },
              },
              {
                day: '2026-10-08',
                slots: ['am'] as Array<'am'>,
                reason: null,
                band: { kind: 'new_day' as const, pence: 2_000, label: '+£20' },
              },
            ],
          }
        : tier,
    ),
  },
};

/** The old card's cross on a job: it saves the job for another visit. */
const cross = (job: string) =>
  screen.findByRole('button', { name: `Cross off ${job}: save it for another visit` });
/** The same button once crossed: it puts the job back on this visit. */
const crossed = (job: string) => screen.queryByRole('button', { name: `Add ${job} back to this visit` });

interface Asked {
  checkouts: QuoteCheckoutRequest[];
  prices: QuoteChoicePriceRequest[];
  messages: number;
  paid: string[];
}

function renderPage(
  page: View,
  options: { messageUs?: boolean; cancelPage?: View; client?: Partial<QuoteClient> } = {},
): Asked {
  const asked: Asked = { checkouts: [], prices: [], messages: 0, paid: [] };
  const client: QuoteClient = {
    open: async () => page,
    view: async () => page,
    checkout: async (request) => {
      asked.checkouts.push(request);
      return {
        payUrl: 'https://pay.example.invalid/abc',
        amountPence: 6_000,
        holdExpiresAt: '2026-10-06T10:20:00.000Z',
      };
    },
    refresh: async () => page,
    cancel: async () => options.cancelPage ?? page,
    acceptExtraWork: async () => page,
    declineExtraWork: async () => page,
    concern: async () => page,
    price: async (request) => {
      asked.prices.push(request);
      return request.tier === 'flex'
        ? {
            totalPence: 18_400,
            discountPence: 2_000,
            vatPence: 0,
            deposit: { duePence: 6_000, balancePence: 12_400 },
          }
        : {
            totalPence: 20_400,
            discountPence: 0,
            vatPence: 0,
            deposit: { duePence: 6_900, balancePence: 13_500 },
          };
    },
    ...(options.messageUs === false
      ? {}
      : {
          messageUs: async () => {
            asked.messages += 1;
            return { sent: true, whatsapp: '+447700900123' };
          },
        }),
  };
  Object.assign(client, options.client);
  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  render(
    <QueryClientProvider client={queries}>
      <ClockProvider value={() => NOW}>
        <QuotePage client={client} onPay={(url) => asked.paid.push(url)} />
      </ClockProvider>
    </QueryClientProvider>,
  );
  return asked;
}

afterEach(cleanup);

describe('the quote page with lines to answer and date tiers', () => {
  it('leads with the explanation, opens on Flex and shows its price', async () => {
    renderPage(CHOOSING);
    const explanation = await screen.findByRole('region', { name: 'What we will do' });
    expect(explanation).toHaveTextContent('Three small jobs in one visit');
    // The explanation comes before the price.
    const price = screen.getByRole('region', { name: 'Your price' });
    expect(explanation.compareDocumentPosition(price) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('radio', { name: /Flex/ })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: /Flex/ })).toHaveTextContent('Most popular');
    expect(screen.getByRole('radio', { name: /Flex/ })).toHaveTextContent('−10% on labour');
    expect(screen.getByRole('radio', { name: /Flex/ })).toHaveTextContent('£238 in all.');
    expect(screen.getByRole('radio', { name: /Relax/ })).toHaveTextContent('−15% on labour');
    expect(screen.getByRole('radio', { name: /Pick a Day/ })).toHaveTextContent('Full price');
    expect(price).toHaveTextContent('£238');
    expect(price).toHaveTextContent('Flex saves you £26');
  });

  it('declines a line, re-prices what is kept, keeps the last line, and holds the Flex dates', async () => {
    const user = userEvent.setup();
    const asked = renderPage(CHOOSING);
    await user.click(await cross('Ease the sticking back door'));
    expect(crossed('Ease the sticking back door')).toHaveAttribute('aria-pressed', 'true');
    expect(await screen.findByText(/1 job saved for another visit. Full quote £264./)).toBeInTheDocument();
    expect(asked.prices).toEqual([{ declined: ['line_3'], tier: 'flex' }]);
    expect((await screen.findAllByText('£184')).length).toBeGreaterThan(0);

    // With the shelves declined too, the tap is the last line: it cannot be declined.
    await user.click(await cross('Put up three shelves'));
    expect(
      screen.queryByRole('button', { name: /Cross off Fix the dripping kitchen tap/ }),
    ).not.toBeInTheDocument();
    await user.click(crossed('Put up three shelves')!);

    // Flex: up to three dates, numbered, each with its route reason; a fourth drops the oldest.
    const hold = () => screen.getByRole('button', { name: /Hold my dates/ });
    expect(screen.queryByRole('button', { name: /Hold my dates/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Pick your dates to hold and pay/)).toBeInTheDocument();
    expect(screen.getByText(/Already nearby that morning/)).toBeInTheDocument();
    for (const day of ['Fri 9 Oct', 'Wed 7 Oct', 'Mon 12 Oct', 'Tue 13 Oct'])
      await user.click(screen.getByRole('button', { name: new RegExp(day) }));
    expect(screen.getByRole('button', { name: /Fri 9 Oct/ })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('3 picked.')).toBeInTheDocument();
    await user.click(hold());
    expect(asked.checkouts).toEqual([
      {
        paymentOption: 'deposit_then_balance',
        tier: 'flex',
        declined: ['line_3'],
        days: ['2026-10-07', '2026-10-12', '2026-10-13'],
      },
    ]);
    expect(asked.paid).toEqual(['https://pay.example.invalid/abc']);
  });

  // The founder's choice for a customer who asks for a price two ways: the quote shows both as
  // either-or lines and the customer keeps one.
  it('follows the option of a pair she keeps: its materials, and no job saved for later', async () => {
    const user = userEvent.setup();
    const [tap, shelves, door] = CHOOSING.quote!.lines;
    const rehang = {
      ...door!,
      key: 'rehang',
      description: 'Rehang the back door on new hinges',
      pricePence: 8_200,
      includesMaterials: true,
      materialsPence: 1_400,
      materials: [{ name: 'Butt hinges', quantity: 3 }],
      eitherOr: { group: 'line_3', counted: false },
    };
    renderPage({
      ...CHOOSING,
      quote: {
        ...CHOOSING.quote!,
        lines: [tap!, shelves!, { ...door!, eitherOr: { group: 'line_3', counted: true } }, rehang],
      },
    });
    const materialsNote = () => screen.queryByText(/Your deposit covers your materials in full/);
    const rehung = await screen.findByRole('radio', { name: 'Keep Rehang the back door on new hinges' });
    expect(materialsNote()).not.toBeInTheDocument();

    await user.click(rehung);
    expect(materialsNote()).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Fri 9 Oct/ }));
    expect(await screen.findByRole('button', { name: /Hold my dates/ })).toBeInTheDocument();
    expect(screen.getAllByText('Total').length).toBeGreaterThan(0);
    expect(screen.queryByText('This visit')).not.toBeInTheDocument();
  });

  it('books Priority at its premium with no early-start tick', async () => {
    const user = userEvent.setup();
    const quote = CHOOSING.quote!;
    const withPriority = QuotePageView.parse({
      ...CHOOSING,
      quote: {
        ...quote,
        dateTiers: [
          tier({
            tier: 'priority',
            label: 'Priority',
            summary: 'Next working day or within 48 hours',
            premiumPence: 3_000,
            premiumLabel: '+20% on labour',
            totalPence: 29_400,
            depositPence: 9_700,
            days: [{ day: '2026-10-07', slots: ['am', 'pm'], reason: null }],
          }),
          ...quote.dateTiers,
        ],
      },
    });
    const asked = renderPage(withPriority);
    const card = await screen.findByRole('radio', { name: /Priority/ });
    expect(card).toHaveTextContent('+£30');
    expect(card).toHaveTextContent('£294');
    await user.click(card);
    expect(screen.getByRole('region', { name: 'Your price' })).toHaveTextContent('Priority adds £30');
    expect(screen.getByText(/within 48 hours, for £30 more \(\+20% on labour\)/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Wed 7 Oct, Priority' }));
    await user.click(screen.getByRole('button', { name: /Morning/ }));
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Book Wed 7 Oct · pay £97 deposit' }));
    expect(asked.checkouts).toEqual([
      {
        paymentOption: 'deposit_then_balance',
        tier: 'priority',
        day: '2026-10-07',
        slot: 'am',
      },
    ]);
  });

  it('books Pick a Day on a date and a part of it, at the full price', async () => {
    const user = userEvent.setup();
    const asked = renderPage(CHOOSING);
    await user.click(await screen.findByRole('radio', { name: /Pick a Day/ }));
    expect(screen.getByRole('region', { name: 'Your price' })).toHaveTextContent('£264');
    await user.click(screen.getByRole('button', { name: 'Wed 7 Oct' }));
    await user.click(screen.getByRole('button', { name: /Afternoon/ }));
    await user.click(screen.getByRole('button', { name: 'Book Wed 7 Oct · pay £88 deposit' }));
    expect(asked.checkouts).toEqual([
      { paymentOption: 'deposit_then_balance', tier: 'pick_a_day', day: '2026-10-07', slot: 'pm' },
    ]);
  });

  it("shows Pick a Day's route band on each day before the tap, and totals the day picked from the API", async () => {
    const user = userEvent.setup();
    const asked = renderPage(BANDED, {
      client: {
        price: async (request) => {
          asked.prices.push(request);
          return {
            totalPence: 28_400,
            discountPence: 0,
            routeBandPence: 2_000,
            vatPence: 0,
            deposit: { duePence: 9_400, balancePence: 19_000 },
          };
        },
      },
    });
    await user.click(await screen.findByRole('radio', { name: /Pick a Day/ }));
    // The band is on each day before the customer picks it, and the grid says what it means.
    expect(screen.getByRole('button', { name: 'Wed 7 Oct, We’re nearby' })).toHaveTextContent('We’re nearby');
    expect(screen.getByRole('button', { name: 'Thu 8 Oct, +£20' })).toHaveTextContent('+£20');
    expect(screen.getByText(/A set day costs more when it means a separate trip out/)).toBeInTheDocument();
    // A nearby day is the full price, with nothing to ask.
    await user.click(screen.getByRole('button', { name: 'Wed 7 Oct, We’re nearby' }));
    await user.click(screen.getByRole('button', { name: /Afternoon/ }));
    expect(screen.getByRole('region', { name: 'Your price' })).toHaveTextContent('£264');
    expect(asked.prices).toEqual([]);
    // A day the job opens for him is priced by the API: the band is in the total and the deposit.
    await user.click(screen.getByRole('button', { name: 'Thu 8 Oct, +£20' }));
    expect(await screen.findByText('Your day adds £20')).toBeInTheDocument();
    expect(asked.prices).toEqual([{ declined: [], tier: 'pick_a_day', day: '2026-10-08' }]);
    expect(screen.getByRole('region', { name: 'Your price' })).toHaveTextContent('£284');
    await user.click(screen.getByRole('button', { name: 'Book Thu 8 Oct · pay £94 deposit' }));
    expect(asked.checkouts).toEqual([
      { paymentOption: 'deposit_then_balance', tier: 'pick_a_day', day: '2026-10-08', slot: 'am' },
    ]);
  });

  it('announces a quiet day’s saving before and after the pick, from the API and charges the amount it showed (HAO-1822 part 7)', async () => {
    const user = userEvent.setup();
    const quiet = {
      ...BANDED,
      quote: {
        ...BANDED.quote!,
        dateTiers: BANDED.quote!.dateTiers.map((tier) =>
          tier.tier === 'pick_a_day'
            ? {
                ...tier,
                days: tier.days!.map((day) =>
                  day.day === '2026-10-08'
                    ? {
                        ...day,
                        band: {
                          kind: 'nearby' as const,
                          pence: 0,
                          label: 'We’re nearby',
                          date: { pence: -1_000, reason: 'A quiet day for us' },
                        },
                      }
                    : day,
                ),
              }
            : tier,
        ),
      },
    };
    const asked = renderPage(quiet, {
      client: {
        price: async () => ({
          totalPence: 25_400,
          discountPence: 0,
          routeBandPence: 0,
          datePricePence: -1_000,
          vatPence: 0,
          deposit: { duePence: 8_500, balancePence: 16_900 },
        }),
      },
    });
    await user.click(await screen.findByRole('radio', { name: /Pick a Day/ }));
    // Before a day is picked, the saving is announced beside the grid.
    const before = screen.getByText(/Quiet days take money off: Thu 8 £10 off/);
    expect(before).toHaveAttribute('role', 'status');
    await user.click(screen.getByRole('button', { name: /Thu 8 Oct/ }));
    const note = await screen.findByText(/A quiet day for us: takes off £10/);
    expect(note).toHaveAttribute('role', 'status');
    expect(screen.getByRole('region', { name: 'Your price' })).toHaveTextContent('£254');
    await user.click(screen.getByRole('button', { name: 'Book Thu 8 Oct · pay £85 deposit' }));
    expect(asked.checkouts).toEqual([
      { paymentOption: 'deposit_then_balance', tier: 'pick_a_day', day: '2026-10-08', slot: 'am' },
    ]);
  });

  it('keeps a banded day picked after a line is declined while the day is priced, and books it', async () => {
    const user = userEvent.setup();
    const asked = renderPage(BANDED, {
      client: {
        price: async (request) => {
          asked.prices.push(request);
          return request.day
            ? {
                totalPence: 22_400,
                discountPence: 0,
                routeBandPence: 2_000,
                vatPence: 0,
                deposit: { duePence: 7_500, balancePence: 14_900 },
              }
            : {
                totalPence: 20_400,
                discountPence: 0,
                vatPence: 0,
                deposit: { duePence: 6_900, balancePence: 13_500 },
              };
        },
      },
    });
    await user.click(await cross('Ease the sticking back door'));
    await user.click(await screen.findByRole('radio', { name: /Pick a Day/ }));
    await user.click(await screen.findByRole('button', { name: 'Thu 8 Oct, +£20' }));
    expect(await screen.findByText('Your day adds £20')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Thu 8 Oct, +£20' })).toHaveAttribute('aria-pressed', 'true');
    expect(asked.prices).toContainEqual({ declined: ['line_3'], tier: 'pick_a_day', day: '2026-10-08' });
    await user.click(screen.getByRole('button', { name: 'Book Thu 8 Oct · pay £75 deposit' }));
    expect(asked.checkouts).toEqual([
      {
        paymentOption: 'deposit_then_balance',
        tier: 'pick_a_day',
        declined: ['line_3'],
        day: '2026-10-08',
        slot: 'am',
      },
    ]);
  });

  it('keeps a picked banded day while a subsequent decline reloads pricing, and books it', async () => {
    const user = userEvent.setup();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const asked = renderPage(BANDED, {
      client: {
        price: async (request) => {
          asked.prices.push(request);
          if (request.declined?.length) await pending;
          return {
            totalPence: 22_400,
            discountPence: 0,
            routeBandPence: request.day ? 2_000 : 0,
            vatPence: 0,
            deposit: { duePence: 7_500, balancePence: 14_900 },
          };
        },
      },
    });
    await user.click(await screen.findByRole('radio', { name: /Pick a Day/ }));
    await user.click(screen.getByRole('button', { name: 'Thu 8 Oct, +£20' }));
    await screen.findByText('Your day adds £20');
    await user.click(await cross('Ease the sticking back door'));
    expect(screen.getByRole('button', { name: 'Thu 8 Oct, +£20' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: /Book Thu 8 Oct/ })).not.toBeInTheDocument();
    await act(async () => {
      release();
      await pending;
    });
    const book = await screen.findByRole('button', { name: 'Book Thu 8 Oct · pay £75 deposit' });
    await user.click(book);
    expect(asked.checkouts).toEqual([
      {
        paymentOption: 'deposit_then_balance',
        tier: 'pick_a_day',
        declined: ['line_3'],
        day: '2026-10-08',
        slot: 'am',
      },
    ]);
  });

  it('leaves the day to the business for Relax: no date to pick, the place is held and paid for', async () => {
    const user = userEvent.setup();
    const asked = renderPage(CHOOSING);
    await user.click(await screen.findByRole('radio', { name: /Relax/ }));
    expect(
      screen.getByText(/we pick the one on Sam's round and confirm it 24 hours ahead/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Wed 7 Oct' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Hold my place · pay £76 deposit' }));
    expect(asked.checkouts).toEqual([{ paymentOption: 'deposit_then_balance', tier: 'relax' }]);
  });

  it('refreshes selection dates and prices again when checkout reveals a revised quote', async () => {
    const user = userEvent.setup();
    let revision = 0;
    let priceCalls = 0;
    const revised = QuotePageView.parse({
      ...CHOOSING,
      quote: { ...CHOOSING.quote!, versionId: '00000000-0000-4000-8000-000000000002' },
    });
    renderPage(
      QuotePageView.parse({
        ...CHOOSING,
        quote: { ...CHOOSING.quote!, versionId: '00000000-0000-4000-8000-000000000001' },
      }),
      {
        client: {
          view: async () => revised,
          checkout: async () => {
            revision = 1;
            throw new QuoteFailure(409, 'quote_changed');
          },
          price: async () => {
            priceCalls += 1;
            return {
              totalPence: revision ? 21_000 : 18_000,
              discountPence: 0,
              vatPence: 0,
              deposit: { duePence: revision ? 7_000 : 6_000, balancePence: revision ? 14_000 : 12_000 },
              dates: [{ day: '2026-10-08', slots: ['pm'] }],
              dateTiers: [
                {
                  ...CHOOSING.quote!.dateTiers[1]!,
                  days: [{ day: '2026-10-08', slots: ['pm'], reason: 'A shorter visit fits here' }],
                },
              ],
            };
          },
        },
      },
    );
    const door = await cross('Ease the sticking back door');
    await user.click(door);
    expect((await screen.findAllByText('£180')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /Fri 9 Oct/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Thu 8 Oct/ }));
    await user.click(screen.getByRole('button', { name: /Hold my dates · pay £60 deposit/ }));
    expect((await screen.findAllByText('£210')).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /Thu 8 Oct/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /Hold my dates · pay £70 deposit/ })).toBeEnabled();
    expect(priceCalls).toBeGreaterThanOrEqual(2);
  });

  it('refreshes partial availability after checkout refuses a taken date on the same version', async () => {
    const user = userEvent.setup();
    let taken = false;
    const checkouts: QuoteCheckoutRequest[] = [];
    const asked = renderPage(CHOOSING, {
      client: {
        price: async () => ({
          totalPence: 18_400,
          discountPence: 0,
          vatPence: 0,
          deposit: { duePence: 6_000, balancePence: 12_400 },
          dateTiers: [
            {
              ...CHOOSING.quote!.dateTiers[1]!,
              days: taken
                ? [{ day: '2026-10-12', slots: ['am'], reason: null }]
                : [{ day: '2026-10-09', slots: ['am'], reason: null }],
            },
          ],
        }),
        checkout: async (request) => {
          checkouts.push(request);
          if (!taken) {
            taken = true;
            throw new QuoteFailure(409, 'slot_unavailable');
          }
          return {
            payUrl: 'https://pay.example.invalid/retry',
            amountPence: 6_000,
            holdExpiresAt: '2026-10-06T10:20:00.000Z',
          };
        },
      },
    });
    const door = await cross('Ease the sticking back door');
    await user.click(door);
    await user.click(await screen.findByRole('button', { name: /Fri 9 Oct/ }));
    await user.click(screen.getByRole('button', { name: /Hold my dates/ }));
    await screen.findByRole('button', { name: /Mon 12 Oct/ });
    expect(screen.queryByRole('button', { name: /Fri 9 Oct/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Pick your dates to hold and pay/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Mon 12 Oct/ }));
    await user.click(screen.getByRole('button', { name: /Hold my dates/ }));
    expect(checkouts.at(-1)?.days).toEqual(['2026-10-12']);
    expect(asked.paid).toEqual(['https://pay.example.invalid/retry']);
  });

  it('drops removed declines after a revision while keeping choices for remaining lines', async () => {
    const user = userEvent.setup();
    let revised = false;
    const prices: QuoteChoicePriceRequest[] = [];
    const checkouts: QuoteCheckoutRequest[] = [];
    const next = QuotePageView.parse({
      ...CHOOSING,
      quote: {
        ...CHOOSING.quote!,
        versionId: '00000000-0000-4000-8000-000000000002',
        lines: CHOOSING.quote!.lines.filter((line) => line.key !== 'line_3'),
      },
    });
    const asked = renderPage(CHOOSING, {
      client: {
        view: async () => next,
        price: async (request) => {
          prices.push(request);
          if (revised && request.declined?.includes('line_3')) throw new QuoteFailure(409, 'lines_fixed');
          return {
            totalPence: revised ? 15_000 : 18_400,
            discountPence: 0,
            vatPence: 0,
            deposit: { duePence: 6_000, balancePence: revised ? 9_000 : 12_400 },
          };
        },
        checkout: async (request) => {
          checkouts.push(request);
          if (!revised) {
            revised = true;
            throw new QuoteFailure(409, 'lines_fixed');
          }
          if (request.declined?.includes('line_3')) throw new QuoteFailure(409, 'lines_fixed');
          return {
            payUrl: 'https://pay.example.invalid/retry',
            amountPence: 6_000,
            holdExpiresAt: '2026-10-06T10:20:00.000Z',
          };
        },
      },
    });
    for (const name of ['Put up three shelves', 'Ease the sticking back door']) {
      const group = await cross(name);
      await user.click(group);
    }
    expect((await screen.findAllByText('£184')).length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: /Fri 9 Oct/ }));
    await user.click(screen.getByRole('button', { name: /Hold my dates/ }));
    expect((await screen.findAllByText('£150')).length).toBeGreaterThan(0);
    expect(prices.at(-1)).toEqual({ tier: 'flex', declined: ['line_2'] });
    expect(screen.queryByRole('button', { name: /Ease the sticking back door/ })).not.toBeInTheDocument();
    expect(crossed('Put up three shelves')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /Fri 9 Oct/ })).toHaveAttribute('aria-pressed', 'true');
    await user.click(await screen.findByRole('button', { name: /Hold my dates/ }));
    expect(checkouts.at(-1)).toEqual({
      paymentOption: 'deposit_then_balance',
      tier: 'flex',
      declined: ['line_2'],
      days: ['2026-10-09'],
    });
    expect(asked.paid).toEqual(['https://pay.example.invalid/retry']);
  });

  it('retries payment with recorded declines after cancelling and updating the quote', async () => {
    const user = userEvent.setup();
    const answered = QuotePageView.parse({
      ...CHOOSING,
      quote: {
        ...CHOOSING.quote!,
        answerable: false,
        lines: CHOOSING.quote!.lines.map((l, i) => ({ ...l, answer: i === 2 ? 'declined' : 'accepted' })),
      },
    });
    const pending = QuotePageView.parse({
      ...CHOOSING,
      checkout: {
        paymentOption: 'deposit_then_balance',
        day: '2026-10-09',
        slot: 'am',
        payUrl: 'https://pay.example.invalid/abc',
        amountPence: 6_000,
        holdExpiresAt: '2026-10-06T10:20:00.000Z',
      },
    });
    const asked = renderPage(pending, { cancelPage: answered });
    await user.click(await screen.findByRole('button', { name: 'Cancel this payment and choose again' }));
    await user.click(await screen.findByRole('button', { name: /Fri 9 Oct/ }));
    await user.click(screen.getByRole('button', { name: /Hold my dates/ }));
    expect(asked.checkouts).toEqual([
      { paymentOption: 'deposit_then_balance', tier: 'flex', declined: ['line_3'], days: ['2026-10-09'] },
    ]);
    expect(asked.paid).toEqual(['https://pay.example.invalid/abc']);
  });

  it('keeps recorded answers fixed while letting a new line be declined', async () => {
    const user = userEvent.setup();
    const mixed = QuotePageView.parse({
      ...CHOOSING,
      quote: {
        ...CHOOSING.quote!,
        lines: [
          ...CHOOSING.quote!.lines.map((line, i) => ({ ...line, answer: i === 2 ? 'declined' : 'accepted' })),
          line('patch', 'Paint a patch', 3_000),
        ],
      },
    });
    const asked = renderPage(mixed);
    const patch = await cross('Paint a patch');
    expect(screen.getAllByRole('button', { name: /^Cross off/ })).toHaveLength(1);
    expect(screen.getAllByText('Approved')).toHaveLength(2);
    expect(screen.getByText('Declined: left for another visit')).toBeInTheDocument();
    await user.click(patch);
    expect((await screen.findAllByText('£184')).length).toBeGreaterThan(0);
    expect(asked.prices.at(-1)).toEqual({ tier: 'flex', declined: ['line_3', 'patch'] });
    await user.click(screen.getByRole('button', { name: /Fri 9 Oct/ }));
    await user.click(screen.getByRole('button', { name: /Hold my dates/ }));
    expect(asked.checkouts.at(-1)).toEqual({
      paymentOption: 'deposit_then_balance',
      tier: 'flex',
      declined: ['line_3', 'patch'],
      days: ['2026-10-09'],
    });
  });

  it('shows the answers once recorded, with nothing left to answer', async () => {
    const answered = QuotePageView.parse({
      ...CHOOSING,
      quote: {
        ...CHOOSING.quote!,
        answerable: false,
        lines: CHOOSING.quote!.lines.map((l, i) => ({ ...l, answer: i === 2 ? 'declined' : 'accepted' })),
      },
    });
    renderPage(answered);
    const jobs = await screen.findByRole('list', { name: 'The jobs on your quote' });
    expect(within(jobs).getAllByText('Approved')).toHaveLength(2);
    expect(within(jobs).getByText('Declined: left for another visit')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Cross off/ })).not.toBeInTheDocument();
  });
});

describe('the job status page', () => {
  const booked = QuotePageView.parse({
    ...CHOOSING,
    state: 'accepted',
    dates: [],
    quote: {
      ...CHOOSING.quote!,
      answerable: false,
      dateTiers: [],
      lines: CHOOSING.quote!.lines.map((l, i) => ({ ...l, answer: i === 2 ? 'declined' : 'accepted' })),
    },
    booking: { days: ['2026-10-09'], slot: 'am', paidPence: 6_000, balancePence: 12_400, invoiceUrl: null },
    visit: 'on_the_way',
    photos: [],
  });

  it('shows approved, booked, on the way and complete, and messages the customer through the business', async () => {
    const user = userEvent.setup();
    const asked = renderPage(booked);
    const status = await screen.findByRole('region', { name: 'Your booking' });
    const steps = within(status).getByLabelText('Your job');
    expect(steps).toHaveTextContent('Approved');
    expect(steps).toHaveTextContent('2 jobs approved · £60 paid');
    expect(steps).toHaveTextContent('Booked');
    expect(steps).toHaveTextContent('On the waySam has set off');
    expect(steps).toHaveTextContent('Complete');
    await user.click(within(status).getByRole('button', { name: 'Message us' }));
    expect(asked.messages).toBe(1);
    expect(await within(status).findByRole('status')).toHaveTextContent(
      'We have sent you a WhatsApp from Handy Services. Reply to it and we will help.',
    );
    expect(within(status).getByRole('link', { name: 'Open WhatsApp' })).toHaveAttribute(
      'href',
      'https://wa.me/447700900123',
    );
  });

  it('lists only kept jobs as completed while retaining declined work in the quote', async () => {
    renderPage(QuotePageView.parse({ ...booked, visit: 'done' }));
    const completed = await screen.findByLabelText('What was done');
    expect(completed).toHaveTextContent('Fix the dripping kitchen tap');
    expect(completed).toHaveTextContent('Put up three shelves');
    expect(completed).not.toHaveTextContent('Ease the sticking back door');
    cleanup();
    renderPage(booked);
    const history = await screen.findByRole('list', { name: 'The jobs on your quote' });
    expect(history).toHaveTextContent('Ease the sticking back door');
    expect(history).toHaveTextContent('Declined: left for another visit');
  });

  it('omits declined jobs from extra-work confirmation while keeping them in quote history', async () => {
    renderPage(
      QuotePageView.parse({
        ...booked,
        extraWork: {
          extraWorkId: '00000000-0000-4000-8000-000000000003',
          title: 'Paint a patch',
          pricePence: 3_000,
          videoUrl: null,
          changes: [{ change: 'added', title: 'Paint a patch', pricePence: 3_000 }],
          totalPence: 21_400,
          otherWorkChanged: false,
          later: null,
          noDay: false,
          lines: [...booked.quote!.lines, line('patch', 'Paint a patch', 3_000)],
        },
      }),
    );
    const extra = await screen.findByRole('list', { name: 'The job with the extra work' });
    expect(extra).toHaveTextContent('Fix the dripping kitchen tap');
    expect(extra).toHaveTextContent('Put up three shelves');
    expect(extra).toHaveTextContent('Paint a patch');
    expect(extra).not.toHaveTextContent('Ease the sticking back door');
    expect(within(extra).getAllByRole('listitem')).toHaveLength(3);
    const history = screen.getByRole('list', { name: 'The jobs on your quote' });
    expect(history).toHaveTextContent('Ease the sticking back door');
    expect(history).toHaveTextContent('Declined: left for another visit');
    expect(screen.getByRole('button', { name: 'Yes, do the extra · £214 in all' })).toBeEnabled();
  });

  it('opens the business WhatsApp where the page cannot ask for the message', async () => {
    renderPage(booked, { messageUs: false });
    const status = await screen.findByRole('region', { name: 'Your booking' });
    expect(within(status).getByRole('link', { name: 'Message us' })).toHaveAttribute(
      'href',
      'https://wa.me/447700900123',
    );
  });
});

it('shows a confirmation hold for an uneconomic scope without offering payment', async () => {
  const user = userEvent.setup();
  const asked = renderPage(CHOOSING, {
    client: {
      price: async () => {
        throw new QuoteFailure(200, 'needs_confirmation');
      },
    },
  });
  await user.click(await cross('Ease the sticking back door'));
  expect(
    await screen.findByText(/This choice needs confirmation from our team before you can pay/),
  ).toBeInTheDocument();
  expect(screen.queryByText(/We could not work out that price/)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Hold my.*pay/ })).not.toBeInTheDocument();
  expect(asked.checkouts).toEqual([]);
  expect(asked.paid).toEqual([]);
});
