// @vitest-environment jsdom
/**
 * Intent (the founder, 4 Dec 2026): manual quoting is on the desk. A quote that cannot go, or whose
 * message cannot be delivered, says why and keeps Send. Ben opens the quote card from the
 * top bar or a job's card, sets each job's time, parts and price, checks what the customer
 * will read and sends it; a price too low for a profit does not go, and half-made work is kept on
 * that computer.
 */
import { API_ROUTES, type ApiResponse, type JobStage, type ManualQuoteJob } from '@handy-os/contracts';
import { act, screen, waitFor, within } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LIVE_REFRESH_MS } from '../api/hooks';
import { emptyDeskHome, job, meAs, minutesAgo, sheet, uuid } from '../test/fixtures';
import { answer, refusal, renderApp, type Answers, type Call } from '../test/harness';

const work = job(1, { title: 'Hang two shelves' });
const params = { jobId: work.jobId };
const conversationId = uuid(70);
const quotePath = `/desk/jobs/${work.jobId}/manual-quote`;

const shelves: ManualQuoteJob = {
  lineKey: 'shelves',
  title: 'Hang two shelves',
  category: 'shelving',
  minutes: 90,
  materials: [],
  steps: ['Fix both shelves level'],
  assumptions: [],
  notIncluded: [],
};

const startOf = (over: Partial<ApiResponse<'deskManualQuote'>> = {}) =>
  answer(
    'deskManualQuote',
    {
      jobId: work.jobId,
      available: true,
      customer: { name: 'Taylor Sample', area: 'Nottingham NG2' },
      quote: 'draft',
      unopened: false,
      versionId: uuid(51),
      jobs: [shelves],
      emergency: false,
      emergencyRate: null,
      tenant: null,
      handyFills: false,
      handyDrafts: false,
      ...over,
    },
    params,
  );

const priced = (over: Partial<ApiResponse<'deskManualQuotePreview'>> = {}) =>
  answer(
    'deskManualQuotePreview',
    {
      previewKey: 'a'.repeat(64),
      headline: 'Two shelves, hung level',
      totalPence: 12_000,
      depositPence: 3_600,
      jobs: [
        {
          lineKey: 'shelves',
          title: 'Hang two shelves',
          minutes: 90,
          amountPence: 12_000,
          handyAmountPence: 12_000,
          typed: false,
          tooLow: false,
          steps: ['Fix both shelves level'],
          materials: [],
        },
      ],
      longerVisitDiscountPence: null,
      dates: [{ tier: 'priority', label: 'Within 48 hours', totalPence: 13_500 }],
      message: 'Hi Taylor, your quote is ready: the link to this quote',
      landlord: null,
      held: null,
      canSend: true,
      replaces: { versionId: uuid(51), byHandy: true, sent: false },
      ...over,
    },
    params,
  );

const said = (id: number, body: string, minutes: number) => ({
  id: uuid(id),
  at: minutesAgo(minutes),
  direction: 'inbound' as const,
  body,
  writer: { kind: 'customer' as const, name: 'Taylor' },
});

const thread = (messages: ReturnType<typeof said>[]) => {
  const view = {
    conversationId,
    jobId: work.jobId,
    control: 'desk' as const,
    held: false,
    by: null,
    since: null,
    partyId: uuid(800),
    stop: null,
  };
  return {
    ...answer('deskJobThread', view, params),
    ...answer('deskThread', { ...view, messages }, { conversationId }),
  };
};

const listed = (
  n: number,
  name: string,
  over: { stage?: JobStage; partyId?: string; title?: string } = {},
) => ({
  ...job(n, { stage: over.stage ?? 'scoping', title: over.title ?? `Test job ${n}` }),
  customerName: name,
  customerPartyId: over.partyId ?? uuid(800 + n),
  leadName: null,
});

const desk = (more: Answers = {}): Answers => ({
  ...answer('me', meAs('operator', 'Test Operator')),
  ...answer('deskHome', emptyDeskHome()),
  ...answer('deskExceptions', { items: [] }),
  ...answer('settingProposals', { proposals: [] }),
  ...answer('deskJobs', { jobs: [listed(1, 'Taylor Sample')] }),
  ...answer('jobSheet', sheet({ job: work }), params),
  ...thread([said(1, 'Can you hang two shelves?', 60)]),
  ...startOf(),
  ...priced(),
  ...more,
});

const bodies = (calls: Call[], end: string) =>
  calls.filter((call) => call.method === 'POST' && call.path.endsWith(end)).map((call) => call.body);

const card = () => screen.findByRole('region', { name: 'Quote' });
const checkIt = async () => {
  const button = await screen.findByRole('button', { name: 'Check it' });
  await waitFor(() => expect(button).toBeEnabled());
  await userEvent.click(button);
};

beforeEach(() => localStorage.clear());

