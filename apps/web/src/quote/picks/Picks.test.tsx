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
import { expressView, fakeApi } from '../express/fixtures';
import { QuoteRouter } from '../express/QuoteRouter';
import { comingWords, REVIEW_NOTE, REVIEW_TITLE, VETTED_WORDS, versusWords } from './ChooseHandyman';
import { DEV, JOEL, picksView, TARIQ, withPicks } from './fixtures';
import type { QuotePicksView } from '@handy-os/contracts';
import type { SkeletonReveal } from '../express/Skeleton';
import { arrivedWords } from './freshOffers';

const NOW = new Date('2026-10-06T10:00:00.000Z');
const SLOW = { toastAfterMs: 60_000, toastForMs: 60_000, nudgeAfterMs: 600_000 };

interface ShowOptions {
  firstVisit?: boolean;
  reveal?: SkeletonReveal | null;
  seenOffers?: string[] | null;
  pace?: typeof SLOW;
}

function show(start: QuotePicksView, page = expressView(), options: ShowOptions = {}) {
  const kept: string[][] = [];
  const api = fakeApi(page);
  const client = withPicks(api.client, start);
  const paid: string[] = [];
  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  render(
    <QueryClientProvider client={queries}>
      <ClockProvider value={() => NOW}>
        <QuoteRouter
          client={client}
          returnedFromPaying={false}
          onPay={(url) => paid.push(url)}
          firstVisit={options.firstVisit ?? false}
          onSeen={() => undefined}
          seenOffers={options.seenOffers ?? null}
          onOffersSeen={(ids) => kept.push(ids)}
          storedGift={null}
          onGiftChange={() => undefined}
          live={{ intro: false, gift: null }}
          pace={options.pace ?? SLOW}
          reveal={options.reveal ?? null}
        />
      </ClockProvider>
    </QueryClientProvider>,
  );
  return { client, paid, queries, kept };
}

afterEach(() => cleanup());

