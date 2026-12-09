// @vitest-environment jsdom
/** Who books (HAO-611 piece 7): the founder's read of bookings by customer group, way and page test. */
import type {
  FounderBookings as BookingsView,
  MeasuringAgentView,
  PriceFirstReport,
} from '@handy-os/contracts';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { meAs } from '../test/fixtures';
import userEvent from '@testing-library/user-event';
import { answer, refusal, renderApp } from '../test/harness';

function priceFirst(): PriceFirstReport {
  const window = (drafts: number) => ({
    from: '2026-12-02T12:00:00.000Z',
    to: '2026-12-09T12:00:00.000Z',
    drafts,
    minorEditShare: drafts ? 0.75 : null,
    quotesSent: drafts ? 4 : 0,
    lines: [0.05, 0.1, 0.2].map((line) => ({
      line,
      questions: drafts * 2,
      wouldAsk: drafts,
      asked: drafts,
      skipped: drafts ? 1 : 0,
      pricedBothWays: 0,
      addedByPriceFirst: 0,
      skippedDrafts: drafts ? 1 : 0,
      skippedMoved: 0,
      skippedUnread: drafts ? 1 : 0,
    })),
  });
  return { week: window(3), test: window(0) };
}

function bookings(over: Partial<BookingsView> = {}): BookingsView {
  return {
    from: '2026-09-08',
    to: '2026-12-07',
    funnel: { sent: 12, opened: 10, bookTapped: 6, booked: 4 },
    dimensions: [
      {
        dimension: 'property',
        groups: [
          { group: 'landlord', opened: 4, booked: 3, rate: 0.75, low: 0.3, high: 0.95 },
          { group: 'unknown', opened: 6, booked: 1, rate: 1 / 6, low: 0.03, high: 0.56 },
        ],
      },
      {
        dimension: 'urgency',
        groups: [{ group: 'urgent', opened: 2, booked: 2, rate: 1, low: 0.34, high: 1 }],
      },
      { dimension: 'priceFocus', groups: [] },
      {
        dimension: 'area',
        groups: [{ group: 'NG1', opened: 10, booked: 4, rate: 0.4, low: 0.17, high: 0.69 }],
      },
      {
        dimension: 'channel',
        groups: [{ group: 'whatsapp', opened: 10, booked: 4, rate: 0.4, low: 0.17, high: 0.69 }],
      },
    ],
    ways: [
      { way: 'let_us_pick', opened: 2, booked: 1, rate: 0.5, low: 0.09, high: 0.91 },
      { way: 'pick_a_day', opened: 4, booked: 3, rate: 0.75, low: 0.3, high: 0.95 },
      { way: 'priority', opened: 0, booked: 0, rate: null, low: null, high: null },
    ],
    tests: [
      {
        test: 'page',
        running: true,
        variants: [
          { variant: 'express', opened: 5, booked: 3, rate: 0.6, low: 0.23, high: 0.88 },
          { variant: 'live', opened: 5, booked: 1, rate: 0.2, low: 0.04, high: 0.62 },
        ],
      },
      { test: 'defaultDay', running: false, variants: [] },
      { test: 'barTheme', running: false, variants: [] },
      { test: 'giftCard', running: false, variants: [] },
    ],
    ...over,
  };
}

const owner = answer('me', meAs('owner', 'Test Owner'));

