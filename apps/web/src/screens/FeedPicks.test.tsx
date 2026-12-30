// @vitest-environment jsdom
/**
 * Customer picks outside the job card: a job he has claimed is not on the Feed, and he drops or hands
 * it back from its own page. A job booked for him or up for grabs is the card's (feed/JobCard.test.tsx).
 */
import type { FeedPicksView, FeedPostView } from '@handy-os/contracts';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { feedPicks, feedPost, meAs, uuid } from '../test/fixtures';
import { answer, refusal, renderApp, type Call } from '../test/harness';

const post = (picks: FeedPicksView | null, over: Partial<FeedPostView> = {}): FeedPostView =>
  feedPost(1, { picks, ...over });
const claimed = feedPicks({
  state: 'claimed',
  why: 'held_by_you',
  day: '2026-12-03',
  slot: 'am',
  yourClaim: { day: '2026-12-03', slot: 'am', dropBars: true, handBackUntil: null },
});

const render = (view: FeedPostView, extra = {}) =>
  renderApp({
    answers: {
      ...answer('me', meAs('contractor')),
      ...answer('feed', { posts: [view], next: null }),
      ...extra,
    },
    at: '/feed',
  });
const sent = (calls: Call[], path: string) => calls.filter((c) => c.method === 'POST' && c.path === path);

describe('customer picks on the Feed', () => {
  it('a job he has claimed, with nothing left to hand back, is not on the Feed', async () => {
    render(post(claimed));
    expect(await screen.findByRole('region', { name: 'Waiting for jobs' })).toHaveTextContent(
      'You are up to date',
    );
    expect(screen.queryByRole('article')).toBeNull();
  });

  it('a claimed job can be dropped from its own page, with the same warning', async () => {
    const view = renderApp({
      answers: {
        ...answer('me', meAs('contractor')),
        ...answer('feedMine', {
          barredUntil: null,
          items: [{ postId: uuid(1), title: 'Taps fixed, shelves up', district: 'NG5', picks: claimed }],
        }),
        [`POST /v1/feed/${uuid(1)}/drop`]: post(null),
      },
      at: `/jobs/${claimed.jobId}`,
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Drop this job' }));
    expect(screen.getByRole('dialog', { name: 'Drop this job' })).toHaveTextContent(
      'cannot claim jobs for a week',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Drop it' }));
    await waitFor(() => expect(sent(view.calls, `/v1/feed/${uuid(1)}/drop`)).toHaveLength(1));
  });

  // Plan card late_handback = last_in_line: the warning follows the configured rule, not a bar.
  it('warns of last place in line, not a bar, while the late hand-back rule is last_in_line', async () => {
    renderApp({
      answers: {
        ...answer('me', meAs('contractor')),
        ...answer('feedMine', {
          barredUntil: null,
          items: [
            {
              postId: uuid(1),
              title: 'Taps fixed, shelves up',
              district: 'NG5',
              picks: {
                ...claimed,
                yourClaim: { ...claimed.yourClaim!, lateHandback: 'last_in_line' as const },
              },
            },
          ],
        }),
      },
      at: `/jobs/${claimed.jobId}`,
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Drop this job' }));
    const sheet = await screen.findByRole('dialog', { name: 'Drop this job' });
    await waitFor(() => expect(sheet).toHaveTextContent('last in line for new jobs for 7 days'));
    expect(sheet).not.toHaveTextContent('cannot claim');
  });

  // The guarantee sends the handyman who did the work back to put it right, so the API refuses to
  // take back a job he has marked complete, as `finished`.
  it('a job he has marked complete is not given back, and the sheet says why', async () => {
    renderApp({
      answers: {
        ...answer('me', meAs('contractor')),
        ...answer('feedMine', {
          barredUntil: null,
          items: [{ postId: uuid(1), title: 'Taps fixed, shelves up', district: 'NG5', picks: claimed }],
        }),
        [`POST /v1/feed/${uuid(1)}/drop`]: refusal(409, 'finished'),
      },
      at: `/jobs/${claimed.jobId}`,
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Drop this job' }));
    await userEvent.click(screen.getByRole('button', { name: 'Drop it' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You have marked this job complete, so it stays with you. If anything needs putting right, you go back.',
    );
  });

  /** His job's own page, for a job a payment booked him, to hand back until 11:30 UK time today. */
  const bookedJobPage = (clock?: () => Date) =>
    renderApp({
      answers: {
        ...answer('me', meAs('contractor')),
        ...answer('feedMine', {
          barredUntil: null,
          items: [
            {
              postId: uuid(1),
              title: 'Taps fixed, shelves up',
              district: 'NG5',
              picks: {
                ...claimed,
                yourClaim: { ...claimed.yourClaim!, handBackUntil: '2026-10-06T10:30:00.000Z' },
              },
            },
          ],
        }),
        [`POST /v1/feed/${uuid(1)}/drop`]: post(null),
      },
      at: `/jobs/${claimed.jobId}`,
      ...(clock ? { clock } : {}),
    });

  // The accepted plan: "A 'Hand it back' in the handyman app within the hour reopens the claim."
  it('a job booked straight to him is handed back from its page while his time runs, with no penalty', async () => {
    const view = bookedJobPage();
    expect(await screen.findByText('No penalty if you hand it back by Tue 6 Oct, 11:30.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Drop this job' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Hand it back' }));
    const sheet = screen.getByRole('dialog', { name: 'Hand it back' });
    expect(sheet).toHaveTextContent('Hand it back by Tue 6 Oct, 11:30 and there is no penalty.');
    expect(sheet).not.toHaveTextContent('cannot claim jobs for a week');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Hand it back' }));
    await waitFor(() => expect(sent(view.calls, `/v1/feed/${uuid(1)}/drop`)).toHaveLength(1));
  });

  // The accepted plan: "After that, today's rule for dropping a claimed job applies."
  it('a sheet left open past his time sends nothing on the old promise, and shows the penalty', async () => {
    let now = new Date('2026-10-06T10:29:00Z');
    const view = bookedJobPage(() => now);
    await userEvent.click(await screen.findByRole('button', { name: 'Hand it back' }));
    const sheet = screen.getByRole('dialog', { name: 'Hand it back' });
    const give = within(sheet).getByRole('button', { name: 'Hand it back' });
    now = new Date('2026-10-06T10:31:00Z');
    fireEvent.click(give);
    expect(await within(sheet).findByRole('button', { name: 'Drop it' })).toBeVisible();
    expect(sheet).toHaveTextContent('cannot claim jobs for a week');
    expect(screen.queryByText(/No penalty/)).toBeNull();
    expect(sent(view.calls, `/v1/feed/${uuid(1)}/drop`)).toHaveLength(0);
    await userEvent.click(within(sheet).getByRole('button', { name: 'Drop it' }));
    await waitFor(() => expect(sent(view.calls, `/v1/feed/${uuid(1)}/drop`)).toHaveLength(1));
  });
});
