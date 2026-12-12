// @vitest-environment jsdom
/**
 * The job card: a job a payment has just booked to him, and a paid job up for grabs. Each slide and
 * each gesture's rule, handing a booked job back, claiming by sliding, and the card with every
 * optional field absent. The card is the founder's design of 24 Nov 2026; what is on it, and that
 * nothing is priced or timed, is the captain's approved plan of December 2026.
 */
import type { FeedPicksView, FeedPostView } from '@handy-os/contracts';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  feedPicks,
  feedPicksBooked,
  feedPicksClaimable,
  feedPicksOpen,
  feedPost,
  meAs,
  minutesAgo,
  uuid,
} from '../../test/fixtures';
import { answer, refusal, renderApp, type Call } from '../../test/harness';

type Part = FeedPostView['parts'][number];
const part = (n: number, title: string, over: Partial<Part> = {}): Part => ({
  part: n,
  title,
  yourMinutes: null,
  guesses: [],
  estimateMinutes: null,
  ...over,
});

const photo = (n: number, over: Partial<FeedPostView['media'][number]> = {}) => ({
  documentId: uuid(700 + n),
  media: 'photo' as const,
  url: `https://media.invalid/photo-${n}.jpg`,
  ...over,
});

/** A job of two parts with everything the contract can say about it. */
const full = (picks: FeedPicksView): FeedPostView =>
  feedPost(1, {
    title: 'Bathroom floor and door',
    summary: '2 parts, customer supplies tiles and door',
    picks,
    media: [
      photo(1, { caption: 'The bathroom from the landing', part: null }),
      photo(2, { caption: 'The floor as it is', part: 0 }),
      photo(3, { caption: 'The corner by the bath', part: 0 }),
      { ...photo(4, { caption: 'The door frame', part: 1 }), media: 'video' },
    ],
    parts: [
      part(0, 'Tile the floor', {
        detail: '330 x 242 cm, about 99 tiles',
        description: 'Lift the old vinyl and tile the floor in the tiles supplied.',
        supply: { by: 'customer', note: 'Customer supplies tiles' },
        included: ['Adhesive and grout'],
        notIncluded: ['Levelling the floor'],
        checkOnArrival: ['Whether the boards are sound'],
      }),
      part(1, 'Hang the door', {
        detail: '762 x 1981 mm',
        supply: { by: 'customer', note: 'Customer supplies the door' },
      }),
    ],
  });

const claimUrl = `/v1/feed/${uuid(1)}/claim`;
const dropUrl = `/v1/feed/${uuid(1)}/drop`;
const sent = (calls: Call[], path: string) => calls.filter((c) => c.method === 'POST' && c.path === path);
async function open(view: FeedPostView, extra: Record<string, unknown> = {}, more: FeedPostView[] = []) {
  const answers: Record<string, unknown> = {
    ...answer('me', meAs('contractor')),
    ...answer('feed', { posts: [view, ...more], next: null }),
    ...extra,
  };
  const run = renderApp({ answers, at: '/feed' });
  const card = await screen.findByRole('article', { name: view.title });
  /** What the Feed answers from now on: the server has moved on. */
  const feedNow = (...posts: FeedPostView[]) => Object.assign(answers, answer('feed', { posts, next: null }));
  return { ...run, card, feedNow };
}

