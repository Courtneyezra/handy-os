// @vitest-environment jsdom
/** The handyman's work: his offers, quotes, and booked jobs in groups, each card opening the one job page. */
import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { assigned, job, meAs, minutesAgo, offerCard, sheet } from '../test/fixtures';
import { answer, refusal, renderApp } from '../test/harness';

const ME = answer('me', meAs('contractor', 'Test Handyman'));
const section = (name: string) => screen.getByRole('region', { name });
const work = (over: Partial<Parameters<typeof answer<'handymanWork'>>[1]> = {}) =>
  answer('handymanWork', { offers: [], toApprove: [], quoted: [], booked: [], ...over });

describe('the handyman’s work', () => {
  it('groups offers, quotes to check and booked jobs, and each card opens the job page', async () => {
    const offer = offerCard(1, { job: job(1, { title: 'Hang three internal doors' }), payPence: 9600 });
    const quote = assigned(2, { title: 'Fix the dripping kitchen tap' });
    const booked = assigned(4, { title: 'Fit a new kitchen worktop' });
    const quoted = assigned(3, { title: 'Re-grout the bathroom tiles' });
    renderApp({
      answers: {
        ...ME,
        ...work({ offers: [offer], toApprove: [quote], booked: [booked], quoted: [quoted] }),
      },
    });
    expect(await screen.findByRole('heading', { name: 'My work' })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([
      'New offers',
      'Quotes to check',
      'Booked',
      'With the customer',
    ]);

    const card = within(section('New offers')).getByRole('link');
    expect(card).toHaveAttribute('href', `/jobs/${offer.job.jobId}`);
    expect(card).toHaveTextContent('Hang three internal doors');
    expect(card).toHaveTextContent('Nottingham NG2');
    expect(card).toHaveTextContent('£96.00');
    expect(card).toHaveTextContent('20 min left');
    expect(card.querySelector('svg')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Accept job' })).not.toBeInTheDocument();

    expect(within(section('Quotes to check')).getByRole('link')).toHaveAttribute(
      'href',
      `/jobs/${quote.jobId}`,
    );
    expect(within(section('Booked')).getByRole('link')).toHaveAttribute('href', `/jobs/${booked.jobId}`);
    expect(within(section('With the customer')).getByRole('link')).toHaveAttribute(
      'href',
      `/jobs/${quoted.jobId}`,
    );
  });

  it('says when pay is not known yet and when the clock waits for the morning', async () => {
    renderApp({
      answers: {
        ...ME,
        ...work({
          offers: [
            offerCard(1, { payPence: null }),
            offerCard(2, { paused: true, expiresAt: minutesAgo(-690), payPence: 5000 }),
          ],
        }),
      },
    });
    const [first, second] = within(await screen.findByRole('region', { name: 'New offers' })).getAllByRole(
      'link',
    );
    expect(first).toHaveTextContent('Pay on next step');
    expect(first).not.toHaveTextContent('£');
    expect(second).toHaveTextContent('Paused until 8am');
    expect(second).not.toHaveTextContent('min left');
  });

  it('opens an offer on the job page, where it is answered', async () => {
    const offer = offerCard(1, { job: job(1, { title: 'Hang three internal doors' }), payPence: 9600 });
    const { path } = renderApp({
      answers: {
        ...ME,
        ...work({ offers: [offer] }),
        ...answer('jobSheet', sheet(), { jobId: offer.job.jobId }),
        ...answer('handymanDay', {
          day: '2026-10-12',
          aimPence: 20_000,
          totalPayPence: 0,
          jobCount: 0,
          workMinutes: 0,
          withinDriveLimit: true,
          maxDriveMinutes: 25,
          stops: [],
        }),
      },
    });
    await userEvent.click(await screen.findByRole('link', { name: /Hang three internal doors/ }));
    expect(await screen.findByRole('button', { name: 'Accept job' })).toBeInTheDocument();
    expect(path()).toBe(`/jobs/${offer.job.jobId}`);
  });

  it('says an offer that has run out has gone, and still lists the jobs that are his', async () => {
    renderApp({
      answers: {
        ...ME,
        ...work({ offers: [offerCard(1, { expiresAt: minutesAgo(1) })], quoted: [assigned(3)] }),
      },
    });
    expect(await screen.findByRole('heading', { name: 'My work' })).toBeInTheDocument();
    expect(screen.getByText('That offer has moved on.')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('This has gone to the next handyman.');
    expect(screen.queryByRole('region', { name: 'New offers' })).not.toBeInTheDocument();
    expect(within(section('Quotes to check')).getByText('Nothing to approve.')).toBeInTheDocument();
    expect(within(section('Booked')).getByText('Nothing booked yet.')).toBeInTheDocument();
    expect(within(section('With the customer')).getAllByRole('listitem')).toHaveLength(1);
  });

  it('lists what is already his when nothing is offered, with the customer named', async () => {
    renderApp({
      answers: {
        ...ME,
        ...work({
          toApprove: [
            assigned(2, {
              title: 'Fix the dripping kitchen tap',
              estimatedMinutes: 90,
              photoCount: 1,
              materialCount: 0,
            }),
          ],
          booked: [assigned(4, { title: 'Fit a new kitchen worktop' })],
        }),
      },
    });
    expect(await screen.findByRole('heading', { name: 'My work' })).toBeInTheDocument();
    const toCheck = within(section('Quotes to check')).getByRole('listitem');
    expect(toCheck).toHaveTextContent('Fix the dripping kitchen tap');
    expect(toCheck).toHaveTextContent('For Test Customer');
    expect(within(section('Booked')).getByRole('listitem')).toHaveTextContent('Fit a new kitchen worktop');
    expect(screen.queryByRole('region', { name: 'With the customer' })).not.toBeInTheDocument();
  });

  it('says so when there is nothing at all, and offers his day', async () => {
    renderApp({ answers: { ...ME, ...work() } });
    expect(await screen.findByText('Nothing waiting')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'My day' })).toHaveAttribute('href', '/day');
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('opens a job’s sheet from its card, and comes back', async () => {
    const quoted = assigned(3, { title: 'Re-grout the bathroom tiles' });
    const { path } = renderApp({
      answers: {
        ...ME,
        ...work({ quoted: [quoted] }),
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
    Object.assign(answers, work({ toApprove: [assigned(2)] }));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await within(await screen.findByRole('region', { name: 'Quotes to check' })).findByRole('listitem'),
    ).toBeInTheDocument();
    cleanup();
  });
});
