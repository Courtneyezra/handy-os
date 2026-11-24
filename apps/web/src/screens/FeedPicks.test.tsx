// @vitest-environment jsdom
/**
 * Customer picks on the Feed: each state a job can be in for a handyman once he has acted, or cannot.
 * A job he can price or claim is the job card's (feed/JobCard.test.tsx).
 *
 * The Feed is his inbox now (the founder, 24 Nov 2026): a job he has acted on, or cannot act on, is
 * not on it, so the tests of those bars are skipped with the parked posts that drew them. A quote he
 * has sent is under Work (HandymanWork.test.tsx); a job he claimed is dropped from its own page.
 */
import type { FeedPicksView, FeedPostView } from '@handy-os/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { feedPicks, feedPost, meAs, uuid } from '../test/fixtures';
import { answer, renderApp, type Call } from '../test/harness';

const post = (picks: FeedPicksView | null, over: Partial<FeedPostView> = {}): FeedPostView =>
  feedPost(1, { picks, ...over });
const picksOf = feedPicks;
const offerOf = (
  over: Partial<NonNullable<FeedPicksView['yourOffer']>>,
): NonNullable<FeedPicksView['yourOffer']> => ({
  offerId: uuid(60),
  pricePence: 20500,
  payPence: 14350,
  day: '2026-12-03',
  slot: 'am',
  extra: 'Bleed the radiators',
  expiresAt: '2026-11-22T10:00:00.000Z',
  status: 'standing',
  outcome: null,
  wonBy: null,
  slotHeld: true,
  ...over,
});
const claimed = picksOf({
  state: 'claimed',
  why: 'held_by_you',
  day: '2026-12-03',
  slot: 'am',
  yourClaim: { day: '2026-12-03', slot: 'am', dropBars: true },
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
  // Parked: the Feed shows only jobs he can price or claim (the founder, 24 Nov 2026).
  it.skip('put forward: shows it is in and when it expires', async () => {
    render(post(picksOf({ state: 'put_forward', why: 'already_offered', yourOffer: offerOf({}) })));
    const bar = await screen.findByRole('status', { name: 'Your offer' });
    expect(bar).toHaveTextContent('You are in.');
    expect(bar).toHaveTextContent('£205 to the customer');
    expect(bar).toHaveTextContent('£143.50 for you');
    expect(bar).toHaveTextContent('Holds until Sun 22 Nov, 10:00');
    expect(screen.queryByRole('button', { name: 'Put yourself forward' })).toBeNull();
  });

  // Parked: the Feed shows only jobs he can price or claim (the founder, 24 Nov 2026).
  it.skip('taken: others see it is gone and by whom', async () => {
    render(post(picksOf({ state: 'taken', why: 'taken' })));
    expect(await screen.findByText(/another handyman has it/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Claim this job' })).toBeNull();
  });

  // Parked: the Feed shows only jobs he can price or claim (the founder, 24 Nov 2026).
  it.skip('won by the customer’s pick: he sees it booked', async () => {
    render(
      post(
        picksOf({ state: 'won', why: 'held_by_you', yourOffer: offerOf({ status: 'won', outcome: 'won' }) }),
      ),
    );
    expect(await screen.findByRole('status', { name: 'Booked' })).toHaveTextContent(
      'The customer picked you',
    );
  });

  // Parked: the Feed shows only jobs he can price or claim (the founder, 24 Nov 2026).
  it.skip('barred: no claim button, and when he can claim again', async () => {
    render(post(picksOf({ state: 'claimable', why: 'barred', barredUntil: '2026-11-28T10:00:00.000Z' })));
    expect(await screen.findByText(/claim jobs again from Sat 28 Nov, 10:00/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Claim this job' })).toBeNull();
  });

  // Parked: the Feed shows only jobs he can price or claim (the founder, 24 Nov 2026).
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

  // Parked: the Feed shows only jobs he can price or claim (the founder, 24 Nov 2026).
  it.skip('not picked: who won, and why in a word', async () => {
    render(
      post(
        picksOf({
          state: 'not_picked',
          yourOffer: offerOf({ status: 'not_picked', outcome: 'sooner_date', wonBy: 'Dev', slotHeld: false }),
        }),
      ),
    );
    const bar = (await screen.findByText(/Not picked/)).closest('.hp-bar')!;
    expect(bar).toHaveTextContent('Not picked');
    expect(bar).toHaveTextContent('Dev got it');
    expect(bar).toHaveTextContent('Customer chose a sooner date');
  });

  // Parked: the Feed shows only jobs he can price or claim (the founder, 24 Nov 2026).
  it.skip('not eligible: he sees the job and the tape, and none of the controls', async () => {
    render(post(picksOf({ why: 'not_eligible' })));
    expect(await screen.findByRole('slider', { name: 'Time for Fix a dripping tap' })).toBeVisible();
    for (const name of ['Put yourself forward', 'Claim this job', 'Drop this job'])
      expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it('a job he has acted on, or cannot act on, is not on the Feed', async () => {
    render(post(picksOf({ state: 'put_forward', why: 'already_offered', yourOffer: offerOf({}) })));
    expect(await screen.findByRole('region', { name: 'Waiting for jobs' })).toHaveTextContent(
      'You are up to date',
    );
    expect(screen.queryByRole('status', { name: 'Your offer' })).toBeNull();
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

  // Parked: the Feed shows only jobs he can price or claim (the founder, 24 Nov 2026).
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
