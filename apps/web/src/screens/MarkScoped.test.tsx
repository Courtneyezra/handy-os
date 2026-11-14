// @vitest-environment jsdom
/**
 * Ben marks a case scoped (PRD.md requirement 12) from the held card and from the job, after
 * confirming; and he takes any customer's thread from the job and from All jobs (PRD.md
 * requirement 11, non-negotiable 7).
 */
import type { ExceptionItem } from '@handy-os/contracts';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { job, meAs, minutesAgo, NOW, sheet } from '../test/fixtures';
import { answer, fakeApi, refusal, renderApp, type Call } from '../test/harness';

import { QueryClientProvider } from '@tanstack/react-query';
import { ApiProvider, createQueryClient } from '../api/hooks';
import { createApiClient } from '../api/client';
import { MarkScoped } from './MarkScoped';

const CONVERSATION = '00000000-0000-4000-8000-0000000000c2';
const scoping = job(11, { title: 'Fix the leaking kitchen tap', stage: 'scoping' });
const heldCase: ExceptionItem = {
  id: 'held:communication:unresolved_hold:item-1',
  kind: 'held',
  reason: 'communication_unresolved_hold',
  job: scoping,
  customerName: 'Sam Example',
  since: minutesAgo(15),
  urgency: 60,
  assignee: 'desk',
};
const free = {
  partyId: '00000000-0000-4000-8000-0000000000d4',
  stop: null,
  conversationId: CONVERSATION,
  jobId: scoping.jobId,
  control: 'desk' as const,
  held: false,
  by: null,
  since: null,
};
const marked = {
  caseFileId: '00000000-0000-4000-8000-0000000000f1',
  jobId: scoping.jobId,
  changed: true,
  at: NOW.toISOString(),
};
const markPath = `/v1/desk/jobs/${scoping.jobId}/scoped`;
const posted = (calls: Call[], path: string) =>
  calls.some((c) => c.method === 'POST' && c.path.endsWith(path));

const desk = (items: ExceptionItem[], more = {}) => ({
  ...answer('me', meAs('operator', 'Test Operator')),
  ...answer('deskExceptions', { items }),
  ...more,
});

