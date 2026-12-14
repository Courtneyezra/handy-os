// @vitest-environment jsdom
/** Who books (HAO-611 piece 7): the founder's read of bookings by customer group, way and page test. */
import type { FounderBookings as BookingsView, MeasuringAgentView } from '@handy-os/contracts';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { meAs } from '../test/fixtures';
import userEvent from '@testing-library/user-event';
import { answer, refusal, renderApp } from '../test/harness';

const group = (opened: number, booked: number, signals: [number, number, number]) => ({
  opened,
  booked,
  rate: opened ? booked / opened : null,
  low: opened ? 0.1 : null,
  high: opened ? 0.6 : null,
  quoteOpened: signals[0],
  bookTapped: signals[1],
  wroteBack: signals[2],
});

const tailoring = (over: Partial<BookingsView['tailoring']> = {}): BookingsView['tailoring'] => ({
  enabled: true,
  since: '2026-12-01T09:00:00.000Z',
  standardPercent: 50,
  periods: [],
  byCueFrom: '2026-12-01T09:00:00.000Z',
  tailored: group(40, 7, [30, 14, 9]),
  standard: group(38, 10, [29, 15, 8]),
  difference: { points: 7.5, low: -12.5, high: 26.5 },
  byCue: [
    { saidCue: true, tailored: group(10, 3, [0, 0, 0]), standard: group(9, 3, [0, 0, 0]) },
    { saidCue: false, tailored: group(30, 4, [0, 0, 0]), standard: group(29, 7, [0, 0, 0]) },
  ],
  excluded: 2,
  ...over,
});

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
    standardPage: 'price_first',
    tests: [
      {
        test: 'page',
        running: true,
        variants: [
          { variant: 'price_first', opened: 5, booked: 4, rate: 0.8, low: 0.38, high: 0.96 },
          { variant: 'express', opened: 5, booked: 3, rate: 0.6, low: 0.23, high: 0.88 },
          { variant: 'live', opened: 5, booked: 1, rate: 0.2, low: 0.04, high: 0.62 },
        ],
      },
      { test: 'defaultDay', running: false, variants: [] },
      { test: 'barTheme', running: false, variants: [] },
      { test: 'giftCard', running: false, variants: [] },
    ],
    tailoring: tailoring(),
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
      name: 'Booked share by Price-first page against the Express page and the earlier page',
    });
    expect(within(table).getByRole('row', { name: /Price-first page/ })).toHaveTextContent('80%');
    expect(within(table).getByRole('row', { name: /Express page/ })).toHaveTextContent('60%');
    expect(within(table).getByRole('row', { name: /Earlier page/ })).toHaveTextContent('20%');
    expect(
      screen.getByText('Price-first page against the Express page and the earlier page', {
        selector: 'strong',
      }),
    ).toBeInTheDocument();
    expect(screen.getByText('Dark book bar against light', { selector: 'strong' })).toBeInTheDocument();
    // Switching goes through the settings editor, which previews before anything goes live.
    fireEvent.click(screen.getByRole('button', { name: 'Change the standard page or which tests run' }));
    expect(await screen.findByRole('checkbox', { name: /Run: Price-first page/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Run: Welcome gift card/ })).not.toBeChecked();
  });

  // Intent: HAO-1096 Part 1, a panel comparing the two versions with ranges, signals and the cue split.
  it('compares tailored against standard with the difference, a range, the signals and the cue split', async () => {
    renderApp({ at: '/founder/bookings', answers: { ...owner, ...answer('founderBookings', bookings()) } });
    const table = await screen.findByRole('table', { name: 'Booked share, tailored against standard' });
    const cells = (name: RegExp) =>
      within(within(table).getByRole('row', { name }))
        .getAllByRole('cell')
        .map((cell) => cell.textContent);
    expect(cells(/Standard/)).toEqual(['38', '10', '26%', '10% to 60%', '29', '15', '8']);
    expect(cells(/Tailored/)).toEqual(['40', '7', '18%', '10% to 60%', '30', '14', '9']);
    expect(
      screen.getByText(/standard minus tailored \+7\.5 points, likely range -12\.5 to \+26\.5/),
    ).toBeInTheDocument();
    expect(screen.getByText(/A range that spans zero is no answer yet/)).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Booked share by version, said a cue' })).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Booked share by version, said no cue' })).toBeInTheDocument();
    expect(screen.getByText(/2 tenant repairs a landlord pays for left out/)).toBeInTheDocument();
  });

  // Intent: the review's settled findings: once the test has run, off still leaves placed customers in
  // their version, and a moved share shows each period's own difference.
  it('says placed customers keep their version once switched off, and shows each period’s difference', async () => {
    const period = (from: string, standardPercent: number, points: number | null) => ({
      from,
      standardPercent,
      tailored: group(20, 5, [0, 0, 0]),
      standard: group(20, 8, [0, 0, 0]),
      difference: points === null ? null : { points, low: points - 20, high: points + 20 },
    });
    renderApp({
      at: '/founder/bookings',
      answers: {
        ...owner,
        ...answer(
          'founderBookings',
          bookings({
            tailoring: tailoring({
              enabled: false,
              periods: [
                period('2026-12-01T09:00:00.000Z', 50, 15),
                period('2026-12-08T09:00:00.000Z', 20, null),
              ],
            }),
          }),
        ),
      },
    });
    expect(
      await screen.findByText(/no new customer is placed, and those already placed keep/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/every customer is tailored and nothing is compared/)).not.toBeInTheDocument();
    expect(screen.getByText(/This period: standard minus tailored \+15\.0 points/)).toBeInTheDocument();
    expect(screen.getByText(/This period: not yet/)).toBeInTheDocument();
    // The review's finding: each period's date and share is a visible line, not only a table label.
    expect(screen.getByText('From 2026-12-01, 50% standard')).toBeInTheDocument();
    expect(screen.getByText('From 2026-12-08, 20% standard')).toBeInTheDocument();
  });

  it('offers to switch the comparison on, through the settings editor, while it is off', async () => {
    renderApp({
      at: '/founder/bookings',
      answers: {
        ...owner,
        ...answer(
          'founderBookings',
          bookings({
            tailoring: tailoring({
              enabled: false,
              since: null,
              tailored: group(0, 0, [0, 0, 0]),
              standard: group(0, 0, [0, 0, 0]),
              difference: null,
              byCueFrom: null,
              byCue: [],
              excluded: 0,
            }),
          }),
        ),
      },
    });
    expect(
      await screen.findByText(/Off: every customer is tailored and nothing is compared/),
    ).toBeInTheDocument();
    expect(screen.getByText('Nobody placed yet.')).toBeInTheDocument();
    expect(
      screen.queryByRole('table', { name: 'Booked share, tailored against standard' }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Change the share on the standard version' }));
    expect(
      await screen.findByRole('checkbox', { name: /Compare today.s tailoring against a standard version/ }),
    ).not.toBeChecked();
  });

  // Intent: the quote page redesign goes ahead only if the founder can switch back to the original
  // page as a variation: the who-books screen names the standard page and its editor changes it.
  it('names the standard page, and sends the Express page as the standard page through the preview', async () => {
    const preview = {
      previewKey: 'key-page',
      changes: [{ label: 'Standard page', before: 'Price-first page', after: 'Express page' }],
      quotes: [],
      notes: [],
    };
    const { calls } = renderApp({
      at: '/founder/bookings',
      answers: {
        ...owner,
        ...answer('founderBookings', bookings()),
        ...answer('founderSettingPreview', preview, { settingId: 'quote_page_tests' }),
      },
    });
    expect(await screen.findByText('Price-first page', { selector: 'p > strong' })).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', { name: 'Change the standard page or which tests run' }),
    );
    const form = screen.getByRole('form', { name: 'Change quote page tests' });
    const standard = within(form).getByLabelText(/^Standard page/);
    expect(standard).toHaveValue('price_first');
    expect(
      within(standard)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Price-first page', 'Express page', 'Earlier page']);
    await userEvent.selectOptions(standard, 'Express page');
    await userEvent.click(within(form).getByRole('button', { name: 'Preview the change' }));
    expect(await within(form).findByText('Price-first page → Express page')).toBeInTheDocument();
    // The tests that run are sent as they stood: only the standard page changed.
    expect(calls.find((call) => call.path.endsWith('/quote_page_tests/preview'))?.body).toEqual({
      standardPage: 'express',
      page: true,
      defaultDay: false,
      barTheme: false,
      giftCard: false,
    });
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
        split: {
          landlord: { price_first: 20, express: 10, live: 70 },
          unknown: { price_first: 34, express: 33, live: 33 },
        },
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
              pooled: {
                price_first: { opened: 100, booked: 12 },
                express: { opened: 100, booked: 10 },
                live: { opened: 100, booked: 30 },
              },
              groups: [
                {
                  group: 'landlord',
                  from: { price_first: 34, express: 33, live: 33 },
                  to: { price_first: 20, express: 10, live: 70 },
                  stopped: [],
                  evidence: {
                    price_first: { opened: 100, booked: 12 },
                    express: { opened: 100, booked: 10 },
                    live: { opened: 100, booked: 30 },
                  },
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
      answers: { ...owner, ...answer('founderBookings', bookings()), ...answer('measuringAgent', agent()) },
    });
    const panel = await screen.findByRole('region', { name: 'Measuring agent' });
    expect(
      within(panel).getByText(
        /A landlord: Price-first page 34%, Express page 33%, Earlier page 33% to Price-first page 20%, Express page 10%, Earlier page 70%/,
      ),
    ).toBeInTheDocument();
    expect(
      within(panel).getByText(/Price-first page 12 of 100, Express page 10 of 100, Earlier page 30 of 100/),
    ).toBeInTheDocument();
    // Once in the last run's report and once over the split in force.
    expect(
      within(panel).getAllByText('Price-first page against the Express page and the earlier page', {
        selector: 'strong',
      }),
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
        ...answer('measuringAgentEdit', agent()),
      },
    });
    const panel = await screen.findByRole('region', { name: 'Measuring agent' });
    expect(within(panel).getByText(/has not run yet/)).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole('button', { name: /Lock Price-first page/ }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ action: 'lock', test: 'page' }),
    );
  });

  it('offers an undo only for a test the agent changed', async () => {
    renderApp({
      at: '/founder/bookings',
      answers: { ...owner, ...answer('founderBookings', bookings()), ...answer('measuringAgent', agent()) },
    });
    const panel = await screen.findByRole('region', { name: 'Measuring agent' });
    expect(
      within(panel).getByRole('button', { name: /Undo the agent's latest change to Price-first page/ }),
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
});
