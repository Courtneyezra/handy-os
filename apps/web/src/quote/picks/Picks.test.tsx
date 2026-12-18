// @vitest-environment jsdom
/**
 * The customer's side of the picks model on the quote page: the one instant price, booked on the day
 * she picks as the first available handyman, and the guide range with none to book. The page draws
 * no card for either (the founder's ruling of 3 December 2026: the earlier quote page style, with
 * nothing about who or what priced the job and nothing about waiting for handymen's quotes).
 */
import '@testing-library/jest-dom/vitest';
import '../../test/dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ClockProvider } from '../../lib/clock';
import { CANCELLATION_PERIOD_DETAIL, CANCELLATION_PERIOD_TITLE } from '@handy-os/contracts';
import { QuoteFailure } from '../api';
import { expressView, fakeApi, GIFT_BATH } from '../express/fixtures';
import { QuoteRouter } from '../express/QuoteRouter';
import { QUOTE_QUERY_KEY } from '../express/useQuoteView';
import { ExpressSkeleton } from '../express/Skeleton';
import { picksView, withPicks } from './fixtures';
import type { QuotePicksView } from '@handy-os/contracts';

const NOW = new Date('2026-10-06T10:00:00.000Z');
const SLOW = { toastAfterMs: 60_000, toastForMs: 60_000, nudgeAfterMs: 600_000 };

interface Arrival {
  /** The quote is in hand before the page starts, as when the boot script's early open has answered. */
  quoteFirst?: boolean;
  /** The picks read answers only once this settles. */
  picksAnswered?: Promise<void>;
}

function show(start: QuotePicksView, page = expressView(), arrival: Arrival = {}) {
  const api = fakeApi(page);
  const held = withPicks(api.client, start);
  const { picksAnswered } = arrival;
  const client = picksAnswered
    ? {
        ...held,
        picks: async (declined?: readonly string[]) => {
          await picksAnswered;
          return held.picks!(declined);
        },
      }
    : held;
  const paid: string[] = [];
  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  if (arrival.quoteFirst) queries.setQueryData(QUOTE_QUERY_KEY, page);
  render(
    <QueryClientProvider client={queries}>
      <ClockProvider value={() => NOW}>
        <QuoteRouter
          client={client}
          returnedFromPaying={false}
          onPay={(url) => paid.push(url)}
          firstVisit={false}
          onSeen={() => undefined}
          storedGift={null}
          onGiftChange={() => undefined}
          live={{ intro: false, gift: null }}
          pace={SLOW}
        />
      </ClockProvider>
    </QueryClientProvider>,
  );
  return { api, client, paid, queries };
}

afterEach(() => cleanup());

const section = () => screen.getByRole('region', { name: 'Your price' });
const bar = () => screen.getByRole('region', { name: 'Book and pay' });
const bookButton = () => within(bar()).getByRole('button', { name: /^Book/ });
const reviewSheet = () => screen.getByRole('dialog', { name: 'Review and pay' });
/** The quote and its instant price or guide are both read, and the page is drawn from them. */
async function onPage({ queries }: { queries: QueryClient }) {
  await screen.findByRole('heading', { name: 'Hi Priya,' });
  await waitFor(() => expect(queries.getQueryData(['quote-picks'])).toBeTruthy());
}
/** As `onPage`, with a price to book and Book ready for it. */
async function bookable(page: { queries: QueryClient }) {
  await onPage(page);
  await waitFor(() => expect(bookButton()).toBeEnabled());
}
async function onSheet() {
  fireEvent.click(bookButton());
  return screen.findByRole('dialog', { name: 'Review and pay' });
}
const payByCard = () =>
  fireEvent.click(within(reviewSheet()).getByRole('button', { name: /^Pay £\d+(\.\d\d)? by card$/ }));
/** What the page must never draw: the removed cards, their names and any naming of AI. */
function expectNoPriceCard() {
  expect(screen.queryByText('How would you like it done?')).toBeNull();
  expect(document.body).not.toHaveTextContent(
    /Handy’s (fixed price|price|guide)|Handy AI|pricing your job|handymen are pricing|prices coming|Our systems work out/i,
  );
}

// The founder's ruling of 3 December 2026: the earlier quote page style, with no price card and no
// card about waiting for handymen's quotes.
describe('the instant price on the page', () => {
  it('is the earlier quote page: her price, a day strip and Book, with no card about who priced it', async () => {
    const page = show(picksView());
    await bookable(page);
    expect(section()).toHaveTextContent('Priya, your quote');
    expect(screen.getByRole('list', { name: 'Pick a day' })).toBeInTheDocument();
    expectNoPriceCard();
    const review = await onSheet();
    expect(within(review).getByRole('region', { name: 'Your visit' })).toHaveTextContent('Wed 14 Oct');
    expectNoPriceCard();
  });
});

