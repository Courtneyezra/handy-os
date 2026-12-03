// @vitest-environment jsdom
/**
 * The job card: a job he can price or claim. Each slide, each gesture's rule, the pause after the
 * tape and its cancel, the quote he sends by sliding and when he can, the paid job he claims the
 * same way, and the card with every optional field absent.
 */
import type { FeedPicksView, FeedPostView } from '@handy-os/contracts';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { feedPicks, feedPicksClaimable, feedPicksOpen, feedPost, meAs, uuid } from '../../test/fixtures';
import { answer, refusal, renderApp, type Call } from '../../test/harness';
import { ADVANCE_MS, PART_QUARTER_PX } from './JobCard';
import { startingPounds } from './Confirm';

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
const full = (picks: FeedPicksView, times: [number | null, number | null] = [null, null]): FeedPostView =>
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
        yourMinutes: times[0],
        detail: '330 x 242 cm, about 99 tiles',
        description: 'Lift the old vinyl and tile the floor in the tiles supplied.',
        supply: { by: 'customer', note: 'Customer supplies tiles' },
        included: ['Adhesive and grout'],
        notIncluded: ['Levelling the floor'],
        checkOnArrival: ['Whether the boards are sound'],
      }),
      part(1, 'Hang the door', {
        yourMinutes: times[1],
        detail: '762 x 1981 mm',
        supply: { by: 'customer', note: 'Customer supplies the door' },
      }),
    ],
  });

const offerUrl = `/v1/feed/${uuid(1)}/offer`;
const claimUrl = `/v1/feed/${uuid(1)}/claim`;
const guessUrl = `/v1/feed/${uuid(1)}/guess`;
const sent = (calls: Call[], path: string) => calls.filter((c) => c.method === 'POST' && c.path === path);
const put = feedPicks({
  state: 'put_forward',
  why: 'already_offered',
  yourOffer: {
    offerId: uuid(60),
    pricePence: 20500,
    payPence: 14350,
    day: '2026-12-03',
    slot: 'am',
    extra: 'Reseal round the shower tray',
    expiresAt: '2026-11-22T10:00:00.000Z',
    status: 'standing',
    outcome: null,
    wonBy: null,
    slotHeld: true,
  },
});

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

/** Drag the tape by quarter hours and let go. */
function dragTape(card: HTMLElement, quarters: number) {
  const tape = within(card).getByRole('slider');
  fireEvent.pointerDown(tape, { pointerId: 2, button: 0, clientX: 300, clientY: 500 });
  if (quarters)
    fireEvent.pointerMove(tape, { pointerId: 2, clientX: 300 - quarters * PART_QUARTER_PX, clientY: 500 });
  fireEvent.pointerUp(tape, { pointerId: 2, clientX: 300 - quarters * PART_QUARTER_PX, clientY: 500 });
}
/** Slide to send, or to claim, from the keyboard: Enter on the thumb does what the slide does. */
const slideTo = (within_: HTMLElement, name: 'Slide to send' | 'Slide to claim') =>
  fireEvent.keyDown(within(within_).getByRole('button', { name }), { key: 'Enter' });
const quoteLines = (slide: HTMLElement) =>
  [...slide.querySelectorAll('.fj-quote-lines li')].map((line) => line.textContent);

afterEach(() => vi.restoreAllMocks());

describe('the job card: page one', () => {
  it('shows the job, what it could pay him and its pictures, and no district, tape or parts list', async () => {
    const { card } = await open(full(feedPicksOpen()));
    expect(slideOf(card)).toBe(0);
    const page = within(card).getByRole('group', { name: 'The job' });
    expect(within(page).getByRole('heading', { name: 'Bathroom floor and door' })).toBeVisible();
    expect(page).not.toHaveTextContent('NG5');
    // What it could pay him across the prices he may offer, and the free slot it fills.
    expect(page).toHaveTextContent('Around £100 to £128');
    expect(page).toHaveTextContent('Fills your Thursday morning');
    expect(page).not.toHaveTextContent('quotes in');
    // No summary line, no parts list and no hint: the slides have the parts.
    expect(page).not.toHaveTextContent('2 parts, customer supplies tiles and door');
    expect(within(page).queryByRole('list', { name: 'Parts' })).toBeNull();
    expect(card).not.toHaveTextContent('Swipe');
    expect(within(card).queryByRole('slider')).toBeNull();
    // Nothing takes him on but a swipe, and page one does not pull up.
    expect(
      within(card).queryByRole('button', { name: /^(next|back|send|put .*|claim .*|slide to .*)$/i }),
    ).toBeNull();
    expect(within(card).queryByRole('button', { name: 'Show more detail' })).toBeNull();
    drag(card.querySelector('.fj-slide')!, 0, -80);
    expect(sheetOf(card)).toBe('rest');
    // His pay only: never Handy's price.
    expect(card).not.toHaveTextContent('£205');
    // The picture of the whole job fills the card, and how far through he is shows on the one bar.
    expect(
      within(card).getByRole('img', { name: 'Photo 1 of 1: The bathroom from the landing' }),
    ).toBeVisible();
    expect(card.querySelector<HTMLElement>('.fj-progress i')!.style.width).toBe('25%');
  });

  it('says how many quotes are in once somebody has, and marks an urgent job', async () => {
    const { card } = await open(full(feedPicksOpen({ offersStanding: 2, urgent: true })));
    const page = within(card).getByRole('group', { name: 'The job' });
    expect(page).toHaveTextContent('Urgent · 2 quotes in');
    expect(page).not.toHaveTextContent('Fills your');
  });

  it('shows every picture of the job in a strip: one of a part goes to that part, one of the whole job goes up', async () => {
    const view = full(feedPicksOpen());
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
        picks: feedPicksOpen(),
        parts: [part(0, 'Fix a dripping tap'), part(1, 'Put up a shelf')],
      }),
    );
    expect(within(card).getByRole('heading', { name: 'Taps fixed, shelves up' })).toBeVisible();
    // No picture: he is told so, never left with a blank to wait on, and there is nothing to tap.
    expect(within(card).getByRole('img', { name: 'No pictures for this job' })).toHaveTextContent(
      'No pictures for this one',
    );
    expect(within(card).queryByRole('button', { name: /Clear the details away/ })).toBeNull();
    // And the strip's place stays clear: it is where the tape opens on the next slide.
    expect(within(card).queryByRole('list', { name: /Pictures|Parts/ })).toBeNull();
    await swipeOn(card);
    const slide = within(card).getByRole('group', { name: 'Part 1 of 2: Fix a dripping tap' });
    expect(within(slide).getByRole('slider', { name: 'Time for Fix a dripping tap' })).toBeVisible();
    // Every part pulls up; with nothing more held about it, it says so.
    await userEvent.click(within(card).getByRole('button', { name: 'Show more detail' }));
    expect(sheetOf(card)).toBe('up');
    expect(slide).toHaveTextContent('Nothing more has been recorded for this part.');
  });
});

