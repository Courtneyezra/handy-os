// @vitest-environment jsdom
/**
 * Intent: HAO-1300's growth-drafts part. The founder's week shows how many drafts wait, and the
 * "Waiting for your yes" panel shows each draft with a preview, its reason with each number opening
 * its jobs, and Approve, Change (edit, then approve) and Reject with a reason.
 */
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  API_ROUTES,
  offerGiftRevision,
  type GrowthDraftsView,
  type PageRecordsView,
  type TregStop,
} from '@handy-os/contracts';
import { emptyFounderView, job, meAs, sheet } from '../test/fixtures';
import { answer, refusal, renderApp } from '../test/harness';
import { jobHref } from './HandymanWork';

const DRAFT_ID = '5b1c0f4e-7d1e-4a55-9a52-1f6f3f1c2a10';
const waiting: GrowthDraftsView = {
  max: 3,
  searchConsoleRefused: null,
  mapsRankCapped: null,
  adScanMetaEmpty: null,
  tregStops: [],
  mapsRank: null,
  pageIndexing: null,
  jobs: [{ jobId: job(1).jobId, title: 'Hang a door' }],
  waiting: [
    {
      id: DRAFT_ID,
      kind: 'offer',
      state: 'waiting',
      edited: false,
      gift: {
        minQuotePence: 10_000,
        firstTimeOnly: false,
        excludeQuotedCategories: true,
        maxMinutes: 45,
        handymanPayBps: 10_000,
      },
      createdAt: '2026-10-05T07:00:00.000Z',
      lapsesAt: '2026-10-19T07:00:00.000Z',
      fields: {
        name: 'Spring tidy-up',
        pageWords: 'Book a job over {minimum} and get one small job on us.',
        whatsappWords: 'Hi Handy, I would like the offer',
        startDay: '2027-03-01',
        endDay: '2027-03-21',
      },
      snow: false,
      reason: {
        figures: [
          {
            source: 'paid_jobs_by_offer',
            label: 'Paid jobs from the autumn offer',
            value: 1,
            jobIds: [job(1).jobId],
          },
        ],
      },
    },
  ],
};

const setup = (view = waiting) =>
  renderApp({
    answers: {
      ...answer('me', meAs('owner', 'Test Owner')),
      ...answer('founderView', { ...emptyFounderView(), growthDraftsWaiting: view.waiting.length }),
      ...answer('growthDrafts', view),
      ...answer('growthDraftApprove', { id: DRAFT_ID, state: 'approved' }, { id: DRAFT_ID }),
      ...answer('growthDraftChange', { id: DRAFT_ID, state: 'changed' }, { id: DRAFT_ID }),
      ...answer('growthDraftReject', { id: DRAFT_ID, state: 'rejected' }, { id: DRAFT_ID }),
    },
  });

