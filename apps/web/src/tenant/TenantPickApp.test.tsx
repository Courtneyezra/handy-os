// @vitest-environment jsdom
/**
 * The tenant's pick-a-day link. The intent is PRODUCT.md's row for the landlord and tenant pages: the
 * tenant picks the day, and is never shown a price. Everyone and everything here is invented.
 */
import '@testing-library/jest-dom/vitest';
import { TENANT_PICK_API_PATH, type TenantPickView } from '@handy-os/contracts';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it } from 'vitest';
import { TenantPickApp } from './TenantPickApp';

afterEach(cleanup);

const open: TenantPickView = {
  state: 'open',
  jobTitle: 'Kitchen tap drips',
  business: 'Handy Services',
  booked: { day: '2026-12-10', slot: 'am', handymanFirstName: null },
  pickBy: '2026-12-08T18:00:00.000Z',
  dates: [
    { day: '2026-12-11', slots: ['am', 'pm'] },
    { day: '2026-12-14', slots: ['am'] },
  ],
};

it('books the time the tenant presses, and shows no price before or after', async () => {
  let held = open;
  const sent: unknown[] = [];
  const api = {
    fetch: (async (url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        sent.push([String(url), JSON.parse(String(init.body))]);
        held = {
          ...open,
          state: 'booked',
          booked: { day: '2026-12-11', slot: 'pm', handymanFirstName: null },
          dates: [],
        };
      }
      return new Response(JSON.stringify(held));
    }) as typeof fetch,
  };
  render(<TenantPickApp token="test-pick-link" api={api} />);

  const friday = await screen.findByRole('group', { name: 'Friday 11 December' });
  expect(screen.queryByRole('button', { name: /^Book / })).not.toBeInTheDocument();
  await userEvent.click(within(friday).getByRole('button', { name: 'Afternoon' }));
  expect(within(friday).getByRole('button', { name: 'Afternoon' })).toHaveAttribute('aria-pressed', 'true');
  expect(within(friday).getByRole('button', { name: 'Morning' })).toHaveAttribute('aria-pressed', 'false');
  expect(document.body).not.toHaveTextContent('£');

  await userEvent.click(screen.getByRole('button', { name: 'Book Friday 11 December, afternoon' }));
  expect(await screen.findByRole('heading', { name: 'Your day is booked' })).toBeVisible();
  expect(sent).toEqual([[`${TENANT_PICK_API_PATH}/test-pick-link/day`, { day: '2026-12-11', slot: 'pm' }]]);
  expect(screen.getByText('Friday 11 December, afternoon')).toBeVisible();
  expect(document.body).not.toHaveTextContent('£');
});
