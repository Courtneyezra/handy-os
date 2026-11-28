// @vitest-environment jsdom
/**
 * The customer's side of the picks model on the quote page: one price chosen for her, selected by
 * default, and the handymen's own prices as a calm bonus under it (the founder's decision of 27 Nov
 * 2026); the guide range with none to book; and a selection that moves the price, the deposit, the
 * diary, the section about him and the bar.
 */
import '@testing-library/jest-dom/vitest';
import '../../test/dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ClockProvider } from '../../lib/clock';
import { expressView, fakeApi } from '../express/fixtures';
import { QuoteRouter } from '../express/QuoteRouter';
import { bestAlternative, foldWords } from './alternative';
import { comingWords, REVIEW_NOTE, REVIEW_TITLE, VETTED_WORDS } from './ChooseHandyman';
import { EVERY_PRICE_SUB, EVERY_PRICE_TITLE } from './EveryPriceSheet';
import { DEV, JOEL, picksView, TARIQ, withPicks } from './fixtures';
import type { PickOffer } from './model';
import { versusWords } from './parts';
import {
  ALSO_TITLE,
  BACK_TO_YOURS,
  HANDY_AI_SUB,
  NONE_BETTER,
  PRICE_READY,
  PROMISE_WORDS,
} from './YourPrice';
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
/** What her price promises, under the centred price: shown only while her price is the one she has. */
const details = () => screen.queryByTestId('your-price-details');
/** Her price is the one she has: its promises show, and the bar books it. */
const expectHers = () => expect(details()).toBeInTheDocument();
const expectNotHers = () => expect(details()).not.toBeInTheDocument();
/** Back to her price from the handyman she picked. */
const backToHers = () => fireEvent.click(screen.getByRole('button', { name: BACK_TO_YOURS }));
/** Her price, centred, once the page has priced the jobs she keeps; returns what it promises. */
const findYourPrice = async () => {
  await waitFor(() => expect(within(section()).getByTestId('quote-total')).toHaveTextContent('£180'));
  return screen.findByTestId('your-price-details');
};
/** The panel of the handymen's prices, once her price is priced. */
const findAlso = async () => {
  await findYourPrice();
  return screen.findByRole('region', { name: ALSO_TITLE });
};
const card = (el: HTMLElement) => el.closest('.pk-card')!;
/** "Also priced by a local handyman": the panel under her price. */
const also = () => screen.getByRole('region', { name: ALSO_TITLE });
const instead = (name: string) => screen.getByRole('button', { name: `Book ${name} instead` });
const seeAll = () => within(also()).getByRole('button', { name: /See all$/ });
const sheet = () => screen.getByRole('dialog', { name: EVERY_PRICE_TITLE });
/** The guide's list, on a job with no instant price. */
const handymen = (name: RegExp) =>
  within(screen.getByRole('list', { name: 'Handymen' })).getByRole('button', { name });
const cardNames = () =>
  within(screen.getByRole('list', { name: 'Handymen' }))
    .getAllByRole('button', { pressed: undefined })
    .filter((b) => b.classList.contains('pk-pick'))
    .map((b) => b.getAttribute('aria-label')!.split(',')[0]);

/** An offer as the API answers it, priced and dated for the test. */
const priced = (base: typeof DEV, pricePence: number) => ({
  ...base,
  totalPence: pricePence,
  depositPence: Math.round(pricePence * 0.3),
});
/** Her price on the page is the quote's £180. */
const CHEAP_DEV = priced(DEV, 17_000); // £10 less, Wed 14
const CHEAP_TARIQ = priced(TARIQ, 16_000); // £20 less, Fri 16
const SOON_JOEL = priced(JOEL, 16_300); // £17 less, Tue 13

