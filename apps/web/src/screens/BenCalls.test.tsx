// @vitest-environment jsdom
import { render, screen, act, waitFor } from '@testing-library/react';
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

it('refreshes untouched call fields while preserving unsaved edits', async () => {
  const { QueryClientProvider } = await import('@tanstack/react-query');
  const { ApiProvider, createQueryClient } = await import('../api/hooks');
  const { createApiClient } = await import('../api/client');
  const { fakeApi } = await import('../test/harness');
  const { fakeSignedIn } = await import('../session/fake');
  const { BenCalls } = await import('./BenCalls');
  const bridgeId = '00000000-0000-4000-8000-000000000092';
  const answers = answer('deskCalls', {
    items: [
      { bridgeId, status: 'ringing_business', facts: { name: '', postcode: '', job: '', fit: 'uncertain' } },
    ],
  });
  const cache = createQueryClient();
  const api = createApiClient({ session: fakeSignedIn(), fetch: fakeApi(answers).fetch });
  render(
    <ApiProvider value={api}>
      <QueryClientProvider client={cache}>
        <BenCalls />
      </QueryClientProvider>
    </ApiProvider>,
  );
  await screen.findByLabelText('Customer name');
  await userEvent.type(screen.getByLabelText('Customer name'), 'Robin');
  Object.assign(
    answers,
    answer('deskCalls', {
      items: [
        {
          bridgeId,
          status: 'completed',
          facts: { name: 'Alex', postcode: 'NG9 2AB', job: 'leaking tap', fit: 'clear' },
        },
      ],
    }),
  );
  await act(async () => {
    await cache.invalidateQueries({ queryKey: ['deskCalls'] });
  });
  await waitFor(() => expect(screen.getByLabelText('Job postcode')).toHaveValue('NG9 2AB'));
  expect(screen.getByLabelText('Customer name')).toHaveValue('Robin');
  expect(screen.getByLabelText('What needs doing')).toHaveValue('leaking tap');
  expect(screen.getByLabelText('Can we take this job here?')).toHaveValue('clear');
});