describe('Waiting for your yes', () => {
  it('shows the count, the preview and the reason, each number opening its jobs', async () => {
    setup();
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    expect(within(panel).getByLabelText('Drafts waiting')).toHaveTextContent('1 of 3 places in use');
    expect(await within(panel).findByText('Spring tidy-up')).toBeInTheDocument();
    await userEvent.click(within(panel).getByText(/Paid jobs from the autumn offer/));
    expect(within(panel).getByRole('link', { name: 'Hang a door' })).toBeInTheDocument();
  });

  it('says so when nothing waits', async () => {
    renderApp({
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer('founderView', emptyFounderView()),
        ...answer('growthDrafts', { ...waiting, waiting: [] }),
      },
    });
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    expect(within(panel).getByText('No page or offer is waiting for you.')).toBeInTheDocument();
    expect(within(panel).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says once that Google refused the Search Console key, even with nothing waiting', async () => {
    renderApp({
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer('founderView', emptyFounderView()),
        ...answer('growthDrafts', {
          ...waiting,
          waiting: [],
          searchConsoleRefused: { at: '2026-12-21T06:00:00.000Z' },
        }),
      },
    });
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    expect(await within(panel).findByRole('alert')).toHaveTextContent(
      /Google refused the key the agent reads your website.s search figures with/,
    );
  });

  // HAO-2124: the grid is drawn from the view, and a change is named only when a rank moved.
  describe('Google Maps rank', () => {
    const point = (search: string, row: number, col: number, rank: number | null) => ({
      search,
      row,
      col,
      rank,
      resultCount: 20,
      firstPlaceId: 'other-place',
    });
    const mapsView = (thisRank: number | null): GrowthDraftsView => ({
      ...waiting,
      waiting: [],
      mapsRank: {
        thisWeek: {
          runOn: '2027-01-11',
          points: [point('handyman', 2, 2, thisRank), point('handyman', 0, 4, null)],
          rivals: [
            {
              search: 'handyman',
              top: [
                { placeId: 'p1', name: 'Invented Repairs Ltd', rating: 4.9, reviewCount: 212 },
                { placeId: 'p2', name: 'Made-up Odd Jobs', rating: 4.7, reviewCount: 96 },
                { placeId: 'p3', name: 'Sample Fixers', rating: 4.5, reviewCount: 41 },
                { placeId: 'p4', name: 'Fourth Place Trading', rating: 4.4, reviewCount: 30 },
              ],
              own: { rank: 7, rating: 4.8, reviewCount: 27 },
            },
          ],
        },
        lastWeek: {
          runOn: '2027-01-04',
          points: [point('handyman', 2, 2, 7), point('handyman', 0, 4, null)],
          rivals: [],
        },
      },
    });
    const open = async (view: GrowthDraftsView) => {
      renderApp({
        answers: {
          ...answer('me', meAs('owner', 'Test Owner')),
          ...answer('founderView', emptyFounderView()),
          ...answer('growthDrafts', view),
        },
      });
      const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
      return within(await within(panel).findByRole('region', { name: 'Google Maps rank' }));
    };

    it('draws the grid with each rank in its place and a dash where the profile is not listed', async () => {
      const maps = await open(mapsView(7));
      const grid = maps.getByRole('table', { name: 'Rank for handyman' });
      const rows = within(grid).getAllByRole('row');
      expect(rows).toHaveLength(5);
      expect(within(rows[2]!).getAllByRole('cell')[2]).toHaveTextContent('7');
      expect(within(rows[0]!).getAllByRole('cell')[4]).toHaveTextContent('–');
    });

    // HAO-2130 maps-rivals: the top three for each search and the review gap to the leader.
    it('shows each search’s top three with ratings and reviews, Handy’s own figures and the gap to the leader', async () => {
      const maps = await open(mapsView(7));
      const top = within(maps.getByRole('list', { name: 'Top three for handyman' })).getAllByRole('listitem');
      expect(top.map((li) => li.textContent)).toEqual([
        'Invented Repairs Ltd, 4.9 stars, 212 reviews',
        'Made-up Odd Jobs, 4.7 stars, 96 reviews',
        'Sample Fixers, 4.5 stars, 41 reviews',
      ]);
      expect(maps.getByLabelText('Top of the Maps list')).toHaveTextContent(
        'Handy is number 7, 4.8 stars, 27 reviews; 185 reviews behind the leader',
      );
    });

    it('names nothing when no rank moved', async () => {
      const maps = await open(mapsView(7));
      expect(maps.queryByRole('list', { name: 'What moved since last week' })).not.toBeInTheDocument();
    });

    it('names the search and the direction when a rank moved', async () => {
      const maps = await open(mapsView(4));
      expect(maps.getByRole('list', { name: 'What moved since last week' })).toHaveTextContent(
        'handyman: up at 1 point',
      );
    });
  });

  it('says once that the spend cap stopped the Maps rank check', async () => {
    renderApp({
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer('founderView', emptyFounderView()),
        ...answer('growthDrafts', {
          ...waiting,
          waiting: [],
          mapsRankCapped: { at: '2027-01-11T06:00:00.000Z' },
        }),
      },
    });
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    expect(await within(panel).findByRole('alert')).toHaveTextContent(
      /monthly spend cap on the Google Maps rank check/,
    );
  });

  // HAO-2130: the panel says, in words a founder can act on, why treg stopped, and whether part of the week had been sent.
  const STOP_ID = '5d1f5c52-3a55-4c6f-9a0e-2a9f5b7c0c11';
  const told = (
    ...stops: {
      reason: 'cap' | 'refused' | 'uncertain';
      refusal: TregStop['refusal'];
      partial?: boolean;
      at?: string;
    }[]
  ) =>
    renderApp({
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer('founderView', emptyFounderView()),
        ...answer('growthDrafts', {
          ...waiting,
          waiting: [],
          tregStops: stops.map((stop, i) => ({
            at: '2027-01-11T06:00:00.000Z',
            partial: false,
            ids: [STOP_ID.replace(/.$/, String(i))],
            ...stop,
          })),
        }),
        ...answer('growthTregStopsShown', { shown: stops.length }),
      },
    });
  it.each([
    [
      { reason: 'cap', refusal: null },
      /On 11 January 2027 the monthly cap on calls through the treg caller stopped the agent, so nothing was sent to treg that week/,
    ],
    [
      { reason: 'cap', refusal: null, partial: true },
      /stopped the agent, part-way through that week’s reads, so some were sent/,
    ],
    [{ reason: 'refused', refusal: 'insufficient_balance' }, /add funds to the treg account/],
    [
      { reason: 'refused', refusal: 'member_spend_cap_reached', partial: true },
      /daily spend limit on treg was reached, part-way through that week’s reads/,
    ],
  ] as const)('tells the founder why treg stopped (%j)', async (stop, words) => {
    told(stop);
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    expect(await within(panel).findByRole('alert')).toHaveTextContent(words);
  });

  it('says how many listed pages Google has and names each page that left or gained a reason, as the site’s fault or Google’s', async () => {
    renderApp({
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer('founderView', emptyFounderView()),
        ...answer('growthDrafts', {
          ...waiting,
          waiting: [],
          pageIndexing: {
            listed: 47,
            inGoogle: 31,
            pages: [
              { path: '/nottingham/fencing', change: 'new_reason', reason: 'not_fetched' },
              { path: '/landlords', change: 'left_index', reason: 'site_noindex' },
            ],
          },
        }),
      },
    });
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    const news = await within(panel).findByRole('status', { name: 'Google listing' });
    expect(news).toHaveTextContent('Google has 31 of the 47 pages your website lists.');
    expect(
      within(news).getByText(
        /\/nottingham\/fencing is not in Google: Google has found it but has not fetched it yet \(Google's side\)\./,
      ),
    ).toBeInTheDocument();
    expect(
      within(news).getByText(
        /\/landlords left Google: the page itself tells Google not to list it \(the site's fault\)\./,
      ),
    ).toBeInTheDocument();
  });

  it('shows no indexing line when nothing changed', async () => {
    renderApp({
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer('founderView', emptyFounderView()),
        ...answer('growthDrafts', { ...waiting, waiting: [] }),
      },
    });
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    expect(await within(panel).findByText('No page or offer is waiting for you.')).toBeInTheDocument();
    expect(within(panel).queryByRole('status', { name: 'Google listing' })).not.toBeInTheDocument();
  });

  it('words a call treg never answered as unknown money that is counted at its most and not sent again', async () => {
    told({ reason: 'uncertain', refusal: null, partial: true });
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    expect(await within(panel).findByRole('alert')).toHaveTextContent(
      /got no answer, part-way through that week’s reads.*could not tell whether it was billed.*was not sent again by itself/,
    );
  });

  it('dates each stop and never words an old one as happening now', async () => {
    told(
      { reason: 'cap', refusal: null, at: '2026-11-02T06:00:00.000Z' },
      { reason: 'uncertain', refusal: null, at: '2026-12-21T06:00:00.000Z' },
    );
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    const alerts = await within(panel).findAllByRole('alert');
    expect(alerts[0]).toHaveTextContent(/^On 2 November 2026 the monthly cap/);
    expect(alerts[1]).toHaveTextContent(/^On 21 December 2026 a call to treg got no answer/);
    for (const alert of alerts) expect(alert.textContent).not.toMatch(/this week|this month|will not/);
  });

  it('tells the server a stop was shown only once it is drawn, and sends each stop’s records once', async () => {
    const { calls } = told(
      { reason: 'cap', refusal: null },
      { reason: 'refused', refusal: 'funds_required' },
    );
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    await within(panel).findAllByRole('alert');
    await vi.waitFor(() => expect(calls.filter((c) => c.path.endsWith('/treg-stops/shown'))).toHaveLength(1));
    expect(calls.find((c) => c.path.endsWith('/treg-stops/shown'))?.body).toEqual({
      ids: [STOP_ID.replace(/.$/, '0'), STOP_ID.replace(/.$/, '1')],
    });
  });

  it('tells each distinct stop, a cap and a refusal together, one line apiece', async () => {
    told({ reason: 'cap', refusal: null }, { reason: 'refused', refusal: 'funds_required' });
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    const alerts = await within(panel).findAllByRole('alert');
    expect(alerts).toHaveLength(2);
    expect(alerts[0]).toHaveTextContent(/monthly cap on calls through the treg caller/);
    expect(alerts[1]).toHaveTextContent(/add funds to the treg account/);
  });

  it('approves, changes then approves, and rejects only with a reason', async () => {
    const { calls } = setup();
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    await within(panel).findByText('Spring tidy-up');
    await userEvent.click(within(panel).getByRole('button', { name: 'Reject' }));
    const form = within(panel).getByRole('form', { name: 'Reject the draft' });
    expect(within(form).getByRole('button', { name: 'Reject' })).toBeDisabled();
    await userEvent.type(within(form).getByLabelText('Why not'), 'Wrong month for us');
    await userEvent.click(within(form).getByRole('button', { name: 'Reject' }));
    expect(calls.find((c) => c.path.endsWith('/reject'))?.body).toEqual({ reason: 'Wrong month for us' });
  });

  it('sends the edited words with Change, then approve', async () => {
    const { calls } = setup();
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    await userEvent.click(await within(panel).findByRole('button', { name: 'Change' }));
    const name = within(panel).getByLabelText('Name');
    await userEvent.clear(name);
    await userEvent.type(name, 'Spring jobs');
    await userEvent.click(within(panel).getByRole('button', { name: 'Save and approve' }));
    expect(calls.find((c) => c.path.endsWith('/change'))?.body).toMatchObject({
      draft: { kind: 'offer', fields: { name: 'Spring jobs', startDay: '2027-03-01' } },
    });
  });

  it('states the gift terms the code copied, and words an Offers refusal as the Offers page does', async () => {
    const { calls } = renderApp({
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer('founderView', { ...emptyFounderView(), growthDraftsWaiting: 1 }),
        ...answer('growthDrafts', waiting),
        [`POST /v1/growth/drafts/${DRAFT_ID}/approve`]: refusal(409, 'overlap'),
      },
    });
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    expect(
      await within(panel).findByText(/Gift terms, copied by code from the last offer you approved/),
    ).toHaveTextContent('up to 45 minutes on a booking of £100 or more');
    await userEvent.click(within(panel).getByRole('button', { name: 'Approve' }));
    expect(await within(panel).findByRole('alert')).toHaveTextContent(
      'It overlaps another offer: only one offer can be on at a time.',
    );
    expect(calls.some((c) => c.path.endsWith('/approve'))).toBe(true);
  });

  it('approves in one press', async () => {
    const { calls } = setup();
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    await userEvent.click(await within(panel).findByRole('button', { name: 'Approve' }));
    expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/approve'))).toBe(true);
  });

  it('sends the gift it showed with Approve and with Change, and shows the new terms when the gift has changed', async () => {
    const shown = offerGiftRevision(waiting.waiting[0]!.gift!);
    const changed: GrowthDraftsView = {
      ...waiting,
      waiting: [{ ...waiting.waiting[0]!, gift: { ...waiting.waiting[0]!.gift!, minQuotePence: 15_000 } }],
    };
    let refused = false;
    const { calls } = renderApp({
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer('founderView', { ...emptyFounderView(), growthDraftsWaiting: 1 }),
        // The panel reads the terms again only once the API has refused the stale approval.
        get '/v1/growth/drafts'() {
          return refused ? changed : waiting;
        },
        get [`POST /v1/growth/drafts/${DRAFT_ID}/approve`]() {
          refused = true;
          return refusal(409, 'gift_changed');
        },
      } as never,
    });
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    expect(await within(panel).findByText(/booking of £100 or more/)).toBeInTheDocument();
    await userEvent.click(within(panel).getByRole('button', { name: 'Approve' }));
    expect(await within(panel).findByText(/booking of £150 or more/)).toBeInTheDocument();
    expect(within(panel).getByRole('alert')).toHaveTextContent('The gift terms changed since you read');
    expect(calls.find((c) => c.path.endsWith('/approve'))?.body).toEqual({ giftRevision: shown });
    await userEvent.click(within(panel).getByRole('button', { name: 'Change' }));
    await userEvent.click(within(panel).getByRole('button', { name: 'Save and approve' }));
    expect(calls.find((c) => c.path.endsWith('/change'))?.body).toMatchObject({
      giftRevision: offerGiftRevision(changed.waiting[0]!.gift!),
    });
  });

  it('shows all five copied terms before either approval', async () => {
    setup({
      ...waiting,
      waiting: [{ ...waiting.waiting[0]!, gift: { ...waiting.waiting[0]!.gift!, firstTimeOnly: true } }],
    });
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    const terms = await within(panel).findByText(/Gift terms, copied by code/);
    expect(terms).toHaveTextContent('for first-time customers only');
    expect(terms).toHaveTextContent('up to 45 minutes');
    expect(terms).toHaveTextContent('£100 or more');
    expect(terms).toHaveTextContent('in a category the quote does not already have');
    expect(terms).toHaveTextContent('paid 100% of the normal rate');
  });

  it('offers only Reject for an offer a server from before publishing sent with no gift', async () => {
    setup({ ...waiting, waiting: [{ ...waiting.waiting[0]!, gift: null }] });
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    await within(panel).findByText('Spring tidy-up');
    expect(within(panel).queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Change' })).toBeNull();
    expect(within(panel).getByRole('button', { name: 'Reject' })).toBeInTheDocument();
  });
});