describe('where the quote card opens', () => {
  it('opens from New quote, found by phone number, asking which of two jobs', async () => {
    const taylor = { partyId: uuid(800) };
    const view = renderApp({
      at: '/desk',
      answers: desk(
        answer('deskJobs', {
          jobs: [
            { ...listed(1, 'Taylor Sample', taylor), customerPhone: '+447700900123' },
            {
              ...listed(2, 'Taylor Sample', { ...taylor, title: 'Fix a gate' }),
              customerPhone: '+447700900123',
            },
            { ...listed(3, 'Robin Example'), customerPhone: '+447700900456' },
            listed(4, 'Accepted Already', { stage: 'accepted' }),
          ],
        }),
      ),
    });
    await userEvent.click(await screen.findByRole('link', { name: 'New quote' }));
    const who = await screen.findByRole('region', { name: 'Who is it for?' });
    expect(await within(who).findByText('Robin Example')).toBeInTheDocument();
    // An accepted job is not one to quote: its customer can only be started on a new one.
    expect(within(who).getByRole('button', { name: /Accepted Already.*Has a job under way/ })).toBeVisible();
    expect(within(who).queryByRole('button', { name: /Test job 4/ })).not.toBeInTheDocument();
    await userEvent.type(
      within(who).getByRole('searchbox', { name: 'Name or phone number' }),
      '07700 900123',
    );
    expect(within(who).queryByText('Robin Example')).not.toBeInTheDocument();
    await userEvent.click(within(who).getByRole('button', { name: /Taylor Sample/ }));
    await userEvent.click(within(who).getByRole('button', { name: /Test job 1/ }));
    expect(await card()).toBeInTheDocument();
    expect(view.path()).toBe(quotePath);
  });

  // Ruling 290: a desk job link opens the job's card on Today, and its quote is one press from there.
  it('is behind the job card a desk job link opens', async () => {
    const view = renderApp({ at: `/desk/jobs/${work.jobId}`, answers: desk() });
    const note = await screen.findByRole('region', { name: 'Job' });
    await userEvent.click(await within(note).findByRole('link', { name: 'Change quote' }));
    expect(await card()).toBeInTheDocument();
    expect(view.path()).toBe(quotePath);
  });

  it('is not there for a handyman', async () => {
    renderApp({ at: quotePath, answers: desk(answer('me', meAs('contractor'))) });
    expect(await screen.findByText('There is nothing at this address')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'New quote' })).not.toBeInTheDocument();
  });

  it('says an accepted quote cannot be changed here', async () => {
    renderApp({ at: quotePath, answers: desk(startOf({ available: false })) });
    expect(await screen.findByText(/cannot be changed here/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Check it' })).not.toBeInTheDocument();
  });
});

/**
 * Intent (the approved desk quoting plan, "A quote for someone new"): Ben quotes someone who has not
 * been in touch, or starts a new job for a past customer. It asks name, phone and postcode, a known
 * number opens that customer, and an address outside the service area says so before he builds
 * anything.
 */