describe('who books', () => {
  it('shows the funnel and each group’s count, booked share and range', async () => {
    renderApp({ at: '/founder/bookings', answers: { ...owner, ...answer('founderBookings', bookings()) } });
    expect(await screen.findByRole('heading', { name: 'Who books' })).toBeInTheDocument();
    const property = screen.getByRole('table', { name: 'Booked share by whose property' });
    const landlord = within(property).getByRole('row', { name: /A landlord/ });
    expect(
      within(landlord)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['4', '3', '75%', '30% to 95%']);
    expect(within(property).getByRole('row', { name: /Not read/ })).toHaveTextContent('17%');
    expect(
      within(screen.getByRole('table', { name: 'Booked share by channel' })).getByText('WhatsApp'),
    ).toBeInTheDocument();
    const way = within(screen.getByRole('table', { name: 'Booked share by way to book' }));
    expect(way.getByRole('columnheader', { name: 'Checkouts opened' })).toBeInTheDocument();
    expect(
      within(way.getByRole('row', { name: /Pick a day/ }))
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['4', '3', '75%', '30% to 95%']);
  });

  it('shows how each page test’s variants booked, and whether it runs', async () => {
    renderApp({ at: '/founder/bookings', answers: { ...owner, ...answer('founderBookings', bookings()) } });
    const table = await screen.findByRole('table', {
      name: 'Booked share by Express page against the earlier page',
    });
    expect(within(table).getByRole('row', { name: /Express page/ })).toHaveTextContent('60%');
    expect(within(table).getByRole('row', { name: /Earlier page/ })).toHaveTextContent('20%');
    expect(
      screen.getByText(/Express page against the earlier page/, { selector: 'strong' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Dark book bar against light', { selector: 'strong' })).toBeInTheDocument();
    // Switching goes through the settings editor, which previews before anything goes live.
    fireEvent.click(screen.getByRole('button', { name: 'Change which tests run' }));
    expect(await screen.findByRole('checkbox', { name: /Run: Express page/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Run: Welcome gift card/ })).not.toBeChecked();
  });

  it('says plainly when no link has been opened, rather than showing zero rates', async () => {
    renderApp({
      at: '/founder/bookings',
      answers: {
        ...owner,
        ...answer(
          'founderBookings',
          bookings({
            funnel: { sent: 3, opened: 0, bookTapped: 0, booked: 0 },
            dimensions: [],
            ways: [],
            tests: [{ test: 'page', running: false, variants: [] }],
          }),
        ),
      },
    });
    expect(await screen.findByText('No quote link has been opened yet')).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: /Booked share by whose property/ })).not.toBeInTheDocument();
  });

  it('is the owner’s alone: Ben is not offered it', async () => {
    renderApp({
      at: '/founder/bookings',
      answers: { ...answer('me', meAs('operator', 'Test Operator')) },
    });
    expect(await screen.findByText('There is nothing at this address')).toBeInTheDocument();
  });

  it('says it could not load, and loads when asked again', async () => {
    const answers: Record<string, unknown> = { ...owner, '/v1/founder/bookings': refusal(500, 'internal') };
    renderApp({ at: '/founder/bookings', answers });
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load who books.');
    Object.assign(answers, answer('founderBookings', bookings()));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Who books' })).toBeInTheDocument();
  });
});

