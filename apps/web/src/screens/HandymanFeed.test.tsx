// @vitest-environment jsdom
/**
 * The Feed: his inbox of jobs to price or claim, and what it shows when there are none. The posts of
 * finished jobs timed for the guessing, and Handy's tips, are parked (the founder, 24 Nov 2026): their
 * tests are skipped below and stand ready for when `INBOX_ONLY` comes off.
 */
import type { FeedPostView } from '@handy-os/contracts';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { feedPicksClaimable, feedPicksOpen, meAs, minutesAgo, uuid } from '../test/fixtures';
import { answer, refusal, renderApp, type Call } from '../test/harness';

const person = (firstName: string, you = false) => ({ firstName, photoUrl: null, you });

const post = (n: number, over: Partial<FeedPostView> = {}): FeedPostView => ({
  id: uuid(n),
  kind: 'job',
  status: 'live',
  title: 'Fix a dripping tap',
  body: null,
  district: 'NG5',
  postedAt: minutesAgo(30),
  media: [],
  parts: [{ part: 0, title: 'Fix a dripping tap', yourMinutes: null, guesses: [], estimateMinutes: null }],
  timedBy: 3,
  yours: false,
  guessed: false,
  revealed: false,
  actualMinutes: null,
  yourTotalMinutes: null,
  totals: [],
  reactions: null,
  commentCount: 2,
  latestComment: null,
  ...over,
});

const revealed = (n: number, minutes: number, over: Partial<FeedPostView> = {}): FeedPostView => {
  const guesses = [
    { ...person('Callum'), minutes: 45 },
    { ...person('Dev', true), minutes },
  ];
  return post(n, {
    parts: [{ part: 0, title: 'Fix a dripping tap', yourMinutes: minutes, guesses, estimateMinutes: null }],
    timedBy: 4,
    guessed: true,
    revealed: true,
    actualMinutes: 50,
    yourTotalMinutes: minutes,
    totals: guesses,
    reactions: { counts: { laugh: 1, cowboy: 0, bullseye: 2 }, yours: null },
    latestComment: {
      id: uuid(900),
      by: person('Callum'),
      saidMinutes: 45,
      body: 'Take both cartridge sizes.',
      at: minutesAgo(10),
    },
    ...over,
  });
};

const feedOf = (...posts: FeedPostView[]) => answer('feed', { posts, next: null });
const sent = (calls: Call[], path: string) =>
  calls.filter((call) => call.method === 'POST' && call.path === path);

/** Set the tape with the keyboard: a quarter of an hour a press, then Enter. */
function setTape(name: string, quarters: number) {
  const tape = screen.getByRole('slider', { name });
  for (let i = 0; i < quarters; i++) fireEvent.keyDown(tape, { key: 'ArrowRight' });
  fireEvent.keyDown(tape, { key: 'Enter' });
}

