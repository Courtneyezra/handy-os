// @vitest-environment jsdom
/**
 * The customer's quote page: the price, the handyman, the date, and one payment.
 * The client answers the contract, or refuses as the API would. No session, no network.
 */
import '@testing-library/jest-dom/vitest';
import '../test/dom';
import {
  PRIVACY_NOTICE_PATH,
  QuotePageView,
  type QuoteCheckoutRequest,
  type QuotePageView as View,
  CANCELLATION_PERIOD_WORDS,
} from '@handy-os/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ClockProvider } from '../lib/clock';
import { QuoteFailure, type QuoteClient } from './api';
import { QuoteApp, quoteTokenOf } from './QuoteApp';
import { EXPRESS_VIEW } from './express/fixtures';
import { QuotePage } from './QuotePage';
import { PaidHero } from './Sections';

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
        key: 'fix_the_dripping_kitchen_tap',
        answer: null,
        description: 'Fix the dripping kitchen tap',
        pricePence: 9300,
        includesMaterials: true,
        notIncluded: [],
      },
      {
        key: 'put_up_three_shelves',
        answer: null,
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
    explanation: null,
    answerable: false,
    dateTiers: [],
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
    concern: async () => page,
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
  concerns: string[];
  confirmations: { verdict: 'happy' | 'not_happy'; reason?: string }[];
}

