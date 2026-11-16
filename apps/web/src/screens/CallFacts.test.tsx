// @vitest-environment jsdom
import { render, screen, act, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import type { ExceptionItem } from '@handy-os/contracts';
import { pathOf } from '../api/client';
import { answer, renderApp } from '../test/harness';
import { emptyDeskHome, meAs, minutesAgo } from '../test/fixtures';

const bridgeId = '00000000-0000-4000-8000-000000000091';
const facts = { name: 'Alex', postcode: 'NG9 2AB', job: 'leaking kitchen tap', fit: 'uncertain' as const };
const callCard = (over: Partial<Extract<ExceptionItem, { kind: 'held' }>> = {}): ExceptionItem => ({
  id: `call_fit:${bridgeId}`,
  kind: 'held',
  job: null,
  conversationId: null,
  customerName: 'Alex',
  since: minutesAgo(10),
  urgency: 60,
  assignee: 'desk',
  reason: 'call_fit_uncertain',
  ...over,
});

it('puts the follow-up form on the call card, prefilled, and posts Ben’s corrected facts for that call', async () => {
  const otherBridge = '00000000-0000-4000-8000-000000000099';
  const { calls } = renderApp({
    at: '/desk/needs',
    answers: {
      ...answer('me', meAs('operator', 'Test Operator')),
      ...answer('deskExceptions', { items: [callCard()] }),
      ...answer('deskCalls', {
        items: [
          { bridgeId: otherBridge, status: 'completed', facts: { ...facts, name: 'Someone else' } },
          { bridgeId, status: 'completed', facts },
        ],
      }),
      ...answer('deskCallFacts', { saved: true }, { bridgeId }),
    },
  });
  expect(await screen.findByLabelText('Customer name')).toHaveValue('Alex');
  expect(screen.getByText('Confirm the call facts below')).toBeVisible();
  expect(screen.getByLabelText('Job postcode')).toHaveValue('NG9 2AB');
  await userEvent.selectOptions(screen.getByLabelText('Can we take this job here?'), 'clear');
  await userEvent.click(screen.getByRole('button', { name: 'Confirm call facts' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Call facts saved');
  expect(calls.find((call) => call.method === 'POST' && call.path.endsWith('/facts'))).toMatchObject({
    path: pathOf('deskCallFacts', { bridgeId }),
    body: { ...facts, fit: 'clear' },
  });
});

it('shows the same form on a call read as work we do not take', async () => {
  renderApp({
    at: '/desk/needs',
    answers: {
      ...answer('me', meAs('operator', 'Test Operator')),
      ...answer('deskExceptions', { items: [callCard({ reason: 'call_not_fit' })] }),
      ...answer('deskCalls', {
        items: [{ bridgeId, status: 'completed', facts: { ...facts, fit: 'not_fit' } }],
      }),
    },
  });
  expect(await screen.findByLabelText('Can we take this job here?')).toHaveValue('not_fit');
});

it('starts the form empty when the read no longer lists the call', async () => {
  renderApp({
    at: '/desk/needs',
    answers: {
      ...answer('me', meAs('operator', 'Test Operator')),
      ...answer('deskExceptions', { items: [callCard()] }),
      ...answer('deskCalls', { items: [] }),
    },
  });
  expect(await screen.findByLabelText('Customer name')).toHaveValue('');
});

it('shows no call form on a card of another kind, and never asks for the calls', async () => {
  const { calls } = renderApp({
    at: '/desk/needs',
    answers: {
      ...answer('me', meAs('operator', 'Test Operator')),
      ...answer('deskExceptions', {
        items: [callCard({ id: 'call_handoff_failed:x', reason: 'call_handoff_failed' })],
      }),
    },
  });
  expect(await screen.findByText(/The follow-up after a call failed to send/)).toBeVisible();
  expect(screen.queryByLabelText('Customer name')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Confirm call facts' })).toBeNull();
  expect(calls.map((call) => call.path)).not.toContain('/v1/desk/calls');
});

it('has no calls pane on a desk screen, however many calls are live', async () => {
  renderApp({
    at: '/desk/team',
    answers: {
      ...answer('me', meAs('operator', 'Test Operator')),
      ...answer('deskHome', emptyDeskHome()),
      ...answer('deskCalls', { items: [{ bridgeId, status: 'connected', facts }] }),
    },
  });
  expect(await screen.findByRole('heading', { level: 1, name: 'Team' })).toBeVisible();
  expect(screen.queryByText('Your calls')).toBeNull();
  expect(screen.queryByRole('region', { name: 'Ben\u2019s calls' })).toBeNull();
  expect(screen.queryByRole('button', { name: /^(Show|Hide)$/ })).toBeNull();
  expect(screen.queryByLabelText('Customer name')).toBeNull();
});

it('refreshes untouched call fields while preserving unsaved edits', async () => {
  const { QueryClientProvider } = await import('@tanstack/react-query');
  const { ApiProvider, createQueryClient } = await import('../api/hooks');
  const { createApiClient } = await import('../api/client');
  const { fakeApi } = await import('../test/harness');
  const { fakeSignedIn } = await import('../session/fake');
  const { CallFollowUp } = await import('./CallFacts');
  const bridgeId = '00000000-0000-4000-8000-000000000092';
  const answers = answer('deskCalls', {
    items: [{ bridgeId, status: 'completed', facts: { name: '', postcode: '', job: '', fit: 'uncertain' } }],
  });
  const cache = createQueryClient();
  const api = createApiClient({ session: fakeSignedIn(), fetch: fakeApi(answers).fetch });
  render(
    <ApiProvider value={api}>
      <QueryClientProvider client={cache}>
        <CallFollowUp bridgeId={bridgeId} />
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
