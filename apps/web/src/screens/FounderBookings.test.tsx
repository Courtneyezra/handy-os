// @vitest-environment jsdom
/** Who books (HAO-611 piece 7): the founder's read of bookings by customer group, way and page test. */
import type { FounderBookings as BookingsView } from '@handy-os/contracts';
import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { meAs } from '../test/fixtures';
import userEvent from '@testing-library/user-event';
import { answer, refusal, renderApp } from '../test/harness';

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