function renderQuote(
  sequence: View[],
  options: {
    fail?: QuoteFailure;
    answerFail?: QuoteFailure;
    returned?: boolean;
    app?: { search: string };
  } = {},
): Harness {
  const harness: Harness = {
    checkouts: [],
    paid: [],
    opens: 0,
    views: 0,
    refreshes: 0,
    cancels: 0,
    answers: [],
    concerns: [],
    confirmations: [],
  };
  let read = 0;
  const next = () => sequence[Math.min(read++, sequence.length - 1)]!;
  const client: QuoteClient = {
    confirmCompletion: async (request) => {
      harness.confirmations.push(request);
      return next();
    },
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
    acceptExtraWork: async ({ extraWorkId, later }) => {
      harness.answers.push(`accept:${extraWorkId}${later ? ` on ${later.day} ${later.slot}` : ''}`);
      if (options.answerFail) throw options.answerFail;
      return next();
    },
    declineExtraWork: async ({ extraWorkId }) => {
      harness.answers.push(`decline:${extraWorkId}`);
      return next();
    },
    concern: async ({ reason }) => {
      harness.concerns.push(reason);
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
      // What the page reports of itself is not a read of the quote.
      if (url.endsWith('/interactions')) return Response.json({ ok: true });
      // An API without the picks model has no such route.
      if (url.endsWith('/picks')) return Response.json({ error: 'not_found' }, { status: 404 });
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
          intro={false}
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

const payButton = () => screen.getByRole('button', { name: /book and pay the deposit|pay £\d/i });
/** The link to the privacy notice in the page's footer. */
const privacyLink = () =>
  within(screen.getByRole('contentinfo')).getByRole('link', { name: 'Privacy notice' });

describe('the address', () => {
  it('is a quote page only when it carries a token', () => {
    expect(quoteTokenOf('/quote/abc_Def-1')).toBe('abc_Def-1');
    expect(quoteTokenOf('/quote/abc_Def-1/')).toBe('abc_Def-1');
    expect(quoteTokenOf('/quote/')).toBeNull();
    expect(quoteTokenOf('/quote/abc/extra')).toBeNull();
    expect(quoteTokenOf('/work')).toBeNull();
  });
});

/** As long as the quote agent may write one, nearly: three paragraphs. */
const LONG_PARAGRAPHS = [
  'Three small jobs in one visit: the dripping tap, three shelves and the sticking back door. Approve the ones you want done now.',
  'For the tap we turn the water off under the sink, change the worn cartridge and check for drips. The shelves go up level, fixed with plugs that suit your wall, once we have checked for pipes and cables.',
  'The back door is eased where it catches, then opened and closed until it shuts cleanly. We lay a dust sheet where we work and clear away afterwards. If we find anything else, we tell you first, and nothing extra starts without your yes.',
];
const SHORT = 'The dripping tap, three shelves and the sticking back door.';

/**
 * jsdom lays nothing out. These are the heights a 390px-wide browser gave the hero's paragraphs, and
 * the three lines it allows them. The real layout is the iPhone journey's.
 */
const HEIGHTS = new Map([
  [LONG_PARAGRAPHS[0]!, 98],
  [LONG_PARAGRAPHS[1]!, 146],
  [LONG_PARAGRAPHS[2]!, 171],
  [SHORT, 49],
]);
const THREE_LINES = 73;

// HAO-391, the approved plan's piece 1: the hero cuts a long "What we will do" short.
describe('a long explanation in the hero', () => {
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.dataset.testid === 'explanation-allowance') return THREE_LINES;
        return HEIGHTS.get(this.textContent ?? '') ?? 0;
      },
    });
  });
  afterEach(() => {
    delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight;
  });

  const explained = async (explanation: string) => {
    renderQuote([view({ quote: { ...OPEN.quote!, explanation } })]);
    return screen.findByRole('region', { name: 'What we will do' });
  };

  it('offers Read more, which opens every word in place and closes again', async () => {
    const user = userEvent.setup();
    const region = await explained(LONG_PARAGRAPHS.join('\n\n'));
    const more = within(region).getByRole('button', { name: 'Read more' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    await user.click(more);
    const less = within(region).getByRole('button', { name: 'Read less' });
    expect(less).toHaveAttribute('aria-expanded', 'true');
    for (const paragraph of LONG_PARAGRAPHS) expect(within(region).getByText(paragraph)).toBeVisible();
    await user.click(less);
    expect(within(region).getByRole('button', { name: 'Read more' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('offers nothing to open when the words fit', async () => {
    const region = await explained(SHORT);
    expect(region).toHaveTextContent(SHORT);
    expect(within(region).queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('the customer’s quote', () => {
  it('welcomes a returning customer back by name, and greets a new one as before', async () => {
    renderQuote([{ ...OPEN, context: { returning: true } }]);
    expect(await screen.findByRole('heading', { level: 1, name: 'Welcome back Test,' })).toBeInTheDocument();
    cleanup();
    renderQuote([OPEN]);
    expect(await screen.findByRole('heading', { level: 1, name: 'Hi Test,' })).toBeInTheDocument();
  });

  it('shows the price, the jobs, the handyman and one deposit to pay', async () => {
    renderQuote([OPEN]);
    // The old page's value hero: the greeting, the job's outcome in italics, and who checked it.
    expect(await screen.findByRole('heading', { level: 1, name: 'Hi Test,' })).toBeInTheDocument();
    expect(screen.getByText('"Taps Fixed, Shelves Up"')).toBeInTheDocument();
    expect(screen.getByText('Checked by')).toBeInTheDocument();
    expect(screen.getByText('We will sort the tap and put the shelves up.')).toBeInTheDocument();
    // The old card's round seal: the price is held, and for how long.
    expect(screen.getByRole('timer', { name: 'Price held for 48h 0m' })).toBeInTheDocument();
    // The foot of the page links to the privacy notice.
    expect(privacyLink()).toHaveAttribute('href', PRIVACY_NOTICE_PATH);

    const price = screen.getByRole('region', { name: 'Your price' });
    expect(price).toHaveTextContent('£204');
    expect(price).toHaveTextContent('Includes £34 VAT');
    expect(price).toHaveTextContent('Fix the dripping kitchen tap');
    expect(price).toHaveTextContent('£93');
    expect(price).toHaveTextContent('Labour £93 · Materials £0 included');
    expect(price).toHaveTextContent('Put up three shelves');
    await userEvent
      .setup()
      .click(within(price).getByRole('button', { name: /^Details for Put up three shelves/ }));
    expect(
      within(price).getByRole('list', { name: 'Not included: The shelves themselves' }),
    ).toBeInTheDocument();
    expect(price).toHaveTextContent('Test, your quote');
    expect(price).toHaveTextContent('All-in fixed price. Just £69 to reserve today.');
    // The old card's included-as-standard strip.
    expect(price).toHaveTextContent('Fixed price');

    const handyman = screen.getByRole('region', { name: 'Meet your handyman' });
    expect(handyman).toHaveTextContent('Sam does your job.');
    expect(handyman).toHaveTextContent('Looked over your job: about 3 hours on site.');

    expect(screen.getByRole('radio', { name: 'Deposit then balance' })).toBeChecked();
    expect(screen.getByRole('radio', { name: /pay in full/i })).not.toBeChecked();
    // Nothing to pay until a date is picked: the old card shows no pay button before then.
    expect(screen.queryByRole('button', { name: /pay £\d/i })).not.toBeInTheDocument();
    expect(screen.getByText(/no pay-later option/)).toBeInTheDocument();
    expect(screen.getByText(/Your job and payment stay on one Handy record/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('You earn');
    expect(document.body.textContent).not.toContain('paid after sign-off');
    // The old sticky header's WhatsApp action, to the business's number.
    expect(screen.getByRole('link', { name: 'Message us' })).toHaveAttribute(
      'href',
      'https://wa.me/447700900123?text=Hi%2C%20I%20have%20a%20question%20about%20my%20quote',
    );
    expect(screen.queryByText(/Two quick things for the day/)).not.toBeInTheDocument();
    expect(screen.getByText(/VAT registration GB000000009/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('ID checked');
    expect(document.body.textContent).not.toContain('rated 4.9');
    // The page offers a date and a payment. It never asks the customer to type a price.
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('shows what will be done on a job, each step’s lead in bold, above what the price assumes', async () => {
    const steps = [
      'Isolate water: turn off the supply at the valve under the sink',
      'Fit new cartridge: swap the worn cartridge for a new one',
      'Test and tidy: check for drips and clear away',
    ];
    renderQuote([
      QuotePageView.parse({
        ...OPEN,
        quote: {
          ...OPEN.quote!,
          lines: OPEN.quote!.lines.map((line, index) =>
            index === 0 ? { ...line, steps, assumptions: ['The isolation valve works'] } : line,
          ),
        },
      }),
    ]);
    const price = await screen.findByRole('region', { name: 'Your price' });
    const list = within(price).getByRole('list', { name: 'What we’ll do' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
    expect(within(list).getByText('Isolate water:').tagName).toBe('STRONG');
    expect(list).toHaveTextContent('turn off the supply at the valve under the sink');
    // "What we'll do" is always shown; "Priced assuming" waits in the Details fold under it.
    expect(price).not.toHaveTextContent('Priced assuming');
    await userEvent
      .setup()
      .click(within(price).getByRole('button', { name: /^Details for Fix the dripping kitchen tap/ }));
    const text = price.textContent!;
    expect(text.indexOf('What we’ll do')).toBeLessThan(text.indexOf('Priced assuming'));
    // A job with no steps shows no empty list.
    expect(within(price).getAllByRole('list', { name: 'What we’ll do' })).toHaveLength(1);
  });

  it('heads the page with the handyman who holds the job, or the business before anyone does', async () => {
    renderQuote([
      view({ skin: { name: 'Diary', photoUrl: 'https://api.example.invalid/photo', intro: null } }),
    ]);
    const header = await screen.findByRole('banner');
    await waitFor(() => expect(header).toHaveTextContent('Diary'));
    expect(header).toHaveTextContent('Your handyman from');
    expect(within(header).getByRole('img', { name: 'Diary' })).toHaveAttribute(
      'src',
      'https://api.example.invalid/photo',
    );
    cleanup();
    renderQuote([view({ skin: null })]);
    const plain = await screen.findByRole('banner');
    await waitFor(() => expect(plain).not.toHaveTextContent('Your handyman'));
  });

  it('explains that a full service address is needed when checkout refuses it', async () => {
    const user = userEvent.setup();
    const harness = renderQuote([OPEN], { fail: new QuoteFailure(409, 'service_address_required') });
    await user.click(await screen.findByRole('button', { name: 'Thu 8 Oct' }));
    await user.click(payButton());
    expect(
      await screen.findByText('Please message us with the full service address before booking and paying.'),
    ).toBeInTheDocument();
    expect(harness.paid).toEqual([]);
    expect(screen.getByRole('link', { name: 'Message us' })).toBeInTheDocument();
  });

  it('books the date and pays the deposit in one step', async () => {
    const user = userEvent.setup();
    const harness = renderQuote([OPEN]);
    await screen.findByRole('heading', { name: 'Hi Test,' });
    expect(harness.opens).toBe(1);
    expect(harness.views).toBe(0);

    // The tapped date splits into its morning and afternoon, as the old grid did.
    await user.click(screen.getByRole('button', { name: 'Wed 7 Oct' }));
    expect(screen.queryByRole('button', { name: /pay £\d/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Morning/ }));
    expect(payButton()).toHaveTextContent('Book Wed 7 Oct · pay £69 deposit');
    expect(
      screen.getByText(/Books Wed 7 Oct, morning\. We keep it for you while you pay\./),
    ).toBeInTheDocument();

    await user.click(payButton());
    expect(harness.checkouts).toEqual([
      { day: '2026-10-07', slot: 'am', paymentOption: 'deposit_then_balance' },
    ]);
    expect(harness.paid).toEqual([PAY_URL]);
  });

  it('needs no second tap when the day has one part, and pays the deposit', async () => {
    const user = userEvent.setup();
    const harness = renderQuote([OPEN]);
    await screen.findByRole('button', { name: 'Thu 8 Oct' });
    await user.click(screen.getByRole('button', { name: 'Thu 8 Oct' }));
    expect(screen.getByRole('button', { name: 'Thu 8 Oct' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Thu 8 Oct' })).toHaveTextContent('All day');
    expect(screen.getByRole('radio', { name: /pay in full/i })).toBeInTheDocument();
    expect(payButton()).toHaveTextContent('Book Thu 8 Oct · pay £69 deposit');
    expect(screen.getByText('Balance £135 when the work is done.')).toBeInTheDocument();
    await user.click(payButton());
    expect(harness.checkouts).toEqual([
      { day: '2026-10-08', slot: 'full_day', paymentOption: 'deposit_then_balance' },
    ]);
  });

  // Plan (HAO-454): a day that has only an evening is tagged so nobody books one by surprise.
  it('tags a day open only in the evening, and leaves its tap unselected', async () => {
    const dates = [
      { day: '2026-10-07', slots: ['evening' as const] },
      { day: '2026-10-08', slots: ['am' as const, 'pm' as const] },
    ];
    renderQuote([view({ dates, quote: { ...OPEN.quote!, eveningFeePence: 2000 } })]);
    const evening = await screen.findByRole('button', { name: /Wed 7 Oct/ });
    expect(evening).toHaveTextContent('Evening');
    expect(evening).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: /Thu 8 Oct/ })).not.toHaveTextContent('Evening');
  });

  // Plan (HAO-454): on quotes that offer evenings, Let us pick says it is daytime.
  it('says Let us pick is a daytime visit on a quote that offers evenings, and not otherwise', async () => {
    const tiered = { ...OPEN.quote!, dateTiers: EXPRESS_VIEW.quote!.dateTiers };
    const { unmount } = render(
      <Holder>
        <QuotePage client={answering(view({ quote: tiered }))} />
      </Holder>,
    );
    expect(await screen.findByRole('radio', { name: /Relax/ })).not.toHaveTextContent('A daytime visit.');
    unmount();
    renderQuote([view({ quote: { ...tiered, eveningFeePence: 2000 } })]);
    expect(await screen.findByRole('radio', { name: /Relax/ })).toHaveTextContent('A daytime visit.');
  });

  it('offers more dates when they ask, and says when none can be offered', async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <Holder>
        <QuotePage client={answering(view({ dates: datesFrom(12) }))} />
      </Holder>,
    );
    // The old grid's eight dates, then the rest one tap away.
    expect(await screen.findByRole('button', { name: 'Wed 14 Oct' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Thu 15 Oct' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show more dates...' }));
    expect(screen.getByRole('button', { name: 'Thu 15 Oct' })).toBeInTheDocument();
    unmount();

    renderQuote([view({ dates: [], priceLockedUntil: null })]);
    expect(await screen.findByText(/no dates to show online just now/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /pay £\d/i })).not.toBeInTheDocument();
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
    // A booked quote's page links to the privacy notice too.
    expect(privacyLink()).toHaveAttribute('href', PRIVACY_NOTICE_PATH);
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
        videoUrl: null,
        changes: [{ change: 'added', title: 'Board over the hole', pricePence: 12_000 }],
        otherWorkChanged: true,
        lines: [
          {
            key: 'fix_the_dripping_tap',
            answer: null,
            description: 'Fix the dripping tap',
            pricePence: 9_000,
            includesMaterials: false,
            notIncluded: [],
          },
          {
            key: 'board_over_the_hole',
            answer: null,
            description: 'Board over the hole',
            pricePence: 12_000,
            includesMaterials: false,
            notIncluded: [],
          },
        ],
        totalPence: 40_000,
        later: null,
        noDay: false,
      },
    });
    const answered = view({ state: 'accepted', dates: [], checkout: null, booking, extraWork: null });
    const harness = renderQuote([asked, answered]);
    const extra = await screen.findByRole('region', { name: 'Extra work' });
    expect(extra).toHaveTextContent('Extra work: Board over the hole, £120');
    expect(extra).toHaveTextContent('The time for the other work has been updated too.');
    expect(extra).toHaveTextContent('New job total £400');
    // Drawn as the quote they were sent: the captain, "the ui doesnt seem to match or tie in with the
    // quote they are sent".
    const added = within(extra).getByText('Board over the hole', { exact: true }).closest('li')!;
    expect(added).toHaveTextContent('New');
    expect(added).toHaveTextContent('Labour £120 · Materials £0 included');
    expect(extra).toHaveTextContent('Your £69 deposit stands');
    expect(extra).toHaveTextContent('becomes £331');
    await user.click(screen.getByRole('button', { name: 'Yes, do the extra · £400 in all' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Extra work' })).not.toBeInTheDocument());
    expect(harness.answers).toEqual([`accept:${EXTRA_ID}`]);
  });

  // The captain: "We need to ascertain not only if addional work is found but agreed work is to change
  // or remove", with the video kept "for records sake and customer to be transparent".
  it('shows a change to agreed work with its video, and the record of one already answered', async () => {
    renderQuote([
      view({
        state: 'accepted',
        dates: [],
        checkout: null,
        handymanName: 'Sam',
        booking: { days: ['2026-10-07'], slot: 'am', paidPence: 6900, balancePence: 13500, invoiceUrl: null },
        extraWork: {
          extraWorkId: EXTRA_ID,
          title: 'Replace the kitchen tap, and taking off Put up three shelves',
          pricePence: -2_500,
          videoUrl: 'https://api.example.invalid/video-1',
          changes: [
            {
              change: 'changed',
              title: 'Replace the kitchen tap',
              was: 'Fix the dripping tap',
              pricePence: 8_600,
            },
            { change: 'removed', title: 'Put up three shelves', pricePence: -11_100 },
          ],
          otherWorkChanged: false,
          lines: [
            {
              key: 'replace_the_kitchen_tap',
              answer: null,
              description: 'Replace the kitchen tap',
              pricePence: 17_900,
              includesMaterials: false,
              notIncluded: [],
            },
          ],
          totalPence: 17_900,
          later: null,
          noDay: false,
        },
        extraWorkRecord: [
          {
            extraWorkId: '00000000-0000-4000-8000-000000000002',
            outcome: 'declined',
            at: '2026-10-07T09:30:00.000Z',
            title: 'Board over the hole',
            pricePence: 12_000,
            changes: [{ change: 'added', title: 'Board over the hole', pricePence: 12_000 }],
            videoUrl: 'https://api.example.invalid/video-0',
          },
        ],
      }),
    ]);
    const extra = await screen.findByRole('region', { name: 'Extra work' });
    expect(within(extra).getByRole('heading', { name: 'Sam suggests a change to the work' })).toBeVisible();
    expect(extra).toHaveTextContent('less £25');
    const changes = within(extra).getByRole('list', { name: 'What changes' });
    expect(changes).toHaveTextContent(
      'Changed · Replace the kitchen tap, instead of Fix the dripping tap+£86',
    );
    expect(changes).toHaveTextContent('Taken off · Put up three shelves−£111');
    expect(within(extra).getByLabelText('Sam’s video of the work')).toHaveAttribute(
      'src',
      'https://api.example.invalid/video-1',
    );
    expect(within(extra).getByRole('button', { name: 'Yes, make the change · £179 in all' })).toBeEnabled();
    expect(within(extra).getByRole('button', { name: 'No, keep the work as agreed' })).toBeEnabled();
    const record = screen.getByRole('region', { name: 'Changes to your job' });
    expect(record).toHaveTextContent('You said no on 7 Oct 2026');
    expect(record).toHaveTextContent('Added · Board over the hole+£120');
    expect(within(record).getByLabelText('Video of Board over the hole')).toHaveAttribute(
      'src',
      'https://api.example.invalid/video-0',
    );
  });

  // HAO-2059's payer-page part: the payer's approval page draws the extra-work section while the
  // offer carries payerPage, and today's section shows without it.
  describe('the payer approval page', () => {
    const line = (key: string, description: string, pricePence: number, notIncluded: string[] = []) => ({
      key,
      answer: null,
      description,
      pricePence,
      includesMaterials: false,
      notIncluded,
    });
    const booking = {
      days: ['2026-10-07'],
      slot: 'am' as const,
      paidPence: 6900,
      balancePence: 13500,
      invoiceUrl: null,
    };
    const offer = (payerPage: true | undefined, over: Record<string, unknown> = {}) =>
      view({
        state: 'accepted',
        dates: [],
        checkout: null,
        booking,
        handymanName: 'Sam',
        extraWork: {
          extraWorkId: EXTRA_ID,
          title: 'Replace the kitchen tap, board over the hole, taking off Put up three shelves',
          pricePence: 9_500,
          videoUrl: 'https://api.example.invalid/video-1',
          changes: [
            {
              change: 'changed',
              title: 'Replace the kitchen tap',
              was: 'Fix the dripping tap',
              pricePence: 8_600,
              lineKey: 'replace_the_kitchen_tap',
            },
            {
              change: 'added',
              title: 'Board over the hole',
              pricePence: 12_000,
              lineKey: 'board_over_the_hole',
            },
            { change: 'removed', title: 'Put up three shelves', pricePence: -11_100, lineKey: 'shelves' },
          ],
          otherWorkChanged: true,
          lines: [
            line('sand_the_door', 'Sand the door', 5_000, ['The paint']),
            line('replace_the_kitchen_tap', 'Replace the kitchen tap', 17_900),
            line('board_over_the_hole', 'Board over the hole', 12_000),
          ],
          totalPence: 34_900,
          later: null,
          noDay: false,
          ...(payerPage ? { payerPage } : {}),
          ...over,
        },
      });
    const listOf = async () =>
      within(
        within(await screen.findByRole('region', { name: 'Extra work' })).getByRole('region', {
          name: 'Lines',
        }),
      );

    it('lists agreed, changed and new lines, the new total beside the old, and the deposit off the balance', async () => {
      renderQuote([offer(true)]);
      const extra = await screen.findByRole('region', { name: 'Extra work' });
      expect(extra).toHaveAttribute('data-screen', 'payer-approval');
      const list = await listOf();
      const agreed = list.getByText('Sand the door').closest('li')!;
      expect(agreed).toHaveTextContent('£50');
      expect(agreed).not.toHaveTextContent('New');
      const changed = list.getByText('Replace the kitchen tap').closest('li')!;
      expect(changed).toHaveTextContent('Changed');
      expect(changed).toHaveTextContent('Instead of Fix the dripping tap');
      expect(changed).toHaveTextContent('£179');
      const added = list.getByText('Board over the hole').closest('li')!;
      expect(added).toHaveTextContent('New');
      expect(added).toHaveTextContent('£120');
      expect(extra).toHaveTextContent('New total');
      expect(extra).toHaveTextContent('£349');
      expect(extra).toHaveTextContent('Was £204');
      expect(extra).toHaveTextContent('Fixed price, VAT included');
      expect(extra).toHaveTextContent('Your £69 deposit stands');
      expect(extra).toHaveTextContent('becomes £280');
      expect(within(extra).getByLabelText('Sam’s video of the work')).toHaveAttribute(
        'src',
        'https://api.example.invalid/video-1',
      );
      expect(extra.textContent).not.toMatch(/\bAI\b|Handy AI/i);
    });

    // The finish line: a taken-off line is not in the list that adds up to the new total.
    it('shows the taken-off work apart from the lines that make the new total', async () => {
      renderQuote([offer(true)]);
      const totalled = (await screen.findByRole('region', { name: 'Extra work' })).querySelector(
        'section ul',
      )!;
      expect(totalled).not.toHaveTextContent('Put up three shelves');
      const off = screen.getByText(/Taken off your original quote/).parentElement!;
      expect(off).toHaveTextContent('Put up three shelves−£111');
    });

    it('keeps the scope details, and the timing of the other work, before the decision', async () => {
      renderQuote([offer(true)]);
      const extra = await screen.findByRole('region', { name: 'Extra work' });
      expect(extra).toHaveTextContent('The time for the other work has been updated too.');
      const included = within(extra).getByText('What is included').closest('details')!;
      expect(included).toHaveTextContent('Labour £179 · Materials £0 included');
      expect(included).toHaveTextContent('No materials needed for this work.');
    });

    it('names a line by its key when two lines share a description', async () => {
      renderQuote([
        offer(true, {
          changes: [{ change: 'added', title: 'Fix the tap', pricePence: 4_000, lineKey: 'extra_tap' }],
          lines: [line('fix_the_tap', 'Fix the tap', 5_000), line('extra_tap', 'Fix the tap', 4_000)],
          totalPence: 9_000,
        }),
      ]);
      const items = (await listOf()).getAllByText('Fix the tap').map((title) => title.closest('li')!);
      expect(items[0]).not.toHaveTextContent('New');
      expect(items[1]).toHaveTextContent('New');
    });

    it('lets him keep the original work when no day fits, and blocks only the approval', async () => {
      renderQuote([offer(true, { noDay: true })]);
      const extra = await screen.findByRole('region', { name: 'Extra work' });
      expect(within(extra).getByRole('button', { name: /^Yes, make the change/ })).toBeDisabled();
      expect(within(extra).getByRole('button', { name: 'No, keep the work as agreed' })).toBeEnabled();
    });

    it('sends Keep the original as today’s decline', async () => {
      const user = userEvent.setup();
      const harness = renderQuote([offer(true)]);
      const extra = await screen.findByRole('region', { name: 'Extra work' });
      await user.click(within(extra).getByRole('button', { name: 'No, keep the work as agreed' }));
      await waitFor(() => expect(harness.answers).toEqual([`decline:${EXTRA_ID}`]));
    });

    it('sends Approve as today’s accept', async () => {
      const user = userEvent.setup();
      const harness = renderQuote([offer(true)]);
      const extra = await screen.findByRole('region', { name: 'Extra work' });
      await user.click(within(extra).getByRole('button', { name: 'Yes, make the change · £349 in all' }));
      await waitFor(() => expect(harness.answers).toEqual([`accept:${EXTRA_ID}`]));
    });

    it('shows today’s section when the offer does not carry it', async () => {
      renderQuote([offer(undefined)]);
      const extra = await screen.findByRole('region', { name: 'Extra work' });
      expect(extra).not.toHaveAttribute('data-screen');
      expect(extra).toHaveTextContent('All-in fixed price.');
    });
  });

  // HAO-2059 part voice-only: he sent a voice note and photos, no video. The page shows the photos
  // and has nothing to play: the voice note is Handy's to listen to, never the customer's.
  it('shows the photos where he made no video, and never plays a voice note', async () => {
    const photo = (n: number) => `https://api.example.invalid/photo-${n}`;
    const found = {
      extraWorkId: EXTRA_ID,
      title: 'Board over the hole',
      pricePence: 12_000,
      videoUrl: null,
      photoUrls: [photo(1), photo(2)],
      changes: [{ change: 'added' as const, title: 'Board over the hole', pricePence: 12_000 }],
      otherWorkChanged: false,
      lines: [
        {
          key: 'board_over_the_hole',
          answer: null,
          description: 'Board over the hole',
          pricePence: 12_000,
          includesMaterials: false,
          notIncluded: [],
        },
      ],
      totalPence: 21_000,
      later: null,
      noDay: false,
    };
    renderQuote([
      view({
        state: 'accepted',
        dates: [],
        checkout: null,
        handymanName: 'Sam',
        booking: { days: ['2026-10-07'], slot: 'am', paidPence: 6900, balancePence: 13500, invoiceUrl: null },
        extraWork: found,
        extraWorkRecord: [
          {
            extraWorkId: '00000000-0000-4000-8000-000000000002',
            outcome: 'accepted',
            at: '2026-10-07T09:30:00.000Z',
            title: 'Fit a shelf',
            pricePence: 5_000,
            changes: [{ change: 'added', title: 'Fit a shelf', pricePence: 5_000 }],
            videoUrl: null,
            photoUrls: [photo(3)],
          },
        ],
      }),
    ]);
    const extra = await screen.findByRole('region', { name: 'Extra work' });
    expect(
      within(extra)
        .getAllByRole('img', { name: /^Sam’s photo of the work/ })
        .map((img) => img.getAttribute('src')),
    ).toEqual([photo(1), photo(2)]);
    const record = screen.getByRole('region', { name: 'Changes to your job' });
    expect(within(record).getByRole('img', { name: 'Photo of Fit a shelf 1' })).toHaveAttribute(
      'src',
      photo(3),
    );
    expect(document.querySelector('video, audio')).toBeNull();
  });

  it('shows his video and none of the photos where he made one', async () => {
    renderQuote([
      view({
        state: 'accepted',
        dates: [],
        checkout: null,
        handymanName: 'Sam',
        booking: { days: ['2026-10-07'], slot: 'am', paidPence: 6900, balancePence: 13500, invoiceUrl: null },
        extraWork: {
          extraWorkId: EXTRA_ID,
          title: 'Board over the hole',
          pricePence: 12_000,
          videoUrl: 'https://api.example.invalid/video-1',
          photoUrls: ['https://api.example.invalid/photo-1'],
          changes: [{ change: 'added', title: 'Board over the hole', pricePence: 12_000 }],
          otherWorkChanged: false,
          lines: [],
          totalPence: 21_000,
          later: null,
          noDay: false,
        },
      }),
    ]);
    const extra = await screen.findByRole('region', { name: 'Extra work' });
    expect(within(extra).getByLabelText('Sam’s video of the work')).toBeVisible();
    expect(within(extra).queryByRole('img')).toBeNull();
  });
  it('says extra work that cannot be accepted online will be taken up by Handy', async () => {
    const user = userEvent.setup();
    const paidInFull = view({
      state: 'accepted',
      dates: [],
      checkout: null,
      booking: { days: ['2026-10-07'], slot: 'am', paidPence: 19_000, balancePence: 0, invoiceUrl: null },
      extraWork: {
        extraWorkId: EXTRA_ID,
        title: 'Tighten the hinge',
        pricePence: 1_000,
        videoUrl: null,
        changes: [{ change: 'added', title: 'Tighten the hinge', pricePence: 1_000 }],
        otherWorkChanged: true,
        lines: [
          {
            key: 'fix_the_dripping_tap',
            answer: null,
            description: 'Fix the dripping tap',
            pricePence: 17_500,
            includesMaterials: false,
            notIncluded: [],
          },
          {
            key: 'tighten_the_hinge',
            answer: null,
            description: 'Tighten the hinge',
            pricePence: 1_000,
            includesMaterials: false,
            notIncluded: [],
          },
        ],
        totalPence: 18_500,
        later: null,
        noDay: false,
      },
    });
    const harness = renderQuote([paidInFull], { answerFail: new QuoteFailure(409, 'below_paid') });
    await user.click(await screen.findByRole('button', { name: 'Yes, do the extra · £185 in all' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This change cannot be accepted online. Handy will be in touch.',
    );
    expect(screen.queryByText(/could not record your answer/)).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Extra work' })).toBeInTheDocument();
    expect(harness.answers).toEqual([`accept:${EXTRA_ID}`]);
  });

  // A bug fixed: the last free day going while the card was open told her to try again in a moment.
  it('says nothing was added when the day for extra work is gone by the time they say yes', async () => {
    const user = userEvent.setup();
    renderQuote(
      [
        view({
          state: 'accepted',
          dates: [],
          checkout: null,
          handymanName: 'Sam',
          booking: {
            days: ['2026-10-07'],
            slot: 'am',
            paidPence: 6900,
            balancePence: 13500,
            invoiceUrl: null,
          },
          extraWork: {
            extraWorkId: EXTRA_ID,
            title: 'Board over the hole',
            pricePence: 12_000,
            videoUrl: null,
            changes: [{ change: 'added', title: 'Board over the hole', pricePence: 12_000 }],
            otherWorkChanged: false,
            lines: [
              {
                key: 'board_over_the_hole',
                answer: null,
                description: 'Board over the hole',
                pricePence: 12_000,
                includesMaterials: false,
                notIncluded: [],
              },
            ],
            totalPence: 32_000,
            later: { day: '2026-10-14', slot: 'am' },
            noDay: false,
          },
        }),
      ],
      { answerFail: new QuoteFailure(409, 'no_day') },
    );
    await user.click(await screen.findByRole('button', { name: 'Yes, do the extra · £320 in all' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The extra work was not added, as there is no free day for it. Nothing has changed.',
    );
  });

  // The accepted plan for extra work: a later day for it is shown before the customer accepts.
  it.each([
    {
      name: 'accepts the later day it showed for extra work the booked visit cannot hold',
      later: { day: '2026-10-14', slot: 'am' as const },
      noDay: false,
      says: 'It does not fit the visit already booked, which stays as it is. Only the extra work would be done on Wed 14 Oct, morning, by Sam.',
      answers: [`accept:${EXTRA_ID} on 2026-10-14 am`],
    },
    {
      name: 'offers no yes for extra work there is no free day for',
      later: null,
      noDay: true,
      says: 'Sam has no free day for it in the next four weeks, so it cannot be added here yet.',
      answers: [],
    },
  ])('$name', async ({ later, noDay, says, answers }) => {
    const user = userEvent.setup();
    const harness = renderQuote([
      view({
        state: 'accepted',
        dates: [],
        checkout: null,
        handymanName: 'Sam',
        booking: { days: ['2026-10-07'], slot: 'am', paidPence: 6900, balancePence: 13500, invoiceUrl: null },
        extraWork: {
          extraWorkId: EXTRA_ID,
          title: 'Board over the hole',
          pricePence: 12_000,
          videoUrl: null,
          changes: [{ change: 'added', title: 'Board over the hole', pricePence: 12_000 }],
          otherWorkChanged: false,
          lines: [
            {
              key: 'board_over_the_hole',
              answer: null,
              description: 'Board over the hole',
              pricePence: 12_000,
              includesMaterials: false,
              notIncluded: [],
            },
          ],
          totalPence: 32_000,
          later,
          noDay,
        },
      }),
    ]);
    const extra = await screen.findByRole('region', { name: 'Extra work' });
    expect(extra).toHaveTextContent(says);
    await user.click(within(extra).getByRole('button', { name: 'Yes, do the extra · £320 in all' }));
    await waitFor(() => expect(harness.answers).toEqual(answers));
  });

  // Intent: HAO-453 review, a job we cancelled says so on its page, with nothing to pay or book.
  it('says a job we cancelled is off, and whether what was paid is coming back', async () => {
    const off = (paid: boolean) =>
      view({
        state: 'unavailable',
        quote: null,
        dates: [],
        priceLockedUntil: null,
        cancelled: { paid },
      });
    renderQuote([off(true)]);
    expect(
      await screen.findByRole('heading', { name: 'We have had to cancel this job' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'We’re sorry. As the Handy Guarantee promises, what you paid goes back to the card you paid with. A refund can take 5 to 10 working days to reach it.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Your quote is being updated' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Pay £|^Book/ })).not.toBeInTheDocument();

    cleanup();
    renderQuote([off(false)]);
    expect(await screen.findByText('We’re sorry. There is nothing to pay.')).toBeInTheDocument();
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
      concern: async () => {
        throw new Error('not telling');
      },
    };
    render(
      <Holder>
        <QuotePage client={client} />
      </Holder>,
    );
    expect(await screen.findByRole('heading', { name: 'We could not load your quote' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Hi Test,' })).toBeInTheDocument();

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
      concern: async () => {
        throw new Error('not telling');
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
    // Through the app the link opens the Express page, whose booked screen waits for the API.
    const harness = renderQuote([OPEN], { app: { search: '?paid=1' } });
    expect(await screen.findByRole('dialog', { name: 'No payment received yet' })).toBeInTheDocument();
    expect(harness.opens).toBe(1);
    expect(harness.views).toBe(0);
  });

  // Intent: a customer who leaves the card page without paying returns to their quote, told nothing
  // was taken, never that a payment is being confirmed.
  it('comes back from the card page by its back link told nothing was taken', async () => {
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
    renderQuote([held], { app: { search: '?paid=0' } });
    const payment = await screen.findByRole('region', { name: 'Your payment' });
    expect(within(payment).getByRole('status')).toHaveTextContent('Nothing was taken');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  const booked = (over: Partial<View> = {}): View =>
    view({
      state: 'accepted',
      dates: [],
      checkout: null,
      priceLockedUntil: null,
      booking: {
        days: ['2026-10-07'],
        slot: 'am',
        paidPence: 6900,
        balancePence: 13500,
        invoiceUrl: null,
      },
      ...over,
    });

  it('records the customer sign-off before showing the invoice and balance link', async () => {
    const pending = booked({
      visit: 'done',
      photos: [{ label: 'Finished work' }],
      completion: { customerSigned: false, status: 'awaiting_customer' },
    });
    const passed = booked({
      visit: 'done',
      photos: [{ label: 'Finished work' }],
      completion: { customerSigned: true, status: 'passed' },
      booking: {
        ...pending.booking!,
        balancePayUrl: 'https://pay.example.invalid/balance',
        invoiceUrl: 'https://api.example.invalid/invoice.pdf',
      },
    });
    const harness = renderQuote([pending, passed]);
    const confirm = await screen.findByRole('button', { name: 'I confirm the work is complete' });
    expect(screen.queryByRole('link', { name: 'Pay the £135 balance' })).not.toBeInTheDocument();
    await userEvent.click(confirm);
    expect(await screen.findByRole('link', { name: 'Pay the £135 balance' })).toHaveAttribute(
      'href',
      'https://pay.example.invalid/balance',
    );
    expect(harness.confirmations).toEqual([{ verdict: 'happy' }]);
  });

  const landlordOf = {
    savedCard: null,
    limitPence: 0,
    withinLimit: true,
    tenantDays: [],
    bookedUnderLimit: false,
  } as View['landlord'];
  const finishedFor = (over: Partial<View>) =>
    booked({ visit: 'done', photos: [{ label: 'Finished work' }], landlord: landlordOf, ...over });

  it('says a landlord’s confirm is being checked, with no second confirm but a way to report a problem', async () => {
    renderQuote([finishedFor({ completion: { customerSigned: true, verdict: 'happy', status: 'failed' } })]);
    expect(await screen.findByText(/You confirmed it\. Handy is checking it\./)).toBeVisible();
    expect(screen.getByRole('heading', { name: /^Work finished/ })).toBeVisible();
    expect(screen.queryByRole('heading', { name: /All done/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'I confirm the work is complete' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Ask Ben to help' })).toBeVisible();
  });

  it('says a landlord’s dispute asked Handy to look at it, and takes the corrected work or another reasoned dispute', async () => {
    const harness = renderQuote([
      finishedFor({ completion: { customerSigned: true, verdict: 'not_happy', status: 'failed' } }),
    ]);
    expect(await screen.findByText(/You asked Handy to look at it\./)).toBeVisible();
    expect(screen.queryByText(/You confirmed it/)).toBeNull();
    await userEvent.type(screen.getByLabelText('Something needs attention'), 'Still rattles');
    await userEvent.click(screen.getByRole('button', { name: 'Ask Ben to help' }));
    expect(harness.confirmations).toEqual([{ verdict: 'not_happy', reason: 'Still rattles' }]);
    await userEvent.click(screen.getByRole('button', { name: 'I confirm the work is complete' }));
    expect(harness.confirmations.at(-1)).toEqual({ verdict: 'happy' });
  });

  it('leaves a homeowner’s sign-off as it was after they have signed', async () => {
    renderQuote([
      booked({
        visit: 'done',
        photos: [{ label: 'Finished work' }],
        completion: { customerSigned: true, verdict: 'happy', status: 'failed' },
      }),
    ]);
    expect(await screen.findByRole('heading', { name: /^All done/ })).toBeVisible();
    expect(screen.getByRole('button', { name: 'I confirm the work is complete' })).toBeVisible();
    expect(screen.getByText(/Ben is checking an issue/)).toBeVisible();
  });

  const settled = { days: ['2026-10-07'], slot: 'am' as const, paidPence: 15500, balancePence: 0 };

  it('says Paid in full with the invoice on a landlord’s job once the check passed', async () => {
    renderQuote([
      finishedFor({
        completion: { customerSigned: true, verdict: 'happy', status: 'passed' },
        booking: { ...settled, invoiceUrl: 'https://api.example.invalid/invoice.pdf' },
      }),
    ]);
    expect(await screen.findByText('Paid in full.')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Your invoice (PDF)' })).toHaveAttribute(
      'href',
      'https://api.example.invalid/invoice.pdf',
    );
    expect(screen.queryByRole('link', { name: /Pay the £/ })).toBeNull();
  });

  it('does not say Paid in full when the check passed but the invoice is not ready yet', async () => {
    renderQuote([
      finishedFor({
        completion: { customerSigned: true, verdict: 'happy', status: 'passed' },
        booking: { ...settled, invoiceUrl: null },
      }),
    ]);
    expect(await screen.findByText('Nothing left to pay.')).toBeVisible();
    expect(screen.queryByText('Paid in full.')).toBeNull();
  });

  it('does not say Paid in full while a prepaid landlord’s sign-off is still held', async () => {
    renderQuote([
      finishedFor({
        completion: { customerSigned: true, verdict: 'happy', status: 'failed' },
        booking: { ...settled, invoiceUrl: null },
      }),
    ]);
    expect(await screen.findByText('Nothing left to pay.')).toBeVisible();
    expect(screen.queryByText('Paid in full.')).toBeNull();
  });

  it('shows configured insurance proof and omits it when the business has not set it', async () => {
    const insurance = {
      insurer: 'Example Mutual',
      validFrom: '2026-01-01',
      validUntil: '2026-12-31',
      limits: ['Public liability: £2,000,000'],
    };
    renderQuote([view()]);
    expect(screen.queryByRole('region', { name: 'Insurance details' })).not.toBeInTheDocument();
    cleanup();

    renderQuote([view({ trust: { insurance } })]);
    const details = await screen.findByRole('region', { name: 'Insurance details' });
    expect(details).toHaveTextContent('1 Jan 2026 to 31 Dec 2026');
    // HAO-391: the policy sits under the insured card, whose words name the cover and insurer.
    expect(details.closest('li')).toHaveTextContent(
      'Insured.Public liability: £2,000,000, underwritten by Example Mutual.',
    );
  });

  it('says the guarantee and the cover in the same words wherever they appear', async () => {
    const trust = {
      insured: '£2M public liability',
      insurance: {
        insurer: 'AXA',
        validFrom: '2026-01-01',
        validUntil: '2026-12-31',
        limits: ['Public liability: £2,000,000'],
      },
    };
    renderQuote([view({ trust })]);
    const guarantee = await screen.findByRole('region', { name: 'The Handy Guarantee' });
    expect(guarantee).toHaveTextContent('£2M public liability, underwritten by AXA.');
    expect(within(guarantee).getByRole('region', { name: 'Insurance details' })).toHaveTextContent(
      'Policy period: 1 Jan 2026 to 31 Dec 2026Public liability: £2,000,000',
    );
    const price = screen.getByRole('region', { name: 'Your price' });
    expect(price).toHaveTextContent('£2M public liability · underwritten by AXA');
    // HAO-391: one name for the guarantee, wherever the page names it.
    expect(price).toHaveTextContent('Handy Guarantee');
    expect(document.body.textContent).not.toMatch(/Fix-it-free|12-month guarantee/);
    expect(document.body.textContent).not.toMatch(/30[- ]day/i);
  });

  it('shows his trades, never a rating or a check he has not passed', async () => {
    renderQuote([
      view({ skin: { name: 'Sam', photoUrl: null, intro: null, trades: ['plumbing', 'shelving'] } }),
    ]);
    const handyman = await screen.findByRole('region', { name: 'Meet your handyman' });
    expect(within(handyman).getByRole('list', { name: 'Sam’s trades' })).toHaveTextContent('Plumbing');
    expect(handyman).toHaveTextContent('Shelving');
    expect(handyman).not.toHaveTextContent(/DBS|rated|reviews|jobs done/i);
  });

  it('shows the business’s Google reviews only once it has set them', async () => {
    renderQuote([view()]);
    await screen.findByRole('region', { name: 'Your price' });
    expect(screen.queryByRole('heading', { name: 'What our customers say' })).not.toBeInTheDocument();
    cleanup();

    renderQuote([
      view({
        reviews: {
          source: 'google',
          rating: 4.8,
          count: 37,
          url: 'https://maps.example.invalid/handy',
          reviews: [{ author: 'Jo P.', stars: 5, text: 'Left it tidy.', on: '2026-10-02' }],
        },
      }),
    ]);
    const reviews = (await screen.findByRole('heading', { name: 'What our customers say' })).closest(
      'section',
    )!;
    expect(reviews).toHaveTextContent('4.8 · 37 Google reviews');
    expect(screen.getAllByRole('link', { name: /4.8 · 37 Google reviews/ })).toHaveLength(2);
    expect(reviews).toHaveTextContent('Jo P., on Google');
    expect(within(reviews).getByRole('link', { name: 'Read all our reviews on Google' })).toHaveAttribute(
      'href',
      'https://maps.example.invalid/handy',
    );
  });

  it('tracks a booked job, and says so when the date has passed without him setting off', async () => {
    const { unmount } = render(
      <Holder>
        <QuotePage client={answering(booked({ visit: 'on_the_way' }))} />
      </Holder>,
    );
    const booking = await screen.findByRole('region', { name: 'Your booking' });
    expect(screen.getByRole('heading', { name: "You're booked in, Test" })).toBeInTheDocument();
    expect(booking).toHaveTextContent('Wed 7 Oct, morning, with Sam.');
    expect(booking).toHaveTextContent('Sam has set off');
    expect(booking).toHaveTextContent('£69 paid');
    expect(booking).toHaveTextContent('Two quick things for the day');
    expect(booking).toHaveTextContent('Reply on WhatsApp');
    const protection = screen.getAllByRole('region', { name: 'Handy booking protection' });
    expect(protection).toHaveLength(1);
    expect(protection[0]).toHaveTextContent('put it right at no charge within 12 months of the job');
    expect(protection[0]).toHaveTextContent(
      'If extra work is needed, you accept a revised quote before it starts.',
    );
    expect(protection[0]).toHaveTextContent('Your legal rights still apply.');
    expect(screen.getByRole('link', { name: 'Change the date' })).toHaveAttribute(
      'href',
      'https://wa.me/447700900123?text=I%20would%20like%20to%20change%20the%20date',
    );
    expect(booking).not.toHaveTextContent('£15');
    expect(booking).not.toHaveTextContent('date has been changed');
    expect(document.body.textContent).not.toContain('You earn');
    expect(document.body.textContent).not.toContain('paid after sign-off');
    unmount();

    render(
      <Holder>
        <QuotePage
          client={answering(
            booked({
              booking: {
                days: ['2026-10-05'],
                slot: 'am',
                paidPence: 6900,
                balancePence: 13500,
                invoiceUrl: null,
              },
            }),
          )}
        />
      </Holder>,
    );
    const passed = await screen.findByRole('region', { name: 'Your booking' });
    expect(passed).toHaveTextContent('This date has passed and the job has not started.');
    expect(screen.getByRole('status')).toHaveTextContent('Message us and we will sort a new one.');
    expect(passed).not.toHaveTextContent('has set off');
  });

  it('shows the finished work, takes the balance only once the photos are here, and hears how it went', async () => {
    const user = userEvent.setup();
    const paid = {
      days: ['2026-10-07'],
      slot: 'am' as const,
      paidPence: 6900,
      balancePence: 13500,
      invoiceUrl: 'https://api.example.invalid/public/v1/invoices/token.pdf',
      balancePayUrl: 'https://pay.example.invalid/balance',
    };
    const { unmount } = render(
      <Holder>
        <QuotePage client={answering(booked({ visit: 'done', photos: [], booking: paid }))} />
      </Holder>,
    );
    const closing = await screen.findByRole('region', { name: 'The finished work' });
    expect(screen.getByRole('heading', { name: 'All done, Test' })).toBeInTheDocument();
    expect(closing).toHaveTextContent('will not ask you to pay');
    expect(screen.queryByRole('link', { name: /Pay the £/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Finished work' })).not.toBeInTheDocument();
    unmount();

    const waiting = booked({
      visit: 'done',
      photos: [{ label: 'Finished work' }],
      booking: { ...paid, balancePayUrl: null },
    });
    const { unmount: hideWaiting } = render(
      <Holder>
        <QuotePage client={answering(waiting)} />
      </Holder>,
    );
    expect(await screen.findByRole('img', { name: 'Finished work' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Your bill is being prepared.');
    expect(screen.queryByRole('link', { name: /Pay the £/ })).not.toBeInTheDocument();
    hideWaiting();

    // Quote £204, deposit £69, extra £60 accepted: the invoice still charges £135, so £195 has no link.
    const extended = booked({
      visit: 'done',
      photos: [{ label: 'Finished work' }],
      quote: { ...OPEN.quote!, totalPence: 26_400 },
      booking: { ...paid, balancePence: 19_500, balancePayUrl: null },
    });
    const { unmount: hideExtended } = render(
      <Holder>
        <QuotePage client={answering(extended)} />
      </Holder>,
    );
    const finished = await screen.findByRole('region', { name: 'The finished work' });
    expect(finished).toHaveTextContent('Paid£69');
    expect(finished).not.toHaveTextContent('Deposit paid');
    expect(screen.getByRole('status')).toHaveTextContent('Your bill is being prepared.');
    expect(screen.queryByRole('link', { name: /Pay the £/ })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Message us if you have a question.');
    expect(screen.getByRole('link', { name: 'Message us' })).toHaveAttribute(
      'href',
      expect.stringContaining('wa.me'),
    );
    hideExtended();

    const settled = booked({
      visit: 'done',
      photos: [{ label: 'Finished work 1' }, { label: 'Finished work 2' }],
      booking: { ...paid, balancePence: 0, balancePayUrl: null },
      bookAgainPath: '/enquire/6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b',
    });
    const { unmount: hideSettled } = render(
      <Holder>
        <QuotePage client={answering(settled)} />
      </Holder>,
    );
    expect(await screen.findByRole('img', { name: 'Finished work 1' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Finished work 2' })).toBeInTheDocument();
    expect(screen.getByText('Nothing left to pay.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Pay the £/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Book again · ask for the same handyman' })).toHaveAttribute(
      'href',
      '/enquire/6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b',
    );
    hideSettled();

    const harness = renderQuote([
      booked({
        visit: 'done',
        photos: [{ label: 'Finished work' }],
        booking: paid,
        bookAgainPath: '/enquire/6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b',
      }),
    ]);
    expect(await screen.findByRole('link', { name: 'Pay the £135 balance' })).toHaveAttribute(
      'href',
      'https://pay.example.invalid/balance',
    );
    expect(screen.getByRole('link', { name: 'Your invoice (PDF)' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'How was the visit?' })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('You earn');

    await user.click(screen.getByRole('button', { name: 'It was great' }));
    expect(screen.getByRole('status')).toHaveTextContent('Thank you. Glad it went well.');
    expect(harness.concerns).toEqual([]);
    expect(screen.queryByRole('button', { name: 'It was ok' })).not.toBeInTheDocument();

    cleanup();
    const again = renderQuote([
      booked({ visit: 'done', photos: [{ label: 'Finished work' }], booking: paid }),
    ]);
    await screen.findByRole('button', { name: "Something's not right" });
    await user.click(screen.getByRole('button', { name: 'Not happy' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'We have told the office, and someone will be in touch.',
    );
    expect(again.concerns).toEqual(['not_happy']);

    cleanup();
    const right = renderQuote([
      booked({ visit: 'done', photos: [{ label: 'Finished work' }], booking: paid }),
    ]);
    await screen.findByRole('button', { name: "Something's not right" });
    await user.click(screen.getByRole('button', { name: "Something's not right" }));
    expect(await screen.findByRole('status')).toHaveTextContent('someone will be in touch');
    expect(right.concerns).toEqual(['not_right']);
  });

  it('shows a trust line only from what the business has set', async () => {
    const trust = {
      identity: 'Identity checked',
      insured: 'Insured for the work',
      rating: 'Customers say the work is careful',
    };
    const line = 'Identity checked · Insured for the work · Customers say the work is careful';
    const { unmount } = render(
      <Holder>
        <QuotePage client={answering(view({ trust }))} />
      </Holder>,
    );
    // The business's claims are never pinned on him: no vetting line, cover or rating on his profile.
    const handyman = await screen.findByRole('region', { name: 'Meet your handyman' });
    expect(handyman).not.toHaveTextContent('Identity checked');
    expect(handyman).not.toHaveTextContent('Insured for the work');
    expect(screen.getByRole('region', { name: 'Your price' })).toHaveTextContent('Insured for the work');
    // The reviews section is the business's Google reviews only: a free-text summary does not show it.
    expect(screen.queryByRole('heading', { name: 'What our customers say' })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('rated 4.9');
    unmount();

    render(
      <Holder>
        <QuotePage client={answering(booked({ visit: 'booked', trust }))} />
      </Holder>,
    );
    expect(await screen.findByRole('region', { name: 'Your booking' })).toHaveTextContent(line);
  });
});

it('explains a replacement before the customer chooses to book the fresh quote', async () => {
  renderQuote([view({ repeatHandymanUnavailable: true })]);
  expect(await screen.findByText(/Your previous handyman could not take this job/)).toBeInTheDocument();
  expect(screen.getByText(/book if you’re happy/)).toBeInTheDocument();
});

describe('labour and materials on every line', () => {
  const withLines = (lines: object[]): View =>
    QuotePageView.parse({ ...OPEN, quote: { ...OPEN.quote, lines } });
  const base = (key: string, description: string, pricePence: number, extra: object = {}) => ({
    key,
    answer: null,
    description,
    pricePence,
    includesMaterials: false,
    notIncluded: [],
    ...extra,
  });

  it('shows labour and materials on each line, with £0 where nothing is charged', async () => {
    renderQuote([
      withLines([
        base('a_tap', 'Fix the tap', 9300, { materialsPence: 1300 }),
        base('b_shelves', 'Put up shelves', 8500, {
          materials: [{ name: 'Shelf brackets', quantity: 4, customerSupplies: true }],
        }),
      ]),
    ]);
    const price = await screen.findByRole('region', { name: 'Your price' });
    expect(price).toHaveTextContent('Labour £80 · Materials £13 included');
    expect(price).toHaveTextContent('Labour £85 · Materials £0 included');
  });

  it('labels an allowance as an estimate and says what that means', async () => {
    renderQuote([
      withLines([
        base('a_tap', 'Fix the tap', 9300, {
          materialsPence: 1300,
          materials: [{ name: 'Tap washer', quantity: 2, estimate: true }],
        }),
      ]),
    ]);
    const section = await screen.findByRole('region', { name: 'Materials' });
    expect(section).toHaveTextContent('Tap washer × 2');
    expect(section).toHaveTextContent('Estimate');
    expect(section).toHaveTextContent(
      'An estimate is an allowance for a part we confirm before the work. If the real part costs more, we ask you first.',
    );
  });

  it('lists a customer-supplied item as You supply, uncharged, and totals the lines', async () => {
    renderQuote([
      withLines([
        base('a_tap', 'Fix the tap', 9300, {
          materialsPence: 1300,
          materials: [{ name: 'Washer', quantity: 1 }],
        }),
        base('b_shelves', 'Put up shelves', 8500, {
          materialsPence: 2000,
          materials: [{ name: 'Brackets', quantity: 4, customerSupplies: true }],
        }),
      ]),
    ]);
    const section = await screen.findByRole('region', { name: 'Materials' });
    expect(section).toHaveTextContent('Brackets × 4');
    expect(section).toHaveTextContent('You supply');
    expect(section).not.toHaveTextContent('Estimate');
    expect(section).not.toHaveTextContent(/Materials £/);
  });

  it('says so when no materials are needed', async () => {
    renderQuote([withLines([base('a_tap', 'Fix the tap', 9300)])]);
    const section = await screen.findByRole('region', { name: 'Materials' });
    expect(section).toHaveTextContent('No materials needed for this work.');
    expect(section).not.toHaveTextContent(/Materials £/);
  });
});

describe('changing a booked date', () => {
  it('holds the choice, discloses the fee, and shows the new booking only after confirmation', async () => {
    const user = userEvent.setup();
    const current = view({
      state: 'accepted',
      dateChangeFeePence: 1500,
      dates: [{ day: '2026-10-08', slots: ['pm'] }],
      booking: { days: ['2026-10-07'], slot: 'am', paidPence: 6900, balancePence: 13500, invoiceUrl: null },
    });
    let selected: unknown;
    let confirmed: unknown;
    const client: QuoteClient = {
      ...answering(current),
      holdDateChange: async (choice) => {
        selected = choice;
        return { changeId: EXTRA_ID, feePence: 1500, holdExpiresAt: '2026-10-06T10:20:00Z' };
      },
      confirmDateChange: async (answer) => {
        confirmed = answer;
        return {
          ...current,
          booking: { ...current.booking!, days: ['2026-10-08'], slot: 'pm', balancePence: 15000 },
        };
      },
    };
    render(
      <Holder>
        <QuotePage client={client} />
      </Holder>,
    );
    await screen.findByRole('heading', { name: 'Change your date' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'New date' }), '2026-10-08');
    await user.click(screen.getByRole('button', { name: 'Hold new date' }));
    await screen.findByRole('button', { name: 'Confirm new date' });
    expect(selected).toEqual({ day: '2026-10-08', slot: 'pm' });
    expect(screen.getByRole('region', { name: 'Your booking' })).toHaveTextContent('Wed 7 Oct, morning');
    expect(screen.getByRole('region', { name: 'Change your date' })).toHaveTextContent('add £15');
    await user.click(screen.getByRole('button', { name: 'Confirm new date' }));
    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Your booking' })).toHaveTextContent('Thu 8 Oct, afternoon'),
    );
    expect(confirmed).toEqual({ changeId: EXTRA_ID, acceptedFeePence: 1500 });
  });
});

it('displays the saving supplied by the payment terms', async () => {
  renderQuote([view({ quote: { ...OPEN.quote!, payInFull: { duePence: 19380, discountPence: 1020 } } })]);
  expect(await screen.findByRole('radio', { name: 'Pay in full — save £10.20' })).toBeInTheDocument();
});

it('charges the API pay-in-full amount when selected', async () => {
  const user = userEvent.setup();
  const harness = renderQuote([OPEN]);
  await user.click(await screen.findByRole('button', { name: 'Thu 8 Oct' }));
  await user.click(screen.getByRole('radio', { name: /pay in full/i }));
  expect(payButton()).toHaveTextContent('pay £197.88 in full');
  expect(screen.getByText('Nothing left to pay.')).toBeInTheDocument();
  await user.click(payButton());
  expect(harness.checkouts).toEqual([{ day: '2026-10-08', slot: 'full_day', paymentOption: 'pay_in_full' }]);
});

it('offers a calendar download, configured call number and cancellation policy', () => {
  const booking = {
    days: ['2026-10-08'],
    slot: 'full_day' as const,
    paidPence: 6900,
    balancePence: 13500,
    invoiceUrl: null,
  };
  const { rerender } = render(
    <PaidHero view={{ ...OPEN, business: { ...OPEN.business, phone: '+441632960123' } }} booking={booking} />,
  );
  expect(screen.getByRole('link', { name: 'Call us' })).toHaveAttribute('href', 'tel:+441632960123');
  const calendar = screen.getByRole('link', { name: 'Add to calendar' });
  expect(calendar).toHaveAttribute('download', 'handy-booking.ics');
  const contents = decodeURIComponent(calendar.getAttribute('href')!.split(',')[1]!);
  expect(contents).toContain('DTSTART;VALUE=DATE:20261008\r\n');
  expect(contents).toContain('DTEND;VALUE=DATE:20261009\r\n');
  expect(screen.getByRole('link', { name: 'Cancellation policy' })).toHaveAttribute(
    'href',
    '#cancellation-policy',
  );
  expect(document.getElementById('cancellation-policy')).toHaveTextContent('Cancel free until 48 hours');
  rerender(<PaidHero view={OPEN} booking={{ ...booking, days: [], slot: null }} />);
  expect(screen.queryByRole('link', { name: 'Call us' })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Add to calendar' })).not.toBeInTheDocument();
});

// Intent: HAO-1285, the paid page tells the 14 days to cancel once, at the cancellation policy.
it('gives the 14 days to cancel once, in the cancellation policy of the paid page', () => {
  const booking = {
    days: ['2026-10-08'],
    slot: 'full_day' as const,
    paidPence: 6900,
    balancePence: 13500,
    invoiceUrl: null,
  };
  const { container } = render(<PaidHero view={OPEN} booking={booking} />);
  expect(container.textContent!.split(CANCELLATION_PERIOD_WORDS)).toHaveLength(2);
  expect(document.getElementById('cancellation-policy')).toHaveTextContent(CANCELLATION_PERIOD_WORDS);
});

it.each([false, true])('uses the active pay-in-full checkout on reopen or refetch (%s)', async (refetch) => {
  const user = userEvent.setup();
  const held = view({
    quote: {
      ...OPEN.quote!,
      totalPence: 19788,
      deposit: { duePence: 5900, balancePence: 13888 },
      payInFull: { duePence: 19194, discountPence: 594 },
    },
    dates: [],
    checkout: {
      day: '2026-10-08',
      slot: 'full_day',
      paymentOption: 'pay_in_full',
      amountPence: 19788,
      payUrl: PAY_URL,
      holdExpiresAt: '2026-10-06T10:20:00.000Z',
    },
  });
  renderQuote(
    refetch ? [OPEN, held] : [held],
    refetch ? { fail: new QuoteFailure(409, 'payment_in_progress') } : {},
  );
  if (refetch) {
    await user.click(await screen.findByRole('button', { name: 'Thu 8 Oct' }));
    await user.click(screen.getByRole('radio', { name: /pay in full/i }));
    await user.click(payButton());
  }
  expect(await screen.findByRole('link', { name: 'Finish paying £197.88' })).toHaveAttribute('href', PAY_URL);
  const price = screen.getByRole('region', { name: 'Your price' });
  await waitFor(() => expect(price).toHaveTextContent('Pay £197.88 in full today.'));
  expect(price).not.toHaveTextContent('to reserve today');
  expect(price).not.toHaveTextContent('£191.94');
});

it('shows the frozen commercial movement with its amount and plain reason', async () => {
  renderQuote([
    view({
      quote: { ...OPEN.quote!, adjustments: [{ label: 'Busy week', pence: 600, reason: 'Busy week +5%' }] },
    }),
  ]);
  const list = await screen.findByRole('list', { name: 'Price adjustments' });
  expect(list).toHaveTextContent('Busy week +5%');
  expect(list).toHaveTextContent('+£6');
});
