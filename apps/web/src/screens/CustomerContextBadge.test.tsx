// @vitest-environment jsdom
/**
 * Ben sees what the desk read of the customer's situation on the job, with the customer's own words,
 * and marks it right, or wrong with what it should have read (the segmentation design, slice 1). A
 * handyman never sees it.
 */
import type { CustomerContextView } from '@handy-os/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { job, meAs, NOW, sheet } from '../test/fixtures';
import { answer, refusal, renderApp, type Call } from '../test/harness';

const scoping = job(12, { title: 'Fix the bathroom fan', stage: 'scoping' });
const at = `/jobs/${scoping.jobId}`;
const markPath = `/v1/desk/jobs/${scoping.jobId}/context/mark`;

const read: CustomerContextView = {
  caseFileId: '00000000-0000-4000-8000-0000000000f2',
  reading: {
    n: 2,
    property: 'landlord',
    propertyBand: 'high',
    need: 'none',
    needBand: 'low',
    at: NOW.toISOString(),
  },
  evidence: [
    {
      kind: 'says_lets_property',
      value: true,
      quote: 'my tenant says the fan has stopped',
      confidence: 0.95,
    },
    { kind: 'company_email_domain', value: true, quote: null, confidence: 1 },
  ],
  mark: null,
};

const answers = (view: CustomerContextView | null = read, more = {}) => ({
  ...answer('me', meAs('operator', 'Test Operator')),
  ...answer('jobSheet', sheet({ viewer: 'desk', job: scoping }), { jobId: scoping.jobId }),
  ...answer('deskJobContext', view, { jobId: scoping.jobId }),
  ...more,
});
const posted = (calls: Call[]) => calls.filter((c) => c.method === 'POST' && c.path.endsWith(markPath));

describe("the customer context on Ben's case view", () => {
  it('shows the reading with the evidence, and marks it right', async () => {
    const { calls } = renderApp({
      answers: answers(
        read,
        answer(
          'deskMarkContext',
          { ...read, mark: { verdict: 'right', at: NOW.toISOString() } },
          { jobId: scoping.jobId },
        ),
      ),
      at,
    });
    const badge = await screen.findByLabelText('Customer context');
    expect(badge).toHaveTextContent('Landlord');
    expect(badge).toHaveTextContent('never changes the price');
    const evidence = within(badge).getByLabelText('What it read');
    expect(evidence).toHaveTextContent('“my tenant says the fan has stopped”');
    expect(evidence).toHaveTextContent('Writes from a company email');
    await userEvent.click(within(badge).getByRole('button', { name: 'Right' }));
    expect(posted(calls)[0]?.body).toEqual({ reading: 2, verdict: 'right' });
  });

  it('marks it wrong with what it should have read', async () => {
    const { calls } = renderApp({
      answers: answers(
        read,
        answer(
          'deskMarkContext',
          { ...read, mark: { verdict: 'wrong', at: NOW.toISOString() } },
          { jobId: scoping.jobId },
        ),
      ),
      at,
    });
    const badge = await screen.findByLabelText('Customer context');
    await userEvent.click(within(badge).getByRole('button', { name: 'Wrong' }));
    await userEvent.selectOptions(within(badge).getByLabelText('Whose property'), 'own_home');
    await userEvent.selectOptions(within(badge).getByLabelText('What matters most'), 'urgent');
    await userEvent.click(within(badge).getByRole('button', { name: 'Save' }));
    expect(posted(calls)[0]?.body).toEqual({
      reading: 2,
      verdict: 'wrong',
      property: 'own_home',
      need: 'urgent',
    });
  });

  it('keeps the correction bound to its original reading across polling and resets on cancel', async () => {
    const responses = answers(read, { [`POST ${markPath}`]: refusal(409, 'reading_moved_on') });
    const { calls } = renderApp({ answers: responses, at });
    const badge = await screen.findByLabelText('Customer context');
    await userEvent.click(within(badge).getByRole('button', { name: 'Wrong' }));
    await userEvent.selectOptions(within(badge).getByLabelText('Whose property'), 'own_home');
    Object.assign(
      responses,
      answer(
        'deskJobContext',
        {
          ...read,
          reading: { ...read.reading!, n: 3, property: 'business_premises', need: 'urgent' },
        },
        { jobId: scoping.jobId },
      ),
    );
    await waitFor(
      () => expect(within(badge).getByText('Urgent', { selector: ':not(option)' })).toBeInTheDocument(),
      { timeout: 35_000 },
    );
    expect(within(badge).getByLabelText('What matters most')).toHaveValue('none');
    await userEvent.click(within(badge).getByRole('button', { name: 'Save' }));
    expect(posted(calls)[0]?.body).toEqual({
      reading: 2,
      verdict: 'wrong',
      property: 'own_home',
      need: 'none',
    });
    await within(badge).findByRole('alert');
    await userEvent.click(within(badge).getByRole('button', { name: 'Cancel' }));
    await userEvent.click(within(badge).getByRole('button', { name: 'Wrong' }));
    expect(within(badge).getByLabelText('Whose property')).toHaveValue('business_premises');
    expect(within(badge).getByLabelText('What matters most')).toHaveValue('urgent');
  }, 45_000);

  it('says when the reading moved on before the mark landed', async () => {
    renderApp({ answers: answers(read, { [`POST ${markPath}`]: refusal(409, 'reading_moved_on') }), at });
    const badge = await screen.findByLabelText('Customer context');
    await userEvent.click(within(badge).getByRole('button', { name: 'Right' }));
    expect(await within(badge).findByRole('alert')).toHaveTextContent('The reading changed');
  });

  it('shows his mark once he has made it', async () => {
    renderApp({ answers: answers({ ...read, mark: { verdict: 'right', at: NOW.toISOString() } }), at });
    const badge = await screen.findByLabelText('Customer context');
    expect(within(badge).getByRole('status')).toHaveTextContent('Marked right.');
    expect(within(badge).queryByRole('button', { name: 'Right' })).not.toBeInTheDocument();
  });

  it('shows nothing before a reading, and nothing to a handyman', async () => {
    renderApp({ answers: answers({ ...read, reading: null, evidence: [] }), at });
    expect(await screen.findByRole('region', { name: 'The customer' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Customer context')).not.toBeInTheDocument();

    renderApp({
      answers: {
        ...answers(),
        ...answer('me', meAs('contractor')),
        ...answer('jobSheet', sheet({ viewer: 'assigned', job: scoping }), { jobId: scoping.jobId }),
      },
      at,
    });
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Fix the bathroom fan' }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Customer context')).not.toBeInTheDocument();
  });
});
