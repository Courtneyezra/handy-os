// @vitest-environment jsdom
/** The one job page: the quote to check, then the sheet, all at /jobs/:jobId. */
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { assigned, handymanQuote, job, meAs, sheet } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const ME = answer('me', meAs('contractor', 'Test Handyman'));
const JOB = job(1, { title: 'Hang three internal doors' }).jobId;
const at = `/jobs/${JOB}`;

const work = (over: Record<string, unknown> = {}) =>
  answer('handymanWork', { offers: [], toApprove: [], quoted: [], booked: [], ...over });

describe('the job page, once the job is his', () => {
  it('opens a job with a draft quote on the quote check', async () => {
    const quoted = assigned(1, { title: 'Hang three internal doors' });
    renderApp({
      at,
      answers: {
        ...ME,
        ...work({ offers: [], toApprove: [quoted] }),
        ...answer('handymanQuote', handymanQuote(JOB), { jobId: JOB }),
        ...answer('jobSheet', sheet(), { jobId: JOB }),
      },
    });
    expect(await screen.findByRole('slider', { name: 'Time for Replace the tap cartridge' })).toHaveAttribute(
      'aria-valuetext',
      'Not set',
    );
  });

  it('leaves a booked job on the sheet, with its address', async () => {
    renderApp({
      at,
      answers: {
        ...ME,
        ...work({ offers: [] }),
        ...answer('handymanQuote', handymanQuote(JOB, { editable: false, status: 'approved' }), {
          jobId: JOB,
        }),
        ...answer('jobSheet', sheet({ job: job(1, { stage: 'scheduled' }) }), { jobId: JOB }),
      },
    });
    expect(await screen.findByRole('region', { name: 'The visit' })).toHaveTextContent('3 Example Road');
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
  });

  it('leaves the desk on the sheet, and does not ask for the handyman’s work', async () => {
    const { calls } = renderApp({
      at,
      answers: {
        ...answer('me', meAs('operator')),
        ...answer('jobSheet', sheet({ viewer: 'desk' }), { jobId: JOB }),
      },
    });
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Re-grout the bathroom tiles' }),
    ).toBeInTheDocument();
    expect(calls.map((call) => call.path)).not.toContain('/v1/handyman/work');
  });

  it('still opens the quote at its old address', async () => {
    renderApp({
      at: `${at}/quote`,
      answers: { ...ME, ...answer('handymanQuote', handymanQuote(JOB), { jobId: JOB }) },
    });
    expect(await screen.findByRole('slider', { name: 'Time for Replace the tap cartridge' })).toHaveAttribute(
      'aria-valuetext',
      'Not set',
    );
  });
});
