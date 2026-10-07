// @vitest-environment jsdom
/** One open offer fills the screen. With none, his lists, and the way into his day. */
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { assigned, handymanQuote, job, meAs, minutesAgo, offerCard, sheet } from '../test/fixtures';
import { answer, refusal, renderApp } from '../test/harness';

const ME = answer('me', meAs('contractor', 'Test Handyman'));
const section = (name: string) => screen.getByRole('region', { name });

describe('the handyman’s list', () => {
  it('fills the screen with one offer: his pay, the clock, and decline beside accept', async () => {
    const offer = offerCard(1, {
      job: job(1, { title: 'Hang three internal doors' }),
      payPence: 9600,
    });
    renderApp({
      answers: {
        ...ME,
        ...answer('handymanWork', {
          offers: [offer, offerCard(2, { job: job(2, { title: 'Second offer' }) })],
          toApprove: [assigned(3)],
          quoted: [],
          booked: [],
        }),
      },
    });
    const panel = await screen.findByRole('region', { name: 'New job offer' });
    expect(panel).toHaveClass('hs-int', 'hs-dark');
    expect(panel).toHaveTextContent('1 of 2');
    expect(panel).toHaveTextContent('Hang three internal doors');
    expect(panel).toHaveTextContent('Yours for 20 more minutes');
    expect(panel).toHaveTextContent('Nottingham NG2');
    expect(panel).toHaveTextContent('4h');
    expect(panel).toHaveTextContent('2 photos');
    expect(panel).toHaveTextContent('2 materials');
    expect(panel).toHaveTextContent('About 2 miles from you');
    expect(panel).toHaveTextContent('You earn £96.00');
    expect(panel).toHaveTextContent('Materials you buy are paid back against a receipt.');
    expect(panel.textContent?.match(/£\d/g)).toHaveLength(1);
    expect(panel).toHaveTextContent('Paid after sign-off.');
    expect(panel).not.toHaveTextContent('Test Customer');
    expect(panel).not.toHaveTextContent('Second offer');
    expect(screen.queryByRole('region', { name: 'To approve' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'My work' })).not.toBeInTheDocument();

    const decline = within(panel).getByRole('button', { name: 'Decline' });
    const accept = within(panel).getByRole('button', { name: 'Accept job' });
    expect(decline).not.toHaveClass('hs-btn-amber');
    expect(accept).toHaveClass('hs-btn-amber');
    expect(panel).toHaveTextContent('You earn');
    expect(panel.textContent?.indexOf('You earn') ?? -1).toBeLessThan(
      panel.textContent?.indexOf('Accept job') ?? -1,
    );
    expect(within(panel).getByRole('link', { name: 'See how it fits your day' })).toHaveAttribute(
      'href',
      '/day',
    );
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
  });

  it('accepts into the quote check, and a decline stays on the offer when the send fails', async () => {
    const offer = offerCard(1, { job: job(1, { title: 'Hang three internal doors' }), payPence: 9600 });
    const { calls, path } = renderApp({
      answers: {
        ...ME,
        ...answer('handymanWork', { offers: [offer], toApprove: [], quoted: [], booked: [] }),
        ...answer(
          'offerRespond',
          { response: 'accepted', changed: true, jobId: offer.job.jobId },
          { offerId: offer.offerId },
        ),
        ...answer('handymanQuote', handymanQuote(offer.job.jobId), { jobId: offer.job.jobId }),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Accept job' }));
    expect(await screen.findByRole('heading', { name: 'Check the quote' })).toBeInTheDocument();
    expect(path()).toBe(`/jobs/${offer.job.jobId}/quote`);
    const posted = calls.find((call) => call.method === 'POST');
    expect(posted?.path).toBe(`/v1/offers/${offer.offerId}/respond`);
    expect(posted?.body).toEqual({ response: 'accepted' });
  });

  it('declines without leaving the offer, and keeps both buttons when the answer does not go through', async () => {
    const offer = offerCard(1, { job: job(1, { title: 'Hang three internal doors' }) });
    const declined = renderApp({
      answers: {
        ...ME,
        ...answer('handymanWork', { offers: [offer], toApprove: [], quoted: [], booked: [] }),
        ...answer(
          'offerRespond',
          { response: 'declined', changed: true, jobId: offer.job.jobId },
          { offerId: offer.offerId },
        ),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Decline' }));
    const posted = declined.calls.find((call) => call.method === 'POST');
    expect(posted?.body).toEqual({ response: 'declined' });
    expect(screen.getByRole('button', { name: 'Accept job' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Decline' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Check the quote' })).not.toBeInTheDocument();

    cleanup();
    renderApp({
      answers: {
        ...ME,
        ...answer('handymanWork', { offers: [offer], toApprove: [], quoted: [], booked: [] }),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Accept job' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Accept or decline did not go through. The offer is still yours. Try again.',
    );
    expect(screen.getByRole('button', { name: 'Decline' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Accept job' })).toBeInTheDocument();
  });

  it('says the offer has closed, and reads his work again, when the server refuses a late accept', async () => {
    const offer = offerCard(1, { job: job(1, { title: 'Hang three internal doors' }) });
    const { calls } = renderApp({
      answers: {
        ...ME,
        ...answer('handymanWork', { offers: [offer], toApprove: [], quoted: [], booked: [] }),
        [`POST /v1/offers/${offer.offerId}/respond`]: refusal(409, 'closed'),
      },
    });
    const workReads = () =>
      calls.filter((call) => call.method === 'GET' && call.path === '/v1/handyman/work').length;
    const accept = await screen.findByRole('button', { name: 'Accept job' });
    const readsBefore = workReads();
    await userEvent.click(accept);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /^This offer has closed and gone to another handyman\.$/,
    );
    await waitFor(() => expect(workReads()).toBeGreaterThan(readsBefore));
  });

  it('still says the offer has closed when the read after the refusal no longer holds it', async () => {
    const offer = offerCard(1, { job: job(1, { title: 'Hang three internal doors' }) });
    const answers = {
      ...ME,
      ...answer('handymanWork', { offers: [offer], toApprove: [], quoted: [], booked: [] }),
      [`POST /v1/offers/${offer.offerId}/respond`]: refusal(409, 'closed'),
    };
    renderApp({ answers });
    const accept = await screen.findByRole('button', { name: 'Accept job' });
    Object.assign(answers, answer('handymanWork', { offers: [], toApprove: [], quoted: [], booked: [] }));
    await userEvent.click(accept);
    expect(await screen.findByRole('heading', { name: 'My work' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(
      /^This offer has closed and gone to another handyman\.$/,
    );
    expect(screen.queryByRole('region', { name: 'New job offer' })).not.toBeInTheDocument();
  });

  it('shows no pay figure when the quote is not drafted yet', async () => {
    renderApp({
      answers: {
        ...ME,
        ...answer('handymanWork', {
          offers: [offerCard(1)],
          toApprove: [],
          quoted: [],
          booked: [],
        }),
      },
    });
    const panel = await screen.findByRole('region', { name: 'New job offer' });
    expect(panel).toHaveTextContent('You check what you earn next.');
    expect(panel).not.toHaveTextContent('£');
    expect(panel).not.toHaveTextContent('1 of');
  });

  it('accepts an offer with no drafted quote into the job sheet, not a quote that is not there', async () => {
    const body = sheet();
    const offer = offerCard(1, { job: { ...job(1), jobId: body.job.jobId } });
    const { path } = renderApp({
      answers: {
        ...ME,
        ...answer('handymanWork', { offers: [offer], toApprove: [], quoted: [], booked: [] }),
        ...answer(
          'offerRespond',
          { response: 'accepted', changed: true, jobId: body.job.jobId },
          { offerId: offer.offerId },
        ),
        ...answer('jobSheet', body, { jobId: body.job.jobId }),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Accept job' }));
    expect(await screen.findByRole('heading', { level: 1, name: body.job.title })).toBeInTheDocument();
    expect(path()).toBe(`/jobs/${body.job.jobId}`);
    expect(screen.queryByText(/Could not load the quote/)).not.toBeInTheDocument();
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
    const offer = await screen.findByRole('region', { name: 'New job offer' });
    expect(within(offer).getByRole('img', { name: 'Paused until 8am' })).toBeInTheDocument();
    expect(offer).toHaveTextContent('Paused until 8am');
    expect(offer).toHaveTextContent('30:00');
    expect(offer).not.toHaveTextContent('690');
    expect(offer).not.toHaveTextContent('Yours for');
    expect(within(offer).getByRole('button', { name: 'Decline' })).toBeInTheDocument();
  });

  it('says an offer that has run out has gone, and still lists the jobs that are his', async () => {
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
    expect(await screen.findByRole('heading', { name: 'My work' })).toBeInTheDocument();
    expect(screen.getByText('That offer has moved on.')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('This has gone to the next handyman.');
    expect(screen.queryByRole('button', { name: 'Accept job' })).not.toBeInTheDocument();
    expect(within(section('To approve')).getByText('Nothing to approve.')).toBeInTheDocument();
    expect(within(section('Booked')).getByText('Nothing booked yet.')).toBeInTheDocument();
    expect(within(section('Quoted')).getAllByRole('listitem')).toHaveLength(1);
  });

  it('lists what is already his when nothing is offered', async () => {
    renderApp({
      answers: {
        ...ME,
        ...answer('handymanWork', {
          offers: [],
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
    expect(await screen.findByRole('heading', { name: 'My work' })).toBeInTheDocument();
    const toApprove = within(section('To approve')).getByRole('listitem');
    expect(toApprove).toHaveTextContent('Fix the dripping kitchen tap');
    expect(within(toApprove).getByRole('link')).toHaveAttribute(
      'href',
      '/jobs/00000000-0000-4000-8000-000000000002/quote',
    );
    expect(toApprove).toHaveTextContent('For Test Customer');
    expect(within(section('Quoted')).getByRole('listitem')).toHaveTextContent('Re-grout the bathroom tiles');
    expect(within(section('Booked')).getByRole('listitem')).toHaveTextContent('Fit a new kitchen worktop');
  });

  it('says so when there is nothing at all, and offers his day', async () => {
    renderApp({
      answers: { ...ME, ...answer('handymanWork', { offers: [], toApprove: [], quoted: [], booked: [] }) },
    });
    expect(await screen.findByText('Nothing waiting')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'My day' })).toHaveAttribute('href', '/day');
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