describe('the handyman Feed', () => {
  it('is the first of his five tabs, and where he lands', async () => {
    const view = renderApp({ answers: { ...answer('me', meAs('contractor')), ...feedOf(post(1)) }, at: '/' });
    const tabs = within(await screen.findByRole('navigation', { name: 'Your app' })).getAllByRole('link');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Feed', 'Work', 'Today', 'Messages', 'Me']);
    await waitFor(() => expect(view.path()).toBe('/feed'));
  });

  it("opens at the job's post when he arrives from an alert's link", async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    window.history.replaceState(null, '', `/feed?post=${uuid(2)}`);
    try {
      renderApp({
        answers: {
          ...answer('me', meAs('contractor')),
          ...feedOf(
            post(1, { picks: feedPicksOpen() }),
            post(2, { title: 'Hang a door', picks: feedPicksOpen() }),
          ),
        },
        at: '/feed',
      });
      await waitFor(() => expect(scrolled).toHaveBeenCalledTimes(1));
      expect(scrolled.mock.contexts[0]).toBe(screen.getByRole('article', { name: 'Hang a door' }));
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  // Parked with the guessing posts (the founder, 24 Nov 2026).
  it.skip('keeps the comment and the reactions back until he has set his time, then turns into a post at once', async () => {
    const guess = `/v1/feed/${uuid(1)}/guess`;
    const { calls } = renderApp({
      answers: {
        ...answer('me', meAs('contractor')),
        ...feedOf(post(1)),
        ...answer('feedGuess', revealed(1, 60), { postId: uuid(1) }),
      },
      at: '/feed',
    });
    const card = await screen.findByRole('article', { name: 'Fix a dripping tap' });
    expect(within(card).getByLabelText('2 comments, shown once you set a time')).toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: 'Spot on' })).toBeNull();
    expect(within(card).queryByText('Take both cartridge sizes.')).toBeNull();
    // Nothing under the title but the tape: no postcode district and no count.
    expect(within(card).queryByText(/NG5/)).toBeNull();
    expect(within(card).queryByText(/timed/)).toBeNull();

    setTape('Time for Fix a dripping tap', 4);
    await waitFor(() => expect(sent(calls, guess)).toHaveLength(1));
    expect(sent(calls, guess)[0]!.body).toEqual({ part: 0, minutes: 60 });

    expect(await within(card).findByRole('status')).toHaveTextContent('You said 1h. It took 50 min.');
    // At once the tape is gone and the job is a post: his time and the real one, the talk, the reactions.
    expect(within(card).queryByRole('slider')).toBeNull();
    expect(within(card).getByText('+10 min')).toBeInTheDocument();
    expect(within(card).getByText('it took 50 min')).toBeInTheDocument();
    expect(within(card).getByText('Take both cartridge sizes.')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Spot on' })).toHaveTextContent('2');
  });

  // Parked with the guessing posts (the founder, 24 Nov 2026).
  it.skip('does not send a time of nothing', async () => {
    const { calls } = renderApp({
      answers: { ...answer('me', meAs('contractor')), ...feedOf(post(1)) },
      at: '/feed',
    });
    await screen.findByRole('article', { name: 'Fix a dripping tap' });
    setTape('Time for Fix a dripping tap', 0);
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
  });

  // Parked with the guessing posts (the founder, 24 Nov 2026).
  it.skip('reads the Feed again when the server refuses his time', async () => {
    const { calls } = renderApp({
      answers: {
        ...answer('me', meAs('contractor')),
        ...feedOf(post(1)),
        [`POST /v1/feed/${uuid(1)}/guess`]: refusal(409, 'locked'),
      },
      at: '/feed',
    });
    await screen.findByRole('article', { name: 'Fix a dripping tap' });
    setTape('Time for Fix a dripping tap', 2);
    await waitFor(() => expect(calls.filter((call) => call.path === '/v1/feed')).toHaveLength(2));
  });

  // Parked with the guessing posts (the founder, 24 Nov 2026).
  it.skip('times a job of several lines one at a time, then shows his total against the real time', async () => {
    const parts = (first: number | null, second: number | null) => [
      { part: 0, title: 'Regrout the shower', yourMinutes: first, guesses: [], estimateMinutes: null },
      { part: 1, title: 'Re-seal the bath', yourMinutes: second, guesses: [], estimateMinutes: null },
    ];
    const blind = post(2, { title: 'Bathroom odd jobs', parts: parts(null, null) });
    const done = post(2, {
      title: 'Bathroom odd jobs',
      parts: [
        {
          part: 0,
          title: 'Regrout the shower',
          yourMinutes: 120,
          guesses: [{ ...person('Dean'), minutes: 180 }],
          estimateMinutes: 150,
        },
        {
          part: 1,
          title: 'Re-seal the bath',
          yourMinutes: 45,
          guesses: [{ ...person('Dean'), minutes: 60 }],
          estimateMinutes: null,
        },
      ],
      guessed: true,
      revealed: true,
      actualMinutes: 200,
      yourTotalMinutes: 165,
      totals: [{ ...person('Dean'), minutes: 240 }],
      reactions: { counts: { laugh: 0, cowboy: 0, bullseye: 0 }, yours: null },
      commentCount: 0,
    });
    const guess = `POST /v1/feed/${uuid(2)}/guess`;
    const answers: Record<string, unknown> = {
      ...answer('me', meAs('contractor')),
      ...feedOf(blind),
      [guess]: post(2, { title: 'Bathroom odd jobs', parts: parts(120, null) }),
    };
    const { calls } = renderApp({ answers, at: '/feed' });
    const card = await screen.findByRole('article', { name: 'Bathroom odd jobs' });

    setTape('Time for Regrout the shower', 8);
    // The tape moves on to the next part by itself.
    await within(card).findByRole('slider', { name: 'Time for Re-seal the bath' });
    // Both lines are listed; the one he is on is the current one, with the first's time beside it.
    const lines = within(card).getByRole('group', { name: 'Lines' });
    expect(within(lines).getByText('Re-seal the bath').parentElement).toHaveAttribute('aria-current', 'true');
    expect(within(lines).getByText('Regrout the shower').parentElement).toHaveTextContent('2h');
    expect(within(card).queryByRole('status')).toBeNull();

    answers[guess] = done;
    setTape('Time for Re-seal the bath', 3);
    expect(await within(card).findByRole('status')).toHaveTextContent('You said 2h 45m. It took 3h 20m.');
    expect(sent(calls, `/v1/feed/${uuid(2)}/guess`).map((call) => call.body)).toEqual([
      { part: 0, minutes: 120 },
      { part: 1, minutes: 45 },
    ]);
    // The last line timed, the job is a post: no tape, no lines, his total against the real time.
    expect(within(card).queryByRole('slider')).toBeNull();
    expect(within(card).queryByRole('group', { name: 'Lines' })).toBeNull();
    expect(within(card).getByText('-35 min')).toBeInTheDocument();
    expect(within(card).getByText('it took 3h 20m')).toBeInTheDocument();
  });

  // Parked with the guessing posts (the founder, 24 Nov 2026).
  it.skip('opens the comments with what each said, and adds his own', async () => {
    const comments = [
      {
        id: uuid(901),
        by: person('Callum'),
        saidMinutes: 45,
        body: 'Take both cartridge sizes.',
        at: minutesAgo(10),
      },
    ];
    const mine = {
      id: uuid(902),
      by: person('Dev', true),
      saidMinutes: 60,
      body: 'Noted.',
      at: minutesAgo(0),
    };
    const { calls } = renderApp({
      answers: {
        ...answer('me', meAs('contractor')),
        ...feedOf(revealed(1, 60)),
        ...answer('feedComments', { comments }, { postId: uuid(1) }),
        ...answer('feedComment', { comments: [...comments, mine] }, { postId: uuid(1) }),
      },
      at: '/feed',
    });
    const card = await screen.findByRole('article', { name: 'Fix a dripping tap' });
    await userEvent.click(within(card).getByRole('button', { name: 'Open comments' }));
    const sheet = await screen.findByRole('dialog', { name: 'Comments' });
    expect(await within(sheet).findByText('· said 45 min')).toBeInTheDocument();
    await userEvent.type(within(sheet).getByRole('textbox', { name: 'Add a comment' }), 'Noted.');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Post' }));
    expect(await within(sheet).findByText('Noted.')).toBeInTheDocument();
    expect(sent(calls, `/v1/feed/${uuid(1)}/comments`)[0]!.body).toEqual({ body: 'Noted.' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Close comments' }));
    expect(screen.queryByRole('dialog', { name: 'Comments' })).toBeNull();
  });

  // Parked with the guessing posts (the founder, 24 Nov 2026).
  it.skip('sets and takes back a reaction', async () => {
    const react = `/v1/feed/${uuid(1)}/reaction`;
    const { calls } = renderApp({
      answers: {
        ...answer('me', meAs('contractor')),
        ...feedOf(revealed(1, 60)),
        ...answer(
          'feedReact',
          revealed(1, 60, { reactions: { counts: { laugh: 1, cowboy: 0, bullseye: 3 }, yours: 'bullseye' } }),
          { postId: uuid(1) },
        ),
      },
      at: '/feed',
    });
    const card = await screen.findByRole('article', { name: 'Fix a dripping tap' });
    await userEvent.click(within(card).getByRole('button', { name: 'Spot on' }));
    await waitFor(() =>
      expect(within(card).getByRole('button', { name: 'Spot on' })).toHaveAttribute('aria-pressed', 'true'),
    );
    await userEvent.click(within(card).getByRole('button', { name: 'Spot on' }));
    await waitFor(() => expect(sent(calls, react)).toHaveLength(2));
    expect(sent(calls, react).map((call) => call.body)).toEqual([{ kind: 'bullseye' }, { kind: null }]);
  });

  // Parked with the guessing posts (the founder, 24 Nov 2026).
  it.skip('shows a job timed before it is finished with his time and no real time', async () => {
    const live = revealed(5, 60, { actualMinutes: null });
    renderApp({ answers: { ...answer('me', meAs('contractor')), ...feedOf(live) }, at: '/feed' });
    const card = await screen.findByRole('article', { name: 'Fix a dripping tap' });
    expect(within(card).getByRole('status')).toHaveTextContent('You said 1h. Not finished yet.');
    expect(within(card).queryByText('50 min')).toBeNull();
    // Come back to, it is a post like any other: his time in a line, no tape.
    expect(within(card).queryByRole('slider')).toBeNull();
    expect(within(card).getByText('+15 min').parentElement).toHaveTextContent('the others said 45 min');
  });

  // Parked with the guessing posts (the founder, 24 Nov 2026).
  it.skip("shows Handy's estimate when nobody else has timed the job yet", async () => {
    const alone = revealed(6, 60, {
      actualMinutes: null,
      totals: [{ ...person('Dev', true), minutes: 60 }],
      parts: [
        {
          part: 0,
          title: 'Fix a dripping tap',
          yourMinutes: 60,
          guesses: [{ ...person('Dev', true), minutes: 60 }],
          estimateMinutes: 45,
        },
      ],
    });
    renderApp({ answers: { ...answer('me', meAs('contractor')), ...feedOf(alone) }, at: '/feed' });
    const card = await screen.findByRole('article', { name: 'Fix a dripping tap' });
    expect(within(card).getByText('+15 min').parentElement).toHaveTextContent('Handy said 45 min');
  });

  // Parked with the guessing posts (the founder, 24 Nov 2026).
  it.skip('shows a tip from Handy as words with one reaction and no tape', async () => {
    const tip = post(3, {
      kind: 'tip',
      title: 'Old door frames',
      body: 'Allow an extra half hour.',
      district: null,
      parts: [],
      timedBy: 0,
      guessed: true,
      revealed: true,
      reactions: { counts: { laugh: 0, cowboy: 0, bullseye: 5 }, yours: null },
      commentCount: 0,
    });
    renderApp({ answers: { ...answer('me', meAs('contractor')), ...feedOf(tip) }, at: '/feed' });
    const card = await screen.findByRole('article', { name: 'Old door frames' });
    expect(within(card).getByText('Allow an extra half hour.')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Useful' })).toHaveTextContent('5');
    expect(within(card).queryByRole('slider')).toBeNull();
    expect(within(card).queryByRole('button', { name: 'Cowboy' })).toBeNull();
  });

  // Parked with the guessing posts (the founder, 24 Nov 2026).
  it.skip('shows a job he did himself already revealed, with nothing to set', async () => {
    const own = revealed(4, 60, {
      yours: true,
      parts: [
        {
          part: 0,
          title: 'Fix a dripping tap',
          yourMinutes: null,
          guesses: [{ ...person('Callum'), minutes: 45 }],
          estimateMinutes: null,
        },
      ],
      yourTotalMinutes: null,
    });
    renderApp({ answers: { ...answer('me', meAs('contractor')), ...feedOf(own) }, at: '/feed' });
    const card = await screen.findByRole('article', { name: 'Fix a dripping tap' });
    expect(within(card).getByRole('status')).toHaveTextContent('It took 50 min.');
    expect(within(card).queryByText(/Your job/)).toBeNull();
    expect(within(card).queryByRole('slider')).toBeNull();
    expect(within(card).getByText('50 min').parentElement).toHaveTextContent('it took');
  });

  it('reads the Feed again when he taps its tab while he is on it', async () => {
    const { calls } = renderApp({
      answers: { ...answer('me', meAs('contractor')), ...feedOf(post(1, { picks: feedPicksOpen() })) },
      at: '/feed',
    });
    await screen.findByRole('article', { name: 'Fix a dripping tap' });
    const asked = () => calls.filter((call) => call.path === '/v1/feed').length;
    expect(asked()).toBe(1);
    const tabs = screen.getByRole('navigation', { name: 'Your app' });
    await userEvent.click(within(tabs).getByRole('link', { name: 'Feed' }));
    await waitFor(() => expect(asked()).toBe(2));
  });

  it('shows only the jobs he can price or claim: a finished job to time and a tip are not there', async () => {
    renderApp({
      answers: {
        ...answer('me', meAs('contractor')),
        ...feedOf(
          post(1, { title: 'Hang a door', picks: feedPicksOpen() }),
          post(2, { title: 'A finished job to time' }),
          post(3, { kind: 'tip', title: 'A tip from Handy', body: 'Take both cartridge sizes.', parts: [] }),
          post(4, { title: 'Fit a blind', picks: feedPicksClaimable() }),
          post(5, {
            title: 'Somebody else has it',
            picks: { ...feedPicksOpen(), state: 'taken', action: 'none' },
          }),
        ),
      },
      at: '/feed',
    });
    await screen.findByRole('article', { name: 'Hang a door' });
    expect(screen.getAllByRole('article').map((card) => card.getAttribute('aria-label'))).toEqual([
      'Hang a door',
      'Fit a blind',
    ]);
    expect(screen.queryByRole('region', { name: 'Waiting for jobs' })).toBeNull();
  });

  it('says he is up to date when there is nothing to price or claim, whatever else the Feed holds', async () => {
    renderApp({
      answers: { ...answer('me', meAs('contractor')), ...feedOf(post(1), revealed(2, 60)) },
      at: '/feed',
    });
    const waiting = await screen.findByRole('region', { name: 'Waiting for jobs' });
    expect(waiting).toHaveTextContent('You are up to date');
    expect(waiting).toHaveTextContent('New jobs land here. We will message you when one fits.');
    expect(screen.queryByRole('article')).toBeNull();
    expect(screen.queryByRole('slider')).toBeNull();
  });

  // Found 24 Nov 2026: a handyman nobody had approved was told he was up to date.
  it('tells a handyman who is not set up why he sees no jobs, and never that he is up to date', async () => {
    const blocked = (reason: 'not_approved' | 'not_insured') => ({
      ...feedPicksOpen(),
      state: 'unavailable' as const,
      action: 'none' as const,
      why: 'not_eligible' as const,
      notEligible: { reason, trades: [] },
    });
    renderApp({
      answers: { ...answer('me', meAs('contractor')), ...feedOf(post(1, { picks: blocked('not_insured') })) },
      at: '/feed',
    });
    const waiting = await screen.findByRole('region', { name: 'Not set up for jobs yet' });
    expect(waiting).toHaveTextContent('You cannot take jobs yet');
    expect(waiting).toHaveTextContent('Handy needs your insurance details.');
    expect(waiting).not.toHaveTextContent('You are up to date');
    expect(within(waiting).getByRole('link', { name: 'Message Handy' })).toHaveAttribute('href', '/messages');
    expect(screen.queryByRole('article')).toBeNull();
  });

  it('asks a handyman who is set up to open more trades when jobs on the Feed need ones he lacks', async () => {
    const lacking = (trades: string[]) => ({
      ...feedPicksOpen(),
      state: 'unavailable' as const,
      action: 'none' as const,
      why: 'not_eligible' as const,
      notEligible: { reason: 'trade' as const, trades },
    });
    renderApp({
      answers: {
        ...answer('me', meAs('contractor')),
        ...feedOf(
          post(1, { picks: lacking(['tiling']) }),
          post(2, { picks: lacking(['tiling', 'plumbing']) }),
          post(3, {
            picks: { ...lacking([]), notEligible: { reason: 'area', trades: [] } },
          }),
        ),
      },
      at: '/feed',
    });
    const waiting = await screen.findByRole('region', { name: 'Waiting for jobs' });
    expect(waiting).toHaveTextContent('Nothing for your trades right now');
    expect(waiting).toHaveTextContent(
      '2 jobs on the Feed need trades you are not set up for: Tiling, Plumbing.',
    );
    expect(waiting).toHaveTextContent('1 job outside your area.');
    expect(within(waiting).getByRole('link', { name: 'Ask Handy to add a trade' })).toHaveAttribute(
      'href',
      '/messages',
    );
  });

  it('is not a screen for the desk', async () => {
    renderApp({ answers: { ...answer('me', meAs('operator')) }, at: '/feed' });
    expect(await screen.findByText('There is nothing at this address')).toBeInTheDocument();
  });

  // Parked with the guessing posts (the founder, 24 Nov 2026).
  it.skip('shows a job he timed earlier as a post with one figure, reactions and the talk, and no tape', async () => {
    const many = [30, 45, 45, 60, 60, 75].map((minutes, n) => ({ ...person(`H${n}`), minutes }));
    const timed = revealed(7, 60, {
      totals: [...many, { ...person('Dev', true), minutes: 60 }],
      commentCount: 3,
    });
    renderApp({
      answers: {
        ...answer('me', meAs('contractor')),
        ...feedOf(timed),
        ...answer('feedComments', { comments: [] }, { postId: uuid(7) }),
      },
      at: '/feed',
    });
    const card = await screen.findByRole('article', { name: 'Fix a dripping tap' });
    expect(within(card).queryByRole('slider')).toBeNull();
    expect(within(card).getByText('+10 min').parentElement).toHaveTextContent('it took 50 min');
    // Within fifteen per cent of the real time would turn the figure green; ten minutes on fifty is not.
    expect(within(card).getByText('+10 min').parentElement).not.toHaveClass('near');
    expect(within(card).getByRole('group', { name: 'Reactions' })).toBeInTheDocument();
    expect(within(card).getByText('View all 3 comments')).toBeInTheDocument();
    await userEvent.click(within(card).getByRole('button', { name: 'Add a comment' }));
    expect(await screen.findByRole('dialog', { name: 'Comments' })).toBeInTheDocument();
  });
});