const pageDraft: GrowthDraftsView = {
  ...waiting,
  waiting: [
    {
      ...waiting.waiting[0]!,
      kind: 'page',
      gift: null,
      fields: {
        pageKind: 'trade_suburb',
        trade: 'plumbing',
        city: 'Nottingham',
        suburb: 'Beeston',
        title: 'Plumbing repairs in Beeston',
        metaDescription: 'Taps and pipes mended in Beeston, with {insuredAmount} cover.',
        intro: 'We repair taps and pipes in Beeston homes.',
        benefits: ['Fixings chosen for your wall', 'A tidy finish', 'Covered by {guarantee}'],
        sections: [
          { heading: 'How a visit goes', body: 'We find the leak first.' },
          { heading: 'After the repair', body: 'We test and clear up.' },
        ],
        faq: [
          { q: 'Do you bring parts?', a: 'Yes, for common taps.' },
          { q: 'Can you do two taps?', a: 'Yes, in one visit.' },
          { q: 'Who does the work?', a: 'A vetted handyman.' },
        ],
      },
    },
  ],
};

describe('a page draft', () => {
  it('shows every word a customer would read, and lets the founder change all of it', async () => {
    const { calls } = setup(pageDraft);
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    expect(await within(panel).findByText(/Taps and pipes mended in Beeston/)).toBeInTheDocument();
    expect(within(panel).getByText('A tidy finish')).toBeInTheDocument();
    expect(within(panel).getByText('We test and clear up.', { exact: false })).toBeInTheDocument();
    expect(within(panel).getByText('Can you do two taps?')).toBeInTheDocument();
    expect(within(panel).getByText(/puts this page on the website within a minute/)).toBeInTheDocument();
    await userEvent.click(within(panel).getByRole('button', { name: 'Change' }));
    const answerBox = within(panel).getByLabelText('Answer 2');
    await userEvent.clear(answerBox);
    await userEvent.type(answerBox, 'Yes, both in one visit.');
    const benefits = within(panel).getByLabelText('Benefits, one to a line');
    await userEvent.clear(benefits);
    await userEvent.type(benefits, 'One{Enter}Two{Enter}Three');
    await userEvent.click(within(panel).getByRole('button', { name: 'Save and approve' }));
    const sent = calls.find((c) => c.path.endsWith('/change'))?.body as {
      draft: { fields: { faq: { a: string }[]; benefits: string[] } };
    };
    expect(sent.draft.fields.faq[1]!.a).toBe('Yes, both in one visit.');
    expect(sent.draft.fields.benefits).toEqual(['One', 'Two', 'Three']);
  });
});