/** A drag with one finger, from a point on an element. */
function drag(on: Element, dx: number, dy: number) {
  fireEvent.pointerDown(on, { pointerId: 1, button: 0, clientX: 200, clientY: 300 });
  fireEvent.pointerMove(on, { pointerId: 1, clientX: 200 + dx / 2, clientY: 300 + dy / 2 });
  fireEvent.pointerMove(on, { pointerId: 1, clientX: 200 + dx, clientY: 300 + dy });
  fireEvent.pointerUp(on, { pointerId: 1, clientX: 200 + dx, clientY: 300 + dy });
}
const wait = (ms: number) => act(() => new Promise<void>((done) => setTimeout(done, ms)));
/** A swipe carries the picture across before the card is the next slide: a fifth of a second. */
const TURN_MS = 260;
const swipe = async (on: Element, dx: number) => {
  drag(on, dx, 6);
  await wait(TURN_MS);
};
const swipeOn = (card: HTMLElement) => swipe(card.querySelector('.fj-media')!, -120);
const swipeBack = (card: HTMLElement) => swipe(card.querySelector('.fj-media')!, 120);
const slideOf = (card: HTMLElement) => Number(card.getAttribute('data-slide'));
const sheetOf = (card: HTMLElement) => card.querySelector('.fj-sheet')!.getAttribute('data-state');
const picture = (card: HTMLElement) =>
  within(card).getByRole('button', { name: /Clear the details away|Bring the details back/ });

/** Slide to claim from the keyboard: Enter on the thumb does what the slide does. */
const slideToClaim = (card: HTMLElement) =>
  fireEvent.keyDown(within(card).getByRole('button', { name: 'Slide to claim' }), { key: 'Enter' });
const quoteLines = (slide: HTMLElement) =>
  [...slide.querySelectorAll('.fj-quote-lines li')].map((line) => line.textContent);

const lastSlide = async (card: HTMLElement, name: 'Check and claim' | 'Pick your day' | 'Your booking') => {
  await userEvent.click(within(card).getByRole('button', { name }));
  return within(card).getByRole('group', { name });
};

afterEach(() => vi.restoreAllMocks());