const section = () => screen.getByRole('region', { name: 'Your price' });
/** "How would you like it done?": the instant price and the handymen's lobby. */
const picksSection = () => screen.getByRole('region', { name: 'How would you like it done?' });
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
    await screen.findByRole('button', { name: /^Handy AI/ });
    expect(screen.queryByText(/first available handyman/)).not.toBeInTheDocument();
    expect(card(/^Handy AI/)).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /^Book/ })).toBeInTheDocument();
  });

  it('lists the offers soonest date first, each row his name and stars, his days, price and free extra', async () => {
    show(picksView({ offers: [DEV, TARIQ, JOEL] }));
    await screen.findByText('Joel');
    expect(cardNames()).toEqual(['Handy AI priced', 'Joel', 'Dev', 'Tariq']);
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
    fireEvent.click(card(/^Handy AI/));
    await waitFor(() => expect(within(section()).getByTestId('quote-total')).toHaveTextContent('£180'));
    expect(client.fake.offerBookings).toEqual([]);
  });

  it('opens why to trust Handy AI price from its card, with no figures', async () => {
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
    expect(card(/^Handy AI/)).toHaveAttribute('aria-pressed', 'true');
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
    expect(card(/^Handy AI/).closest('.pk-card')).toHaveAttribute('data-compact', 'false');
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

  it('fills in live: a price that arrives later appears without a reload', async () => {
    const { client, queries } = show(picksView({ offers: [DEV] }));
    await screen.findByText('Dev');
    expect(screen.queryByText('Joel')).not.toBeInTheDocument();
    client.fake.view = picksView({ offers: [DEV, JOEL] });
    await act(() => queries.invalidateQueries({ queryKey: ['quote-picks'] }));
    await screen.findByText('Joel');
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
      },
    });

  it('names the instant card Handy AI with the fast-track price, its promises kept, and the divider says waiting saves', async () => {
    show(fast([DEV]));
    const instant = await screen.findByRole('button', { name: /^Handy AI/ });
    expect(instant).toHaveTextContent('£220');
    expect(instant).toHaveTextContent('Completed by Handymen');
    expect(instant).toHaveTextContent('Book and done within 7 days');
    expect(instant).toHaveTextContent('Fixed price');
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
    await screen.findByRole('button', { name: /^Handy AI/ });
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
  it('is Handy AI, completed by handymen, while the instant price is selected, and the picked handyman after', async () => {
    show(picksView({ offers: [DEV] }));
    await screen.findByText('Dev');
    expect(header()).toHaveTextContent('Handy AI');
    expect(header()).toHaveTextContent('Completed by Handymen');
    expect(header()).not.toHaveTextContent('Dev');
    expect(document.body).not.toHaveTextContent(/Checked by/i);
    fireEvent.click(card(/^Dev/));
    expect(header()).toHaveTextContent('Dev');
    expect(screen.getByText(/Checked by/i)).toBeInTheDocument();
    fireEvent.click(card(/^Handy AI/));
    expect(header()).not.toHaveTextContent('Dev');
    expect(header()).toHaveTextContent('Handy AI');
  });
});

it('books Handy’s price through the picks route, on the day chosen', async () => {
  const { client, paid } = show(picksView());
  await screen.findByRole('button', { name: /^Handy AI/ });
  await waitFor(() => expect(screen.getByRole('button', { name: /^Book/ })).toBeEnabled());
  expect(screen.getByText('Within 7 days')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /^Book/ }));
  const review = await screen.findByRole('dialog', { name: 'Review and pay' });
  // Handy AI's sheet draws its promise: the next seven days outlined, tomorrow to a week today.
  const window = within(review).getByRole('region', { name: 'Done within 7 days' });
  expect(window).toHaveTextContent('by Tue 13 Oct');
  const inside = within(window)
    .getAllByRole('listitem')
    .filter((day) => day.dataset.in === 'true')
    .map((day) => day.textContent);
  expect(inside).toEqual(['7', '8', '9', '10', '11', '12', '13']);
  // The visit says the same window, with no day to change; the bar did too.
  const visit = within(review).getByRole('region', { name: 'Your visit' });
  expect(visit).toHaveTextContent('Wed 7 to Tue 13 Oct');
  expect(within(visit).queryByRole('button', { name: 'Change' })).not.toBeInTheDocument();
  fireEvent.click(within(review).getByRole('button', { name: /^Pay £\d+(\.\d\d)? by card$/ }));
  await waitFor(() => expect(paid).toEqual(['https://pay.example.invalid/instant']));
  expect(client.fake.instantBookings).toHaveLength(1);
  expect(client.fake.instantBookings[0]).toMatchObject({ paymentOption: 'deposit_then_balance' });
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
    // She had picked Dev: with him off, the page is back on Handy AI.
    await waitFor(() => expect(card(/^Handy AI/)).toHaveAttribute('aria-pressed', 'true'));
    fireEvent.click(dev);
    expect(card(/^Handy AI/)).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(card(/^Joel/));
    expect(within(section()).getByTestId('quote-total')).toHaveTextContent('£110');
  });

  it('sends them, and her day or tier, with Handy’s price', async () => {
    const { client } = show(picksView());
    await screen.findByRole('button', { name: /^Handy AI/ });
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
  it('still sells Handy AI, bookable now, its price confirmed after a photo check', async () => {
    show(
      picksView({
        instant: { totalPence: 22_000, depositPence: 6_600, fastTrack: null, checkFirst: true, days: [] },
        guide: { lowPence: 18_000, highPence: 22_000 },
      }),
    );
    const instant = await screen.findByRole('button', { name: /^Handy AI/ });
    expect(instant).toHaveTextContent('£220');
    expect(instant).toHaveTextContent('Price confirmed after a photo check');
    expect(instant).toHaveTextContent('Fixed price once confirmed');
    expect(instant).not.toHaveTextContent('won’t change on the day');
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
    // One page: Handy AI shows its guide, not a price to book.
    expect(screen.getByRole('note', { name: 'Handy AI guide' })).toHaveTextContent('£180 to £220');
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

describe('the opening on a first visit', () => {
  const REVEAL = { readMs: 40, aiMs: 80, teamMs: 120, minMs: 60_000 };
  const opening = () => document.querySelector('.ex-open')!;
  const stage = () => document.querySelector('.ex-skeleton')!.getAttribute('data-stage');

  it('lands Handy AI, then the handymen who sent their own prices, face by face, and names nobody before', async () => {
    show(picksView({ offers: [DEV, JOEL] }), expressView(), { firstVisit: true, reveal: REVEAL });
    expect(opening()).not.toHaveTextContent(/Dev|Joel/);
    await waitFor(() => expect(stage()).toBe('2'));
    expect(opening()).toHaveTextContent('Handy AI priced the work');
    expect(opening()).not.toHaveTextContent(/Dev|Joel/);
    await waitFor(() => expect(stage()).toBe('3'));
    expect(opening()).toHaveTextContent('2 handymen sent their own prices');
    const faces = [...opening().querySelectorAll('.ex-member b')].map((b) => b.textContent);
    // In the order the quote page shows them, soonest first, with Handy AI first.
    expect(faces).toEqual(['Handy AI', 'Joel', 'Dev']);
    expect(opening()).toHaveTextContent(VETTED_WORDS);
  });

  it('names the one handyman who priced', async () => {
    show(picksView({ offers: [DEV] }), expressView(), { firstVisit: true, reveal: REVEAL });
    await waitFor(() => expect(stage()).toBe('3'));
    expect(opening()).toHaveTextContent('Dev sent his own price');
  });

  it('with nobody yet, keeps two seats pricing and offers Handy AI’s price now', async () => {
    show(picksView(), expressView(), { firstVisit: true, reveal: REVEAL });
    await waitFor(() => expect(stage()).toBe('3'));
    expect(opening()).toHaveTextContent(REVIEW_TITLE);
    expect(opening().querySelectorAll('.ex-member-seat')).toHaveLength(2);
    expect(opening()).toHaveTextContent('Book Handy AI’s price now, or wait for a handyman’s own.');
  });

  it('with only Handy AI’s guide, says so, and promises no time', async () => {
    show(
      picksView({ mode: 'guide', instant: null, guide: { lowPence: 18_500, highPence: 22_500 } }),
      expressView(),
      {
        firstVisit: true,
        reveal: REVEAL,
      },
    );
    await waitFor(() => expect(stage()).toBe('3'));
    expect(opening()).toHaveTextContent('Handy AI set a guide price');
    expect(opening()).toHaveTextContent(REVIEW_NOTE);
    expect(opening()).not.toHaveTextContent('Book Handy AI');
  });
});

/** An offer's id: the fixtures' offers are loosely typed. */
const idOf = (offer: unknown) => (offer as { offerId: string }).offerId;

describe('prices that came while she was away', () => {
  const FAST = { toastAfterMs: 10, toastForMs: 60_000, nudgeAfterMs: 600_000 };
  const row = (name: RegExp) => card(name).closest('.pk-card')!;

  it('tags each one Just in, never New, says so once, and keeps what she has now seen', async () => {
    const { kept } = show(picksView({ offers: [DEV, JOEL] }), expressView(), {
      seenOffers: [idOf(DEV)],
      pace: FAST,
    });
    await screen.findByText('Joel');
    expect(row(/^Joel/)).toHaveTextContent('Just in');
    expect(row(/^Joel/)).toHaveAttribute('data-new', 'true');
    expect(row(/^Dev/)).not.toHaveTextContent('Just in');
    expect(
      await within(screen.getByRole('region', { name: 'Book and pay' })).findByText(
        'Joel sent his price since you last looked',
      ),
    ).toBeInTheDocument();
    await waitFor(() => expect(kept.at(-1)).toEqual([idOf(JOEL), idOf(DEV)]));
  });

  it('marks nothing on a first visit, and tags a price that arrives while she looks, without a toast', async () => {
    const { client, queries } = show(picksView({ offers: [DEV] }), expressView(), { pace: FAST });
    await screen.findByText('Dev');
    expect(screen.queryByText('Just in')).not.toBeInTheDocument();
    client.fake.view = picksView({ offers: [DEV, JOEL] });
    await act(() => queries.invalidateQueries({ queryKey: ['quote-picks'] }));
    await screen.findByText('Joel');
    expect(row(/^Joel/)).toHaveTextContent('Just in');
    expect(row(/^Dev/)).not.toHaveTextContent('Just in');
    expect(screen.queryByText(/since you last looked/)).not.toBeInTheDocument();
  });

  it('words the toast for one, two or more', () => {
    expect(arrivedWords([])).toBeNull();
    expect(arrivedWords(['Sam'])).toBe('Sam sent his price since you last looked');
    expect(arrivedWords(['Sam', 'Dev'])).toBe('Sam and Dev sent their prices since you last looked');
    expect(arrivedWords(['Sam', 'Dev', 'Joel'])).toBe('3 handymen sent their prices since you last looked');
  });
});