// HAO-2138: the monthly campaign brief waits for yes, edit or no, and nothing goes live from the panel.
describe('a campaign brief', () => {
  const campaign: GrowthDraftsView = {
    ...waiting,
    waiting: [
      {
        ...waiting.waiting[0]!,
        kind: 'campaign',
        fields: {
          month: '2027-02',
          angles: [
            {
              source: 'paid_jobs_by_trade',
              trade: 'plumbing',
              headline: 'Taps fixed this week',
              lines: ['A vetted plumber comes to you.', 'Tell us what drips.'],
              photo: 'job-shelf.webp',
            },
            {
              source: 'diary_room',
              trade: 'painting',
              headline: 'Walls freshened up',
              lines: ['Rooms painted tidily.', 'Tell us which rooms.'],
              photo: 'job-kitchen.webp',
            },
            {
              source: 'live_offer',
              trade: null,
              headline: 'One small job on us',
              lines: ['Book a job over {minimum}.', 'Ends soon.'],
              photo: 'job-shelf.webp',
            },
          ],
        },
      },
    ],
  };

  it('shows each angle with its words, its figure’s source and its website photo, the offer’s minimum filled in', async () => {
    setup(campaign);
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    const third = await within(panel).findByRole('listitem', { name: 'Angle 3' });
    expect(within(third).getByText('One small job on us')).toBeInTheDocument();
    expect(within(third).getByText('Book a job over £100.')).toBeInTheDocument();
    const first = within(panel).getByRole('listitem', { name: 'Angle 1' });
    expect(first).toHaveTextContent(/plumbing/);
    expect(first).toHaveTextContent(/Photo from our website: a shelf put up/);
    expect(within(panel).getByText(/Nothing goes live/)).toBeInTheDocument();
  });

  it('sends the edited words of every angle with Change, then approve, and a reason with Reject', async () => {
    const { calls } = setup(campaign);
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    await within(panel).findByRole('listitem', { name: 'Angle 1' });
    await userEvent.click(within(panel).getByRole('button', { name: 'Change' }));
    const headline = within(panel).getByLabelText('Angle 2 headline');
    await userEvent.clear(headline);
    await userEvent.type(headline, 'Fresh walls');
    await userEvent.click(within(panel).getByRole('button', { name: 'Save and approve' }));
    const sent = calls.find((c) => c.path.endsWith('/change'))?.body as {
      draft: { kind: string; fields: { angles: { headline: string }[] } };
    };
    expect(sent.draft.kind).toBe('campaign');
    expect(sent.draft.fields.angles.map((a) => a.headline)).toEqual([
      'Taps fixed this week',
      'Fresh walls',
      'One small job on us',
    ]);
  });

  it('says once that Meta returned no UK ads, even with nothing waiting', async () => {
    renderApp({
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer('founderView', emptyFounderView()),
        ...answer('growthDrafts', {
          ...waiting,
          waiting: [],
          adScanMetaEmpty: { at: '2027-02-01T08:00:00.000Z' },
        }),
      },
    });
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    expect(await within(panel).findByRole('alert')).toHaveTextContent(
      /Meta.s ad library returned no UK ads.*Google.s Ads Transparency Center alone/,
    );
  });
});

