// @vitest-environment jsdom
/**
 * The Feed: the jobs booked for him and up for grabs, and what it shows when there are none. What is
 * on it is the captain's approved plan of December 2026: nothing to price or time.
 */
import type { FeedPostView } from '@handy-os/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  feedPicks,
  feedPicksBooked,
  feedPicksClaimable,
  feedPicksOpen,
  feedPost,
  meAs,
  minutesAgo,
  NOW,
  uuid,
} from '../test/fixtures';
import { answer, renderApp, type Call } from '../test/harness';

const post = (n: number, over: Partial<FeedPostView> = {}): FeedPostView =>
  feedPost(n, { title: 'Fix a dripping tap', ...over });
const feedOf = (...posts: FeedPostView[]) => answer('feed', { posts, next: null });
const asked = (calls: Call[]) => calls.filter((call) => call.path === '/v1/feed').length;
const titles = () => screen.getAllByRole('article').map((card) => card.getAttribute('aria-label'));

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
            post(1, { picks: feedPicksClaimable() }),
            post(2, { title: 'Hang a door', picks: feedPicksClaimable() }),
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

  it('reads the Feed again when he taps its tab while he is on it', async () => {
    const { calls } = renderApp({
      answers: { ...answer('me', meAs('contractor')), ...feedOf(post(1, { picks: feedPicksClaimable() })) },
      at: '/feed',
    });
    await screen.findByRole('article', { name: 'Fix a dripping tap' });
    expect(asked(calls)).toBe(1);
    const tabs = screen.getByRole('navigation', { name: 'Your app' });
    await userEvent.click(within(tabs).getByRole('link', { name: 'Feed' }));
    await waitFor(() => expect(asked(calls)).toBe(2));
  });

  it('shows only the jobs booked for him and up for grabs, in the order the Feed sends them', async () => {
    renderApp({
      answers: {
        ...answer('me', meAs('contractor')),
        ...feedOf(
          post(1, { title: 'Hang a door', picks: feedPicksBooked(minutesAgo(-45)) }),
          post(2, { title: 'Not booked yet', picks: feedPicksOpen() }),
          post(3, { kind: 'tip', title: 'A tip from Handy', body: 'Take both cartridge sizes.', parts: [] }),
          post(4, { title: 'Fit a blind', picks: feedPicksClaimable() }),
          post(5, { title: 'Somebody else has it', picks: feedPicks({ state: 'taken', why: 'taken' }) }),
          post(6, { title: 'A finished job' }),
        ),
      },
      at: '/feed',
    });
    await screen.findByRole('article', { name: 'Hang a door' });
    expect(titles()).toEqual(['Hang a door', 'Fit a blind']);
    expect(screen.queryByRole('region', { name: 'Waiting for jobs' })).toBeNull();
    expect(screen.queryByRole('slider')).toBeNull();
  });

  // The approved plan: a booked job leaves the Feed when the minutes to hand it back end.
  it('drops a booked job, with the Feed left open, when his time to hand it back ends', async () => {
    let now = NOW;
    renderApp({
      answers: {
        ...answer('me', meAs('contractor')),
        ...feedOf(post(1, { title: 'Hang a door', picks: feedPicksBooked(minutesAgo(-1)) })),
      },
      at: '/feed',
      clock: () => now,
    });
    await screen.findByRole('article', { name: 'Hang a door' });
    now = new Date(NOW.getTime() + 2 * 60_000);
    expect(await screen.findByRole('region', { name: 'Waiting for jobs' })).toBeVisible();
    expect(screen.queryByRole('article')).toBeNull();
  });

  it('says he is up to date when nothing is booked for him or up for grabs, whatever else the Feed holds', async () => {
    renderApp({
      answers: {
        ...answer('me', meAs('contractor')),
        ...feedOf(post(1, { picks: feedPicksOpen() }), post(2)),
      },
      at: '/feed',
    });
    const waiting = await screen.findByRole('region', { name: 'Waiting for jobs' });
    expect(waiting).toHaveTextContent('You are up to date');
    expect(waiting).toHaveTextContent('We will message you when a job is booked for you or up for grabs.');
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
});