describe('a quote for someone new or a past customer', () => {
  const martin = {
    ...listed(5, 'Martin Example', { stage: 'done', partyId: uuid(805) }),
    createdAt: '2026-08-14T09:00:00.000Z',
  };
  const justStarted = (openedFor: 'new' | 'past'): Answers => ({
    ...startOf({
      customer: { name: 'Wren Example', area: 'NG5' },
      quote: 'none',
      versionId: null,
      jobs: [],
      openedFor,
    }),
    // The route refuses a job nothing has been said about.
    [API_ROUTES.deskJobThread.path.replace(':jobId', work.jobId)]: refusal(404, 'not_found'),
  });
  const starts = (result: ApiResponse<'deskStartQuote'>) => answer('deskStartQuote', result);
  const whoFor = async (more: Answers) => {
    const view = renderApp({ at: '/desk/new-quote', answers: desk(more) });
    const who = await screen.findByRole('region', { name: 'Who is it for?' });
    await within(who).findByRole('list', { name: 'Customers' });
    await waitFor(() => expect(within(who).queryByText('Loading your customers')).not.toBeInTheDocument());
    return { view, who };
  };
  const field = (name: string) => screen.getByRole('textbox', { name });
  const fillIn = async (who: HTMLElement) => {
    await userEvent.click(within(who).getByRole('button', { name: 'Add someone new' }));
    await userEvent.type(field('Name'), 'Wren Example');
    await userEvent.type(field('Phone'), '07700 900123');
    await userEvent.type(field('Postcode'), 'ng5 1aa');
    await userEvent.click(within(who).getByRole('button', { name: 'Start the quote' }));
  };
  const sentTo = (calls: Call[]) => bodies(calls, '/desk/quotes');

  it('adds someone new from what Ben searched for, by keyboard, and opens their quote ready for a line', async () => {
    const { view, who } = await whoFor({
      ...starts({ outcome: 'started', jobId: work.jobId }),
      ...justStarted('new'),
    });
    await userEvent.keyboard('Wren Example');
    await userEvent.tab();
    expect(within(who).getByRole('button', { name: 'Add Wren Example' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(field('Name')).toHaveValue('Wren Example');
    expect(field('Phone')).toHaveFocus();
    expect(field('Phone')).toHaveAttribute('inputmode', 'tel');
    expect(within(who).getByRole('button', { name: 'Start the quote' })).toBeDisabled();
    await userEvent.keyboard('07700 900123');
    await userEvent.tab();
    await userEvent.keyboard('NG5 1AA{Enter}');
    const quote = await card();
    const add = await within(quote).findByRole('textbox', { name: 'Add a job in your own words' });
    await waitFor(() => expect(add).toHaveFocus());
    expect(within(quote).getByText('Wren Example · NG5')).toBeInTheDocument();
    expect(
      await screen.findByText(
        'No messages yet. The quote goes by WhatsApp, or by text if they are not on it.',
      ),
    ).toBeInTheDocument();
    expect(view.path()).toBe(quotePath);
    expect(sentTo(view.calls)).toEqual([
      { who: 'new', name: 'Wren Example', phone: '07700 900123', postcode: 'NG5 1AA' },
    ]);
  });

  it('takes a searched number as the phone number, and Back returns to the search', async () => {
    const { who } = await whoFor({});
    const search = () => within(who).getByRole('searchbox', { name: 'Name or phone number' });
    await userEvent.type(search(), '07700 900999');
    await userEvent.click(within(who).getByRole('button', { name: 'Add someone new' }));
    expect(field('Phone')).toHaveValue('07700 900999');
    expect(field('Name')).toHaveValue('');
    expect(field('Name')).toHaveFocus();
    await userEvent.click(within(who).getByRole('button', { name: 'Back' }));
    expect(search()).toHaveValue('07700 900999');
    expect(search()).toHaveFocus();
  });

  it('says an address is outside the service area and starts nothing', async () => {
    const { view, who } = await whoFor(starts({ outcome: 'outside_area', district: 'EH1' }));
    await fillIn(who);
    expect(await within(who).findByRole('alert')).toHaveTextContent(
      'EH1 is outside your service area, so no quote was started.',
    );
    expect(field('Name')).toHaveValue('Wren Example');
    expect(view.path()).toBe('/desk/new-quote');
    await userEvent.type(field('Postcode'), ' ');
    expect(within(who).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('asks which job where the number already has several to quote', async () => {
    const { view, who } = await whoFor({
      ...starts({
        outcome: 'open_jobs',
        name: 'Taylor Sample',
        jobs: [
          { jobId: work.jobId, title: 'Hang two shelves', stage: 'quoted' },
          { jobId: uuid(2), title: 'Fix a gate', stage: 'scoping' },
        ],
      }),
    });
    await fillIn(who);
    expect(await within(who).findByRole('status')).toHaveTextContent(
      'Taylor Sample already has this number. Which job is it?',
    );
    await userEvent.click(within(who).getByRole('button', { name: /Hang two shelves/ }));
    expect(view.path()).toBe(quotePath);
  });

  it('starts a new job for a past customer at one press', async () => {
    const { view, who } = await whoFor({
      ...answer('deskJobs', { jobs: [martin] }),
      ...starts({ outcome: 'started', jobId: work.jobId }),
      ...justStarted('past'),
    });
    await userEvent.click(within(who).getByRole('button', { name: /Martin Example.*Last job in August/ }));
    expect(await screen.findByText('No messages since the last job.')).toBeInTheDocument();
    expect(view.path()).toBe(quotePath);
    expect(sentTo(view.calls)).toEqual([{ who: 'past', partyId: uuid(805) }]);
  });

  it('asks a past customer’s new postcode where none is on record', async () => {
    const [ask] = Object.entries(starts({ outcome: 'refused', reason: 'postcode_needed' }));
    const [done] = Object.values(starts({ outcome: 'started', jobId: work.jobId }));
    let presses = 0;
    const { view, who } = await whoFor({
      ...answer('deskJobs', { jobs: [martin] }),
      ...justStarted('past'),
      // Awaited by the fake API at each call: the first press is refused, the second starts.
      [ask![0]]: {
        then: (resolve: (body: unknown) => void) => resolve(presses++ ? done : ask![1]),
      },
    });
    await userEvent.click(within(who).getByRole('button', { name: /Martin Example/ }));
    expect(await within(who).findByRole('alert')).toHaveTextContent('There is no postcode on record');
    const postcode = field('Postcode of the new job');
    expect(postcode).toHaveFocus();
    await userEvent.keyboard('NG5 1AA{Enter}');
    expect(await card()).toBeInTheDocument();
    await waitFor(() => expect(view.path()).toBe(quotePath));
    expect(sentTo(view.calls)).toEqual([
      { who: 'past', partyId: uuid(805) },
      { who: 'past', partyId: uuid(805), postcode: 'NG5 1AA' },
    ]);
  });
});

describe('making a quote', () => {
  it('adds a job in Ben’s words as an hour of general fixing with no parts', async () => {
    const view = renderApp({
      at: quotePath,
      answers: desk(startOf({ quote: 'none', versionId: null, jobs: [] })),
    });
    expect(await screen.findByText('Add each job below.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check it' })).toBeDisabled();
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Add a job in your own words' }),
      'Rehang a door{Enter}',
    );
    await waitFor(() => expect(bodies(view.calls, '/preview')).toHaveLength(1));
    expect(bodies(view.calls, '/preview')[0]).toEqual({
      jobs: [
        {
          lineKey: expect.any(String),
          title: 'Rehang a door',
          category: 'general_fixing',
          minutes: 60,
          materials: [],
          steps: [],
          assumptions: [],
          notIncluded: [],
        },
      ],
    });
  });

  it('sends only after the check, with the price that was checked', async () => {
    const view = renderApp({
      at: quotePath,
      answers: desk(
        answer(
          'deskManualQuoteSend',
          {
            versionId: uuid(52),
            created: true,
            held: null,
            delivery: 'sent',
            link: 'https://quotes.invalid/q/abc',
          },
          params,
        ),
      ),
    });
    await card();
    expect(screen.queryByRole('button', { name: 'Send to Taylor' })).not.toBeInTheDocument();
    await checkIt();
    expect(await screen.findByText('Goes when you press Send to Taylor')).toBeInTheDocument();
    expect(screen.getByText('Within 48 hours')).toBeInTheDocument();
    expect(bodies(view.calls, '/send')).toHaveLength(0);
    const send = screen.getByRole('button', { name: 'Send to Taylor' });
    await waitFor(() => expect(send).toBeEnabled());
    await userEvent.click(send);
    expect(await screen.findByText('Sent to Taylor')).toBeInTheDocument();
    expect(bodies(view.calls, '/send')).toEqual([{ jobs: [shelves], previewKey: 'a'.repeat(64) }]);
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(view.path()).toBe('/desk'));
    expect(screen.queryByRole('region', { name: 'Quote' })).not.toBeInTheDocument();
  });

  it('saves a change to a quote the customer has not opened without sending it again', async () => {
    // Intent: the founder, 7 Dec 2026: Ben could not save an edit to an unopened quote, only resend it.
    const view = renderApp({
      at: quotePath,
      answers: desk({
        ...startOf({ quote: 'sent', unopened: true }),
        ...answer(
          'deskManualQuoteSend',
          { versionId: uuid(52), created: true, saved: true, held: null, delivery: null, link: null },
          params,
        ),
      }),
    });
    await card();
    await checkIt();
    const save = await screen.findByRole('button', { name: 'Save without resending' });
    await waitFor(() => expect(save).toBeEnabled());
    await userEvent.click(save);
    expect(await screen.findByText(/Saved\. Taylor.s link shows the new price/)).toBeInTheDocument();
    expect(bodies(view.calls, '/send')).toEqual([
      { jobs: [shelves], previewKey: 'a'.repeat(64), save: true },
    ]);
  });

  it('offers no save once the customer has opened the quote', async () => {
    renderApp({ at: quotePath, answers: desk(startOf({ quote: 'sent', unopened: false })) });
    await card();
    await checkIt();
    await screen.findByRole('button', { name: 'Send to Taylor' });
    expect(screen.queryByRole('button', { name: 'Save without resending' })).not.toBeInTheDocument();
  });

  it('shows the least a price can be, and holds Check it while one is under it', async () => {
    const jobs = [
      {
        lineKey: 'shelves',
        title: 'Hang two shelves',
        minutes: 90,
        amountPence: 2_000,
        handyAmountPence: 12_000,
        typed: true,
        tooLow: true,
        leastPence: 8_700,
        steps: [],
        materials: [],
      },
    ];
    renderApp({
      at: quotePath,
      answers: desk({
        ...startOf({ jobs: [{ ...shelves, typedPricePence: 2_000 }] }),
        ...priced({ canSend: false, jobs }),
      }),
    });
    expect(await screen.findByText(/Too low to make a profit\. The least is £87/)).toBeInTheDocument();
    expect(screen.getByText('One price is too low')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check it' })).toBeDisabled();
  });

  it('asks the server with the typed price, and drops it on going back to Handy’s', async () => {
    const jobs = [
      {
        lineKey: 'shelves',
        title: 'Hang two shelves',
        minutes: 90,
        amountPence: 15_050,
        handyAmountPence: 12_000,
        typed: true,
        tooLow: false,
        steps: [],
        materials: [],
      },
    ];
    const view = renderApp({ at: quotePath, answers: desk(priced({ jobs })) });
    const price = await screen.findByRole('textbox', { name: 'Price of Hang two shelves, in pounds' });
    await userEvent.clear(price);
    await userEvent.type(price, '150.50');
    await waitFor(() =>
      expect(bodies(view.calls, '/preview').at(-1)).toEqual({
        jobs: [{ ...shelves, typedPricePence: 15_050 }],
      }),
    );
    await userEvent.click(await screen.findByRole('button', { name: /^Use £120/ }));
    await waitFor(() => expect(bodies(view.calls, '/preview').at(-1)).toEqual({ jobs: [shelves] }));
  });

  it('puts a removed job back with Undo', async () => {
    renderApp({ at: quotePath, answers: desk() });
    await userEvent.click(await screen.findByRole('button', { name: 'Details of Hang two shelves' }));
    await userEvent.click(screen.getByRole('button', { name: 'Remove job' }));
    expect(screen.queryByRole('listitem', { name: 'Hang two shelves' })).not.toBeInTheDocument();
    expect(screen.getByText('Nothing added yet')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByRole('listitem', { name: 'Hang two shelves' })).toBeInTheDocument();
  });

  it('lets Ben file a pruning line under the hedges and shrubs skill, and takes it off again', async () => {
    const pruning: ManualQuoteJob = {
      lineKey: 'pruning',
      title: 'Reduce the crown of the beech tree',
      category: 'garden_maintenance',
      minutes: 240,
      materials: [],
      steps: [],
      assumptions: [],
      notIncluded: [],
    };
    const view = renderApp({
      at: quotePath,
      answers: desk(startOf({ jobs: [pruning] })),
    });
    await userEvent.click(
      await screen.findByRole('button', { name: 'Details of Reduce the crown of the beech tree' }),
    );
    await userEvent.click(screen.getByRole('checkbox', { name: 'Hedges and shrubs' }));
    await waitFor(() =>
      expect(bodies(view.calls, '/preview').at(-1)).toEqual({
        jobs: [{ ...pruning, subcategories: ['hedges_shrubs'] }],
      }),
    );
    await userEvent.click(screen.getByRole('checkbox', { name: 'Hedges and shrubs' }));
    await waitFor(() =>
      expect(bodies(view.calls, '/preview').at(-1)).toEqual({ jobs: [{ ...pruning, subcategories: [] }] }),
    );
  });

  it('keeps half-made work on this computer after the card is closed', async () => {
    const view = renderApp({ at: quotePath, answers: desk() });
    await userEvent.click(await screen.findByRole('button', { name: 'More time for Hang two shelves' }));
    await userEvent.click(screen.getByRole('button', { name: 'Close quote' }));
    view.unmount();
    renderApp({ at: quotePath, answers: desk() });
    const time = await screen.findByRole('group', { name: 'Time for Hang two shelves' });
    expect(within(time).getByText('1h 45m')).toBeInTheDocument();
  });

  it('prices as an emergency only where the business has set a rate', async () => {
    const view = renderApp({
      at: quotePath,
      answers: desk(
        startOf({ emergencyRate: { version: 1, hourlyPence: 9_000, minimumChargePence: 9_000 } }),
      ),
    });
    await userEvent.click(await screen.findByRole('checkbox', { name: /Price as an emergency/ }));
    await waitFor(() =>
      expect(bodies(view.calls, '/preview').at(-1)).toEqual({ jobs: [shelves], emergency: true }),
    );
  });

  it('offers no emergency price where no rate is set', async () => {
    renderApp({ at: quotePath, answers: desk() });
    await screen.findByRole('listitem', { name: 'Hang two shelves' });
    expect(screen.queryByRole('checkbox', { name: /Price as an emergency/ })).not.toBeInTheDocument();
  });
});

describe('checking a quote', () => {
  it('shows what the customer wrote while Ben was working, before he sends', async () => {
    const answers = desk();
    renderApp({ at: quotePath, answers });
    // The work begins once the thread has been read.
    expect(await screen.findByText('Can you hang two shelves?')).toBeInTheDocument();
    Object.assign(answers, thread([said(1, 'Can you hang two shelves?', 60), said(2, 'Make that three', 0)]));
    await checkIt();
    expect(await screen.findByText('Taylor wrote while you were working')).toBeInTheDocument();
  });

  // The server refuses a price read before the customer's latest message, so the card reads it again.
  it('reads the price again when its refresh brings a new message, and sends that one', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const answers = desk();
      const view = renderApp({ at: quotePath, answers });
      expect(await screen.findByText('Can you hang two shelves?')).toBeInTheDocument();
      await checkIt();
      Object.assign(
        answers,
        thread([said(1, 'Can you hang two shelves?', 60), said(2, 'Make that three', 0)]),
        priced({ previewKey: 'b'.repeat(64) }),
      );
      await act(() => vi.advanceTimersByTimeAsync(LIVE_REFRESH_MS));
      expect(await screen.findByText('Taylor wrote while you were working')).toBeInTheDocument();
      const send = screen.getByRole('button', { name: 'Send to Taylor' });
      await waitFor(() => expect(send).toBeEnabled());
      await userEvent.click(send);
      await waitFor(() =>
        expect(bodies(view.calls, '/send')).toEqual([{ jobs: [shelves], previewKey: 'b'.repeat(64) }]),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not send while the customer’s new message is still being read', async () => {
    renderApp({ at: quotePath, answers: desk(priced({ held: 'message_waiting', canSend: false })) });
    await checkIt();
    expect(await screen.findByText(/still reading a new message from Taylor/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send to Taylor' })).toBeDisabled();
  });

  it.each([
    ['change_held', /A change Taylor asked for waits for your decision. Settle its card on your queue first/],
    ['which_job', /does not say which job it is about. Put it on its job from your queue first/],
    ['no_address', /There is no phone number or email address for Taylor/],
  ] as const)('says why a quote held as %s cannot be sent', async (held, words) => {
    renderApp({ at: quotePath, answers: desk(priced({ held, canSend: false })) });
    await checkIt();
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(screen.queryByText(/do not cover what the job costs/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send to Taylor' })).toBeDisabled();
  });

  it.each([
    [
      'undeliverable',
      undefined,
      'Not delivered',
      /could not be delivered. Check how to reach them, then press Send to Taylor again/,
    ],
    [
      'undeliverable',
      'opted_out',
      'Not delivered',
      /could not be sent: Taylor asked not to be contacted. Press Send to Taylor again/,
    ],
    ['retrying', undefined, 'Not delivered yet', /has not gone yet. It is tried again by itself/],
  ] as const)(
    'does not call a quote sent when its message is %s (%s), and keeps Send',
    async (delivery, refusal, said, why) => {
      const view = renderApp({
        at: quotePath,
        answers: desk(
          answer(
            'deskManualQuoteSend',
            {
              versionId: uuid(52),
              created: true,
              held: null,
              delivery,
              ...(refusal ? { refusal } : {}),
              link: 'https://quotes.invalid/q/abc',
            },
            params,
          ),
        ),
      });
      await checkIt();
      const send = await screen.findByRole('button', { name: 'Send to Taylor' });
      await waitFor(() => expect(send).toBeEnabled());
      await userEvent.click(send);
      expect(await screen.findByText(said)).toBeInTheDocument();
      expect(screen.getByText(why)).toBeInTheDocument();
      expect(screen.queryByText('Sent to Taylor')).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Send to Taylor' }));
      await waitFor(() => expect(bodies(view.calls, '/send')).toHaveLength(2));
      expect(bodies(view.calls, '/send')[1]).toEqual(bodies(view.calls, '/send')[0]);
    },
  );

  // Intent: the landlord plan's "only that home's landlord gets the price"; the conversation beside
  // the card is the tenant's, so the landlord's message is not drawn in it.
  it('sends a tenant’s repair to the landlord, and says it waits for the tenant’s days', async () => {
    const view = renderApp({
      at: quotePath,
      answers: desk({
        ...startOf({ customer: { name: 'Robin Sample', area: 'Nottingham NG2' }, tenant: 'Taylor Sample' }),
        ...priced({
          landlord: 'Robin Sample',
          held: 'tenant_days',
          message: 'Hi Robin, your tenant has reported a repair: the link to this quote',
        }),
        ...answer(
          'deskManualQuoteSend',
          { versionId: uuid(52), created: true, held: 'tenant_days', delivery: null, link: null },
          params,
        ),
      }),
    });
    await checkIt();
    const message = await screen.findByRole('group', { name: 'Message to Robin' });
    expect(message).toHaveTextContent('Hi Robin, your tenant has reported a repair');
    expect(screen.getAllByText(/Hi Robin, your tenant/)).toHaveLength(1);
    expect(screen.getByText(/waits until the tenant has said which days they are in/)).toBeInTheDocument();
    const send = screen.getByRole('button', { name: 'Send to Robin' });
    await waitFor(() => expect(send).toBeEnabled());
    await userEvent.click(send);
    expect(await screen.findByText('Saved, not sent')).toBeInTheDocument();
    expect(screen.getByText(/goes to Robin by itself once the tenant has said/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send to Robin' })).not.toBeInTheDocument();
    expect(bodies(view.calls, '/send')).toHaveLength(1);
  });

  it('says a quote nobody fits is saved and waiting, not sent', async () => {
    renderApp({
      at: quotePath,
      answers: desk({
        ...priced({ held: 'nobody_to_offer' }),
        ...answer(
          'deskManualQuoteSend',
          { versionId: uuid(52), created: true, held: 'nobody_to_offer', delivery: null, link: null },
          params,
        ),
      }),
    });
    await checkIt();
    const send = await screen.findByRole('button', { name: 'Send to Taylor' });
    await waitFor(() => expect(send).toBeEnabled());
    await userEvent.click(send);
    expect(await screen.findByText('Saved, not sent')).toBeInTheDocument();
    // The approved plan for quotes to send themselves (December 2026): the quote goes once a handyman
    // fits, and nothing is put on a queue.
    expect(
      screen.getByText('No handyman fits this job yet, so the quote waits and goes by itself once one fits.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy link' })).not.toBeInTheDocument();
  });

  // Intent: the approved plan's "If it cannot be delivered, the card says why and keeps Send".
  it('says a new message stops a saved quote going, and keeps Send', async () => {
    const view = renderApp({
      at: quotePath,
      answers: desk(
        answer(
          'deskManualQuoteSend',
          { versionId: uuid(52), created: false, held: 'message_waiting', delivery: null, link: null },
          params,
        ),
      ),
    });
    await checkIt();
    const send = await screen.findByRole('button', { name: 'Send to Taylor' });
    await waitFor(() => expect(send).toBeEnabled());
    await userEvent.click(send);
    expect(await screen.findByText('Saved, not sent')).toBeInTheDocument();
    expect(screen.getByText(/still reading a new message from Taylor/)).toBeInTheDocument();
    expect(screen.queryByText(/tried again by itself|No handyman fits/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Send to Taylor' }));
    await waitFor(() => expect(bodies(view.calls, '/send')).toHaveLength(2));
  });
});

describe('a job’s card', () => {
  // A job at scoping can hold a draft, so the words come from whether the job holds a quote.
  it.each([
    ['scoping', { quote: 'none', versionId: null, jobs: [] }, 'Make a quote'],
    ['scoping', { quote: 'draft' }, 'Change quote'],
    ['quoted', { quote: 'sent' }, 'Change quote'],
    ['quoted', { quote: 'sent', available: false }, null],
    ['accepted', { quote: 'sent' }, null],
  ] as const)('offers a job at %s holding %o: %s', async (stage, held, words) => {
    const home = emptyDeskHome();
    home.flow = home.flow.map((segment) =>
      segment.stage === 'chatting'
        ? {
            ...segment,
            count: 1,
            jobs: [
              {
                jobId: work.jobId,
                title: work.title,
                district: 'NG2',
                holder: null,
                turn: 'customer',
                stuck: false,
              },
            ],
          }
        : segment,
    );
    const mounted = vi.spyOn(QueryClient.prototype, 'mount');
    renderApp({
      at: '/desk',
      answers: desk({
        ...answer('deskHome', home),
        ...answer('jobSheet', sheet({ job: { ...work, stage } }), params),
        ...startOf({ ...held, jobs: 'jobs' in held ? [] : [shelves] }),
      }),
    });
    const queries = mounted.mock.contexts.at(-1) as QueryClient;
    mounted.mockRestore();
    const waiting = await screen.findByRole('list', { name: 'Waiting on a customer' });
    await userEvent.click(within(waiting).getByRole('button', { name: /Hang two shelves/ }));
    const note = await screen.findByRole('region', { name: 'Job' });
    // A quoted job's card shows what went and its follow-ups in place of the scoped job.
    await within(note).findByText(stage === 'quoted' ? 'Follow-ups' : 'The job');
    if (!words) {
      const asked = () => queries.getQueryState(['deskManualQuote', { jobId: work.jobId }]);
      // No link is also what the card shows before the quote's own reading arrives, and its arrival
      // changes nothing on screen, so the app's query cache is where it shows. An accepted job's card
      // has its sheet by now and must not ask at all.
      if (stage === 'accepted') expect(asked()).toMatchObject({ status: 'pending', fetchStatus: 'idle' });
      else await waitFor(() => expect(asked()?.status).toBe('success'));
      expect(within(note).queryByRole('link', { name: /quote/i })).not.toBeInTheDocument();
      return;
    }
    await userEvent.click(await within(note).findByRole('link', { name: words }));
    expect(await card()).toBeInTheDocument();
  });
});

// Intent: the approved manual quote plan's second change. An empty quote offers Handy's draft beside
// typing it yourself; Handy fills in a job Ben types; a failure loses nothing he typed, and words he
// edited are never overwritten.
describe('asking Handy', () => {
  const fillPath = `/v1/desk/jobs/${work.jobId}/manual-quote/fill`;
  const draftPath = `/v1/desk/jobs/${work.jobId}/manual-quote/draft`;
  const empty = (more: Answers = {}) =>
    desk({
      ...startOf({ quote: 'none', versionId: null, jobs: [], handyFills: true, handyDrafts: true }),
      ...more,
    });
  /** An answer the test gives when it chooses to, as a model takes its time. */
  const later = (path: string) => {
    let give!: (body: unknown) => void;
    const held = new Promise<unknown>((resolve) => (give = resolve));
    return { answers: { [`POST ${path}`]: held }, give };
  };
  const tap: ManualQuoteJob = {
    lineKey: 'handy-tap',
    title: 'Replace the kitchen mixer tap',
    category: 'plumbing_minor',
    minutes: 75,
    materials: [{ name: 'Mixer tap', quantity: 1, unitCostPence: 4_500 }],
    steps: ['Isolate the water', 'Fit and test the tap'],
    assumptions: ['The isolation valves work'],
    notIncluded: [],
  };
  const gutter: ManualQuoteJob = {
    ...tap,
    lineKey: 'handy-gutter',
    title: 'Clear the front gutter',
    category: 'guttering',
    minutes: 45,
    materials: [],
    steps: [],
    assumptions: [],
  };
  const drafted = (jobs: ManualQuoteJob[], over: Partial<ApiResponse<'deskManualQuoteDraft'>> = {}) => ({
    jobs,
    partNames: {},
    words: {
      headline: 'Tap and gutter sorted',
      jobTopLine: 'New tap and a clear gutter',
      summary: 'Two jobs.',
    },
    notes: [],
    ...over,
  });
  const addField = () => screen.findByRole('textbox', { name: 'Add a job in your own words' });
  const row = (name: string) => screen.findByRole('listitem', { name });

  it('offers Handy’s draft beside typing it yourself, and shows the jobs once Handy has them', async () => {
    const model = later(draftPath);
    const view = renderApp({ at: quotePath, answers: empty(model.answers) });
    const handy = await screen.findByRole('button', { name: /Handy drafts it/ });
    expect(handy).toHaveTextContent('From Taylor’s messages and photos');
    await userEvent.click(screen.getByRole('button', { name: /Type it yourself/ }));
    expect(await addField()).toHaveFocus();
    await userEvent.click(handy);
    expect(await screen.findByText('Handy is drafting it')).toBeInTheDocument();
    expect(screen.getByText('Reading the messages and photos')).toBeInTheDocument();
    model.give(drafted([tap, gutter]));
    expect(await row('Replace the kitchen mixer tap')).toBeInTheDocument();
    expect(screen.queryByText('Handy is drafting it')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Type it yourself/ })).not.toBeInTheDocument();
    await checkIt();
    expect(bodies(view.calls, '/draft')).toEqual([{}]);
    expect(bodies(view.calls, '/send')).toHaveLength(0);
    expect(bodies(view.calls, '/preview').at(-1)).toEqual({
      words: drafted([]).words,
      jobs: [tap, gutter],
    });
  });

  it('puts the drafted jobs above one Ben typed while Handy was drafting', async () => {
    const draft = later(draftPath);
    renderApp({
      at: quotePath,
      answers: empty({ ...draft.answers, [`POST ${fillPath}`]: refusal(502, 'no_draft') }),
    });
    await userEvent.click(await screen.findByRole('button', { name: /Handy drafts it/ }));
    await userEvent.type(await addField(), 'Oil the gate{Enter}');
    draft.give(drafted([tap]));
    await row('Replace the kitchen mixer tap');
    expect(
      within(screen.getByRole('list', { name: 'Jobs' }))
        .getAllByRole('listitem')
        .map((item) => item.getAttribute('aria-label')),
    ).toEqual(['Replace the kitchen mixer tap', 'Oil the gate']);
  });

  it('says Handy could not draft, and asks again only on Try again', async () => {
    const answers = empty({ [`POST ${draftPath}`]: refusal(502, 'no_draft', 'Handy could not answer.') });
    const view = renderApp({ at: quotePath, answers });
    await userEvent.click(await screen.findByRole('button', { name: /Handy drafts it/ }));
    expect(await screen.findByText(/Handy could not draft this. Add each job below/)).toBeInTheDocument();
    expect(bodies(view.calls, '/draft')).toHaveLength(1);
    answers[`POST ${draftPath}`] = drafted([tap]);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await row('Replace the kitchen mixer tap')).toBeInTheDocument();
    expect(bodies(view.calls, '/draft')).toHaveLength(2);
  });

  it('offers neither choice where there is nothing to read', async () => {
    renderApp({
      at: quotePath,
      answers: desk(startOf({ quote: 'none', versionId: null, jobs: [], handyFills: true })),
    });
    expect(await screen.findByText('Add each job below.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Handy drafts it/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Type it yourself/ })).not.toBeInTheDocument();
  });

  it('makes one job for each piece of a pasted message, keeping what Ben changed meanwhile', async () => {
    const model = later(fillPath);
    const view = renderApp({ at: quotePath, answers: empty(model.answers) });
    await userEvent.click(await addField());
    await userEvent.paste('the tap is dripping\nand the front gutter is full of leaves');
    await userEvent.keyboard('{Enter}');
    const typed = await row('the tap is dripping');
    expect(within(typed).getByText('Handy is filling this in.')).toBeInTheDocument();
    expect(typed).toHaveTextContent('and the front gutter is full of leaves');
    expect(screen.getByText('Handy is filling in a job')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check it' })).toBeDisabled();
    await userEvent.click(within(typed).getByRole('button', { name: 'More time for the tap is dripping' }));
    model.give(drafted([{ ...tap, minutes: 105 }, gutter]));
    const filled = await row('Replace the kitchen mixer tap');
    // His time stands; Handy's title and part arrive.
    expect(within(filled).getByText('1h 15m')).toBeInTheDocument();
    expect(filled).toHaveTextContent('1 × Mixer tap');
    expect(await row('Clear the front gutter')).toBeInTheDocument();
    expect(screen.queryByRole('listitem', { name: 'the tap is dripping' })).not.toBeInTheDocument();
    expect(bodies(view.calls, '/fill')).toEqual([
      { words: 'the tap is dripping\nand the front gutter is full of leaves', listed: [] },
    ]);
  });

  it('never overwrites a title Ben edited while Handy was filling the job in', async () => {
    const model = later(fillPath);
    renderApp({ at: quotePath, answers: empty(model.answers) });
    await userEvent.type(await addField(), 'tap{Enter}');
    await userEvent.click(await screen.findByRole('button', { name: 'Details of tap' }));
    const title = screen.getByRole('textbox', { name: 'What the customer reads' });
    await userEvent.clear(title);
    await userEvent.type(title, 'New tap in the kitchen');
    model.give(drafted([tap]));
    await waitFor(() => expect(screen.queryByText('Handy is filling this in.')).not.toBeInTheDocument());
    expect(await row('New tap in the kitchen')).toHaveTextContent('1 × Mixer tap');
  });

  it('keeps what Ben typed when Handy cannot fill it in', async () => {
    renderApp({ at: quotePath, answers: empty({ [`POST ${fillPath}`]: refusal(502, 'no_draft') }) });
    await userEvent.type(await addField(), 'Rehang a door{Enter}');
    const kept = await row('Rehang a door');
    expect(
      await within(kept).findByText('Handy could not fill this in. It is kept as you typed it.'),
    ).toBeInTheDocument();
    await checkIt();
  });

  it('gives Handy’s answer to the card opened again, asking once', async () => {
    const model = later(fillPath);
    const view = renderApp({ at: quotePath, answers: empty(model.answers) });
    await userEvent.type(await addField(), 'tap{Enter}');
    await row('tap');
    await userEvent.click(screen.getByRole('button', { name: 'Close quote' }));
    model.give(drafted([tap]));
    await userEvent.click(await screen.findByRole('link', { name: 'New quote' }));
    await userEvent.click(await screen.findByRole('button', { name: /Taylor Sample/ }));
    expect(await row('Replace the kitchen mixer tap')).toBeInTheDocument();
    expect(bodies(view.calls, '/fill')).toHaveLength(1);
  });

  it('removes an either-or option with the job it is the other choice for, and Undo restores both', async () => {
    const option = { ...tap, lineKey: 'handy-repair', title: 'Repair the old tap', insteadOf: 'handy-tap' };
    renderApp({ at: quotePath, answers: desk(startOf({ jobs: [tap, option, gutter] })) });
    const second = await row('Repair the old tap');
    expect(second).toHaveTextContent('Or instead of Replace the kitchen mixer tap');
    expect(within(second).getByRole('textbox', { name: /Price of/ })).toHaveAttribute('readonly');
    await userEvent.click(screen.getByRole('button', { name: 'Details of Replace the kitchen mixer tap' }));
    await userEvent.click(screen.getByRole('button', { name: 'Remove job' }));
    expect(screen.queryByRole('listitem', { name: 'Repair the old tap' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await row('Repair the old tap')).toBeInTheDocument();
    expect(await row('Replace the kitchen mixer tap')).toBeInTheDocument();
  });
});