describe('one verdict at a time', () => {
  it('takes Approve away while Change or Reject is open, and brings it back on Cancel', async () => {
    setup();
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    await userEvent.click(await within(panel).findByRole('button', { name: 'Change' }));
    expect(within(panel).queryByRole('button', { name: 'Approve' })).toBeNull();
    await userEvent.click(within(panel).getByRole('button', { name: 'Cancel' }));
    await userEvent.click(within(panel).getByRole('button', { name: 'Reject' }));
    expect(within(panel).queryByRole('button', { name: 'Approve' })).toBeNull();
    await userEvent.click(within(panel).getByRole('button', { name: 'Cancel' }));
    expect(within(panel).getByRole('button', { name: 'Approve' })).toBeInTheDocument();
  });
});

describe('the jobs behind a number and the count', () => {
  it('opens the job behind a number and shows that job’s own details', async () => {
    const { path } = renderApp({
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer('founderView', { ...emptyFounderView(), growthDraftsWaiting: 1 }),
        ...answer('growthDrafts', waiting),
        ...answer('jobSheet', sheet({ job: job(1, { title: 'Hang a door' }) }), { jobId: job(1).jobId }),
      },
    });
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    await userEvent.click(await within(panel).findByText(/Paid jobs from the autumn offer/));
    await userEvent.click(within(panel).getByRole('link', { name: 'Hang a door' }));
    expect(path()).toBe(jobHref(job(1).jobId));
    expect(await screen.findByText('Rake out the old grout')).toBeInTheDocument();
    expect(screen.queryByText(/not found/i)).toBeNull();
  });

  it('shows the lower count and an empty list once the founder approves', async () => {
    let answered = false;
    const answers = { ...answer('me', meAs('owner', 'Test Owner')) };
    // The API's list and count change once the verdict is in, as they do on the server.
    const live = (path: string, body: () => unknown) =>
      Object.defineProperty(answers, path, { enumerable: true, get: body });
    live(API_ROUTES.growthDrafts.path, () => (answered ? { ...waiting, waiting: [], jobs: [] } : waiting));
    live(API_ROUTES.founderView.path, () => ({
      ...emptyFounderView(),
      growthDraftsWaiting: answered ? 0 : 1,
    }));
    live(`POST ${API_ROUTES.growthDraftApprove.path.replace(':id', DRAFT_ID)}`, () => {
      answered = true;
      return { id: DRAFT_ID, state: 'approved' };
    });
    renderApp({ answers });
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    expect(await within(panel).findByLabelText('Drafts waiting')).toHaveTextContent('1 of 3 places in use');
    await userEvent.click(within(panel).getByRole('button', { name: 'Approve' }));
    expect(await within(panel).findByText('No page or offer is waiting for you.')).toBeInTheDocument();
    expect(within(panel).getByLabelText('Drafts waiting')).toHaveTextContent('0 of 3 places in use');
  });

  it('says plainly when a figure has no jobs behind it', async () => {
    setup({
      ...waiting,
      jobs: [],
      waiting: [
        {
          ...waiting.waiting[0]!,
          reason: {
            figures: [
              { source: 'search_console', label: 'Searches for a tap repair', value: 40, jobIds: [] },
            ],
          },
        },
      ],
    });
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    expect(await within(panel).findByText(/no jobs behind this figure/)).toBeInTheDocument();
  });
});