describe('the measuring agent on the who-books screen', () => {
  // Intent: HAO-611 piece 8, the agent reports weekly with its evidence, and the founder can lock or undo.
  const agent = (over: Partial<MeasuringAgentView> = {}): MeasuringAgentView => ({
    mode: 'shift',
    locked: [],
    tests: [
      {
        test: 'page',
        running: true,
        locked: false,
        canUndo: true,
        split: { landlord: { express: 30, live: 70 }, unknown: { express: 50, live: 50 } },
      },
      { test: 'barTheme', running: false, locked: false, canUndo: false, split: {} },
      { test: 'giftCard', running: true, locked: false, canUndo: false, split: {} },
    ],
    log: [
      {
        version: 3,
        at: '2026-12-07T06:00:00.000Z',
        by: 'agent',
        reason: 'Weekly run: page moved',
        changed: ['page'],
        report: {
          at: '2026-12-07T06:00:00.000Z',
          from: '2026-11-06',
          to: '2026-12-04',
          mode: 'shift',
          tests: [
            {
              test: 'page',
              outcome: 'moved',
              pooled: { express: { opened: 100, booked: 10 }, live: { opened: 100, booked: 30 } },
              groups: [
                {
                  group: 'landlord',
                  from: { express: 50, live: 50 },
                  to: { express: 30, live: 70 },
                  stopped: [],
                  evidence: { express: { opened: 100, booked: 10 }, live: { opened: 100, booked: 30 } },
                },
              ],
            },
          ],
        },
      },
    ],
    ...over,
  });

  it('shows what the last run read and moved, and the split in force', async () => {
    renderApp({
      at: '/founder/bookings',
      answers: {
        ...owner,
        ...answer('founderBookings', bookings()),
        ...answer('measuringAgent', agent()),
        ...answer('priceFirstReport', priceFirst()),
      },
    });
    const panel = await screen.findByRole('region', { name: 'Measuring agent' });
    expect(
      within(panel).getByText(
        /A landlord: Express page 50%, Earlier page 50% to Express page 30%, Earlier page 70%/,
      ),
    ).toBeInTheDocument();
    expect(within(panel).getByText(/Express page 10 of 100, Earlier page 30 of 100/)).toBeInTheDocument();
    // Once in the last run's report and once over the split in force.
    expect(
      within(panel).getAllByText('Express page against the earlier page', { selector: 'strong' }),
    ).toHaveLength(2);
    // A test that is off and not locked is not listed with a split.
    expect(
      within(panel).queryByText('Dark book bar against light', { selector: 'strong' }),
    ).not.toBeInTheDocument();
  });

  it('says plainly before its first run, and sends a lock', async () => {
    const { calls } = renderApp({
      at: '/founder/bookings',
      answers: {
        ...owner,
        ...answer('founderBookings', bookings()),
        ...answer('measuringAgent', agent({ log: [] })),
        ...answer('priceFirstReport', priceFirst()),
        ...answer('measuringAgentEdit', agent()),
      },
    });
    const panel = await screen.findByRole('region', { name: 'Measuring agent' });
    expect(within(panel).getByText(/has not run yet/)).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole('button', { name: /Lock Express page/ }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ action: 'lock', test: 'page' }),
    );
  });

  it('offers an undo only for a test the agent changed', async () => {
    renderApp({
      at: '/founder/bookings',
      answers: {
        ...owner,
        ...answer('founderBookings', bookings()),
        ...answer('measuringAgent', agent()),
        ...answer('priceFirstReport', priceFirst()),
      },
    });
    const panel = await screen.findByRole('region', { name: 'Measuring agent' });
    expect(
      within(panel).getByRole('button', { name: /Undo the agent's latest change to Express page/ }),
    ).toBeInTheDocument();
    // The gift test runs but the agent never changed it: it is listed with no undo.
    expect(
      within(panel).getByText('Welcome gift card shown against hidden', { selector: 'strong' }),
    ).toBeInTheDocument();
    expect(within(panel).getAllByRole('button', { name: /Undo/ })).toHaveLength(1);
  });

  // Intent: "You can lock or undo any change": the button follows what the server can still undo,
  // not the few weeks the log shows.
  it('offers an undo from what is left to undo, with an empty log', async () => {
    const base = agent();
    renderApp({
      at: '/founder/bookings',
      answers: {
        ...owner,
        ...answer('founderBookings', bookings()),
        ...answer('priceFirstReport', priceFirst()),
        ...answer('measuringAgent', {
          ...base,
          log: [],
          tests: base.tests.map((t) =>
            t.test === 'giftCard' ? { ...t, canUndo: true } : { ...t, canUndo: false },
          ),
        }),
      },
    });
    const panel = await screen.findByRole('region', { name: 'Measuring agent' });
    expect(
      within(panel).getByRole('button', { name: /Undo the agent's latest change to Welcome gift card/ }),
    ).toBeInTheDocument();
    expect(within(panel).getAllByRole('button', { name: /Undo/ })).toHaveLength(1);
  });

  // Intent: HAO-846, the founder reads the weekly price-first comparison at the 5%, 10% and 20% lines.
  it('shows the price-first comparison at each line, with the minor-edit share', async () => {
    renderApp({
      at: '/founder/bookings',
      answers: {
        ...owner,
        ...answer('founderBookings', bookings()),
        ...answer('measuringAgent', agent()),
        ...answer('priceFirstReport', priceFirst()),
      },
    });
    const panel = await screen.findByRole('region', { name: 'Price-first test' });
    expect(within(panel).getByText(/75% of 4 quotes sent went with only minor edits/)).toBeInTheDocument();
    for (const line of ['5%', '10%', '20%'])
      expect(within(panel).getByRole('rowheader', { name: `${line} of the total` })).toBeInTheDocument();
    expect(within(panel).getByText('Nothing recorded in this period.')).toBeInTheDocument();
  });
});