describe('marking a held case scoped', () => {
  it('asks Ben to confirm, then marks it and says the quote is being drafted', async () => {
    const { calls } = renderApp({
      answers: desk([heldCase], answer('deskMarkScoped', marked, { jobId: scoping.jobId })),
      at: '/desk/needs',
    });
    const gate = await screen.findByLabelText('The scoping gate');
    await userEvent.click(within(gate).getByRole('button', { name: 'Mark scoped' }));
    expect(gate).toHaveTextContent('nothing more is asked of the customer');
    await userEvent.click(within(gate).getByRole('button', { name: 'Cancel' }));
    expect(posted(calls, markPath)).toBe(false);

    await userEvent.click(within(gate).getByRole('button', { name: 'Mark scoped' }));
    await userEvent.click(within(gate).getByRole('button', { name: 'Yes, mark scoped' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Marked scoped. The quote is being drafted.');
    expect(posted(calls, markPath)).toBe(true);
  });

  it('says why a mark was refused', async () => {
    renderApp({
      answers: desk([heldCase], { [`POST ${markPath}`]: refusal(409, 'needs_type_and_location') }),
      at: '/desk/needs',
    });
    const gate = await screen.findByLabelText('The scoping gate');
    await userEvent.click(within(gate).getByRole('button', { name: 'Mark scoped' }));
    await userEvent.click(within(gate).getByRole('button', { name: 'Yes, mark scoped' }));
    expect(await within(gate).findByRole('alert')).toHaveTextContent(
      'The case needs the job type and the location before it can be quoted.',
    );
    expect(within(gate).getByRole('button', { name: 'Mark scoped' })).toBeInTheDocument();
  });

  it('offers no mark once the job is past scoping', async () => {
    renderApp({ answers: desk([{ ...heldCase, job: { ...scoping, stage: 'quoted' } }]), at: '/desk/needs' });
    expect(await screen.findByRole('heading', { name: 'Fix the leaking kitchen tap' })).toBeInTheDocument();
    expect(screen.queryByLabelText('The scoping gate')).not.toBeInTheDocument();
  });
});

describe('the customer on the job, for Ben', () => {
  const at = `/jobs/${scoping.jobId}`;
  const jobAnswers = (role: 'operator' | 'owner' = 'operator') => ({
    ...answer('me', meAs(role, 'Test Operator')),
    ...answer('jobSheet', sheet({ viewer: 'desk', job: scoping }), { jobId: scoping.jobId }),
    ...answer('deskJobThread', free, { jobId: scoping.jobId }),
    ...answer('deskThread', { ...free, messages: [] }, { conversationId: CONVERSATION }),
    ...answer(
      'deskTakeThread',
      { ...free, control: 'human', held: true, by: 'Test Operator', since: NOW.toISOString(), changed: true },
      { conversationId: CONVERSATION },
    ),
    ...answer('deskMarkScoped', marked, { jobId: scoping.jobId }),
  });

  it('takes the thread over and marks the case scoped from the job page', async () => {
    const { calls } = renderApp({ answers: jobAnswers(), at });
    const customer = await screen.findByRole('region', { name: 'The customer' });
    const thread = await within(customer).findByLabelText('The thread');
    expect(thread).toHaveTextContent('The desk is replying');
    await userEvent.click(within(thread).getByRole('button', { name: 'Take over' }));
    expect(posted(calls, `/v1/desk/threads/${CONVERSATION}/take`)).toBe(true);

    const gate = within(customer).getByLabelText('The scoping gate');
    await userEvent.click(within(gate).getByRole('button', { name: 'Mark scoped' }));
    await userEvent.click(within(gate).getByRole('button', { name: 'Yes, mark scoped' }));
    expect(await within(customer).findByRole('status')).toHaveTextContent('Marked scoped');
    expect(posted(calls, markPath)).toBe(true);
  });

  it('is not offered to a handyman', async () => {
    renderApp({
      answers: {
        ...jobAnswers(),
        ...answer('me', meAs('contractor')),
        ...answer('jobSheet', sheet({ viewer: 'assigned', job: scoping }), { jobId: scoping.jobId }),
      },
      at,
    });
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Fix the leaking kitchen tap' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'The customer' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('The scoping gate')).not.toBeInTheDocument();
  });
});

describe('taking a thread from All jobs', () => {
  it('shows who holds each job’s thread and takes it in one tap', async () => {
    const { calls } = renderApp({
      answers: {
        ...answer('me', meAs('operator', 'Test Operator')),
        ...answer('deskJobs', {
          jobs: [
            {
              ...scoping,
              customerPartyId: '00000000-0000-4000-8000-000000000800',
              customerName: 'Sam Example',
              leadName: null,
            },
          ],
        }),
        ...answer('deskJobThread', free, { jobId: scoping.jobId }),
        ...answer(
          'deskTakeThread',
          {
            ...free,
            control: 'human',
            held: true,
            by: 'Test Operator',
            since: NOW.toISOString(),
            changed: true,
          },
          { conversationId: CONVERSATION },
        ),
      },
      at: '/desk/jobs',
    });
    const thread = await screen.findByLabelText('The thread');
    expect(thread).toHaveTextContent('The desk is replying');
    expect(screen.queryByRole('region', { name: 'Conversation' })).not.toBeInTheDocument();
    await userEvent.click(within(thread).getByRole('button', { name: 'Take over' }));
    expect(posted(calls, `/v1/desk/threads/${CONVERSATION}/take`)).toBe(true);
  });
});

it('offers another mark when a refreshed case has reopened', async () => {
  const queries = createQueryClient();
  const params = { jobId: scoping.jobId };
  const answers = {
    ...answer('deskJobThread', { ...free, scopedAt: null }, params),
    ...answer('deskMarkScoped', marked, params),
  };
  const api = fakeApi(answers);
  const client = createApiClient({
    session: { businessId: CONVERSATION, getToken: async () => 'test' },
    fetch: async (input, init) => {
      if (init?.method === 'POST')
        Object.assign(answers, answer('deskJobThread', { ...free, scopedAt: marked.at }, params));
      return api.fetch(input, init);
    },
  });
  const control = (stage: 'scoping' | 'quoted') => (
    <QueryClientProvider client={queries}>
      <ApiProvider value={client}>
        <MarkScoped key={scoping.jobId} jobId={scoping.jobId} stage={stage} />
      </ApiProvider>
    </QueryClientProvider>
  );
  const view = render(control('scoping'));
  await userEvent.click(screen.getByRole('button', { name: 'Mark scoped' }));
  await userEvent.click(screen.getByRole('button', { name: 'Yes, mark scoped' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Marked scoped');
  Object.assign(answers, answer('deskJobThread', { ...free, scopedAt: null }, params));
  await queries.invalidateQueries({ queryKey: ['deskJobThread'] });
  expect(await screen.findByRole('button', { name: 'Mark scoped' })).toBeInTheDocument();
  view.rerender(control('quoted'));
  await waitFor(() => expect(screen.queryByLabelText('The scoping gate')).not.toBeInTheDocument());
  view.rerender(control('scoping'));
  expect(screen.getByRole('button', { name: 'Mark scoped' })).toBeInTheDocument();
});
