// @vitest-environment jsdom
/**
 * The Express quote page, end to end in a browser stand-in: loading, the defaults, the gift card,
 * the bar and what grows out of it, the wallet, the card path and the booked screen. The client
 * answers the contract from an invented quote and prices a choice from its own table, as the API
 * does. No session, no network, no provider script.
 *
 * The handoff's acceptance checks (docs/handover/quote-express, section 9) are each held here where
 * a test can hold them; the one that needs a real screen (the grown bar scrolling to "How would you
 * like to pay?" at 390×844) is in the iPhone journeys (tools/e2e).
 */
import '@testing-library/jest-dom/vitest';
import '../../test/dom';
import {
  DATE_CHANGE_FEE_PENCE,
  DATE_CHANGE_FREE_HOURS,
  FLEXIBLE_DAY_NOTICE_HOURS,
  PRIVACY_NOTICE_PATH,
  QUOTE_PAGE_BASELINE,
  type QuoteCheckoutPrice,
  type QuotePageLine,
  type QuotePagePresentation,
  type QuotePageVariation,
} from '@handy-os/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClockProvider } from '../../lib/clock';
import { pounds } from '../format';
import { picksView, withPicks } from '../picks/fixtures';
import { QuoteFailure } from '../api';
import {
  EXPRESS_VIEW,
  expressView,
  fakeApi,
  fakeWallet,
  GIFT_BATH,
  GIFT_PICTURES,
  PAY_URL,
  priceOf,
  type FakeApi,
  type FakeWallet,
  type View,
} from './fixtures';
import { GIFT_DECLINED, QuoteRouter } from './QuoteRouter';
import { SHEET_LEAVE_MS } from './sheetMotion';
import { insuredWords } from '../Protection';

const NOW = new Date('2026-10-06T10:00:00.000Z');
const FAST = { toastAfterMs: 5, toastForMs: 150, nudgeAfterMs: 40 };
const SLOW = { toastAfterMs: 60_000, toastForMs: 60_000, nudgeAfterMs: 600_000 };

interface Shown {
  api: FakeApi;
  queries: QueryClient;
  paid: string[];
  gifts: (string | null)[];
  user: ReturnType<typeof userEvent.setup>;
}

function show(
  page: View = EXPRESS_VIEW,
  options: {
    wallet?: FakeWallet;
    firstVisit?: boolean;
    returned?: boolean;
    /** Back from the card page by its back link. */
    left?: boolean;
    storedGift?: string | null;
    pace?: typeof FAST;
    api?: FakeApi;
  } = {},
): Shown {
  const api = options.api ?? fakeApi(page);
  const paid: string[] = [];
  const gifts: (string | null)[] = [];
  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  function Host() {
    const [gift, setGift] = useState<string | null>(options.storedGift ?? null);
    return (
      <QuoteRouter
        client={api.client}
        returnedFromPaying={options.returned ?? false}
        leftPaying={options.left ?? false}
        onPay={(url) => paid.push(url)}
        firstVisit={options.firstVisit ?? false}
        onSeen={() => undefined}
        storedGift={gift}
        onGiftChange={(next) => {
          gifts.push(next);
          setGift(next);
        }}
        loadWallet={options.wallet?.load}
        live={{ intro: false, gift }}
        pace={options.pace ?? SLOW}
      />
    );
  }
  render(
    <QueryClientProvider client={queries}>
      <ClockProvider value={() => NOW}>
        <Host />
      </ClockProvider>
    </QueryClientProvider>,
  );
  return { api, queries, paid, gifts, user: userEvent.setup() };
}

afterEach(() => cleanup());

const bar = () => screen.getByRole('region', { name: 'Book and pay' });
const total = () => screen.getByTestId('quote-total').textContent;
const today = () =>
  bar()
    .querySelector('.ex-bar-now')!
    .textContent!.replace(/\s*(deposit )?today$/, '');
const bookButton = () => within(bar()).getByRole('button', { name: /^(Book|Pick a day|Tick to confirm)/ });
const yellowButtons = () => document.querySelectorAll('.ex-book').length;
/** A day on the grown bar's calendar (the strip under the price names days too). */
const calDay = (name: RegExp) =>
  within(screen.getByRole('list', { name: 'Dates and prices' })).getByRole('button', { name });
/** The quote is on screen and the API has priced the choice on it. */
async function ready(expectToday?: string) {
  await screen.findByRole('heading', { name: 'Hi Priya,' });
  await waitFor(() => expect(today()).toMatch(/^£\d/));
  if (expectToday) await waitFor(() => expect(today()).toBe(expectToday));
}
/** Book on the bar opens Review and pay for everyone: the wallet's button is on it. */
async function onSheet(wallet: FakeWallet) {
  fireEvent.click(bookButton());
  await screen.findByRole('dialog', { name: 'Review and pay' });
  await waitFor(() => expect(wallet.handlers).not.toBeNull());
}
/** What the fake API says the default choice comes to: Flex on the nearest nearby day, with the gift. */
const FLEX_WITH_GIFT = priceOf(EXPRESS_VIEW, { tier: 'flex', declined: [], gift: GIFT_BATH });
const NO_GIFT = expressView({ welcomeGift: undefined });

describe('loading', () => {
  it('shows the skeleton until the quote arrives, then the quote, and reports both', async () => {
    const { api } = show();
    expect(screen.getByRole('status')).toHaveTextContent('Opening your quote');
    expect(document.querySelector('.ex-skeleton')).toHaveAttribute('aria-busy', 'true');
    await ready();
    expect(document.querySelector('.ex-skeleton')).toBeNull();
    // The foot of the Express page links to the privacy notice.
    expect(
      within(screen.getByRole('contentinfo')).getByRole('link', { name: 'Privacy notice' }),
    ).toHaveAttribute('href', PRIVACY_NOTICE_PATH);
    expect(api.opens).toBe(1);
    await waitFor(() => expect(api.interactions.map((i) => i.name)).toContain('skeleton_ms'));
    expect(api.interactions.filter((i) => i.name === 'quote_opened')).toHaveLength(1);
  });
});

// Intent: the quote page preview the founder approved, with the settings they sent on 3 December 2026.
describe('the approved loading and quote screens', () => {
  const headerMark = () => document.querySelector('header img')?.getAttribute('src') ?? null;

  it('loads with the Handy mark over the quote’s outline, with words only for a screen reader', () => {
    show();
    const loading = document.querySelector('.ex-skeleton')!;
    expect(loading.textContent).toBe('Opening your quote');
    expect(screen.getByRole('status')).toHaveClass('ex-sr');
    expect(loading.querySelector('header')).toBeNull();
    expect(loading.querySelector('img')!.getAttribute('src')).toContain('handy-mark-large');
    expect(loading.querySelectorAll('.ex-bone')).toHaveLength(5);
  });

  it('wears the Handy mark in the header while no handyman holds the job', async () => {
    show(expressView({ skin: null }));
    await ready();
    expect(headerMark()).toContain('handy-mark-large');
  });

  it('keeps the handyman’s own face in the header once one holds the job', async () => {
    show();
    await ready();
    expect(document.querySelector('header')).toHaveTextContent('Alex');
    expect(headerMark()).toBeNull();
  });

  // HAO-391's approved wording replaces the band's one sentence.
  it('says the put-right promise in the approved plan’s sentence', async () => {
    show();
    await ready();
    expect(cardTitled('Not right? We put it right free.')).toHaveTextContent(
      'Tell us within 12 months of the job and we come back at no charge.',
    );
  });
});

const guarantee = () => screen.getByRole('region', { name: 'The Handy Guarantee' });
const cards = () => [...guarantee().querySelectorAll<HTMLElement>('ol > li')];
/** The guarantee's card with that promise as its title. */
function cardTitled(title: string): HTMLElement {
  return within(guarantee()).getByText(title).closest('li')!;
}

// Intent (HAO-391, the captain: "insert a Handy Guarentee badge and then a Section explain what our
// handy guarentee is ... built around the segments pain points", and their answers: badge in the
// hero, section straight after the price, three new promises).
describe('the Handy Guarantee', () => {
  const trust = {
    identity: 'Everyone we send is DBS checked',
    insured: '£2M public liability',
  };

  it('is one section between the price and the handyman, in place of the two earlier bands', async () => {
    show(expressView({ trust }));
    await ready();
    const after = (first: Element, second: Element) =>
      Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(after(screen.getByRole('region', { name: 'Your price' }), guarantee())).toBe(true);
    expect(after(guarantee(), screen.getByRole('region', { name: 'Meet your handyman' }))).toBe(true);
    expect(screen.getAllByRole('heading', { name: 'A cheap handyman is a gamble.' })).toHaveLength(1);
    expect(guarantee()).toHaveTextContent("With us, it's not a gamble.");
    expect(guarantee()).toHaveTextContent('Your legal rights still apply.');
    expect(screen.queryByRole('heading', { name: /We return and fix it/ })).not.toBeInTheDocument();
  });

  it('takes the customer from the badge under the headline to the section’s heading', async () => {
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      const { user } = show();
      await ready();
      const badge = screen.getByRole('button', { name: 'Handy Guarantee Put right free for 12 months' });
      await user.click(badge);
      expect(scrolled).toContain(guarantee());
      expect(
        within(guarantee()).getByRole('heading', { name: 'A cheap handyman is a gamble.' }),
      ).toHaveFocus();
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it.each([
    ['home', 'vetted', 'Who’s coming into your home?'],
    ['neutral', 'vetted', 'Who’s coming to do the work?'],
    ['letting', 'vetted', 'Who’s going into your tenant’s home?'],
    ['agent', 'vetted', 'Chasing contractors for their papers?'],
    ['business', 'vetted', 'Liability on your premises?'],
  ] as const)('asks the %s questions in the order the quote sets', async (fears, first, fear) => {
    show(expressView({ trust }, { presentation: { fears, guaranteeOrder: [first, 'tidy_up'] } }));
    await ready();
    expect(cards().map((card) => card.querySelector('p')!.textContent)).toEqual([fear, expect.any(String)]);
    expect(cards()[1]).toHaveTextContent('We tidy up and take away the debris from the job when we finish.');
  });

  it('says, quietly under the earliest day, that it fits the customer’s own date, and how many local jobs are done', async () => {
    show(
      expressView({
        context: {
          deadline: { label: 'before my sister arrives on Friday', byDate: '2099-01-01' },
          localProof: { district: 'NG2', jobs: 10 },
        },
      }),
    );
    await ready();
    const notes = screen.getByTestId('context-notes');
    // In the customer's own case, with no quote marks and no heading.
    expect(notes).toHaveTextContent('Fits your date: before my sister arrives on Friday');
    expect(notes).toHaveTextContent('10+ jobs finished in NG2');
    expect(notes.textContent).not.toMatch(/[“”"]|You told us/);
    // It sits with the earliest day, not in the price card above it.
    expect(notes.previousElementSibling).toHaveTextContent('Earliest:');
  });

  it('says nothing about the date when the earliest day is after it', async () => {
    show(expressView({ context: { deadline: { label: 'before my sister arrives', byDate: '2000-01-01' } } }));
    await ready();
    expect(screen.queryByTestId('context-notes')).toBeNull();
  });

  it('says nothing about the date when only Priority’s day is on or before it', async () => {
    // Priority offers 7 Oct; Pick a Day and Flex start on 12 Oct, which is the day under "Earliest".
    show(expressView({ context: { deadline: { label: 'before the 9th', byDate: '2026-10-09' } } }));
    await ready();
    expect(screen.queryByTestId('context-notes')).toBeNull();
  });

  it('shows no deadline or local proof line when the record gave none', async () => {
    show(expressView({}));
    await ready();
    expect(screen.queryByTestId('context-notes')).toBeNull();
  });

  it('makes the new promises, and evenings or weekends only where the quote carries them', async () => {
    show();
    await ready();
    expect(guarantee()).toHaveTextContent(
      'If we ever have to cancel, you get a full refund of your deposit.',
    );
    expect(guarantee()).not.toHaveTextContent(/evenings or weekends/);
    cleanup();
    show(expressView({}, { presentation: { fears: 'business', guaranteeOrder: ['out_of_hours_business'] } }));
    await ready();
    expect(guarantee()).toHaveTextContent('We can work evenings or weekends, so you need not close.');
  });

  it('claims insurance and a DBS check only from what the business has set', async () => {
    show(expressView({ trust }));
    await ready();
    expect(cardTitled('Insured and DBS-checked.')).toHaveTextContent(
      '£2M public liability. Everyone we send is DBS checked.',
    );
    cleanup();
    show(expressView({ trust: { insured: '£2M public liability' } }));
    await ready();
    expect(cardTitled('Insured.')).toHaveTextContent('£2M public liability.');
    expect(guarantee()).not.toHaveTextContent(/DBS/);
    cleanup();
    show(expressView({ trust: { identity: 'Everyone we send is DBS checked' } }));
    await ready();
    expect(cards()).toHaveLength(6);
    expect(guarantee()).not.toHaveTextContent(/Insured|DBS/);
  });
});

describe('the defaults (section 2): every free choice made, nothing that costs extra', () => {
  it('chooses the nearest nearby day, the deposit and the first gift, at the API’s price', async () => {
    show();
    await ready(pounds(FLEX_WITH_GIFT.deposit.duePence));
    expect(total()).toBe(pounds(FLEX_WITH_GIFT.totalPence));
    expect(within(bar()).getByText('Wed 14')).toBeInTheDocument();
    const strip = screen.getByRole('list', { name: 'Pick a day' });
    expect(within(strip).getByRole('button', { name: /Wed 14 Oct.*your day/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('radio', { name: /Reseal your bath/ })).toHaveAttribute('aria-checked', 'true');
  });

  it('pre-selects no paid item: not Priority, not an add-on, not a day with a surcharge', async () => {
    const { user, api } = show();
    await ready();
    await user.click(within(bar()).getByRole('button', { name: 'Change' }));
    expect(screen.getByRole('button', { name: /Priority/ })).toHaveAttribute('aria-pressed', 'false');
    for (const add of screen.getAllByRole('button', { name: /^Add / }))
      expect(add).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('radio', { name: /today/ })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: /in full/ })).toHaveAttribute('aria-checked', 'false');
    expect(calDay(/Mon 19 Oct/)).toHaveAttribute('aria-pressed', 'false');
    // And what Book would send carries none of them.
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await user.click(bookButton());
    await user.click(screen.getByRole('button', { name: /by card/ }));
    expect(api.checkouts).toEqual([
      { paymentOption: 'deposit_then_balance', tier: 'flex', days: ['2026-10-14'], gift: GIFT_BATH },
    ]);
  });

  it('leaves Priority alone even when the business marks it as its popular tier', async () => {
    const popular = expressView({
      quote: {
        ...EXPRESS_VIEW.quote!,
        dateTiers: EXPRESS_VIEW.quote!.dateTiers.map((t) => ({ ...t, popular: t.tier === 'priority' })),
      },
    });
    show(popular);
    await ready();
    expect(within(bar()).getByText('Wed 14')).toBeInTheDocument();
  });
});

describe('her own photos', () => {
  it('shows her photos and videos as a strip under the job list, full size on a tap, and hides it while none', async () => {
    show();
    await ready();
    expect(screen.queryByRole('heading', { name: 'Your photos' })).not.toBeInTheDocument();
    cleanup();

    show(
      expressView({
        customerMedia: [
          { url: 'https://api.example.invalid/m/1', media: 'photo' },
          { url: 'https://api.example.invalid/m/2', media: 'video' },
        ],
      }),
    );
    await ready();
    const strip = screen.getByRole('heading', { name: 'Your photos' }).closest('section')!;
    const thumbs = within(strip).getAllByRole('button');
    expect(thumbs.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Photo 1 of 2, view full size',
      'Video 2 of 2, view full size',
    ]);
    // A video is its first frame with a play mark.
    expect(thumbs[1]!.querySelector('video')).toHaveAttribute('src', 'https://api.example.invalid/m/2#t=0.1');
    expect(thumbs[1]!.querySelector('.yp-play')).not.toBeNull();

    fireEvent.click(thumbs[0]!);
    const viewer = screen.getByRole('dialog', { name: 'Photo 1 of 2' });
    expect(within(viewer).getByRole('img', { name: 'Photo 1 of 2' })).toHaveAttribute(
      'src',
      'https://api.example.invalid/m/1',
    );
    fireEvent.click(within(viewer).getByRole('button', { name: 'Next' }));
    const video = screen.getByRole('dialog', { name: 'Video 2 of 2' }).querySelector('video')!;
    // Plays inline, in the page, with its controls.
    expect(video).toHaveAttribute('src', 'https://api.example.invalid/m/2');
    expect(video).toHaveAttribute('playsinline');
    expect(video).toHaveAttribute('controls');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: /of 2/ })).not.toBeInTheDocument();
  });
});

describe('the business’s example work', () => {
  // The captain's setting for the approved quote page: no label on the work pictures.
  it('shows the curated gallery with captions and no label, never tied to the handyman, and hides it while empty', async () => {
    show();
    await ready();
    expect(screen.queryByRole('heading', { name: 'The kind of work we do' })).not.toBeInTheDocument();
    cleanup();

    show(
      expressView({
        workGallery: [
          { url: 'https://api.example.invalid/w/1', media: 'photo', caption: 'A retiled splashback' },
          { url: 'https://api.example.invalid/w/2', media: 'video', caption: 'A fitted door' },
        ],
      }),
    );
    await ready();
    const gallery = screen.getByRole('heading', { name: 'The kind of work we do' }).closest('section')!;
    expect(gallery).toHaveTextContent('Repairs, fitting and finishing, inside and out.');
    expect(within(gallery).getByRole('img', { name: 'A retiled splashback' })).toBeInTheDocument();
    expect(within(gallery).getByLabelText('A fitted door').tagName).toBe('VIDEO');
    expect(gallery).not.toHaveTextContent(/example|our work|illustration/i);
    expect(gallery).not.toHaveTextContent('Alex');
  });

  it('puts no label on a photo the business marked as its own work either', async () => {
    show(
      expressView({
        workGallery: [
          { url: 'https://api.example.invalid/w/1', media: 'photo', caption: 'A floor laid', real: true },
          { url: 'https://api.example.invalid/w/2', media: 'photo', caption: 'A retiled splashback' },
        ],
      }),
    );
    await ready();
    const gallery = screen.getByRole('heading', { name: 'The kind of work we do' }).closest('section')!;
    expect(
      within(gallery)
        .getAllByRole('img')
        .map((img) => img.getAttribute('alt')),
    ).toEqual(['A floor laid', 'A retiled splashback']);
    expect(gallery).not.toHaveTextContent(/example|our work|illustration/i);
    // No video of our own work: no reels.
    expect(screen.queryByRole('heading', { name: 'See us at work' })).not.toBeInTheDocument();
  });

  it('shows a video of the business’s own work as a reel in its own row, not as a gallery tile', async () => {
    show(
      expressView({
        workGallery: [
          {
            url: 'https://api.example.invalid/w/1',
            media: 'video',
            caption: 'A floor laid',
            real: true,
            posterUrl: 'https://api.example.invalid/i/1.webp',
          },
          { url: 'https://api.example.invalid/w/2', media: 'photo', caption: 'A retiled splashback' },
        ],
      }),
    );
    await ready();
    const reels = screen.getByRole('heading', { name: 'See us at work' }).closest('section')!;
    const reel = within(reels).getByLabelText('Our work: A floor laid');
    expect(reel.tagName).toBe('VIDEO');
    expect(reel).toHaveAttribute('poster', 'https://api.example.invalid/i/1.webp');
    const gallery = screen.getByRole('heading', { name: 'The kind of work we do' }).closest('section')!;
    expect(within(gallery).queryByText('A floor laid')).not.toBeInTheDocument();
    expect(within(gallery).getByRole('img', { name: 'A retiled splashback' })).toBeInTheDocument();
  });

  it('lists the jobs straight under the insurer’s cover, with no one-visit badge', async () => {
    // The founder's ruling of 3 December 2026: the line items sit under the insurance badge, and the
    // "All done in one visit" badge goes.
    show(
      expressView({
        trust: {
          insured: '£2M public liability',
          insurance: {
            insurer: 'AXA',
            validFrom: '2026-01-01',
            validUntil: '2027-01-01',
            limits: ['£2m public liability'],
          },
        },
      }),
    );
    await ready();
    const card = screen.getByRole('region', { name: 'Your price' });
    const cover = within(card).getByText('· underwritten by AXA');
    const jobs = within(card).getByRole('list', { name: 'The jobs on your quote' });
    const between = document.createRange();
    between.setStartAfter(cover);
    between.setEndBefore(jobs);
    expect(between.toString()).toBe('');
    expect(card).not.toHaveTextContent('All done in one visit');
  });

  // The approved preview: AXA's own mark on the pill under the price and on the cover card.
  it.each([
    ['AXA', 2],
    ['Example Mutual', 0],
  ])('draws AXA’s mark on the cover pill and card only when %s is the insurer', async (insurer, marks) => {
    show(
      expressView({
        trust: {
          insured: '£2M public liability',
          insurance: {
            insurer,
            validFrom: '2026-01-01',
            validUntil: '2027-01-01',
            limits: ['£2m public liability'],
          },
        },
      }),
    );
    await ready();
    const price = screen.getByRole('region', { name: 'Your price' });
    const gamble = screen.getByRole('heading', { name: 'A cheap handyman is a gamble.' }).closest('section')!;
    expect(gamble).toHaveTextContent(`£2M public liability, underwritten by ${insurer}.`);
    expect([
      ...within(price).queryAllByRole('img', { name: 'AXA' }),
      ...within(gamble).queryAllByRole('img', { name: 'AXA' }),
    ]).toHaveLength(marks);
  });

  // The founder's approved preview: "£2M public liability · underwritten by AXA" under the price and
  // "£2M public liability, underwritten by AXA." on the cover card. The trust is the live site's: a
  // recorded policy and no insured line.
  it('names the policy’s cover on the pill and card when the business set no insured line', async () => {
    show(
      expressView({
        trust: {
          insurance: {
            insurer: 'AXA',
            validFrom: '2026-01-04',
            validUntil: '2027-12-04',
            limits: ['£2M public liability'],
          },
        },
      }),
    );
    await ready();
    const price = screen.getByRole('region', { name: 'Your price' });
    expect(within(price).getByText('· underwritten by AXA').parentElement).toHaveTextContent(
      /^£2M public liability · underwritten by AXA$/,
    );
    const insured = cardTitled('Insured.');
    expect(insured).toHaveTextContent('£2M public liability, underwritten by AXA.');
    // The guarantee's card says the limit once, and the policy's period beside it.
    expect(insured.textContent?.match(/£2M public liability/g)).toHaveLength(1);
    expect(within(insured).getByRole('region', { name: 'Insurance details' })).toHaveTextContent(
      'Policy period: 4 Jan 2026 to 4 Dec 2027',
    );
  });

  it('shows the team on the price card in the business’s order, with no claim per person, and hides it while empty', async () => {
    show();
    await ready();
    expect(screen.queryByTestId('team-strip')).not.toBeInTheDocument();
    cleanup();
    show(
      expressView({
        team: [
          { firstName: 'Ada', role: 'Carpentry', photoUrl: 'https://api.example.invalid/t/1' },
          { firstName: 'Bo', role: 'Plastering', photoUrl: 'https://api.example.invalid/t/2' },
          { firstName: 'Cy', role: 'Runs the desk', photoUrl: 'https://api.example.invalid/t/3' },
        ],
      }),
    );
    await ready();
    const card = screen.getByRole('region', { name: 'Your price' });
    const strip = within(card).getByTestId('team-strip');
    const people = within(strip).getAllByRole('listitem');
    expect(people.map((person) => person.textContent)).toEqual([
      'AdaCarpentry',
      'BoPlastering',
      'CyRuns the desk',
    ]);
    expect(people[1]!.querySelector('img')).toHaveAttribute('src', 'https://api.example.invalid/t/2');
    expect(strip).not.toHaveTextContent(/★|jobs|DBS|rated/i);
  });

  it('puts the first video beside the reviews and the rest with the gallery, each click to play', async () => {
    show(
      expressView({
        videos: [
          {
            wistiaId: 'aaaaaaaaa1',
            aspect: 1.5,
            posterUrl: 'https://fast.wistia.com/embed/medias/aaaaaaaaa1/swatch',
            caption: 'A customer on their kitchen',
          },
          {
            wistiaId: 'bbbbbbbbb2',
            aspect: 1,
            posterUrl: 'https://fast.wistia.com/embed/medias/bbbbbbbbb2/swatch',
            caption: 'A floor brought back',
          },
        ],
      }),
    );
    await ready();
    const proof = screen.getByRole('heading', { name: 'See us at work' }).closest('section')!;
    expect(
      within(proof).getByRole('button', { name: 'Play video: A customer on their kitchen' }),
    ).toBeVisible();
    const gallery = screen.getByRole('heading', { name: 'The kind of work we do' }).closest('section')!;
    expect(within(gallery).getByRole('button', { name: 'Play video: A floor brought back' })).toBeVisible();
    // Each video has one place on the page.
    expect(screen.getAllByRole('button', { name: /^Play video: / })).toHaveLength(2);
    expect(document.querySelector('script[src*="wistia"]')).toBeNull();
  });

  it('sets the business’s hero image behind the greeting, uncaptioned, and keeps the plain hero without one', async () => {
    show();
    await ready();
    expect(screen.queryByTestId('hero-image')).not.toBeInTheDocument();
    cleanup();
    show(expressView({ heroImageUrl: 'https://api.example.invalid/hero' }));
    await ready();
    const hero = screen.getByTestId('hero-image');
    expect(hero).toHaveAttribute('src', 'https://api.example.invalid/hero');
    expect(hero).toHaveAttribute('alt', '');
    // It is the first thing seen, so it is asked for first; an old upload has no copies to choose from.
    expect(hero).toHaveAttribute('fetchpriority', 'high');
    expect(hero).toHaveAttribute('decoding', 'async');
    expect(hero).not.toHaveAttribute('loading');
    expect(hero).not.toHaveAttribute('srcset');
  });

  it('lets the browser choose the hero’s copy by the width of the screen', async () => {
    const srcSet =
      'https://api.example.invalid/h-800.webp 800w, https://api.example.invalid/h-1600.webp 1600w';
    show(expressView({ heroImageUrl: 'https://api.example.invalid/h-1600.webp', heroImageSrcSet: srcSet }));
    await ready();
    const hero = screen.getByTestId('hero-image');
    expect(hero).toHaveAttribute('srcset', srcSet);
    // The same sizes the boot script in index.html preloads it with, so the two are one download.
    expect(hero).toHaveAttribute('sizes', '100vw');
  });
});

