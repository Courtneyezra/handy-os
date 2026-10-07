// @vitest-environment jsdom
/** The job sheet, for each of the three people who can open one. */
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { pathOf } from '../api/client';
import { job, meAs, minutesAgo, sheet, trail } from '../test/fixtures';
import { answer, refusal, renderApp } from '../test/harness';

const JOB_ID = sheet().job.jobId;
const at = `/jobs/${JOB_ID}`;
const section = (name: string) => screen.getByRole('region', { name });
const open = (role: 'contractor' | 'operator', body = sheet()) =>
  renderApp({ at, answers: { ...answer('me', meAs(role)), ...answer('jobSheet', body, { jobId: JOB_ID }) } });

describe('the job sheet', () => {
  it('gives the job’s handyman the scope, the materials to bring, the photos, and the door', async () => {
    open('contractor');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Re-grout the bathroom tiles' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Quoted')).toBeInTheDocument();

    const scope = section('Scope');
    expect(scope).toHaveTextContent('Rake out and re-grout the tiles round the bath.');
    expect(
      within(scope)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Rake out the old grout1h 30m', 'Re-grout and seal2h']);

    const materials = section('Materials');
    expect(materials).toHaveTextContent('What to bring or pick up');
    expect(
      within(materials)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Grout, white2 kg', 'Sanitary silicone1 tube']);

    // On record, but the file store is not wired: each photo says it cannot be viewed yet.
    expect(
      within(section('Photos'))
        .getAllByRole('img')
        .map((img) => img.getAttribute('aria-label')),
    ).toEqual([
      'Photo 1: From the customer, not available to view yet',
      'Photo 2: From the customer, not available to view yet',
    ]);

    const visit = section('The visit');
    expect(visit).toHaveTextContent('Test Customer');
    expect(visit).toHaveTextContent('3 Example Road');
    expect(visit).toHaveTextContent('Nottingham NG3 1AA');
    expect(visit).toHaveTextContent('Getting in: Side gate is unlocked.');
    expect(visit).toHaveTextContent('Parking: On the street, outside.');
    // The chain, the record, and Ben's complaint and refund are the desk's.
    expect(screen.queryByRole('region', { name: 'For Ben' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Offers' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'What has happened' })).not.toBeInTheDocument();
  });

  it('shows a photo once it has an address to load from', async () => {
    const [first, second] = sheet().photos;
    open(
      'contractor',
      sheet({ photos: [{ ...first!, url: 'https://files.example.invalid/a.jpg' }, second!] }),
    );
    const photos = within(await screen.findByRole('region', { name: 'Photos' })).getAllByRole('img');
    expect(photos[0]).toHaveAttribute('src', 'https://files.example.invalid/a.jpg');
    expect(photos[0]).toHaveAttribute('alt', 'Photo 1: From the customer');
  });

  it('gives a handyman who has only been offered the job the work, and says when he will see the rest', async () => {
    open(
      'contractor',
      sheet({
        viewer: 'offered',
        visit: null,
        lead: null,
        job: job(1, { title: 'Hang three internal doors' }),
      }),
    );
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Hang three internal doors' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Offered to you')).toBeInTheDocument();
    expect(
      screen.getByText('You see the customer and the address once the job is yours.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Nottingham NG2')).toBeInTheDocument();
    expect(section('Materials')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'The visit' })).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('Test Customer');
  });

  it('gives the job’s handyman the scope and his record, without the door, once the job is finished', async () => {
    open(
      'contractor',
      sheet({ visit: null, job: job(1, { title: 'Fit a new kitchen worktop', stage: 'done' }) }),
    );
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Fit a new kitchen worktop' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Done')).toBeInTheDocument();
    expect(section('Scope')).toHaveTextContent('Rake out and re-grout the tiles round the bath.');
    expect(section('Materials')).toBeInTheDocument();
    expect(
      screen.getByText('The customer and the address are not shown once the job is finished.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'The visit' })).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('Test Customer');
    expect(document.body).not.toHaveTextContent('Side gate');
  });

  it('gives the desk who holds it, who was offered it, and what has happened', async () => {
    open(
      'operator',
      sheet({
        viewer: 'desk',
        lead: null,
        offers: [
          trail(1),
          trail(2, { response: 'timed_out' }),
          trail(3, {
            contractorName: 'Test Handyman Three',
            response: null,
            respondedAt: null,
            offeredAt: minutesAgo(5),
            expiresAt: minutesAgo(-25),
          }),
        ],
        timeline: [
          { type: 'job.created', at: minutesAgo(26 * 60), actor: 'system' },
          { type: 'offer.responded', at: minutesAgo(130), actor: 'person' },
          { type: 'job.stage_changed', at: minutesAgo(60), actor: 'agent' },
        ],
      }),
    );
    expect(await screen.findByRole('region', { name: 'Who holds it' })).toHaveTextContent('Nobody yet.');
    expect(
      within(section('Offers'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      '1. Test Handymandeclined, 09:10',
      '2. Test Handyman Twono answer, 09:40',
      '3. Test Handyman Threeoffered 10:55, not answered yet',
    ]);
    expect(
      within(section('What has happened'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Job createdMon 5 Oct, 09:00, by the system',
      'Offer responded08:50, by a person',
      'Job stage changed10:00, by the desk',
    ]);
    expect(section('The visit')).toHaveTextContent('3 Example Road');
    expect(section('For Ben')).toBeInTheDocument();
  });

  it('lets the desk open a complaint and ask for a refund', async () => {
    const { calls } = renderApp({
      at,
      answers: {
        ...answer('me', meAs('operator')),
        ...answer('jobSheet', sheet({ viewer: 'desk', lead: null }), { jobId: JOB_ID }),
        ...answer('raiseJobComplaint', { id: 'complaint:raised', assignee: 'desk' }, { jobId: JOB_ID }),
        ...answer('raiseJobRefund', { id: 'refund:raised', assignee: 'founder' }, { jobId: JOB_ID }),
      },
    });
    const refund = await screen.findByRole('button', { name: 'Ask for a refund' });
    expect(refund).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Open a complaint' }));
    await userEvent.type(screen.getByLabelText('Refund, in pounds'), '300');
    await userEvent.click(refund);
    expect(await screen.findByText('Above £250, so it is with the founder.')).toBeInTheDocument();
    expect(calls.map((call) => [call.path, call.body])).toEqual([
      ['/v1/me', undefined],
      [pathOf('jobSheet', { jobId: JOB_ID }), undefined],
      [pathOf('raiseJobComplaint', { jobId: JOB_ID }), {}],
      [pathOf('raiseJobRefund', { jobId: JOB_ID }), { amountPence: 30_000 }],
    ]);
  });

  it('says there is no such job when the API says it is none of his, without saying which', async () => {
    renderApp({
      at,
      answers: { ...answer('me', meAs('contractor')), [`/v1/jobs/${JOB_ID}`]: refusal(404, 'not_found') },
    });
    expect(await screen.findByText('No such job')).toBeInTheDocument();
    expect(screen.getByText('It does not exist, or it is not one of yours.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/work');
  });

  it('says it could not load the job when the API fails', async () => {
    renderApp({
      at,
      answers: { ...answer('me', meAs('operator')), [`/v1/jobs/${JOB_ID}`]: refusal(500, 'internal') },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the job.');
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/desk');
  });
});
