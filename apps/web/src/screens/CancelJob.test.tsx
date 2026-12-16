// @vitest-environment jsdom
/**
 * "Cancel this job" on Ben's job page: a job we cannot do is cancelled before its work starts, and
 * the customer gets back what they paid and have not had back at once, as the Handy Guarantee promises. Ben reads
 * what one press does before it is sent. A handyman is never shown it.
 */
import type { JobCancelView } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { pathOf } from '../api/client';
import { job, meAs, sheet } from '../test/fixtures';
import { answer, refusal, renderApp, type Answers } from '../test/harness';

const booked = (cancel: JobCancelView | null = { refundPence: 32_000, refundedPence: 0 }) =>
  sheet({
    viewer: 'desk',
    job: job(1, { title: 'Re-grout the bathroom tiles', stage: 'scheduled' }),
    cancel,
  });
const JOB_ID = booked().job.jobId;
const CANCEL = pathOf('deskCancelJob', { jobId: JOB_ID });

const open = (body = booked(), more: Answers = {}, role: 'operator' | 'contractor' = 'operator') =>
  renderApp({
    at: `/jobs/${JOB_ID}`,
    answers: { ...answer('me', meAs(role)), ...answer('jobSheet', body, { jobId: JOB_ID }), ...more },
  });
const panel = () => screen.findByRole('region', { name: 'Cancel this job' });
const confirmGroup = (cancel: HTMLElement) =>
  within(cancel).getByRole('group', { name: 'Confirm the cancel' });
const posts = (calls: { path: string; method: string; body?: unknown }[]) =>
  calls.filter((call) => call.method === 'POST' && call.path === CANCEL).map((call) => call.body);

async function cancelIt(cancel: HTMLElement) {
  await userEvent.click(within(cancel).getByRole('button', { name: 'Cancel this job' }));
  await userEvent.click(within(confirmGroup(cancel)).getByRole('button', { name: 'Cancel this job' }));
}

describe('Cancel this job', () => {
  it('refunds everything paid once Ben has read what one press does, and not before', async () => {
    const { calls } = open(
      booked(),
      answer('deskCancelJob', { jobId: JOB_ID, refund: 'refunded', refundPence: 32_000 }, { jobId: JOB_ID }),
    );
    const cancel = await panel();
    expect(cancel).toHaveTextContent('The customer gets back everything they paid, £320.00');

    await userEvent.click(within(cancel).getByRole('button', { name: 'Cancel this job' }));
    // Nothing is sent until he confirms, and he can still leave it.
    const confirm = confirmGroup(cancel);
    expect(confirm).toHaveTextContent('The job is closed as cancelled. This cannot be undone.');
    expect(confirm).toHaveTextContent('Test Handyman is told he does not need to go');
    expect(confirm).toHaveTextContent(
      'Everything the customer paid, £320.00, is refunded at once to the card they paid with.',
    );
    expect(confirm).toHaveTextContent('The customer is texted that we have had to cancel.');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Leave it' }));
    expect(within(cancel).queryByRole('group', { name: 'Confirm the cancel' })).not.toBeInTheDocument();
    expect(posts(calls)).toEqual([]);

    await cancelIt(cancel);
    expect(await within(cancel).findByRole('status')).toHaveTextContent(
      "Cancelled. £320.00 is refunded to the customer's card.",
    );
    expect(posts(calls)).toEqual([{}]);
  });

  it('says when the refund is left on his list, when nothing was paid, and when the cancel is refused', async () => {
    const unconfirmed = open(
      booked(),
      answer(
        'deskCancelJob',
        { jobId: JOB_ID, refund: 'on_your_list', refundPence: 32_000 },
        { jobId: JOB_ID },
      ),
    );
    let cancel = await panel();
    await cancelIt(cancel);
    expect(await within(cancel).findByRole('status')).toHaveTextContent(
      'Cancelled, but the payment provider has not confirmed the refund of £320.00. It is on your list, with the reason.',
    );
    unconfirmed.unmount();

    const unpaid = open(
      booked({ refundPence: 0, refundedPence: 0 }),
      answer('deskCancelJob', { jobId: JOB_ID, refund: 'nothing_paid', refundPence: 0 }, { jobId: JOB_ID }),
    );
    cancel = await panel();
    expect(cancel).toHaveTextContent('The customer has paid nothing yet.');
    await userEvent.click(within(cancel).getByRole('button', { name: 'Cancel this job' }));
    expect(confirmGroup(cancel)).toHaveTextContent('Nothing has been paid, so nothing is refunded.');
    await userEvent.click(within(confirmGroup(cancel)).getByRole('button', { name: 'Cancel this job' }));
    expect(await within(cancel).findByRole('status')).toHaveTextContent(
      'Cancelled. Nothing had been paid, so there is nothing to refund.',
    );
    unpaid.unmount();

    open(booked(), { [`POST ${CANCEL}`]: refusal(409, 'not_cancellable') });
    cancel = await panel();
    await cancelIt(cancel);
    expect(await within(cancel).findByRole('alert')).toHaveTextContent(
      'It can no longer be cancelled here: the work has started, or the job is over.',
    );
  });

  // Intent: HAO-453 review, a refund given before the cancel is not promised again, and is not told
  // as nothing having been paid.
  it('promises only the rest of what was paid after an earlier refund, and nothing once all of it went back', async () => {
    const part = open(
      booked({ refundPence: 22_000, refundedPence: 10_000 }),
      answer('deskCancelJob', { jobId: JOB_ID, refund: 'refunded', refundPence: 22_000 }, { jobId: JOB_ID }),
    );
    let cancel = await panel();
    expect(cancel).toHaveTextContent('The customer gets back the rest of what they paid, £220.00');
    await userEvent.click(within(cancel).getByRole('button', { name: 'Cancel this job' }));
    expect(confirmGroup(cancel)).toHaveTextContent(
      'The rest of what the customer paid, £220.00, is refunded at once to the card they paid with. £100.00 was refunded before.',
    );
    part.unmount();

    open(
      booked({ refundPence: 0, refundedPence: 32_000 }),
      answer(
        'deskCancelJob',
        { jobId: JOB_ID, refund: 'already_refunded', refundPence: 0 },
        { jobId: JOB_ID },
      ),
    );
    cancel = await panel();
    expect(cancel).toHaveTextContent('What the customer paid has already been refunded.');
    await userEvent.click(within(cancel).getByRole('button', { name: 'Cancel this job' }));
    expect(confirmGroup(cancel)).toHaveTextContent(
      'What the customer paid has already been refunded, so nothing more is refunded.',
    );
    await userEvent.click(within(confirmGroup(cancel)).getByRole('button', { name: 'Cancel this job' }));
    expect(await within(cancel).findByRole('status')).toHaveTextContent(
      'Cancelled. What the customer paid had already been refunded, so there is nothing more to refund.',
    );
  });

  it('is not on a job that can no longer be cancelled, nor on a handyman’s own job sheet', async () => {
    const started = open(booked(null));
    expect(await screen.findByRole('region', { name: 'For Ben' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Cancel this job' })).not.toBeInTheDocument();
    started.unmount();

    open(
      sheet({ job: job(1, { stage: 'scheduled' }), cancel: { refundPence: 32_000, refundedPence: 0 } }),
      {},
      'contractor',
    );
    expect(await screen.findByRole('region', { name: 'The visit' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Cancel this job' })).not.toBeInTheDocument();
  });
});
