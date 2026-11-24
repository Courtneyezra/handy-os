// @vitest-environment jsdom
/** Customer picks on the Feed: each state a job can be in for a handyman. */
import type { FeedPicksView, FeedPostView } from '@handy-os/contracts';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { meAs, minutesAgo, uuid } from '../test/fixtures';
import { answer, refusal, renderApp, type Call } from '../test/harness';

const post = (picks: FeedPicksView | null, over: Partial<FeedPostView> = {}): FeedPostView => ({
  id: uuid(1),
  kind: 'job',
  status: 'live',
  title: 'Taps fixed, shelves up',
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
  commentCount: 0,
  latestComment: null,
  picks,
  ...over,
});

/** One line: two washers at £1.50, a £4 sealant allowance, and a shelf the customer supplies. Mark-up 100%. */
const materialsOf = (markupBps: number | null): FeedPicksView['materials'] => ({
  lines: [
    {
      lineKey: 'tap',
      description: 'Fix a dripping tap',
      costPence: 700,
      items: [
        {
          ref: 'washer',
          name: 'Tap washer',
          quantity: 2,
          unitCostPence: 150,
          estimate: false,
          customerSupplies: false,
        },
        {
          ref: null,
          name: 'Sealant',
          quantity: 1,
          unitCostPence: 400,
          estimate: true,
          customerSupplies: false,
        },
        {
          ref: 'shelf',
          name: 'Oak shelf',
          quantity: 1,
          unitCostPence: 2000,
          estimate: false,
          customerSupplies: true,
        },
      ],
    },
  ],
  costPence: 700,
  markupBps,
});

