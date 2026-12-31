// @vitest-environment jsdom
/** Ben's one tap on an exception's thread: take it over, and release it (PRD.md requirement 11). */
import type { ExceptionItem } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { job, meAs, minutesAgo, NOW } from '../test/fixtures';
import { answer, DESK_CARD, renderApp } from '../test/harness';

const CONVERSATION = '00000000-0000-4000-8000-0000000000c1';
const complaint: ExceptionItem = {
  id: 'complaint:job-7',
  kind: 'complaint',
  reason: 'customer_complaint',
  job: job(7, { title: 'Reseal the bath' }),
  customerName: 'Test Customer',
  since: minutesAgo(20),
  urgency: 90,
  assignee: 'desk',
  refundedPence: 0,
};
const free = {
  conversationId: CONVERSATION,
  jobId: complaint.job!.jobId,
  control: 'desk' as const,
  held: false,
  by: null,
  since: null,
  partyId: '00000000-0000-4000-8000-0000000000d4',
  stop: null,
};
const held = {
  ...free,
  control: 'human' as const,
  held: true,
  by: 'Test Operator',
  since: NOW.toISOString(),
};
const base = {
  ...answer('me', meAs('operator', 'Test Operator')),
  ...answer('deskExceptions', { items: [complaint] }),
  ...answer(
    'deskThread',
    {
      ...free,
      messages: [
        {
          id: 'turn-bath',
          at: NOW.toISOString(),
          direction: 'inbound',
          writer: { kind: 'customer', name: 'Test' },
          body: 'The invented bath seal is leaking.',
        },
      ],
    },
    { conversationId: CONVERSATION },
  ),
};

describe('the thread on an exception', () => {
  it('takes the thread over in one tap', async () => {
    const { calls } = renderApp({
      answers: {
        ...base,
        ...answer('deskJobThread', free, { jobId: complaint.job!.jobId }),
        ...answer('deskTakeThread', { ...held, changed: true }, { conversationId: CONVERSATION }),
      },
      at: DESK_CARD,
    });
    const thread = await screen.findByLabelText('The thread');
    expect(await screen.findByRole('region', { name: 'Conversation' })).toHaveTextContent(
      'The invented bath seal is leaking.',
    );
    expect(within(thread).getByText('The desk is replying')).toBeInTheDocument();
    await userEvent.click(within(thread).getByRole('button', { name: 'Take over' }));
    expect(
      calls.some((c) => c.method === 'POST' && c.path.endsWith(`/v1/desk/threads/${CONVERSATION}/take`)),
    ).toBe(true);
  });

  it('shows who holds it, and releases it', async () => {
    const { calls } = renderApp({
      answers: {
        ...base,
        ...answer('deskJobThread', held, { jobId: complaint.job!.jobId }),
        ...answer('deskReleaseThread', { ...free, changed: true }, { conversationId: CONVERSATION }),
      },
      at: DESK_CARD,
    });
    const thread = await screen.findByLabelText('The thread');
    expect(within(thread).getByText('Test Operator holds this thread')).toBeInTheDocument();
    await userEvent.click(within(thread).getByRole('button', { name: 'Release' }));
    expect(
      calls.some((c) => c.method === 'POST' && c.path.endsWith(`/v1/desk/threads/${CONVERSATION}/release`)),
    ).toBe(true);
  });

  // HAO-952 part 4: the label says who has the chat and when the AI returns.
  it.each([
    [10, 'The AI returns if the customer waits 10 working minutes'],
    [0, 'Staff keep this chat until they release it'],
  ])('says what happens next on a chat a staff message took (%s minutes)', async (minutes, words) => {
    renderApp({
      answers: {
        ...base,
        ...answer(
          'deskJobThread',
          { ...held, returnsAfterMinutes: minutes },
          { jobId: complaint.job!.jobId },
        ),
      },
      at: DESK_CARD,
    });
    const thread = await screen.findByLabelText('The thread');
    expect(within(thread).getByText('Test Operator holds this thread')).toBeInTheDocument();
    expect(within(thread).getByText(words)).toBeInTheDocument();
  });

  it('says nothing of a return on a chat taken with Take over', async () => {
    renderApp({
      answers: { ...base, ...answer('deskJobThread', held, { jobId: complaint.job!.jobId }) },
      at: DESK_CARD,
    });
    const thread = await screen.findByLabelText('The thread');
    expect(within(thread).queryByText(/The AI returns/)).not.toBeInTheDocument();
  });

  it('shows nothing when there is no thread to hold', async () => {
    renderApp({ answers: base, at: DESK_CARD });
    expect(await screen.findByRole('heading', { name: 'Reseal the bath' })).toBeInTheDocument();
    expect(screen.queryByLabelText('The thread')).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Conversation' })).not.toBeInTheDocument();
  });

  it('shows the stop, and lifts it only once a reason is given and confirmed', async () => {
    const stopped = {
      ...free,
      stop: {
        addresses: [
          {
            identifierId: '00000000-0000-4000-8000-0000000000e1',
            kind: 'phone_e164' as const,
            value: '+447700900947',
          },
        ],
      },
    };
    const { calls } = renderApp({
      answers: {
        ...base,
        ...answer('deskJobThread', stopped, { jobId: complaint.job!.jobId }),
        ...answer('deskLiftStop', { outcome: 'lifted', lifted: 1 }, { partyId: free.partyId }),
      },
      at: DESK_CARD,
    });
    const stop = await screen.findByLabelText('The stop');
    expect(within(stop).getByText(/nothing is sent to \+447700900947/)).toBeInTheDocument();
    await userEvent.click(within(stop).getByRole('button', { name: 'Lift the stop' }));
    const confirm = within(stop).getByRole('button', { name: 'Confirm lift' });
    expect(confirm).toBeDisabled();
    await userEvent.selectOptions(within(stop).getByLabelText('Why'), 'sent_in_error');
    await userEvent.click(confirm);
    const posted = calls.find(
      (c) => c.method === 'POST' && c.path.endsWith(`/v1/desk/people/${free.partyId}/stop/lift`),
    );
    expect(posted?.body).toEqual({
      identifierIds: ['00000000-0000-4000-8000-0000000000e1'],
      reason: 'sent_in_error',
      confirmed: true,
    });
  });
});