// Intent: a customer who books a named handyman's offer on a job with no full postcode is asked for
// the address and can pay.
describe('the job’s address on Review and pay', () => {
  const sheet = () => screen.getByRole('dialog', { name: 'Review and pay' });
  const pay = () => within(sheet()).queryByRole('button', { name: /^Pay £\d+(\.\d\d)? by card$/ });
  const book = async (page: { queries: QueryClient }) => {
    await bookable(page);
    await onSheet();
  };
  const fillAddress = () => {
    const form = within(sheet()).getByRole('form', { name: 'Where’s the job?' });
    fireEvent.change(within(form).getByLabelText('Address line 1'), { target: { value: '7 Fiction Row' } });
    fireEvent.change(within(form).getByLabelText('Town or city'), { target: { value: 'Nottingham' } });
    fireEvent.change(within(form).getByLabelText('Postcode'), { target: { value: 'NG1 1AA' } });
    fireEvent.click(within(sheet()).getByRole('button', { name: 'Save address' }));
  };

  it('asks for it before the job can be paid for, then books it', async () => {
    const page = show(picksView(), expressView({ serviceAddress: { needed: true, postcode: null } }));
    const { api, client, paid } = page;
    await book(page);
    const form = within(sheet()).getByRole('form', { name: 'Where’s the job?' });
    expect(form).toHaveTextContent('The full address of the job');
    // No way to pay until it is on record.
    expect(within(form).getByLabelText('Postcode')).toHaveValue('');
    expect(within(form).getByLabelText('Address line 1')).toHaveValue('');
    expect(pay()).toBeNull();

    fillAddress();
    await waitFor(() => expect(pay()).not.toBeNull());
    expect(within(sheet()).queryByRole('form')).toBeNull();
    expect(api.addresses).toEqual([{ line1: '7 Fiction Row', town: 'Nottingham', postcode: 'NG1 1AA' }]);
    fireEvent.click(pay()!);
    await waitFor(() => expect(paid).toEqual(['https://pay.example.invalid/instant']));
    expect(client.fake.instantBookings).toHaveLength(1);
    expect(api.interactions.map((i) => i.name)).toEqual(
      expect.arrayContaining(['address_asked', 'address_saved']),
    );
  });

  it('asks for it when the booking is refused for want of it, never to try again', async () => {
    const page = show(picksView());
    const { api, client, paid } = page;
    const bookInstant = client.bookInstant!;
    client.bookInstant = async () => {
      client.bookInstant = bookInstant;
      throw new QuoteFailure(409, 'service_address_required');
    };
    await book(page);
    fireEvent.click(pay()!);
    expect(await within(sheet()).findByRole('form', { name: 'Where’s the job?' })).toBeInTheDocument();
    expect(within(sheet()).getByRole('alert')).toHaveTextContent(
      'We need the full address of the job before you pay. Please add it to carry on.',
    );

    fillAddress();
    await waitFor(() => expect(pay()).not.toBeNull());
    expect(within(sheet()).queryByRole('alert')).toBeNull();
    expect(api.addresses).toHaveLength(1);
    fireEvent.click(pay()!);
    await waitFor(() => expect(paid).toEqual(['https://pay.example.invalid/instant']));
  });
});

describe('fast-track', () => {
  /** A quote sold fast-track: every tier's price carries the £20 premium as the API priced it. */
  const fast = () => {
    const page = expressView();
    // No gift, so the arrival price is the quote's own and nothing is asked again.
    return expressView({
      welcomeGift: undefined,
      quote: {
        ...page.quote!,
        fastTrackPence: 2_000,
        dateTiers: page.quote!.dateTiers.map((tier) => ({ ...tier, fastTrackPence: 2_000 })),
      },
    });
  };

  it('reads the premium back as its own line on Review and pay', async () => {
    const page = show(picksView(), fast());
    await bookable(page);
    const price = within(await onSheet()).getByRole('region', { name: 'Your price' });
    expect(within(price).getByText('Fast-track booking').parentElement).toHaveTextContent('£20');
  });

  it('reads no such line on a job not sold fast-track', async () => {
    const page = show(picksView());
    await bookable(page);
    expect(await onSheet()).not.toHaveTextContent(/fast-track/i);
  });
});

describe('a quote a person approved', () => {
  it('is the ordinary quote page: the day strip and Book, with its handyman nearby', async () => {
    show({ ...picksView(), held: true });
    await screen.findByRole('heading', { name: 'Hi Priya,' });
    await waitFor(() => expect(bookButton()).toBeInTheDocument());
    expect(screen.getByRole('list', { name: 'Pick a day' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Wed 14 Oct, Alex nearby/ })).toBeInTheDocument();
  });
});

describe('who the page is from', () => {
  const header = () => document.querySelector('header')!;
  // The founder's choice of 30 Nov 2026: the instant page wears the business's own header.
  it('is the business on the instant price', async () => {
    await onPage(show(picksView()));
    expect(header()).toHaveTextContent('Handy Services');
    expect(document.body).not.toHaveTextContent(/Checked by/i);
  });
});

