// @vitest-environment jsdom
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { meAs } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

it('finds a person with no jobs and opens the existing erasure confirmation', async () => {
  const user = userEvent.setup();
  const { calls } = renderApp({
    at: '/desk/erasure',
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('deskErasurePerson', {
        person: {
          partyId: '00000000-0000-4000-8000-000000000800',
          name: 'Taylor Sample',
          jobCount: 0,
          contactCount: 1,
        },
      }),
    },
  });
  await user.type(await screen.findByRole('textbox', { name: 'Phone or email' }), '+447700900202');
  await user.click(screen.getByRole('button', { name: 'Find person' }));
  expect(await screen.findByText('0 jobs · 1 contact points')).toBeInTheDocument();
  expect(calls.find((call) => call.method === 'POST')).toMatchObject({
    path: '/v1/desk/erasure/people',
    body: { identifier: '+447700900202' },
  });
  expect(calls.every((call) => !call.path.includes('447700900202'))).toBe(true);
  await user.click(screen.getByRole('button', { name: "Erase Taylor Sample's data" }));
  expect(screen.getByRole('button', { name: 'Erase for good' })).toBeDisabled();
});
