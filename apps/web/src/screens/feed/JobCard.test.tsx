// @vitest-environment jsdom
/**
 * The job card: a job he can time or claim. Each slide, each gesture's rule, the pause after the
 * tape and its cancel, his times on a job nobody has booked, the paid job he claims by sliding, and
 * the card with every optional field absent.
 */
import type { FeedPicksView, FeedPostView } from '@handy-os/contracts';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { feedPicks, feedPicksClaimable, feedPicksOpen, feedPost, meAs, uuid } from '../../test/fixtures';
import { answer, refusal, renderApp, type Call } from '../../test/harness';
import { ADVANCE_MS, PART_QUARTER_PX } from './JobCard';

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

const claimUrl = `/v1/feed/${uuid(1)}/claim`;
const guessUrl = `/v1/feed/${uuid(1)}/guess`;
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
    // About what it would pay him: nobody has booked it, and there is nothing for him to price.
    expect(page).toHaveTextContent('Around £144');
    expect(page).toHaveTextContent('Not booked yet');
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
    // The picture of the whole job fills the card, and how far through he is shows on the one bar.
    expect(
      within(card).getByRole('img', { name: 'Photo 1 of 1: The bathroom from the landing' }),
    ).toBeVisible();
    expect(card.querySelector<HTMLElement>('.fj-progress i')!.style.width).toBe('25%');
  });

  it('marks a paid job back up as urgent on its first page', async () => {
    const { card } = await open(full(feedPicksClaimable({ urgent: true })));
    expect(within(card).getByRole('group', { name: 'The job' })).toHaveTextContent('Urgent');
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

  it("keeps Handy's own time for a part back until his is set", async () => {
    const view = full(feedPicksOpen(), [120, null]);
    view.parts[0]!.estimateMinutes = 180;
    view.parts[1]!.estimateMinutes = 60;
    view.parts[1]!.description = 'Hang the door the customer has bought.';
    const { card } = await open(view);
    await swipeOn(card);
    await userEvent.click(within(card).getByRole('button', { name: 'Show more detail' }));
    expect(card).toHaveTextContent('Handy said 3h');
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
    // After the parts, one last slide: his times.
    await swipeOn(card);
    expect(slideOf(card)).toBe(3);
    expect(within(card).getByRole('group', { name: 'Your times' })).toBeVisible();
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
      'Your times',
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

  it('a time he has set is his for good: the tape is locked when he goes back', async () => {
    const { card } = await open(full(feedPicksOpen(), [120, null]));
    await swipeOn(card);
    const tape = within(card).getByRole('slider', { name: 'Time for Tile the floor' });
    expect(tape).toHaveAttribute('aria-valuetext', '2h');
    expect(tape).toHaveAttribute('aria-disabled', 'true');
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

describe('the job card: his times, the last slide of a job nobody has booked', () => {
  const toTimes = async (card: HTMLElement) => {
    await userEvent.click(within(card).getByRole('button', { name: 'Your times' }));
    return within(card).getByRole('group', { name: 'Your times' });
  };

  it('says which part still needs a time, and one tap takes him back to it', async () => {
    const { card } = await open(full(feedPicksOpen(), [120, null]));
    const slide = await toTimes(card);
    expect(quoteLines(slide)).toEqual(['Tile the floor2h', 'Hang the doorNo time']);
    const back = within(slide).getByRole('button', { name: /Hang the door still needs a time/ });
    // One tap on it is the way back: it lands on the part with no time.
    await userEvent.click(back);
    expect(slideOf(card)).toBe(2);
  });

  it('is his times as Handy hands them over: his name, each part and its time, and nothing to price or send', async () => {
    const view = full(feedPicksOpen(), [120, 90]);
    view.parts[0]!.estimateMinutes = 180;
    const { card } = await open(view);
    const slide = await toTimes(card);
    expect(slideOf(card)).toBe(3);
    expect(await within(slide).findByText("Test's times")).toBeVisible();
    expect(slide).toHaveTextContent('Bathroom floor and door');
    expect(quoteLines(slide)).toEqual(['Tile the floorHandy said 3h2h', 'Hang the door1h 30m']);
    expect(slide.querySelector('.fj-quote-sum')).toHaveTextContent('Your time for the job3½ hours');
    expect(within(slide).getByRole('note')).toHaveTextContent('Not booked yet.');
    expect(slide).not.toHaveTextContent(/message the handymen/);
    // No handyman prices a job: no pay to set, no day, no free extra, and nothing to slide.
    expect(slide).not.toHaveTextContent('£114');
    expect(within(slide).queryByRole('slider')).toBeNull();
    expect(within(slide).queryByRole('radio')).toBeNull();
    expect(within(card).queryByRole('button', { name: /send|slide to/i })).toBeNull();
    // The running total has done its work.
    expect(card).not.toHaveTextContent('so far');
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
      const slide = await toTimes(card);
      expect(slide.querySelector('.fj-quote-sum')).toHaveTextContent(`Your time for the job${words}`);
      unmount();
    }
  });

  // The captain's choice on review of the either-or lines: the handyman times the option like any
  // line. One of the pair is done, so his hours count the line, never both.
  it('shows an either-or option as a part he timed, and adds it to no total', async () => {
    const view = full(feedPicksOpen(), [120, 60]);
    const { card } = await open({
      ...view,
      parts: [...view.parts, part(2, 'Replace the door', { insteadOf: 1, yourMinutes: 240 })],
    });
    const slide = await toTimes(card);
    expect(quoteLines(slide)).toEqual(['Tile the floor2h', 'Hang the door1h', 'Or: Replace the door4h']);
    expect(slide.querySelector('.fj-quote-sum')).toHaveTextContent('Your time for the job3 hours');
  });
});

describe('the job card: a paid job', () => {
  const claimed = feedPicks({
    state: 'claimed',
    why: 'held_by_you',
    day: '2026-12-03',
    slot: 'am',
    yourClaim: { day: '2026-12-03', slot: 'am', dropBars: true, handBackUntil: null },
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
  it('a job he cannot act on, or has timed in full, is not on the Feed at all', async () => {
    for (const post of [
      feedPost(1, { picks: null }),
      feedPost(1, { picks: feedPicks({ why: 'not_eligible' }) }),
      feedPost(1, { picks: feedPicks({ state: 'taken', why: 'taken' }) }),
      feedPost(1, { picks: feedPicksOpen(), revealed: true }),
    ]) {
      const { unmount } = renderApp({
        answers: {
          ...answer('me', meAs('contractor')),
          ...answer('feed', { posts: [post], next: null }),
        },
        at: '/feed',
      });
      expect(await screen.findByRole('region', { name: 'Waiting for jobs' })).toBeVisible();
      expect(screen.queryByRole('article')).toBeNull();
      expect(screen.queryByRole('slider')).toBeNull();
      unmount();
    }
  });

  it('a job of one part is the card too: page one, the part, his times', async () => {
    const { card } = await open(feedPost(1, { picks: feedPicksOpen() }));
    expect(card).toHaveClass('fj');
    expect(
      within(within(card).getByRole('navigation', { name: 'Slides' }))
        .getAllByRole('button')
        .map((dot) => dot.getAttribute('aria-label')),
    ).toEqual(['The job', 'Part 1 of 1: Fix a dripping tap, no time yet', 'Your times']);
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