describe('the instant price is booked only on days the booking accepts', () => {
  /** The quote with no date tiers, offering these days alone, as the API's diary gave them. */
  const offering = (days: string[]) => {
    const page = expressView();
    return expressView({
      quote: { ...page.quote!, dateTiers: [] },
      dates: days.map((day) => ({ day, slots: ['am', 'pm'] })),
    });
  };

  it('books the day she picks on the strip, shown on the bar and on Review and pay', async () => {
    const page = show(picksView(), offering(['2026-10-08', '2026-10-09', '2026-10-20']));
    await bookable(page);
    fireEvent.click(
      within(screen.getByRole('list', { name: 'Pick a day' })).getByRole('button', { name: /^Fri 9 Oct/ }),
    );
    expect(bar()).toHaveTextContent('Fri 9');
    await waitFor(() => expect(bookButton()).toBeEnabled());
    const visit = within(await onSheet()).getByRole('region', { name: 'Your visit' });
    expect(visit).toHaveTextContent('Fri 9 Oct');
    expect(within(visit).getByRole('button', { name: 'Change' })).toBeInTheDocument();
    payByCard();
    await waitFor(() => expect(page.paid).toEqual(['https://pay.example.invalid/instant']));
    expect(page.client.fake.instantBookings).toEqual([
      { paymentOption: 'deposit_then_balance', day: '2026-10-09', slot: 'am', gift: GIFT_BATH },
    ]);
  });

  it('opens on the nearest nearby day and books it as the day offered, promising no seven days', async () => {
    const page = show(picksView());
    await bookable(page);
    expect(document.body).not.toHaveTextContent(/within 7 days/i);
    await onSheet();
    payByCard();
    await waitFor(() => expect(page.client.fake.instantBookings).toHaveLength(1));
    expect(page.client.fake.instantBookings[0]).toMatchObject({ tier: 'flex', days: ['2026-10-14'] });
  });

  // A bug fixed: the page sent Pick a Day without the day picked, and the booking refuses that tier
  // without one (409 tier_unavailable).
  /** The quote's own tiers, with no days offered on those named. */
  const withoutDays = (...emptied: string[]) => {
    const page = expressView();
    return expressView({
      quote: {
        ...page.quote!,
        dateTiers: page.quote!.dateTiers.map((tier) =>
          emptied.includes(tier.tier) ? { ...tier, days: [] } : tier,
        ),
      },
    });
  };

  it('books Pick a Day with the day and part of the day picked', async () => {
    // Flex suggests no nearby day, so the page opens on Pick a Day's first day.
    const page = show(picksView(), withoutDays('flex'));
    await bookable(page);
    await onSheet();
    payByCard();
    await waitFor(() => expect(page.paid).toEqual(['https://pay.example.invalid/instant']));
    expect(page.client.fake.instantBookings).toEqual([
      {
        paymentOption: 'deposit_then_balance',
        tier: 'pick_a_day',
        day: '2026-10-12',
        slot: 'am',
        gift: GIFT_BATH,
      },
    ]);
  });

  it('with no day on offer, shows no strip, sends nothing, and offers a message instead', async () => {
    const page = show(picksView(), offering([]));
    await onPage(page);
    expect(await within(bar()).findByText('No dates yet')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Pick a day' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^(Book|Pick a day)/ })).toBeNull();
    expect(within(bar()).getByRole('link', { name: 'Message us' })).toHaveAttribute(
      'href',
      expect.stringMatching(/^https:\/\/wa\.me\//),
    );
    expect(screen.getByRole('link', { name: 'Message us on WhatsApp' })).toBeInTheDocument();
    expect(page.client.fake.instantBookings).toEqual([]);
  });
});

// The founder's ruling: Priority on the instant price is done within 48 hours with no day picked,
// offered only while the API offers it.
describe('Priority on the instant price', () => {
  const PRIORITY = { totalPence: 23_700, depositPence: 7_100, premiumPence: 3_800, through: '2026-10-07' };
  const instant = (priority: typeof PRIORITY | null) => ({
    totalPence: 18_000,
    depositPence: 5_400,
    fastTrack: null,
    checkFirst: false,
    days: [],
    priority,
    flexible: null,
  });
  const offered = (over: Record<string, unknown> = {}) => picksView({ instant: instant(PRIORITY), ...over });
  const total = () => within(section()).getByTestId('quote-total');
  const grow = async () => {
    fireEvent.click(await within(bar()).findByRole('button', { name: 'Change' }));
    expect(within(bar()).getByRole('heading', { name: 'When suits you?' })).toBeInTheDocument();
  };
  const priorityRow = () => within(bar()).getByRole('button', { name: /^Priority · within 48 hours/ });
  const findPriorityRow = () => within(bar()).findByRole('button', { name: /^Priority · within 48 hours/ });
  const done = () => fireEvent.click(within(bar()).getByRole('button', { name: 'Done' }));

  it('is a row in the grown bar with its price, which the page and the bar follow', async () => {
    const page = show(offered());
    await bookable(page);
    const standard = total().textContent!;
    expect(standard).not.toBe('£237');
    await grow();
    expect(await findPriorityRow()).toHaveTextContent('£237');
    expect(priorityRow()).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(priorityRow());
    await waitFor(() => expect(total()).toHaveTextContent('£237'));
    expect(priorityRow()).toHaveAttribute('aria-pressed', 'true');
    done();
    expect(bar()).toHaveTextContent('£71 deposit today');
    expect(bar()).toHaveTextContent('Within 48 hours');

    await grow();
    fireEvent.click(priorityRow());
    await waitFor(() => expect(total()).toHaveTextContent(standard));
    done();
    expect(bar()).toHaveTextContent('Wed 14');
  });

  // Intent: HAO-1285, Review and pay asks no early-start tick: Priority books at once, with no flag.
  it('books Priority on Review and pay with no tick and no day', async () => {
    const page = show(offered());
    await bookable(page);
    await grow();
    fireEvent.click(await findPriorityRow());
    await waitFor(() => expect(total()).toHaveTextContent('£237'));
    done();
    const review = await onSheet();
    const visit = within(review).getByRole('region', { name: 'Your visit' });
    expect(visit).toHaveTextContent('48h');
    expect(visit).toHaveTextContent('Priority · within 48 hours');
    const pay = () => within(review).getByRole('button', { name: 'Pay £71 by card' });
    expect(within(review).queryByRole('checkbox', { name: /^(?!.*offers and news)/ })).toBeNull();
    fireEvent.click(pay());
    await waitFor(() => expect(page.paid).toEqual(['https://pay.example.invalid/instant']));
    expect(page.client.fake.instantBookings).toEqual([
      {
        paymentOption: 'deposit_then_balance',
        tier: 'priority',
        gift: GIFT_BATH,
      },
    ]);
  });

  it('names no Priority where the API offers none, though the quote has its tier', async () => {
    const quoted = expressView();
    // A job led by timing words its soonest and its Priority at the top of the price.
    const page = show(
      picksView({ instant: instant(null) }),
      expressView({
        quote: { ...quoted.quote!, presentation: { ...quoted.quote!.presentation, leadWith: 'timing' } },
      }),
    );
    await bookable(page);
    expect(screen.getByText('When Alex can come')).toBeInTheDocument();
    await grow();
    expect(document.body).not.toHaveTextContent(/Priority/);
  });

  it('offers no Priority it cannot price: the quote was read before a day opened inside 48 hours', async () => {
    // The offers are read every few seconds and the quote only now and then. Offered then, Priority
    // would be booked at its price while the bar and Review and pay read Pick a Day's.
    const quoted = expressView();
    const page = show(
      offered(),
      expressView({
        quote: {
          ...quoted.quote!,
          dateTiers: quoted.quote!.dateTiers.filter((tier) => tier.tier !== 'priority'),
        },
      }),
    );
    await bookable(page);
    await grow();
    expect(within(bar()).queryByRole('button', { name: /Priority/ })).toBeNull();
  });

  it('asks for no day under Priority, even when its own days are the only ones open', async () => {
    const quoted = expressView();
    const page = show(
      offered(),
      expressView({
        quote: {
          ...quoted.quote!,
          dateTiers: quoted.quote!.dateTiers.map((tier) =>
            tier.tier === 'priority' ? tier : { ...tier, days: [] },
          ),
        },
      }),
    );
    await onPage(page);
    await grow();
    fireEvent.click(await findPriorityRow());
    expect(within(bar()).queryByRole('radiogroup', { name: 'Priority day' })).toBeNull();
    expect(within(bar()).getAllByRole('button', { name: /Priority/ })).toHaveLength(1);
  });

  it('goes back to the standard price when the jobs she keeps have no place left inside 48 hours', async () => {
    const page = show(offered());
    page.client.fake.kept = picksView({ instant: instant(null) });
    await bookable(page);
    await grow();
    fireEvent.click(await findPriorityRow());
    done();
    await waitFor(() => expect(bar()).toHaveTextContent('Within 48 hours'));
    fireEvent.click(screen.getAllByRole('button', { name: /save it for another visit/i }).at(-1)!);
    await waitFor(() => expect(bar()).toHaveTextContent('Wed 14'));
    expect(bar()).not.toHaveTextContent('Within 48 hours');
  });
});

// The captain: "implement a same day booking feature if we have the capacity". Today is the API's
// own offer on the instant price, at Priority's price, with the part of today picked.
describe('today on the instant price', () => {
  const PRIORITY = { totalPence: 23_700, depositPence: 7_100, premiumPence: 3_800, through: '2026-10-08' };
  const TODAY = {
    day: '2026-10-06',
    slots: ['pm' as const],
    totalPence: 23_700,
    depositPence: 7_100,
    premiumPence: 3_800,
  };
  const instant = (today: typeof TODAY | { day: string; slots: ('am' | 'pm')[] } | null) => ({
    totalPence: 18_000,
    depositPence: 5_400,
    fastTrack: null,
    checkFirst: false,
    days: [],
    priority: PRIORITY,
    today: today && { ...TODAY, ...today },
    flexible: null,
  });
  const strip = () => screen.getByRole('list', { name: 'Pick a day' });
  const total = () => within(section()).getByTestId('quote-total');
  const grow = async () => {
    fireEvent.click(await within(bar()).findByRole('button', { name: 'Change' }));
    expect(within(bar()).getByRole('heading', { name: 'When suits you?' })).toBeInTheDocument();
  };
  const done = () => fireEvent.click(within(bar()).getByRole('button', { name: 'Done' }));

  it('leads the day strip at Priority’s price, and books today’s afternoon with no early-start tick', async () => {
    const page = show(picksView({ instant: instant(TODAY) }));
    await bookable(page);
    expect(screen.getByText('Earliest: today, Tue 6 Oct')).toBeInTheDocument();
    const chip = within(strip()).getAllByRole('button')[0]!;
    expect(chip).toHaveAccessibleName('Today, Tue 6 Oct, £237, Priority');

    fireEvent.click(chip);
    await waitFor(() => expect(total()).toHaveTextContent('£237'));
    expect(bar()).toHaveTextContent('Today · afternoon');
    const review = await onSheet();
    expect(within(review).getByRole('region', { name: 'Your visit' })).toHaveTextContent(
      'Today, Tue 6 Oct · afternoon, 2pm to 6pm',
    );
    const pay = () => within(review).getByRole('button', { name: 'Pay £71 by card' });
    expect(within(review).queryByRole('checkbox', { name: /^(?!.*offers and news)/ })).toBeNull();
    fireEvent.click(pay());
    await waitFor(() => expect(page.paid).toEqual(['https://pay.example.invalid/instant']));
    expect(page.client.fake.instantBookings).toEqual([
      {
        paymentOption: 'deposit_then_balance',
        tier: 'priority',
        day: '2026-10-06',
        slot: 'pm',
        gift: GIFT_BATH,
      },
    ]);
  });

  it('is a row in the grown bar that offers each part of today still open', async () => {
    const page = show(picksView({ instant: instant({ day: '2026-10-06', slots: ['am', 'pm'] }) }));
    await bookable(page);
    await grow();
    const row = within(bar()).getByRole('button', { name: /^Today · morning or afternoon/ });
    expect(row).toHaveTextContent('£237');
    fireEvent.click(row);
    const parts = within(bar()).getByRole('radiogroup', { name: 'Time today' });
    fireEvent.click(within(parts).getByRole('radio', { name: 'Afternoon · 2pm to 6pm' }));
    expect(within(bar()).getByRole('button', { name: /^Book/ })).toBeInTheDocument();
    done();
    expect(bar()).toHaveTextContent('Today · afternoon');
  });

  it('is a row beside Priority’s on the ready-to-pay sheet, and paying waits for no tick', async () => {
    const page = show(
      picksView({ instant: instant({ day: '2026-10-06', slots: ['am', 'pm'] }) }),
      expressView({}, { sheet: {} }),
    );
    await bookable(page);
    fireEvent.click(bookButton());
    const sheet = await screen.findByRole('dialog', { name: 'Book your visit' });
    const row = within(sheet).getByRole('button', { name: /^Today · morning or afternoon/ });
    expect(row).toHaveTextContent('£237');
    expect(within(sheet).getByRole('button', { name: /^Priority · within 48 hours/ })).toBeInTheDocument();
    fireEvent.click(row);
    const parts = within(sheet).getByRole('radiogroup', { name: 'Time today' });
    fireEvent.click(within(parts).getByRole('radio', { name: 'Afternoon · 2pm to 6pm' }));
    const visit = within(sheet).getByRole('region', { name: 'Your visit' });
    expect(visit).toHaveTextContent('Today, Tue 6 Oct · afternoon, 2pm to 6pm');

    const pay = await within(sheet).findByRole('button', { name: 'Pay £71 by card' });
    expect(within(sheet).queryByRole('checkbox', { name: /^(?!.*offers and news)/ })).toBeNull();
    fireEvent.click(pay);
    await waitFor(() => expect(page.paid).toEqual(['https://pay.example.invalid/instant']));
    expect(page.client.fake.instantBookings).toEqual([
      {
        paymentOption: 'deposit_then_balance',
        tier: 'priority',
        day: '2026-10-06',
        slot: 'pm',
        gift: GIFT_BATH,
      },
    ]);
  });

  it('sits beside Priority where Priority is all else that is free, with no tick', async () => {
    const quoted = expressView();
    const page = show(
      picksView({ instant: instant(TODAY) }),
      expressView(
        {
          dates: [],
          quote: {
            ...quoted.quote!,
            dateTiers: quoted.quote!.dateTiers.filter((tier) => tier.tier === 'priority'),
          },
        },
        { sheet: {} },
      ),
    );
    await bookable(page);
    // Today is its own row, so Priority is no sole visit: the button stays plain Book.
    expect(bookButton()).toHaveTextContent(/^Book$/);
    fireEvent.click(bookButton());
    const sheet = await screen.findByRole('dialog', { name: 'Book your visit' });
    const visit = within(sheet).getByRole('region', { name: 'Your visit' });
    // Today is its own row, so Priority is no sole visit: Book chooses nothing for her.
    expect(visit).toHaveTextContent('Priority is the only visit free just now');
    expect(within(sheet).queryAllByRole('checkbox', { name: /^(?!.*offers and news)/ })).toEqual([]);

    fireEvent.click(within(sheet).getByRole('button', { name: /^Today · afternoon, 2pm to 6pm/ }));
    expect(visit).toHaveTextContent('Today, Tue 6 Oct · afternoon, 2pm to 6pm');
    expect(within(sheet).queryAllByRole('checkbox', { name: /^(?!.*offers and news)/ })).toEqual([]);
    fireEvent.click(await within(sheet).findByRole('button', { name: 'Pay £71 by card' }));
    await waitFor(() => expect(page.paid).toEqual(['https://pay.example.invalid/instant']));
    expect(page.client.fake.instantBookings).toEqual([
      expect.objectContaining({ tier: 'priority', day: '2026-10-06', slot: 'pm' }),
    ]);
  });

  it('names no today where the API offers none, or where the quote cannot price it as Priority', async () => {
    const none = show(picksView({ instant: instant(null) }));
    await bookable(none);
    expect(screen.queryByText(/Earliest: today/)).toBeNull();
    await grow();
    expect(within(bar()).queryByRole('button', { name: /^Today/ })).toBeNull();
    cleanup();

    const quoted = expressView();
    const unpriced = show(
      picksView({ instant: instant(TODAY) }),
      expressView({
        quote: {
          ...quoted.quote!,
          dateTiers: quoted.quote!.dateTiers.filter((tier) => tier.tier !== 'priority'),
        },
      }),
    );
    await bookable(unpriced);
    expect(screen.queryByText(/Earliest: today/)).toBeNull();
  });

  it('goes back to the standard choice when the jobs she keeps leave no part of today', async () => {
    const page = show(picksView({ instant: instant(TODAY) }));
    page.client.fake.kept = picksView({ instant: instant(null) });
    await bookable(page);
    fireEvent.click(within(strip()).getAllByRole('button')[0]!);
    await waitFor(() => expect(bar()).toHaveTextContent('Today · afternoon'));
    fireEvent.click(screen.getAllByRole('button', { name: /save it for another visit/i }).at(-1)!);
    await waitFor(() => expect(bar()).toHaveTextContent('Wed 14'));
    expect(bar()).not.toHaveTextContent('Today');
  });
});

// The accepted flexible plan: Handy's price offers "Let us pick" with no days to cross out, done by a
// last day, and only where the API offers it.
describe('Let us pick on the instant price', () => {
  const FLEXIBLE = {
    totalPence: 17_100,
    depositPence: 5_100,
    through: '2026-10-20',
    days: ['2026-10-12', '2026-10-13'],
  };
  const offered = (flexible: typeof FLEXIBLE | null) =>
    picksView({
      instant: {
        totalPence: 20_000,
        depositPence: 6_000,
        fastTrack: null,
        checkFirst: false,
        days: [],
        priority: null,
        flexible,
      },
    });
  const grow = async () => {
    fireEvent.click(await within(bar()).findByRole('button', { name: 'Change' }));
    expect(within(bar()).getByRole('heading', { name: 'When suits you?' })).toBeInTheDocument();
  };
  const row = () => within(bar()).findByRole('button', { name: /^Let us pick/ });

  it('names its price and last day, names any weekday, offers no days to cross out, and books with none', async () => {
    const page = show(offered(FLEXIBLE));
    await bookable(page);
    await grow();
    expect(await row()).toHaveTextContent('£171');
    expect(bar()).toHaveTextContent(
      /Done by Tue(sday)? 20 Oct(ober)?\. Any weekday in that time, and we tell you the day at least 48 hours before\./,
    );

    fireEvent.click(await row());
    expect(within(bar()).queryByRole('group', { name: 'Days that do not suit' })).toBeNull();
    fireEvent.click(within(bar()).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(within(section()).getByTestId('quote-total')).toHaveTextContent('£171'));
    await onSheet();
    payByCard();
    await waitFor(() => expect(page.paid).toHaveLength(1));
    expect(page.client.fake.instantBookings).toEqual([expect.objectContaining({ tier: 'relax' })]);
    expect(page.client.fake.instantBookings[0]).not.toHaveProperty('day');
    expect(page.client.fake.instantBookings[0]).not.toHaveProperty('notDays');
  });

  it('says no handyman is free when the days she left have none, and nothing about a time taken', async () => {
    const page = show(offered(FLEXIBLE));
    page.client.bookInstant = async () => {
      throw new QuoteFailure(409, 'no_day_left');
    };
    await bookable(page);
    await grow();
    fireEvent.click(await row());
    fireEvent.click(within(bar()).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(within(section()).getByTestId('quote-total')).toHaveTextContent('£171'));
    await onSheet();
    payByCard();
    await waitFor(() =>
      expect(document.body).toHaveTextContent(
        'No handyman is free on the days you left. Keep another day and try again.',
      ),
    );
    expect(document.body).not.toHaveTextContent('That time was just taken');
  });

  it('is no row where the API offers none, though the quote has its tier', async () => {
    const page = show(offered(null));
    await bookable(page);
    await grow();
    expect(document.body).not.toHaveTextContent(/Let us pick|Relax/);
  });

  it('words the booked page with its last day and no day, to be told 48 hours before', async () => {
    show(
      picksView({
        instant: null,
        handymenLooking: 0,
        booked: {
          kind: 'instant',
          day: null,
          slot: null,
          doneBy: '2026-10-20',
          handyman: null,
          priority: false,
        },
      }),
      expressView({
        state: 'accepted',
        booking: { days: [], slot: null, paidPence: 5_100, balancePence: 12_000, invoiceUrl: null },
      }),
    );
    const booked = await screen.findByRole('region', { name: /^You’re booked/ });
    expect(booked).toHaveTextContent(/Done by Tue(sday)? 20 Oct(ober)?/);
    expect(booked).toHaveTextContent('We tell you the day');
    expect(booked).toHaveTextContent('At least 48 hours before');
    expect(booked).not.toHaveTextContent('We confirm your handyman');
  });
});

// Intent: Handy's price paid for with only a postcode asks for the address on its booked page.
describe('the address once the instant price is paid', () => {
  it('is asked on the booked page with no handyman yet', async () => {
    show(
      picksView({
        instant: null,
        handymenLooking: 0,
        booked: {
          kind: 'instant',
          day: '2026-10-09',
          slot: 'am',
          doneBy: null,
          handyman: null,
          priority: false,
        },
      }),
      expressView({
        state: 'accepted',
        serviceAddress: { needed: true, postcode: 'NG1 1AA' },
        booking: { days: [], slot: null, paidPence: 6_000, balancePence: 14_000, invoiceUrl: null },
      }),
    );
    const booked = await screen.findByRole('region', { name: /^You’re booked/ });
    expect(
      within(booked).getByRole('form', { name: 'One thing left: where’s the job?' }),
    ).toBeInTheDocument();
  });
});

describe('once the instant price is paid, the booked page words the day booked', () => {
  const paidFor = (day: string, priority = false) =>
    show(
      picksView({
        instant: null,
        handymenLooking: 0,
        booked: { kind: 'instant', day, slot: 'am', doneBy: null, handyman: null, priority },
      }),
      expressView({
        state: 'accepted',
        booking: { days: [], slot: null, paidPence: 6_000, balancePence: 14_000, invoiceUrl: null },
      }),
    );

  // Intent: HAO-1285, the booked page of a homeowner says the 14 days once; a landlord's page says nothing.
  it('says the 14 days once on an eligible booked page and not on a landlord’s', async () => {
    const instant = {
      kind: 'instant' as const,
      day: '2026-10-07',
      slot: 'am' as const,
      doneBy: null,
      handyman: null,
      priority: false,
    };
    const booking = { days: [], slot: null, paidPence: 6_000, balancePence: 14_000, invoiceUrl: null };
    show(
      picksView({ instant: null, handymenLooking: 0, booked: instant }),
      expressView({ state: 'accepted', booking }),
    );
    const booked = await screen.findByRole('region', { name: /^You’re booked/ });
    expect(booked.textContent!.split(CANCELLATION_PERIOD_TITLE)).toHaveLength(2);
    expect(booked).toHaveTextContent(CANCELLATION_PERIOD_DETAIL);
    cleanup();
    show(
      picksView({ instant: null, handymenLooking: 0, booked: instant }),
      expressView({
        state: 'accepted',
        booking,
        landlord: {
          savedCard: null,
          limitPence: 15_000,
          withinLimit: true,
          tenantDays: [],
          bookedUnderLimit: false,
        },
      }),
    );
    const landlords = await screen.findByRole('region', { name: /^You’re booked/ });
    expect(landlords).not.toHaveTextContent(CANCELLATION_PERIOD_TITLE);
    expect(landlords).not.toHaveTextContent(CANCELLATION_PERIOD_DETAIL);
  });

  it('says within 48 hours for a Priority booking', async () => {
    paidFor('2026-10-07', true);
    const booked = await screen.findByRole('region', { name: /^You’re booked/ });
    expect(booked).toHaveTextContent('Done within 48 hours');
  });

  // Intent (the captain, Dec 2026): a same-day visit can be booked; a visit today is already inside
  // the 24 hours a free move needs, so its booked page promises none.
  it('promises a free move only for a visit after today', async () => {
    const confirmed = (day: string) =>
      show(
        picksView({
          instant: null,
          handymenLooking: 0,
          booked: {
            kind: 'instant',
            day,
            slot: 'pm',
            doneBy: null,
            handyman: { firstName: 'Dev' },
            priority: false,
          },
        }),
        expressView({
          state: 'accepted',
          booking: { days: [], slot: null, paidPence: 7_100, balancePence: 16_600, invoiceUrl: null },
        }),
      );
    confirmed('2026-10-14');
    const later = await screen.findByRole('region', { name: /^You’re booked/ });
    expect(later).toHaveTextContent('Dev confirmed for');
    expect(later).toHaveTextContent('Move it free up to 24 hours before.');
    cleanup();

    confirmed('2026-10-06');
    const today = await screen.findByRole('region', { name: /^You’re booked/ });
    expect(today).toHaveTextContent(/Dev confirmed for Tue(sday)? 6 Oct(ober)?, afternoon/);
    expect(today).not.toHaveTextContent('Move it free');
  });

  it('names the day she booked and no handyman, with no seven-day promise', async () => {
    paidFor('2026-10-14');
    const booked = await screen.findByRole('region', { name: 'You’re booked, Priya' });
    expect(booked).toHaveTextContent('Your visit');
    expect(booked).toHaveTextContent('We confirm your handyman');
    expect(booked).toHaveTextContent(/Wed(nesday)? 14 Oct(ober)?/);
    expect(booked).not.toHaveTextContent(/within 7 days|earliest start/i);
  });
});

describe('the lines she keeps', () => {
  const cross = async () => {
    fireEvent.click((await screen.findAllByRole('button', { name: /another visit/i })).at(-1)!);
  };

  it('sends them, and her day or tier, with the instant price', async () => {
    const page = show(picksView());
    const { client } = page;
    await bookable(page);
    await cross();
    await waitFor(() => expect(bookButton()).toBeEnabled());
    await onSheet();
    payByCard();
    await waitFor(() => expect(client.fake.instantBookings).toHaveLength(1));
    const sent = client.fake.instantBookings[0]!;
    expect(sent).toMatchObject({ declined: [expect.any(String)] });
    expect(sent.tier !== undefined || (sent.day !== undefined && sent.slot !== undefined)).toBe(true);
  });
});

describe('an unsure scope', () => {
  it('still sells the instant price, bookable now, as an all-in fixed price', async () => {
    const page = show(
      picksView({
        instant: {
          totalPence: 22_000,
          depositPence: 6_600,
          fastTrack: null,
          checkFirst: true,
          days: [],
          priority: null,
          flexible: null,
        },
        guide: { lowPence: 18_000, highPence: 22_000 },
      }),
    );
    await bookable(page);
    // The deposit follows it once the quote is priced; no dangling dot before then.
    expect(section()).toHaveTextContent('All-in fixed price.');
    expect(section()).not.toHaveTextContent('Fixed once checked');
    expect(document.body).not.toHaveTextContent('Fixed-price guarantee');
    expectNoPriceCard();
  });
});

describe('no instant price', () => {
  it('opens on the guide range once, with no card for it, and offers nothing to book', async () => {
    await onPage(show(picksView({ mode: 'guide' })));
    expect(screen.getByTestId('quote-guide')).toHaveTextContent('£180 to £220');
    expect(screen.getByText('Guide price for this job')).toBeInTheDocument();
    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Pick a day' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Book/ })).not.toBeInTheDocument();
    expect(screen.getAllByText('Fix the dripping kitchen tap').length).toBeGreaterThan(0);
    expectNoPriceCard();
  });
});

// The founder's ruling of 3 December 2026: the customer has no reason to know that AI priced the job.
describe('the screens around the page name no price of Handy’s and no AI', () => {
  it.each([
    ['a sure price', undefined],
    ['a legacy quote already charged a guarantee line', 2_000],
  ])('on the booked page for %s', async (_, fixedPriceCoverPence) => {
    const { quote } = expressView();
    show(
      picksView({
        instant: null,
        handymenLooking: 0,
        booked: {
          kind: 'instant',
          day: '2026-10-08',
          slot: 'am',
          doneBy: null,
          handyman: null,
          priority: false,
        },
      }),
      expressView({
        state: 'accepted',
        quote: { ...quote!, fixedPriceCoverPence },
        booking: { days: [], slot: null, paidPence: 6_000, balancePence: 14_000, invoiceUrl: null },
      }),
    );
    await screen.findByRole('region', { name: 'You’re booked, Priya' });
    expectNoPriceCard();
  });

  it('while the quote loads: no row for a price', () => {
    render(<ExpressSkeleton />);
    expectNoPriceCard();
  });
});

// Intent: the report of 2 December 2026 that on page load the hero flashed the job's description for a
// split second, because the page drew itself before the picks read had answered.
describe('while the instant price is still being read', () => {
  it('keeps the skeleton, then draws the job’s description and the price together', async () => {
    let answer!: () => void;
    const picksAnswered = new Promise<void>((resolve) => (answer = resolve));
    const { quote } = expressView();
    const description = 'We will fix the dripping kitchen tap and put up three shelves.';
    const page = show(picksView(), expressView({ quote: { ...quote!, explanation: description } }), {
      quoteFirst: true,
      picksAnswered,
    });
    expect(document.querySelector('.ex-skeleton')).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByText(description)).not.toBeInTheDocument();
    answer();
    await bookable(page);
    expect(document.querySelector('.ex-skeleton')).toBeNull();
    expect(screen.getByText(description)).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Pick a day' })).toBeInTheDocument();
  });
});

// The three ways to book on the price card, on Handy's instant price (the approved quote page plan,
// piece 3): which ways exist comes from the instant offers, and what a way costs from the tiers as
// priced now, which carry the extras the customer added.
describe('the three ways on the instant price', () => {
  const OFFERS = {
    totalPence: 18_000,
    depositPence: 5_400,
    fastTrack: null,
    checkFirst: false,
    days: [],
    priority: { totalPence: 23_700, depositPence: 7_100, premiumPence: 3_800, through: '2026-10-08' },
    today: {
      day: '2026-10-06',
      slots: ['pm' as const],
      totalPence: 23_700,
      depositPence: 7_100,
      premiumPence: 3_800,
    },
    flexible: { totalPence: 17_100, depositPence: 5_100, through: '2026-10-20', days: ['2026-10-12'] },
  };
  const THREE = expressView({}, { ways: 'three_ways' });
  const ways = () => screen.getByRole('radiogroup', { name: 'How would you like to book?' });
  const way = (name: RegExp) => within(ways()).getByRole('radio', { name });

  it('shows no strip of days under Let us pick, though today is on offer', async () => {
    const page = show(picksView({ instant: OFFERS }), THREE);
    await bookable(page);
    expect(screen.getByRole('list', { name: 'Pick a day' })).toBeInTheDocument();
    fireEvent.click(way(/Let us pick/));
    await waitFor(() => expect(way(/Let us pick/)).toHaveAttribute('aria-checked', 'true'));
    expect(screen.queryByRole('list', { name: 'Pick a day' })).toBeNull();
  });

  it('prices Let us pick and Priority with an added extra, as their taps book them', async () => {
    const page = show(picksView({ instant: OFFERS }), THREE);
    await bookable(page);
    const figures = () =>
      within(ways())
        .getAllByRole('radio')
        .map((r) => Number(/£(\d+)/.exec(r.textContent ?? '')?.[1]));
    const before = figures();
    expect(before).toEqual([171, 180, 237]);
    fireEvent.click(await screen.findByRole('button', { name: 'Add Photo report' }));
    // Each way rises by the extra's £15 together, where the offers alone would leave two behind.
    await waitFor(() => expect(figures()).toEqual([186, 195, 252]));
  });
});
