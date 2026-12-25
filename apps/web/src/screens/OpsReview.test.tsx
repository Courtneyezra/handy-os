// @vitest-environment jsdom
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import type { ReviewCaseView, ReviewSampleView } from '@handy-os/contracts';
import { meAs } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const caseFileId = '00000000-0000-4000-8000-000000000501';
const conversationId = '00000000-0000-4000-8000-000000000503';
const eventId = '00000000-0000-4000-8000-000000000502';

const sample: ReviewSampleView = {
  sample: 50,
  threads: [
    {
      caseFileId,
      jobId: null,
      firstDecidedAt: '2026-10-05T09:00:00.000Z',
      decisions: 1,
      reviewed: 0,
      failures: 0,
      segment: 'plumbing_minor',
    },
  ],
};

const thread: ReviewCaseView = {
  caseFileId,
  conversationId,
  jobId: null,
  decisions: [
    {
      eventId,
      agent: 'lead',
      action: 'send_message',
      tool: 'send_message',
      rationale: 'The tap type is unknown; one question asks for a photo.',
      autonomyLevel: 'auto',
      decidedAt: '2026-10-05T09:00:00.000Z',
      verdict: 'unreviewed',
      reviewedAt: null,
      highSeverity: false,
      tags: [],
    },
  ],
};

it("lets the founder read a thread's decisions after the fact and record a tagged verdict", async () => {
  const { calls } = renderApp({
    at: '/desk/review',
    answers: {
      ...answer('me', meAs('owner')),
      ...answer('opsReview', sample),
      ...answer('opsReviewCase', thread, { caseFileId }),
      ...answer(
        'deskThread',
        {
          conversationId,
          jobId: null,
          control: 'desk',
          held: false,
          by: null,
          since: null,
          partyId: '00000000-0000-4000-8000-0000000000d4',
          stop: null,
          messages: [
            {
              id: 'turn-1',
              at: '2026-10-05T09:00:00.000Z',
              direction: 'inbound',
              writer: { kind: 'customer', name: 'Test' },
              body: 'My tap keeps dripping.',
            },
            {
              id: 'turn-2',
              at: '2026-10-05T09:01:00.000Z',
              direction: 'outbound',
              writer: { kind: 'agent', name: 'Handy' },
              body: 'Can you send a photo of the tap?',
            },
          ],
        },
        { conversationId },
      ),
      ...answer('opsReviewDecision', { reviewEventId: eventId, demoted: true }, { eventId }),
    },
  });
  await userEvent.click(await screen.findByRole('button', { name: /plumbing_minor · 0 of 1 reviewed/ }));
  const decision = await screen.findByRole('listitem', { name: 'send_message at 2026-10-05T09:00:00.000Z' });
  expect(decision).toHaveTextContent('The tap type is unknown; one question asks for a photo.');
  expect(decision).toHaveTextContent('Not reviewed');
  expect(await screen.findByText('My tap keeps dripping.')).toBeVisible();
  expect(await screen.findByText('Can you send a photo of the tap?')).toBeVisible();
  await userEvent.click(within(decision).getByRole('checkbox', { name: 'too many questions' }));
  await userEvent.click(within(decision).getByRole('checkbox', { name: 'High severity' }));
  await userEvent.click(within(decision).getByRole('button', { name: 'Wrong' }));
  expect(await within(decision).findByRole('status')).toHaveTextContent(
    'The action was moved down the ladder.',
  );
  expect(calls.find((call) => call.method === 'POST')).toMatchObject({
    path: expect.stringContaining(`/v1/ops/review/decisions/${eventId}`),
    body: { verdict: 'rejected', highSeverity: true, tags: ['too_many_questions'] },
  });
});

it('says when there is nothing to review yet', async () => {
  renderApp({
    at: '/desk/review',
    answers: { ...answer('me', meAs('owner')), ...answer('opsReview', { sample: 50, threads: [] }) },
  });
  expect(await screen.findByText('No threads to review yet')).toBeInTheDocument();
});

it('lets the founder pull up unreviewed threads of one action', async () => {
  const more: ReviewSampleView = {
    sample: 100,
    threads: [{ ...sample.threads[0]!, segment: 'fencing', decisions: 2 }],
  };
  const { calls } = renderApp({
    at: '/desk/review',
    answers: {
      ...answer('me', meAs('owner')),
      ...answer('opsReview', { sample: 50, threads: [] }),
      ...answer('opsLadder', {
        rungs: [
          {
            action: 'propose_close',
            segment: null,
            level: 'approve',
            launchLevel: 'approve',
            decisions: 3,
            reviewed: 1,
            agreementRate: null,
            uneditedRate: null,
            editRate: null,
            rejectRate: null,
            approvalMinutesMedian: null,
            highSeverityFailures: 0,
            toward: { reviewed: 1, of: 100, scope: 'pooled' },
            promotion: { holds: false, reason: '1 of 100 consecutive reviewed cases' },
            canPromote: false,
            canDemote: true,
          },
          {
            action: 'quote.auto_send',
            segment: null,
            level: 'approve',
            launchLevel: 'approve',
            decisions: 5,
            reviewed: 5,
            agreementRate: null,
            uneditedRate: null,
            editRate: null,
            rejectRate: null,
            approvalMinutesMedian: null,
            highSeverityFailures: 0,
            promotion: { holds: false, reason: 'Promoted one catalogue item at a time' },
            canPromote: false,
            canDemote: true,
          },
        ],
      }),
      ...answer('opsReviewAction', more, { action: 'propose_close' }),
    },
  });
  // An action whose all-categories row has no pooled count (catalogue auto-send) is not offered.
  expect(await screen.findByRole('option', { name: 'propose_close' })).toBeVisible();
  expect(screen.queryByRole('option', { name: 'quote.auto_send' })).toBeNull();
  await userEvent.selectOptions(await screen.findByLabelText('Action'), 'propose_close');
  expect(await screen.findByRole('button', { name: /fencing · 0 of 2 reviewed/ })).toBeVisible();
  expect(calls.some((call) => call.path.includes('/v1/ops/review/action/propose_close'))).toBe(true);
});

it("lets Ben's operator open Review without the founder's other tools", async () => {
  renderApp({
    at: '/desk/review',
    answers: { ...answer('me', meAs('operator')), ...answer('opsReview', sample) },
  });
  expect(await screen.findByRole('button', { name: /plumbing_minor · 0 of 1 reviewed/ })).toBeVisible();
});
