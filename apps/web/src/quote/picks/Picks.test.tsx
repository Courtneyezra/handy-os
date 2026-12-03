// @vitest-environment jsdom
/**
 * The customer's side of the picks model on the quote page: Handy's price with the first available
 * handyman, the named offers under it, the guide range with none to book, and a selection that
 * moves the price, the deposit, the diary, the section about him and the bar.
 */
import '@testing-library/jest-dom/vitest';
import '../../test/dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ClockProvider } from '../../lib/clock';
import { QuoteFailure } from '../api';
import { expressView, fakeApi } from '../express/fixtures';
import { QuoteRouter } from '../express/QuoteRouter';
import { QUOTE_QUERY_KEY } from '../express/useQuoteView';
import { ExpressSkeleton } from '../express/Skeleton';
import { comingWords, REVIEW_NOTE, versusWords } from './ChooseHandyman';
import { DEV, JOEL, picksView, TARIQ, withPicks } from './fixtures';
import { EARLY_START_REQUEST, type QuotePicksView } from '@handy-os/contracts';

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
/** "How would you like it done?": the instant price and the handymen's lobby. */
const picksSection = () => screen.getByRole('region', { name: 'How would you like it done?' });
/** The instant card of a sure scope, by the name a screen reader gives it. */
const INSTANT = /^Handy’s fixed price, /;
const card = (name: RegExp) =>
  within(screen.getByRole('list', { name: 'Handymen' })).getByRole('button', { name });
const cardNames = () =>
  within(screen.getByRole('list', { name: 'Handymen' }))
    .getAllByRole('button', { pressed: undefined })
    .filter((b) => b.classList.contains('pk-pick'))
    .map((b) => b.getAttribute('aria-label')!.split(',')[0]);

