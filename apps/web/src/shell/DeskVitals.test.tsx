// @vitest-environment jsdom
/**
 * Vitals in the desk's top bar (ruling 290): last week's enquiries, quotes booked as a share of the
 * quotes sent and money paid in, each against the week before. The founder and Ben see them, a press
 * lists both weeks, and a phone's bar has room for the first number only.
 */
import type { DeskVitalsView, Role } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { emptyDeskHome, meAs } from '../test/fixtures';
import { answer, asPhone, renderApp } from '../test/harness';

// The clock is Tuesday 6 October 2026: the last week that closed began on Monday 28 September.
const vitals: DeskVitalsView = {
  week: {
    from: '2026-09-28',
    to: '2026-10-04',
    enquiries: 14,
    quotesSent: 8,
    quotesBooked: 6,
    paidInPence: 184200,
  },
  previousWeek: {
    from: '2026-09-21',
    to: '2026-09-27',
    enquiries: 11,
    quotesSent: 10,
    quotesBooked: 8,
    paidInPence: 184200,
  },
};

const open = (role: Role) =>
  renderApp({
    at: '/desk',
    answers: {
      ...answer('me', meAs(role)),
      ...answer('deskHome', emptyDeskHome()),
      ...answer('deskExceptions', { items: [] }),
      ...answer('settingProposals', { proposals: [] }),
      ...answer('deskVitals', vitals),
    },
  });
const numbers = async () => (await screen.findByLabelText('Vitals')).querySelector('summary')!;

describe('Vitals in the desk’s top bar', () => {
  it.each<[Role, boolean]>([
    ['owner', true],
    ['operator', false],
  ])(
    'shows the %s last week’s three numbers against the week before, and both weeks on a press',
    async (role, founder) => {
      open(role);
      expect(await numbers()).toHaveTextContent(
        'Last week14 enquiries, up on the week before75% booked, down on the week before£1,842 paid in, the same as the week before',
      );
      await userEvent.click(await numbers());
      const vitalsMenu = screen.getByLabelText('Vitals');
      expect(vitalsMenu).toHaveProperty('open', true);
      const rows = within(
        within(vitalsMenu).getByRole('table', { name: 'Last week against the week before' }),
      )
        .getAllByRole('row')
        .slice(1)
        .map((row) => [...row.children].map((cell) => cell.textContent));
      expect(rows).toEqual([
        ['Enquiries', '14', '11'],
        ['Quotes booked', '6 of 8 quotes sent (75%)', '8 of 10 quotes sent (80%)'],
        ['Paid in', '£1842.00', '£1842.00'],
      ]);
      // The founder's week holds the rest of the figures; Ben has no such page.
      const week = within(vitalsMenu).queryByRole('link', { name: 'Open your week' });
      if (founder) expect(week).toHaveAttribute('href', '/founder');
      else expect(week).toBeNull();
    },
  );

  it('shows office staff no vitals, and does not ask for them', async () => {
    const { calls } = open('admin');
    await screen.findByRole('navigation', { name: 'Desk views' });
    await screen.findByRole('region', { name: "This morning's brief" });
    expect(screen.queryByLabelText('Vitals')).toBeNull();
    expect(calls.map((call) => call.path)).not.toContain('/v1/desk/vitals');
  });

  it('keeps only the first number on a phone', async () => {
    asPhone();
    open('operator');
    expect(await numbers()).toHaveTextContent(/^Last week14 enquiries, up on the week before$/);
  });
});