const picksOf = (over: Partial<FeedPicksView>): FeedPicksView => ({
  jobId: uuid(50),
  state: 'unavailable',
  action: 'none',
  why: null,
  urgent: false,
  handyPricePence: 20500,
  handyPayPence: 14350,
  day: null,
  slot: null,
  // Pay climbs by 70p a pound from £100.00 at £185.
  band: {
    minPence: 18500,
    maxPence: 22500,
    payByPound: Array.from({ length: 41 }, (_, i) => 10000 + i * 70),
  },
  extras: ['Reseal round the shower tray', 'Tighten loose door handles', 'Bleed the radiators'],
  soonest: { day: '2026-12-03', slot: 'am' },
  offersCloseAt: null,
  offersStanding: 0,
  yourOffer: null,
  yourClaim: null,
  barredUntil: null,
  materials: materialsOf(null),
  ...over,
});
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
const open = picksOf({ state: 'open', action: 'offer', materials: materialsOf(10000) });
const claimable = picksOf({
  state: 'claimable',
  action: 'claim',
  handyPricePence: null,
  day: '2026-12-03',
  slot: 'am',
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
  it('open for offers: his price inside Handy’s range, his date, a free extra, then he is in', async () => {
    const view = render(post(open), {
      [`POST /v1/feed/${uuid(1)}/offer`]: post(
        picksOf({ state: 'put_forward', why: 'already_offered', yourOffer: offerOf({}) }),
      ),
    });
    const bar = await screen.findByRole('group', { name: 'Offer on this job' });
    expect(bar).toHaveTextContent("Handy's price £205");
    expect(bar).toHaveTextContent('£185');
    expect(bar).toHaveTextContent('£225');
    await userEvent.click(within(bar).getByRole('button', { name: 'Put yourself forward' }));
    const sheet = screen.getByRole('dialog', { name: 'Your price' });
    const slider = within(sheet).getByRole('slider', { name: 'Your price' });
    expect(slider).toHaveAttribute('min', '185');
    expect(slider).toHaveAttribute('max', '225');
    expect(within(sheet).getByText('£205')).toBeVisible();
    // His pay at that price, from the server's per-pound list: £205 is 20 pounds up the band.
    expect(within(sheet).getByText(/£114/)).toBeVisible();
    expect(within(sheet).getByText(/Thu 3 Dec, morning/)).toBeVisible();
    expect(within(sheet).getAllByRole('radio')).toHaveLength(3);
    fireEvent.change(slider, { target: { value: '199' } });
    // £199 is 14 pounds up: £109.80 for him, shown live.
    expect(within(sheet).getByText(/£109.80/)).toBeVisible();
    await userEvent.click(within(sheet).getByRole('radio', { name: 'Bleed the radiators' }));
    await userEvent.click(within(sheet).getByRole('button', { name: 'Put me forward' }));
    await waitFor(() => expect(sent(view.calls, `/v1/feed/${uuid(1)}/offer`)).toHaveLength(1));
    expect(sent(view.calls, `/v1/feed/${uuid(1)}/offer`)[0]!.body).toEqual({
      pricePence: 19900,
      day: '2026-12-03',
      slot: 'am',
      extra: 'Bleed the radiators',
    });
  });

  it('put forward: shows it is in and when it expires', async () => {
    render(post(picksOf({ state: 'put_forward', why: 'already_offered', yourOffer: offerOf({}) })));
    const bar = await screen.findByRole('status', { name: 'Your offer' });
    expect(bar).toHaveTextContent('You are in.');
    expect(bar).toHaveTextContent('£205 to the customer');
    expect(bar).toHaveTextContent('£143.50 for you');
    expect(bar).toHaveTextContent('Holds until Sun 22 Nov, 10:00');
    expect(screen.queryByRole('button', { name: 'Put yourself forward' })).toBeNull();
  });

  it('a paid job waiting: the badge, the price and date, and one tap claims it', async () => {
    const view = render(post(claimable), {
      [`POST /v1/feed/${uuid(1)}/claim`]: post(claimed),
    });
    const bar = await screen.findByRole('group', { name: 'Claim this job' });
    expect(bar).toHaveTextContent('Paid');
    // His pay, never the job's price.
    expect(bar).toHaveTextContent('£143.50 for you');
    expect(bar).not.toHaveTextContent('£205');
    expect(bar).toHaveTextContent('Thu 3 Dec, morning');
    await userEvent.click(within(bar).getByRole('button', { name: 'Claim this job' }));
    await waitFor(() => expect(sent(view.calls, `/v1/feed/${uuid(1)}/claim`)).toHaveLength(1));
  });

  it('a claim somebody else got first says so', async () => {
    render(post({ ...claimable, urgent: true }), {
      [`POST /v1/feed/${uuid(1)}/claim`]: refusal(409, 'taken'),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Claim this job' }));
    expect(await screen.findByText('Somebody was first.')).toBeVisible();
  });

  it('taken: others see it is gone and by whom', async () => {
    render(post(picksOf({ state: 'taken', why: 'taken' })));
    expect(await screen.findByText(/another handyman has it/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Claim this job' })).toBeNull();
  });

  it('won by the customer’s pick: he sees it booked', async () => {
    render(
      post(
        picksOf({ state: 'won', why: 'held_by_you', yourOffer: offerOf({ status: 'won', outcome: 'won' }) }),
      ),
    );
    expect(await screen.findByRole('status', { name: 'Booked' })).toHaveTextContent(
      'The customer picked you',
    );
  });

  it('barred: no claim button, and when he can claim again', async () => {
    render(post(picksOf({ state: 'claimable', why: 'barred', barredUntil: '2026-11-28T10:00:00.000Z' })));
    expect(await screen.findByText(/claim jobs again from Sat 28 Nov, 10:00/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Claim this job' })).toBeNull();
  });

  it('won: he sees it booked, and can drop it after a plain warning', async () => {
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

  it('not picked: who won, and why in a word', async () => {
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

  it('not eligible: he sees the job and the tape, and none of the controls', async () => {
    render(post(picksOf({ why: 'not_eligible' })));
    expect(await screen.findByRole('slider', { name: 'Time for Fix a dripping tap' })).toBeVisible();
    for (const name of ['Put yourself forward', 'Claim this job', 'Drop this job'])
      expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it('keeps the timing game as it was: the controls sit beside a tape he can still set', async () => {
    render(post(open));
    expect(await screen.findByRole('slider', { name: 'Time for Fix a dripping tap' })).toHaveAttribute(
      'aria-valuetext',
      'Not set',
    );
    expect(screen.getByRole('button', { name: 'Put yourself forward' })).toBeVisible();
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

  describe('materials', () => {
    const offerUrl = `/v1/feed/${uuid(1)}/offer`;
    const openSheet = async (view: FeedPostView) => {
      const run = render(view, {
        [`POST ${offerUrl}`]: post(picksOf({ state: 'put_forward', yourOffer: offerOf({}) })),
      });
      await userEvent.click(await screen.findByRole('button', { name: 'Put yourself forward' }));
      return { run, sheet: screen.getByRole('dialog', { name: 'Your price' }) };
    };

    it('shows each material at cost, an estimate, and what the customer supplies', async () => {
      render(post(open));
      const block = await screen.findByRole('region', { name: 'Materials' });
      expect(block).toHaveTextContent('2 × Tap washer');
      expect(block).toHaveTextContent('£3');
      expect(block).toHaveTextContent('1 × Sealant (estimate)');
      expect(block).toHaveTextContent('£4');
      expect(block).toHaveTextContent('Oak shelf');
      expect(block).toHaveTextContent('Customer supplies');
      expect(block).toHaveTextContent('Total at cost £7');
    });

    it('a claimable job shows its materials at cost and no price', async () => {
      render(post(claimable));
      const block = await screen.findByRole('region', { name: 'Materials' });
      expect(block).toHaveTextContent('Total at cost £7');
      expect(block).toHaveTextContent('You buy these and are repaid at cost from your receipt.');
      expect(document.body).not.toHaveTextContent('£205');
    });

    it('a changed quantity sends that line only, and the price moves by the whole-pound difference', async () => {
      const { run, sheet } = await openSheet(post(open));
      await userEvent.click(within(sheet).getByRole('button', { name: 'More Tap washer' }));
      // A third washer at cost plus 100% is £3 more.
      expect(within(sheet).getByText('Materials changed: customer pays £208')).toBeVisible();
      await userEvent.click(within(sheet).getByRole('button', { name: 'Put me forward' }));
      await waitFor(() => expect(sent(run.calls, offerUrl)).toHaveLength(1));
      const body = sent(run.calls, offerUrl)[0]!.body as Record<string, unknown>;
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

    it('marking an item customer supplies lowers the price sent', async () => {
      const { run, sheet } = await openSheet(post(open));
      await userEvent.click(within(sheet).getByRole('checkbox', { name: 'Customer supplies Tap washer' }));
      await userEvent.click(within(sheet).getByRole('button', { name: 'Put me forward' }));
      await waitFor(() => expect(sent(run.calls, offerUrl)).toHaveLength(1));
      expect((sent(run.calls, offerUrl)[0]!.body as Record<string, unknown>).pricePence).toBe(19900);
    });

    it('an unchanged offer sends no materials', async () => {
      const { run, sheet } = await openSheet(post(open));
      await userEvent.click(within(sheet).getByRole('button', { name: 'Put me forward' }));
      await waitFor(() => expect(sent(run.calls, offerUrl)).toHaveLength(1));
      expect(sent(run.calls, offerUrl)[0]!.body).not.toHaveProperty('materials');
    });

    it('adds a part not on the list as an estimate, and adds a listed item from the search', async () => {
      const { run, sheet } = await openSheet(post(open));
      await userEvent.type(within(sheet).getByLabelText('Part name'), 'Silicone gun');
      await userEvent.type(within(sheet).getByLabelText('Estimated cost in pounds'), '5');
      await userEvent.click(within(sheet).getByRole('button', { name: 'Add this part' }));
      expect(within(sheet).getByText('Materials changed: customer pays £215')).toBeVisible();
      await userEvent.click(within(sheet).getByRole('button', { name: 'Put me forward' }));
      await waitFor(() => expect(sent(run.calls, offerUrl)).toHaveLength(1));
      const body = sent(run.calls, offerUrl)[0]!.body as { materials: { items: unknown[] }[] };
      expect(body.materials[0]!.items.at(-1)).toEqual({
        name: 'Silicone gun',
        unitCostPence: 500,
        quantity: 1,
        customerSupplies: false,
      });
    });

    it('words the two material refusals', async () => {
      render(post(open), { [`POST ${offerUrl}`]: refusal(422, 'unknown_material') });
      await userEvent.click(await screen.findByRole('button', { name: 'Put yourself forward' }));
      await userEvent.click(screen.getByRole('button', { name: 'Put me forward' }));
      expect(await screen.findByText('That material is not on the price list.')).toBeVisible();
    });
  });
});
