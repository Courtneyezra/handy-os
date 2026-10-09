// @vitest-environment jsdom
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { answer, renderApp } from '../test/harness';
import { meAs } from '../test/fixtures';

it('shows the enquiry facts during the call and submits Ben’s corrected facts and fit', async () => {
  const bridgeId = '00000000-0000-4000-8000-000000000091';
  const facts = { name: 'Alex', postcode: 'NG9 2AB', job: 'leaking kitchen tap', fit: 'uncertain' as const };
  const { calls } = renderApp({
    answers: {
      ...answer('me', meAs('operator', 'Test Operator')),
      ...answer('deskExceptions', { items: [] }),
      ...answer('deskCalls', { items: [{ bridgeId, status: 'connected', facts }] }),
      ...answer('deskCallFacts', { saved: true }, { bridgeId }),
    },
  });
  expect(await screen.findByLabelText('Customer name')).toHaveValue('Alex');
  expect(screen.getByLabelText('Job postcode')).toHaveValue('NG9 2AB');
  await userEvent.selectOptions(screen.getByLabelText('Can we take this job here?'), 'clear');
  await userEvent.click(screen.getByRole('button', { name: 'Confirm call facts' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Call facts saved');
  expect(calls.find((call) => call.method === 'POST' && call.path.endsWith('/facts'))?.body).toEqual({
    ...facts,
    fit: 'clear',
  });
});
