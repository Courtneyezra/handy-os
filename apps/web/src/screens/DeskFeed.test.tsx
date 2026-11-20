// @vitest-environment jsdom
/** Ben's Feed page: a tip, a staged job with its real time and a photo, and taking a post down. */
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

describe("Ben's Feed page", () => {
  it('is in the desk’s More menu', async () => {
    renderApp({
      answers: { ...answer('me', meAs('operator')), [LIST]: { posts: [], next: null } },
      at: '/desk/feed',
    });
    expect(await screen.findByRole('heading', { name: 'Feed' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Feed' })).toHaveAttribute('href', '/desk/feed');
    expect(await screen.findByText('Nothing in the Feed yet')).toBeInTheDocument();
  });

  it('posts a tip', async () => {
    const { calls } = renderApp({
      answers: {
        ...answer('me', meAs('operator')),
        [LIST]: { posts: [], next: null },
        ...answer('deskFeedPost', tip(1)),
      },
      at: '/desk/feed',
    });
    const form = await screen.findByRole('form', { name: 'Post to the Feed' });
    const post = within(form).getByRole('button', { name: 'Post to the Feed' });
    expect(post).toBeDisabled();
    await userEvent.type(within(form).getByLabelText('Title'), 'Old door frames');
    await userEvent.type(within(form).getByLabelText('The tip'), 'Allow an extra half hour.');
    await userEvent.click(post);
    expect(await within(form).findByRole('status')).toHaveTextContent('Posted.');
    expect(posted(calls, '/v1/desk/feed/posts')[0]!.body).toEqual({
      kind: 'tip',
      title: 'Old door frames',
      body: 'Allow an extra half hour.',
      media: [],
    });
  });

  it('posts a staged job with the time it took and its photo', async () => {
    const { calls } = renderApp({
      answers: {
        ...answer('me', meAs('operator')),
        [LIST]: { posts: [], next: null },
        ...answer('deskWorkExample', {
          documentId: uuid(50),
          uploadUrl: 'https://uploads.invalid/one',
          headers: {},
        } as never),
        ...answer('deskFeedPost', tip(2, { kind: 'staged', actualMinutes: 75, parts: [] })),
      },
      at: '/desk/feed',
    });
    const form = await screen.findByRole('form', { name: 'Post to the Feed' });
    await userEvent.click(within(form).getByRole('radio', { name: 'A staged job' }));
    await userEvent.type(within(form).getByLabelText('The job'), 'Patch a hole in plasterboard');
    await userEvent.selectOptions(within(form).getByLabelText('minutes'), '15');
    const post = within(form).getByRole('button', { name: 'Post to the Feed' });
    // A staged job needs something to look at.
    expect(post).toBeDisabled();
    await userEvent.upload(
      within(form).getByLabelText('Photos or videos of the job'),
      new File(['drawn'], 'hole.png', { type: 'image/png' }),
    );
    await userEvent.click(post);
    await waitFor(() => expect(posted(calls, '/v1/desk/feed/posts')).toHaveLength(1));
    expect(posted(calls, '/v1/desk/feed/posts')[0]!.body).toEqual({
      kind: 'staged',
      title: 'Patch a hole in plasterboard',
      body: null,
      actualMinutes: 75,
      media: [uuid(50)],
    });
  });

  it('takes a post down after asking once', async () => {
    const { calls } = renderApp({
      answers: {
        ...answer('me', meAs('operator')),
        [LIST]: { posts: [tip(1)], next: null },
        ...answer('deskFeedTakeDown', tip(1, { status: 'taken_down' }), { postId: uuid(1) }),
      },
      at: '/desk/feed',
    });
    const row = await screen.findByRole('listitem', { name: 'Old door frames' });
    expect(within(row).getByText(/Tip · .* · 1 comment/)).toBeInTheDocument();
    await userEvent.click(within(row).getByRole('button', { name: 'Take down' }));
    expect(posted(calls, `/v1/desk/feed/${uuid(1)}/take-down`)).toHaveLength(0);
    await userEvent.click(within(row).getByRole('button', { name: 'Take it down' }));
    await waitFor(() => expect(posted(calls, `/v1/desk/feed/${uuid(1)}/take-down`)).toHaveLength(1));
  });
});
