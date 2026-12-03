// @vitest-environment jsdom
/**
 * Customer picks on the Feed: each state a job can be in for a handyman once he has acted, or cannot.
 * A job he can time or claim is the job card's (feed/JobCard.test.tsx).
 *
 * The Feed is his inbox now (the founder, 24 Nov 2026): a job he has acted on, or cannot act on, is
 * not on it, so the tests of those bars are skipped with the parked posts that drew them. A job he
 * claimed is dropped from its own page.
 */
import type { FeedPicksView, FeedPostView } from '@handy-os/contracts';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { feedPicks, feedPost, meAs, uuid } from '../test/fixtures';
import { answer, renderApp, type Call } from '../test/harness';

const post = (picks: FeedPicksView | null, over: Partial<FeedPostView> = {}): FeedPostView =>
  feedPost(1, { picks, ...over });
const picksOf = feedPicks;
const claimed = picksOf({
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
  // Parked: the Feed shows only jobs he can time or claim (the founder, 24 Nov 2026).
  it.skip('taken: others see it is gone and by whom', async () => {
    render(post(picksOf({ state: 'taken', why: 'taken' })));
    expect(await screen.findByText(/another handyman has it/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Claim this job' })).toBeNull();
  });

  // Parked: the Feed shows only jobs he can time or claim (the founder, 24 Nov 2026).
  it.skip('barred: no claim button, and when he can claim again', async () => {
    render(post(picksOf({ state: 'claimable', why: 'barred', barredUntil: '2026-11-28T10:00:00.000Z' })));
    expect(await screen.findByText(/claim jobs again from Sat 28 Nov, 10:00/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Claim this job' })).toBeNull();
  });

  // Parked: the Feed shows only jobs he can time or claim (the founder, 24 Nov 2026).
  it.skip('won: he sees it booked, and can drop it after a plain warning', async () => {
    const view = render(post(claimed), { [`POST /v1/feed/${uuid(1)}/drop`]: post(null) });
    const bar = await screen.findByRole('status', { name: 'Booked' });
    expect(bar).toHaveTextContent('You claimed it');
    expect(bar).toHaveTextContent('Thu 3 Dec');
    await userEvent.click(within(bar).getByRole('button', { name: 'Drop this job' }));
    const sheet = screen.getByRole('dialog', { name: 'Drop this job' });
    expect(sheet).toHaveTextContent('within 48 hours');
    expect(sheet).toHaveTextContent('cannot claim jobs for a week');
    expect(sent(view.calls, `/v1/feed/${uuid(1)}/drop`)).toHaveLength(0);
    await userEvent.click(within(sheet).getByRole('button', { name: 'Drop it' }));
    await waitFor(() => expect(sent(view.calls, `/v1/feed/${uuid(1)}/drop`)).toHaveLength(1));
  });

  // Parked: the Feed shows only jobs he can time or claim (the founder, 24 Nov 2026).
  it.skip('not eligible: he sees the job and the tape, and none of the controls', async () => {
    render(post(picksOf({ why: 'not_eligible' })));
    expect(await screen.findByRole('slider', { name: 'Time for Fix a dripping tap' })).toBeVisible();
    for (const name of ['Put yourself forward', 'Claim this job', 'Drop this job'])
      expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it('a job he has acted on, or cannot act on, is not on the Feed', async () => {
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

  // Parked: the Feed shows only jobs he can time or claim (the founder, 24 Nov 2026).
  it.skip('a job he holds shows its materials at cost, and that he is repaid from his receipt', async () => {
    render(post(claimed));
    const block = await screen.findByRole('region', { name: 'Materials' });
    expect(block).toHaveTextContent('2 × Tap washer');
    expect(block).toHaveTextContent('1 × Sealant (estimate)');
    expect(block).toHaveTextContent('Customer supplies');
    expect(block).toHaveTextContent('Total at cost £7');
    expect(block).toHaveTextContent('You buy these and are repaid at cost from your receipt.');
    expect(document.body).not.toHaveTextContent('£205');
  });
});