describe('the job card: page one', () => {
  it('says it is up for grabs, with the job, his pay, her day and its pictures, and no district', async () => {
    const { card } = await open(full(feedPicksClaimable()));
    expect(slideOf(card)).toBe(0);
    const page = within(card).getByRole('group', { name: 'The job' });
    expect(page).toHaveTextContent('Up for grabs');
    expect(within(page).getByRole('heading', { name: 'Bathroom floor and door' })).toBeVisible();
    expect(page).not.toHaveTextContent('NG5');
    expect(page).toHaveTextContent('£143.50 for you');
    expect(page).toHaveTextContent('Thu 3 Dec, morning');
    // Never her price, and nothing to price or time.
    expect(card).not.toHaveTextContent('£205');
    expect(page).not.toHaveTextContent('Around');
    expect(within(card).queryByRole('slider')).toBeNull();
    // No extras were booked: no line for them.
    expect(within(page).queryByLabelText('Extras the customer added')).toBeNull();
    // No summary line, no parts list and no hint: the slides have the parts.
    expect(page).not.toHaveTextContent('2 parts, customer supplies tiles and door');
    expect(within(page).queryByRole('list', { name: 'Parts' })).toBeNull();
    // Nothing takes him on but a swipe, nothing there claims it, and page one does not pull up.
    expect(
      within(card).queryByRole('button', { name: /^(next|back|send|put .*|claim .*|slide to .*)$/i }),
    ).toBeNull();
    expect(within(card).queryByRole('button', { name: 'Show more detail' })).toBeNull();
    drag(card.querySelector('.fj-slide')!, 0, -80);
    expect(sheetOf(card)).toBe('rest');
    // The picture of the whole job fills the card, and how far through he is shows on the one bar.
    expect(
      within(card).getByRole('img', { name: 'Photo 1 of 1: The bathroom from the landing' }),
    ).toBeVisible();
    expect(card.querySelector<HTMLElement>('.fj-progress i')!.style.width).toBe('25%');
  });

  it('marks a paid job back up as urgent on its first page, and no other', async () => {
    const { card } = await open(full(feedPicksClaimable({ urgent: true })));
    expect(within(card).getByRole('group', { name: 'The job' })).toHaveTextContent('Urgent');
    const calm = await open(feedPost(2, { title: 'Fit a blind', picks: feedPicksClaimable() }));
    expect(calm.card.querySelector('.hp-paid')).toBeNull();
  });

  it('shows every picture of the job in a strip: one of a part goes to that part, one of the whole job goes up', async () => {
    const view = full(feedPicksClaimable());
    view.media.unshift(photo(9, { caption: 'The house from the road', part: null }));
    const { card } = await open(view);
    const strip = within(card).getByRole('list', { name: 'Pictures of the job' });
    expect(
      within(strip)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual([
      'Photo 1 of 5: The house from the road',
      'Photo 2 of 5: The bathroom from the landing',
      'Photo 3 of 5: The floor as it is',
      'Photo 4 of 5: The corner by the bath',
      'Video 5 of 5: The door frame',
    ]);
    // The thumbnails down the picture's side give way to the strip here.
    expect(within(card).queryByRole('list', { name: 'Pictures' })).toBeNull();
    const whole = within(strip).getByRole('button', { name: 'Photo 2 of 5: The bathroom from the landing' });
    await userEvent.click(whole);
    expect(whole).toHaveAttribute('aria-current', 'true');
    expect(
      within(card).getByRole('img', { name: 'Photo 2 of 2: The bathroom from the landing' }),
    ).toBeVisible();
    expect(slideOf(card)).toBe(0);
    await userEvent.click(within(strip).getByRole('button', { name: 'Video 5 of 5: The door frame' }));
    expect(slideOf(card)).toBe(2);
  });

  it('renders with every optional field absent', async () => {
    const { card } = await open(
      feedPost(1, {
        district: null,
        picks: feedPicksClaimable(),
        parts: [part(0, 'Fix a dripping tap'), part(1, 'Put up a shelf')],
      }),
    );
    expect(within(card).getByRole('heading', { name: 'Taps fixed, shelves up' })).toBeVisible();
    // No picture: he is told so, never left with a blank to wait on, and there is nothing to tap.
    expect(within(card).getByRole('img', { name: 'No pictures for this job' })).toHaveTextContent(
      'No pictures for this one',
    );
    expect(within(card).queryByRole('button', { name: /Clear the details away/ })).toBeNull();
    // And the strip's place stays clear.
    expect(within(card).queryByRole('list', { name: /Pictures|Parts/ })).toBeNull();
    await swipeOn(card);
    const slide = within(card).getByRole('group', { name: 'Part 1 of 2: Fix a dripping tap' });
    // Every part pulls up; with nothing more held about it, it says so.
    await userEvent.click(within(card).getByRole('button', { name: 'Show more detail' }));
    expect(sheetOf(card)).toBe('up');
    expect(slide).toHaveTextContent('Nothing more has been recorded for this part.');
  });
});

describe('the job card: extras the customer added', () => {
  it('lists them as their own line on page one, beside the parts and never as one', async () => {
    const { card } = await open({
      ...full(feedPicksClaimable()),
      extras: [
        { option: 'key_collection', label: 'Key collection' },
        { option: 'arrival_window', label: 'Guaranteed 2-hour arrival window' },
      ],
    });
    const page = within(card).getByRole('group', { name: 'The job' });
    expect(within(page).getByLabelText('Extras the customer added')).toHaveTextContent(
      'Also bookedKey collection, Guaranteed 2-hour arrival window',
    );
    await swipeOn(card);
    expect(within(card).getByRole('group', { name: 'Part 1 of 2: Tile the floor' })).toBeVisible();
    expect(within(card).queryByRole('group', { name: /Part 3 of/ })).toBeNull();
  });
});

describe('the job card: a part', () => {
  it('rests on the name, the sizes and the supply note; raised it adds the rest', async () => {
    const { card } = await open(full(feedPicksClaimable()));
    await swipeOn(card);
    const slide = within(card).getByRole('group', { name: 'Part 1 of 2: Tile the floor' });
    expect(within(slide).getByRole('heading', { name: 'Tile the floor' })).toBeVisible();
    expect(slide).toHaveTextContent('330 x 242 cm, about 99 tiles');
    expect(slide).toHaveTextContent('Customer supplies tiles');
    expect(within(slide).queryByRole('slider')).toBeNull();
    expect(sheetOf(card)).toBe('rest');
    expect(slide).not.toHaveTextContent('Lift the old vinyl');
    expect(slide).not.toHaveTextContent('Levelling the floor');

    await userEvent.click(within(card).getByRole('button', { name: 'Show more detail' }));
    expect(sheetOf(card)).toBe('up');
    expect(slide).toHaveTextContent('Lift the old vinyl and tile the floor in the tiles supplied.');
    expect(within(slide).getByRole('heading', { name: 'Included' })).toBeVisible();
    expect(slide).toHaveTextContent('Adhesive and grout');
    expect(within(slide).getByRole('heading', { name: 'Not included' })).toBeVisible();
    expect(slide).toHaveTextContent('Levelling the floor');
    // What to check on arrival is not on the card.
    expect(within(slide).queryByRole('heading', { name: 'Check on arrival' })).toBeNull();
    expect(slide).not.toHaveTextContent('Whether the boards are sound');
    expect(slide).not.toHaveTextContent('Nothing more has been recorded');
    expect(within(slide).queryByRole('slider')).toBeNull();
    await userEvent.click(within(card).getByRole('button', { name: 'Show less' }));
    expect(sheetOf(card)).toBe('rest');
  });

  it('shows no time of anyone’s on a part, raised or not, and stays raised on the next', async () => {
    const view = full(feedPicksClaimable());
    view.parts[0]!.yourMinutes = 120;
    view.parts[0]!.estimateMinutes = 180;
    view.parts[1]!.description = 'Hang the door the customer has bought.';
    const { card } = await open(view);
    await swipeOn(card);
    await userEvent.click(within(card).getByRole('button', { name: 'Show more detail' }));
    expect(card).not.toHaveTextContent('Handy said');
    expect(card).not.toHaveTextContent(/\b[23]h\b/);
    // Raised on one part, it stays raised on the next.
    await swipeOn(card);
    expect(sheetOf(card)).toBe('up');
    expect(card).toHaveTextContent('Hang the door the customer has bought.');
  });

  it('shows the pictures of a part as thumbnails to tap, and a video keeps its sound button', async () => {
    const { card } = await open(full(feedPicksClaimable()));
    await swipeOn(card);
    expect(within(card).getByRole('img', { name: 'Photo 1 of 2: The floor as it is' })).toBeVisible();
    const thumbs = within(card).getByRole('list', { name: 'Pictures' });
    expect(within(thumbs).getAllByRole('button')).toHaveLength(2);
    await userEvent.click(
      within(thumbs).getByRole('button', { name: 'Show photo 2 of 2: The corner by the bath' }),
    );
    expect(within(card).getByRole('img', { name: 'Photo 2 of 2: The corner by the bath' })).toBeVisible();
    // Choosing a picture is not a swipe: he is still on the part.
    expect(slideOf(card)).toBe(1);
    // The second part has one picture, a video: no thumbnails, and the sound button.
    await swipeOn(card);
    expect(within(card).queryByRole('list', { name: 'Pictures' })).toBeNull();
    expect(within(card).getByLabelText('Video 1 of 1: The door frame')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Turn sound on' })).toBeVisible();
    expect(within(card).getByRole('button', { name: 'Play the video' })).toBeVisible();
  });
});

describe('the job card: gestures', () => {
  it('a sideways swipe moves between the slides, and stops at each end', async () => {
    const { card } = await open(full(feedPicksClaimable()));
    await swipeBack(card);
    expect(slideOf(card)).toBe(0);
    await swipeOn(card);
    expect(slideOf(card)).toBe(1);
    // A swipe on the sheet moves on as well.
    await swipe(card.querySelector('.fj-slide')!, -120);
    expect(slideOf(card)).toBe(2);
    // After the parts, one last slide: the claim.
    await swipeOn(card);
    expect(slideOf(card)).toBe(3);
    expect(within(card).getByRole('group', { name: 'Check and claim' })).toBeVisible();
    expect(card.querySelector<HTMLElement>('.fj-progress i')!.style.width).toBe('100%');
    await swipeOn(card);
    expect(slideOf(card)).toBe(3);
    await swipeBack(card);
    expect(slideOf(card)).toBe(2);
    // Too short to be a swipe.
    await swipe(card.querySelector('.fj-media')!, -30);
    expect(slideOf(card)).toBe(2);
  });

  it('carries the picture across before the card is the next slide, with the next picture beside it', async () => {
    const { card } = await open(full(feedPicksClaimable()));
    // The picture either side is there to come into view: on page one, the first part's.
    expect(card.querySelector('.fj-next.next img')).toHaveAttribute('src', photo(2).url);
    expect(card.querySelector('.fj-next.prev')).toBeNull();
    drag(card.querySelector('.fj-media')!, -120, 6);
    // Still page one while the picture runs across.
    expect(slideOf(card)).toBe(0);
    expect(card).toHaveAttribute('data-turning');
    await wait(TURN_MS);
    expect(slideOf(card)).toBe(1);
    expect(card).not.toHaveAttribute('data-turning');
    expect(card.querySelector('.fj-next.prev img')).toHaveAttribute('src', photo(1).url);
  });

  it('a tap on the picture clears the sheet away and brings it back; a swipe is not a tap', async () => {
    const { card } = await open(full(feedPicksClaimable()));
    expect(picture(card)).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(picture(card));
    expect(sheetOf(card)).toBe('clear');
    expect(picture(card)).toHaveAttribute('aria-pressed', 'true');
    // What the picture shows is read while the sheet is away.
    expect(card).toHaveTextContent('The bathroom from the landing');
    await userEvent.click(picture(card));
    expect(sheetOf(card)).toBe('rest');
    // The click a mouse makes at the end of a swipe clears nothing.
    await swipeOn(card);
    fireEvent.click(picture(card));
    expect(sheetOf(card)).toBe('rest');
    // Moving on brings a cleared sheet back.
    await userEvent.click(picture(card));
    expect(sheetOf(card)).toBe('clear');
    await swipeOn(card);
    expect(sheetOf(card)).toBe('rest');
  });

  it('a drag up on the sheet raises it and a drag down lowers it; on the picture it is the Feed’s scroll', async () => {
    const { card } = await open(full(feedPicksClaimable()));
    await swipeOn(card);
    const sheet = card.querySelector('.fj-slide')!;
    drag(sheet, 4, -80);
    expect(sheetOf(card)).toBe('up');
    expect(slideOf(card)).toBe(1);
    drag(sheet, -4, 80);
    expect(sheetOf(card)).toBe('rest');
    // Up and down on the picture is left to the Feed: the card does nothing with it.
    drag(card.querySelector('.fj-media')!, 4, -160);
    expect(sheetOf(card)).toBe('rest');
    expect(slideOf(card)).toBe(1);
  });

  it('a pull up on page one does nothing, and does not leave the first part raised', async () => {
    const { card } = await open(full(feedPicksClaimable()));
    drag(card.querySelector('.fj-slide')!, 4, -80);
    expect(sheetOf(card)).toBe('rest');
    await swipeOn(card);
    expect(slideOf(card)).toBe(1);
    expect(sheetOf(card)).toBe('rest');
  });

  it('the arrow keys move between the slides, and every slide is named for a screen reader', async () => {
    const { card } = await open(full(feedPicksClaimable()));
    const dots = within(within(card).getByRole('navigation', { name: 'Slides' })).getAllByRole('button');
    expect(dots.map((dot) => dot.getAttribute('aria-label'))).toEqual([
      'The job',
      'Part 1 of 2: Tile the floor',
      'Part 2 of 2: Hang the door',
      'Check and claim',
    ]);
    expect(dots[0]).toHaveAttribute('aria-current', 'step');
    dots[0]!.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(slideOf(card)).toBe(1);
    expect(dots[1]).toHaveAttribute('aria-current', 'step');
    await userEvent.keyboard('{ArrowLeft}');
    expect(slideOf(card)).toBe(0);
    await userEvent.click(dots[3]!);
    expect(slideOf(card)).toBe(3);
  });
});

describe('the job card: a job booked to him', () => {
  const booked = (until = minutesAgo(-45)) => feedPicksBooked(until);

  it('says it is booked for him, with his pay, her day, her pictures, the parts and the materials', async () => {
    const { card } = await open(full(booked()));
    const page = within(card).getByRole('group', { name: 'The job' });
    expect(page).toHaveTextContent('Booked for you');
    expect(page).toHaveTextContent('£143.50 for you');
    expect(page).toHaveTextContent('Thu 3 Dec, morning');
    expect(within(card).getByRole('list', { name: 'Pictures of the job' })).toBeVisible();
    const slide = await lastSlide(card, 'Your booking');
    const job = within(slide).getByRole('group', { name: 'Your job' });
    expect(await within(job).findByText("Test's job")).toBeVisible();
    expect(job).toHaveTextContent('Booked for you');
    expect(quoteLines(slide)).toEqual(['Tile the floor', 'Hang the door']);
    expect(job.querySelector('.fj-quote-sum')).toHaveTextContent('You earn£143.50Thu 3 Dec, morning');
    expect(slide).toHaveTextContent('No penalty if you hand it back by');
    await userEvent.click(slide.querySelector('.fj-quote-mat > summary')!);
    expect(within(slide).getByRole('region', { name: 'Materials' })).toHaveTextContent('Total at cost £7');
    // He taps nothing to keep it: there is nothing to claim or accept.
    expect(within(card).queryByRole('button', { name: /claim|accept|keep/i })).toBeNull();
    expect(card).not.toHaveTextContent('£205');
  });

  it('is handed back from its last slide, after a warning, and leaves the Feed', async () => {
    const gone = full(feedPicks({ state: 'unavailable', why: 'not_eligible' }));
    const { card, calls, feedNow } = await open(full(booked()), { [`POST ${dropUrl}`]: gone });
    const slide = await lastSlide(card, 'Your booking');
    await userEvent.click(within(slide).getByRole('button', { name: 'Hand it back' }));
    const sheet = within(card).getByRole('dialog', { name: 'Hand it back' });
    expect(sheet).toHaveTextContent('there is no penalty');
    // A drag on the sheet is not a swipe of the card under it.
    await swipe(sheet, 120);
    expect(slideOf(card)).toBe(3);
    expect(sent(calls, dropUrl)).toHaveLength(0);
    feedNow(gone);
    await userEvent.click(within(sheet).getByRole('button', { name: 'Hand it back' }));
    await waitFor(() => expect(sent(calls, dropUrl)).toHaveLength(1));
    expect(await screen.findByRole('region', { name: 'Waiting for jobs' })).toBeVisible();
    expect(screen.queryByRole('article')).toBeNull();
  });

  it('keeps the job when he closes the warning', async () => {
    const { card, calls } = await open(full(booked()));
    const slide = await lastSlide(card, 'Your booking');
    await userEvent.click(within(slide).getByRole('button', { name: 'Hand it back' }));
    await userEvent.click(within(card).getByRole('button', { name: 'Keep the job' }));
    expect(within(card).queryByRole('dialog')).toBeNull();
    expect(sent(calls, dropUrl)).toHaveLength(0);
  });
});

describe('the job card: a job up for grabs', () => {
  const claimed = feedPicks({
    state: 'claimed',
    why: 'held_by_you',
    day: '2026-12-03',
    slot: 'am',
    yourClaim: { day: '2026-12-03', slot: 'am', dropBars: true, handBackUntil: null },
  });

  it('is claimed by sliding on its last slide, with his pay, her day and what to bring, and leaves the Feed', async () => {
    const { card, calls, feedNow } = await open(full(feedPicksClaimable({ urgent: true })), {
      [`POST ${claimUrl}`]: full(claimed),
    });
    feedNow(full(claimed));
    const slide = await lastSlide(card, 'Check and claim');
    expect(slideOf(card)).toBe(3);
    const job = within(slide).getByRole('group', { name: 'Your job' });
    expect(await within(job).findByText("Test's job")).toBeVisible();
    expect(job).toHaveTextContent('Up for grabs · urgent');
    expect(quoteLines(slide)).toEqual(['Tile the floor', 'Hang the door']);
    expect(job.querySelector('.fj-quote-sum')).toHaveTextContent('You earn£143.50Thu 3 Dec, morning');
    expect(card).not.toHaveTextContent('£205');
    expect(within(slide).queryByRole('slider')).toBeNull();
    expect(within(slide).queryByRole('radio')).toBeNull();
    // The materials he buys, at cost, and that he is repaid: to read, not to change.
    await userEvent.click(slide.querySelector('.fj-quote-mat > summary')!);
    expect(within(slide).getByRole('region', { name: 'Materials' })).toHaveTextContent('Total at cost £7');
    expect(slide).toHaveTextContent('You buy these and are repaid at cost from your receipt.');
    expect(within(slide).queryByRole('button', { name: 'More Tap washer' })).toBeNull();
    slideToClaim(slide);
    await waitFor(() => expect(sent(calls, claimUrl)).toHaveLength(1));
    expect(await within(card).findByText('Claimed')).toBeVisible();
    // A job he has claimed is his work now, and no longer on the Feed.
    await waitFor(
      () => expect(screen.queryByRole('article', { name: 'Bathroom floor and door' })).toBeNull(),
      { timeout: 3000 },
    );
    expect(await screen.findByRole('region', { name: 'Waiting for jobs' })).toBeVisible();
  });

  // The accepted flexible plan: "Pick your day", the days that fit with those near his other work first.
  it('offers a flexible job as days to pick, and takes the one he picks', async () => {
    const picks = feedPicksClaimable({
      action: 'pick',
      day: null,
      slot: null,
      flexible: {
        through: '2026-12-17',
        days: [
          { day: '2026-12-08', slot: 'am', near: true, closed: false },
          { day: '2026-12-11', slot: 'pm', near: false, closed: true },
        ],
      },
    });
    const { card, calls } = await open(full(picks), { [`POST ${claimUrl}`]: full(claimed) });
    const page = within(card).getByRole('group', { name: 'The job' });
    expect(page).toHaveTextContent('Pick your day');
    expect(page).toHaveTextContent('£143.50 for you');
    expect(page).toHaveTextContent('Close to your Tuesday job');
    const slide = await lastSlide(card, 'Pick your day');
    const days = within(slide).getAllByRole('radio');
    expect(days).toHaveLength(2);
    // The day that fits him best is chosen to start with.
    expect(days[0]).toBeChecked();
    expect(within(slide).getByRole('button', { name: 'Take it for Tuesday' })).toBeEnabled();
    await userEvent.click(days[1]!);
    expect(slide).toHaveTextContent('You have this day closed. Taking it opens it.');
    await userEvent.click(within(slide).getByRole('button', { name: 'Take it for Friday' }));
    await waitFor(() => expect(sent(calls, claimUrl)).toHaveLength(1));
    expect(sent(calls, claimUrl)[0]!.body).toEqual({ day: '2026-12-11' });
  });

  // The founder's ruling: a job paid as Priority is due sooner, and the post says so before he claims it.
  it('marks a job paid as Priority on its first page and on the claim slide', async () => {
    const { card } = await open(full(feedPicksClaimable({ priority: true })));
    expect(within(card).getByRole('group', { name: 'The job' })).toHaveTextContent('Priority');
    const slide = await lastSlide(card, 'Check and claim');
    const job = within(slide).getByRole('group', { name: 'Your job' });
    await within(job).findByText("Test's job");
    expect(job).toHaveTextContent('Up for grabs · Priority');
  });

  it('a claim somebody else got first says so', async () => {
    const { card } = await open(full(feedPicksClaimable()), { [`POST ${claimUrl}`]: refusal(409, 'taken') });
    const slide = await lastSlide(card, 'Check and claim');
    slideToClaim(slide);
    expect(await within(slide).findByRole('alert')).toHaveTextContent('Somebody was first.');
    expect(within(slide).getByRole('button', { name: 'Slide to claim' })).toBeEnabled();
  });

  it('shows an either-or option as a part of its own', async () => {
    const view = full(feedPicksClaimable());
    const { card } = await open({
      ...view,
      parts: [...view.parts, part(2, 'Replace the door', { insteadOf: 1 })],
    });
    await userEvent.click(within(card).getByRole('button', { name: 'Check and claim' }));
    expect(quoteLines(within(card).getByRole('group', { name: 'Check and claim' }))).toEqual([
      'Tile the floor',
      'Hang the door',
      'Or: Replace the door',
    ]);
  });
});

describe('the job card: who gets it', () => {
  it('a job with nothing for him to claim or hand back is not on the Feed at all', async () => {
    for (const post of [
      feedPost(1, { picks: null }),
      // Not booked yet: nothing to price or time.
      feedPost(1, { picks: feedPicksOpen() }),
      feedPost(1, { picks: feedPicks({ why: 'not_eligible' }) }),
      feedPost(1, { picks: feedPicks({ state: 'taken', why: 'taken' }) }),
      // Claimed by him, or his time to hand it back passed: it is in Work.
      feedPost(1, { picks: feedPicks({ state: 'claimed', why: 'held_by_you' }) }),
      feedPost(1, { picks: feedPicksBooked(minutesAgo(1)) }),
    ]) {
      const { unmount } = renderApp({
        answers: { ...answer('me', meAs('contractor')), ...answer('feed', { posts: [post], next: null }) },
        at: '/feed',
      });
      expect(await screen.findByRole('region', { name: 'Waiting for jobs' })).toBeVisible();
      expect(screen.queryByRole('article')).toBeNull();
      expect(screen.queryByRole('slider')).toBeNull();
      unmount();
    }
  });
});

// "Not for me" (the founder, 27 Nov 2026): a cross on the picture, a reason if he likes, and Undo.
describe('the job card: not for me', () => {
  const passUrl = `/v1/feed/${uuid(1)}/pass`;
  const passed = (reason: 'too_far' | null) => ({ ...full(feedPicksClaimable()), passed: { reason } });

  it('passes on the job with one tap, then takes the reason he taps, and the Feed moves on', async () => {
    const { card, calls, feedNow } = await open(full(feedPicksClaimable()), {
      ...answer('feedPass', passed(null), { postId: uuid(1) }),
    });
    await userEvent.click(within(card).getByRole('button', { name: 'Not for me' }));
    expect(within(card).getByRole('status')).toHaveTextContent('Off your Feed');
    expect(sent(calls, passUrl).map((call) => call.body)).toEqual([{ passed: true, reason: null }]);
    feedNow();
    await userEvent.click(within(card).getByRole('button', { name: 'Too far' }));
    expect(sent(calls, passUrl).map((call) => call.body)).toEqual([
      { passed: true, reason: null },
      { passed: true, reason: 'too_far' },
    ]);
    await waitFor(() =>
      expect(screen.queryByRole('article', { name: card.getAttribute('aria-label')! })).toBeNull(),
    );
  });

  it('Undo puts the job back on his Feed, and the card stays', async () => {
    const { card, calls } = await open(full(feedPicksClaimable()), {
      ...answer('feedPass', passed(null), { postId: uuid(1) }),
    });
    await userEvent.click(within(card).getByRole('button', { name: 'Not for me' }));
    await userEvent.click(within(card).getByRole('button', { name: 'Undo' }));
    expect(sent(calls, passUrl).map((call) => call.body)).toEqual([
      { passed: true, reason: null },
      { passed: false, reason: null },
    ]);
    expect(within(card).queryByText('Off your Feed')).toBeNull();
    expect(within(card).getByRole('button', { name: 'Not for me' })).toBeVisible();
  });
});
