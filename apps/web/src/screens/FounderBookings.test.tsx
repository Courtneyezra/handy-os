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
    tailoring: tailoring(),
    paidBy: {
      page: [
        {
          group: '/boiler-repair/leeds',
          paid: 2,
          jobs: [
            {
              jobId: '11111111-1111-4111-8111-111111111111',
              paidAt: '2026-12-05T10:00:00.000Z',
              customer: 'Imogen Hale',
            },
            {
              jobId: '22222222-2222-4222-8222-222222222222',
              paidAt: '2026-12-01T10:00:00.000Z',
              customer: 'Tariq Nowak',
            },
          ],
        },
        { group: 'unknown', paid: 1, jobs: [] },
      ],
      campaign: [{ group: 'boiler-repair-leeds', paid: 2, jobs: [] }],
      version: [{ group: 'home-price-first', paid: 1, jobs: [] }],
    },
    websiteTests: [
      {
        test: 'home',
        state: 'running',
        share: 40,
        lockedTo: 'standard',
        versions: [
          {
            group: 'home-price-first',
            paid: 1,
            jobs: [
              {
                jobId: '33333333-3333-4333-8333-333333333333',
                paidAt: '2026-12-04T10:00:00.000Z',
                customer: 'Mabel Quince',
              },
            ],
          },
          { group: 'home-standard', paid: 2, jobs: [] },
        ],
      },
      { test: 'city', state: 'off', share: 50, lockedTo: 'standard', versions: [] },
      { test: 'service', state: 'locked', share: 50, lockedTo: 'price-first', versions: [] },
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

  // Intent: HAO-1294 part page-campaign-attribution, paid jobs by page and campaign, each count opening its jobs.
  it('counts paid jobs by page and by campaign, and a count opens the jobs behind it', async () => {
    renderApp({ at: '/founder/bookings', answers: { ...owner, ...answer('founderBookings', bookings()) } });
    const pages = await screen.findByRole('table', { name: 'Paid jobs by first page' });
    expect(within(pages).getByRole('row', { name: /Not recorded/ })).toHaveTextContent('1');
    expect(
      within(screen.getByRole('table', { name: 'Paid jobs by campaign' })).getByText('boiler-repair-leeds'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Imogen Hale/ })).toBeNull();
    fireEvent.click(within(pages).getByRole('button', { name: '2 paid jobs: /boiler-repair/leeds' }));
    expect(screen.getByRole('link', { name: /Imogen Hale, paid 2026-12-05/ })).toHaveAttribute(
      'href',
      '/jobs/11111111-1111-4111-8111-111111111111',
    );
    expect(screen.getByRole('link', { name: /Tariq Nowak/ })).toBeInTheDocument();
  });

  // Intent: HAO-1294 part website-page-tests, start, stop and lock a test from this screen and read paid jobs by version.
  it('shows each website test’s state, counts paid jobs by version with each count opening its jobs, and edits through the settings editor', async () => {
    renderApp({ at: '/founder/bookings', answers: { ...owner, ...answer('founderBookings', bookings()) } });
    expect(
      await screen.findByText('Home page: price-first opening against the standard', { selector: 'strong' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/running, 40% of new visitors see the price-first page/)).toBeInTheDocument();
    expect(screen.getByText(/locked, everyone sees the price-first page/)).toBeInTheDocument();
    const home = screen.getByRole('table', {
      name: 'Paid jobs by version: Home page: price-first opening against the standard',
    });
    expect(within(home).getByRole('row', { name: /Standard page/ })).toHaveTextContent('2');
    fireEvent.click(within(home).getByRole('button', { name: '1 paid jobs: Price-first page' }));
    expect(screen.getByRole('link', { name: /Mabel Quince, paid 2026-12-04/ })).toHaveAttribute(
      'href',
      '/jobs/33333333-3333-4333-8333-333333333333',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Start, stop or lock a website test' }));
    const states = await screen.findAllByRole('combobox', { name: 'State' });
    expect(states.map((select) => (select as HTMLSelectElement).value)).toEqual(['running', 'off', 'locked']);
    expect(screen.getByRole('combobox', { name: 'Page every visitor sees' })).toHaveValue('price-first');
    expect(screen.getByRole('textbox', { name: /New visitors shown the price-first page/ })).toHaveValue(
      '40',
    );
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
      answers: { ...owner, ...answer('founderBookings', bookings()), ...answer('measuringAgent', agent()) },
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
      answers: { ...owner, ...answer('founderBookings', bookings()), ...answer('measuringAgent', agent()) },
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
