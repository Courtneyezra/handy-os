// @vitest-environment jsdom
/**
 * The job card: a job he can price or claim. Each slide, each gesture's rule, the pause after the
 * tape and its cancel, the one button and when it shows, and the card with every optional field
 * absent.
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
const swipeOn = (card: HTMLElement) => drag(card.querySelector('.fj-media')!, -120, 6);
const swipeBack = (card: HTMLElement) => drag(card.querySelector('.fj-media')!, 120, 6);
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
const wait = (ms: number) => act(() => new Promise<void>((done) => setTimeout(done, ms)));

afterEach(() => vi.restoreAllMocks());

describe('the job card: page one', () => {
  it('shows the job, its district, its summary and the parts with their sizes, and no tape', async () => {
    const { card } = await open(full(feedPicksOpen()));
    expect(slideOf(card)).toBe(0);
    const page = within(card).getByRole('group', { name: 'The job' });
    expect(within(page).getByRole('heading', { name: 'Bathroom floor and door' })).toBeVisible();
    expect(page).toHaveTextContent('NG5');
    expect(page).toHaveTextContent('2 parts, customer supplies tiles and door');
    const parts = within(page).getByRole('list', { name: 'Parts' });
    expect(
      within(parts)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Tile the floor330 x 242 cm, about 99 tiles', 'Hang the door762 x 1981 mm']);
    expect(within(card).queryByRole('slider')).toBeNull();
    // No button takes him on: he swipes. The one button of the flow is on the last slide.
    expect(within(card).queryByRole('button', { name: /^(next|back|send|put .*|claim .*)$/i })).toBeNull();
    // Handy's price and range wait for the last slide.
    expect(card).not.toHaveTextContent('£');
    // The picture of the whole job fills the card.
    expect(
      within(card).getByRole('img', { name: 'Photo 1 of 1: The bathroom from the landing' }),
    ).toBeVisible();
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
    expect(
      within(card)
        .getAllByRole('listitem')
        .slice(0, 2)
        .map((item) => item.textContent),
    ).toEqual(['Fix a dripping tap', 'Put up a shelf']);
    // No picture: nothing to tap, and nothing broken.
    expect(within(card).queryByRole('img')).toBeNull();
    expect(within(card).queryByRole('button', { name: /Clear the details away/ })).toBeNull();
    swipeOn(card);
    const slide = within(card).getByRole('group', { name: 'Part 1 of 2: Fix a dripping tap' });
    expect(within(slide).getByRole('slider', { name: 'Time for Fix a dripping tap' })).toBeVisible();
    // Nothing more to read, so the sheet has nothing to pull up.
    expect(within(card).queryByRole('button', { name: 'Show more detail' })).toBeNull();
    drag(slide, 0, -80);
    expect(sheetOf(card)).toBe('rest');
  });
});

describe('the job card: a part', () => {
  it('rests on the name, the sizes, the supply note and the tape; raised it adds the rest', async () => {
    const { card } = await open(full(feedPicksOpen()));
    swipeOn(card);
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
    expect(within(slide).getByRole('heading', { name: 'Not included' })).toBeVisible();
    expect(slide).toHaveTextContent('Levelling the floor');
    expect(within(slide).getByRole('heading', { name: 'Check on arrival' })).toBeVisible();
    expect(slide).toHaveTextContent('Whether the boards are sound');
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
    swipeOn(card);
    await userEvent.click(within(card).getByRole('button', { name: 'Show more detail' }));
    expect(card).toHaveTextContent('Handy said 3h');
    swipeOn(card);
    await userEvent.click(within(card).getByRole('button', { name: 'Show more detail' }));
    expect(card).not.toHaveTextContent('Handy said');
  });

  it('shows the pictures of a part as thumbnails to tap, and a video keeps its sound button', async () => {
    const { card } = await open(full(feedPicksOpen()));
    swipeOn(card);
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
    swipeOn(card);
    expect(within(card).queryByRole('list', { name: 'Pictures' })).toBeNull();
    expect(within(card).getByLabelText('Video 1 of 1: The door frame')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Turn sound on' })).toBeVisible();
    expect(within(card).getByRole('button', { name: 'Play the video' })).toBeVisible();
  });
});

describe('the job card: gestures', () => {
  it('a sideways swipe moves between the slides, and stops at each end', async () => {
    const { card } = await open(full(feedPicksOpen()));
    swipeBack(card);
    expect(slideOf(card)).toBe(0);
    swipeOn(card);
    expect(slideOf(card)).toBe(1);
    // A swipe on the sheet moves on as well.
    drag(card.querySelector('.fj-slide')!, -120, 4);
    expect(slideOf(card)).toBe(2);
    swipeOn(card);
    expect(slideOf(card)).toBe(3);
    // After the parts, his price and day, then the last slide.
    expect(within(card).getByRole('group', { name: 'Your price and day' })).toBeVisible();
    swipeOn(card);
    expect(slideOf(card)).toBe(4);
    expect(within(card).getByRole('group', { name: 'Check and send' })).toBeVisible();
    swipeOn(card);
    expect(slideOf(card)).toBe(4);
    swipeBack(card);
    expect(slideOf(card)).toBe(3);
    // Too short to be a swipe.
    drag(card.querySelector('.fj-media')!, -30, 2);
    expect(slideOf(card)).toBe(3);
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
    swipeOn(card);
    fireEvent.click(picture(card));
    expect(sheetOf(card)).toBe('rest');
    // Moving on brings a cleared sheet back.
    await userEvent.click(picture(card));
    expect(sheetOf(card)).toBe('clear');
    swipeOn(card);
    expect(sheetOf(card)).toBe('rest');
  });

  it('a drag up on the sheet raises it and a drag down lowers it; on the picture it is the Feed’s scroll', async () => {
    const { card } = await open(full(feedPicksOpen()));
    swipeOn(card);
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

  it('a drag on the tape sets a time and never changes the slide', async () => {
    const { card, calls } = await open(full(feedPicksOpen()));
    swipeOn(card);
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

  it('the arrow keys move between the slides, and every dot says what it is', async () => {
    const { card } = await open(full(feedPicksOpen(), [120, null]));
    const dots = within(within(card).getByRole('navigation', { name: 'Slides' })).getAllByRole('button');
    expect(dots.map((dot) => dot.getAttribute('aria-label'))).toEqual([
      'The job',
      'Part 1 of 2: Tile the floor, 2h',
      'Part 2 of 2: Hang the door, no time yet',
      'Your price and day',
      'Check and send',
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
    swipeOn(card);
    expect(card).not.toHaveTextContent('so far');
    dragTape(card, 8);
    // At once: his time with the tick, the dot, and the total at the top.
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
    swipeOn(card);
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
    swipeOn(card);
    expect(slideOf(card)).toBe(2);
    await waitFor(() => expect(sent(calls, guessUrl)).toHaveLength(1));
    expect(sent(calls, guessUrl)[0]!.body).toEqual({ part: 0, minutes: 150 });
  });

  it('a plain tap on the tape sets nothing', async () => {
    const { card, calls } = await open(full(feedPicksOpen()));
    swipeOn(card);
    dragTape(card, 0);
    await wait(ADVANCE_MS + 300);
    expect(slideOf(card)).toBe(1);
    expect(within(card).getByRole('slider')).toHaveAttribute('aria-valuetext', 'Not set');
    expect(card).not.toHaveTextContent('so far');
    expect(within(card).getByRole('button', { name: /^Part 1 of 2/ })).not.toHaveClass('timed');
    swipeOn(card);
    expect(sent(calls, guessUrl)).toHaveLength(0);
  });

  it('the keyboard sets a time on the tape and the card moves on the same way', async () => {
    const { card, calls } = await open(full(feedPicksOpen()), {
      ...answer('feedGuess', full(feedPicksOpen(), [60, null]), { postId: uuid(1) }),
    });
    swipeOn(card);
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
    swipeOn(card);
    const tape = within(card).getByRole('slider', { name: 'Time for Tile the floor' });
    expect(tape).toHaveAttribute('aria-valuetext', '2h');
    expect(tape).toHaveAttribute('aria-disabled', 'true');
  });

  it('reads the Feed again when the server refuses his time', async () => {
    const { card, calls } = await open(full(feedPicksOpen()), {
      [`POST ${guessUrl}`]: refusal(409, 'locked'),
    });
    swipeOn(card);
    dragTape(card, 4);
    swipeOn(card);
    await waitFor(() => expect(calls.filter((call) => call.path === '/v1/feed')).toHaveLength(2));
    // The time the server would not take is not shown as his.
    await waitFor(() => expect(card).not.toHaveTextContent('so far'));
  });
});

describe('the job card: his price and day, and the last slide, open for offers', () => {
  const toPrice = async (card: HTMLElement) => {
    await userEvent.click(within(card).getByRole('button', { name: 'Your price and day' }));
    return within(card).getByRole('group', { name: 'Your price and day' });
  };
  const toConfirm = async (card: HTMLElement) => {
    await userEvent.click(within(card).getByRole('button', { name: 'Check and send' }));
    return within(card).getByRole('group', { name: 'Check and send' });
  };

  it('has no button until every part has a time, and says which way to swipe', async () => {
    const { card } = await open(full(feedPicksOpen(), [120, null]));
    const slide = await toConfirm(card);
    const times = within(slide).getByRole('list', { name: 'Your times' });
    expect(
      within(times)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Tile the floor2h', 'Hang the doorNo time yet', 'Total2h']);
    expect(within(slide).getByRole('note')).toHaveTextContent(
      'Hang the door still needs a time. Swipe right to go back',
    );
    expect(within(slide).queryByRole('button', { name: 'Send' })).toBeNull();
    expect(within(slide).queryByRole('slider')).toBeNull();
    expect(slide).not.toHaveTextContent('£');
    swipeBack(card);
    expect(slideOf(card)).toBe(3);
  });

  it('sets his price on a tape within his range, with his pay beside it, and does not move on', async () => {
    const { card } = await open(full(feedPicksOpen(), [120, 90]));
    const slide = await toPrice(card);
    expect(slideOf(card)).toBe(3);
    // The same tape as a time: whole pounds, the ends of his range as its ends.
    const price = within(slide).getByRole('slider', { name: 'Your price' });
    expect(price).toHaveAttribute('aria-valuemin', '185');
    expect(price).toHaveAttribute('aria-valuemax', '225');
    // No suggested rate: the middle of his range, with his pay from the server's list.
    expect(price).toHaveAttribute('aria-valuenow', '205');
    expect(price).toHaveAttribute('aria-valuetext', '£205');
    expect(within(slide).queryByRole('slider', { name: /Time for/ })).toBeNull();
    expect(slide.querySelector('input[type="range"]')).toBeNull();
    expect(slide).toHaveTextContent('£205');
    expect(slide).toHaveTextContent('£114 for you');
    expect(slide).toHaveTextContent("Handy's range: £185 to £225");
    expect(slide).toHaveTextContent('Thu 3 Dec, morning');
    // While he drags, what he would earn follows the price under the pointer.
    fireEvent.pointerDown(price, { pointerId: 4, button: 0, clientX: 300, clientY: 500 });
    fireEvent.pointerMove(price, { pointerId: 4, clientX: 300 + 6 * 7.5, clientY: 500 });
    expect(slide).toHaveTextContent('£199');
    expect(slide).toHaveTextContent('£109.80 for you');
    fireEvent.pointerUp(price, { pointerId: 4, clientX: 300 + 6 * 7.5, clientY: 500 });
    expect(price).toHaveAttribute('aria-valuenow', '199');
    // The tape stops at the ends of his range.
    for (let press = 0; press < 30; press += 1) fireEvent.keyDown(price, { key: 'ArrowLeft' });
    fireEvent.keyDown(price, { key: 'Enter' });
    expect(price).toHaveAttribute('aria-valuenow', '185');
    for (let press = 0; press < 14; press += 1) fireEvent.keyDown(price, { key: 'ArrowRight' });
    fireEvent.keyDown(price, { key: 'Enter' });
    expect(slide).toHaveTextContent('£199');
    // Letting go of this tape moves nothing: the arrows and the drag were the tape's, and he swipes on.
    await wait(ADVANCE_MS + 300);
    expect(slideOf(card)).toBe(3);
    // No button to send here.
    expect(within(slide).queryByRole('button', { name: 'Send' })).toBeNull();
  });

  it('shows the free extra he has chosen in one line, and the choices only when he asks', async () => {
    const { card } = await open(full(feedPicksOpen(), [120, 90]));
    const slide = await toPrice(card);
    expect(slide).toHaveTextContent('Your free extraReseal round the shower tray');
    expect(within(slide).queryByRole('radio')).toBeNull();
    await userEvent.click(within(slide).getByRole('button', { name: 'Change your free extra' }));
    expect(within(slide).getAllByRole('radio')).toHaveLength(3);
    await userEvent.click(within(slide).getByRole('radio', { name: 'Bleed the radiators' }));
    expect(within(slide).queryByRole('radio')).toBeNull();
    expect(slide).toHaveTextContent('Your free extraBleed the radiators');
  });

  it('starts on his soonest day, and lets him choose another of his free days', async () => {
    const { card } = await open(full(feedPicksOpen(), [120, 90]));
    const slide = await toPrice(card);
    expect(slide).toHaveTextContent('Your dayThu 3 Dec, morning');
    expect(within(slide).queryByRole('radio')).toBeNull();
    await userEvent.click(within(slide).getByRole('button', { name: 'Change your day' }));
    const days = within(slide).getAllByRole('radio');
    expect(days.map((day) => day.textContent)).toEqual([
      'Thu 3 Dec, morning',
      'Thu 3 Dec, afternoon',
      'Mon 7 Dec, morning',
    ]);
    expect(days[0]).toHaveAttribute('aria-checked', 'true');
    // Only one list of choices is open at a time.
    await userEvent.click(within(slide).getByRole('button', { name: 'Change your free extra' }));
    expect(within(slide).queryByRole('radio', { name: 'Mon 7 Dec, morning' })).toBeNull();
    await userEvent.click(within(slide).getByRole('button', { name: 'Change your day' }));
    await userEvent.click(within(slide).getByRole('radio', { name: 'Mon 7 Dec, morning' }));
    expect(within(slide).queryByRole('radio')).toBeNull();
    expect(slide).toHaveTextContent('Your dayMon 7 Dec, morning');
    // With one free day there is nothing to change.
    const one = await open(
      feedPost(2, { picks: feedPicksOpen({ days: [{ day: '2026-12-03', slot: 'am' }] }) }),
    );
    await userEvent.click(within(one.card).getByRole('button', { name: 'Your price and day' }));
    expect(within(one.card).queryByRole('button', { name: 'Change your day' })).toBeNull();
  });

  it('checks his times, price, pay, day and free extra, then sends them with one button', async () => {
    const { card, calls } = await open(full(feedPicksOpen(), [120, 90]), {
      [`POST ${offerUrl}`]: full(put, [120, 90]),
    });
    const priced = await toPrice(card);
    const price = within(priced).getByRole('slider', { name: 'Your price' });
    for (let press = 0; press < 6; press += 1) fireEvent.keyDown(price, { key: 'ArrowLeft' });
    fireEvent.keyDown(price, { key: 'Enter' });
    await userEvent.click(within(priced).getByRole('button', { name: 'Change your free extra' }));
    await userEvent.click(within(priced).getByRole('radio', { name: 'Bleed the radiators' }));
    await userEvent.click(within(priced).getByRole('button', { name: 'Change your day' }));
    await userEvent.click(within(priced).getByRole('radio', { name: 'Mon 7 Dec, morning' }));
    swipeOn(card);
    expect(slideOf(card)).toBe(4);
    const slide = within(card).getByRole('group', { name: 'Check and send' });
    expect(within(slide).getByRole('list', { name: 'Your times' })).toHaveTextContent('Total3h 30m');
    // A summary, with nothing to set.
    expect(within(slide).queryByRole('slider')).toBeNull();
    expect(within(slide).queryByRole('radio')).toBeNull();
    expect([...slide.querySelectorAll('.fj-sum > div')].map((row) => row.textContent)).toEqual([
      'Your price£199 to the customer',
      'You earn£109.80',
      'Your dayMon 7 Dec, morning',
      'Free extraBleed the radiators',
    ]);
    // One button in the whole card.
    expect(within(card).getAllByRole('button', { name: /^(send|put .*|claim .*)$/i })).toHaveLength(1);
    await userEvent.click(within(slide).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sent(calls, offerUrl)).toHaveLength(1));
    expect(sent(calls, offerUrl)[0]!.body).toEqual({
      pricePence: 19900,
      day: '2026-12-07',
      slot: 'am',
      extra: 'Bleed the radiators',
      partMinutes: [120, 90],
    });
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

  it('sends his offer without times when the job is sold as other parts than the post shows', async () => {
    const picks = feedPicksOpen({
      suggest: { handyLabourPence: 19100, labourPencePerMinute: 19100 / 210, parts: 3 },
    });
    const { card, calls } = await open(full(picks, [120, 90]), {
      [`POST ${offerUrl}`]: full(put, [120, 90]),
    });
    const slide = await toConfirm(card);
    await userEvent.click(within(slide).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sent(calls, offerUrl)).toHaveLength(1));
    expect(sent(calls, offerUrl)[0]!.body).not.toHaveProperty('partMinutes');
  });

  it('plays the send, says Sent, and moves the Feed down to the next job', async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    const next = feedPost(2, { title: 'Hang a mirror' });
    const { card, feedNow } = await open(
      full(feedPicksOpen(), [120, 90]),
      { [`POST ${offerUrl}`]: full(put, [120, 90]) },
      [next],
    );
    feedNow(full(put, [120, 90]), next);
    const slide = await toConfirm(card);
    await userEvent.click(within(slide).getByRole('button', { name: 'Send' }));
    const status = await within(card).findByText('Sent');
    expect(status.closest('[role="status"]')).toHaveClass('fj-sent', 'sent');
    // The card stays up while it says so, though the post is now an offer that stands.
    expect(within(card).queryByText('You are in.')).toBeNull();
    await waitFor(() => expect(scrolled).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(scrolled.mock.contexts[0]).toBe(screen.getByRole('article', { name: 'Hang a mirror' }));
    // Then the post is what it now is.
    const settled = await screen.findByRole('status', { name: 'Your offer' }, { timeout: 3000 });
    expect(settled).toHaveTextContent('You are in.');
    expect(screen.queryByText('Sent')).toBeNull();
  });

  it('a refused offer comes back to the last slide and says why', async () => {
    const { card } = await open(full(feedPicksOpen(), [120, 90]), {
      [`POST ${offerUrl}`]: refusal(409, 'offers_full'),
    });
    const slide = await toConfirm(card);
    await userEvent.click(within(slide).getByRole('button', { name: 'Send' }));
    expect(await within(slide).findByRole('alert')).toHaveTextContent('Three offers are in already.');
    expect(within(card).queryByText('Sent')).toBeNull();
    expect(within(slide).getByRole('button', { name: 'Send' })).toBeEnabled();
  });

  it('sends every time the tape can show, a part of twelve hours included', async () => {
    const { card, calls } = await open(full(feedPicksOpen(), [720, 90]), {
      [`POST ${offerUrl}`]: full(put, [720, 90]),
    });
    const slide = await toConfirm(card);
    await userEvent.click(within(slide).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sent(calls, offerUrl)).toHaveLength(1));
    expect(sent(calls, offerUrl)[0]!.body).toMatchObject({ partMinutes: [720, 90] });
  });

  it('cannot send with no day in his diary', async () => {
    const { card } = await open(full(feedPicksOpen({ soonest: null, days: [] }), [120, 90]));
    const slide = await toConfirm(card);
    expect(within(slide).getByRole('note')).toHaveTextContent('Your diary has no free day for this job');
    expect(within(slide).queryByRole('button', { name: 'Send' })).toBeNull();
    // The price slide says so too.
    expect(await toPrice(card)).toHaveTextContent('Your diary cannot take this job');
  });

  describe('materials, changed from the price slide', () => {
    const materials = async (card: HTMLElement) => {
      const slide = await toPrice(card);
      await userEvent.click(slide.querySelector('summary')!);
      return slide;
    };
    const send = async (card: HTMLElement) =>
      userEvent.click(within(await toConfirm(card)).getByRole('button', { name: 'Send' }));

    it('a changed quantity sends that line only, and the price moves by the whole-pound difference', async () => {
      const { card, calls } = await open(full(feedPicksOpen(), [120, 90]), {
        [`POST ${offerUrl}`]: full(put, [120, 90]),
      });
      const slide = await materials(card);
      await userEvent.click(within(slide).getByRole('button', { name: 'More Tap washer' }));
      // A third washer at cost plus 100% is £3 more.
      expect(within(slide).getByText('Materials changed: customer pays £208')).toBeVisible();
      await send(card);
      expect(within(card).getByRole('group', { name: 'Check and send' })).toHaveTextContent('£208');
      await waitFor(() => expect(sent(calls, offerUrl)).toHaveLength(1));
      const body = sent(calls, offerUrl)[0]!.body as Record<string, unknown>;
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

    it('marking an item customer supplies lowers the price sent, and an untouched list sends none', async () => {
      const first = await open(full(feedPicksOpen(), [120, 90]), {
        [`POST ${offerUrl}`]: full(put, [120, 90]),
      });
      const slide = await materials(first.card);
      await userEvent.click(within(slide).getByRole('checkbox', { name: 'Customer supplies Tap washer' }));
      // He changes his mind about what he saw and looks back at a part: his changes are kept.
      swipeBack(first.card);
      await send(first.card);
      await waitFor(() => expect(sent(first.calls, offerUrl)).toHaveLength(1));
      expect((sent(first.calls, offerUrl)[0]!.body as Record<string, unknown>).pricePence).toBe(19900);
      first.unmount();

      const second = await open(full(feedPicksOpen(), [120, 90]), {
        [`POST ${offerUrl}`]: full(put, [120, 90]),
      });
      await userEvent.click(within(await toConfirm(second.card)).getByRole('button', { name: 'Send' }));
      await waitFor(() => expect(sent(second.calls, offerUrl)).toHaveLength(1));
      expect(sent(second.calls, offerUrl)[0]!.body).not.toHaveProperty('materials');
    });

    it('adds a part not on the list as an estimate, and words a material refusal', async () => {
      const { card, calls } = await open(full(feedPicksOpen(), [120, 90]), {
        [`POST ${offerUrl}`]: refusal(422, 'unknown_material'),
      });
      const slide = await materials(card);
      await userEvent.type(within(slide).getByLabelText('Part name'), 'Silicone gun');
      await userEvent.type(within(slide).getByLabelText('Estimated cost in pounds'), '5');
      await userEvent.click(within(slide).getByRole('button', { name: 'Add this part' }));
      expect(within(slide).getByText('Materials changed: customer pays £215')).toBeVisible();
      await send(card);
      await waitFor(() => expect(sent(calls, offerUrl)).toHaveLength(1));
      const body = sent(calls, offerUrl)[0]!.body as { materials: { items: unknown[] }[] };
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

describe('the job card: the last slide, a paid job', () => {
  const claimed = feedPicks({
    state: 'claimed',
    why: 'held_by_you',
    handyPricePence: null,
    day: '2026-12-03',
    slot: 'am',
    yourClaim: { day: '2026-12-03', slot: 'am', dropBars: true },
  });
  const toConfirm = async (card: HTMLElement) => {
    await userEvent.click(within(card).getByRole('button', { name: 'Check and claim' }));
    return within(card).getByRole('group', { name: 'Check and claim' });
  };

  it('shows his pay and the customer’s day, never her price, and one tap claims it', async () => {
    const { card, calls, feedNow } = await open(full(feedPicksClaimable({ urgent: true }), [120, 90]), {
      [`POST ${claimUrl}`]: full(claimed, [120, 90]),
    });
    feedNow(full(claimed, [120, 90]));
    const slide = await toConfirm(card);
    expect(slide).toHaveTextContent('Paid · urgent');
    expect(slide).toHaveTextContent('£143.50 for you');
    expect(slide).toHaveTextContent('Thu 3 Dec, morning');
    expect(card).not.toHaveTextContent('£205');
    expect(within(slide).queryByRole('slider')).toBeNull();
    expect(within(slide).queryByRole('radio')).toBeNull();
    // A paid job has no price slide: after the parts comes the last one.
    expect(within(card).queryByRole('button', { name: 'Your price and day' })).toBeNull();
    expect(slideOf(card)).toBe(3);
    // The materials he buys, at cost, and that he is repaid.
    await userEvent.click(slide.querySelector('summary')!);
    expect(within(slide).getByRole('region', { name: 'Materials' })).toHaveTextContent('Total at cost £7');
    expect(slide).toHaveTextContent('You buy these and are repaid at cost from your receipt.');
    await userEvent.click(within(slide).getByRole('button', { name: 'Claim this job' }));
    await waitFor(() => expect(sent(calls, claimUrl)).toHaveLength(1));
    expect(await within(card).findByText('Claimed')).toBeVisible();
    expect(await screen.findByRole('status', { name: 'Booked' }, { timeout: 3000 })).toHaveTextContent(
      'You claimed it',
    );
  });

  it('is claimed from page one, with his pay and the day, and no part timed', async () => {
    const { card, calls, feedNow } = await open(full(feedPicksClaimable({ urgent: true })), {
      [`POST ${claimUrl}`]: full(claimed),
    });
    feedNow(full(claimed));
    expect(slideOf(card)).toBe(0);
    const page = within(card).getByRole('group', { name: 'The job' });
    expect(page).toHaveTextContent('Paid · urgent');
    expect(page).toHaveTextContent('£143.50 for you');
    expect(page).toHaveTextContent('Thu 3 Dec, morning');
    // His pay, never her price, and nothing to set a price with.
    expect(card).not.toHaveTextContent('£205');
    expect(within(card).queryByRole('button', { name: 'Your price and day' })).toBeNull();
    await userEvent.click(within(page).getByRole('button', { name: 'Claim this job' }));
    await waitFor(() => expect(sent(calls, claimUrl)).toHaveLength(1));
    expect(sent(calls, guessUrl)).toHaveLength(0);
    expect(await within(card).findByText('Claimed')).toBeVisible();
    expect(await screen.findByRole('status', { name: 'Booked' }, { timeout: 3000 })).toHaveTextContent(
      'You claimed it',
    );
  });

  it('can still be timed by swiping, and claimed from the last slide whatever he has timed', async () => {
    const { card } = await open(full(feedPicksClaimable(), [120, null]));
    swipeOn(card);
    expect(within(card).getByRole('slider', { name: 'Time for Tile the floor' })).toBeVisible();
    const slide = await toConfirm(card);
    expect(within(slide).getByRole('list', { name: 'Your times' })).toHaveTextContent(
      'Hang the doorNo time yet',
    );
    expect(within(slide).queryByRole('note')).toBeNull();
    expect(within(slide).getByRole('button', { name: 'Claim this job' })).toBeEnabled();
  });

  it('a claim somebody else got first says so on page one', async () => {
    const { card } = await open(full(feedPicksClaimable()), {
      [`POST ${claimUrl}`]: refusal(409, 'taken'),
    });
    await userEvent.click(within(card).getByRole('button', { name: 'Claim this job' }));
    expect(await within(card).findByRole('alert')).toHaveTextContent('Somebody was first.');
    expect(within(card).getByRole('button', { name: 'Claim this job' })).toBeEnabled();
  });

  it('a claim somebody else got first says so', async () => {
    const { card } = await open(full(feedPicksClaimable(), [120, 90]), {
      [`POST ${claimUrl}`]: refusal(409, 'taken'),
    });
    const slide = await toConfirm(card);
    await userEvent.click(within(slide).getByRole('button', { name: 'Claim this job' }));
    expect(await within(slide).findByRole('alert')).toHaveTextContent('Somebody was first.');
  });
});

describe('the job card: who gets it', () => {
  it('a job he cannot act on stays the timing post it always was', async () => {
    for (const picks of [
      null,
      feedPicks({ why: 'not_eligible' }),
      feedPicks({ state: 'taken', why: 'taken' }),
    ]) {
      const { card, unmount } = await open(feedPost(1, { picks }));
      expect(card).not.toHaveClass('fj');
      expect(within(card).getByRole('slider', { name: 'Time for Fix a dripping tap' })).toBeVisible();
      expect(within(card).queryByRole('navigation', { name: 'Slides' })).toBeNull();
      unmount();
    }
  });

  it('a job of one part is the card too: page one, the part, his price and day, the last slide', async () => {
    const { card } = await open(feedPost(1, { picks: feedPicksOpen() }));
    expect(card).toHaveClass('fj');
    expect(
      within(card).getAllByRole('button', { name: /The job|Part 1 of 1|Your price and day|Check and send/ }),
    ).toHaveLength(4);
    expect(card).toHaveTextContent('Swipe to time the job');
  });
});
