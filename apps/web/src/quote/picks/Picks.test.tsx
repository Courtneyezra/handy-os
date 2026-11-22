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
import { fakeApi } from '../express/fixtures';
import { QuoteRouter } from '../express/QuoteRouter';
import { comingWords, labelsFor, versusWords } from './ChooseHandyman';
import { DEV, JOEL, picksView, TARIQ, withPicks } from './fixtures';
import type { QuotePicksView } from '@handy-os/contracts';

const NOW = new Date('2026-10-06T10:00:00.000Z');
const SLOW = { toastAfterMs: 60_000, toastForMs: 60_000, nudgeAfterMs: 600_000 };

function show(start: QuotePicksView) {
  const api = fakeApi();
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
  return { client, paid, queries };
}

afterEach(() => cleanup());

const section = () => screen.getByRole('region', { name: 'Your price' });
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
    await screen.findByRole('button', { name: /^Instant price/ });
    expect(screen.queryByText(/first available handyman/)).not.toBeInTheDocument();
    expect(card(/^Instant price/)).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /^Book/ })).toBeInTheDocument();
  });

  it('lists the offers soonest date first, each with price, date, one trust signal and free extra', async () => {
    show(picksView({ offers: [DEV, TARIQ, JOEL] }));
    await screen.findByText('Joel');
    expect(cardNames()).toEqual(['Instant price', 'Joel', 'Dev', 'Tariq']);
    const dev = card(/^Dev/);
    expect(dev).toHaveTextContent('★ 4.9 · 212 jobs');
    expect(dev).not.toHaveTextContent('mi');
    expect(dev).toHaveTextContent('£189');
    expect(dev).toHaveTextContent('Wed 14 Oct');
    expect(dev).toHaveTextContent('+ Free: Reseal round the shower tray');
    // No best-at label chips on the rows.
    for (const row of [dev, card(/^Tariq/)]) expect(row).not.toHaveTextContent(/Soonest|Cheapest|Top rated/);
  });

  it('shows a new handyman as New to Handy with no rating, and says once that every handyman is vetted', async () => {
    show(picksView({ offers: [JOEL, DEV] }));
    await screen.findByText('Joel');
    const joel = card(/^Joel/);
    expect(joel).toHaveTextContent('New to Handy');
    expect(joel).not.toHaveTextContent('★');
    expect(joel).not.toHaveTextContent(/ID-checked|guarantee/);
    expect(card(/^Dev/)).not.toHaveTextContent(/ID-checked|guarantee/);
    // Vetting is the page's cover line and the instant card's promise, not repeated in the panel.
    expect(screen.queryByText(/ID-checked, insured/)).not.toBeInTheDocument();
  });

  it('follows the selection: his price, deposit, diary, section and the bar’s Book Dev', async () => {
    const { client } = show(picksView({ offers: [DEV, JOEL] }));
    await screen.findByText('Dev');
    fireEvent.click(card(/^Dev/));
    expect(within(section()).getByTestId('quote-total')).toHaveTextContent('£189');
    expect(section()).toHaveTextContent('Dev’s price');
    expect(section()).toHaveTextContent('Just £57 to reserve today.');
    const bar = screen.getByRole('region', { name: 'Book and pay' });
    expect(bar).toHaveTextContent('£57 deposit today');
    expect(bar).toHaveTextContent('Wed 14 with Dev');
    expect(within(bar).getByRole('button', { name: 'Book Dev' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Dev does your job/ })).toBeInTheDocument();
    fireEvent.click(card(/^Instant price/));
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
    expect(card(/^Instant price/)).toHaveAttribute('aria-pressed', 'true');
  });

  it('holds one open panel with a loading line while handymen price the job, and no saving is promised', async () => {
    show(picksView());
    const panel = await screen.findByRole('list', { name: 'Prices from the Handy team' });
    const loading = within(panel).getByRole('status');
    expect(loading).toHaveTextContent('Up to 3 prices coming');
    expect(within(panel).getByRole('timer')).toHaveAccessibleName(/\d+ minutes \d+ seconds left/);
    expect(screen.queryByText(/save/i)).not.toBeInTheDocument();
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
    expect(within(panel).getByRole('button', { name: /^Dev/ })).toHaveTextContent(/£\d+ (less|more)/);
    expect(card(/^Dev/).closest('.pk-card')).toHaveAttribute('data-compact', 'true');
    expect(card(/^Instant price/).closest('.pk-card')).toHaveAttribute('data-compact', 'false');
    expect(within(panel).getByRole('status')).toHaveTextContent('1 more may come');
  });

  it('labels each card with what it is best at, one label a card', () => {
    const option = (
      id: string | null,
      day: string,
      pricePence: number,
      rating: number | null,
      fresh = false,
    ) => ({
      id,
      day,
      pricePence,
      rating,
      fresh,
    });
    const labels = labelsFor([
      option(null, '2026-10-08', 20_400, null),
      option('joel', '2026-10-13', 21_000, null, true),
      option('dev', '2026-10-14', 19_400, 4.9),
    ]);
    expect(Object.fromEntries(labels)).toEqual({ null: 'Soonest', joel: 'New to Handy', dev: 'Cheapest' });
    // The cheapest is also the soonest: the next best label goes to someone else.
    const both = labelsFor([
      option(null, '2026-10-08', 19_000, null),
      option('dev', '2026-10-14', 19_400, 4.9),
    ]);
    expect(Object.fromEntries(both)).toEqual({ null: 'Soonest', dev: 'Top rated' });
    expect(labelsFor([option(null, '2026-10-08', 19_000, null)]).size).toBe(0);
  });

  it('books the picked handyman on his day, and goes to pay', async () => {
    const { client, paid } = show(picksView({ offers: [DEV, TARIQ] }));
    await screen.findByText('Tariq');
    fireEvent.click(card(/^Tariq/));
    fireEvent.click(screen.getByRole('button', { name: 'Book Tariq' }));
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
      instant: { totalPence: 22_000, depositPence: 6_600, fastTrack: { premiumPence: 2_000 }, days: [] },
    });

  it('names the instant card the fast-track price, its promises kept, and the divider says waiting saves', async () => {
    show(fast([DEV]));
    const instant = await screen.findByRole('button', { name: /^Fast-track price/ });
    expect(instant).toHaveTextContent('£220');
    expect(instant).toHaveTextContent('Priced by Handy AI');
    expect(instant).toHaveTextContent('Book instantly');
    expect(instant).toHaveTextContent('Fixed price');
    expect(instant).toHaveTextContent('Vetted handyman');
    // The premium is in the price, never shown as its own figure on the card.
    expect(instant).not.toHaveTextContent('£20');
    expect(screen.getByRole('list', { name: 'Prices from the Handy team' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Instant price/ })).not.toBeInTheDocument();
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
    await screen.findByRole('button', { name: /^Instant price/ });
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
  it('is Handy Services while first available is selected, and the picked handyman after', async () => {
    show(picksView({ offers: [DEV] }));
    await screen.findByText('Dev');
    expect(header()).toHaveTextContent('Handy Services');
    expect(header()).not.toHaveTextContent('Dev');
    expect(document.body).not.toHaveTextContent(/Checked by/i);
    fireEvent.click(card(/^Dev/));
    expect(header()).toHaveTextContent('Dev');
    expect(screen.getByText(/Checked by/i)).toBeInTheDocument();
    fireEvent.click(card(/^Instant price/));
    expect(header()).not.toHaveTextContent('Dev');
  });
});

