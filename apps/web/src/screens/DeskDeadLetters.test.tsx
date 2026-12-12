// @vitest-environment jsdom
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { meAs, minutesAgo } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

it('lists the work the worker gave up on, with its kind, its attempts, its error and its ids', async () => {
  renderApp({
    at: '/desk/queue',
    answers: {
      ...answer('me', meAs('owner')),
      ...answer('deskDeadLetters', {
        jobs: [
          {
            id: '2a9b7c3d-1e2f-4a5b-8c6d-7e8f9a0b1c2d',
            type: 'offer.notify',
            payload: { offerId: '3b8c6d2e-4f5a-4b6c-9d7e-8f9a0b1c2d3e' },
            attempts: 8,
            maxAttempts: 8,
            lastError: 'TypeError: no such offer',
            runAt: minutesAgo(90),
            createdAt: minutesAgo(120),
            diedAt: minutesAgo(5),
          },
        ],
      }),
    },
  });
  const list = await screen.findByRole('list', { name: 'Stuck work' });
  const item = within(list).getByRole('listitem');
  expect(item).toHaveTextContent('Offer notify');
  expect(item).toHaveTextContent('after 8 of 8 attempts');
  expect(item).toHaveTextContent('TypeError: no such offer');
  expect(item).toHaveTextContent('offerId: 3b8c6d2e-4f5a-4b6c-9d7e-8f9a0b1c2d3e');
  const others = screen.getByRole('navigation', { name: 'Other pages' });
  await userEvent.click(within(others).getByText('More'));
  expect(
    within(within(others).getByRole('group', { name: 'Builder tools' })).getByRole('link', {
      name: 'Stuck work',
    }),
  ).toHaveAttribute('aria-current', 'page');
});

it('says so when nothing is stuck', async () => {
  renderApp({
    at: '/desk/queue',
    answers: { ...answer('me', meAs('owner')), ...answer('deskDeadLetters', { jobs: [] }) },
  });
  expect(await screen.findByText('Nothing is stuck')).toBeInTheDocument();
});