describe('the job card: a part', () => {
  it('rests on the name, the sizes, the supply note and the tape; raised it adds the rest', async () => {
    const { card } = await open(full(feedPicksOpen()));
    await swipeOn(card);
    const slide = within(card).getByRole('group', { name: 'Part 1 of 2: Tile the floor' });
    expect(within(slide).getByRole('heading', { name: 'Tile the floor' })).toBeVisible();
    expect(slide).toHaveTextContent('330 x 242 cm, about 99 tiles');
    expect(slide).toHaveTextContent('Customer supplies tiles');
    expect(within(slide).getByRole('slider', { name: 'Time for Tile the floor' })).toHaveAttribute(
      'aria-valuetext',
      'Not set',
    );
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
    // The tape is still there, and still the only time control.
    expect(within(slide).getByRole('slider')).toBeVisible();
    await userEvent.click(within(card).getByRole('button', { name: 'Show less' }));
    expect(sheetOf(card)).toBe('rest');
  });

  it("never shows Handy's own time while he is still quoting: his times are his to change", async () => {
    const view = full(feedPicksOpen(), [120, null]);
    view.parts[0]!.estimateMinutes = 180;
    view.parts[1]!.estimateMinutes = 60;
    view.parts[1]!.description = 'Hang the door the customer has bought.';
    const { card } = await open(view);
    await swipeOn(card);
    await userEvent.click(within(card).getByRole('button', { name: 'Show more detail' }));
    expect(card).not.toHaveTextContent('Handy said');
    // Raised on one part, it stays raised on the next.
    await swipeOn(card);
    expect(sheetOf(card)).toBe('up');
    expect(card).toHaveTextContent('Hang the door the customer has bought.');
    expect(card).not.toHaveTextContent('Handy said');
  });

  it('shows the pictures of a part as thumbnails to tap, and a video keeps its sound button', async () => {
    const { card } = await open(full(feedPicksOpen()));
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
    const { card } = await open(full(feedPicksOpen()));
    await swipeBack(card);
    expect(slideOf(card)).toBe(0);
    await swipeOn(card);
    expect(slideOf(card)).toBe(1);
    // A swipe on the sheet moves on as well.
    await swipe(card.querySelector('.fj-slide')!, -120);
    expect(slideOf(card)).toBe(2);
    // After the parts, one last slide: his quote.
    await swipeOn(card);
    expect(slideOf(card)).toBe(3);
    expect(within(card).getByRole('group', { name: 'Your quote' })).toBeVisible();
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
    const { card } = await open(full(feedPicksOpen()));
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
    const { card } = await open(full(feedPicksOpen()));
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
    const { card } = await open(full(feedPicksOpen()));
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
    const { card } = await open(full(feedPicksOpen()));
    drag(card.querySelector('.fj-slide')!, 4, -80);
    expect(sheetOf(card)).toBe('rest');
    await swipeOn(card);
    expect(slideOf(card)).toBe(1);
    expect(sheetOf(card)).toBe('rest');
  });

  it('a drag on the tape sets a time and never changes the slide', async () => {
    const { card, calls } = await open(full(feedPicksOpen()));
    await swipeOn(card);
    const tape = within(card).getByRole('slider');
    fireEvent.pointerDown(tape, { pointerId: 2, button: 0, clientX: 300, clientY: 500 });
    fireEvent.pointerMove(tape, { pointerId: 2, clientX: 300 - 10 * PART_QUARTER_PX, clientY: 500 });
    expect(slideOf(card)).toBe(1);
    expect(tape).toHaveAttribute('aria-valuetext', '2h 30m');
    fireEvent.pointerUp(tape, { pointerId: 2, clientX: 300 - 10 * PART_QUARTER_PX, clientY: 500 });
    expect(slideOf(card)).toBe(1);
    // Nothing is sent until the card moves on.
    expect(sent(calls, guessUrl)).toHaveLength(0);
  });

  it('the arrow keys move between the slides, and every slide is named for a screen reader', async () => {
    const { card } = await open(full(feedPicksOpen(), [120, null]));
    const dots = within(within(card).getByRole('navigation', { name: 'Slides' })).getAllByRole('button');
    expect(dots.map((dot) => dot.getAttribute('aria-label'))).toEqual([
      'The job',
      'Part 1 of 2: Tile the floor, 2h',
      'Part 2 of 2: Hang the door, no time yet',
      'Your quote',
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

describe('the job card: the tape', () => {
  it('letting go sets his time, ticks, and brings the next slide after the pause', async () => {
    const { card, calls } = await open(full(feedPicksOpen()), {
      ...answer('feedGuess', full(feedPicksOpen(), [120, null]), { postId: uuid(1) }),
    });
    await swipeOn(card);
    expect(card).not.toHaveTextContent('so far');
    dragTape(card, 8);
    // At once: his time with the tick, the slide's name, and the total at the top.
    expect(card.querySelector('.fj-time')).toHaveTextContent('2h');
    expect(card.querySelector('.fj-time .fj-tick')).not.toBeNull();
    expect(within(card).getByRole('button', { name: 'Part 1 of 2: Tile the floor, 2h' })).toHaveClass(
      'timed',
    );
    expect(card).toHaveTextContent('2h so far');
    expect(slideOf(card)).toBe(1);
    await waitFor(() => expect(slideOf(card)).toBe(2), { timeout: ADVANCE_MS + 1000 });
    expect(sent(calls, guessUrl).map((call) => call.body)).toEqual([{ part: 0, minutes: 120 }]);
    // The total rides on to the next part.
    expect(card).toHaveTextContent('2h so far');
    expect(within(card).getByRole('slider', { name: 'Time for Hang the door' })).toHaveAttribute(
      'aria-valuetext',
      'Not set',
    );
  });

  it('touching the tape again in the pause stops the move; the time is still his when he swipes on', async () => {
    const { card, calls } = await open(full(feedPicksOpen()), {
      ...answer('feedGuess', full(feedPicksOpen(), [150, null]), { postId: uuid(1) }),
    });
    await swipeOn(card);
    dragTape(card, 8);
    // He touches the tape again, and this time drags it on to two and a half hours.
    const tape = within(card).getByRole('slider');
    fireEvent.pointerDown(tape, { pointerId: 3, button: 0, clientX: 300, clientY: 500 });
    await wait(ADVANCE_MS + 300);
    expect(slideOf(card)).toBe(1);
    expect(sent(calls, guessUrl)).toHaveLength(0);
    fireEvent.pointerMove(tape, { pointerId: 3, clientX: 300 - 2 * PART_QUARTER_PX, clientY: 500 });
    fireEvent.pointerUp(tape, { pointerId: 3, clientX: 300 - 2 * PART_QUARTER_PX, clientY: 500 });
    expect(card.querySelector('.fj-time')).toHaveTextContent('2h 30m');
    // A touch and nothing more stops the move again, and sets nothing new.
    dragTape(card, 0);
    await wait(ADVANCE_MS + 300);
    expect(slideOf(card)).toBe(1);
    expect(card).toHaveTextContent('2h 30m so far');
    await swipeOn(card);
    expect(slideOf(card)).toBe(2);
    await waitFor(() => expect(sent(calls, guessUrl)).toHaveLength(1));
    expect(sent(calls, guessUrl)[0]!.body).toEqual({ part: 0, minutes: 150 });
  });

  it('a plain tap on the tape sets nothing', async () => {
    const { card, calls } = await open(full(feedPicksOpen()));
    await swipeOn(card);
    dragTape(card, 0);
    await wait(ADVANCE_MS + 300);
    expect(slideOf(card)).toBe(1);
    expect(within(card).getByRole('slider')).toHaveAttribute('aria-valuetext', 'Not set');
    expect(card).not.toHaveTextContent('so far');
    expect(within(card).getByRole('button', { name: /^Part 1 of 2/ })).not.toHaveClass('timed');
    await swipeOn(card);
    expect(sent(calls, guessUrl)).toHaveLength(0);
  });

  it('the keyboard sets a time on the tape and the card moves on the same way', async () => {
    const { card, calls } = await open(full(feedPicksOpen()), {
      ...answer('feedGuess', full(feedPicksOpen(), [60, null]), { postId: uuid(1) }),
    });
    await swipeOn(card);
    const tape = within(card).getByRole('slider');
    for (let press = 0; press < 4; press += 1) fireEvent.keyDown(tape, { key: 'ArrowRight' });
    // The arrows are the tape's here, not the card's.
    expect(slideOf(card)).toBe(1);
    fireEvent.keyDown(tape, { key: 'Enter' });
    await waitFor(() => expect(slideOf(card)).toBe(2), { timeout: ADVANCE_MS + 1000 });
    expect(sent(calls, guessUrl)[0]!.body).toEqual({ part: 0, minutes: 60 });
  });

  it('a time he has set is his to change until he sends, and a change goes back to his quote', async () => {
    const { card, calls } = await open(full(feedPicksOpen(), [120, 90]), {
      ...answer('feedGuess', full(feedPicksOpen(), [150, 90]), { postId: uuid(1) }),
    });
    await swipeOn(card);
    const tape = within(card).getByRole('slider', { name: 'Time for Tile the floor' });
    expect(tape).toHaveAttribute('aria-valuetext', '2h');
    expect(tape).not.toHaveAttribute('aria-disabled', 'true');
    dragTape(card, 2);
    expect(card.querySelector('.fj-time')).toHaveTextContent('2h 30m');
    // Every other part already has a time: after the pause, his quote, not the next part.
    await waitFor(() => expect(slideOf(card)).toBe(3), { timeout: ADVANCE_MS + 1000 });
    expect(sent(calls, guessUrl).map((call) => call.body)).toEqual([{ part: 0, minutes: 150 }]);
  });

  it('reads the Feed again when the server refuses his time', async () => {
    const { card, calls } = await open(full(feedPicksOpen()), {
      [`POST ${guessUrl}`]: refusal(409, 'locked'),
    });
    await swipeOn(card);
    dragTape(card, 4);
    await swipeOn(card);
    await waitFor(() => expect(calls.filter((call) => call.path === '/v1/feed')).toHaveLength(2));
    // The time the server would not take is not shown as his.
    await waitFor(() => expect(card).not.toHaveTextContent('so far'));
  });
});

describe('the job card: his quote, the last slide of a job open for offers', () => {
  const toQuote = async (card: HTMLElement) => {
    await userEvent.click(within(card).getByRole('button', { name: 'Your quote' }));
    return within(card).getByRole('group', { name: 'Your quote' });
  };

  it('has nothing to slide until every part has a time, and says which way to go', async () => {
    const { card } = await open(full(feedPicksOpen(), [120, null]));
    const slide = await toQuote(card);
    expect(quoteLines(slide)).toEqual(['Tile the floor2h', 'Hang the doorNo time']);
    const back = within(slide).getByRole('button', { name: /Hang the door still needs a time/ });
    expect(within(slide).queryByRole('button', { name: 'Slide to send' })).toBeNull();
    // One tap on it is the way back: it lands on the part with no time.
    await userEvent.click(back);
    expect(slideOf(card)).toBe(2);
  });

  it('takes him back to a part when he taps its line', async () => {
    const { card } = await open(full(feedPicksOpen(), [120, 90]));
    const slide = await toQuote(card);
    await userEvent.click(
      within(slide).getByRole('button', { name: /^Tile the floor: 2h\. Go to this part$/ }),
    );
    expect(slideOf(card)).toBe(1);
  });

  it('is his quote as Handy hands it over: his name, each part and its time, and what he earns for the time', async () => {
    const { card } = await open(full(feedPicksOpen(), [120, 90]));
    const slide = await toQuote(card);
    expect(slideOf(card)).toBe(3);
    expect(await within(slide).findByText('Test’s quote'.replace('’', "'"))).toBeVisible();
    expect(slide).toHaveTextContent('Bathroom floor and door');
    expect(quoteLines(slide)).toEqual(['Tile the floor2h', 'Hang the door1h 30m']);
    // No suggested rate: the middle of his range, and his pay at it from the server's list.
    const sum = slide.querySelector('.fj-quote-sum')!;
    expect(sum).toHaveTextContent('You earn£114for 3½ hours');
    // He does not see or set the customer's price, his day or his free extra here.
    expect(slide).not.toHaveTextContent('£205');
    expect(slide).not.toHaveTextContent('to the customer');
    expect(slide).not.toHaveTextContent('Thu 3 Dec');
    expect(slide).not.toHaveTextContent('Reseal round the shower tray');
    expect(within(slide).queryByRole('slider')).toBeNull();
    expect(within(slide).queryByRole('radio')).toBeNull();
    // The running total has done its work, and one control sends: the slide.
    expect(card).not.toHaveTextContent('so far');
    expect(within(card).queryByRole('button', { name: 'Send' })).toBeNull();
    expect(within(slide).getByRole('button', { name: 'Slide to send' })).toBeEnabled();
  });

  it('says his time the way he would: quarters of an hour, and minutes under the hour', async () => {
    for (const [times, words] of [
      [[45, null], '45 minutes'],
      [[60, null], '1 hour'],
      [[60, 15], '1¼ hours'],
      [[120, 45], '2¾ hours'],
      [[240, 240], '8 hours'],
    ] as const) {
      const { card, unmount } = await open(full(feedPicksOpen(), [...times]));
      const slide = await toQuote(card);
      expect(slide.querySelector('.fj-quote-sum')).toHaveTextContent(`for ${words}`);
      unmount();
    }
  });

  it('sends his times with the price they suggest, his soonest day and the first free extra, by sliding', async () => {
    const { card, calls } = await open(full(feedPicksOpen(), [120, 90]), {
      [`POST ${offerUrl}`]: full(put, [120, 90]),
    });
    const slide = await toQuote(card);
    slideTo(slide, 'Slide to send');
    await waitFor(() => expect(sent(calls, offerUrl)).toHaveLength(1));
    expect(sent(calls, offerUrl)[0]!.body).toEqual({
      pricePence: 20500,
      day: '2026-12-03',
      slot: 'am',
      extra: 'Reseal round the shower tray',
      partMinutes: [120, 90],
    });
  });

  it('a slide let go short of the end sends nothing; to the end, it sends', async () => {
    const { card, calls } = await open(full(feedPicksOpen(), [120, 90]), {
      [`POST ${offerUrl}`]: full(put, [120, 90]),
    });
    const slide = await toQuote(card);
    const track = slide.querySelector<HTMLElement>('.fj-slideto')!;
    Object.defineProperty(track, 'clientWidth', { value: 340 });
    const thumb = within(slide).getByRole('button', { name: 'Slide to send' });
    thumb.setPointerCapture = () => {};
    const pull = (to: number) => {
      fireEvent.pointerDown(thumb, { pointerId: 5, button: 0, clientX: 30, clientY: 600 });
      fireEvent.pointerMove(thumb, { pointerId: 5, clientX: 30 + to, clientY: 600 });
      fireEvent.pointerUp(thumb, { pointerId: 5, clientX: 30 + to, clientY: 600 });
    };
    pull(150);
    await wait(50);
    expect(sent(calls, offerUrl)).toHaveLength(0);
    // The pull was the thumb's, never the card's swipe to another slide.
    expect(slideOf(card)).toBe(3);
    pull(280);
    await waitFor(() => expect(sent(calls, offerUrl)).toHaveLength(1));
  });

  it('starts his price from his own time at Handy’s labour price per minute, inside his range', () => {
    // Handy's price is £205, of which £14 is materials: £191 of labour over Handy's 3h 30m.
    const suggest = { handyLabourPence: 19100, labourPencePerMinute: 19100 / 210, parts: 2 };
    const picks = feedPicksOpen({ suggest });
    // His times add up to Handy's: Handy's price.
    expect(startingPounds(picks, 210)).toBe(205);
    // Half an hour less: £14 of materials and 3h of labour at £191 for 3h 30m.
    expect(startingPounds(picks, 180)).toBe(185);
    expect(startingPounds(picks, 195)).toBe(191);
    // Kept inside his range at both ends.
    expect(startingPounds(picks, 600)).toBe(225);
    expect(startingPounds(picks, 15)).toBe(185);
    // Not suggested yet (he has not timed every part), or Handy has no time to measure from: the middle.
    expect(startingPounds(feedPicksOpen(), 210)).toBe(205);
    expect(startingPounds(feedPicksOpen({ suggest: null }), 180)).toBe(205);
    expect(startingPounds(feedPicksOpen({ suggest: { ...suggest, labourPencePerMinute: null } }), 180)).toBe(
      205,
    );
  });

  it('his times set the price he sends and what he is shown he earns', async () => {
    // Three hours against Handy's 3h 30m: £185 to the customer, the bottom of his range, £100 for him.
    const picks = feedPicksOpen({
      suggest: { handyLabourPence: 19100, labourPencePerMinute: 19100 / 210, parts: 2 },
    });
    const { card, calls } = await open(full(picks, [120, 60]), {
      [`POST ${offerUrl}`]: full(put, [120, 60]),
    });
    const slide = await toQuote(card);
    expect(slide.querySelector('.fj-quote-sum')).toHaveTextContent('You earn£100for 3 hours');
    slideTo(slide, 'Slide to send');
    await waitFor(() => expect(sent(calls, offerUrl)).toHaveLength(1));
    expect(sent(calls, offerUrl)[0]!.body).toMatchObject({ pricePence: 18500, partMinutes: [120, 60] });
  });

  // The captain's choice on review of the either-or lines: the handyman times the option like any
  // line. One of the pair is done, so his hours and price count the line, never both.
  it('shows an either-or option as a part he timed, adds it to no total and sends its time', async () => {
    const picks = feedPicksOpen({
      suggest: { handyLabourPence: 19100, labourPencePerMinute: 19100 / 210, parts: 3 },
    });
    const withOption = (view: FeedPostView): FeedPostView => ({
      ...view,
      parts: [...view.parts, part(2, 'Replace the door', { insteadOf: 1, yourMinutes: 240 })],
    });
    const { card, calls } = await open(withOption(full(picks, [120, 60])), {
      [`POST ${offerUrl}`]: withOption(full(put, [120, 60])),
    });
    const slide = await toQuote(card);
    expect(quoteLines(slide)).toEqual(['Tile the floor2h', 'Hang the door1h', 'Or: Replace the door4h']);
    expect(slide.querySelector('.fj-quote-sum')).toHaveTextContent('You earn£100for 3 hours');
    slideTo(slide, 'Slide to send');
    await waitFor(() => expect(sent(calls, offerUrl)).toHaveLength(1));
    expect(sent(calls, offerUrl)[0]!.body).toMatchObject({ pricePence: 18500, partMinutes: [120, 60, 240] });
  });

  it('sends his offer without times when the job is sold as other parts than the post shows', async () => {
    const picks = feedPicksOpen({
      suggest: { handyLabourPence: 19100, labourPencePerMinute: 19100 / 210, parts: 3 },
    });
    const { card, calls } = await open(full(picks, [120, 90]), {
      [`POST ${offerUrl}`]: full(put, [120, 90]),
    });
    slideTo(await toQuote(card), 'Slide to send');
    await waitFor(() => expect(sent(calls, offerUrl)).toHaveLength(1));
    expect(sent(calls, offerUrl)[0]!.body).not.toHaveProperty('partMinutes');
  });

  it('plays the send, says Sent, moves the Feed down to the next job, and leaves the Feed', async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    const next = feedPost(2, { title: 'Hang a mirror', picks: feedPicksOpen() });
    const { card, feedNow } = await open(
      full(feedPicksOpen(), [120, 90]),
      { [`POST ${offerUrl}`]: full(put, [120, 90]) },
      [next],
    );
    feedNow(full(put, [120, 90]), next);
    slideTo(await toQuote(card), 'Slide to send');
    const status = await within(card).findByText('Sent');
    expect(status.closest('[role="status"]')).toHaveClass('fj-sent', 'sent');
    await waitFor(() => expect(scrolled).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(scrolled.mock.contexts[0]).toBe(screen.getByRole('article', { name: 'Hang a mirror' }));
    // Then it is gone from his inbox: a quote he has sent is under Work.
    await waitFor(
      () => expect(screen.queryByRole('article', { name: 'Bathroom floor and door' })).toBeNull(),
      {
        timeout: 3000,
      },
    );
    expect(screen.queryByText('Sent')).toBeNull();
    expect(screen.queryByText('You are in.')).toBeNull();
    expect(screen.getByRole('article', { name: 'Hang a mirror' })).toBeVisible();
  });

  it('a refused offer comes back to the last slide and says why', async () => {
    const { card } = await open(full(feedPicksOpen(), [120, 90]), {
      [`POST ${offerUrl}`]: refusal(409, 'offers_full'),
    });
    const slide = await toQuote(card);
    slideTo(slide, 'Slide to send');
    expect(await within(slide).findByRole('alert')).toHaveTextContent('Three offers are in already.');
    expect(within(card).queryByText('Sent')).toBeNull();
    expect(within(slide).getByRole('button', { name: 'Slide to send' })).toBeEnabled();
  });

  it('sends every time the tape can show, a part of twelve hours included', async () => {
    const { card, calls } = await open(full(feedPicksOpen(), [720, 90]), {
      [`POST ${offerUrl}`]: full(put, [720, 90]),
    });
    slideTo(await toQuote(card), 'Slide to send');
    await waitFor(() => expect(sent(calls, offerUrl)).toHaveLength(1));
    expect(sent(calls, offerUrl)[0]!.body).toMatchObject({ partMinutes: [720, 90] });
  });

  it('cannot send with no day in his diary', async () => {
    const { card } = await open(full(feedPicksOpen({ soonest: null, days: [] }), [120, 90]));
    // Page one has no free slot to name.
    expect(card).not.toHaveTextContent('Fills your');
    const slide = await toQuote(card);
    expect(within(slide).getByRole('note')).toHaveTextContent('Your diary has no free day for this job');
    expect(within(slide).queryByRole('button', { name: 'Slide to send' })).toBeNull();
  });

  describe('materials, changed from his quote', () => {
    const materials = async (card: HTMLElement) => {
      const slide = await toQuote(card);
      const row = slide.querySelector<HTMLElement>('.fj-quote-mat > summary')!;
      expect(row).toHaveTextContent('Materials£7');
      await userEvent.click(row);
      return { slide, row };
    };

    it('a changed quantity sends that line only, and the price moves by the whole-pound difference', async () => {
      const { card, calls } = await open(full(feedPicksOpen(), [120, 90]), {
        [`POST ${offerUrl}`]: full(put, [120, 90]),
      });
      const { slide, row } = await materials(card);
      await userEvent.click(within(slide).getByRole('button', { name: 'More Tap washer' }));
      expect(within(slide).getByLabelText('Quantity of Tap washer')).toHaveTextContent('3');
      // What he buys, at cost: a third washer is £1.50 more. Never what the customer pays for it.
      expect(row).toHaveTextContent('Materials£8.50');
      expect(slide).not.toHaveTextContent('£208');
      slideTo(slide, 'Slide to send');
      await waitFor(() => expect(sent(calls, offerUrl)).toHaveLength(1));
      const body = sent(calls, offerUrl)[0]!.body as Record<string, unknown>;
      // At cost plus 100% the customer pays £3 more.
      expect(body.pricePence).toBe(20800);
      expect(body.materials).toEqual([
        {
          lineKey: 'tap',
          items: [
            { ref: 'washer', quantity: 3, customerSupplies: false },
            { name: 'Sealant', unitCostPence: 400, quantity: 1, customerSupplies: false },
            { ref: 'shelf', quantity: 1, customerSupplies: true },
          ],
        },
      ]);
    });

    it('marking an item as the customer’s lowers the price sent, and an untouched list sends none', async () => {
      const first = await open(full(feedPicksOpen(), [120, 90]), {
        [`POST ${offerUrl}`]: full(put, [120, 90]),
      });
      const opened = await materials(first.card);
      const washer = within(opened.slide).getByRole('checkbox', { name: 'Customer supplies Tap washer' });
      expect(washer.closest('label')).toHaveTextContent('Customer brings');
      await userEvent.click(washer);
      expect(opened.row).toHaveTextContent('Materials£4');
      // He looks back at a part: his changes are kept.
      await swipeBack(first.card);
      slideTo(await toQuote(first.card), 'Slide to send');
      await waitFor(() => expect(sent(first.calls, offerUrl)).toHaveLength(1));
      expect((sent(first.calls, offerUrl)[0]!.body as Record<string, unknown>).pricePence).toBe(19900);
      first.unmount();

      const second = await open(full(feedPicksOpen(), [120, 90]), {
        [`POST ${offerUrl}`]: full(put, [120, 90]),
      });
      slideTo(await toQuote(second.card), 'Slide to send');
      await waitFor(() => expect(sent(second.calls, offerUrl)).toHaveLength(1));
      expect(sent(second.calls, offerUrl)[0]!.body).not.toHaveProperty('materials');
    });

    it('removes a part with the bin, and keeps adding one behind a tap', async () => {
      const { card } = await open(full(feedPicksOpen(), [120, 90]));
      const { slide, row } = await materials(card);
      await userEvent.click(within(slide).getByRole('button', { name: 'Remove Sealant' }));
      expect(row).toHaveTextContent('Materials£3');
      // Adding one is behind "+ Add a part", and the fields for a part that is not on the list wait
      // for "Not on the list?".
      await userEvent.click(within(slide).getByText('+ Add a part'));
      expect(within(slide).getByRole('searchbox', { name: 'Add a material' })).toBeVisible();
      expect(within(slide).queryByLabelText('Part name')).toBeNull();
      const own = within(slide).getByRole('button', { name: 'Not on the list?' });
      expect(own).toHaveAttribute('aria-expanded', 'false');
      await userEvent.click(own);
      expect(within(slide).getByLabelText('Part name')).toBeVisible();
      await userEvent.click(own);
      expect(within(slide).queryByLabelText('Part name')).toBeNull();
    });

    it('adds a part not on the list as an estimate, and words a material refusal', async () => {
      const { card, calls } = await open(full(feedPicksOpen(), [120, 90]), {
        [`POST ${offerUrl}`]: refusal(422, 'unknown_material'),
      });
      const { slide, row } = await materials(card);
      await userEvent.click(within(slide).getByText('+ Add a part'));
      await userEvent.click(within(slide).getByRole('button', { name: 'Not on the list?' }));
      await userEvent.type(within(slide).getByLabelText('Part name'), 'Silicone gun');
      await userEvent.type(within(slide).getByLabelText('Estimated cost in pounds'), '5');
      await userEvent.click(within(slide).getByRole('button', { name: 'Add this part' }));
      expect(row).toHaveTextContent('Materials£12');
      slideTo(slide, 'Slide to send');
      await waitFor(() => expect(sent(calls, offerUrl)).toHaveLength(1));
      const body = sent(calls, offerUrl)[0]!.body as {
        pricePence: number;
        materials: { items: unknown[] }[];
      };
      expect(body.pricePence).toBe(21500);
      expect(body.materials[0]!.items.at(-1)).toEqual({
        name: 'Silicone gun',
        unitCostPence: 500,
        quantity: 1,
        customerSupplies: false,
      });
      expect(await within(card).findByRole('alert')).toHaveTextContent(
        'That material is not on the price list.',
      );
    });
  });
});

describe('the job card: a paid job', () => {
  const claimed = feedPicks({
    state: 'claimed',
    why: 'held_by_you',
    handyPricePence: null,
    day: '2026-12-03',
    slot: 'am',
    yourClaim: { day: '2026-12-03', slot: 'am', dropBars: true },
  });
  const toClaim = async (card: HTMLElement) => {
    await userEvent.click(within(card).getByRole('button', { name: 'Check and claim' }));
    return within(card).getByRole('group', { name: 'Check and claim' });
  };

  it('shows his pay and the customer’s day on page one, never her price, and nothing there claims it', async () => {
    const { card } = await open(full(feedPicksClaimable({ urgent: true })));
    expect(slideOf(card)).toBe(0);
    const page = within(card).getByRole('group', { name: 'The job' });
    expect(page).toHaveTextContent('Urgent');
    expect(page).not.toHaveTextContent('Paid');
    expect(page).toHaveTextContent('£143.50 for you');
    expect(page).toHaveTextContent('Thu 3 Dec, morning');
    // His pay is settled, so there is no range to draw him in, and never her price.
    expect(page).not.toHaveTextContent('Around');
    expect(card).not.toHaveTextContent('£205');
    expect(within(card).queryByRole('button', { name: /Claim this job|Slide to claim/ })).toBeNull();
    // A paid job that is not urgent has no badge at all.
    const calm = await open(feedPost(2, { title: 'Fit a blind', picks: feedPicksClaimable() }));
    expect(calm.card.querySelector('.hp-paid')).toBeNull();
  });

  it('is claimed by sliding on its last slide, with his pay, her day and what to bring, and leaves the Feed', async () => {
    const { card, calls, feedNow } = await open(full(feedPicksClaimable({ urgent: true }), [120, 90]), {
      [`POST ${claimUrl}`]: full(claimed, [120, 90]),
    });
    feedNow(full(claimed, [120, 90]));
    const slide = await toClaim(card);
    // A paid job has no quote to send: after the parts comes the claim.
    expect(slideOf(card)).toBe(3);
    expect(within(card).queryByRole('button', { name: 'Your quote' })).toBeNull();
    const job = within(slide).getByRole('group', { name: 'Your job' });
    expect(await within(job).findByText("Test's job")).toBeVisible();
    expect(job).toHaveTextContent('Paid · urgent');
    expect(quoteLines(slide)).toEqual(['Tile the floor2h', 'Hang the door1h 30m']);
    expect(job.querySelector('.fj-quote-sum')).toHaveTextContent('You earn£143.50Thu 3 Dec, morning');
    expect(card).not.toHaveTextContent('£205');
    expect(within(slide).queryByRole('slider')).toBeNull();
    expect(within(slide).queryByRole('radio')).toBeNull();
    // The materials he buys, at cost, and that he is repaid: to read, not to change.
    await userEvent.click(slide.querySelector('.fj-quote-mat > summary')!);
    expect(within(slide).getByRole('region', { name: 'Materials' })).toHaveTextContent('Total at cost £7');
    expect(slide).toHaveTextContent('You buy these and are repaid at cost from your receipt.');
    expect(within(slide).queryByRole('button', { name: 'More Tap washer' })).toBeNull();
    slideTo(slide, 'Slide to claim');
    await waitFor(() => expect(sent(calls, claimUrl)).toHaveLength(1));
    expect(await within(card).findByText('Claimed')).toBeVisible();
    // A job he has claimed is his work now, not something in his inbox.
    await waitFor(
      () => expect(screen.queryByRole('article', { name: 'Bathroom floor and door' })).toBeNull(),
      {
        timeout: 3000,
      },
    );
    expect(await screen.findByRole('region', { name: 'Waiting for jobs' })).toBeVisible();
  });

  // The founder's ruling: a job paid as Priority is due sooner, and the post says so before he claims it.
  it('marks a job paid as Priority on its first page and on the claim slide', async () => {
    const { card } = await open(full(feedPicksClaimable({ priority: true }), [120, 90]));
    expect(within(card).getByRole('group', { name: 'The job' })).toHaveTextContent('Priority');
    const slide = await toClaim(card);
    const job = within(slide).getByRole('group', { name: 'Your job' });
    await within(job).findByText("Test's job");
    expect(job).toHaveTextContent('Paid · Priority');
  });

  it('can be timed by swiping, and claimed whatever he has timed', async () => {
    const { card, calls } = await open(full(feedPicksClaimable(), [120, null]), {
      [`POST ${claimUrl}`]: full(claimed, [120, null]),
    });
    await swipeOn(card);
    expect(within(card).getByRole('slider', { name: 'Time for Tile the floor' })).toBeVisible();
    const slide = await toClaim(card);
    // A part he has not timed is listed without a time, and nothing asks for one.
    expect(quoteLines(slide)).toEqual(['Tile the floor2h', 'Hang the door']);
    expect(within(slide).queryByRole('note')).toBeNull();
    slideTo(slide, 'Slide to claim');
    await waitFor(() => expect(sent(calls, claimUrl)).toHaveLength(1));
    expect(sent(calls, guessUrl)).toHaveLength(0);
  });

  it('a claim somebody else got first says so', async () => {
    const { card } = await open(full(feedPicksClaimable(), [120, 90]), {
      [`POST ${claimUrl}`]: refusal(409, 'taken'),
    });
    const slide = await toClaim(card);
    slideTo(slide, 'Slide to claim');
    expect(await within(slide).findByRole('alert')).toHaveTextContent('Somebody was first.');
    expect(within(slide).getByRole('button', { name: 'Slide to claim' })).toBeEnabled();
  });
});

describe('the job card: who gets it', () => {
  it('a job he cannot act on is not on the Feed at all', async () => {
    for (const picks of [
      null,
      feedPicks({ why: 'not_eligible' }),
      feedPicks({ state: 'taken', why: 'taken' }),
      put,
    ]) {
      const { unmount } = renderApp({
        answers: {
          ...answer('me', meAs('contractor')),
          ...answer('feed', { posts: [feedPost(1, { picks })], next: null }),
        },
        at: '/feed',
      });
      expect(await screen.findByRole('region', { name: 'Waiting for jobs' })).toBeVisible();
      expect(screen.queryByRole('article')).toBeNull();
      expect(screen.queryByRole('slider')).toBeNull();
      unmount();
    }
  });

  it('a job of one part is the card too: page one, the part, his quote', async () => {
    const { card } = await open(feedPost(1, { picks: feedPicksOpen() }));
    expect(card).toHaveClass('fj');
    expect(
      within(within(card).getByRole('navigation', { name: 'Slides' }))
        .getAllByRole('button')
        .map((dot) => dot.getAttribute('aria-label')),
    ).toEqual(['The job', 'Part 1 of 1: Fix a dripping tap, no time yet', 'Your quote']);
    expect(card).not.toHaveTextContent('Swipe to time the job');
  });
});

// "Not for me" (the founder, 27 Nov 2026): a cross on the picture, a reason if he likes, and Undo.
describe('the job card: not for me', () => {
  const passUrl = `/v1/feed/${uuid(1)}/pass`;
  const passed = (reason: 'too_far' | null) => ({ ...full(feedPicksOpen()), passed: { reason } });

  it('passes on the job with one tap, then takes the reason he taps, and the Feed moves on', async () => {
    const { card, calls, feedNow } = await open(full(feedPicksOpen()), {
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
    const { card, calls } = await open(full(feedPicksOpen()), {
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