describe('her price, chosen for her', () => {
  it('opens on her one price, centred, Handy AI’s card where the gift was, and the handymen at work', async () => {
    show(picksView());
    const box = await findYourPrice();
    // The page's own centred price, as before: the figure, the insurer's cover and the deposit.
    expect(section()).toHaveTextContent(/All-in fixed price\. Just £\d+ to reserve today\./);
    expect(box).toHaveTextContent('No visit needed · done within 7 days');
    expect(box).toHaveTextContent('Vetted handyman, confirmed in 2 hours');
    expect(box).toHaveTextContent(PROMISE_WORDS);
    // Handy AI's card: who priced it, not a choice of its own; the centred price is hers.
    expect(box).toHaveAccessibleName('Handy AI');
    expect(box).toHaveTextContent(HANDY_AI_SUB);
    // Marked ready to book after its name, in place of the "priced" mark.
    expect(box).toHaveTextContent(/^Handy AI\s*Ready to book/);
    expect(box.querySelector('.pk-priced')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Handy AI/ })).not.toBeInTheDocument();
    // It takes the welcome gift's place: no gift is offered beside her price.
    expect(screen.queryByText('One extra job, free')).not.toBeInTheDocument();
    expect(section().querySelector('.pk-ai-card')).toBe(box);
    // Until a handyman prices: the handymen at work on her job, with no clock.
    const lobby = screen.getByRole('status', { name: REVIEW_TITLE });
    expect(within(lobby).getByText(REVIEW_NOTE)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: ALSO_TITLE })).not.toBeInTheDocument();
    expect(screen.queryByText('How would you like it done?')).not.toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Your price and the handymen’s' })).queryByRole('timer'),
    ).not.toBeInTheDocument();
    expect(lobby.textContent).not.toMatch(/\d+:\d\d|minutes?\b|seconds?\b/);
    expect(screen.getByRole('button', { name: /^Book/ })).toBeInTheDocument();
  });

  it('lists her jobs and the total straight under the price, before Handy AI’s card', async () => {
    show(picksView());
    const box = await findYourPrice();
    const job = within(section()).getAllByText('Fix the dripping kitchen tap')[0]!;
    const total = within(section()).getByText('Total');
    for (const el of [job, total])
      expect(el.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('drops the cheaper-day line, sets the team above the reels, and names the testimonial and the cover', async () => {
    show(
      picksView(),
      expressView({
        trust: {
          insured: '£2M public liability',
          insurance: {
            insurer: 'AXA',
            validFrom: '2026-01-01',
            validUntil: '2027-12-31',
            limits: ['Public liability: £2,000,000'],
          },
        },
        team: [{ firstName: 'Sam', role: 'Plumbing', photoUrl: 'https://api.example.invalid/team/sam' }],
        workGallery: [
          {
            url: 'https://api.example.invalid/work/clip',
            media: 'video',
            caption: 'Tap washer swapped',
            real: true,
          },
        ],
        videos: [
          {
            wistiaId: 'abcde12345',
            aspect: 16 / 9,
            caption: 'A customer on her new bathroom',
            posterUrl: 'https://fast.wistia.com/embed/medias/abcde12345/swatch',
          },
        ],
      }),
    );
    await findYourPrice();
    expect(screen.queryByText(/if you’re flexible on the day/)).not.toBeInTheDocument();
    // Meet the team is its own section, out of the price card, straight above the reels.
    const team = screen.getByRole('heading', { name: 'Meet the team' });
    // A first name under each face, and no role.
    expect(team.closest('section')).toHaveTextContent('Sam');
    expect(team.closest('section')).not.toHaveTextContent('Plumbing');
    expect(within(section()).queryByRole('heading', { name: 'Meet the team' })).not.toBeInTheDocument();
    const reels = screen.getByRole('heading', { name: 'See us at work' });
    expect(team.compareDocumentPosition(reels) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The testimonial video's section says what it is.
    expect(screen.getByRole('heading', { name: 'What our customers say about us' })).toBeInTheDocument();
    // The sections in their order, light and navy in turn.
    const order = [
      /A cheap handyman is a gamble/,
      'Meet the team',
      'See us at work',
      'What our customers say about us',
      /Not right\?/,
      /Everything a handyman/,
      'Buy cheap, buy twice.',
    ].map((name) => screen.getByRole('heading', { name }));
    for (const [i, heading] of order.slice(1).entries())
      expect(order[i]!.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // "You're covered" wears the insurer's own mark.
    const covered = screen.getByText('You’re covered').parentElement!;
    expect(within(covered).getByRole('img', { name: 'AXA' })).toBeInTheDocument();
  });

  it('greets her by name, and says her price is ready', async () => {
    show(picksView());
    await findYourPrice();
    expect(screen.getByRole('heading', { name: 'Hi Priya,' })).toBeInTheDocument();
    expect(screen.getByText(PRICE_READY)).toBeInTheDocument();
  });

  it('opens how we priced it from under her price, with no figures', async () => {
    show(picksView());
    const toggle = await screen.findByRole('button', { name: 'How we priced this' });
    expect(screen.queryByRole('button', { name: 'Why this price?' })).not.toBeInTheDocument();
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
    expectHers();
  });
});

describe('the handymen’s prices, as a bonus', () => {
  it('shows the one that beats her price most inline, with how it compares and the same guarantee', async () => {
    show(picksView({ offers: [CHEAP_DEV, CHEAP_TARIQ] }));
    await findAlso();
    const row = card(instead('Tariq'));
    expect(row).toHaveTextContent('Tariq★ 4.7');
    expect(row).toHaveTextContent('£160');
    expect(row).toHaveTextContent('£20 less · Fri 16 · same guarantee');
    // Not his days nor his free extra until she picks him.
    expect(row).not.toHaveTextContent('+ Free');
    expect(screen.queryByRole('button', { name: 'Book Dev instead' })).not.toBeInTheDocument();
    expect(
      within(also()).getByRole('button', { name: /^1 more handyman priced it\s*See all$/ }),
    ).toBeVisible();
    // Her price stays selected.
    expectHers();
  });

  it('never shows inline a price dearer and later than hers', async () => {
    show(
      picksView({
        offers: [DEV, JOEL],
        instant: {
          totalPence: 20_000,
          depositPence: 6_000,
          fastTrack: null,
          checkFirst: false,
          days: [{ day: '2026-10-10', slots: ['am'] }],
        },
      }),
    );
    await findAlso();
    expect(within(also()).getByText(NONE_BETTER)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /instead$/ })).not.toBeInTheDocument();
    expect(seeAll()).toHaveTextContent('2 handymen priced it');
  });

  it('folds every other price into one line, whatever the count, and keeps the panel’s shape', async () => {
    show(picksView({ offers: [CHEAP_DEV] }));
    await findAlso();
    expect(instead('Dev')).toBeInTheDocument();
    // One price: the fold line's place is kept, empty.
    expect(also().querySelector('.pk-fold[data-empty="true"]')).not.toBeNull();
    cleanup();

    show(picksView({ offers: [CHEAP_DEV, CHEAP_TARIQ, SOON_JOEL] }));
    await findAlso();
    expect(screen.getAllByRole('button', { name: /instead$/ })).toHaveLength(1);
    expect(seeAll()).toHaveTextContent('2 more handymen priced it');
    expect(also().querySelectorAll('.pk-line')).toHaveLength(1);
  });

  it('lists every price in the sheet, hers first and ticked, then each handyman on one line', async () => {
    show(picksView({ offers: [CHEAP_DEV, CHEAP_TARIQ, SOON_JOEL] }));
    await findAlso();
    fireEvent.click(seeAll());
    expect(sheet()).toHaveTextContent(EVERY_PRICE_SUB);
    const picks = within(within(sheet()).getByRole('list', { name: 'Every price' }))
      .getAllByRole('button')
      .filter((b) => b.classList.contains('pk-pick'));
    expect(picks.map((b) => b.getAttribute('aria-label')!.split(',')[0])).toEqual([
      'Your price',
      'Joel',
      'Dev',
      'Tariq',
    ]);
    expect(picks.map((b) => b.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false', 'false']);
    expect(card(picks[1]!)).toHaveTextContent('Joel★ New');
    expect(card(picks[1]!)).toHaveTextContent('£17 less · Tue 13 · same guarantee');
  });

  it('picks a handyman from the sheet, opening his days and free extra, and shows him inline after', async () => {
    show(picksView({ offers: [CHEAP_DEV, CHEAP_TARIQ, SOON_JOEL] }));
    await findAlso();
    fireEvent.click(seeAll());
    const dev = within(sheet()).getByRole('button', { name: /^Dev/ });
    fireEvent.click(dev);
    expect(dev).toHaveAttribute('aria-pressed', 'true');
    expect(within(sheet()).getByRole('button', { name: 'Your price' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(within(sheet()).getByRole('list', { name: 'Dev’s days' })).toBeInTheDocument();
    expect(card(dev)).toHaveTextContent('+ Free: Reseal round the shower tray');
    fireEvent.click(within(sheet()).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog', { name: EVERY_PRICE_TITLE })).not.toBeInTheDocument();
    // Dev is hers now: inline, his days open, and the bar books him.
    expect(within(also()).getByRole('list', { name: 'Dev’s days' })).toBeInTheDocument();
    expect(seeAll()).toHaveTextContent('2 more handymen priced it');
    expect(screen.getByRole('button', { name: 'Book Dev' })).toBeInTheDocument();
  });

  it('books him instead from the inline line: his price, deposit, days, header and bar', async () => {
    const { client } = show(picksView({ offers: [CHEAP_DEV] }));
    await findAlso();
    const header = () => document.querySelector('header')!;
    fireEvent.click(instead('Dev'));
    expectNotHers();
    expect(within(section()).getByTestId('quote-total')).toHaveTextContent('£170');
    expect(section()).toHaveTextContent('Just £51 to reserve today.');
    const row = card(within(also()).getByRole('list', { name: 'Dev’s days' }));
    expect(row).toHaveAttribute('data-on', 'true');
    expect(row).toHaveTextContent('+ Free: Reseal round the shower tray');
    expect(screen.queryByRole('button', { name: 'Book Dev instead' })).not.toBeInTheDocument();
    const bar = screen.getByRole('region', { name: 'Book and pay' });
    expect(bar).toHaveTextContent('Wed 14 with Dev');
    expect(within(bar).getByRole('button', { name: 'Book Dev' })).toBeInTheDocument();
    expect(header()).toHaveTextContent('Dev');
    expect(screen.getByRole('heading', { name: /Dev does your job/ })).toBeInTheDocument();
    // Back to her price, from his line.
    backToHers();
    expectHers();
    expect(instead('Dev')).toBeInTheDocument();
    await waitFor(() => expect(within(section()).getByTestId('quote-total')).toHaveTextContent('£180'));
    expect(client.fake.offerBookings).toEqual([]);
  });

  it('keeps her price where it is, selected and unchanged, as prices arrive live', async () => {
    const { client, queries } = show(picksView());
    await findYourPrice();
    const total = () => within(section()).getByTestId('quote-total');
    const before = details()!.textContent;
    // The card sits above the handymen's prices, and stays there.
    const above = () =>
      Boolean(
        details()!.compareDocumentPosition(document.querySelector('.pk-single')!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    expect(above()).toBe(true);
    client.fake.view = picksView({ offers: [CHEAP_DEV, CHEAP_TARIQ, SOON_JOEL] });
    await act(() => queries.invalidateQueries({ queryKey: ['quote-picks'] }));
    await findAlso();
    // The lobby gives way to the panel; her price and its promises stay as they were, first.
    expect(screen.queryByRole('status', { name: REVIEW_TITLE })).not.toBeInTheDocument();
    expect(total()).toHaveTextContent('£180');
    expect(details()!.textContent).toBe(before);
    expect(above()).toBe(true);
    expectHers();
    expect(
      within(screen.getByRole('region', { name: 'Book and pay' })).getByRole('button', { name: /^Book/ }),
    ).toBeInTheDocument();
  });

  it('picks him and another of his days from a chip: the bar and the booking follow it', async () => {
    const { client, paid } = show(picksView({ offers: [{ ...DEV, totalPence: 17_000 }] }));
    await findAlso();
    fireEvent.click(instead('Dev'));
    const days = screen.getByRole('list', { name: 'Dev’s days' });
    expect(
      within(days)
        .getAllByRole('button')
        .map((b) => [b.textContent, b.getAttribute('aria-pressed')]),
    ).toEqual([
      ['Fri 9', 'false'],
      ['Mon 12', 'false'],
      ['Wed 14', 'true'],
      ['Thu 15', 'false'],
    ]);
    fireEvent.click(within(days).getByRole('button', { name: 'Mon 12 Oct with Dev' }));
    const bar = screen.getByRole('region', { name: 'Book and pay' });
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
    expect(client.fake.instantBookings).toEqual([]);
  });

  it('says honestly how each price compares with hers, and his day', () => {
    const instant = { pricePence: 20_400 };
    expect(versusWords({ pricePence: 19_400, day: '2026-10-22' }, instant)).toBe('£10 less · Thu 22');
    expect(versusWords({ pricePence: 21_000, day: '2026-10-06' }, instant)).toBe('£6 more · Tue 6');
    expect(versusWords({ pricePence: 20_400, day: '2026-10-09' }, instant)).toBe('Same price · Fri 9');
  });

  it('words the folded line for one or more', () => {
    expect(foldWords(1, true)).toBe('1 more handyman priced it');
    expect(foldWords(2, true)).toBe('2 more handymen priced it');
    expect(foldWords(2, false)).toBe('2 handymen priced it');
  });
});

describe('which price is shown inline', () => {
  const offer = (id: string, pricePence: number, day: string, over: Partial<PickOffer> = {}): PickOffer => ({
    id,
    firstName: id,
    photoUrl: null,
    rating: 4.8,
    newToHandy: false,
    jobsDone: 10,
    distanceMiles: 2,
    pricePence,
    depositPence: 0,
    day,
    slot: 'am',
    days: [{ day, slots: ['am'] }],
    freeExtra: 'Something small',
    ...over,
  });
  const mine = { pricePence: 20_000, day: '2026-10-10' };
  const best = (offers: PickOffer[], against: { pricePence: number; day: string | null } = mine) =>
    bestAlternative(offers, against)?.id ?? null;

  it('is the cheaper first', () => {
    expect(best([offer('A', 19_000, '2026-10-12'), offer('B', 17_000, '2026-10-20')])).toBe('B');
  });

  it('is the sooner of two within £5 of each other', () => {
    expect(best([offer('A', 17_000, '2026-10-20'), offer('B', 17_400, '2026-10-12')])).toBe('B');
    expect(best([offer('A', 17_000, '2026-10-20'), offer('B', 17_600, '2026-10-12')])).toBe('A');
  });

  it('may be dearer but sooner, never dearer and later, nor one that cannot be booked', () => {
    expect(best([offer('A', 21_000, '2026-10-08')])).toBe('A');
    expect(best([offer('A', 21_000, '2026-10-12'), offer('B', 20_000, '2026-10-10')])).toBeNull();
    expect(best([offer('A', 15_000, '2026-10-08', { unbookable: true })])).toBeNull();
    // With no day of her own, only the price can beat it.
    expect(best([offer('A', 21_000, '2026-10-07')], { pricePence: 20_000, day: null })).toBeNull();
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

  it('keeps her one price and its promises, the premium never its own figure', async () => {
    show(fast([DEV]));
    const mine = await findYourPrice();
    expect(mine).toHaveTextContent('Vetted handyman, confirmed in 2 hours');
    expect(mine).not.toHaveTextContent('£20 ');
    expect(screen.queryByText(/Fast-track/)).not.toBeInTheDocument();
  });

  it('says in How we priced this that it includes fast-track booking', async () => {
    show(fast());
    fireEvent.click(await screen.findByRole('button', { name: 'How we priced this' }));
    expect(
      screen.getByText('Includes fast-track booking: book now, no waiting for quotes'),
    ).toBeInTheDocument();
  });

  it('says nothing of fast-track on a job not sold it', async () => {
    show(picksView({ offers: [DEV] }));
    fireEvent.click(await screen.findByRole('button', { name: 'How we priced this' }));
    expect(screen.queryByText(/fast-track booking/)).not.toBeInTheDocument();
  });
});

describe('a quote a person approved', () => {
  it('is the ordinary quote page: no picks layout, the day strip and Book as before', async () => {
    show({ ...picksView({ offers: [DEV] }), held: true });
    await screen.findByRole('heading', { name: 'Hi Priya,' });
    await waitFor(() => expect(screen.getByRole('button', { name: /^Book/ })).toBeInTheDocument());
    expect(screen.queryByText('How would you like it done?')).not.toBeInTheDocument();
    expect(details()).not.toBeInTheDocument();
    expect(screen.queryByText(PRICE_READY)).not.toBeInTheDocument();
    expect(screen.queryByText(/Handy’s guide for this job/)).not.toBeInTheDocument();
  });
});

describe('who the page is from', () => {
  const header = () => document.querySelector('header')!;
  it('is Handy, a plain H, while her price is selected, and the picked handyman after', async () => {
    show(picksView({ offers: [CHEAP_DEV] }));
    await findAlso();
    expect(header()).toHaveTextContent('Your quote from Handy');
    expect(header()).toHaveTextContent('Vetted local handymen');
    expect(header()).not.toHaveTextContent(/Handy AI|priced/);
    expect(header().querySelector('img')).toBeNull();
    expect(header()).toHaveTextContent(/^HYour quote from Handy/);
    expect(document.body).not.toHaveTextContent(/Checked by/i);
    fireEvent.click(instead('Dev'));
    expect(header()).toHaveTextContent('Dev');
    expect(screen.getByText(/Checked by/i)).toBeInTheDocument();
    backToHers();
    expect(header()).not.toHaveTextContent('Dev');
    expect(header()).toHaveTextContent('Your quote from Handy');
  });
});

it('books her price through the picks route, done within seven days', async () => {
  const { client, paid } = show(picksView());
  await findYourPrice();
  await waitFor(() => expect(screen.getByRole('button', { name: /^Book/ })).toBeEnabled());
  expect(screen.getByText('Within 7 days')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /^Book/ }));
  const review = await screen.findByRole('dialog', { name: 'Review and pay' });
  expect(within(review).getByRole('region', { name: 'Booking Your quote from Handy' })).toHaveTextContent(
    'Vetted local handymen',
  );
  // The sheet draws its promise: the next seven days outlined, tomorrow to a week today.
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
    const { client } = show(picksView({ offers: [CHEAP_DEV] }));
    await findAlso();
    fireEvent.click(instead('Dev'));
    await cross();
    fireEvent.click(screen.getByRole('button', { name: 'Book Dev' }));
    fireEvent.click(screen.getByRole('button', { name: /^Pay £\d+ deposit · book Dev/ }));
    await waitFor(() => expect(client.fake.offerBookings).toHaveLength(1));
    expect(client.fake.offerBookings[0]).toMatchObject({ declined: [expect.any(String)] });
  });

  it('shows each handyman’s price for the kept jobs, and greys one who cannot be booked for them', async () => {
    const { client } = show(picksView({ offers: [CHEAP_DEV, JOEL] }));
    client.fake.kept = picksView({
      offers: [
        { ...CHEAP_DEV, totalPence: 8_900, depositPence: 3_000, bookable: false },
        { ...JOEL, totalPence: 11_000, depositPence: 3_500, bookable: true },
      ],
    });
    await findAlso();
    fireEvent.click(instead('Dev'));
    await cross();
    // She had picked Dev: with him off, the page is back on her price.
    await waitFor(() => expectHers());
    fireEvent.click(await within(also()).findByRole('button', { name: /See all$/ }));
    const dev = within(sheet()).getByRole('button', { name: /^Dev.*price is for all your jobs/ });
    expect(dev).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(dev);
    expect(within(sheet()).getByRole('button', { name: 'Your price' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.click(within(sheet()).getByRole('button', { name: /^Joel/ }));
    expect(within(section()).getByTestId('quote-total')).toHaveTextContent('£110');
  });

  it('sends them, and her day or tier, with her price', async () => {
    const { client } = show(picksView());
    await findYourPrice();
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
  it('still sells her price, bookable now, its price confirmed after a photo check', async () => {
    show(
      picksView({
        instant: { totalPence: 22_000, depositPence: 6_600, fastTrack: null, checkFirst: true, days: [] },
        guide: { lowPence: 18_000, highPence: 22_000 },
      }),
    );
    const mine = await findYourPrice();
    expect(mine).toHaveTextContent('Price confirmed after a photo check');
    expect(mine).toHaveTextContent('Fixed price once confirmed');
    expect(mine).not.toHaveTextContent('No visit needed');
    // The deposit follows it once the quote is priced.
    await waitFor(() => expect(section()).toHaveTextContent(/Fixed once checked · £\d+ to reserve today/));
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
    expect(details()).not.toBeInTheDocument();
    expect(screen.queryByText(PRICE_READY)).not.toBeInTheDocument();
    expect(screen.getAllByText('Fix the dripping kitchen tap').length).toBeGreaterThan(0);
    // One page: Handy AI shows its guide, not a price to book.
    expect(screen.getByRole('note', { name: 'Handy AI guide' })).toHaveTextContent('£180 to £220');
  });

  it('keeps the handymen pricing once the window closed with none, at any hour, and promises no time', async () => {
    for (const offersCloseAt of ['2026-10-06T09:15:00.000Z', '2026-10-05T22:40:00.000Z']) {
      show(picksView({ mode: 'guide', pricesComing: true, offersCloseAt }));
      const lobby = await screen.findByRole('status', { name: 'Handymen are pricing your job' });
      expect(within(lobby).getByText(REVIEW_NOTE)).toBeInTheDocument();
      expect(REVIEW_NOTE).toBe('Our handymen send their prices between jobs, usually the same day.');
      expect(screen.queryByText(/on their way|leave it open/)).not.toBeInTheDocument();
      expect(screen.queryByRole('timer')).not.toBeInTheDocument();
      expect(lobby.textContent).not.toMatch(/\d+:\d\d|minutes?\b|seconds?\b/);
      cleanup();
    }
  });

  it('shows her own photos in the lobby’s frames, and the drawn ones when she has sent none', async () => {
    show(picksView({ mode: 'guide' }));
    const lobby = await screen.findByRole('status', { name: 'Handymen are pricing your job' });
    expect(lobby.querySelectorAll('.pk-review-frame img, .pk-review-frame video')).toHaveLength(0);
    expect(lobby.querySelectorAll('.pk-review-frame svg')).toHaveLength(3);
    cleanup();

    show(
      picksView({ mode: 'guide' }),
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

  it('fills in the rows, soonest first, each his name and stars, his days, price and free extra', async () => {
    show(picksView({ mode: 'guide', offers: [JOEL, DEV, TARIQ] }));
    await screen.findByText('Dev');
    expect(screen.queryByText('Handymen are pricing your job')).not.toBeInTheDocument();
    expect(cardNames()).toEqual(['Joel', 'Dev', 'Tariq']);
    expect(handymen(/^Dev/)).toHaveTextContent(/^Dev★ 4\.9$/);
    expect(handymen(/^Joel/)).toHaveTextContent(/^Joel★ New$/);
    expect(card(handymen(/^Dev/))).toHaveTextContent('+ Free: Reseal round the shower tray');
    expect(card(handymen(/^Dev/))).toHaveTextContent('£189');
  });

  it('a pick turns the guide into his price and a Book button', async () => {
    show(picksView({ mode: 'guide', offers: [JOEL, DEV] }));
    await screen.findByText('Dev');
    fireEvent.click(handymen(/^Joel/));
    expect(within(section()).getByTestId('quote-total')).toHaveTextContent('£210');
    expect(section()).toHaveTextContent('Handy’s guide for this job: £180 to £220');
    expect(screen.getByRole('button', { name: 'Book Joel' })).toBeInTheDocument();
  });

  it('keeps the line while more may come', async () => {
    show(picksView({ mode: 'guide', offers: [DEV, JOEL] }));
    await screen.findByText('Joel');
    const panel = screen.getByRole('list', { name: 'Prices from the Handy team' });
    expect(within(panel).getByRole('status')).toHaveTextContent('1 more may come');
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

  it('tags each one Just in, never New, inline and in the sheet, says so once, and keeps what she has now seen', async () => {
    const { kept } = show(picksView({ offers: [CHEAP_DEV, SOON_JOEL] }), expressView(), {
      seenOffers: [idOf(CHEAP_DEV)],
      pace: FAST,
    });
    await findAlso();
    // Joel beats her price most: inline, tagged; Dev is folded, seen before, and the fold is not tagged.
    const joel = card(instead('Joel'));
    expect(joel).toHaveTextContent('Just in');
    expect(joel).toHaveAttribute('data-new', 'true');
    expect(seeAll()).not.toHaveTextContent('Just in');
    fireEvent.click(seeAll());
    expect(card(within(sheet()).getByRole('button', { name: /^Joel/ }))).toHaveTextContent('Just in');
    expect(card(within(sheet()).getByRole('button', { name: /^Dev/ }))).not.toHaveTextContent('Just in');
    fireEvent.click(within(sheet()).getByRole('button', { name: 'Close' }));
    expect(
      await within(screen.getByRole('region', { name: 'Book and pay' })).findByText(
        'Joel sent his price since you last looked',
      ),
    ).toBeInTheDocument();
    await waitFor(() => expect(kept.at(-1)).toEqual([idOf(SOON_JOEL), idOf(CHEAP_DEV)]));
  });

  it('marks nothing on a first visit, and tags a price that arrives while she looks, without a toast', async () => {
    const { client, queries } = show(picksView({ offers: [CHEAP_DEV] }), expressView(), { pace: FAST });
    await findAlso();
    expect(screen.queryByText('Just in')).not.toBeInTheDocument();
    client.fake.view = picksView({ offers: [CHEAP_DEV, CHEAP_TARIQ] });
    await act(() => queries.invalidateQueries({ queryKey: ['quote-picks'] }));
    // Tariq beats Dev: he takes the inline place, tagged, and Dev folds away.
    const tariq = card(await screen.findByRole('button', { name: 'Book Tariq instead' }));
    expect(tariq).toHaveTextContent('Just in');
    expect(seeAll()).toHaveTextContent('1 more handyman priced it');
    expect(seeAll()).not.toHaveTextContent('Just in');
    expect(screen.queryByText(/since you last looked/)).not.toBeInTheDocument();
  });

  it('words the toast for one, two or more', () => {
    expect(arrivedWords([])).toBeNull();
    expect(arrivedWords(['Sam'])).toBe('Sam sent his price since you last looked');
    expect(arrivedWords(['Sam', 'Dev'])).toBe('Sam and Dev sent their prices since you last looked');
    expect(arrivedWords(['Sam', 'Dev', 'Joel'])).toBe('3 handymen sent their prices since you last looked');
  });
});