it('books Handy’s price through the picks route, on the day chosen', async () => {
  const { client, paid } = show(picksView());
  await screen.findByRole('button', { name: /^Instant price/ });
  await waitFor(() => expect(screen.getByRole('button', { name: /^Book/ })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: /^Book/ }));
  const review = await screen.findByRole('dialog', { name: 'Review and pay' });
  fireEvent.click(within(review).getByRole('button', { name: /^Pay £\d+(\.\d\d)? by card$/ }));
  await waitFor(() => expect(paid).toEqual(['https://pay.example.invalid/instant']));
  expect(client.fake.instantBookings).toHaveLength(1);
  expect(client.fake.instantBookings[0]).toMatchObject({ paymentOption: 'deposit_then_balance' });
});

describe('the lines she keeps', () => {
  const cross = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Edit jobs' }));
    fireEvent.click(screen.getAllByRole('button', { name: /another visit/i }).at(-1)!);
  };
  it('sends the crossed lines with a named handyman’s booking', async () => {
    const { client } = show(picksView({ offers: [DEV] }));
    await screen.findByText('Dev');
    fireEvent.click(card(/^Dev/));
    await cross();
    fireEvent.click(screen.getByRole('button', { name: 'Book Dev' }));
    await waitFor(() => expect(client.fake.offerBookings).toHaveLength(1));
    expect(client.fake.offerBookings[0]).toMatchObject({ declined: [expect.any(String)] });
  });

  it('sends them, and her day or tier, with Handy’s price', async () => {
    const { client } = show(picksView());
    await screen.findByRole('button', { name: /^Instant price/ });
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

describe('no instant price', () => {
  it('opens on Handy’s guide, says prices are coming, and offers nothing to book now', async () => {
    show(picksView({ mode: 'guide' }));
    await screen.findByText('Prices are coming');
    expect(screen.getByTestId('quote-guide')).toHaveTextContent('£180 to £220');
    expect(screen.getByText('Handy’s guide for this job')).toBeInTheDocument();
    expect(screen.queryByText(/first available/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Book/ })).not.toBeInTheDocument();
    expect(screen.getAllByText('Fix the dripping kitchen tap').length).toBeGreaterThan(0);
  });

  it('says prices from our handymen are on their way once the window closed with none', async () => {
    show(picksView({ mode: 'guide', pricesComing: true }));
    await screen.findByText('Prices are coming');
    expect(screen.getByText(/Prices from our handymen are on their way/)).toBeInTheDocument();
  });

  it('fills in the cards, and a pick turns the guide into his price and a Book button', async () => {
    show(picksView({ mode: 'guide', offers: [JOEL, DEV] }));
    await screen.findByText('Dev');
    expect(screen.queryByText('Prices are coming')).not.toBeInTheDocument();
    expect(cardNames()).toEqual(['Joel', 'Dev']);
    fireEvent.click(card(/^Joel/));
    expect(within(section()).getByTestId('quote-total')).toHaveTextContent('£210');
    expect(section()).toHaveTextContent('Handy’s guide for this job: £180 to £220');
    expect(screen.getByRole('button', { name: 'Book Joel' })).toBeInTheDocument();
  });
});