describe('the welcome gift card', () => {
  // HAO-723: the card customer-picks contacts see names the offer the gift comes from.
  it('names the seasonal offer on the card when the API sends its name, and the welcome gift when it does not', async () => {
    const seasonal = {
      ...EXPRESS_VIEW,
      welcomeGift: { ...EXPRESS_VIEW.welcomeGift!, offerName: 'Christmas offer' },
    };
    const first = show(seasonal);
    await ready();
    const card = screen.getByRole('region', { name: 'One extra job, free' });
    expect(card).toHaveTextContent('Christmas offer');
    expect(card).not.toHaveTextContent('Welcome gift');
    cleanup();
    first.queries.clear();
    show();
    await ready();
    expect(screen.getByRole('region', { name: 'One extra job, free' })).toHaveTextContent('Welcome gift');
  });

  it('offers three free jobs worth what the dearest is, and says only that the price is held', async () => {
    const { api } = show();
    await ready();
    const card = screen.getByRole('region', { name: 'One extra job, free' });
    expect(within(card).getAllByRole('radio')).toHaveLength(3);
    expect(card).toHaveTextContent('Worth up to £65 · Alex does it on the same visit');
    expect(card).toHaveTextContent('Your price is held till Thu 09:14');
    expect(card).not.toHaveTextContent(/to keep it/i);
    await waitFor(() =>
      expect(api.interactions).toContainEqual(expect.objectContaining({ name: 'gift_shown' })),
    );
  });

  it('changes the gift, takes it off with "No thanks" and puts it back, never changing the price', async () => {
    const { user, api, gifts } = show();
    await ready();
    const before = total();
    await user.click(screen.getByRole('radio', { name: /Hang 2 pictures/ }));
    expect(screen.getByRole('radio', { name: /Hang 2 pictures/ })).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByRole('button', { name: 'No thanks' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add it back' })).toBeInTheDocument());
    for (const tile of screen.getAllByRole('radio', { name: /Free/ }))
      expect(tile).toHaveAttribute('aria-checked', 'false');
    await waitFor(() => expect(total()).toBe(before));
    await user.click(screen.getByRole('button', { name: 'Add it back' }));
    expect(gifts).toEqual([GIFT_PICTURES, GIFT_DECLINED, GIFT_BATH]);
    expect(api.interactions).toContainEqual(
      expect.objectContaining({ name: 'gift_changed', id: GIFT_PICTURES }),
    );
    expect(api.interactions).toContainEqual(expect.objectContaining({ name: 'gift_removed' }));
  });

  it('keeps "no thanks" across a reload, and books without the gift', async () => {
    const { user, api } = show(EXPRESS_VIEW, { storedGift: GIFT_DECLINED });
    await ready(pounds(5_400));
    expect(screen.getByRole('button', { name: 'Add it back' })).toBeInTheDocument();
    await user.click(bookButton());
    await user.click(screen.getByRole('button', { name: /by card/ }));
    expect(api.checkouts[0]).not.toHaveProperty('gift');
  });

  it('is not shown to a customer the API offers no gift, or in the A/B arm without it', async () => {
    show(NO_GIFT);
    await ready();
    expect(screen.queryByRole('region', { name: 'One extra job, free' })).toBeNull();
    cleanup();
    const { user, api } = show(expressView({}, { variation: { giftCard: 'hidden' } }));
    await ready(pounds(5_400));
    expect(screen.queryByRole('region', { name: 'One extra job, free' })).toBeNull();
    await user.click(bookButton());
    await user.click(screen.getByRole('button', { name: /by card/ }));
    expect(api.checkouts[0]).not.toHaveProperty('gift');
    expect(api.interactions.map((i) => i.name)).not.toContain('gift_shown');
  });

  it('welcomes a first visit once, then nudges after a while without booking', async () => {
    // On a real clock, a loaded runner can still be drawing the quote when a short toast has come and
    // gone. SLOW's beats are a minute or more apart, far beyond the real time this test can take, so
    // each one happens only when the test moves the fake clock past it.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { api } = show(EXPRESS_VIEW, { firstVisit: true, pace: SLOW });
      // A first open holds the recap screen about two seconds before the quote draws.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      // The price with the gift on it: the gift is active, so the welcome's timer is running.
      await ready(pounds(FLEX_WITH_GIFT.deposit.duePence));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SLOW.toastAfterMs);
      });
      expect(screen.getByText('Welcome gift added: Reseal your bath, free')).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SLOW.toastForMs);
      });
      expect(screen.queryByText(/Welcome gift added/)).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SLOW.nudgeAfterMs);
      });
      expect(screen.getByText('Your free job is saved · price held till Thu 09:14')).toBeInTheDocument();
      expect(api.interactions.filter((i) => i.name === 'nudge_shown')).toHaveLength(1);
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });

  it('does not welcome a return visit', async () => {
    show(EXPRESS_VIEW, { firstVisit: false, pace: FAST });
    await ready();
    await screen.findByText(/price held till/);
    expect(screen.queryByText(/Welcome gift added/)).toBeNull();
  });
});

