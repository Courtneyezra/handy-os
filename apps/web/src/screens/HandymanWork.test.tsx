// @vitest-environment jsdom
/** The handyman's list: offers, to approve, quoted, booked. */
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { assigned, job, meAs, minutesAgo, offerCard, sheet } from '../test/fixtures';
import { answer, refusal, renderApp } from '../test/harness';

const ME = answer('me', meAs('contractor', 'Test Handyman'));
const section = (name: string) => screen.getByRole('region', { name });

describe('the handyman’s list', () => {
  it('puts each job where he deals with it: offered, to approve, quoted, booked', async () => {
    renderApp({
      answers: {
        ...ME,
        ...answer('handymanWork', {
          offers: [offerCard(1, { job: job(1, { title: 'Hang three internal doors' }) })],
          toApprove: [
            assigned(2, {
              title: 'Fix the dripping kitchen tap',
              estimatedMinutes: 90,
              photoCount: 1,
              materialCount: 0,
            }),
          ],
          quoted: [assigned(3, { title: 'Re-grout the bathroom tiles' })],
          booked: [assigned(4, { title: 'Fit a new kitchen worktop' })],
        }),
      },
    });
    expect(await screen.findByText('1 offer waiting for your answer.')).toBeInTheDocument();

    const offer = within(section('Offers')).getByRole('listitem');
    expect(offer).toHaveTextContent('Hang three internal doors');
    // The clock stands at 11:00 in Nottingham; the offer runs out twenty minutes on.
    expect(offer).toHaveTextContent('Yours for 20 more minutes');
    expect(offer).toHaveTextContent('Nottingham NG2');
    expect(offer).toHaveTextContent('4h');
    expect(offer).toHaveTextContent('2 photos');
    expect(offer).toHaveTextContent('2 materials');
    expect(offer).toHaveTextContent('About 2 miles from you');
    // Before the job is his, nothing says whose home it is.
    expect(offer).not.toHaveTextContent('Test Customer');

    const toApprove = within(section('To approve')).getByRole('listitem');
    expect(toApprove).toHaveTextContent('Fix the dripping kitchen tap');
    expect(within(toApprove).getByRole('link')).toHaveAttribute(
      'href',
      '/jobs/00000000-0000-4000-8000-000000000002/quote',
    );
    expect(toApprove).toHaveTextContent('For Test Customer');
    expect(toApprove).toHaveTextContent('1h 30m');
    expect(toApprove).toHaveTextContent('1 photo');
    expect(toApprove).not.toHaveTextContent('material');
    expect(within(section('Quoted')).getByRole('listitem')).toHaveTextContent('Re-grout the bathroom tiles');
    expect(within(section('Booked')).getByRole('listitem')).toHaveTextContent('Fit a new kitchen worktop');
  });

  it('never asks him for a price, and offers no control this slice has not built', async () => {
    renderApp({
      answers: {
        ...ME,
        ...answer('handymanWork', {
          offers: [offerCard(1)],
          toApprove: [assigned(2)],
          quoted: [],
          booked: [],
        }),
      },
    });
    await screen.findByText('1 offer waiting for your answer.');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Sign out']);
    expect(document.body).not.toHaveTextContent('£');
  });

  it('shows an out-of-hours offer as paused, with its working time left and not the hours until morning', async () => {
    renderApp({
      answers: {
        ...ME,
        ...answer('handymanWork', {
          offers: [
            offerCard(1, {
              offeredAt: minutesAgo(0),
              expiresAt: minutesAgo(-690),
              paused: true,
              workingSecondsLeft: 1800,
            }),
          ],
          toApprove: [],
          quoted: [],
          booked: [],
        }),
      },
    });
    const offer = await within(await screen.findByRole('region', { name: 'Offers' })).findByRole('listitem');
    expect(within(offer).getByRole('img', { name: 'Paused until 8am' })).toBeInTheDocument();
    expect(offer).toHaveTextContent('30:00');
    expect(offer).not.toHaveTextContent('690');
    expect(offer).not.toHaveTextContent('Yours for');
  });

  it('says a list is empty rather than leaving a gap, and drops an offer that has run out', async () => {
    renderApp({
      answers: {
        ...ME,
        ...answer('handymanWork', {
          offers: [offerCard(1, { expiresAt: minutesAgo(1) })],
          toApprove: [],
          quoted: [assigned(3)],
          booked: [],
        }),
      },
    });
    expect(await screen.findByText('No offers waiting.')).toBeInTheDocument();
    expect(within(section('Offers')).getByText('No offers right now.')).toBeInTheDocument();
    expect(within(section('To approve')).getByText('Nothing to approve.')).toBeInTheDocument();
    expect(within(section('Booked')).getByText('Nothing booked yet.')).toBeInTheDocument();
    expect(within(section('Quoted')).getAllByRole('listitem')).toHaveLength(1);
  });

  it('says so when there is nothing at all', async () => {
    renderApp({
      answers: { ...ME, ...answer('handymanWork', { offers: [], toApprove: [], quoted: [], booked: [] }) },
    });
    expect(await screen.findByText('Nothing here yet')).toBeInTheDocument();
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('opens a job’s sheet from its card, and comes back', async () => {
    const quoted = assigned(3, { title: 'Re-grout the bathroom tiles' });
    const { path } = renderApp({
      answers: {
        ...ME,
        ...answer('handymanWork', { offers: [], toApprove: [], quoted: [quoted], booked: [] }),
        ...answer('jobSheet', sheet(), { jobId: quoted.jobId }),
      },
    });
    await userEvent.click(await screen.findByRole('link', { name: /Re-grout the bathroom tiles/ }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Re-grout the bathroom tiles' }),
    ).toBeInTheDocument();
    expect(path()).toBe(`/jobs/${quoted.jobId}`);
    await userEvent.click(screen.getByRole('link', { name: 'Back' }));
    expect(await screen.findByRole('heading', { name: 'My work' })).toBeInTheDocument();
  });

  it('says it could not load, and loads when asked again', async () => {
    const answers: Record<string, unknown> = { ...ME, '/v1/handyman/work': refusal(500, 'internal') };
    renderApp({ answers });
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load your work.');
    Object.assign(
      answers,
      answer('handymanWork', { offers: [], toApprove: [assigned(2)], quoted: [], booked: [] }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await within(await screen.findByRole('region', { name: 'To approve' })).findByRole('listitem'),
    ).toBeInTheDocument();
  });
});