describe('previewing a page and taking a live page down', () => {
  const PAGE_ID = '7c0e5b52-3a3e-4d55-8f5d-6b0d2f9a1c33';
  const livePages: PageRecordsView = {
    live: [
      {
        id: PAGE_ID,
        path: '/nottingham/plumbing/beeston',
        title: 'Plumbing repairs in Beeston',
        state: 'published',
        publishedAt: '2026-12-08T10:00:00.000Z',
      },
    ],
  };

  it('gives the founder a preview link for a page draft', async () => {
    renderApp({
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer('founderView', { ...emptyFounderView(), growthDraftsWaiting: 1 }),
        ...answer('growthDrafts', pageDraft),
        ...answer(
          'growthDraftPreview',
          { url: 'https://site.example.invalid/_preview/abc', expiresAt: '2026-12-10T10:00:00.000Z' },
          { id: DRAFT_ID },
        ),
      },
    });
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    await userEvent.click(await within(panel).findByRole('button', { name: 'Preview on the website' }));
    expect(await within(panel).findByRole('link', { name: 'Open the preview' })).toHaveAttribute(
      'href',
      'https://site.example.invalid/_preview/abc',
    );
  });

  it('previews the words as typed, before they are saved', async () => {
    const { calls } = renderApp({
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer('founderView', { ...emptyFounderView(), growthDraftsWaiting: 1 }),
        ...answer('growthDrafts', pageDraft),
        ...answer(
          'growthDraftPreview',
          { url: 'https://site.example.invalid/_preview/edited', expiresAt: '2026-12-10T10:00:00.000Z' },
          { id: DRAFT_ID },
        ),
      },
    });
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    await userEvent.click(await within(panel).findByRole('button', { name: 'Change' }));
    // The page's own preview button is replaced by the editor's, which sends what is typed.
    expect(within(panel).queryByRole('button', { name: 'Preview on the website' })).toBeNull();
    const answerBox = within(panel).getByLabelText('Answer 2');
    await userEvent.clear(answerBox);
    await userEvent.type(answerBox, 'Typed but not saved.');
    await userEvent.click(within(panel).getByRole('button', { name: 'Preview these words' }));
    expect(await within(panel).findByRole('link', { name: 'Open the preview' })).toHaveAttribute(
      'href',
      'https://site.example.invalid/_preview/edited',
    );
    const sent = calls.find((c) => c.path.endsWith('/preview'))?.body as {
      draft: { fields: { faq: { a: string }[] } };
    };
    expect(sent.draft.fields.faq[1]!.a).toBe('Typed but not saved.');
    expect(calls.some((c) => c.path.endsWith('/change'))).toBe(false);
    // Typing again makes the link one of words no longer on screen, so it goes.
    await userEvent.type(answerBox, ' More.');
    expect(within(panel).queryByRole('link', { name: 'Open the preview' })).toBeNull();
  });

  it('keeps one preview request in flight while the founder keeps typing, and sends the newest words after it', async () => {
    let answerFirst!: () => void;
    const slow = new Promise<{ url: string; expiresAt: string }>((resolve) => {
      answerFirst = () =>
        resolve({
          url: 'https://site.example.invalid/_preview/edited',
          expiresAt: '2026-12-10T10:00:00.000Z',
        });
    });
    const route = API_ROUTES.growthDraftPreview;
    const { calls } = renderApp({
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer('founderView', { ...emptyFounderView(), growthDraftsWaiting: 1 }),
        ...answer('growthDrafts', pageDraft),
        [`${route.method ?? 'GET'} ${route.path.replace(':id', DRAFT_ID)}`]: slow,
      },
    });
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    await userEvent.click(await within(panel).findByRole('button', { name: 'Change' }));
    const answerBox = within(panel).getByLabelText('Answer 2');
    const previews = () => calls.filter((c) => c.path.endsWith('/preview'));
    await userEvent.clear(answerBox);
    await userEvent.type(answerBox, 'First words.');
    await userEvent.click(within(panel).getByRole('button', { name: 'Preview these words' }));
    // The editor stays usable, but a second preview waits for the first to answer.
    await userEvent.type(answerBox, ' More words.');
    await userEvent.click(within(panel).getByRole('button', { name: 'Preview these words' }));
    expect(previews()).toHaveLength(1);
    answerFirst();
    await within(panel).findByRole('link', { name: 'Open the preview' });
    await vi.waitFor(() => expect(previews()).toHaveLength(2));
    const last = previews()[1]!.body as { draft: { fields: { faq: { a: string }[] } } };
    expect(last.draft.fields.faq[1]!.a).toBe('First words. More words.');
  });

  it('shows no error for a preview request that failed after the founder cancelled it', async () => {
    let failFirst!: () => void;
    const slow = new Promise<{ url: string; expiresAt: string }>((_, reject) => {
      failFirst = () => reject(new Error('the preview could not be made'));
    });
    const route = API_ROUTES.growthDraftPreview;
    renderApp({
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer('founderView', { ...emptyFounderView(), growthDraftsWaiting: 1 }),
        ...answer('growthDrafts', pageDraft),
        [`${route.method ?? 'GET'} ${route.path.replace(':id', DRAFT_ID)}`]: slow,
      },
    });
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    await userEvent.click(await within(panel).findByRole('button', { name: 'Change' }));
    await userEvent.click(within(panel).getByRole('button', { name: 'Preview these words' }));
    await userEvent.click(within(panel).getByRole('button', { name: 'Cancel' }));
    await act(async () => {
      failFirst();
      await slow.catch(() => undefined);
    });
    expect(within(panel).queryByRole('alert')).toBeNull();
  });

  it('takes the preview link away when the editor is cancelled', async () => {
    renderApp({
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer('founderView', { ...emptyFounderView(), growthDraftsWaiting: 1 }),
        ...answer('growthDrafts', pageDraft),
        ...answer(
          'growthDraftPreview',
          { url: 'https://site.example.invalid/_preview/edited', expiresAt: '2026-12-10T10:00:00.000Z' },
          { id: DRAFT_ID },
        ),
      },
    });
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    await userEvent.click(await within(panel).findByRole('button', { name: 'Change' }));
    await userEvent.click(within(panel).getByRole('button', { name: 'Preview these words' }));
    expect(await within(panel).findByRole('link', { name: 'Open the preview' })).toBeInTheDocument();
    await userEvent.click(within(panel).getByRole('button', { name: 'Cancel' }));
    expect(within(panel).queryByRole('link', { name: 'Open the preview' })).toBeNull();
  });

  it('says why an approval waits while a page test runs', async () => {
    renderApp({
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer('founderView', { ...emptyFounderView(), growthDraftsWaiting: 1 }),
        ...answer('growthDrafts', pageDraft),
        [`POST ${API_ROUTES.growthDraftApprove.path.replace(':id', DRAFT_ID)}`]: refusal(
          409,
          'page_test_running',
        ),
      },
    });
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    await userEvent.click(await within(panel).findByRole('button', { name: 'Approve' }));
    expect(await within(panel).findByRole('alert')).toHaveTextContent(/page test is running/);
    expect(within(panel).getByRole('alert')).not.toHaveTextContent(/lock/);
  });

  it('names a missing page draft as a page draft, not an offer, on Approve and on Preview', async () => {
    renderApp({
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer('founderView', { ...emptyFounderView(), growthDraftsWaiting: 1 }),
        ...answer('growthDrafts', pageDraft),
        [`POST ${API_ROUTES.growthDraftApprove.path.replace(':id', DRAFT_ID)}`]: refusal(404, 'not_found'),
        [`POST ${API_ROUTES.growthDraftPreview.path.replace(':id', DRAFT_ID)}`]: refusal(404, 'not_found'),
      },
    });
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    await userEvent.click(await within(panel).findByRole('button', { name: 'Approve' }));
    expect(await within(panel).findByRole('alert')).toHaveTextContent('That page draft is no longer there');
    await userEvent.click(within(panel).getByRole('button', { name: 'Preview on the website' }));
    expect(await within(panel).findAllByText(/That page draft is no longer there/)).not.toHaveLength(0);
    expect(within(panel).queryByText(/offer is no longer there/)).toBeNull();
  });

  it('says so, with a way to try again, when the live pages cannot be loaded', async () => {
    const { calls } = renderApp({
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer('founderView', emptyFounderView()),
        [API_ROUTES.pageRecords.path]: refusal(500, 'failed'),
      },
    });
    const panel = await screen.findByRole('region', { name: 'Live pages' });
    expect(within(panel).getByRole('alert')).toHaveTextContent(/could not be loaded/);
    const before = calls.filter((c) => c.path === API_ROUTES.pageRecords.path).length;
    await userEvent.click(within(panel).getByRole('button', { name: 'Try again' }));
    await vi.waitFor(() =>
      expect(calls.filter((c) => c.path === API_ROUTES.pageRecords.path).length).toBeGreaterThan(before),
    );
  });

  it('lists the live pages and sends Unpublish for one', async () => {
    const { calls } = renderApp({
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer('founderView', emptyFounderView()),
        ...answer('pageRecords', livePages),
        ...answer('pageRecordUnpublish', { id: PAGE_ID, state: 'unpublished' }, { id: PAGE_ID }),
      },
    });
    const panel = await screen.findByRole('region', { name: 'Live pages' });
    expect(await within(panel).findByText('Plumbing repairs in Beeston')).toBeInTheDocument();
    await userEvent.click(within(panel).getByRole('button', { name: 'Unpublish' }));
    expect(calls.some((c) => c.method === 'POST' && c.path.endsWith(`/${PAGE_ID}/unpublish`))).toBe(true);
  });

  it('shows no Live pages section when nothing is live', async () => {
    renderApp({
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer('founderView', emptyFounderView()),
        ...answer('pageRecords', { live: [] }),
      },
    });
    await screen.findByRole('region', { name: 'Waiting for your yes' });
    expect(screen.queryByRole('region', { name: 'Live pages' })).toBeNull();
  });
});