describe('the sticky bar and Change', () => {
  it('picks a day on the strip without opening anything', async () => {
    const { user, api } = show(NO_GIFT);
    await ready(pounds(5_400));
    const strip = screen.getByRole('list', { name: 'Pick a day' });
    await user.click(within(strip).getByRole('button', { name: /Mon 12 Oct/ }));
    expect(within(bar()).getByText('Mon 12')).toBeInTheDocument();
    expect(total()).toBe('£199');
    expect(api.interactions).toContainEqual(
      expect.objectContaining({ name: 'day_changed', source: 'strip' }),
    );
    expect(screen.queryByRole('heading', { name: 'When suits you?' })).toBeNull();
  });

  it('tracks payment changes made in the review sheet', async () => {
    const { user, api } = show(NO_GIFT);
    await ready();
    await user.click(bookButton());
    await user.click(screen.getByRole('radio', { name: /in full/ }));
    expect(api.interactions.filter((event) => event.name === 'pay_option')).toEqual([
      expect.objectContaining({ name: 'pay_option', option: 'full' }),
    ]);
  });

  it('grows into every other choice, each at the API’s price, and Book names the amount', async () => {
    const { user, api } = show(NO_GIFT);
    await ready();
    await user.click(within(bar()).getByRole('button', { name: 'Change' }));
    expect(screen.getByRole('heading', { name: 'When suits you?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Priority/ })).toHaveTextContent('£237');
    expect(screen.getByRole('button', { name: /Let us pick/ })).toHaveTextContent('£171');
    expect(calDay(/Wed 14 Oct, Alex is nearby, £180/)).toHaveAttribute('aria-pressed', 'true');
    expect(calDay(/Mon 19 Oct, £219/)).toBeEnabled();
    expect(calDay(/Sun 18 Oct, unavailable/)).toBeDisabled();
    expect(screen.getByRole('heading', { name: 'How would you like to pay?' })).toBeInTheDocument();
    expect(bookButton()).toHaveTextContent('Book · £54');
    expect(api.interactions).toContainEqual(expect.objectContaining({ name: 'panel_opened' }));

    await user.click(screen.getByRole('button', { name: /Let us pick/ }));
    expect(today()).toBe('£51');
    expect(within(bar()).getByText('We pick the day')).toBeInTheDocument();
    await user.click(calDay(/Mon 12 Oct/));
    expect(screen.getByRole('radiogroup', { name: 'Time of day' })).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: /Afternoon/ }));
    await user.click(screen.getByRole('radio', { name: /in full/ }));
    expect(bookButton()).toHaveTextContent('Book · £194');
    expect(api.interactions).toContainEqual(expect.objectContaining({ name: 'pay_option', option: 'full' }));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await user.click(bookButton());
    await user.click(screen.getByRole('button', { name: /Pay £194 by card/ }));
    expect(api.checkouts).toEqual([
      { paymentOption: 'pay_in_full', tier: 'pick_a_day', day: '2026-10-12', slot: 'pm' },
    ]);
  });

  // Intent: the captain's "the customer picks the two hours": the extra books only with hours inside her part.
  it('books the arrival window with the two hours she picked inside her afternoon', async () => {
    const { user, api } = show(NO_GIFT);
    await ready();
    await user.click(within(bar()).getByRole('button', { name: 'Change' }));
    await user.click(calDay(/Mon 12 Oct/));
    await user.click(screen.getByRole('radio', { name: /Afternoon/ }));
    await user.click(screen.getByRole('button', { name: 'Add Guaranteed 2-hour arrival window' }));
    const hours = screen.getByRole('group', { name: 'Pick your two hours' });
    expect(
      within(hours)
        .getAllByRole('radio')
        .map((radio) => radio.parentElement!.textContent),
    ).toEqual(['2pm to 4pm', '3pm to 5pm', '4pm to 6pm']);
    await user.click(within(hours).getByRole('radio', { name: '3pm to 5pm' }));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await user.click(bookButton());
    await user.click(screen.getByRole('button', { name: /by card/ }));
    expect(api.checkouts[0]).toMatchObject({
      tier: 'pick_a_day',
      day: '2026-10-12',
      slot: 'pm',
      options: ['arrival_window'],
      arrivalWindow: '15:00',
    });
  });

  it('offers up to three nearby days and holds whichever the handyman confirms', async () => {
    const { user, api } = show(NO_GIFT);
    await ready();
    await user.click(within(bar()).getByRole('button', { name: 'Change' }));
    await user.click(calDay(/Fri 16 Oct/));
    await user.click(calDay(/Tue 20 Oct/));
    expect(within(bar()).getByText('Wed 14, Fri 16, Tue 20')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await user.click(bookButton());
    await user.click(screen.getByRole('button', { name: /by card/ }));
    expect(api.checkouts[0]).toMatchObject({
      tier: 'flex',
      days: ['2026-10-14', '2026-10-16', '2026-10-20'],
    });
  });

  it('shows the server’s exact banded total and option amount in the calendar and review', async () => {
    const api = fakeApi(NO_GIFT);
    const price = api.client.price!;
    api.client.price = async (request) => {
      const answer = await price(request);
      if (!(request.options ?? []).includes('arrival_window')) return answer;
      const banded = request.day === '2026-10-19';
      return {
        ...answer,
        totalPence: banded ? 26320 : answer.totalPence,
        serviceOptions: [{ option: 'arrival_window', pricePence: banded ? 4320 : 4200 }],
        dateTiers: answer.dateTiers?.map((tier) => ({
          ...tier,
          days: tier.days.map((day) => (day.day === '2026-10-19' ? { ...day, totalPence: 26320 } : day)),
        })),
      };
    };
    const { user } = show(NO_GIFT, { api });
    await ready();
    await user.click(within(bar()).getByRole('button', { name: 'Change' }));
    await user.click(screen.getByRole('button', { name: 'Add Guaranteed 2-hour arrival window' }));
    await waitFor(() => expect(calDay(/Mon 19 Oct, £263.20/)).toBeEnabled());
    await user.click(calDay(/Mon 19 Oct/));
    // The extra is two hours she picks inside her part of the day: Book waits for them.
    await user.click(screen.getAllByRole('radio', { name: /^\d+(am|pm) to \d+(am|pm)$/ })[0]!);
    await waitFor(() => expect(total()).toBe('£263.20'));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await user.click(bookButton());
    const sheet = screen.getByRole('dialog', { name: 'Review and pay' });
    expect(within(sheet).getByRole('region', { name: 'Your price' })).toHaveTextContent(
      'Guaranteed 2-hour arrival window£43.20',
    );
  });

  it.each([false, true])('keeps receipt parity when the server waives the diary band: %s', async (waived) => {
    const api = fakeApi(NO_GIFT);
    const price = api.client.price!;
    const optionPence = waived ? 4200 : 4320;
    const bandPence = waived ? 0 : 2000;
    const totalPence = 19900 + bandPence + optionPence;
    const duePence = 7300;
    api.client.price = async (request) => {
      const answer = await price(request);
      if (!(request.options ?? []).includes('arrival_window')) return answer;
      const withoutBand = { ...answer };
      delete withoutBand.routeBandPence;
      return {
        ...withoutBand,
        ...(request.day === '2026-10-19'
          ? {
              totalPence,
              deposit: { duePence, balancePence: totalPence - duePence },
              ...(waived ? {} : { routeBandPence: bandPence }),
            }
          : {}),
        serviceOptions: [{ option: 'arrival_window', pricePence: optionPence }],
        dateTiers: answer.dateTiers?.map((tier) => ({
          ...tier,
          days: tier.days.map((day) => (day.day === '2026-10-19' ? { ...day, totalPence } : day)),
        })),
      };
    };
    const wallet = fakeWallet('apple');
    const { user } = show(NO_GIFT, { api, wallet });
    await ready();
    await user.click(within(bar()).getByRole('button', { name: 'Change' }));
    await user.click(screen.getByRole('button', { name: 'Add Guaranteed 2-hour arrival window' }));
    await waitFor(() => expect(calDay(new RegExp(`Mon 19 Oct, ${pounds(totalPence)}`))).toBeEnabled());
    await user.click(calDay(/Mon 19 Oct/));
    // The extra is two hours she picks inside her part of the day: Book waits for them.
    await user.click(screen.getAllByRole('radio', { name: /^\d+(am|pm) to \d+(am|pm)$/ })[0]!);
    await waitFor(() => expect(total()).toBe(pounds(totalPence)));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await onSheet(wallet);
    let sheet: ReturnType<NonNullable<typeof wallet.handlers>['onClick']> = null;
    act(() => {
      sheet = wallet.handlers!.onClick('apple');
    });
    expect(sheet!.lineItems).toEqual([
      { name: '3 jobs, standard price', amount: 19900 },
      { name: 'Guaranteed 2-hour arrival window', amount: optionPence },
      ...(waived ? [] : [{ name: 'Your chosen day', amount: bandPence }]),
      { name: 'Due after the job', amount: -(totalPence - duePence) },
    ]);
    expect(sheet!.lineItems.reduce((sum, item) => sum + item.amount, 0)).toBe(duePence);
    act(() => wallet.handlers!.onCancel());
    // The sheet the wallet was opened from reads the same price back.
    const receipt = within(screen.getByRole('dialog', { name: 'Review and pay' })).getByRole('region', {
      name: 'Your price',
    });
    expect(receipt).toHaveTextContent(`Guaranteed 2-hour arrival window${pounds(optionPence)}`);
    if (waived) expect(receipt).not.toHaveTextContent('Your chosen day');
    else expect(receipt).toHaveTextContent(`Your chosen day${pounds(bandPence)}`);
  });

  it('adds a priced add-on only when it is tapped, at the API’s price for it', async () => {
    const { user, api } = show(NO_GIFT);
    await ready();
    await user.click(within(bar()).getByRole('button', { name: 'Change' }));
    await user.click(screen.getByRole('button', { name: 'Add Photo report' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Remove Photo report' })).toHaveTextContent('Added'),
    );
    const priced = priceOf(NO_GIFT, { tier: 'flex', declined: [], options: ['photo_report'] });
    await waitFor(() => expect(today()).toBe(pounds(priced.deposit.duePence)));
    expect(api.interactions).toContainEqual(
      expect.objectContaining({ name: 'addon_toggled', id: 'photo_report' }),
    );
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await user.click(bookButton());
    const sheet = screen.getByRole('dialog', { name: 'Review and pay' });
    expect(within(sheet).getByRole('region', { name: 'Your price' })).toHaveTextContent('Photo report£15');
    await user.click(within(sheet).getByRole('button', { name: /by card/ }));
    expect(api.checkouts[0]).toMatchObject({ options: ['photo_report'] });
  });

  it('books Priority only with the ticked request to start inside the cancellation period', async () => {
    const { user, api } = show(NO_GIFT);
    await ready();
    await user.click(within(bar()).getByRole('button', { name: 'Change' }));
    await user.click(screen.getByRole('button', { name: /Priority/ }));
    expect(today()).toBe('£71');
    expect(bookButton()).toHaveTextContent('Tick to confirm');
    await user.click(bookButton());
    expect(screen.queryByRole('dialog', { name: 'Review and pay' })).toBeNull();
    await user.click(screen.getByRole('checkbox'));
    expect(bookButton()).toHaveTextContent('Book · £71');
    await user.click(bookButton());
    await user.click(screen.getByRole('button', { name: /Pay £71 by card/ }));
    expect(api.checkouts).toEqual([
      {
        paymentOption: 'deposit_then_balance',
        tier: 'priority',
        day: '2026-10-07',
        slot: 'am',
        startWithinCancellationPeriod: true,
      },
    ]);
  });

  it.each(['relax', 'day'] as const)(
    'drops a removed %s tier without restoring its prices or dates',
    async (kind) => {
      const api = fakeApi(NO_GIFT);
      const price = api.client.price!;
      api.client.price = async (request) => {
        const answer = await price(request);
        return request.declined?.length
          ? {
              ...answer,
              dateTiers: kind === 'day' ? [] : answer.dateTiers!.filter((tier) => tier.tier !== 'relax'),
            }
          : answer;
      };
      const { user } = show(NO_GIFT, { api });
      await ready();
      await user.click(within(bar()).getByRole('button', { name: 'Change' }));
      if (kind === 'relax') await user.click(screen.getByRole('button', { name: /Let us pick/ }));
      else await user.click(calDay(/Mon 12 Oct/));
      await user.click(screen.getByRole('button', { name: 'Done' }));
      await user.click(screen.getAllByRole('button', { name: /another visit/i }).at(-1)!);
      if (kind === 'day') {
        // Nothing left on offer: no picker to open, and the bar's next step is a message to us.
        await waitFor(() => expect(within(bar()).getByText('No dates yet')).toBeInTheDocument());
        expect(within(bar()).queryByRole('button', { name: 'Change' })).toBeNull();
        expect(within(bar()).getByRole('link', { name: 'Message us' })).toHaveAttribute(
          'href',
          expect.stringMatching(/^https:\/\/wa\.me\//),
        );
        expect(api.checkouts).toEqual([]);
        return;
      }
      await waitFor(() => expect(within(bar()).getByText('Pick a day')).toBeInTheDocument());
      await user.click(within(bar()).getByRole('button', { name: 'Change' }));
      await waitFor(() => expect(total()).not.toBe('…'));
      expect(screen.queryByRole('button', { name: /Let us pick/ })).toBeNull();
      expect(calDay(/Wed 14 Oct/)).toBeEnabled();
      expect(bookButton()).toHaveTextContent('Pick a day');
      expect(api.checkouts).toEqual([]);
    },
  );

  it.each([
    ['day', 'full'],
    ['day', 'deposit'],
    ['day', 'failure'],
    ['option', 'full'],
  ] as const)('preserves full payment while the %s price loads, then respects %s', async (kind, outcome) => {
    const api = fakeApi(NO_GIFT);
    const price = api.client.price!;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    api.client.price = async (request) => {
      const target = kind === 'day' ? request.day === '2026-10-19' : Boolean(request.options?.length);
      if (target) {
        await pending;
        if (outcome === 'failure') throw new Error('Price unavailable');
      }
      const answer = await price(request);
      if (target && outcome === 'deposit') {
        const deposit = { ...answer };
        delete deposit.payInFull;
        return deposit;
      }
      return answer;
    };
    const { user } = show(NO_GIFT, { api });
    await ready();
    await user.click(within(bar()).getByRole('button', { name: 'Change' }));
    await user.click(screen.getByRole('radio', { name: /in full/ }));
    if (kind === 'day') await user.click(calDay(/Mon 19 Oct/));
    else await user.click(screen.getByRole('button', { name: 'Add Photo report' }));
    expect(total()).toBe('…');
    await act(async () => {
      release();
      await pending;
    });
    if (outcome === 'failure') {
      await screen.findByRole('alert');
      await user.click(calDay(/Mon 12 Oct/));
    }
    await waitFor(() => expect(total()).not.toBe('…'));
    if (outcome === 'deposit') {
      expect(screen.queryByRole('radio', { name: /in full/ })).toBeNull();
      expect(screen.getByRole('radio', { name: /after the job/ })).toHaveAttribute('aria-checked', 'true');
    } else expect(screen.getByRole('radio', { name: /in full/ })).toHaveAttribute('aria-checked', 'true');
  });

  it.each([false, true])(
    'selects the two-job busy-week adjustment after repricing, failure: %s',
    async (fail) => {
      const page = expressView({
        welcomeGift: undefined,
        quote: {
          ...NO_GIFT.quote!,
          lines: NO_GIFT.quote!.lines.slice(0, 2),
          adjustments: [{ label: 'Busy week', pence: 2000, reason: 'Demand this week' }],
        },
      });
      const api = fakeApi(page);
      const price = api.client.price!;
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      api.client.price = async (request) => {
        if (request.declined?.length) {
          await pending;
          if (fail) throw new Error('Pricing failed');
        }
        const answer = await price(request);
        return {
          ...answer,
          adjustments: [
            { label: 'Busy week', pence: request.declined?.length ? 1000 : 2000, reason: 'Demand this week' },
          ],
        };
      };
      const { user } = show(page, { api });
      await ready();
      expect(screen.getByRole('list', { name: 'Price adjustments' })).toHaveTextContent('+£20');
      await user.click(screen.getAllByRole('button', { name: /another visit/i }).at(-1)!);
      expect(screen.queryByRole('list', { name: 'Price adjustments' })).toBeNull();
      await act(async () => {
        release();
        await pending;
      });
      if (fail) {
        await screen.findByRole('alert');
        expect(screen.queryByRole('list', { name: 'Price adjustments' })).toBeNull();
      } else {
        const adjustments = await screen.findByRole('list', { name: 'Price adjustments' });
        expect(adjustments).toHaveTextContent('+£10');
        expect(adjustments).not.toHaveTextContent('+£20');
      }
    },
  );

  it('folds a long list of jobs, and says a folded job has steps to read before it is opened', async () => {
    const steps = [
      'Isolate water: turn off the supply at the valve under the sink',
      'Fit new cartridge: swap the worn cartridge for a new one',
      'Test and tidy: check for drips and clear away',
    ];
    const lines = EXPRESS_VIEW.quote!.lines;
    const extra = (key: string, description: string) => ({
      key,
      answer: null,
      description,
      pricePence: 0,
      includesMaterials: false,
      notIncluded: [],
    });
    const { user } = show(
      expressView({
        welcomeGift: undefined,
        quote: {
          ...EXPRESS_VIEW.quote!,
          lines: [
            { ...lines[0]!, steps, assumptions: ['The isolation valve works'] },
            { ...lines[1]!, steps: steps.slice(0, 1) },
            ...lines.slice(2),
            extra('hook', 'Put up a coat hook'),
            extra('bulb', 'Change a hallway bulb'),
          ],
        },
      }),
    );
    await ready();
    expect(screen.getByText('What we’ll do and the conditions: tap to read them')).toBeInTheDocument();
    expect(screen.getByText('What we’ll do: tap to read the steps')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Fix the dripping kitchen tap/ }));
    const what = await screen.findAllByRole('list', { name: 'What we’ll do' });
    const tap = what.find((list) => list.textContent!.includes('Isolate water'))!;
    expect(within(tap).getByText('Isolate water:').tagName).toBe('STRONG');
    expect(tap).toHaveTextContent('turn off the supply at the valve under the sink');
    expect(within(tap).getAllByRole('listitem')).toHaveLength(3);
  });

  it('shows a cross on every job with no "Edit jobs", and prices the jobs kept through the API', async () => {
    const { user, api } = show(NO_GIFT);
    await ready();
    expect(screen.queryByRole('button', { name: /Edit jobs|Done editing/ })).toBeNull();
    const jobs = NO_GIFT.quote!.lines.filter((line) => !line.serviceOption && !line.giftListPricePence);
    const crosses = screen.getAllByRole('button', { name: /save it for another visit/i });
    expect(crosses).toHaveLength(jobs.length);
    await user.click(crosses.at(-1)!);
    const priced = priceOf(NO_GIFT, { tier: 'flex', declined: ['door'] });
    await waitFor(() => expect(total()).toBe(pounds(priced.totalPence)));
    await user.click(bookButton());
    await user.click(screen.getByRole('button', { name: /by card/ }));
    expect(api.checkouts[0]).toMatchObject({ declined: ['door'] });
  });

  it('shows the jobs kept at the API’s own prices when crossing one out moves them', async () => {
    const api = fakeApi(NO_GIFT);
    const price = api.client.price!;
    // The time block no longer applies to the two jobs kept: the API prices each a little higher.
    api.client.price = async (request) => {
      const answer = await price(request);
      return request.declined?.length
        ? {
            ...answer,
            lines: [
              { key: 'tap', pricePence: 7_400 },
              { key: 'shelves', pricePence: 7_100 },
            ],
          }
        : answer;
    };
    const { user } = show(NO_GIFT, { api });
    await ready();
    await user.click(screen.getByRole('button', { name: /Cross off Ease the sticking back door/ }));
    const jobs = screen.getByRole('list', { name: 'The jobs on your quote' });
    await waitFor(() => expect(jobs).toHaveTextContent('£74'));
    expect(jobs).toHaveTextContent('£71');
    await user.click(bookButton());
    const sheet = screen.getByRole('dialog', { name: 'Review and pay' });
    expect(within(sheet).getByRole('region', { name: 'Your price' })).toHaveTextContent(
      '2 jobs, standard price£145',
    );
  });

  it('never crosses the last job kept', async () => {
    const { user } = show(NO_GIFT);
    await ready();
    const jobs = NO_GIFT.quote!.lines.filter((line) => !line.serviceOption && !line.giftListPricePence);
    for (let i = 1; i < jobs.length; i++)
      await user.click(screen.getAllByRole('button', { name: /save it for another visit/i }).at(-1)!);
    // The crossed jobs can come back; the one job left has no cross.
    const left = jobs[0]!.description;
    expect(screen.queryByRole('button', { name: `Cross off ${left}: save it for another visit` })).toBeNull();
  });

  // The founder's choice for a customer who asks for a price two ways: the quote shows both as
  // either-or lines and the customer keeps one.
  it('shows an either-or pair as one choice, and books the option she picks', async () => {
    const [tap, shelves, door] = NO_GIFT.quote!.lines;
    const rehang = {
      key: 'rehang',
      answer: null,
      description: 'Rehang the back door on new hinges',
      pricePence: 8_200,
      includesMaterials: false,
      notIncluded: [],
      eitherOr: { group: 'door', counted: false },
    };
    const { user, api } = show(
      expressView({
        welcomeGift: undefined,
        quote: {
          ...NO_GIFT.quote!,
          lines: [tap!, shelves!, { ...door!, eitherOr: { group: 'door', counted: true } }, rehang],
        },
      }),
    );
    await ready();
    const eased = screen.getByRole('radio', { name: 'Keep Ease the sticking back door' });
    const rehung = screen.getByRole('radio', { name: 'Keep Rehang the back door on new hinges' });
    expect(eased).toBeChecked();
    expect(rehung).not.toBeChecked();
    // Neither option is crossed off or counted as saved: only the two other jobs have a cross.
    expect(screen.getAllByRole('button', { name: /save it for another visit/i })).toHaveLength(2);
    expect(screen.queryByText(/saved for another visit/)).toBeNull();

    await user.click(rehung);
    expect(rehung).toBeChecked();
    await waitFor(() => expect(api.prices.at(-1)).toMatchObject({ declined: ['door'] }));
    await waitFor(() => expect(bookButton()).toHaveAccessibleName(/^Book/));
    expect(screen.queryByText(/saved for another visit/)).toBeNull();
    await user.click(bookButton());
    const sheet = screen.getByRole('dialog', { name: 'Review and pay' });
    expect(sheet).toHaveTextContent('Rehang the back door on new hinges');
    expect(sheet).not.toHaveTextContent('Ease the sticking back door');
    await user.click(screen.getByRole('button', { name: /by card/ }));
    expect(api.checkouts[0]).toMatchObject({ declined: ['door'] });
  });

  // The same choice, once it is on the record: booking again must keep the option she picked.
  it('names the option she passed over when she books her recorded pick again', async () => {
    const [tap, shelves, door] = NO_GIFT.quote!.lines;
    const { user, api } = show(
      expressView({
        welcomeGift: undefined,
        quote: {
          ...NO_GIFT.quote!,
          answerable: false,
          declinedOptions: ['door'],
          lines: [
            { ...tap!, answer: 'accepted' },
            { ...shelves!, answer: 'accepted' },
            { ...door!, key: 'rehang', description: 'Rehang the back door', answer: 'accepted' },
          ],
        },
      }),
    );
    await ready();
    await user.click(bookButton());
    await user.click(screen.getByRole('button', { name: /by card/ }));
    expect(api.checkouts[0]).toMatchObject({ declined: ['door'] });
  });

  it('shows no crosses once checkout has begun', async () => {
    show(
      expressView({
        welcomeGift: undefined,
        checkout: {
          day: '2026-10-14',
          slot: 'am',
          paymentOption: 'deposit_then_balance',
          amountPence: 5400,
          payUrl: PAY_URL,
          holdExpiresAt: '2026-10-06T10:15:00Z',
        },
      }),
    );
    await screen.findByRole('list', { name: 'The jobs on your quote' });
    expect(screen.queryByRole('button', { name: /save it for another visit/i })).toBeNull();
  });

  it('asks for a day first in the A/B arm with no day chosen, and never books without one', async () => {
    const { user, api } = show(
      expressView({ welcomeGift: undefined }, { variation: { defaultDay: 'required' } }),
    );
    await ready('£60');
    expect(within(bar()).getByText('Pick a day')).toBeInTheDocument();
    expect(total()).toBe('£199');
    await user.click(bookButton());
    expect(screen.getByRole('heading', { name: 'When suits you?' })).toBeInTheDocument();
    expect(bookButton()).toHaveTextContent('Pick a day');
    await user.click(bookButton());
    expect(api.checkouts).toEqual([]);
    await user.click(calDay(/Wed 14 Oct/));
    expect(bookButton()).toHaveTextContent('Book · £54');
  });

  it('says plainly when no day is on offer, never an empty picker', async () => {
    const quote = EXPRESS_VIEW.quote!;
    show(
      expressView({
        welcomeGift: undefined,
        quote: { ...quote, dateTiers: quote.dateTiers.map((tier) => ({ ...tier, days: [] })) },
      }),
    );
    await screen.findByRole('heading', { name: 'Hi Priya,' });
    const said = await screen.findByRole('status');
    expect(said).toHaveTextContent('We have no dates to show online just now.');
    // A next step, never a dead end: the words carry the message link, and so does the bar.
    expect(within(said).getByRole('link', { name: 'Message us on WhatsApp' })).toHaveAttribute(
      'href',
      expect.stringMatching(/^https:\/\/wa\.me\/.*no%20dates%20online/),
    );
    expect(within(bar()).queryByRole('button', { name: /^(Book|Pick a day)/ })).toBeNull();
    expect(within(bar()).getByText('No dates yet')).toBeInTheDocument();
    expect(within(bar()).getByRole('link', { name: 'Message us' })).toHaveAttribute(
      'href',
      expect.stringMatching(/^https:\/\/wa\.me\//),
    );
  });

  it('wears the light bar in that arm of the A/B test', async () => {
    show(expressView({}, { variation: { barTheme: 'light' } }));
    await ready();
    expect(bar()).toHaveAttribute('data-theme', 'light');
    cleanup();
    show();
    await ready();
    expect(bar()).toHaveAttribute('data-theme', 'dark');
  });
});

describe('two taps to pay: Book, then the wallet on Review and pay (section 9, widened)', () => {
  it('opens the wallet sheet from the defaults with Book and the wallet, on the API’s amount and rows', async () => {
    const wallet = fakeWallet('apple');
    const { api } = show(EXPRESS_VIEW, { wallet });
    await ready(pounds(FLEX_WITH_GIFT.deposit.duePence));
    await onSheet(wallet);
    expect(wallet.starts[0]).toMatchObject({
      publishableKey: 'pk_test_invented',
      visitDays: false,
      theme: 'dark',
    });
    // On the sheet the wallet's button leads and the card is the quieter way: no yellow beside it.
    expect(yellowButtons()).toBe(0);
    let sheet: ReturnType<NonNullable<typeof wallet.handlers>['onClick']> = null;
    act(() => {
      sheet = wallet.handlers!.onClick('apple');
    });
    expect(sheet).toEqual({
      lineItems: [
        { name: '3 jobs, standard price', amount: 19_900 },
        { name: 'Flexible day saving', amount: -FLEX_WITH_GIFT.discountPence },
        { name: 'Reseal your bath · welcome gift', amount: 0 },
        { name: 'Due after the job', amount: -FLEX_WITH_GIFT.deposit.balancePence },
      ],
    });
    expect(sheet!.lineItems.reduce((sum, item) => sum + item.amount, 0)).toBe(
      FLEX_WITH_GIFT.deposit.duePence,
    );
    expect(api.interactions).toContainEqual(expect.objectContaining({ name: 'book_tapped' }));
    expect(api.interactions).toContainEqual(
      expect.objectContaining({ name: 'wallet_shown', wallet: 'apple' }),
    );
  });

  it('reaches the wallet sheet in three taps with a different day: strip, Book, wallet', async () => {
    const wallet = fakeWallet('google');
    const { user } = show(NO_GIFT, { wallet });
    await ready();
    const strip = screen.getByRole('list', { name: 'Pick a day' });
    await user.click(within(strip).getAllByRole('button')[1]!); // 1: another day on the strip
    await onSheet(wallet); // 2: Book, which opens Review and pay
    let sheet: unknown = null;
    act(() => {
      sheet = wallet.handlers!.onClick('google'); // 3: the wallet's button on the sheet
    });
    expect(sheet).not.toBeNull();
  });

  it.each([false])(
    'approves the wallet snapshot after the default day moves, in-sheet choice: %s',
    async (alternative) => {
      const wallet = fakeWallet('apple');
      const page = expressView({ welcomeGift: undefined }, { wallet: { visitDays: true } });
      const { api, queries } = show(page, { wallet });
      await ready('£54');
      await onSheet(wallet);
      act(() => {
        wallet.handlers!.onClick('apple');
      });
      api.page = expressView({
        ...page,
        quote: {
          ...page.quote!,
          dateTiers: page.quote!.dateTiers.map((tier) => ({
            ...tier,
            days: tier.days.filter((day) => day.day !== '2026-10-14'),
          })),
        },
      });
      await act(async () => {
        await queries.refetchQueries({ queryKey: ['quote'] });
      });
      await waitFor(() => expect(api.views).toBeGreaterThan(0));
      if (alternative)
        act(() => {
          wallet.handlers!.onVisitDayChange('nearby:2026-10-20');
        });
      await act(async () => {
        await wallet.handlers!.onApprove(undefined);
      });
      expect(api.walletCheckouts).toEqual([
        {
          paymentOption: 'deposit_then_balance',
          tier: 'flex',
          days: [alternative ? '2026-10-20' : '2026-10-14'],
        },
      ]);
    },
  );

  it.each([false, true])('keeps sheet payment until cancellation, cancelled: %s', async (cancelled) => {
    const wallet = fakeWallet('apple');
    const { api, user } = show(NO_GIFT, { wallet });
    await ready('£54');
    await onSheet(wallet);
    act(() => {
      wallet.handlers!.onClick('apple');
    });
    await user.click(screen.getByRole('radio', { name: /in full/ }));
    expect(document.querySelector('.ex-foot-sum b')).toHaveTextContent('£175');
    expect(wallet.amounts.at(-1) ?? wallet.starts.at(-1)!.amountPence).toBe(5400);
    if (cancelled) {
      act(() => wallet.handlers!.onCancel());
      expect(wallet.amounts.at(-1)).toBe(17500);
      act(() => {
        wallet.handlers!.onClick('apple');
      });
    }
    await act(async () => {
      await wallet.handlers!.onApprove(undefined);
    });
    expect(api.walletCheckouts[0]).toEqual({
      paymentOption: cancelled ? 'pay_in_full' : 'deposit_then_balance',
      tier: 'flex',
      days: ['2026-10-14'],
    });
    expect(api.cancels).toBe(0);
  });

  it.each(['checkout', 'accepted', 'expired', 'wallet removed'] as const)(
    'keeps the live wallet mounted when refresh returns %s mid-approval',
    async (change) => {
      const wallet = fakeWallet('apple');
      const { api, queries } = show(NO_GIFT, { wallet });
      await ready('£54');
      await onSheet(wallet);
      const checkout = api.client.checkoutWallet!;
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      api.client.checkoutWallet = async (request) => {
        const started = await checkout(request);
        await pending;
        return started;
      };
      act(() => {
        wallet.handlers!.onClick('apple');
      });
      let approval!: ReturnType<NonNullable<typeof wallet.handlers>['onApprove']>;
      act(() => {
        approval = wallet.handlers!.onApprove(undefined);
      });
      await waitFor(() => expect(api.walletCheckouts).toHaveLength(1));
      api.page =
        change === 'checkout'
          ? expressView({
              ...NO_GIFT,
              checkout: {
                day: '2026-10-14',
                slot: 'am',
                paymentOption: 'deposit_then_balance',
                amountPence: 5400,
                payUrl: PAY_URL,
                holdExpiresAt: '2026-10-06T10:15:00Z',
                wallet: true,
              },
            })
          : change === 'wallet removed'
            ? expressView({ ...NO_GIFT }, { wallet: null })
            : expressView({
                ...NO_GIFT,
                state: change,
                ...(change === 'accepted'
                  ? {
                      booking: {
                        days: ['2026-10-14'],
                        slot: 'am',
                        paidPence: 5400,
                        balancePence: 12600,
                        invoiceUrl: null,
                      },
                    }
                  : {}),
              });
      await act(async () => {
        await queries.refetchQueries({ queryKey: ['quote'] });
      });
      expect(wallet.destroyed).toBe(0);
      expect(screen.getByTestId('wallet-slot')).toBeInTheDocument();
      expect(wallet.starts).toHaveLength(1);
      await act(async () => {
        release();
        expect(await approval).toMatchObject({ kind: 'started' });
      });
      expect(wallet.destroyed).toBe(0);
      act(() => wallet.handlers!.onPaid(null));
      if (change === 'checkout') {
        await waitFor(() => expect(wallet.destroyed).toBe(1));
        expect(screen.queryByTestId('wallet-slot')).toBeNull();
        expect(await screen.findByRole('dialog', { name: 'Confirming your payment' })).toBeInTheDocument();
      } else if (change === 'accepted') {
        expect(await screen.findByRole('dialog', { name: 'You’re booked, Priya' })).toBeInTheDocument();
        expect(wallet.destroyed).toBe(1);
      } else if (change === 'wallet removed') {
        await waitFor(() => expect(wallet.destroyed).toBe(1));
      } else {
        await waitFor(() => expect(screen.queryByTestId('wallet-slot')).toBeNull());
        expect(wallet.destroyed).toBe(1);
      }
    },
  );

  it('holds the date and confirms the payment for exactly what the sheet showed', async () => {
    const wallet = fakeWallet('apple');
    const { api } = show(NO_GIFT, { wallet });
    await ready('£54');
    await onSheet(wallet);
    act(() => void wallet.handlers!.onClick('apple'));
    let started: unknown;
    await act(async () => {
      started = await wallet.handlers!.onApprove(undefined);
    });
    expect(started).toMatchObject({ clientSecret: 'pi_invented_secret_invented' });
    expect(api.walletCheckouts).toEqual([
      { paymentOption: 'deposit_then_balance', tier: 'flex', days: ['2026-10-14'] },
    ]);
    expect(api.checkouts).toEqual([]);
  });

  it('refuses to confirm a payment whose amount is not the one shown, and lets the date go', async () => {
    const wallet = fakeWallet('apple');
    const { api } = show(NO_GIFT, { wallet });
    await ready('£54');
    await onSheet(wallet);
    api.walletAmount = 5_500;
    act(() => void wallet.handlers!.onClick('apple'));
    let started: unknown = 'unset';
    await act(async () => {
      started = await wallet.handlers!.onApprove(undefined);
    });
    expect(started).toEqual({ kind: 'refused-and-explained' });
    expect(api.cancels).toBe(1);
    expect(await screen.findByRole('alert')).toHaveTextContent('The price changed while you were paying');
  });

  it('says so when the date has just gone, and takes nothing', async () => {
    const wallet = fakeWallet('apple');
    const { api } = show(NO_GIFT, { wallet });
    await ready('£54');
    await onSheet(wallet);
    api.refuse = 'slot_unavailable';
    act(() => void wallet.handlers!.onClick('apple'));
    let started: unknown = 'unset';
    await act(async () => {
      started = await wallet.handlers!.onApprove(undefined);
    });
    expect(started).toEqual({ kind: 'refused-and-explained' });
    expect(await screen.findByRole('alert')).toHaveTextContent('That time was just taken');
  });

  it('frees the date when the wallet could not take the payment, and keeps the card path open', async () => {
    const wallet = fakeWallet('apple');
    const { api, user } = show(NO_GIFT, { wallet });
    await ready('£54');
    await onSheet(wallet);
    await act(async () => wallet.handlers!.onFailed('Your card was declined.'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was taken. You can book again');
    await waitFor(() => expect(api.cancels).toBe(1));
    // Review and pay stays open, with the card beneath the wallet.
    const sheet = screen.getByRole('dialog', { name: 'Review and pay' });
    await user.click(within(sheet).getByRole('button', { name: 'Pay £54 by card' }));
    await waitFor(() => expect(api.checkouts).toHaveLength(1));
  });

  it('keeps the wallet shut and opens the choices when there is no day to book', async () => {
    const wallet = fakeWallet('apple');
    const { user } = show(
      expressView({ welcomeGift: undefined }, { variation: { defaultDay: 'required' } }),
      { wallet },
    );
    await ready();
    // With no day, Book opens the choices, not Review and pay: the wallet is never offered.
    expect(yellowButtons()).toBe(1);
    await user.click(bookButton());
    expect(screen.getByRole('heading', { name: 'When suits you?' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Review and pay' })).toBeNull();
    expect(wallet.starts).toEqual([]);
  });

  it('is paid by card where the device has no wallet, or the wallet cannot load', async () => {
    for (const kind of [null, 'broken'] as const) {
      const wallet = fakeWallet(kind);
      const { user, api, paid } = show(NO_GIFT, { wallet });
      await ready('£54');
      expect(yellowButtons()).toBe(1);
      await user.click(bookButton());
      await waitFor(() => expect(wallet.starts).toHaveLength(1));
      expect(yellowButtons()).toBe(1);
      await user.click(screen.getByRole('button', { name: 'Pay £54 by card' }));
      await waitFor(() => expect(paid).toEqual([PAY_URL]));
      expect(api.walletCheckouts).toEqual([]);
      cleanup();
    }
  });

  it('follows the amount due as the choice changes', async () => {
    const wallet = fakeWallet('apple');
    const { user } = show(NO_GIFT, { wallet });
    await ready('£54');
    await onSheet(wallet);
    await user.click(screen.getByRole('radio', { name: /in full/ }));
    await waitFor(() => expect(wallet.amounts.at(-1)).toBe(17_500));
    expect(wallet.destroyed).toBe(0);
  });
});

describe('the visit day in the wallet sheet', () => {
  it('is never offered, even switched on: the wallet charges what the sheet shows', async () => {
    const wallet = fakeWallet('apple');
    show(expressView({ welcomeGift: undefined }, { wallet: { visitDays: true } }), { wallet });
    await ready('£54');
    await onSheet(wallet);
    expect(wallet.starts[0]).toMatchObject({ visitDays: false, amountPence: 5400 });
    let sheet: ReturnType<NonNullable<typeof wallet.handlers>['onClick']> = null;
    act(() => {
      sheet = wallet.handlers!.onClick('apple');
    });
    expect(sheet).not.toHaveProperty('visitDays');
    expect(sheet!.lineItems.reduce((sum, item) => sum + item.amount, 0)).toBe(5400);
  });
});

describe('the card path', () => {
  it('reads the visit and the price back, then goes to the provider’s card page', async () => {
    const { user, api, paid } = show();
    await ready(pounds(FLEX_WITH_GIFT.deposit.duePence));
    await user.click(bookButton());
    const sheet = screen.getByRole('dialog', { name: 'Review and pay' });
    // The pay step links to the privacy notice before any card detail is asked for.
    expect(within(sheet).getByRole('link', { name: 'Privacy notice' })).toHaveAttribute(
      'href',
      PRIVACY_NOTICE_PATH,
    );
    const visit = within(sheet).getByRole('region', { name: 'Your visit' });
    expect(visit).toHaveTextContent('Wed 14 Oct · Alex confirms the time');
    // The business's rating is never put beside his name.
    expect(visit).toHaveTextContent('with Alex');
    expect(visit).not.toHaveTextContent('4.9');
    expect(within(visit).getAllByRole('listitem')).toHaveLength(4);
    expect(visit).toHaveTextContent('Free gift');
    const price = within(sheet).getByRole('region', { name: 'Your price' });
    expect(price).toHaveTextContent('3 jobs, standard price£199');
    expect(price).toHaveTextContent(`Flexible day saving−${pounds(FLEX_WITH_GIFT.discountPence)}`);
    expect(price).toHaveTextContent(`Total${pounds(FLEX_WITH_GIFT.totalPence)}`);
    expect(price).toHaveTextContent(`You’re saving ${pounds(FLEX_WITH_GIFT.discountPence)} on this visit`);
    expect(sheet).toHaveTextContent(`+${pounds(FLEX_WITH_GIFT.deposit.balancePence)} on completion`);
    await user.click(within(sheet).getByRole('button', { name: /by card/ }));
    await waitFor(() => expect(paid).toEqual([PAY_URL]));
    expect(api.checkouts).toHaveLength(1);
    // wallet_shown is the wallet's button on the sheet; with no wallet there is none.
    expect(api.interactions.filter((i) => i.name === 'wallet_shown')).toEqual([]);
  });

  it('reads the fast-track booking back between the jobs and the total, in the API’s amounts', async () => {
    const base = NO_GIFT.quote!;
    const premium = 2_000;
    const fast = expressView({
      welcomeGift: undefined,
      quote: {
        ...base,
        totalPence: base.totalPence + premium,
        fastTrackPence: premium,
        dateTiers: base.dateTiers.map((tier) => ({
          ...tier,
          totalPence: tier.totalPence + premium,
          fastTrackPence: premium,
        })),
      },
    });
    const { user } = show(fast);
    await ready();
    await user.click(bookButton());
    const sheet = screen.getByRole('dialog', { name: 'Review and pay' });
    const price = within(sheet).getByRole('region', { name: 'Your price' });
    expect(price).toHaveTextContent('3 jobs, standard price£199');
    expect(price).toHaveTextContent('Fast-track booking£20');
    expect(price).toHaveTextContent(
      `Total${pounds(fast.quote!.dateTiers.find((t) => t.tier === 'flex')!.totalPence)}`,
    );
  });

  it('goes back to the choices from "Change", and closes on Escape', async () => {
    const { user } = show(NO_GIFT);
    await ready();
    await user.click(bookButton());
    await user.click(
      within(screen.getByRole('dialog', { name: 'Review and pay' })).getByRole('button', { name: 'Change' }),
    );
    expect(screen.queryByRole('dialog', { name: 'Review and pay' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'When suits you?' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('heading', { name: 'When suits you?' })).toBeNull();
  });

  it('says why a booking was refused and shows the quote as it now stands', async () => {
    const { user, api } = show(NO_GIFT);
    await ready();
    api.refuse = 'slot_unavailable';
    await user.click(bookButton());
    await user.click(screen.getByRole('button', { name: /by card/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That time was just taken');
    await waitFor(() => expect(api.views).toBeGreaterThan(0));
  });

  // Intent: a customer who leaves the card page without paying returns to their quote, told nothing
  // was taken, and can pay again at once.
  it.each(['express', 'live'] as const)(
    'brings a customer back from the card page unpaid to the payment to finish, on the %s page',
    async (arm) => {
      const scrolled: Element[] = [];
      // jsdom draws nothing, so it has no scrollIntoView of its own.
      Element.prototype.scrollIntoView = function (this: Element) {
        scrolled.push(this);
      };
      try {
        const left = expressView(
          {
            welcomeGift: undefined,
            checkout: {
              day: '2026-10-14',
              slot: 'am',
              paymentOption: 'deposit_then_balance',
              amountPence: 5400,
              payUrl: PAY_URL,
              holdExpiresAt: '2026-10-06T10:15:00Z',
            },
          },
          { variation: { page: arm } },
        );
        show(left, { left: true });
        const payment = await screen.findByRole('region', { name: 'Your payment' });
        expect(within(payment).getByRole('status')).toHaveTextContent('Nothing was taken');
        expect(payment).toHaveTextContent(
          'You left the card page before paying. Wed 14 Oct, morning is held for you until 11:15, so you can finish paying now.',
        );
        expect(within(payment).getByRole('link', { name: 'Finish paying £54' })).toHaveAttribute(
          'href',
          PAY_URL,
        );
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(scrolled).toEqual([payment]);
      } finally {
        delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
      }
    },
  );
});

// Intent: the approved preview, "Book: the booking screen slides up while the page steps
// back", and its way out. The movement itself is held in the iPhone journeys (tools/e2e).
describe('how Review and pay comes and goes', () => {
  const sheet = () => document.querySelector('.ex-sheet');
  const behind = () => document.querySelector('.ex-page')!.getAttribute('data-behind');
  const held = () => document.documentElement.style.overflow;
  const review = () => screen.queryByRole('dialog', { name: 'Review and pay' });

  it('holds the page behind it, and lets it go only once the closed sheet has left', async () => {
    const { user } = show(NO_GIFT);
    await ready();
    await user.click(bookButton());
    expect(behind()).toBe('open');
    expect(held()).toBe('hidden');

    await user.click(screen.getByRole('button', { name: 'Close and go back to your quote' }));
    // Still drawn so that it can slide away, but no longer there to use; the bar is back under it.
    expect(sheet()).toHaveAttribute('inert');
    expect(review()).toBeNull();
    expect(bar()).toBeInTheDocument();
    expect(behind()).toBe('leaving');
    expect(held()).toBe('hidden');

    await waitFor(() => expect(sheet()).toBeNull());
    expect(behind()).toBeNull();
    expect(held()).toBe('');
  });

  it('closes on a tap on the page showing above it, and on nothing inside it', async () => {
    const { user, api } = show(NO_GIFT);
    await ready();
    await user.click(bookButton());
    await user.click(screen.getByRole('heading', { name: 'Review and pay' }));
    expect(review()).toBeInTheDocument();

    await user.click(sheet()!);
    expect(review()).toBeNull();
    await waitFor(() =>
      expect(api.interactions.filter((event) => event.name === 'review_left')).toEqual([
        expect.objectContaining({ name: 'review_left', via: 'close' }),
      ]),
    );
  });

  // The ask: tracking stays as it is. A sheet left by Change is not also recorded as closed.
  it('records no close for Escape pressed while it is still leaving after Change', async () => {
    const { user, api } = show(NO_GIFT);
    await ready();
    await user.click(bookButton());
    await user.click(within(review()!).getByRole('button', { name: 'Change' }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(sheet()).toBeNull());
    expect(api.interactions.filter((event) => event.name === 'review_left')).toEqual([
      expect.objectContaining({ name: 'review_left', via: 'change' }),
    ]);
  });

  it('stays open when Book is tapped again while it is still leaving', async () => {
    const { user } = show(NO_GIFT);
    await ready();
    await user.click(bookButton());
    await user.keyboard('{Escape}');
    await user.click(bookButton());
    // Longer than the closed sheet was to stay: its leaving must not take the new one with it.
    await act(() => new Promise((resolve) => setTimeout(resolve, SHEET_LEAVE_MS + 100)));
    expect(review()).toBeInTheDocument();
    expect(sheet()).not.toHaveAttribute('inert');
    expect(behind()).toBe('open');
  });
});

// Intent: a job with no full postcode is still asked for the address before paying.
describe('the service address on Review and pay', () => {
  const NEEDS_ADDRESS = expressView({
    welcomeGift: undefined,
    serviceAddress: { needed: true, postcode: null },
  });
  const reviewSheet = () => screen.getByRole('dialog', { name: 'Review and pay' });
  const addressForm = () => within(reviewSheet()).getByRole('form', { name: 'Where’s the job?' });

  it('asks for the address on the sheet, then offers the card, without messaging us', async () => {
    const { user, api, paid } = show(NEEDS_ADDRESS);
    await ready('£54');
    await user.click(bookButton());
    const form = addressForm();
    // No way to pay until the address is on record: the foot's one button saves it.
    expect(within(reviewSheet()).queryByRole('button', { name: /by card/ })).toBeNull();
    const line1 = within(form).getByLabelText('Address line 1');
    const line2 = within(form).getByLabelText(/Address line 2/);
    const town = within(form).getByLabelText('Town or city');
    const postcode = within(form).getByLabelText('Postcode');
    expect(line1).toHaveAttribute('autocomplete', 'address-line1');
    expect(line2).toHaveAttribute('autocomplete', 'address-line2');
    expect(town).toHaveAttribute('autocomplete', 'address-level2');
    expect(postcode).toHaveAttribute('autocomplete', 'postal-code');
    expect(postcode).toHaveValue('');
    expect(line1).toHaveValue('');

    await user.click(within(reviewSheet()).getByRole('button', { name: 'Save address' }));
    expect(line1).toHaveAttribute('aria-invalid', 'true');
    expect(form).toHaveTextContent('Enter the first line of the address.');
    expect(form).toHaveTextContent('Enter the town or city.');
    expect(line1).toHaveFocus();
    expect(api.addresses).toEqual([]);

    await user.type(line1, '7 Fiction Row');
    await user.type(town, 'Nottingham');
    await user.type(postcode, 'NG1 1AA');
    await user.click(within(reviewSheet()).getByRole('button', { name: 'Save address' }));
    await waitFor(() => expect(within(reviewSheet()).queryByRole('form')).toBeNull());
    expect(api.addresses).toEqual([{ line1: '7 Fiction Row', town: 'Nottingham', postcode: 'NG1 1AA' }]);
    await user.click(within(reviewSheet()).getByRole('button', { name: 'Pay £54 by card' }));
    await waitFor(() => expect(paid).toEqual([PAY_URL]));
  });

  it('says what is wrong with the postcode, here and when the quote was priced elsewhere', async () => {
    const { user, api } = show(NEEDS_ADDRESS);
    await ready();
    await user.click(bookButton());
    const form = addressForm();
    await user.type(within(form).getByLabelText('Address line 1'), '7 Fiction Row');
    await user.type(within(form).getByLabelText('Town or city'), 'Nottingham');
    const postcode = within(form).getByLabelText('Postcode');
    await user.clear(postcode);
    await user.type(postcode, 'NG1');
    await user.click(within(reviewSheet()).getByRole('button', { name: 'Save address' }));
    expect(form).toHaveTextContent('Enter the full postcode, like NG1 1AA.');
    expect(api.addresses).toEqual([]);

    await user.clear(postcode);
    await user.type(postcode, 'NG7 2RD');
    api.refuseAddress = 'address_outside_quote';
    await user.click(within(reviewSheet()).getByRole('button', { name: 'Save address' }));
    expect(await within(form).findByText(/outside the area your quote was priced for/)).toHaveAttribute(
      'id',
      postcode.getAttribute('aria-describedby'),
    );
    expect(within(reviewSheet()).queryByRole('button', { name: /by card/ })).toBeNull();
  });

  it('shows the wallet on the sheet only once the address is on record', async () => {
    const wallet = fakeWallet('apple');
    const { user, api } = show(NEEDS_ADDRESS, { wallet });
    await ready();
    expect(wallet.starts).toEqual([]);
    await user.click(bookButton());
    const form = addressForm();
    expect(wallet.starts).toEqual([]);
    await user.type(within(form).getByLabelText('Address line 1'), '7 Fiction Row');
    await user.type(within(form).getByLabelText('Town or city'), 'Nottingham');
    await user.type(within(form).getByLabelText('Postcode'), 'NG1 1AA');
    await user.click(within(reviewSheet()).getByRole('button', { name: 'Save address' }));
    await waitFor(() => expect(wallet.handlers).not.toBeNull());
    // The wallet is offered for the sheet's own amount, with no visit days.
    expect(wallet.starts[0]).toMatchObject({ visitDays: false });
    expect(api.interactions).toContainEqual(
      expect.objectContaining({ name: 'wallet_shown', wallet: 'apple' }),
    );
    // The wallet's button first, then the card as the quieter way.
    expect(within(reviewSheet()).getByRole('button', { name: 'Pay £54 by card' })).toHaveClass('ex-card-btn');
  });

  it('asks for the address on the sheet when the checkout says it is still needed', async () => {
    const { user, api } = show(NO_GIFT);
    await ready();
    api.refuse = 'service_address_required';
    await user.click(bookButton());
    await user.click(screen.getByRole('button', { name: /by card/ }));
    expect(await within(reviewSheet()).findByRole('form', { name: 'Where’s the job?' })).toBeInTheDocument();
    expect(screen.queryByText(/message us with the full service address/i)).toBeNull();
  });
});

// Intent: piece 3 of the approved checkout plan. Typing lists addresses to pick from, a pick fills a form
// she can still edit, typing by hand is always on offer, and a booking never depends on the search.
describe('searching for the address', () => {
  const SEARCHABLE = expressView({
    welcomeGift: undefined,
    serviceAddress: { needed: true, postcode: 'NG1 1AA', search: true },
  });
  const sheet = () => screen.getByRole('dialog', { name: 'Review and pay' });
  const form = () => within(sheet()).getByRole('form', { name: 'Where’s the job?' });
  const box = () => within(form()).getByRole('combobox', { name: 'Search near NG1 1AA' });
  const line1 = () => within(form()).getByLabelText('Address line 1');
  const save = () => within(sheet()).getByRole('button', { name: 'Save address' });

  async function asked(api: FakeApi = fakeApi(SEARCHABLE)) {
    const shown = show(SEARCHABLE, { api });
    await ready();
    await shown.user.click(bookButton());
    return shown;
  }

  it('fills the form from a picked suggestion, and saves only what she then confirms', async () => {
    const { user, api } = await asked();
    expect(within(form()).queryByLabelText('Address line 1')).toBeNull();
    await user.type(box(), '7 Fic');
    const list = await within(form()).findByRole('listbox', { name: 'Addresses' });
    expect(within(list).getAllByRole('option')).toHaveLength(2);
    // Google's words sit with its suggestions.
    expect(within(list.parentElement!).getByText('Google Maps')).toHaveAttribute('translate', 'no');
    // One ask once she stops typing, not one a letter.
    expect(api.searches.map((search) => search.input)).toEqual(['7 Fic']);

    await user.click(within(list).getByRole('option', { name: /7 Fiction Row/ }));
    expect(await within(form()).findByText('Check the address, then save it.')).toHaveFocus();
    expect(api.picks).toEqual([{ id: 'place-fiction-row-7', session: api.searches[0]!.session }]);
    expect(line1()).toHaveValue('7 Fiction Row');
    expect(within(form()).getByLabelText('Town or city')).toHaveValue('Nottingham');
    expect(within(form()).getByLabelText('Postcode')).toHaveValue('NG1 1AA');
    expect(api.addresses).toEqual([]);

    await user.type(within(form()).getByLabelText(/Address line 2/), 'Flat 2');
    await user.click(save());
    await waitFor(() => expect(within(sheet()).queryByRole('form')).toBeNull());
    expect(api.addresses).toEqual([
      { line1: '7 Fiction Row', line2: 'Flat 2', town: 'Nottingham', postcode: 'NG1 1AA' },
    ]);
    expect(JSON.stringify(api.interactions)).not.toMatch(/Fic|Nottingham|NG1|place-/);
  });

  it('picks from the keyboard, and Escape closes the list but not the sheet', async () => {
    const { user, api } = await asked();
    await user.type(box(), '9 Fic');
    await within(form()).findByRole('listbox', { name: 'Addresses' });
    await user.keyboard('{Escape}');
    expect(within(form()).queryByRole('listbox')).toBeNull();
    expect(sheet()).toBeInTheDocument();
    await user.type(box(), 't');
    await within(form()).findByRole('listbox', { name: 'Addresses' });
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(within(form()).getByRole('option', { name: /9 Fiction Row/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await user.keyboard('{Enter}');
    await waitFor(() => expect(api.picks.map((pick) => pick.id)).toEqual(['place-fiction-row-9']));
    expect(api.addresses).toEqual([]);
  });

  it('offers typing by hand from the start, keeping what she typed, and the way back', async () => {
    const { user, api } = await asked();
    await user.type(box(), '7 Fiction Row');
    await user.click(within(form()).getByRole('button', { name: 'Enter address by hand' }));
    expect(line1()).toHaveValue('7 Fiction Row');
    expect(within(form()).queryByRole('combobox')).toBeNull();
    await user.type(within(form()).getByLabelText('Town or city'), 'Nottingham');
    await user.click(within(form()).getByRole('button', { name: 'Search for the address instead' }));
    expect(box()).toHaveFocus();
    await user.click(within(form()).getByRole('button', { name: 'Enter address by hand' }));
    await user.click(save());
    await waitFor(() => expect(within(sheet()).queryByRole('form')).toBeNull());
    expect(api.addresses).toEqual([{ line1: '7 Fiction Row', town: 'Nottingham', postcode: 'NG1 1AA' }]);
  });

  it('brings the fields up, saving nothing, when Save is pressed on the search alone', async () => {
    const { user, api } = await asked();
    await user.click(save());
    expect(line1()).toHaveFocus();
    expect(line1()).not.toHaveAttribute('aria-invalid', 'true');
    expect(api.addresses).toEqual([]);
  });

  it('shows the typed form under a search that found nothing', async () => {
    const fake = fakeApi(SEARCHABLE);
    fake.client.addressSearch = async () => ({ suggestions: [] });
    const { user } = await asked(fake);
    await user.type(box(), 'Nowhere Lane');
    expect(await within(form()).findByText('No address found. Type it below.')).toBeInTheDocument();
    expect(line1()).toBeInTheDocument();
    expect(box()).toHaveValue('Nowhere Lane');
  });

  it('hands over to the typed form when the search does not answer, and she can still pay', async () => {
    const fake = fakeApi(SEARCHABLE);
    fake.client.addressSearch = async () => {
      throw new QuoteFailure(503, 'search_unavailable');
    };
    const { user, api } = await asked(fake);
    await user.type(box(), '7 Fiction Row');
    await waitFor(() => expect(line1()).toHaveFocus());
    expect(line1()).toHaveValue('7 Fiction Row');
    expect(within(form()).queryByRole('combobox')).toBeNull();
    expect(within(form()).queryByRole('button', { name: /Search for the address/ })).toBeNull();
    await user.type(within(form()).getByLabelText('Town or city'), 'Nottingham');
    await user.click(save());
    expect(await within(sheet()).findByRole('button', { name: /by card/ })).toBeInTheDocument();
    expect(api.addresses).toHaveLength(1);
  });

  it('leaves her to finish the form when a picked address cannot be fetched', async () => {
    const fake = fakeApi(SEARCHABLE);
    fake.client.addressPick = async () => {
      throw new QuoteFailure(503, 'search_unavailable');
    };
    const { user } = await asked(fake);
    await user.type(box(), '7 Fic');
    await user.click(await within(form()).findByRole('option', { name: /7 Fiction Row/ }));
    expect(
      await within(form()).findByText('We could not fill all of that in. Please finish it here.'),
    ).toBeInTheDocument();
    expect(line1()).toHaveValue('7 Fiction Row');
    expect(within(form()).getByLabelText('Town or city')).toHaveValue('');
    expect(within(form()).getByLabelText('Postcode')).toHaveValue('NG1 1AA');
  });

  it('searches on the booked screen too, and offers none where the API offers none', async () => {
    const booked = expressView({
      state: 'accepted',
      dates: [],
      priceLockedUntil: null,
      welcomeGift: undefined,
      serviceOptions: undefined,
      serviceAddress: { needed: true, postcode: 'NG1 1AA', search: true },
      booking: { days: ['2026-10-14'], slot: 'pm', paidPence: 5_400, balancePence: 12_600, invoiceUrl: null },
    });
    const first = show(booked, { returned: true });
    const screenOf = await screen.findByRole('dialog', { name: 'You’re booked, Priya' });
    await first.user.type(within(screenOf).getByRole('combobox', { name: 'Search near NG1 1AA' }), '7 Fic');
    await first.user.click(await within(screenOf).findByRole('option', { name: /7 Fiction Row/ }));
    await first.user.click(await within(screenOf).findByRole('button', { name: 'Save address' }));
    expect(await screen.findByText('Thanks, we have your address.')).toBeInTheDocument();
    cleanup();

    const typed = { ...booked, serviceAddress: { needed: true, postcode: 'NG1 1AA' } };
    show(typed, { returned: true });
    const plain = await screen.findByRole('dialog', { name: 'You’re booked, Priya' });
    expect(within(plain).queryByRole('combobox')).toBeNull();
    expect(within(plain).getByLabelText('Address line 1')).toBeInTheDocument();
  });

  // After paying: the extras she has not taken go on the balance, and another job opens her chat.
  describe('offers after payment', () => {
    const OFFERED = expressView({
      state: 'accepted',
      dates: [],
      priceLockedUntil: null,
      welcomeGift: undefined,
      serviceOptions: undefined,
      booking: { days: ['2026-10-14'], slot: 'pm', paidPence: 5_400, balancePence: 12_600, invoiceUrl: null },
      extrasToAdd: [
        {
          option: 'photo_report',
          label: 'Photo report',
          summary: 'Before and after photos of the work.',
          pricePence: 1_500,
        },
        {
          option: 'key_collection',
          label: 'Key collection',
          summary: 'We collect the keys.',
          pricePence: 2_500,
        },
      ],
      addJobPath: 'https://wa.me/447700900123?text=Hi%2C%20I%20have%20another%20job',
    });

    it('adds the extras she ticks to what she pays after the job, and keeps offering the rest', async () => {
      const { api, user } = show(OFFERED, { returned: true });
      const booked = await screen.findByRole('dialog', { name: 'You’re booked, Priya' });
      expect(
        within(booked).getByText('Added to what you pay after the job. Nothing more to pay now.'),
      ).toBeInTheDocument();
      expect(within(booked).getByRole('button', { name: 'Pick an extra to add' })).toBeDisabled();
      await user.click(within(booked).getByRole('button', { name: 'Add Photo report' }));
      await user.click(within(booked).getByRole('button', { name: 'Add to my visit · +£15 after the job' }));
      expect(api.extras).toEqual([{ options: ['photo_report'] }]);
      expect(await within(booked).findByText('Added. You pay £15 more after the job.')).toBeInTheDocument();
      expect(within(booked).queryByRole('button', { name: /Photo report/ })).toBeNull();
      expect(within(booked).getByRole('button', { name: 'Add Key collection' })).toBeInTheDocument();
    });

    it('says why when the extras cannot be added, and keeps them on offer', async () => {
      const { api, user } = show(OFFERED, { returned: true });
      const booked = await screen.findByRole('dialog', { name: 'You’re booked, Priya' });
      api.refuse = 'not_booked';
      await user.click(within(booked).getByRole('button', { name: 'Add Key collection' }));
      await user.click(within(booked).getByRole('button', { name: 'Add to my visit · +£25 after the job' }));
      expect(await within(booked).findByRole('alert')).toHaveTextContent(
        'It is too late to add extras to this visit.',
      );
      expect(within(booked).getByRole('button', { name: 'Remove Key collection' })).toBeInTheDocument();
    });

    it('lists the extras suited to her kind of customer, and keeps the rest one tap away under More extras', async () => {
      const suited = expressView({
        ...OFFERED,
        quote: {
          ...OFFERED.quote!,
          presentation: { ...OFFERED.quote!.presentation, extrasAfterPayment: ['key_collection'] },
        },
      });
      const { user } = show(suited, { returned: true });
      const booked = await screen.findByRole('dialog', { name: 'You’re booked, Priya' });
      const more = within(booked).getByText('More extras').closest('details')!;
      expect(more).not.toHaveAttribute('open');
      expect(
        within(more).getByRole('button', { name: 'Add Photo report', hidden: true }),
      ).toBeInTheDocument();
      expect(within(booked).queryByText('More extras', { selector: 'details > summary' })).not.toBeNull();
      expect(more.contains(within(booked).getByRole('button', { name: 'Add Key collection' }))).toBe(false);
      await user.click(within(booked).getByText('More extras'));
      await user.click(within(booked).getByRole('button', { name: 'Add Photo report' }));
      expect(
        within(booked).getByRole('button', { name: 'Add to my visit · +£15 after the job' }),
      ).toBeEnabled();
    });

    it('opens her chat from Add another job, and offers no extras once none is left', async () => {
      const none = expressView({ ...OFFERED, extrasToAdd: undefined });
      show(none, { returned: true });
      const booked = await screen.findByRole('dialog', { name: 'You’re booked, Priya' });
      expect(within(booked).getByRole('link', { name: 'Add another job' })).toHaveAttribute(
        'href',
        OFFERED.addJobPath,
      );
      expect(within(booked).queryByText('Add to your visit · optional')).toBeNull();
    });
  });
});

describe('only one yellow button at any time (section 9)', () => {
  it('has one on the quote, one in the grown bar and one on the review sheet', async () => {
    const { user } = show();
    await ready();
    expect(yellowButtons()).toBe(1);
    await user.click(within(bar()).getByRole('button', { name: 'Change' }));
    expect(yellowButtons()).toBe(1);
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await user.click(bookButton());
    expect(screen.getByRole('dialog', { name: 'Review and pay' })).toBeInTheDocument();
    expect(yellowButtons()).toBe(1);
    expect(screen.queryByRole('region', { name: 'Book and pay' })).toBeNull();
  });

  it('draws "Message us" in outline, so nothing else on the page is filled like Book', async () => {
    show();
    await ready();
    expect(screen.getByRole('link', { name: 'Message us' }).className).not.toMatch(/bg-\[#7DB00E\]/);
  });
});

it('reports interactions once per displayed version', async () => {
  const { api, queries, user } = show(NO_GIFT);
  await ready();
  await user.click(within(bar()).getByRole('button', { name: 'Change' }));
  const first = NO_GIFT.quote!.versionId;
  const next = '00000000-0000-4000-8000-000000000123';
  api.page = expressView({ ...NO_GIFT, quote: { ...NO_GIFT.quote!, versionId: next } });
  await act(async () => {
    await queries.invalidateQueries({ queryKey: ['quote'] });
  });
  await user.click(within(bar()).getByRole('button', { name: 'Done' }));
  await user.click(within(bar()).getByRole('button', { name: 'Change' }));
  for (const versionId of [first, next]) {
    expect(
      api.interactions.filter((i) => i.name === 'quote_opened' && i.versionId === versionId),
    ).toHaveLength(1);
    expect(
      api.interactions.filter((i) => i.name === 'panel_opened' && i.versionId === versionId),
    ).toHaveLength(1);
  }
});

/**
 * Intent: each step from Book to payment, and any refusal or error on the way, is recorded, so a
 * booking lost on the way shows its cause. The API records its own refusals; the page records the
 * steps, and the failures only it can see.
 */
describe('the record from Book to payment', () => {
  /** What the page reports from the Book button on, in order, the quote version left off. */
  const FROM_BOOK = new Set([
    'book_tapped',
    'book_blocked',
    'review_shown',
    'review_left',
    'address_asked',
    'address_invalid',
    'address_saved',
    'pay_tapped',
    'wallet_cancelled',
    'payment_waiting',
    'payment_resumed',
    'payment_cancel_tapped',
    'payment_returned',
    'payment_left',
    'payment_unconfirmed',
    'page_error',
  ]);
  const steps = (api: FakeApi) =>
    api.interactions
      .filter((interaction) => FROM_BOOK.has(interaction.name))
      .map(({ versionId: _versionId, ...step }) => step);
  const sheet = () => screen.getByRole('dialog', { name: 'Review and pay' });
  const unreachable = async (): Promise<never> => {
    throw new QuoteFailure(0, 'unreachable');
  };

  it('has Review and pay opened, each way out of it, and the tap on pay by card', async () => {
    const { user, api, paid } = show(NO_GIFT);
    await ready();
    await user.click(bookButton());
    await user.click(within(sheet()).getByRole('button', { name: 'Change' }));
    await user.keyboard('{Escape}');
    await user.click(bookButton());
    await user.keyboard('{Escape}');
    await user.click(bookButton());
    await user.click(within(sheet()).getByRole('button', { name: /by card/ }));
    await waitFor(() => expect(paid).toEqual([PAY_URL]));
    expect(steps(api)).toEqual([
      { name: 'book_tapped' },
      { name: 'review_shown' },
      { name: 'review_left', via: 'change' },
      { name: 'review_left', via: 'close' },
      { name: 'pay_tapped', method: 'card' },
    ]);
  });

  it('has the missing day that kept Book from Review and pay', async () => {
    const { user, api } = show(
      expressView({ welcomeGift: undefined }, { variation: { defaultDay: 'required' } }),
    );
    await ready();
    await user.click(bookButton());
    expect(steps(api)).toEqual([{ name: 'book_tapped' }, { name: 'book_blocked', reason: 'day' }]);
  });

  it('has a price that never arrived, and Book held back by it', async () => {
    const fake = fakeApi(NO_GIFT);
    fake.client.price = unreachable;
    const { user, api } = show(NO_GIFT, { api: fake });
    await ready();
    await user.click(screen.getAllByRole('button', { name: /save it for another visit/i }).at(-1)!);
    await waitFor(() =>
      expect(steps(api)).toEqual([{ name: 'page_error', at: 'price', reason: 'unreachable' }]),
    );
    await user.click(bookButton());
    expect(steps(api).slice(1)).toEqual([
      { name: 'book_tapped' },
      { name: 'book_blocked', reason: 'pricing' },
    ]);
  });

  it('has the address asked for, the field sent back, and the save, but never what was typed', async () => {
    const { user, api } = show(
      expressView({ welcomeGift: undefined, serviceAddress: { needed: true, postcode: 'NG1 1AA' } }),
    );
    await ready();
    await user.click(bookButton());
    await user.click(within(sheet()).getByRole('button', { name: 'Save address' }));
    await user.type(within(sheet()).getByLabelText('Address line 1'), '7 Fiction Row');
    await user.type(within(sheet()).getByLabelText('Town or city'), 'Nottingham');
    await user.click(within(sheet()).getByRole('button', { name: 'Save address' }));
    await waitFor(() => expect(within(sheet()).queryByRole('form')).toBeNull());
    expect(steps(api)).toEqual([
      { name: 'book_tapped' },
      { name: 'review_shown' },
      { name: 'address_asked' },
      { name: 'address_invalid', field: 'line1' },
      { name: 'address_saved' },
    ]);
    expect(JSON.stringify(api.interactions)).not.toMatch(/Fiction Row|Nottingham|NG1/);
  });

  it('has an address save that got no answer', async () => {
    const view = expressView({
      welcomeGift: undefined,
      serviceAddress: { needed: true, postcode: 'NG1 1AA' },
    });
    const fake = fakeApi(view);
    fake.client.serviceAddress = unreachable;
    const { user, api } = show(view, { api: fake });
    await ready();
    await user.click(bookButton());
    await user.type(within(sheet()).getByLabelText('Address line 1'), '7 Fiction Row');
    await user.type(within(sheet()).getByLabelText('Town or city'), 'Nottingham');
    await user.click(within(sheet()).getByRole('button', { name: 'Save address' }));
    await waitFor(() =>
      expect(steps(api)).toContainEqual({ name: 'page_error', at: 'address', reason: 'unreachable' }),
    );
    expect(steps(api).map((step) => step.name)).not.toContain('address_saved');
  });

  it.each([
    [0, 'unreachable', 'unreachable'],
    [0, 'unexpected_answer', 'unexpected_answer'],
    // A gateway's own page, not the API's answer.
    [502, 'error', 'unexpected_answer'],
    // The API's refusals and failures are the API's to record.
    [409, 'slot_unavailable', null],
    [500, 'internal', null],
  ] as const)(
    'has a card checkout that answered %i %s only if the API cannot',
    async (status, code, reason) => {
      const fake = fakeApi(NO_GIFT);
      fake.client.checkout = async () => {
        throw new QuoteFailure(status, code);
      };
      const { user, api } = show(NO_GIFT, { api: fake });
      await ready();
      await user.click(bookButton());
      await user.click(within(sheet()).getByRole('button', { name: /by card/ }));
      await screen.findByRole('alert');
      expect(steps(api).filter((step) => step.name === 'page_error')).toEqual(
        reason ? [{ name: 'page_error', at: 'checkout', reason }] : [],
      );
    },
  );

  it('has the wallet opened, cancelled, and a payment it could not take', async () => {
    const wallet = fakeWallet('apple');
    const { api } = show(NO_GIFT, { wallet });
    await ready('£54');
    await onSheet(wallet);
    act(() => void wallet.handlers!.onClick('apple'));
    act(() => wallet.handlers!.onCancel());
    act(() => void wallet.handlers!.onClick('apple'));
    await act(async () => wallet.handlers!.onFailed('Your card was declined.'));
    await waitFor(() => expect(api.cancels).toBe(1));
    expect(steps(api)).toEqual([
      { name: 'book_tapped' },
      { name: 'review_shown' },
      { name: 'pay_tapped', method: 'wallet' },
      { name: 'wallet_cancelled' },
      { name: 'page_error', at: 'wallet', reason: 'wallet_failed' },
    ]);
    expect(JSON.stringify(api.interactions)).not.toContain('declined.');
  });

  it('has a wallet payment stopped because the price moved', async () => {
    const wallet = fakeWallet('apple');
    const { api } = show(NO_GIFT, { wallet });
    await ready('£54');
    await onSheet(wallet);
    api.walletAmount = 5_500;
    act(() => void wallet.handlers!.onClick('apple'));
    await act(async () => {
      await wallet.handlers!.onApprove(undefined);
    });
    expect(steps(api)).toContainEqual({ name: 'page_error', at: 'wallet', reason: 'price_moved' });
  });

  const IN_PROGRESS = expressView({
    welcomeGift: undefined,
    checkout: {
      day: '2026-10-14',
      slot: 'am',
      paymentOption: 'deposit_then_balance',
      amountPence: 5400,
      payUrl: '#pay',
      holdExpiresAt: '2026-10-06T10:15:00Z',
    },
  });

  it.each(['express', 'live'] as const)(
    'has the payment in progress seen, resumed and cancelled on the %s page',
    async (arm) => {
      const view = expressView(IN_PROGRESS, { variation: { page: arm } });
      const fake = fakeApi(view);
      fake.client.cancel = unreachable;
      const { user, api } = show(view, { api: fake });
      await user.click(await screen.findByRole('link', { name: /Finish paying/ }));
      await user.click(screen.getByRole('button', { name: /Cancel this payment/ }));
      await screen.findByText(/could not cancel/i);
      expect(steps(api)).toEqual([
        { name: 'payment_waiting' },
        { name: 'payment_resumed' },
        { name: 'payment_cancel_tapped' },
        { name: 'page_error', at: 'cancel', reason: 'unreachable' },
      ]);
    },
  );

  it('has a return from the payment page, and the wait for the money given up', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { api } = show(NO_GIFT, { returned: true });
      await screen.findByRole('dialog', { name: 'No payment received yet' });
      await waitFor(() => expect(steps(api)).toEqual([{ name: 'payment_returned' }]));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_001);
      });
      expect(steps(api)).toEqual([{ name: 'payment_returned' }, { name: 'payment_unconfirmed' }]);
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });

  it('has a return from the card page by its back link, without paying', async () => {
    const { api } = show(IN_PROGRESS, { left: true });
    await screen.findByRole('region', { name: 'Your payment' });
    await waitFor(() => expect(steps(api)).toEqual([{ name: 'payment_waiting' }, { name: 'payment_left' }]));
  });

  it('has the pay button on the page that was live before, and a checkout that got no answer', async () => {
    const view = expressView({ welcomeGift: undefined }, { variation: { page: 'live' } });
    const fake = fakeApi(view);
    fake.client.checkout = unreachable;
    const { user, api } = show(view, { api: fake });
    await screen.findByRole('heading', { name: 'When suits you?' });
    await user.click(screen.getByRole('button', { name: /Wed 14 Oct/ }));
    await user.click(await screen.findByRole('button', { name: /· pay £/ }));
    // Its pay button is that page's Book too: the founder's week counts Book tapped from it.
    await waitFor(() =>
      expect(steps(api)).toEqual([
        { name: 'book_tapped' },
        { name: 'pay_tapped', method: 'card' },
        { name: 'page_error', at: 'checkout', reason: 'unreachable' },
      ]),
    );
  });
});

describe('booked', () => {
  const ACCEPTED = expressView({
    state: 'accepted',
    dates: [],
    priceLockedUntil: null,
    welcomeGift: undefined,
    serviceOptions: undefined,
    booking: { days: ['2026-10-14'], slot: 'pm', paidPence: 5_400, balancePence: 12_600, invoiceUrl: null },
  });

  it.each(['return', 'wallet', 'uncertain'])(
    'shows payment received without a booking when the slot was taken: %s',
    async (path) => {
      const undated = expressView({
        ...ACCEPTED,
        booking: { ...ACCEPTED.booking!, days: [], slot: null },
      });
      if (path === 'return') show(undated, { returned: true });
      else {
        const wallet = fakeWallet('apple');
        const { api } = show(NO_GIFT, { wallet });
        await ready('£54');
        await onSheet(wallet);
        act(() => void wallet.handlers!.onClick('apple'));
        await act(async () => {
          await wallet.handlers!.onApprove(undefined);
        });
        api.page = undated;
        await act(async () => {
          if (path === 'wallet') wallet.handlers!.onPaid(null);
          else wallet.handlers!.onFailed(null);
        });
      }
      expect(await screen.findByRole('heading', { name: 'We have your payment' })).toBeInTheDocument();
      expect(
        screen.getByText(/The date you chose was taken while your payment went through/),
      ).toBeInTheDocument();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(
        screen.queryByText(/You’re booked|Alex is coming|Your date is held|Booking confirmed/),
      ).toBeNull();
      expect(screen.queryByRole('link', { name: 'Add to calendar' })).toBeNull();
    },
  );

  it.each([false, true])(
    'polls an uncertain wallet payment until the booking lands, first read fails: %s',
    async (firstReadFails) => {
      const wallet = fakeWallet('apple');
      const { api } = show(NO_GIFT, { wallet });
      await ready('£54');
      await onSheet(wallet);
      act(() => {
        wallet.handlers!.onClick('apple');
      });
      await act(async () => {
        await wallet.handlers!.onApprove(undefined);
      });
      api.page = expressView({
        ...NO_GIFT,
        checkout: {
          day: '2026-10-14',
          slot: 'am',
          paymentOption: 'deposit_then_balance',
          amountPence: 5400,
          payUrl: PAY_URL,
          holdExpiresAt: '2026-10-06T10:15:00Z',
          wallet: true,
        },
      });
      const view = api.client.view;
      let reads = 0;
      api.client.view = async () => {
        reads += 1;
        if (firstReadFails && reads === 1) throw new QuoteFailure(503, 'unavailable');
        return view();
      };
      await act(async () => wallet.handlers!.onFailed(null));
      if (firstReadFails) {
        await waitFor(() => expect(reads).toBe(1));
        expect(screen.getByRole('alert')).toHaveTextContent(
          'We could not confirm your payment. We are checking its status.',
        );
      } else expect(await screen.findByRole('alert')).toHaveTextContent('Your payment is still in progress');
      api.page = ACCEPTED;
      expect(
        await screen.findByRole('dialog', { name: 'You’re booked, Priya' }, { timeout: 8000 }),
      ).toHaveTextContent('Paid £54 deposit');
      expect(screen.queryByRole('alert')).toBeNull();
      expect(reads).toBeGreaterThanOrEqual(2);
      expect(api.cancels).toBe(1);
    },
  );

  it('says it is confirming until the API has the booking, then that it is booked', async () => {
    const wallet = fakeWallet('apple');
    const { api } = show(NO_GIFT, { wallet });
    await ready('£54');
    await onSheet(wallet);
    act(() => void wallet.handlers!.onClick('apple'));
    await act(async () => {
      await wallet.handlers!.onApprove(undefined);
    });
    act(() => wallet.handlers!.onPaid(null));
    const waiting = await screen.findByRole('dialog', { name: 'Confirming your payment' });
    expect(waiting).toHaveTextContent('Your chosen visit');
    expect(waiting).not.toHaveTextContent(/is coming|Booked for|Your date is held|payment is in|Paid £/);
    expect(waiting).toHaveTextContent('Wed 14 Oct · Alex confirms the time');
    expect(waiting).not.toHaveTextContent(/You’re booked/);
    api.page = ACCEPTED;
    await act(async () => {
      await api.client.view();
    });
    cleanup();
    show(ACCEPTED, { returned: true, api });
    const booked = await screen.findByRole('dialog', { name: 'You’re booked, Priya' });
    expect(booked).toHaveTextContent('Paid £54 deposit · £126 after the job');
    expect(booked).toHaveTextContent('Alex is coming');
    expect(booked).toHaveTextContent('Booking confirmed');
    expect(booked).toHaveTextContent('Your date is held and your payment is in.');
    expect(booked).toHaveTextContent('Booked for Wed 14 Oct, afternoon');
    expect(booked).toHaveTextContent('Wed 14 Oct, afternoon');
    expect(within(booked).getByRole('link', { name: 'Add to calendar' })).toBeInTheDocument();
    expect(within(booked).getByRole('link', { name: /Message us on WhatsApp/ })).toBeInTheDocument();
    expect(booked).not.toHaveTextContent(/receipt on WhatsApp|Check your WhatsApp/);
  });

  // Intent (the captain, Dec 2026): a same-day visit can be booked; a visit today is already inside
  // the 24 hours a free move needs, so its booked screen promises none.
  it('promises a free move only for a visit after today', async () => {
    show(ACCEPTED, { returned: true });
    const later = await screen.findByRole('dialog', { name: 'You’re booked, Priya' });
    expect(later).toHaveTextContent('Move it free up to 24 hours before.');
    cleanup();

    show(expressView({ ...ACCEPTED, booking: { ...ACCEPTED.booking!, days: ['2026-10-06'] } }), {
      returned: true,
    });
    const today = await screen.findByRole('dialog', { name: 'You’re booked, Priya' });
    expect(today).toHaveTextContent('Booked for Tue 6 Oct, afternoon');
    expect(today).not.toHaveTextContent('Move it free');
  });

  it('shows no payment claims for an unpaid return and offers the quote', async () => {
    const { user } = show(NO_GIFT, { returned: true });
    const waiting = await screen.findByRole('dialog', { name: 'No payment received yet' });
    expect(waiting).toHaveTextContent('No payment has reached us for this quote yet');
    expect(waiting).not.toHaveTextContent(
      /You’re booked|Booking confirmed|date is held|payment is in|is coming|Booked for|Paid £|payment is going through/,
    );
    await user.click(within(waiting).getByRole('button', { name: 'Back to my quote' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(bar()).toBeInTheDocument();
  });

  it('shows a checkout as a chosen visit while its payment is being confirmed', async () => {
    show(
      expressView({
        welcomeGift: undefined,
        checkout: {
          day: '2026-10-14',
          slot: 'pm',
          paymentOption: 'deposit_then_balance',
          amountPence: 5400,
          payUrl: PAY_URL,
          holdExpiresAt: '2026-10-06T10:15:00Z',
          wallet: true,
        },
      }),
      { returned: true },
    );
    const waiting = await screen.findByRole('dialog', { name: 'Confirming your payment' });
    expect(waiting).toHaveTextContent('We are confirming your payment');
    expect(waiting).toHaveTextContent('Your chosen visit');
    expect(waiting).toHaveTextContent('Wed 14 Oct, afternoon');
    expect(waiting).not.toHaveTextContent(
      /You’re booked|Booking confirmed|date is held|payment is in|is coming|Booked for|Paid £/,
    );
  });

  it('removes confirmation claims after the two-minute wait', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const wallet = fakeWallet('apple');
      show(NO_GIFT, { wallet });
      await ready();
      await onSheet(wallet);
      act(() => wallet.handlers!.onPaid(null));
      await screen.findByRole('dialog', { name: 'Confirming your payment' });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120001);
      });
      const waiting = screen.getByRole('dialog', { name: 'No payment received yet' });
      expect(waiting).toHaveTextContent('Your payment has not reached us yet');
      expect(waiting).not.toHaveTextContent(
        /Your chosen visit|You’re booked|Booking confirmed|date is held|payment is in|is coming|Booked for|Paid £/,
      );
      expect(within(waiting).getByRole('button', { name: 'Back to my quote' })).toBeInTheDocument();
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });

  it('greets a customer back from the card page the same way, and steps aside for the booking', async () => {
    const { user } = show(ACCEPTED, { returned: true });
    const booked = await screen.findByRole('dialog', { name: 'You’re booked, Priya' });
    await user.click(within(booked).getByRole('button', { name: 'See my booking' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('region', { name: "You're booked" })).toBeInTheDocument();
  });

  it('does not say "booked" again to a customer back from paying the balance of a finished job', async () => {
    const { api } = show(expressView({ ...ACCEPTED, visit: 'done' }), { returned: true });
    await waitFor(() => expect(document.querySelector('.ex-skeleton')).toBeNull());
    await waitFor(() =>
      expect(api.interactions).toContainEqual(expect.objectContaining({ name: 'quote_opened' })),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows a paid quote without the booked screen on a later visit', async () => {
    show(ACCEPTED);
    expect(await screen.findByRole('region', { name: "You're booked" })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

// Intent: payment needs only a full postcode, so the booked page asks for the address first. A
// wallet's billing address is one suggestion, saved only on a tap.
describe('the address on the booked page', () => {
  const NEEDS_ADDRESS = expressView({
    state: 'accepted',
    dates: [],
    priceLockedUntil: null,
    welcomeGift: undefined,
    serviceOptions: undefined,
    serviceAddress: { needed: true, postcode: 'NG1 1AA' },
    booking: { days: ['2026-10-14'], slot: 'pm', paidPence: 5_400, balancePence: 12_600, invoiceUrl: null },
  });
  const ASKS = 'One thing left: where’s the job?';
  const BILLING = {
    wallet: 'apple',
    line1: '7 Fiction Row',
    town: 'Nottingham',
    postcode: 'NG1 1AA',
  } as const;

  async function paidByWallet(billing: Parameters<NonNullable<FakeWallet['handlers']>['onPaid']>[0]) {
    const wallet = fakeWallet('apple');
    const shown = show(NO_GIFT, { wallet });
    await ready('£54');
    await onSheet(wallet);
    act(() => void wallet.handlers!.onClick('apple'));
    await act(async () => {
      await wallet.handlers!.onApprove(undefined);
    });
    shown.api.page = NEEDS_ADDRESS;
    await act(async () => wallet.handlers!.onPaid(billing));
    const booked = await screen.findByRole('dialog', { name: 'You’re booked, Priya' });
    return { ...shown, booked };
  }

  it('asks on the booked screen, once, and thanks her when it is saved', async () => {
    const { user, api } = show(NEEDS_ADDRESS, { returned: true });
    const booked = await screen.findByRole('dialog', { name: 'You’re booked, Priya' });
    const form = within(booked).getByRole('form', { name: ASKS });
    expect(screen.getAllByRole('form', { name: ASKS, hidden: true })).toHaveLength(1);
    expect(within(form).getByLabelText('Postcode')).toHaveValue('NG1 1AA');
    expect(within(form).getByLabelText('Address line 1')).toHaveValue('');

    await user.type(within(form).getByLabelText('Address line 1'), '7 Fiction Row');
    await user.type(within(form).getByLabelText('Town or city'), 'Nottingham');
    await user.click(within(form).getByRole('button', { name: 'Save address' }));
    expect(await screen.findByText('Thanks, we have your address.')).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: ASKS, hidden: true })).toBeNull();
    expect(api.addresses).toEqual([{ line1: '7 Fiction Row', town: 'Nottingham', postcode: 'NG1 1AA' }]);
    expect(api.interactions.map((i) => i.name)).toEqual(
      expect.arrayContaining(['address_asked', 'address_saved']),
    );
  });

  it('still asks on the booking page behind the booked screen', async () => {
    const { user } = show(NEEDS_ADDRESS, { returned: true });
    const booked = await screen.findByRole('dialog', { name: 'You’re booked, Priya' });
    await user.click(within(booked).getByRole('button', { name: 'See my booking' }));
    expect(await screen.findByRole('form', { name: ASKS })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('puts the form first when her link is reopened, and does not say nothing is left to do', async () => {
    show(NEEDS_ADDRESS);
    const form = await screen.findByRole('form', { name: ASKS });
    const confirmation = screen.getByRole('region', { name: "You're booked" });
    expect(form.compareDocumentPosition(confirmation)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(confirmation).toHaveTextContent('All confirmed, Priya.');
    expect(confirmation).not.toHaveTextContent('Nothing more to do');
  });

  it('offers the wallet’s billing address as a suggestion and saves it only on a tap', async () => {
    const { user, api, booked } = await paidByWallet(BILLING);
    expect(booked).toHaveTextContent('Use the address from Apple Pay');
    expect(booked).toHaveTextContent('7 Fiction Row, Nottingham, NG1 1AA');
    expect(within(booked).getByLabelText('Address line 1')).toHaveValue('');
    expect(api.addresses).toEqual([]);
    await user.click(within(booked).getByRole('button', { name: 'Use' }));
    expect(await screen.findByText('Thanks, we have your address.')).toBeInTheDocument();
    expect(api.addresses).toEqual([{ line1: '7 Fiction Row', town: 'Nottingham', postcode: 'NG1 1AA' }]);
  });

  it('offers no billing address from outside the quoted area', async () => {
    const { api, booked } = await paidByWallet({ ...BILLING, postcode: 'NG7 2RD' });
    expect(within(booked).getByRole('form', { name: ASKS })).toBeInTheDocument();
    expect(booked).not.toHaveTextContent('Use the address from');
    expect(api.addresses).toEqual([]);
  });
});

describe('the page that was live before (A/B test 1)', () => {
  it('is shown to a link in that arm of the page test', async () => {
    const { api } = show(expressView({ welcomeGift: undefined }, { variation: { page: 'live' } }));
    expect(await screen.findByRole('heading', { name: 'When suits you?' })).toBeInTheDocument();
    expect(
      within(screen.getByRole('contentinfo')).getByRole('link', { name: 'Privacy notice' }),
    ).toHaveAttribute('href', PRIVACY_NOTICE_PATH);
    expect(screen.queryByRole('region', { name: 'Book and pay' })).toBeNull();
    expect(api.opens).toBe(1);
    await waitFor(() =>
      expect(api.interactions).toContainEqual(expect.objectContaining({ name: 'quote_opened' })),
    );
  });

  // Intent: the founder's week counts Book tapped from what the page records.
  it('records a Book tap from its sticky bar', async () => {
    // The bar appears once the price card has scrolled off the top. jsdom lays nothing out and
    // cannot scroll, so both are stood in for.
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      top: -1,
      bottom: 0,
      left: 0,
      right: 0,
      width: 0,
      height: 0,
      x: 0,
      y: -1,
    } as DOMRect);
    Element.prototype.scrollIntoView = () => undefined;
    try {
      const { api } = show(expressView({ welcomeGift: undefined }, { variation: { page: 'live' } }));
      await screen.findByRole('heading', { name: 'When suits you?' });
      fireEvent.scroll(window);
      const action = await screen.findByRole('button', { name: 'Approve and pay' });
      const tapped = () => api.interactions.filter((i) => i.name === 'book_tapped');
      expect(tapped()).toEqual([]);
      fireEvent.click(action);
      expect(tapped()).toHaveLength(1);
    } finally {
      rect.mockRestore();
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
  });

  it('still shows an expired quote, which was not redesigned', async () => {
    show(expressView({ state: 'expired', canRefresh: true, dates: [], welcomeGift: undefined }));
    expect((await screen.findAllByText(/refresh/i)).length).toBeGreaterThan(0);
    expect(screen.queryByRole('region', { name: 'Book and pay' })).toBeNull();
  });
});

/** The persona presets of the handoff's section 5, in the directives the API keeps for a quote. */
const PRESETS: Record<string, Partial<QuotePagePresentation>> = {
  baseline: {},
  landlord: { leadWith: 'scope_certainty', detail: 'concise', tone: 'plain', showProof: ['invoice_records'] },
  mess: { leadWith: 'inclusions', tone: 'reassuring', concernAnswers: ['disruption'] },
  urgent: { leadWith: 'timing', detail: 'concise', tone: 'plain', concernAnswers: ['timing'] },
  first: {
    leadWith: 'inclusions',
    detail: 'detailed',
    tone: 'reassuring',
    concernAnswers: ['vetting'],
    showProof: ['vetting'],
  },
  payer: { payerNote: 'confirm_payer', concernAnswers: ['scope_certainty', 'materials'] },
  // HAO-1096 part 2: the two worries, answered from the guarantee's own promises.
  workmanship: { concernAnswers: ['workmanship'] },
  reliability: { concernAnswers: ['reliability'] },
};
const VARIATIONS: Partial<QuotePageVariation>[] = [
  {},
  { barTheme: 'light' },
  { defaultDay: 'required' },
  { barTheme: 'light', defaultDay: 'required' },
];

/** Load, choose the same visit, book and pay by card: what the page showed and what it asked for. */
async function journey(page: View) {
  const { user, api, paid } = show(page);
  await ready();
  if (page.express!.variation.defaultDay === 'required') {
    await user.click(bookButton());
    await user.click(calDay(/Wed 14 Oct/));
    await user.click(screen.getByRole('button', { name: 'Done' }));
  }
  await waitFor(() => expect(within(bar()).getByText('Wed 14')).toBeInTheDocument());
  await waitFor(() => expect(bookButton()).toBeEnabled());
  const shown = { total: total(), today: today() };
  await user.click(bookButton());
  const sheet = screen.getByRole('dialog', { name: 'Review and pay' });
  const receipt = within(sheet).getByRole('region', { name: 'Your price' }).textContent;
  const foot = sheet.querySelector('.ex-sheet-foot')!.textContent;
  await user.click(within(sheet).getByRole('button', { name: /by card/ }));
  await waitFor(() => expect(paid).toEqual([PAY_URL]));
  expect(screen.queryByRole('alert')).toBeNull();
  const result = { ...shown, receipt, foot, request: api.checkouts[0], prices: api.prices };
  cleanup();
  return result;
}

describe('pricing is identical across every presentation variation (section 4)', () => {
  it('uses resolved presentation dates after an add-on removes the first day', async () => {
    const page = expressView(
      { welcomeGift: undefined },
      { presentation: { leadWith: 'timing', concernAnswers: ['timing'] } },
    );
    const api = fakeApi(page);
    const price = api.client.price!;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    api.client.price = async (request) => {
      if (request.options?.length) await pending;
      const answer = await price(request);
      if (!request.options?.length) return answer;
      return {
        ...answer,
        dates: answer.dates!.filter((day) => day.day >= '2026-10-14'),
        dateTiers: answer.dateTiers!.map((tier) => ({
          ...tier,
          days: tier.days.filter((day) => day.day >= '2026-10-14'),
        })),
      };
    };
    const { user } = show(page, { api });
    await ready();
    expect(screen.getByText('Soonest: Mon 12 Oct')).toBeInTheDocument();
    expect(screen.getByText('The soonest date is Mon 12 Oct.')).toBeInTheDocument();
    await user.click(within(bar()).getByRole('button', { name: 'Change' }));
    await user.click(screen.getByRole('button', { name: 'Add Photo report' }));
    expect(screen.queryByText(/Soonest:/)).toBeNull();
    expect(screen.queryByText(/The soonest date is/)).toBeNull();
    expect(screen.queryByText(/Days Alex is nearby:/)).toBeNull();
    await act(async () => {
      release();
      await pending;
    });
    expect(await screen.findByText('Soonest: Wed 14 Oct')).toBeInTheDocument();
    expect(screen.getByText('The soonest date is Wed 14 Oct.')).toBeInTheDocument();
    expect(screen.queryByText(/Mon 12 Oct/)).toBeNull();
  });

  it('uses the kept job count in both presentation blocks after a job is removed', async () => {
    const page = expressView(
      { welcomeGift: undefined },
      { presentation: { leadWith: 'inclusions', concernAnswers: ['disruption'] } },
    );
    const api = fakeApi(page);
    const price = api.client.price!;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    api.client.price = async (request) => {
      if (request.declined?.length) await pending;
      return price(request);
    };
    const { user } = show(page, { api });
    await ready();
    expect(screen.getByText('All 3 jobs in one visit')).toBeInTheDocument();
    expect(screen.getByText('All 3 jobs are done in one visit.')).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: /another visit/i }).at(-1)!);
    expect(screen.queryByText(/All [23] jobs/)).toBeNull();
    await act(async () => {
      release();
      await pending;
    });
    expect(await screen.findByText('All 2 jobs in one visit')).toBeInTheDocument();
    expect(screen.getByText('All 2 jobs are done in one visit.')).toBeInTheDocument();
    expect(screen.queryByText(/All 3 jobs/)).toBeNull();
  });

  it('selects current server prices for every choice surface and hides them while repricing', async () => {
    const page = expressView({ welcomeGift: undefined }, { presentation: PRESETS.urgent! });
    const api = fakeApi(page);
    const price = api.client.price!;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    api.client.price = async (request) => {
      if (request.options?.length) await pending;
      return price(request);
    };
    const wallet = fakeWallet('apple');
    const { user } = show(page, { api, wallet });
    await ready();
    expect(screen.getByText('Days Alex is nearby: from £180')).toBeInTheDocument();
    await user.click(within(bar()).getByRole('button', { name: 'Change' }));
    await user.click(screen.getByRole('button', { name: 'Add Photo report' }));
    expect(total()).toBe('…');
    expect(screen.queryByText('Days Alex is nearby: from £180')).toBeNull();
    expect(screen.queryByText('Need it sooner? Priority, £237')).toBeNull();
    expect(calDay(/Wed 14 Oct, Alex is nearby/)).not.toHaveAccessibleName(/£/);
    expect(screen.queryByRole('radio', { name: /£/ })).toBeNull();
    // While it is repriced, Book cannot open Review and pay, where the wallet is.
    expect(screen.queryByRole('dialog', { name: 'Review and pay' })).toBeNull();
    await act(async () => {
      release();
      await pending;
    });
    const answer = priceOf(page, { tier: 'flex', options: ['photo_report'] });
    await waitFor(() => expect(total()).toBe(pounds(answer.totalPence)));
    const flex = answer.dateTiers!.find((tier) => tier.tier === 'flex')!;
    const priority = answer.dateTiers!.find((tier) => tier.tier === 'priority')!;
    const relax = answer.dateTiers!.find((tier) => tier.tier === 'relax')!;
    expect(screen.getByText(`Days Alex is nearby: from ${pounds(flex.totalPence)}`)).toBeInTheDocument();
    expect(screen.getByText(`Need it sooner? Priority, ${pounds(priority.totalPence)}`)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Priority/ })).toHaveTextContent(pounds(priority.totalPence));
    expect(screen.getByRole('button', { name: /Let us pick/ })).toHaveTextContent(pounds(relax.totalPence));
    expect(calDay(/Wed 14 Oct, Alex is nearby/)).toHaveAccessibleName(new RegExp(pounds(flex.totalPence)));
    expect(today()).toBe(pounds(answer.deposit.duePence));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await onSheet(wallet);
    let sheet: ReturnType<NonNullable<typeof wallet.handlers>['onClick']> = null;
    act(() => {
      sheet = wallet.handlers!.onClick('apple');
    });
    const option = answer.serviceOptions!.find((option) => option.option === 'photo_report')!;
    expect(sheet!.lineItems).toEqual([
      { name: '3 jobs, standard price', amount: 19900 },
      { name: 'Photo report', amount: option.pricePence },
      { name: 'Flexible day saving', amount: -answer.discountPence },
      { name: 'Due after the job', amount: -answer.deposit.balancePence },
    ]);
    act(() => wallet.handlers!.onCancel());
    // The sheet the wallet was opened from reads the same price back.
    const receipt = within(screen.getByRole('dialog', { name: 'Review and pay' })).getByRole('region', {
      name: 'Your price',
    });
    expect(receipt).toHaveTextContent(`Photo report${pounds(option.pricePence)}`);
    expect(receipt).toHaveTextContent(`Total${pounds(answer.totalPence)}`);
  });

  const proof = {
    proof: { invoice_records: 'An invoice for every job.', vetting: 'Every handyman is ID-checked.' },
  };

  it('shows the same total, deposit and balance, and books the same thing, under every preset and variation', async () => {
    const baseline = await journey(expressView(proof));
    expect(baseline.total).toBe(pounds(FLEX_WITH_GIFT.totalPence));
    expect(baseline.today).toBe(pounds(FLEX_WITH_GIFT.deposit.duePence));
    expect(baseline.request).toEqual({
      paymentOption: 'deposit_then_balance',
      tier: 'flex',
      days: ['2026-10-14'],
      gift: GIFT_BATH,
    });
    for (const [name, presentation] of Object.entries(PRESETS))
      for (const variation of VARIATIONS) {
        const got = await journey(expressView(proof, { presentation, variation }));
        const label = `${name} ${JSON.stringify(variation)}`;
        expect({ label, total: got.total, today: got.today }).toEqual({
          label,
          total: baseline.total,
          today: baseline.today,
        });
        expect({ label, receipt: got.receipt, foot: got.foot }).toEqual({
          label,
          receipt: baseline.receipt,
          foot: baseline.foot,
        });
        expect({ label, request: got.request }).toEqual({ label, request: baseline.request });
      }
  }, 120_000);

  it('never sends a presentation or a variation to the API’s pricing', async () => {
    const got = await journey(
      expressView(proof, { presentation: PRESETS.landlord!, variation: { barTheme: 'light' } }),
    );
    for (const asked of got.prices)
      expect(Object.keys(asked).sort()).toEqual(expect.not.arrayContaining(['presentation', 'variation']));
    expect(Object.keys(got.request!).sort()).toEqual(['days', 'gift', 'paymentOption', 'tier']);
  });

  it('answers done properly and turning up in the guarantee’s own words, and nothing of price', async () => {
    show(expressView(proof, { presentation: PRESETS.workmanship! }));
    await ready();
    const put = screen.getByText('Done properly').parentElement!;
    expect(put).toHaveTextContent(
      'Not right? We put it right free. Tell us within 12 months of the job and we come back at no charge.',
    );
    cleanup();
    show(expressView(proof, { presentation: PRESETS.reliability! }));
    await ready();
    const turn = screen.getByText('Turning up').parentElement!;
    expect(turn).toHaveTextContent(
      'If we cancel, you get it all back. If we ever have to cancel, you get a full refund of your deposit.',
    );
    expect(turn.textContent).not.toMatch(/£|\d+%/);
  });

  it('changes only words: each preset leads and answers differently, on the same quote', async () => {
    show(expressView(proof, { presentation: PRESETS.landlord! }));
    await ready();
    expect(screen.getByText('Your price is fixed')).toBeInTheDocument();
    expect(screen.getByText('An invoice for every job.')).toBeInTheDocument();
    cleanup();
    show(expressView(proof, { presentation: PRESETS.urgent! }));
    await ready();
    expect(screen.getByText('When Alex can come')).toBeInTheDocument();
    expect(screen.getByText('Soonest: Mon 12 Oct')).toBeInTheDocument();
    cleanup();
    // A proof the business has not written is never claimed.
    show(expressView({}, { presentation: PRESETS.first! }));
    await ready();
    expect(screen.queryByText(/ID-checked/)).toBeNull();
    cleanup();
    show(expressView(proof, { presentation: PRESETS.payer! }));
    await ready();
    expect(screen.getByRole('button', { name: 'Share this quote' })).toBeInTheDocument();
  });

  // The approved payer-name plan: a quote in someone else's name is there to be sent to them.
  it('offers to share a quote that has a payer’s name on it', async () => {
    show(expressView(proof));
    await ready();
    expect(screen.queryByRole('button', { name: 'Share this quote' })).toBeNull();
    cleanup();
    show(expressView({ ...proof, payerNamed: true }));
    await ready();
    expect(screen.getByRole('button', { name: 'Share this quote' })).toBeInTheDocument();
  });
});

describe('every variation completes loading → Book → paid with no errors (section 9)', () => {
  it.each(Object.keys(PRESETS))('%s', async (name) => {
    const got = await journey(expressView({}, { presentation: PRESETS[name]! }));
    expect(got.request).toMatchObject({ tier: 'flex', days: ['2026-10-14'] });
  });
});

// A link the API names no arm for opens the baseline, which is the price-first page.
it('keeps the baseline’s variation when the API names none', async () => {
  show({ ...EXPRESS_VIEW, express: undefined });
  await screen.findByRole('heading', { name: 'Hi Priya, here is your fixed price' });
  expect(bar()).toHaveAttribute('data-theme', QUOTE_PAGE_BASELINE.barTheme);
});

describe('the job detail and what booking means', () => {
  const STEPS = [
    'Isolate water: turn off the supply at the valve under the sink',
    'Fit new cartridge: swap the worn cartridge for a new one',
    'Test and tidy: check for drips and clear away',
  ];
  const detailed = (trust?: View['trust']) =>
    expressView({
      welcomeGift: undefined,
      trust,
      quote: {
        ...EXPRESS_VIEW.quote!,
        lines: EXPRESS_VIEW.quote!.lines.map((line, index) =>
          index === 0
            ? {
                ...line,
                steps: STEPS,
                assumptions: ['The isolation valve works'],
                notIncluded: ['A new tap'],
              }
            : line,
        ),
      },
    });

  it('shows what we’ll do as bullets fading down the list, with the conditions in a closed Details fold', async () => {
    const { user } = show(detailed());
    await ready();
    const jobs = screen.getByRole('list', { name: 'The jobs on your quote' });
    // The steps are always shown, without a tap.
    const what = within(jobs).getByRole('list', { name: 'What we’ll do' });
    const items = within(what).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(within(what).getByText('Isolate water:').tagName).toBe('STRONG');
    // A gradient down the bullets: the first full white, each after it softer, the last softest.
    expect(items[0]!.style.color).toContain('var(--white) 100%');
    expect(items[1]!.style.color).toContain('var(--white) 50%');
    expect(items[2]!.style.color).toContain('var(--white) 0%');
    // What the price assumes and what is not included wait, closed, in one Details fold.
    const details = within(jobs).getByRole('button', { name: /^Details for Fix the dripping kitchen tap/ });
    expect(details).toHaveTextContent('Details');
    expect(details).toHaveAttribute('aria-expanded', 'false');
    expect(jobs).not.toHaveTextContent('Priced assuming');
    expect(within(jobs).queryByRole('list', { name: /^Not included/ })).toBeNull();
    await user.click(details);
    expect(details).toHaveAttribute('aria-expanded', 'true');
    const fold = document.getElementById(details.getAttribute('aria-controls')!)!;
    expect(
      within(fold).getByRole('list', { name: 'Priced assuming: The isolation valve works' }),
    ).toBeVisible();
    expect(within(fold).getByRole('list', { name: 'Not included: A new tap' })).toBeVisible();
    // The steps come first; the fold sits under them.
    const text = jobs.textContent!;
    expect(text.indexOf('What we’ll do')).toBeLessThan(text.indexOf('Details'));
    await user.click(details);
    expect(jobs).not.toHaveTextContent('Priced assuming');
    // A job with no conditions has no fold.
    expect(within(jobs).getAllByRole('button', { name: /^Details for/ })).toHaveLength(1);
  });

  it('says what booking means as three icons, the insurer from the business’s own cover', async () => {
    const { user } = show(
      detailed({
        insured: '£5M public liability',
        insurance: {
          insurer: 'Example Mutual',
          validFrom: '2026-01-01',
          validUntil: '2027-01-01',
          limits: ['Public liability £5M'],
        },
      }),
    );
    await ready();
    const protection = screen.getByRole('region', { name: 'Handy booking protection' });
    expect(protection).toHaveTextContent('What booking through Handy Services means');
    const promises = within(protection).getAllByRole('listitem');
    expect(promises.map((item) => item.textContent)).toEqual([
      'Fixed priceFixed price, agreed before we start',
      'Handy GuaranteeNot right? We fix it free for 12 months',
      'Insured£5M insured, underwritten by Example Mutual',
    ]);
    expect(protection.querySelectorAll('svg.lucide')).toHaveLength(4); // three icons and the fold's chevron
    // The full words stay one tap away.
    const more = within(protection).getByRole('button', { name: 'Read more' });
    const legal = within(protection).getByText(/Your legal rights still apply/);
    expect(legal).not.toBeVisible();
    await user.click(more);
    expect(legal).toBeVisible();
    expect(legal).toHaveTextContent('put it right at no charge within 12 months of the job');
    expect(within(protection).getByRole('button', { name: 'Read less' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it('words the cover from what the business set, and nothing more', () => {
    const policy = { validFrom: '2026-01-01', validUntil: '2027-01-01', limits: ['£2m public liability'] };
    expect(insuredWords({ insured: '£2M public liability', insurance: { ...policy, insurer: 'AXA' } })).toBe(
      '£2M insured, underwritten by AXA',
    );
    expect(insuredWords({ insurance: { ...policy, insurer: 'AXA' } })).toBe(
      '£2M insured, underwritten by AXA',
    );
    expect(insuredWords({ insured: 'Public liability insured' })).toBe('Public liability insured');
    expect(insuredWords({ rating: '4.9 from 212 reviews' })).toBeNull();
    expect(insuredWords(undefined)).toBeNull();
  });

  it('never claims insurance the business has not set', async () => {
    show(detailed());
    await ready();
    const protection = screen.getByRole('region', { name: 'Handy booking protection' });
    const promises = within(protection).getAllByRole('listitem');
    expect(promises).toHaveLength(2);
    expect(protection).not.toHaveTextContent(/insured|underwritten/i);
  });
});

/**
 * The captain's report: the total at the top did not equal the lines under it. The list is a
 * receipt: the jobs, every extra and saving, and a total that is the big number.
 */
describe('the list adds up to the total', () => {
  const penceOf = (text: string) => {
    const sign = text.startsWith('−') ? -1 : 1;
    return sign * Math.round(parseFloat(text.replace(/[^\d.]/g, '')) * 100);
  };
  /** Every amount the list shows above its Total: the job prices, then the rows between the jobs and the total. */
  const listed = () => {
    const price = screen.getByRole('region', { name: 'Your price' });
    const jobs = within(price).getByRole('list', { name: 'The jobs on your quote' });
    // A job crossed off keeps its price on screen, struck through and marked Saved: it is not in the total.
    const kept = [...jobs.querySelectorAll(':scope > li')].filter((li) => !li.textContent!.includes('Saved'));
    const amounts = kept.map((li) =>
      penceOf(
        [...li.querySelectorAll('span')].find((span) => /^£[\d,.]+$/.test(span.textContent ?? ''))!
          .textContent!,
      ),
    );
    const extras = within(price).queryByRole('list', { name: 'Also in your price' });
    if (extras)
      amounts.push(
        ...[...extras.querySelectorAll('li')].map((li) => penceOf(li.lastElementChild!.textContent!)),
      );
    const totalRow = [...price.querySelectorAll('div')].find((d) =>
      ['Total', 'This visit'].includes(d.firstElementChild?.textContent ?? ''),
    );
    return {
      sum: amounts.reduce((a, b) => a + b, 0),
      listTotal: penceOf(totalRow!.lastElementChild!.textContent!),
    };
  };
  const addsUp = () => {
    const { sum, listTotal } = listed();
    expect(listTotal).toBe(penceOf(total()!));
    expect(sum).toBe(listTotal);
  };

  it('adds up on the nearby day Flex opens on, with its saving a minus line', async () => {
    show(NO_GIFT);
    await ready();
    addsUp();
    expect(screen.getByRole('list', { name: 'Also in your price' })).toHaveTextContent(
      'Flexible day saving−£19',
    );
  });

  it.each([
    ['Priority', /Priority/, 'Priority'],
    ['Let us pick', /Let us pick/, 'Let us pick saving'],
  ])('adds up when the customer chooses %s', async (_, button, row) => {
    const { user } = show(NO_GIFT);
    await ready();
    await user.click(within(bar()).getByRole('button', { name: 'Change' }));
    await user.click(screen.getByRole('button', { name: button }));
    await waitFor(() =>
      expect(screen.getByRole('list', { name: 'Also in your price' })).toHaveTextContent(row),
    );
    addsUp();
  });

  it('adds up on a picked day that carries a travel charge, and names the charge', async () => {
    const { user } = show(NO_GIFT);
    await ready();
    await user.click(within(bar()).getByRole('button', { name: 'Change' }));
    await user.click(calDay(/Mon 19 Oct/));
    await waitFor(() => expect(total()).toBe('£219'));
    addsUp();
    expect(screen.getByRole('list', { name: 'Also in your price' })).toHaveTextContent('Your chosen day£20');
  });

  it('adds up before any tap when every date carries a travel charge', async () => {
    const tiers = EXPRESS_VIEW.quote!.dateTiers.filter((t) => t.tier === 'pick_a_day');
    const banded = tiers.map((t) => ({
      ...t,
      totalPence: 19_900 + 1_500,
      routeBandPence: 1_500,
      days: t.days.map((day, at) => ({
        ...day,
        band: { kind: 'new_day' as const, pence: 1_500 + at * 500, label: `+£${15 + at * 5}` },
        totalPence: 19_900 + 1_500 + at * 500,
      })),
    }));
    show(
      expressView({
        welcomeGift: undefined,
        quote: { ...EXPRESS_VIEW.quote!, totalPence: 19_900, dateTiers: banded },
      }),
    );
    await screen.findByRole('heading', { name: 'Hi Priya,' });
    await waitFor(() => expect(total()).toBe('£214'));
    addsUp();
    expect(screen.getByRole('list', { name: 'Also in your price' })).toHaveTextContent(
      'Travel charge on the cheapest day£15',
    );
  });

  it('keeps adding up after an extra is added and after a job is crossed off', async () => {
    const { user } = show(NO_GIFT);
    await ready();
    await user.click(within(bar()).getByRole('button', { name: 'Change' }));
    await user.click(screen.getByRole('button', { name: 'Add Photo report' }));
    await waitFor(() =>
      expect(screen.getByRole('list', { name: 'Also in your price' })).toHaveTextContent('Photo report£15'),
    );
    addsUp();
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await user.click(screen.getByRole('button', { name: /Cross off Ease the sticking back door/ }));
    await waitFor(() => expect(screen.getByText('This visit')).toBeInTheDocument());
    await waitFor(() => addsUp());
  });

  // HAO-643: a payment in progress offers no tiers, so the list carries the rows of the visit being paid for.
  describe('while a payment is in progress', () => {
    const tierOf = (tier: string) => EXPRESS_VIEW.quote!.dateTiers.find((t) => t.tier === tier)!;
    const accepted = EXPRESS_VIEW.quote!.lines.map((l) => ({ ...l, answer: 'accepted' as const }));
    /** The page as the API sends it while she pays: answers fixed, no tiers or dates, the total charged. */
    const paying = (
      totalPence: number,
      price: QuoteCheckoutPrice,
      held: { day: string; slot: 'am' | 'pm' },
      lines: QuotePageLine[] = accepted,
    ) =>
      expressView({
        welcomeGift: undefined,
        dates: [],
        quote: { ...EXPRESS_VIEW.quote!, answerable: false, lines, totalPence, dateTiers: [] },
        checkout: {
          ...held,
          paymentOption: 'deposit_then_balance',
          amountPence: 6_000,
          payUrl: PAY_URL,
          holdExpiresAt: '2026-10-06T10:15:00Z',
          price,
        },
      });

    it.each([
      [
        'Priority',
        tierOf('priority').totalPence,
        { tier: 'priority' as const, label: tierOf('priority').label, discountPence: 0, premiumPence: 3_800 },
        { day: '2026-10-07', slot: 'am' as const },
        'Priority£38',
      ],
      [
        'Flex',
        tierOf('flex').totalPence,
        { tier: 'flex' as const, label: 'Flex', discountPence: tierOf('flex').discountPence },
        { day: '2026-10-14', slot: 'pm' as const },
        'Flexible day saving−£19',
      ],
      [
        'Let us pick',
        tierOf('relax').totalPence,
        { tier: 'relax' as const, label: 'Relax', discountPence: tierOf('relax').discountPence },
        { day: '2026-10-20', slot: 'am' as const },
        'Let us pick saving−£28',
      ],
      [
        'a Pick a Day date with a travel charge',
        tierOf('pick_a_day').totalPence + 2_000,
        { tier: 'pick_a_day' as const, label: 'Pick a Day', discountPence: 0, routeBandPence: 2_000 },
        { day: '2026-10-19', slot: 'am' as const },
        'Your chosen day£20',
      ],
    ])('adds up while %s is paid for, and names its row', async (_, totalPence, price, held, row) => {
      show(paying(totalPence, price, held));
      await screen.findByRole('link', { name: /Finish paying/ });
      expect(total()).toBe(pounds(totalPence));
      expect(screen.getByRole('list', { name: 'Also in your price' })).toHaveTextContent(row);
      addsUp();
    });

    it('adds up with a job crossed off and an extra added before paying', async () => {
      const [tap, shelves, door] = accepted;
      const photo = {
        ...tap!,
        key: 'service_option:photo_report',
        description: 'Photo report',
        pricePence: 1_500,
        serviceOption: 'photo_report' as const,
      };
      // Flex's tenth off the two jobs kept.
      const discountPence = 1_390;
      show(
        paying(
          tap!.pricePence + shelves!.pricePence + photo.pricePence - discountPence,
          { tier: 'flex', label: 'Flex', discountPence },
          { day: '2026-10-14', slot: 'pm' },
          [tap!, shelves!, { ...door!, answer: 'declined' }, photo],
        ),
      );
      await screen.findByRole('link', { name: /Finish paying/ });
      expect(screen.getByRole('list', { name: 'Also in your price' })).toHaveTextContent(
        'Flexible day saving−£13.90',
      );
      addsUp();
    });
  });

  it('shows materials as included in each job, and no Materials sum of its own', async () => {
    const view = expressView({
      welcomeGift: undefined,
      quote: {
        ...EXPRESS_VIEW.quote!,
        lines: EXPRESS_VIEW.quote!.lines.map((l, at) => (at === 0 ? { ...l, materialsPence: 1_300 } : l)),
      },
    });
    show(view);
    await ready();
    const price = screen.getByRole('region', { name: 'Your price' });
    expect(price).toHaveTextContent('Labour £58 · Materials £13 included');
    expect(price).not.toHaveTextContent(/Materials £13(?! included)/);
    expect(within(price).getByRole('region', { name: 'Materials' })).not.toHaveTextContent(/Materials £\d/);
  });
});

/**
 * Piece 3 of the quote page plan: three ways to book on the price card (Let us pick, Pick a day as
 * Recommended, Priority), extras before Book, and the steps after booking. The way is chosen on the
 * card, and Book names it.
 */
describe('three ways to book', () => {
  const THREE = expressView({ welcomeGift: undefined }, { ways: 'three_ways' });
  const waysGroup = () => screen.getByRole('radiogroup', { name: 'How would you like to book?' });
  const way = (name: RegExp) => within(waysGroup()).getByRole('radio', { name });

  it('offers the three ways at the API’s prices, with Pick a day recommended and chosen on arrival', async () => {
    show(THREE);
    await ready();
    expect(
      within(waysGroup())
        .getAllByRole('radio')
        .map((r) => r.textContent),
    ).toEqual([
      expect.stringMatching(/^Let us pick£171Save £9/),
      expect.stringMatching(/^RecommendedPick a day£180/),
      expect.stringMatching(/^Priority£237/),
    ]);
    expect(way(/Pick a day/)).toHaveAttribute('aria-checked', 'true');
    expect(way(/Let us pick/)).toHaveAttribute('aria-checked', 'false');
    expect(total()).toBe('£180');
    expect(within(bar()).getByRole('button', { name: 'Book Pick a day' })).toBeInTheDocument();
  });

  // HAO-824 q7: no day within Priority's reach shows it greyed, not missing.
  it('shows Priority greyed with the day it is full until, which books nothing', async () => {
    const view = expressView({ welcomeGift: undefined }, { ways: 'three_ways' });
    show({
      ...view,
      quote: { ...view.quote!, dateTiers: view.quote!.dateTiers.filter((t) => t.tier !== 'priority') },
    });
    await ready();
    const full = way(/Priority/);
    expect(full).toBeDisabled();
    expect(full).toHaveTextContent('Full until Mon 12 Oct');
    expect(full).not.toHaveTextContent('£');
    expect(way(/Pick a day/)).toHaveAttribute('aria-checked', 'true');
  });

  // HAO-611 piece 5: the way follows the customer's request, and what was read is never said.
  const advised = (
    wayAdvice: NonNullable<ReturnType<typeof expressView>['wayAdvice']>,
    set: Parameters<typeof expressView>[1] = {},
  ) => expressView({ welcomeGift: undefined, wayAdvice }, { ways: 'three_ways', ...set });

  it('opens an urgent customer on Priority, recommended, in either arm, and lets them change it', async () => {
    for (const defaultDay of ['preset', 'required'] as const) {
      const { user } = show(advised({ recommend: 'priority' }, { variation: { defaultDay } }));
      await ready();
      await waitFor(() => expect(total()).toBe('£237'));
      expect(way(/Priority/)).toHaveAttribute('aria-checked', 'true');
      expect(way(/Priority/)).toHaveTextContent('Recommended');
      expect(way(/Pick a day/)).not.toHaveTextContent('Recommended');
      expect(within(bar()).getByRole('button', { name: 'Book Priority' })).toBeInTheDocument();
      await user.click(way(/Pick a day/));
      await waitFor(() => expect(way(/Pick a day/)).toHaveAttribute('aria-checked', 'true'));
      expect(way(/Priority/)).toHaveAttribute('aria-checked', 'false');
      cleanup();
    }
  });

  it('opens a price-focused customer on Let us pick, recommended', async () => {
    show(advised({ recommend: 'let_us_pick' }));
    await ready();
    await waitFor(() => expect(total()).toBe('£171'));
    expect(way(/Let us pick/)).toHaveAttribute('aria-checked', 'true');
    expect(way(/Let us pick/)).toHaveTextContent('Recommended');
  });

  it('picks no way for the customer where the business has the ways off', async () => {
    show(advised({ recommend: 'priority' }, { ways: 'one_book' }));
    await ready();
    expect(total()).toBe('£180');
    expect(within(bar()).queryByRole('button', { name: 'Book Priority' })).toBeNull();
  });

  it('keeps an urgent customer on Priority while Handy’s price is read again for the jobs kept', async () => {
    const api = fakeApi(advised({ recommend: 'priority' }));
    const instant = picksView().instant!;
    const offered = picksView({
      instant: {
        ...instant,
        priority: { totalPence: 23_700, depositPence: 7_000, premiumPence: 4_700, through: '2026-10-08' },
      },
    });
    let answer: () => void = () => undefined;
    const kept = new Promise<void>((resolve) => (answer = resolve));
    const client = withPicks(api.client, offered);
    const read = client.picks!;
    client.picks = async (declined = []) => {
      if (declined.length) await kept;
      return read(declined);
    };
    const { user } = show(EXPRESS_VIEW, { api: { ...api, client } });
    await ready();
    const book = () => within(bar()).queryByRole('button', { name: 'Book Priority' });
    await waitFor(() => expect(book()).toBeInTheDocument());
    await user.click(screen.getAllByRole('button', { name: /^Cross off/ })[0]!);
    // The price for the jobs kept has answered; the read of what can still be booked has not.
    await waitFor(() => expect(total()).toMatch(/^£\d/));
    // The card shows one Book until the read answers; the bar still names the visit chosen.
    expect(bar()).toHaveTextContent('Within 48 hours');
    answer();
    await waitFor(() => expect(book()).toBeInTheDocument());
    expect(way(/Priority/)).toHaveAttribute('aria-checked', 'true');
  });

  it('shows no Priority box where the job is withheld, and names the soonest day', async () => {
    const view = advised({ recommend: 'priority', priorityWithheld: true, soonestDay: '2026-10-09' });
    show({
      ...view,
      quote: { ...view.quote!, dateTiers: view.quote!.dateTiers.filter((t) => t.tier !== 'priority') },
    });
    await ready();
    expect(within(waysGroup()).queryByRole('radio', { name: /Priority/ })).toBeNull();
    expect(way(/Pick a day/)).toHaveAttribute('aria-checked', 'true');
    expect(way(/Pick a day/)).toHaveTextContent('Recommended');
    expect(screen.getByText('Our soonest day is Fri 9 Oct')).toBeInTheDocument();
  });

  it('keeps today’s one Book where the business has the ways off', async () => {
    show(expressView({ welcomeGift: undefined }, { ways: 'one_book' }));
    await ready();
    expect(screen.queryByRole('radiogroup', { name: 'How would you like to book?' })).toBeNull();
    expect(screen.queryByRole('list', { name: 'What happens after you book' })).toBeNull();
    expect(within(bar()).getByRole('button', { name: 'Book' })).toBeInTheDocument();
  });

  it('moves the total, the receipt and Book to the way tapped, and back', async () => {
    const { user } = show(THREE);
    await ready();
    await user.click(way(/Priority/));
    await waitFor(() => expect(total()).toBe('£237'));
    expect(within(bar()).getByRole('button', { name: 'Book Priority' })).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Also in your price' })).toHaveTextContent('Priority');
    await user.click(way(/Let us pick/));
    await waitFor(() => expect(total()).toBe('£171'));
    expect(screen.getByRole('list', { name: 'Also in your price' })).toHaveTextContent('Let us pick saving');
    // Let us pick takes no day: the strip of days goes.
    expect(screen.queryByRole('list', { name: 'Pick a day' })).toBeNull();
    await user.click(way(/Pick a day/));
    await waitFor(() => expect(total()).toBe('£180'));
    expect(screen.getByRole('list', { name: 'Pick a day' })).toBeInTheDocument();
  });

  it('no longer shows a steps-after-booking list on the card (the captain removed it)', async () => {
    show(THREE);
    await ready();
    expect(screen.queryByRole('list', { name: 'What happens after you book' })).toBeNull();
  });

  // The founder's day-to-pick test: the page arrives with no day, so Pick a day's tap picks none.
  it('prices Pick a day at what its tap books where the customer must pick the day', async () => {
    const { user, api } = show(
      expressView({ welcomeGift: undefined }, { variation: { defaultDay: 'required' }, ways: 'three_ways' }),
    );
    await ready();
    const arrival = bar().textContent;
    const day = () => within(waysGroup()).getByRole('radio', { name: /Pick a day/ });
    const pickADay = EXPRESS_VIEW.quote!.dateTiers.find((tier) => tier.tier === 'pick_a_day')!.totalPence;
    expect(day()).toHaveTextContent(pounds(pickADay));
    await user.click(way(/Priority/));
    await waitFor(() => expect(total()).toBe('£237'));
    expect(day()).toHaveTextContent(pounds(pickADay));
    await user.click(day());
    // No day was picked for her: the bar reads as it did on arrival.
    await waitFor(() => expect(day()).toHaveAttribute('aria-checked', 'true'));
    expect(bar().textContent).toBe(arrival);
    expect(api.checkouts).toHaveLength(0);
  });

  it('keeps every way’s price and saving where its tap books it while another way is chosen', async () => {
    const { user } = show(THREE);
    await ready();
    const prices = () =>
      within(waysGroup())
        .getAllByRole('radio')
        .map((r) =>
          /^(?:Recommended)?(.*?)£(\d+)/
            .exec(r.textContent ?? '')
            ?.slice(1)
            .join(' £'),
        );
    const arrival = prices();
    await user.click(way(/Priority/));
    await waitFor(() => expect(total()).toBe('£237'));
    expect(prices()).toEqual(arrival);
    await user.click(way(/Let us pick/));
    await waitFor(() => expect(total()).toBe('£171'));
    expect(prices()).toEqual(arrival);
  });

  it('offers extras before Book, which move the total and go in the booking', async () => {
    const { user, api } = show(THREE);
    await ready();
    const before = total();
    await user.click(screen.getByRole('button', { name: 'Add Photo report' }));
    await waitFor(() => expect(total()).not.toBe(before));
    expect(screen.getByRole('list', { name: 'Also in your price' })).toHaveTextContent('Photo report£15');
    await user.click(bookButton());
    await user.click(screen.getByRole('button', { name: /by card/ }));
    expect(api.checkouts[0]).toMatchObject({ tier: 'flex', options: ['photo_report'] });
  });

  it('books the way chosen', async () => {
    const { user, api } = show(THREE);
    await ready();
    await user.click(way(/Let us pick/));
    await waitFor(() => expect(total()).toBe('£171'));
    await user.click(bookButton());
    await user.click(screen.getByRole('button', { name: /by card/ }));
    expect(api.checkouts[0]).toMatchObject({ tier: 'relax' });
  });

  it('shows no choice where the quote can book only one way', async () => {
    const onlyDays = EXPRESS_VIEW.quote!.dateTiers.filter((t) => t.tier === 'pick_a_day');
    show(
      expressView(
        { welcomeGift: undefined, quote: { ...EXPRESS_VIEW.quote!, dateTiers: onlyDays } },
        { ways: 'three_ways' },
      ),
    );
    await ready();
    expect(screen.queryByRole('radiogroup', { name: 'How would you like to book?' })).toBeNull();
    expect(within(bar()).getByRole('button', { name: 'Book' })).toBeInTheDocument();
  });
});

/**
 * The quote page redesign the founder approved from its preview: the price, the jobs, the ways to
 * book and Book first; who is coming in place of a handyman who "checked" the quote; each promise
 * once; what happens next and the move and cancel answers before paying. It is the `price_first` arm
 * of the page test, and the Express page above stays an arm a business can switch back to.
 */
describe('the price-first page', () => {
  const priceFirst = (over: Partial<View> = {}, set: Parameters<typeof expressView>[1] = {}) =>
    expressView(over, { ...set, variation: { ...set.variation, page: 'price_first' } });
  /** The price-first page is on screen and the API has priced the choice on it. */
  async function readyPriceFirst() {
    await screen.findByRole('heading', { name: 'Hi Priya, here is your fixed price' });
    await waitFor(() => expect(today()).toMatch(/^£\d/));
  }
  const card = () => screen.getByRole('region', { name: 'Your price' });
  const inOrder = (parts: Element[]) =>
    parts.every(
      (part, at) =>
        at === 0 || Boolean(parts[at - 1]!.compareDocumentPosition(part) & Node.DOCUMENT_POSITION_FOLLOWING),
    );
  const REVIEWS = {
    source: 'google',
    rating: 4.9,
    count: 134,
    url: 'https://maps.example.invalid/handy',
    reviews: [{ author: 'Jo P.', stars: 5, text: 'Left it tidy.', on: '2026-10-02' }],
  } satisfies NonNullable<View['reviews']>;
  const TEAM = [
    { firstName: 'Ada', role: 'Carpentry', photoUrl: 'https://api.example.invalid/t/1' },
    { firstName: 'Bo', role: 'Plastering', photoUrl: 'https://api.example.invalid/t/2' },
  ];
  const VIDEOS = [
    {
      wistiaId: 'aaaaaaaaa1',
      aspect: 1.5,
      posterUrl: 'https://fast.wistia.com/embed/medias/aaaaaaaaa1/swatch',
      caption: 'A customer on their kitchen',
    },
    {
      wistiaId: 'bbbbbbbbb2',
      aspect: 1,
      posterUrl: 'https://fast.wistia.com/embed/medias/bbbbbbbbb2/swatch',
      caption: 'A floor brought back',
    },
  ];
  const GALLERY = [
    {
      url: 'https://api.example.invalid/w/1',
      media: 'video',
      caption: 'A floor laid',
      real: true,
      posterUrl: 'https://api.example.invalid/i/1.webp',
    },
    { url: 'https://api.example.invalid/w/2', media: 'photo', caption: 'A retiled splashback' },
  ] as const;

  it('puts the total, the jobs, the ways to book and Book on the price card in that order, with one line of proof under Book', async () => {
    show(
      priceFirst(
        { welcomeGift: undefined, trust: { insured: '£2M public liability' }, reviews: REVIEWS },
        { ways: 'three_ways' },
      ),
    );
    await readyPriceFirst();
    const price = card();
    const proof = within(price).getByRole('list', { name: 'What stands behind this price' });
    expect(
      inOrder([
        screen.getByRole('heading', { name: 'Hi Priya, here is your fixed price' }),
        within(price).getByTestId('quote-total'),
        within(price).getByText('Fix the dripping kitchen tap'),
        within(price).getByRole('radiogroup', { name: 'How would you like to book?' }),
        within(price).getByRole('radiogroup', { name: 'How to pay' }),
        within(price).getByRole('button', { name: /^Book/ }),
        proof,
      ]),
    ).toBe(true);
    expect(price).toHaveTextContent('Includes VAT. It will not change on the day.');
    expect(
      within(proof)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Put right free for 12 months', '£2M insured', '4.9 from 134 Google reviews']);
    // The welcome is one line and the job: no photo slot, badge or rating above the price.
    const welcome = screen.getByRole('region', { name: 'Your quote' });
    expect(welcome.querySelector('img')).toBeNull();
    expect(welcome).toHaveTextContent('Hi Priya, here is your fixed price“Fix the tap and put up shelves”');
  });

  // Intent: the plan's first phone screen holds the total, the jobs and the ways to book, so a job
  // starts as its title and price, with its split and its steps a tap away.
  it('starts each job as its title and price, and opens it to the labour and materials split', async () => {
    const lines = EXPRESS_VIEW.quote!.lines;
    const { user } = show(
      priceFirst({
        welcomeGift: undefined,
        quote: {
          ...EXPRESS_VIEW.quote!,
          lines: [
            { ...lines[0]!, materialsPence: 1_300, steps: ['Isolate water: turn off the supply'] },
            ...lines.slice(1),
          ],
        },
      }),
    );
    await readyPriceFirst();
    const price = card();
    const tap = within(price).getByRole('button', { name: /^Fix the dripping kitchen tap/ });
    expect(tap).toHaveAttribute('aria-expanded', 'false');
    expect(price).not.toHaveTextContent('Labour');
    expect(price).not.toHaveTextContent('tap to read');
    await user.click(tap);
    expect(tap).toHaveAttribute('aria-expanded', 'true');
    expect(price).toHaveTextContent('Labour £58 · Materials £13 included');
  });

  it('comes to the same total and deposit as the Express page for the same quote', async () => {
    show(NO_GIFT);
    await ready('£54');
    expect(total()).toBe('£180');
    cleanup();
    show(priceFirst({ welcomeGift: undefined }));
    await readyPriceFirst();
    await waitFor(() => expect(today()).toBe('£54'));
    expect(total()).toBe('£180');
  });

  it('books from the card’s own Book, which names the day and what is paid now', async () => {
    const { user, api, paid } = show(priceFirst({ welcomeGift: undefined }));
    await readyPriceFirst();
    await user.click(await within(card()).findByRole('button', { name: 'Book Wed 14 Oct · pay £54 now' }));
    const sheet = screen.getByRole('dialog', { name: 'Review and pay' });
    await user.click(within(sheet).getByRole('button', { name: /by card/ }));
    await waitFor(() => expect(paid).toEqual([PAY_URL]));
    expect(api.checkouts[0]).toMatchObject({
      tier: 'flex',
      days: ['2026-10-14'],
      paymentOption: 'deposit_then_balance',
    });
    expect(api.interactions.filter((step) => step.name === 'book_tapped')).toHaveLength(1);
  });

  it('takes paying in full on the card, and says the steps for it', async () => {
    const { user, api, paid } = show(priceFirst({ welcomeGift: undefined }));
    await readyPriceFirst();
    const steps = () =>
      within(screen.getByRole('region', { name: 'What happens after you book' }))
        .getAllByRole('listitem')
        .map((step) => step.textContent);
    expect(steps()).toEqual([
      'Step 1: Your deposit books the day you chose.',
      'Step 2: The evening before, we message you who is coming and when to expect them.',
      'Step 3: When the job is done you see the photos, then pay the rest.',
    ]);
    await user.click(
      within(within(card()).getByRole('radiogroup', { name: 'How to pay' })).getByRole('radio', {
        name: /in full/,
      }),
    );
    expect(steps()).toEqual([
      'Step 1: Your payment books the day you chose.',
      'Step 2: The evening before, we message you who is coming and when to expect them.',
      'Step 3: When the job is done you see the photos of the finished work.',
    ]);
    await user.click(await within(card()).findByRole('button', { name: 'Book Wed 14 Oct · pay £175 now' }));
    await user.click(
      within(screen.getByRole('dialog', { name: 'Review and pay' })).getByRole('button', { name: /by card/ }),
    );
    await waitFor(() => expect(paid).toEqual([PAY_URL]));
    expect(api.checkouts[0]).toMatchObject({ paymentOption: 'pay_in_full' });
  });

  it('says we tell her the day when she lets us pick it', async () => {
    const { user } = show(priceFirst({ welcomeGift: undefined }, { ways: 'three_ways' }));
    await readyPriceFirst();
    await user.click(
      within(screen.getByRole('radiogroup', { name: 'How would you like to book?' })).getByRole('radio', {
        name: /Let us pick/,
      }),
    );
    await waitFor(() => expect(total()).toBe('£171'));
    expect(
      within(screen.getByRole('region', { name: 'What happens after you book' })).getAllByRole('listitem')[0],
    ).toHaveTextContent(
      `Step 1: Your deposit books your visit. We tell you the day at least ${FLEXIBLE_DAY_NOTICE_HOURS} hours before.`,
    );
    expect(within(card()).getByRole('button', { name: 'Book · pay £51 now' })).toBeInTheDocument();
  });

  it('names who is coming with the team beside him, and nowhere says a handyman checked the quote', async () => {
    show(priceFirst({ welcomeGift: undefined, team: TEAM }));
    await readyPriceFirst();
    expect(document.body).not.toHaveTextContent(/Checked by|Looked over your job|has checked your quote/i);
    const who = screen.getByRole('region', { name: 'Who is coming' });
    expect(within(who).getByRole('heading', { name: 'Alex does your job.' })).toBeInTheDocument();
    expect(who).toHaveTextContent('About 2.5 hours on site.');
    expect(
      within(within(who).getByTestId('team-strip'))
        .getAllByRole('listitem')
        .map((person) => person.textContent),
    ).toEqual(['AdaCarpentry', 'BoPlastering']);
    expect(within(card()).queryByTestId('team-strip')).toBeNull();
  });

  it('says we name the handyman when the day is booked, where Handy’s price books the day first', async () => {
    const api = fakeApi(priceFirst({ welcomeGift: undefined, team: TEAM }));
    const client = withPicks(api.client, picksView());
    show(api.page, { api: { ...api, client } });
    await readyPriceFirst();
    const who = screen.getByRole('region', { name: 'We name your handyman when your day is booked.' });
    expect(who).toHaveTextContent('Who is coming');
    expect(who).not.toHaveTextContent('Alex');
    expect(within(who).getByTestId('team-strip')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/Checked by|Looked over your job|has checked your quote/i);
  });

  it('says each promise once, in one guarantee section', async () => {
    show(priceFirst({ trust: { insured: '£2M public liability' } }));
    await readyPriceFirst();
    expect(
      within(guarantee()).getByRole('heading', { name: 'What every Handy job comes with' }),
    ).toBeInTheDocument();
    expect(cards().map((promise) => promise.querySelectorAll('p')[1]!.textContent)).toEqual([
      'Not right? We put it right free.',
      'Your price is fixed.',
      'You pay the rest when it’s done.',
      'Insured.',
      'A proper invoice, one record.',
      'We tidy up.',
      'If we cancel, you get it all back.',
    ]);
    // The box on the price card, Buy cheap buy twice and the comparison table are folded into it.
    expect(document.body).not.toHaveTextContent(/What booking through|not a gamble|is a gamble/);
    expect(screen.queryByRole('heading', { name: 'Buy cheap, buy twice.' })).toBeNull();
    expect(document.querySelector('#compare-heading')).toBeNull();
    expect(screen.getAllByText('Your price is fixed.')).toHaveLength(1);
  });

  it('keeps the clips, the videos, the gallery and the reviews, with no word of AI', async () => {
    show(priceFirst({ workGallery: [...GALLERY], videos: VIDEOS, reviews: REVIEWS }));
    await readyPriceFirst();
    const work = screen.getByRole('region', { name: 'See us at work' });
    expect(within(work).getByLabelText('Clips of our work')).toHaveTextContent('A floor laid');
    expect(within(work).getByRole('button', { name: 'Play video: A floor brought back' })).toBeVisible();
    expect(within(work).getByRole('img', { name: 'A retiled splashback' })).toBeInTheDocument();
    const said = screen.getByRole('region', { name: 'What our customers say' });
    expect(
      within(said).getByRole('button', { name: 'Play video: A customer on their kitchen' }),
    ).toBeVisible();
    expect(said).toHaveTextContent('4.9 out of 5 · 134 Google reviews');
    expect(said).toHaveTextContent('Left it tidy.');
    expect(inOrder([screen.getByRole('region', { name: 'Who is coming' }), work, said, guarantee()])).toBe(
      true,
    );
    expect(document.body).not.toHaveTextContent(/\bAI\b/);
  });

  it('shows every video under the one work heading while the business shows no reviews', async () => {
    show(priceFirst({ videos: VIDEOS }));
    await readyPriceFirst();
    expect(screen.getAllByRole('heading', { name: 'See us at work' })).toHaveLength(1);
    const work = screen.getByRole('region', { name: 'See us at work' });
    expect(
      within(work)
        .getAllByRole('button', { name: /^Play video: / })
        .map((play) => play.getAttribute('aria-label')),
    ).toEqual(['Play video: A customer on their kitchen', 'Play video: A floor brought back']);
    expect(screen.queryByRole('heading', { name: 'What our customers say' })).toBeNull();
  });

  describe('the answers before paying', () => {
    const CANCELLATION =
      'cancel more than 48 hours before your booked day and you get your full deposit back; inside 48 hours the deposit is kept';
    const withTerms = (view: View, cancellation: string): View => ({
      ...view,
      express: { ...view.express!, terms: { cancellation } },
    });
    const answers = () =>
      [...screen.getByRole('region', { name: 'Before you book' }).querySelectorAll('dl > div')].map(
        (answer) => [answer.querySelector('dt')!.textContent, answer.querySelector('dd')!.textContent],
      );

    it('answers moving, cancelling in the business’s own terms, extra work and materials', async () => {
      show(withTerms(priceFirst(), CANCELLATION));
      await readyPriceFirst();
      expect(answers()).toEqual([
        [
          'Can I move my day?',
          `Free up to ${DATE_CHANGE_FREE_HOURS} hours before your visit, then ${pounds(DATE_CHANGE_FEE_PENCE)}.`,
        ],
        [
          'Can I cancel?',
          'Cancel more than 48 hours before your booked day and you get your full deposit back; inside 48 hours the deposit is kept.',
        ],
        ['What if more work is needed?', 'We price it and you say yes before it starts.'],
        ['Who brings the materials?', 'No materials are needed for this work.'],
      ]);
      expect(inOrder([guarantee(), screen.getByRole('region', { name: 'Before you book' })])).toBe(true);
    });

    it('says another business’s cancellation terms as that business set them', async () => {
      show(
        withTerms(priceFirst(), 'cancel any time before your booked day and you get your full deposit back'),
      );
      await readyPriceFirst();
      expect(answers()[1]).toEqual([
        'Can I cancel?',
        'Cancel any time before your booked day and you get your full deposit back.',
      ]);
    });

    it('says nothing of cancelling when the API sent no terms', async () => {
      show(priceFirst());
      await readyPriceFirst();
      expect(answers().map(([question]) => question)).toEqual([
        'Can I move my day?',
        'What if more work is needed?',
        'Who brings the materials?',
      ]);
    });

    it.each([
      [[{ name: 'Tap cartridge', quantity: 1 }], 'The ones named on each job are included.'],
      [
        [{ name: 'Shelf brackets', quantity: 6, customerSupplies: true }],
        'You supply the materials named on each job.',
      ],
      [
        [
          { name: 'Tap cartridge', quantity: 1 },
          { name: 'Shelf brackets', quantity: 6, customerSupplies: true },
        ],
        'The ones named on each job are included, except those marked “You supply”.',
      ],
    ])('says who brings the materials from the jobs’ own materials: %j', async (materials, said) => {
      const [first, ...rest] = EXPRESS_VIEW.quote!.lines;
      show(
        priceFirst({
          quote: { ...EXPRESS_VIEW.quote!, lines: [{ ...first!, materials }, ...rest] },
        }),
      );
      await readyPriceFirst();
      expect(answers().at(-1)).toEqual(['Who brings the materials?', said]);
    });
  });

  it('is not shown to a link in the Express arm, which opens the page as it was', async () => {
    show(expressView({ team: TEAM, trust: { insured: '£2M public liability' } }));
    await ready();
    expect(screen.getByRole('heading', { name: 'Hi Priya,' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Meet your handyman' })).toHaveTextContent(
      'Alex has checked your quote and will do the work.',
    );
    expect(
      within(guarantee()).getByRole('heading', { name: 'A cheap handyman is a gamble.' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Buy cheap, buy twice.' })).toBeInTheDocument();
    expect(within(card()).getByTestId('team-strip')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Before you book' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'What happens after you book' })).toBeNull();
    expect(within(card()).queryByRole('button', { name: /^Book/ })).toBeNull();
  });

  describe('once it is booked', () => {
    const BOOKED = {
      state: 'accepted',
      dates: [],
      priceLockedUntil: null,
      welcomeGift: undefined,
      serviceOptions: undefined,
      booking: { days: ['2026-10-14'], slot: 'pm', paidPence: 5_400, balancePence: 12_600, invoiceUrl: null },
    } satisfies Partial<View>;
    const ASKS = 'Getting in and parking';
    const NO_WORDS = { accessNotes: null, parkingNotes: null };

    it('names the handyman as who is coming, on the day booked to him', async () => {
      show(priceFirst(BOOKED));
      const who = await screen.findByRole('region', { name: 'Who is coming' });
      expect(who).toHaveTextContent('Alex is booked for Wed 14 Oct, afternoon.');
      expect(document.body).not.toHaveTextContent(/Checked by|Looked over your job|has checked your quote/i);
    });

    it('asks how to get in and where to park, saves what she writes and shows it back', async () => {
      const { user, api } = show({ ...priceFirst(BOOKED), access: NO_WORDS });
      const form = await screen.findByRole('form', { name: ASKS });
      expect(form).toHaveTextContent(
        'Keys, a gate code, where Alex can park. Saved for every visit to this home.',
      );
      expect(within(form).getByRole('button', { name: 'Save' })).toBeDisabled();
      await user.type(within(form).getByLabelText('Getting in (optional)'), ' Side gate is open ');
      await user.type(within(form).getByLabelText('Parking (optional)'), 'Park on the drive');
      await user.click(within(form).getByRole('button', { name: 'Save' }));
      const saved = await screen.findByRole('region', { name: ASKS });
      expect(api.accesses).toEqual([{ accessNotes: 'Side gate is open', parkingNotes: 'Park on the drive' }]);
      expect(saved).toHaveTextContent('Saved for every visit to this home.');
      expect(saved).toHaveTextContent('Getting inSide gate is open');
      expect(saved).toHaveTextContent('ParkingPark on the drive');
      expect(screen.queryByRole('form', { name: ASKS })).toBeNull();
    });

    // Intent: the approved redesign drew the ask under the booking's day and who is coming, above
    // the tracker; and the page asks it once, so the paid page's WhatsApp prompt for the same two
    // things stays only where the page has nothing to ask.
    it('asks under the confirmation and above the tracker, and not again on WhatsApp', async () => {
      show({ ...priceFirst(BOOKED), access: NO_WORDS });
      const form = await screen.findByRole('form', { name: ASKS });
      const tracker = screen.getByRole('region', { name: 'Your booking' });
      expect(inOrder([screen.getByRole('region', { name: "You're booked" }), form, tracker])).toBe(true);
      expect(tracker).not.toHaveTextContent('Reply on WhatsApp');
      cleanup();
      show(priceFirst(BOOKED));
      expect(await screen.findByRole('region', { name: 'Your booking' })).toHaveTextContent(
        'Where can Alex park, and will someone be in? Reply on WhatsApp.',
      );
    });

    it('asks on the just-booked screen under who is coming, once', async () => {
      show({ ...priceFirst(BOOKED), access: NO_WORDS }, { returned: true });
      const booked = await screen.findByRole('dialog', { name: 'You’re booked, Priya' });
      const form = within(booked).getByRole('form', { name: ASKS });
      expect(
        inOrder([
          within(booked).getByText('Alex is coming'),
          form,
          within(booked).getByRole('list', { name: 'What happens next' }),
        ]),
      ).toBe(true);
      expect(screen.getAllByRole('form', { name: ASKS, hidden: true })).toHaveLength(1);
    });

    it('asks under the visit where Handy’s price is paid and no handyman has the job yet', async () => {
      const api = fakeApi({
        ...priceFirst({ ...BOOKED, booking: { ...BOOKED.booking, days: [], slot: null } }),
        access: NO_WORDS,
      });
      const waiting = picksView({
        instant: null,
        handymenLooking: 0,
        booked: {
          kind: 'instant',
          day: '2026-10-14',
          slot: 'pm',
          doneBy: null,
          handyman: null,
          priority: false,
        },
      });
      show(api.page, { api: { ...api, client: withPicks(api.client, waiting) } });
      const booked = await screen.findByRole('region', { name: /^You’re booked/ });
      expect(
        inOrder([
          within(booked).getByText('Your visit'),
          within(booked).getByRole('form', { name: ASKS }),
          within(booked).getByRole('list', { name: 'What happens next' }),
        ]),
      ).toBe(true);
    });

    it('lets her change what she saved, and clear it', async () => {
      const { user, api } = show({
        ...priceFirst(BOOKED),
        access: { accessNotes: 'Side gate is open', parkingNotes: null },
      });
      const saved = await screen.findByRole('region', { name: ASKS });
      expect(saved).not.toHaveTextContent('Parking');
      await user.click(within(saved).getByRole('button', { name: 'Change' }));
      const getIn = within(screen.getByRole('form', { name: ASKS })).getByLabelText('Getting in (optional)');
      expect(getIn).toHaveValue('Side gate is open');
      await user.clear(getIn);
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(api.accesses).toEqual([{ accessNotes: '', parkingNotes: '' }]));
      // Nothing is on record again: the page asks as it first did.
      expect(await screen.findByRole('form', { name: ASKS })).toBeInTheDocument();
      expect(screen.queryByText('Saved for every visit to this home.')).toBeNull();
    });

    it('does not ask before the address is on record, or where the view carries no words to ask for', async () => {
      show({
        ...priceFirst({ ...BOOKED, serviceAddress: { needed: true, postcode: 'NG1 1AA' } }),
        access: NO_WORDS,
      });
      await screen.findByRole('form', { name: 'One thing left: where’s the job?' });
      expect(screen.queryByText(ASKS)).toBeNull();
      cleanup();
      show(priceFirst(BOOKED));
      await screen.findByRole('region', { name: "You're booked" });
      expect(screen.queryByText(ASKS)).toBeNull();
    });

    it('says where her words can go when the save is refused, and asks no more', async () => {
      const { user, api } = show({ ...priceFirst(BOOKED), access: NO_WORDS });
      api.refuseAccess = 'not_available';
      const form = await screen.findByRole('form', { name: ASKS });
      await user.type(within(form).getByLabelText('Getting in (optional)'), 'Key safe by the door');
      await user.click(within(form).getByRole('button', { name: 'Save' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'We could not save that here. Please message us instead.',
      );
      await waitFor(() => expect(screen.queryByRole('form', { name: ASKS })).toBeNull());
      expect(screen.getByRole('alert')).toHaveTextContent('Please message us instead.');
    });

    it('keeps her words and offers another try when the save fails', async () => {
      const { user, api } = show({ ...priceFirst(BOOKED), access: NO_WORDS });
      api.refuseAccess = 'invalid';
      const form = await screen.findByRole('form', { name: ASKS });
      await user.type(within(form).getByLabelText('Getting in (optional)'), 'Key safe by the door');
      await user.click(within(form).getByRole('button', { name: 'Save' }));
      expect(await within(form).findByRole('alert')).toHaveTextContent(
        'We could not save that. Please try again.',
      );
      expect(within(form).getByLabelText('Getting in (optional)')).toHaveValue('Key safe by the door');
      await user.click(within(form).getByRole('button', { name: 'Save' }));
      expect(await screen.findByRole('region', { name: ASKS })).toHaveTextContent('Key safe by the door');
      expect(api.accesses).toHaveLength(2);
    });
  });
});
