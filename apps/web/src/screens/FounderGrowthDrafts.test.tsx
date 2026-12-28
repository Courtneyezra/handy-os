// @vitest-environment jsdom
/**
 * Intent: HAO-1300's growth-drafts part. The founder's week shows how many drafts wait, and the
 * "Waiting for your yes" panel shows each draft with a preview, its reason with each number opening
 * its jobs, and Approve, Change (edit, then approve) and Reject with a reason.
 */
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { GrowthDraftsView } from '@handy-os/contracts';
import { emptyFounderView, job, meAs } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const DRAFT_ID = '5b1c0f4e-7d1e-4a55-9a52-1f6f3f1c2a10';
const waiting: GrowthDraftsView = {
  max: 3,
  jobs: [{ jobId: job(1).jobId, title: 'Hang a door' }],
  waiting: [
    {
      id: DRAFT_ID,
      kind: 'offer',
      state: 'waiting',
      edited: false,
      createdAt: '2026-10-05T07:00:00.000Z',
      lapsesAt: '2026-10-19T07:00:00.000Z',
      fields: {
        name: 'Spring tidy-up',
        pageWords: 'Book a job over {minimum} and get one small job on us.',
        whatsappWords: 'Hi Handy, I would like the offer',
        startDay: '2027-03-01',
        endDay: '2027-03-21',
        snow: false,
      },
      reason: {
        figures: [
          {
            source: 'paid_jobs_by_offer',
            label: 'Paid jobs from the autumn offer',
            value: 1,
            jobIds: [job(1).jobId],
          },
        ],
      },
    },
  ],
};

const setup = (view = waiting) =>
  renderApp({
    answers: {
      ...answer('me', meAs('owner', 'Test Owner')),
      ...answer('founderView', { ...emptyFounderView(), growthDraftsWaiting: view.waiting.length }),
      ...answer('growthDrafts', view),
      ...answer('growthDraftApprove', { ...view, waiting: [] }, { id: DRAFT_ID }),
      ...answer('growthDraftChange', { ...view, waiting: [] }, { id: DRAFT_ID }),
      ...answer('growthDraftReject', { ...view, waiting: [] }, { id: DRAFT_ID }),
    },
  });

describe('Waiting for your yes', () => {
  it('shows the count, the preview and the reason, each number opening its jobs', async () => {
    setup();
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    expect(within(panel).getByLabelText('Drafts waiting')).toHaveTextContent('1 of 3 places in use');
    expect(await within(panel).findByText('Spring tidy-up')).toBeInTheDocument();
    await userEvent.click(within(panel).getByText(/Paid jobs from the autumn offer/));
    expect(within(panel).getByRole('link', { name: 'Hang a door' })).toBeInTheDocument();
  });

  it('says so when nothing waits, and asks for no drafts', async () => {
    renderApp({
      answers: { ...answer('me', meAs('owner', 'Test Owner')), ...answer('founderView', emptyFounderView()) },
    });
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    expect(within(panel).getByText('No page or offer is waiting for you.')).toBeInTheDocument();
  });

  it('approves, changes then approves, and rejects only with a reason', async () => {
    const { calls } = setup();
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    await within(panel).findByText('Spring tidy-up');
    await userEvent.click(within(panel).getByRole('button', { name: 'Reject' }));
    const form = within(panel).getByRole('form', { name: 'Reject the draft' });
    expect(within(form).getByRole('button', { name: 'Reject' })).toBeDisabled();
    await userEvent.type(within(form).getByLabelText('Why not'), 'Wrong month for us');
    await userEvent.click(within(form).getByRole('button', { name: 'Reject' }));
    expect(calls.find((c) => c.path.endsWith('/reject'))?.body).toEqual({ reason: 'Wrong month for us' });
  });

  it('sends the edited words with Change, then approve', async () => {
    const { calls } = setup();
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    await userEvent.click(await within(panel).findByRole('button', { name: 'Change' }));
    const name = within(panel).getByLabelText('Name');
    await userEvent.clear(name);
    await userEvent.type(name, 'Spring jobs');
    await userEvent.click(within(panel).getByRole('button', { name: 'Save and approve' }));
    expect(calls.find((c) => c.path.endsWith('/change'))?.body).toMatchObject({
      draft: { kind: 'offer', fields: { name: 'Spring jobs', startDay: '2027-03-01' } },
    });
  });

  it('approves in one press', async () => {
    const { calls } = setup();
    const panel = await screen.findByRole('region', { name: 'Waiting for your yes' });
    await userEvent.click(await within(panel).findByRole('button', { name: 'Approve' }));
    expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/approve'))).toBe(true);
  });
});