describe('instant price and named offers', () => {
  it('opens on Handy’s price with the first available handyman, and the bar books it as today', async () => {
    show(picksView());
    await screen.findByRole('button', { name: INSTANT });
    expect(screen.queryByText(/first available handyman/)).not.toBeInTheDocument();
    expect(card(INSTANT)).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /^Book/ })).toBeInTheDocument();
  });

  it('lists the offers soonest date first, each row his name and stars, his days, price and free extra', async () => {
    show(picksView({ offers: [DEV, TARIQ, JOEL] }));
    await screen.findByText('Joel');
    expect(cardNames()).toEqual(['Handy’s fixed price', 'Joel', 'Dev', 'Tariq']);
    const dev = card(/^Dev/);
    // The name line: his name, then his stars, and no date beside it.
    expect(dev).toHaveTextContent(/^Dev★ 4\.9$/);
    const row = dev.closest('.pk-card')!;
    expect(row).not.toHaveTextContent('mi');
    expect(row).not.toHaveTextContent('Wed 14 Oct');
    expect(row).toHaveTextContent('£189');
    expect(row).toHaveTextContent('+ Free: Reseal round the shower tray');
    expect(card(/^Tariq/).closest('.pk-card')).toHaveTextContent('+ Free: Tighten loose door handles');
    // No best-at label chips on the rows.
    for (const r of [row, card(/^Tariq/).closest('.pk-card')!])
      expect(r).not.toHaveTextContent(/Soonest|Cheapest|Top rated|New to Handy/);
  });

  it('shows a new handyman as ★ New on his name line, and says once that every handyman is vetted', async () => {
    show(picksView({ offers: [JOEL, DEV] }));
    await screen.findByText('Joel');
    const joel = card(/^Joel/);
    expect(joel).toHaveTextContent(/^Joel★ New$/);
    expect(joel.closest('.pk-card')).not.toHaveTextContent('New to Handy');
    expect(joel.closest('.pk-card')).not.toHaveTextContent(/ID-checked|guarantee/);
    expect(card(/^Dev/).closest('.pk-card')).not.toHaveTextContent(/ID-checked|guarantee/);
    // Vetting is the page's cover line and the instant card's promise, not repeated in the panel.
    expect(screen.queryByText(/ID-checked, insured/)).not.toBeInTheDocument();
  });

  it('follows the selection: his price, deposit, diary, section and the bar’s Book Dev', async () => {
    const { client } = show(picksView({ offers: [DEV, JOEL] }));
    await screen.findByText('Dev');
    fireEvent.click(card(/^Dev/));
    expect(within(section()).getByTestId('quote-total')).toHaveTextContent('£189');
    expect(section()).not.toHaveTextContent('Dev’s price');
    expect(section()).toHaveTextContent('Just £57 to reserve today.');
    const bar = screen.getByRole('region', { name: 'Book and pay' });
    expect(bar).toHaveTextContent('£57 deposit today');
    expect(bar).toHaveTextContent('Wed 14 with Dev');
    expect(within(bar).getByRole('button', { name: 'Book Dev' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Dev does your job/ })).toBeInTheDocument();
    fireEvent.click(card(INSTANT));
    await waitFor(() => expect(within(section()).getByTestId('quote-total')).toHaveTextContent('£180'));
    expect(client.fake.offerBookings).toEqual([]);
  });

  // Intent: the founder's week counts Book tapped from what the page records.
  it('records a Book tap from a named handyman’s bar', async () => {
    const page = expressView();
    const { api } = show(picksView({ offers: [DEV] }), page);
    await screen.findByText('Dev');
    fireEvent.click(card(/^Dev/));
    const tapped = () => api.interactions.filter((i) => i.name === 'book_tapped');
    expect(tapped()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Book Dev' }));
    expect(tapped()).toEqual([{ name: 'book_tapped', versionId: page.quote!.versionId }]);
  });

  it('opens why to trust the instant price from its card, with no figures', async () => {
    show(picksView());
    const toggle = await screen.findByRole('button', { name: 'Why this price?' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const why = toggle.parentElement!;
    expect(within(why).getByRole('heading', { name: 'What we understood' })).toBeInTheDocument();
    expect(within(why).getByRole('heading', { name: 'What is guaranteed' })).toBeInTheDocument();
    expect(why).toHaveTextContent('Fixed price: it will not change on the day');
    // How Handy prices is not given away: no pounds, no labour or materials split.
    const body = why.querySelector('.pk-why-body')!;
    expect(body.textContent!.replace('£2M', '')).not.toMatch(/£\d|Labour/);
    // Opening the reasons does not change the pick.
    expect(card(INSTANT)).toHaveAttribute('aria-pressed', 'true');
  });

  it('holds one open panel while handymen price the job, with no clock and no saving promised', async () => {
    show(picksView());
    const panel = await screen.findByRole('list', { name: 'Prices from the Handy team' });
    // Until the first price, the panel is the handymen at work, and when prices come said honestly.
    expect(within(panel).getByRole('status', { name: 'Handymen are pricing your job' })).toBeInTheDocument();
    expect(within(panel).getByText(REVIEW_NOTE)).toBeInTheDocument();
    expect(REVIEW_NOTE).toBe('Our handymen send their prices between jobs, usually the same day.');
    // No countdown, ring or time of any kind (the founder's decision of 23 Nov 2026).
    expect(within(picksSection()).queryByRole('timer')).not.toBeInTheDocument();
    expect(document.querySelector('.pk-watch')).toBeNull();
    expect(panel.textContent).not.toMatch(/\d+:\d\d|minutes?\b|seconds?\b/);
    expect(screen.queryByText(/save/i)).not.toBeInTheDocument();
  });

  it('keeps the lobby after the offer window has closed while nobody has priced, at any hour', async () => {
    for (const offersCloseAt of ['2026-10-06T09:15:00.000Z', '2026-10-05T22:40:00.000Z']) {
      show(picksView({ offersCloseAt }));
      const panel = await screen.findByRole('list', { name: 'Prices from the Handy team' });
      expect(
        within(panel).getByRole('status', { name: 'Handymen are pricing your job' }),
      ).toBeInTheDocument();
      expect(within(panel).getByText(REVIEW_NOTE)).toBeInTheDocument();
      expect(within(picksSection()).queryByRole('timer')).not.toBeInTheDocument();
      cleanup();
    }
  });

  it('shows her own photos in the lobby’s frames, and the drawn ones when she has sent none', async () => {
    show(picksView());
    const lobby = await screen.findByRole('status', { name: 'Handymen are pricing your job' });
    expect(lobby.querySelectorAll('.pk-review-frame img, .pk-review-frame video')).toHaveLength(0);
    expect(lobby.querySelectorAll('.pk-review-frame svg')).toHaveLength(3);
    cleanup();

    show(
      picksView(),
      expressView({
        customerMedia: [
          { url: 'https://api.example.invalid/m/video', media: 'video' },
          { url: 'https://api.example.invalid/m/photo', media: 'photo' },
        ],
      }),
    );
    const own = await screen.findByRole('status', { name: 'Handymen are pricing your job' });
    const frames = own.querySelectorAll('.pk-review-frame');
    // Photos first, then the video with its play mark; a drawn camera fills the third frame.
    expect(frames[0]!.querySelector('img')).toHaveAttribute('src', 'https://api.example.invalid/m/photo');
    expect(frames[1]!.querySelector('video')).toHaveAttribute(
      'src',
      'https://api.example.invalid/m/video#t=0.1',
    );
    expect(frames[1]!.querySelector('.pk-review-play')).not.toBeNull();
    expect(frames[2]!.querySelector('img, video')).toBeNull();
  });

  it('counts the places still open as prices arrive, three at most', () => {
    expect(comingWords(3, 0)).toBe('Up to 3 prices coming');
    expect(comingWords(2, 1)).toBe('Up to 2 more coming');
    expect(comingWords(1, 2)).toBe('1 more may come');
    expect(comingWords(0, 3)).toBe('');
  });

  it('says honestly how each price and day compares with the instant price', () => {
    const instant = { pricePence: 20_400, day: '2026-10-08' };
    expect(versusWords({ pricePence: 19_400, day: '2026-10-18' }, instant)).toBe('£10 less · 10 days later');
    expect(versusWords({ pricePence: 21_000, day: '2026-10-06' }, instant)).toBe('£6 more · 2 days sooner');
    expect(versusWords({ pricePence: 20_400, day: '2026-10-09' }, instant)).toBe('Same price · 1 day later');
    expect(versusWords({ pricePence: 20_000, day: '2026-10-08' }, { ...instant, day: null })).toBe('£4 less');
  });

  it('shows each handyman as a slim row under the instant price, and keeps the line while more may come', async () => {
    show(picksView({ offers: [DEV, JOEL] }));
    await screen.findByText('Joel');
    const panel = screen.getByRole('list', { name: 'Prices from the Handy team' });
    expect(card(/^Dev/).closest('.pk-card')).toHaveAttribute('data-compact', 'true');
    expect(card(INSTANT).closest('.pk-card')).toHaveAttribute('data-compact', 'false');
    expect(within(panel).getByRole('status')).toHaveTextContent('1 more may come');
  });

  it('shows his free days as one line of chips under his name, in date order, his held day lit', async () => {
    show(picksView({ offers: [DEV, TARIQ] }));
    await screen.findByText('Dev');
    const days = screen.getByRole('list', { name: 'Dev’s days' });
    expect(
      within(days)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Fri 9', 'Mon 12', 'Wed 14', 'Thu 15']);
    // Nobody picked yet: his held day is the lit chip, and his row names it.
    expect(
      within(days)
        .getAllByRole('button')
        .map((chip) => chip.getAttribute('aria-pressed')),
    ).toEqual(['false', 'false', 'true', 'false']);
    expect(card(/^Dev/)).toHaveAccessibleName('Dev, Wed 14 Oct');
    // A handyman with only his held day shows that one day, lit.
    const tariq = within(screen.getByRole('list', { name: 'Tariq’s days' })).getAllByRole('button');
    expect(tariq.map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['Fri 16', 'true']]);
  });

  it('picks him and that day from a chip: the row, the bar and the booking follow it', async () => {
    const { client, paid } = show(picksView({ offers: [DEV, TARIQ] }));
    await screen.findByText('Dev');
    const days = screen.getByRole('list', { name: 'Dev’s days' });
    fireEvent.click(within(days).getByRole('button', { name: 'Mon 12 Oct with Dev' }));
    expect(card(/^Dev/)).toHaveAttribute('aria-pressed', 'true');
    expect(card(/^Dev/)).toHaveAccessibleName('Dev, Mon 12 Oct');
    expect(within(days).getByRole('button', { name: 'Mon 12 Oct with Dev' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(within(days).getByRole('button', { name: 'Wed 14 Oct with Dev' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    const bar = screen.getByRole('region', { name: 'Book and pay' });
    expect(bar).toHaveTextContent('Mon 12 with Dev');
    // Tapping his row again keeps the day she picked.
    fireEvent.click(card(/^Dev/));
    expect(bar).toHaveTextContent('Mon 12 with Dev');

    fireEvent.click(within(bar).getByRole('button', { name: 'Book Dev' }));

    fireEvent.click(screen.getByRole('button', { name: /^Pay £\d+ deposit · book Dev/ }));
    await waitFor(() => expect(paid).toEqual(['https://pay.example.invalid/offer']));
    expect(client.fake.offerBookings).toEqual([
      {
        offerId: 'a1111111-1111-4111-8111-111111111111',
        paymentOption: 'deposit_then_balance',
        day: '2026-10-12',
        slot: 'pm',
      },
    ]);
  });

  it('books his held day as before when she taps its chip back', async () => {
    const { client } = show(picksView({ offers: [DEV] }));
    await screen.findByText('Dev');
    const days = screen.getByRole('list', { name: 'Dev’s days' });
    fireEvent.click(within(days).getByRole('button', { name: 'Fri 9 Oct with Dev' }));
    fireEvent.click(within(days).getByRole('button', { name: 'Wed 14 Oct with Dev' }));
    expect(screen.getByRole('region', { name: 'Book and pay' })).toHaveTextContent('Wed 14 with Dev');
    fireEvent.click(screen.getByRole('button', { name: 'Book Dev' }));
    fireEvent.click(screen.getByRole('button', { name: /^Pay £\d+ deposit · book Dev/ }));
    await waitFor(() => expect(client.fake.offerBookings).toHaveLength(1));
    expect(client.fake.offerBookings[0]).toEqual({
      offerId: 'a1111111-1111-4111-8111-111111111111',
      paymentOption: 'deposit_then_balance',
    });
  });

  it('books the picked handyman on his day, and goes to pay', async () => {
    const { client, paid } = show(picksView({ offers: [DEV, TARIQ] }));
    await screen.findByText('Tariq');
    fireEvent.click(card(/^Tariq/));
    fireEvent.click(screen.getByRole('button', { name: 'Book Tariq' }));
    fireEvent.click(screen.getByRole('button', { name: /^Pay £\d+ deposit · book Tariq/ }));
    await waitFor(() => expect(paid).toEqual(['https://pay.example.invalid/offer']));
    expect(client.fake.offerBookings).toEqual([
      { offerId: 'a2222222-2222-4222-8222-222222222222', paymentOption: 'deposit_then_balance' },
    ]);
    expect(client.fake.instantBookings).toEqual([]);
  });

  // Intent: each step from Book to payment, and any error on the way, is recorded.
  it('records the handyman’s Review and pay, leaving it, paying, and a booking that got no answer', async () => {
    const { client, api } = show(picksView({ offers: [DEV] }));
    client.bookOffer = async () => {
      throw new QuoteFailure(0, 'unreachable');
    };
    await screen.findByText('Dev');
    fireEvent.click(card(/^Dev/));
    fireEvent.click(screen.getByRole('button', { name: 'Book Dev' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close and go back to your quote' }));
    fireEvent.click(screen.getByRole('button', { name: 'Book Dev' }));
    fireEvent.click(screen.getByRole('button', { name: /^Pay £\d+ deposit · book Dev/ }));
    await screen.findByRole('alert');
    expect(
      api.interactions
        .filter((i) => ['review_shown', 'review_left', 'pay_tapped', 'page_error'].includes(i.name))
        .map(({ versionId: _versionId, ...step }) => step),
    ).toEqual([
      { name: 'review_shown', handyman: true },
      { name: 'review_left', via: 'close', handyman: true },
      { name: 'pay_tapped', method: 'card', handyman: true },
      { name: 'page_error', at: 'offer', reason: 'unreachable' },
    ]);
  });

  it('fills in live: a price that arrives later appears without a reload', async () => {
    const { client, queries } = show(picksView({ offers: [DEV] }));
    await screen.findByText('Dev');
    expect(screen.queryByText('Joel')).not.toBeInTheDocument();
    client.fake.view = picksView({ offers: [DEV, JOEL] });
    await act(() => queries.invalidateQueries({ queryKey: ['quote-picks'] }));
    await screen.findByText('Joel');
  });
});

// Intent: a customer who books a named handyman's offer on a job with only a postcode is asked for
// the address and can pay.
describe('the job’s address on his Review and pay', () => {
  const sheet = () => screen.getByRole('dialog', { name: 'Review and pay' });
  const payDev = () => within(sheet()).queryByRole('button', { name: /^Pay £\d+ deposit · book Dev/ });
  const fillAddress = (postcode?: string) => {
    const form = within(sheet()).getByRole('form', { name: 'Where’s the job?' });
    fireEvent.change(within(form).getByLabelText('Address line 1'), { target: { value: '7 Fiction Row' } });
    fireEvent.change(within(form).getByLabelText('Town or city'), { target: { value: 'Nottingham' } });
    if (postcode) fireEvent.change(within(form).getByLabelText('Postcode'), { target: { value: postcode } });
    fireEvent.click(within(sheet()).getByRole('button', { name: 'Save address' }));
  };

  it('asks for it before he can be paid for, then books him', async () => {
    const { api, client, paid } = show(
      picksView({ offers: [DEV] }),
      expressView({ serviceAddress: { needed: true, postcode: 'NG1 1AA' } }),
    );
    await screen.findByText('Dev');
    fireEvent.click(card(/^Dev/));
    fireEvent.click(screen.getByRole('button', { name: 'Book Dev' }));
    const form = within(sheet()).getByRole('form', { name: 'Where’s the job?' });
    expect(form).toHaveTextContent(
      'The full address of the job, so Dev can find you on the day. Then pay the deposit to book Dev.',
    );
    // The postcode we hold is filled in; the street never is. No way to pay until it is on record.
    expect(within(form).getByLabelText('Postcode')).toHaveValue('NG1 1AA');
    expect(within(form).getByLabelText('Address line 1')).toHaveValue('');
    expect(payDev()).toBeNull();

    fillAddress();
    await waitFor(() => expect(payDev()).not.toBeNull());
    expect(within(sheet()).queryByRole('form')).toBeNull();
    expect(api.addresses).toEqual([{ line1: '7 Fiction Row', town: 'Nottingham', postcode: 'NG1 1AA' }]);
    fireEvent.click(payDev()!);
    await waitFor(() => expect(paid).toEqual(['https://pay.example.invalid/offer']));
    expect(client.fake.offerBookings).toEqual([
      { offerId: 'a1111111-1111-4111-8111-111111111111', paymentOption: 'deposit_then_balance' },
    ]);
    expect(api.interactions.map((i) => i.name)).toEqual(
      expect.arrayContaining(['address_asked', 'address_saved']),
    );
  });

  it('asks for it when booking him is refused for want of it, never to try again', async () => {
    const { api, client, paid } = show(picksView({ offers: [DEV] }));
    const book = client.bookOffer!;
    client.bookOffer = async () => {
      client.bookOffer = book;
      throw new QuoteFailure(409, 'service_address_required');
    };
    await screen.findByText('Dev');
    fireEvent.click(card(/^Dev/));
    fireEvent.click(screen.getByRole('button', { name: 'Book Dev' }));
    fireEvent.click(payDev()!);
    expect(await within(sheet()).findByRole('form', { name: 'Where’s the job?' })).toBeInTheDocument();
    expect(within(sheet()).getByRole('alert')).toHaveTextContent(
      'We need the full address of the job before you pay. Please add it to carry on.',
    );
    expect(sheet()).not.toHaveTextContent('We could not book that handyman just now');

    // This page was read without the address need, so it holds no postcode to fill in.
    fillAddress('NG1 1AA');
    await waitFor(() => expect(payDev()).not.toBeNull());
    expect(within(sheet()).queryByRole('alert')).toBeNull();
    expect(api.addresses).toHaveLength(1);
    fireEvent.click(payDev()!);
    await waitFor(() => expect(paid).toEqual(['https://pay.example.invalid/offer']));
  });
});

describe('fast-track', () => {
  const fast = (offers: unknown[] = []) =>
    picksView({
      offers,
      instant: {
        totalPence: 22_000,
        depositPence: 6_600,
        fastTrack: { premiumPence: 2_000 },
        checkFirst: false,
        days: [],
        priority: null,
      },
    });

  it('names the instant card Handy’s fixed price with the fast-track price, its promises kept, and the divider says waiting saves', async () => {
    show(fast([DEV]));
    const instant = await screen.findByRole('button', { name: INSTANT });
    expect(instant).toHaveTextContent('£220');
    expect(instant).toHaveTextContent('Vetted local handymen');
    // The fixture's first day on offer is past a week today: the card names it, not seven days.
    expect(instant).toHaveTextContent('Book now, earliest start Wed 14 Oct');
    expect(instant).toHaveTextContent('Won’t change on the day');
    expect(instant).toHaveTextContent('Handyman confirmed within 2 hours');
    // The premium is in the price, never shown as its own figure on the card.
    expect(instant).not.toHaveTextContent('£20');
    expect(screen.getByRole('list', { name: 'Prices from the Handy team' })).toBeInTheDocument();
  });

  it('says in Why this price? that it includes fast-track booking', async () => {
    show(fast());
    fireEvent.click(await screen.findByRole('button', { name: 'Why this price?' }));
    expect(
      screen.getByText('Includes fast-track booking: book now, no waiting for quotes'),
    ).toBeInTheDocument();
  });

  it('reads as today on a job not sold fast-track', async () => {
    show(picksView({ offers: [DEV] }));
    await screen.findByRole('button', { name: INSTANT });
    expect(screen.getByRole('list', { name: 'Prices from the Handy team' })).toBeInTheDocument();
    expect(screen.queryByText(/Fast-track/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Why this price?' }));
    expect(screen.queryByText(/fast-track booking/)).not.toBeInTheDocument();
  });
});

describe('a quote a person approved', () => {
  it('is the ordinary quote page: no picks layout, the day strip and Book as before', async () => {
    show({ ...picksView({ offers: [DEV] }), held: true });
    await screen.findByRole('heading', { name: 'Hi Priya,' });
    await waitFor(() => expect(screen.getByRole('button', { name: /^Book/ })).toBeInTheDocument());
    expect(screen.queryByText('How would you like it done?')).not.toBeInTheDocument();
    expect(screen.queryByText(/first available handyman/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Handy’s guide for this job/)).not.toBeInTheDocument();
  });
});

describe('who the page is from', () => {
  const header = () => document.querySelector('header')!;
  // The founder's choice of 30 Nov 2026: the instant page wears the business's own header.
  it('is the business while the instant price is selected, and the picked handyman after', async () => {
    show(picksView({ offers: [DEV] }));
    await screen.findByText('Dev');
    expect(header()).toHaveTextContent('Handy Services');
    expect(header()).not.toHaveTextContent('Dev');
    expect(document.body).not.toHaveTextContent(/Checked by/i);
    fireEvent.click(card(/^Dev/));
    expect(header()).toHaveTextContent('Dev');
    expect(screen.getByText(/Checked by/i)).toBeInTheDocument();
    fireEvent.click(card(INSTANT));
    expect(header()).not.toHaveTextContent('Dev');
    expect(header()).toHaveTextContent('Handy Services');
  });
});

describe('Handy’s price is booked only on days the booking accepts', () => {
  /** The days outlined on the instant price's sheet, as the date numbers drawn. */
  const outlined = (window: HTMLElement) =>
    within(window)
      .getAllByRole('listitem')
      .filter((day) => day.dataset.in === 'true')
      .map((day) => day.textContent);
  /** The days a booking request carries: the day, or the nearby days. */
  const carried = (request: Record<string, unknown>) =>
    (request.days as string[] | undefined) ?? [request.day as string];
  /** The quote with no date tiers, offering these days alone, as the API's diary gave them. */
  const offering = (days: string[]) => {
    const page = expressView();
    return expressView({
      quote: { ...page.quote!, dateTiers: [] },
      dates: days.map((day) => ({ day, slots: ['am', 'pm'] })),
    });
  };

  it('promises seven days when its day is inside them, and books that day', async () => {
    const { client, paid } = show(picksView(), offering(['2026-10-08', '2026-10-09', '2026-10-20']));
    await screen.findByRole('button', { name: INSTANT });
    await waitFor(() => expect(screen.getByRole('button', { name: /^Book/ })).toBeEnabled());
    expect(card(INSTANT)).toHaveTextContent('Book and done within 7 days');
    expect(screen.getByText('Within 7 days')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Book/ }));
    const review = await screen.findByRole('dialog', { name: 'Review and pay' });
    const window = within(review).getByRole('region', { name: 'Done within 7 days' });
    expect(outlined(window)).toEqual(['8']);
    const visit = within(review).getByRole('region', { name: 'Your visit' });
    expect(visit).toHaveTextContent('Thu 8 Oct');
    expect(within(visit).queryByRole('button', { name: 'Change' })).not.toBeInTheDocument();
    fireEvent.click(within(review).getByRole('button', { name: /^Pay £\d+(\.\d\d)? by card$/ }));
    await waitFor(() => expect(paid).toEqual(['https://pay.example.invalid/instant']));
    expect(client.fake.instantBookings).toEqual([
      expect.objectContaining({ paymentOption: 'deposit_then_balance', day: '2026-10-08' }),
    ]);
  });

  it('names its first day, never seven days, when the days on offer are later, and books those days', async () => {
    // The quote's own tiers: Flex's nearest day, the 14th, is the one chosen, past a week today.
    const { client, paid } = show(picksView());
    await screen.findByRole('button', { name: INSTANT });
    await waitFor(() => expect(screen.getByRole('button', { name: /^Book/ })).toBeEnabled());
    expect(card(INSTANT)).toHaveTextContent('Book now, earliest start Wed 14 Oct');
    expect(card(INSTANT)).not.toHaveTextContent('within 7 days');
    expect(screen.getByText('From Wed 14')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Book/ }));
    const review = await screen.findByRole('dialog', { name: 'Review and pay' });
    expect(within(review).queryByRole('region', { name: 'Done within 7 days' })).toBeNull();
    const window = within(review).getByRole('region', { name: 'Earliest start Wed 14 Oct' });
    fireEvent.click(within(review).getByRole('button', { name: /^Pay £\d+(\.\d\d)? by card$/ }));
    await waitFor(() => expect(paid).toEqual(['https://pay.example.invalid/instant']));
    // The days outlined are the days the booking carries: the same set.
    const booked = client.fake.instantBookings[0]!;
    expect(outlined(window)).toEqual(carried(booked).map((day) => String(Number(day.slice(8)))));
    expect(carried(booked)).toEqual(['2026-10-14']);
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
    const { client, paid } = show(picksView(), withoutDays('flex'));
    await screen.findByRole('button', { name: INSTANT });
    await waitFor(() => expect(screen.getByRole('button', { name: /^Book/ })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /^Book/ }));
    const review = await screen.findByRole('dialog', { name: 'Review and pay' });
    fireEvent.click(within(review).getByRole('button', { name: /^Pay £\d+(\.\d\d)? by card$/ }));
    await waitFor(() => expect(paid).toEqual(['https://pay.example.invalid/instant']));
    expect(client.fake.instantBookings).toEqual([
      { paymentOption: 'deposit_then_balance', tier: 'pick_a_day', day: '2026-10-12', slot: 'am' },
    ]);
  });

  it('with no day on offer, promises nothing, sends nothing, and offers a message instead', async () => {
    const { client } = show(picksView(), offering([]));
    await screen.findByRole('button', { name: INSTANT });
    await waitFor(() => expect(card(INSTANT)).toHaveTextContent('No dates online yet'));
    expect(document.body).not.toHaveTextContent(/within 7 days/i);
    expect(screen.queryByRole('button', { name: /^(Book|Pick a day)/ })).toBeNull();
    const bar = screen.getByRole('region', { name: 'Book and pay' });
    expect(within(bar).getByText('No dates yet')).toBeInTheDocument();
    expect(within(bar).getByRole('link', { name: 'Message us' })).toHaveAttribute(
      'href',
      expect.stringMatching(/^https:\/\/wa\.me\//),
    );
    expect(screen.getByRole('link', { name: 'Message us on WhatsApp' })).toBeInTheDocument();
    expect(client.fake.instantBookings).toEqual([]);
  });
});

// The founder's ruling: Priority is a faster Handy's price, done within 48 hours with no day
// picked, offered only while the API offers it.
describe('Priority on Handy’s price', () => {
  const PRIORITY = { totalPence: 23_700, depositPence: 7_100, premiumPence: 3_800, through: '2026-10-07' };
  const instant = (priority: typeof PRIORITY | null) => ({
    totalPence: 18_000,
    depositPence: 5_400,
    fastTrack: null,
    checkFirst: false,
    days: [],
    priority,
  });
  const offered = (over: Record<string, unknown> = {}) => picksView({ instant: instant(PRIORITY), ...over });
  const promises = () => screen.getByRole('radiogroup', { name: 'Handy’s fixed price: how soon' });
  const promise = (name: RegExp) => within(promises()).getByRole('radio', { name });
  const bar = () => screen.getByRole('region', { name: 'Book and pay' });
  const total = () => within(section()).getByTestId('quote-total');
  const shown = async () => {
    await screen.findByRole('radiogroup', { name: 'Handy’s fixed price: how soon' });
    await waitFor(() => expect(screen.getByRole('button', { name: /^Book/ })).toBeEnabled());
  };

  it('puts both promises on the card with a price each, and the bar follows the one chosen', async () => {
    show(offered());
    await shown();
    const standard = total().textContent!;
    expect(standard).not.toBe('£237');
    expect(promise(/^From Wed 14/)).toHaveAttribute('aria-checked', 'true');
    expect(promise(/^From Wed 14/)).toHaveTextContent(standard);
    expect(promise(/^Priority · within 48 hours/)).toHaveTextContent('£237');
    expect(promise(/^Priority/)).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(promise(/^Priority/));
    await waitFor(() => expect(total()).toHaveTextContent('£237'));
    expect(promise(/^Priority/)).toHaveAttribute('aria-checked', 'true');
    expect(promise(/^From Wed 14/)).toHaveTextContent(standard);
    expect(bar()).toHaveTextContent('£71 deposit today');
    expect(bar()).toHaveTextContent('Within 48 hours');
    expect(card(INSTANT)).toHaveAccessibleName('Handy’s fixed price, priority within 48 hours');

    fireEvent.click(promise(/^From Wed 14/));
    await waitFor(() => expect(total()).toHaveTextContent(standard));
    expect(bar()).toHaveTextContent('From Wed 14');
  });

  it('asks for the early start on Review and pay, waits for it, then books with no day', async () => {
    const { client, paid } = show(offered());
    await shown();
    fireEvent.click(promise(/^Priority/));
    await waitFor(() => expect(total()).toHaveTextContent('£237'));
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(within(bar()).getByRole('button', { name: /^Book/ }));
    const review = await screen.findByRole('dialog', { name: 'Review and pay' });
    expect(within(review).getByRole('region', { name: 'Done within 48 hours' })).toHaveTextContent(
      'by Wed 7 Oct',
    );
    expect(within(review).getByRole('region', { name: 'Your visit' })).toHaveTextContent('48h');
    const pay = () => within(review).getByRole('button', { name: 'Pay £71 by card' });
    const tick = within(review).getByRole('checkbox', { name: EARLY_START_REQUEST.wording });
    expect(tick).not.toBeChecked();
    expect(pay()).toBeDisabled();
    fireEvent.click(tick);
    fireEvent.click(pay());
    await waitFor(() => expect(paid).toEqual(['https://pay.example.invalid/instant']));
    expect(client.fake.instantBookings).toEqual([
      { paymentOption: 'deposit_then_balance', tier: 'priority', startWithinCancellationPeriod: true },
    ]);
  });

  it('names no Priority where the API offers none, though the quote has its tier', async () => {
    const page = expressView();
    // A job led by timing words its soonest and its Priority at the top of the price.
    show(
      picksView({ instant: instant(null) }),
      expressView({
        quote: { ...page.quote!, presentation: { ...page.quote!.presentation, leadWith: 'timing' } },
      }),
    );
    await screen.findByRole('button', { name: INSTANT });
    await waitFor(() => expect(screen.getByRole('button', { name: /^Book/ })).toBeEnabled());
    expect(screen.queryByRole('radiogroup', { name: /how soon/ })).toBeNull();
    expect(screen.getByText('When Alex can come')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/Priority/);
  });

  it('offers no Priority it cannot price: the quote was read before a day opened inside 48 hours', async () => {
    // The offers are read every few seconds and the quote only now and then. Offered then, Priority
    // would be booked at its price while the bar and Review and pay read Pick a Day's.
    const page = expressView();
    show(
      offered(),
      expressView({
        quote: {
          ...page.quote!,
          dateTiers: page.quote!.dateTiers.filter((tier) => tier.tier !== 'priority'),
        },
      }),
    );
    await screen.findByRole('button', { name: INSTANT });
    await waitFor(() => expect(screen.getByRole('button', { name: /^Book/ })).toBeEnabled());
    expect(screen.queryByRole('radiogroup', { name: /how soon/ })).toBeNull();
  });

  it('offers no day under Priority: the grown bar has no Priority row', async () => {
    // Only Priority's day is open, so the card has the one promise and the bar can still grow.
    const page = expressView();
    const { client } = show(
      offered(),
      expressView({
        quote: {
          ...page.quote!,
          dateTiers: page.quote!.dateTiers.map((tier) =>
            tier.tier === 'priority' ? tier : { ...tier, days: [] },
          ),
        },
      }),
    );
    await screen.findByRole('radiogroup', { name: 'Handy’s fixed price: how soon' });
    expect(within(promises()).getAllByRole('radio')).toHaveLength(1);
    fireEvent.click(await within(bar()).findByRole('button', { name: 'Change' }));
    expect(within(bar()).getByRole('heading', { name: 'When suits you?' })).toBeInTheDocument();
    expect(within(bar()).queryByRole('button', { name: /Priority/ })).toBeNull();
    expect(client.fake.instantBookings).toEqual([]);
  });

  it('goes back to the standard price when the jobs she keeps have no place left inside 48 hours', async () => {
    const { client } = show(offered());
    client.fake.kept = picksView({ instant: instant(null) });
    await shown();
    fireEvent.click(promise(/^Priority/));
    await waitFor(() => expect(bar()).toHaveTextContent('Within 48 hours'));
    fireEvent.click(screen.getAllByRole('button', { name: /save it for another visit/i }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole('radiogroup', { name: /how soon/ })).toBeNull());
    await waitFor(() => expect(bar()).toHaveTextContent('From Wed 14'));
  });
});

describe('once Handy’s price is paid, the booked page words its promise from the day booked', () => {
  // The quote page promised "earliest start Wed 14 Oct" for this booking: once she has paid, the
  // booked page must not promise seven days for the same day.
  const paidFor = (day: string) =>
    show(
      picksView({
        instant: null,
        handymenLooking: 0,
        booked: { kind: 'instant', day, slot: 'am', handyman: null, priority: false },
      }),
      expressView({
        state: 'accepted',
        booking: { days: [], slot: null, paidPence: 6_000, balancePence: 14_000, invoiceUrl: null },
      }),
    );

  it('says within 48 hours for a Priority booking', async () => {
    show(
      picksView({
        instant: null,
        handymenLooking: 0,
        booked: { kind: 'instant', day: '2026-10-07', slot: 'am', handyman: null, priority: true },
      }),
      expressView({
        state: 'accepted',
        booking: { days: [], slot: null, paidPence: 7_100, balancePence: 16_600, invoiceUrl: null },
      }),
    );
    const booked = await screen.findByRole('region', { name: /^You’re booked/ });
    expect(booked).toHaveTextContent('Done within 48 hours');
    expect(booked).not.toHaveTextContent('within 7 days');
  });

  it('names its earliest start, never seven days, when the day booked is past a week today', async () => {
    paidFor('2026-10-14');
    const booked = await screen.findByRole('region', { name: 'You’re booked, Priya' });
    expect(within(booked).getAllByText('Earliest start Wed 14 Oct')).toHaveLength(2);
    expect(booked).not.toHaveTextContent(/within 7 days/i);
  });

  it('promises seven days when the day booked is inside them', async () => {
    paidFor('2026-10-08');
    const booked = await screen.findByRole('region', { name: 'You’re booked, Priya' });
    expect(within(booked).getAllByText('Done within 7 days')).toHaveLength(2);
    expect(booked).not.toHaveTextContent('Earliest start');
  });
});

describe('the lines she keeps', () => {
  const cross = async () => {
    fireEvent.click((await screen.findAllByRole('button', { name: /another visit/i })).at(-1)!);
  };
  it('sends the crossed lines with a named handyman’s booking', async () => {
    const { client } = show(picksView({ offers: [DEV] }));
    await screen.findByText('Dev');
    fireEvent.click(card(/^Dev/));
    await cross();
    fireEvent.click(screen.getByRole('button', { name: 'Book Dev' }));
    fireEvent.click(screen.getByRole('button', { name: /^Pay £\d+ deposit · book Dev/ }));
    await waitFor(() => expect(client.fake.offerBookings).toHaveLength(1));
    expect(client.fake.offerBookings[0]).toMatchObject({ declined: [expect.any(String)] });
  });

  it('shows each handyman’s price for the kept jobs, and greys one who cannot be booked for them', async () => {
    const { client } = show(picksView({ offers: [DEV, JOEL] }));
    client.fake.kept = picksView({
      offers: [
        { ...DEV, totalPence: 8_900, depositPence: 3_000, bookable: false },
        { ...JOEL, totalPence: 11_000, depositPence: 3_500, bookable: true },
      ],
    });
    await screen.findByText('Dev');
    fireEvent.click(card(/^Dev/));
    await cross();
    const dev = await screen.findByRole('button', { name: /^Dev.*price is for all your jobs/ });
    expect(dev).toHaveAttribute('aria-disabled', 'true');
    // She had picked Dev: with him off, the page is back on the instant price.
    await waitFor(() => expect(card(INSTANT)).toHaveAttribute('aria-pressed', 'true'));
    fireEvent.click(dev);
    expect(card(INSTANT)).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(card(/^Joel/));
    expect(within(section()).getByTestId('quote-total')).toHaveTextContent('£110');
  });

  it('sends them, and her day or tier, with Handy’s price', async () => {
    const { client } = show(picksView());
    await screen.findByRole('button', { name: INSTANT });
    await cross();
    await waitFor(() => expect(screen.getByRole('button', { name: /^Book/ })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /^Book/ }));
    const review = await screen.findByRole('dialog', { name: 'Review and pay' });
    fireEvent.click(within(review).getByRole('button', { name: /^Pay £\d+(\.\d\d)? by card$/ }));
    await waitFor(() => expect(client.fake.instantBookings).toHaveLength(1));
    const sent = client.fake.instantBookings[0]!;
    expect(sent).toMatchObject({ declined: [expect.any(String)] });
    expect(sent.tier !== undefined || (sent.day !== undefined && sent.slot !== undefined)).toBe(true);
  });
});

describe('an unsure scope', () => {
  it('still sells Handy’s price, bookable now, confirmed after a photo check', async () => {
    show(
      picksView({
        instant: {
          totalPence: 22_000,
          depositPence: 6_600,
          fastTrack: null,
          checkFirst: true,
          days: [],
          priority: null,
        },
        guide: { lowPence: 18_000, highPence: 22_000 },
      }),
    );
    const instant = await screen.findByRole('button', { name: /^Handy’s price, / });
    expect(instant).toHaveTextContent('£220');
    expect(instant).toHaveTextContent('Price confirmed after a photo check');
    expect(instant).toHaveTextContent('Fixed price once confirmed');
    expect(instant).not.toHaveTextContent('Won’t change on the day');
    // The deposit follows it once the quote is priced; no dangling dot before then.
    const card = screen.getByRole('region', { name: 'Your price' });
    expect(card).toHaveTextContent('Fixed once checked');
    expect(card).not.toHaveTextContent('Fixed once checked ·');
    await waitFor(() => expect(screen.getByRole('button', { name: /^Book/ })).toBeEnabled());
  });
});

describe('no instant price', () => {
  it('opens on Handy’s guide, shows the handymen pricing, and offers nothing to book now', async () => {
    show(picksView({ mode: 'guide' }));
    await screen.findByRole('status', { name: 'Handymen are pricing your job' });
    expect(screen.getByText('Looking at your photos and video')).toBeInTheDocument();
    expect(screen.getByTestId('quote-guide')).toHaveTextContent('£180 to £220');
    expect(screen.getByText('Handy’s guide for this job')).toBeInTheDocument();
    expect(screen.queryByText(/first available/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Book/ })).not.toBeInTheDocument();
    expect(screen.getAllByText('Fix the dripping kitchen tap').length).toBeGreaterThan(0);
    // One page: Handy's guide, not a price to book.
    expect(screen.getByRole('note', { name: 'Handy’s guide' })).toHaveTextContent('£180 to £220');
  });

  it('keeps the handymen pricing once the window closed with none, and promises no time', async () => {
    show(picksView({ mode: 'guide', pricesComing: true, offersCloseAt: '2026-10-06T09:15:00.000Z' }));
    await screen.findByRole('status', { name: 'Handymen are pricing your job' });
    expect(screen.getByText(REVIEW_NOTE)).toBeInTheDocument();
    expect(screen.queryByText(/on their way|leave it open/)).not.toBeInTheDocument();
    expect(within(picksSection()).queryByRole('timer')).not.toBeInTheDocument();
  });

  it('fills in the cards, and a pick turns the guide into his price and a Book button', async () => {
    show(picksView({ mode: 'guide', offers: [JOEL, DEV] }));
    await screen.findByText('Dev');
    expect(screen.queryByText('Handymen are pricing your job')).not.toBeInTheDocument();
    expect(cardNames()).toEqual(['Joel', 'Dev']);
    fireEvent.click(card(/^Joel/));
    expect(within(section()).getByTestId('quote-total')).toHaveTextContent('£210');
    expect(section()).toHaveTextContent('Handy’s guide for this job: £180 to £220');
    expect(screen.getByRole('button', { name: 'Book Joel' })).toBeInTheDocument();
  });
});

// The founder's choice of 30 Nov 2026: Handy's price is shown as the business's own, with its
// initial; AI is named only to a customer who asks.
describe('Handy’s own price shows no robot, no priced badge and no AI name', () => {
  /** The mark beside the name is the letter H: no picture, so no robot. */
  const expectLetterMark = (mark: Element) => {
    expect(mark.textContent).toBe('H');
    expect(mark.querySelector('img')).toBeNull();
  };
  /** The name's own element reads as the name alone, so no badge shares it. */
  const expectNamed = (scope: HTMLElement, name: string) =>
    expect(within(scope).getByText(name).textContent).toBe(name);
  const expectNoAiName = () => expect(document.body).not.toHaveTextContent(/Handy AI/);
  const unsure = {
    totalPence: 22_000,
    depositPence: 6_600,
    fastTrack: null,
    checkFirst: true,
    days: [],
    priority: null,
  };

  it.each([
    ['a sure scope', picksView(), 'Handy’s fixed price'],
    ['an unsure scope', picksView({ instant: unsure }), 'Handy’s price'],
  ])('names the price card and the Review and pay sheet for %s', async (_, view, name) => {
    show(view);
    const button = await screen.findByRole('button', { name: new RegExp(`^${name}, `) });
    expectNamed(button, name);
    expect(button).toHaveTextContent('Vetted local handymen');
    expectLetterMark(button.querySelector('.pk-face')!);
    const header = document.querySelector('header')!;
    expect(header).toHaveTextContent('Handy Services');
    expect(header.querySelector('img')).toBeNull();
    expectNoAiName();
    await waitFor(() => expect(screen.getByRole('button', { name: /^Book/ })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /^Book/ }));
    const review = await screen.findByRole('dialog', { name: 'Review and pay' });
    const profile = within(review).getByRole('region', { name: `Booking ${name}` });
    expectNamed(profile, name);
    expect(profile).toHaveTextContent('Vetted local handymen');
    expectLetterMark(profile.firstElementChild!);
    expectNoAiName();
  });

  it('names the guide card Handy’s guide, with the range handymen price within', async () => {
    show(picksView({ mode: 'guide' }));
    const guide = await screen.findByRole('note', { name: 'Handy’s guide' });
    expectNamed(guide, 'Handy’s guide');
    expect(guide).toHaveTextContent('£180 to £220. Our handymen price within it.');
    expectLetterMark(guide.querySelector('.pk-face')!);
    expectNoAiName();
  });

  it.each([
    ['a sure price', undefined, 'Handy’s fixed price'],
    ['a price still to be checked', 2_000, 'Handy’s price'],
  ])('names the booked page for %s', async (_, fixedPriceCoverPence, name) => {
    const { quote } = expressView();
    show(
      picksView({
        instant: null,
        handymenLooking: 0,
        booked: { kind: 'instant', day: '2026-10-08', slot: 'am', handyman: null, priority: false },
      }),
      expressView({
        state: 'accepted',
        quote: { ...quote!, fixedPriceCoverPence },
        booking: { days: [], slot: null, paidPence: 6_000, balancePence: 14_000, invoiceUrl: null },
      }),
    );
    const booked = await screen.findByRole('region', { name: 'You’re booked, Priya' });
    expectNamed(booked, name);
    expectLetterMark(within(booked).getByText(name).closest('.ex-booked-who')!.firstElementChild!);
    expectNoAiName();
  });

  it('loads with a blank header and a row named Handy’s fixed price', () => {
    render(<ExpressSkeleton />);
    const header = document.querySelector('header')!;
    expect(header.textContent).toBe('');
    expect(header.querySelector('img')).toBeNull();
    expectNamed(document.body, 'Handy’s fixed price');
    expectLetterMark(screen.getByText('Handy’s fixed price').closest('.ex-skel-ai')!.firstElementChild!);
    expectNoAiName();
  });
});

// Intent: the report of 2 Dec 2026 that on page load the hero flashed the job's description for a
// split second. The quote arrived before the handymen's prices, and the page drew itself as one
// without them until they did.
describe('while the handymen’s prices are still being read', () => {
  it('keeps the skeleton, so the hero never shows the job’s description before Handy’s price', async () => {
    let answer!: () => void;
    const picksAnswered = new Promise<void>((resolve) => (answer = resolve));
    const { quote } = expressView();
    const description = 'We will fix the dripping kitchen tap and put up three shelves.';
    show(picksView(), expressView({ quote: { ...quote!, explanation: description } }), {
      quoteFirst: true,
      picksAnswered,
    });
    expect(document.querySelector('.ex-skeleton')).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByText(description)).not.toBeInTheDocument();
    answer();
    await screen.findByRole('button', { name: INSTANT });
    expect(document.querySelector('.ex-skeleton')).toBeNull();
    expect(screen.queryByRole('region', { name: 'What we will do' })).not.toBeInTheDocument();
  });
});

// The founder's answer of 30 Nov 2026: the page says the price is worked out automatically, without
// the word AI.
describe('Why this price? says how the price is worked out', () => {
  it('ends by saying our systems work it out automatically, and does not say AI', async () => {
    show(picksView());
    fireEvent.click(await screen.findByRole('button', { name: 'Why this price?' }));
    const how = screen.getByRole('region', { name: 'How your price is worked out' });
    expect(how.querySelector('p')!.textContent).toBe(
      'Our systems work out your price automatically from the work itself: the kind of job and the time and materials it needs.',
    );
    expect(how).not.toHaveTextContent(/\bAI\b/);
    expect(how.nextElementSibling).toBeNull();
  });
});
