// @vitest-environment jsdom
/** The desk's Feed page, the founder's: what is posted, nothing to post by hand, and taking a post down. */
import type { FeedPostView } from '@handy-os/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { meAs, minutesAgo, uuid } from '../test/fixtures';
import { answer, renderApp, type Call } from '../test/harness';

const tip = (n: number, over: Partial<FeedPostView> = {}): FeedPostView => ({
  id: uuid(n),
  kind: 'tip',
  status: 'live',
  title: 'Old door frames',
  body: 'Allow an extra half hour.',
  district: null,
  postedAt: minutesAgo(30),
  media: [],
  parts: [],
  timedBy: 0,
  yours: false,
  guessed: true,
  revealed: true,
  actualMinutes: null,
  yourTotalMinutes: null,
  totals: [],
  reactions: { counts: { laugh: 0, cowboy: 0, bullseye: 0 }, yours: null },
  commentCount: 1,
  latestComment: null,
  ...over,
});

const LIST = '/v1/feed?limit=20';
const posted = (calls: Call[], path: string) =>
  calls.filter((call) => call.method === 'POST' && call.path === path);

describe("the desk's Feed page", () => {
  it('is on the founder’s menu', async () => {
    renderApp({
      answers: { ...answer('me', meAs('owner')), [LIST]: { posts: [], next: null } },
      at: '/desk/feed',
    });
    expect(await screen.findByRole('heading', { name: 'Feed' })).toBeInTheDocument();
    const others = screen.getByRole('navigation', { name: 'Other pages' });
    await userEvent.click(within(others).getByText('More'));
    const link = within(others).getByRole('link', { name: 'Feed' });
    expect(link).toHaveAttribute('href', '/desk/feed');
    expect(link).toHaveAttribute('aria-current', 'page');
    expect(await screen.findByText('Nothing in the Feed yet')).toBeInTheDocument();
  });

  // The approved plan: the desk keeps the list and take-down, and the tip and staged-job forms go.
  it('offers no form to post a tip or a staged job', async () => {
    renderApp({
      answers: { ...answer('me', meAs('owner')), [LIST]: { posts: [], next: null } },
      at: '/desk/feed',
    });
    await screen.findByText('Nothing in the Feed yet');
    expect(screen.queryByRole('form')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('takes a post down after asking once', async () => {
    const { calls } = renderApp({
      answers: {
        ...answer('me', meAs('owner')),
        [LIST]: { posts: [tip(1)], next: null },
        ...answer('deskFeedTakeDown', tip(1, { status: 'taken_down' }), { postId: uuid(1) }),
      },
      at: '/desk/feed',
    });
    const row = await screen.findByRole('listitem', { name: 'Old door frames' });
    expect(within(row).getByText(/^Tip · /)).toBeInTheDocument();
    await userEvent.click(within(row).getByRole('button', { name: 'Take down' }));
    expect(posted(calls, `/v1/desk/feed/${uuid(1)}/take-down`)).toHaveLength(0);
    await userEvent.click(within(row).getByRole('button', { name: 'Take it down' }));
    await waitFor(() => expect(posted(calls, `/v1/desk/feed/${uuid(1)}/take-down`)).toHaveLength(1));
  });
});
