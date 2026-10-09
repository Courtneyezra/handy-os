// @vitest-environment jsdom
/** The one job page: an open offer, then the quote to check, then the sheet, all at /jobs/:jobId. */
import type { JobSheet } from '@handy-os/contracts';
import { webcrypto } from 'node:crypto';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it } from 'vitest';
import { assigned, handymanQuote, job, meAs, minutesAgo, offerCard, sheet } from '../test/fixtures';
import { answer, refusal, renderApp } from '../test/harness';

const ME = answer('me', meAs('contractor', 'Test Handyman'));
const OFFER = offerCard(1, { job: job(1, { title: 'Hang three internal doors' }), payPence: 9600 });
const JOB = OFFER.job.jobId;
const at = `/jobs/${JOB}`;

const work = (over: Record<string, unknown> = {}) =>
  answer('handymanWork', { offers: [OFFER], toApprove: [], quoted: [], booked: [], ...over });
const customerPhotos: Partial<JobSheet> = {
  photos: [
    {
      documentId: '00000000-0000-4000-8000-000000000401',
      kind: 'customer_photo',
      url: 'https://files.example.invalid/a.jpg',
    },
    { documentId: '00000000-0000-4000-8000-000000000402', kind: 'customer_photo', url: null },
    {
      documentId: '00000000-0000-4000-8000-000000000403',
      kind: 'customer_video',
      url: 'https://files.example.invalid/b.mp4',
    },
    {
      documentId: '00000000-0000-4000-8000-000000000404',
      kind: 'receipt',
      url: 'https://files.example.invalid/r.jpg',
    },
  ],
};
const day = (stops: unknown[] = []) =>
  answer('handymanDay', {
    day: '2026-10-08',
    aimPence: 20_000,
    totalPayPence: 9600,
    jobCount: stops.length,
    workMinutes: 240,
    withinDriveLimit: true,
    maxDriveMinutes: 25,
    stops: stops as never,
  });
const proposed = {
  jobId: JOB,
  title: 'Hang three internal doors',
  area: 'Nottingham NG2',
  state: 'offer' as const,
  offerId: OFFER.offerId,
  expiresAt: OFFER.expiresAt,
  startAt: '2026-10-08T08:00:00.000Z',
  durationMinutes: 240,
  driveMinutesBefore: 0,
  payPence: 9600,
};
const offerAnswers = (over: Partial<JobSheet> = {}) => ({
  ...ME,
  ...work(),
  ...answer('jobSheet', sheet({ job: OFFER.job, viewer: 'offered', ...over }), { jobId: JOB }),
  ...day([proposed]),
});

describe('the job page, with an open offer', () => {
  beforeAll(() => {
    if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });
  });

  it('opens on the offer from a deep link, with his pay first and the biggest thing on it', async () => {
    renderApp({ at, answers: offerAnswers(customerPhotos) });
    const panel = await screen.findByRole('region', { name: 'New job offer' });
    const headings = within(panel).getAllByRole('heading');
    expect(headings[0]).toHaveAccessibleName('About £96.00');
    expect(headings[0]?.tagName).toBe('H1');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(panel.querySelector('.hs-pay-amt')).toBeInTheDocument();
    expect(within(panel).getByRole('heading', { name: 'Hang three internal doors' })).toHaveAttribute(
      'title',
      'Hang three internal doors',
    );
    expect(within(panel).getByRole('img', { name: /20 minutes/ })).toBeInTheDocument();
    expect(panel).toHaveTextContent('Nottingham NG2 · about 2 miles away');
    expect(panel).not.toHaveTextContent('Proposed');
    expect(panel).not.toHaveTextContent('Thu 8 Oct');
    expect(panel).toHaveTextContent("for half a day's work");
    expect(await within(panel).findByText(/£6\.50 each · £13\.00/)).toBeInTheDocument();
    expect(panel.textContent?.match(/£\d/g)).toHaveLength(3);
    const accept = within(panel).getByRole('button', { name: 'Accept job' });
    const decline = within(panel).getByRole('button', { name: 'Decline' });
    expect(accept).toHaveClass('hs-btn-amber', 'hs-btn-lg');
    expect(decline).not.toHaveClass('hs-btn-amber');
    expect(decline).toHaveClass('hs-linkbtn');
    expect(panel.textContent?.indexOf('About') ?? -1).toBeLessThan(
      panel.textContent?.indexOf('Accept job') ?? -1,
    );
  });

  it('lists what the job is as short points, from the scope or else the tasks', async () => {
    renderApp({
      at,
      answers: offerAnswers({
        scope: { summary: 'Rake out the old grout.\nRe-grout and seal. Clear up after.', version: 1 },
      }),
    });
    const scope = await screen.findByRole('region', { name: 'The job' });
    expect(
      within(scope)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Rake out the old grout.', 'Re-grout and seal.', 'Clear up after.']);
  });

  it('shows the size of every returned task', async () => {
    const tasks = [
      ...sheet().tasks,
      {
        ...sheet().tasks[0]!,
        taskId: '00000000-0000-4000-8000-000000000303',
        title: 'Clear up',
        estimatedMinutes: 30,
      },
    ];
    renderApp({ at, answers: offerAnswers({ tasks }) });
    const title = await screen.findByText('Clear up');
    expect(title.closest('li')).toHaveTextContent('Clear upUnder an hour');
    expect(screen.getByText('AI summary · 3 jobs')).toBeInTheDocument();
  });

  it('falls back to the task titles when there is no summary', async () => {
    renderApp({ at, answers: offerAnswers({ scope: { summary: null, version: 1 } }) });
    const scope = await screen.findByRole('region', { name: 'The job' });
    expect(
      within(scope)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Rake out the old grout', 'Re-grout and seal']);
  });

  it('never shows the street, even when the sheet carries a visit', async () => {
    renderApp({ at, answers: offerAnswers() });
    await screen.findByRole('region', { name: 'New job offer' });
    await waitFor(() => expect(screen.getByRole('region', { name: 'The job' })).toBeInTheDocument());
    expect(document.body).not.toHaveTextContent('3 Example Road');
    expect(document.body).not.toHaveTextContent('NG3 1AA');
    expect(document.body).not.toHaveTextContent('Test Customer');
    expect(document.body).not.toHaveTextContent('Side gate');
  });

  it('shows the customer timeframe on the offered job', async () => {
    const offer = {
      ...OFFER,
      job: {
        ...OFFER.job,
        customerTimeframe: {
          urgency: 'flexible' as const,
          byDate: null,
          label: 'No rush, after the other work',
        },
      },
    };
    renderApp({ at, answers: { ...offerAnswers(), ...work({ offers: [offer] }) } });
    const panel = await screen.findByRole('region', { name: 'New job offer' });
    expect(panel).toHaveTextContent('No rush, after the other work');
  });

  it('omits the proposed day when the day has no stop for this offer', async () => {
    renderApp({ at, answers: { ...offerAnswers(), ...day() } });
    const panel = await screen.findByRole('region', { name: 'New job offer' });
    await screen.findByRole('region', { name: 'The job' });
    expect(panel).not.toHaveTextContent('Proposed');
  });

  it('shows the out-of-hours clock as paused', async () => {
    const paused = { ...OFFER, paused: true, expiresAt: minutesAgo(-690), workingSecondsLeft: 1800 };
    renderApp({ at, answers: { ...offerAnswers(), ...work({ offers: [paused] }) } });
    const panel = await screen.findByRole('region', { name: 'New job offer' });
    expect(panel).toHaveTextContent('Paused until 8am');
    expect(panel).not.toHaveTextContent('30:00');
    expect(panel).not.toHaveTextContent('Yours for');
  });

  it('shows the customer’s photos and video as thumbnails and skips what has no file', async () => {
    renderApp({ at, answers: offerAnswers(customerPhotos) });
    const sent = await screen.findByRole('region', { name: 'From the customer' });
    expect(
      within(sent)
        .getAllByRole('button', { name: /Enlarge/ })
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual(['Enlarge photo 1 of 2', 'Enlarge video 2 of 2']);
  });

  it('enlarges a photo in a modal that takes focus, closes on Escape, and gives focus back', async () => {
    renderApp({ at, answers: offerAnswers(customerPhotos) });
    const thumb = await screen.findByRole('button', { name: 'Enlarge photo 1 of 2' });
    await userEvent.click(thumb);
    const dialog = screen.getByRole('dialog', { name: 'Photo 1 of 2' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog).getByRole('img', { name: 'Photo 1 of 2' })).toHaveAttribute(
      'src',
      'https://files.example.invalid/a.jpg',
    );
    expect(within(dialog).getByRole('button', { name: 'Close' })).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(thumb).toHaveFocus();
  });

  it('closes with the Close button, and plays a video with its own controls', async () => {
    renderApp({ at, answers: offerAnswers(customerPhotos) });
    await userEvent.click(await screen.findByRole('button', { name: 'Enlarge video 2 of 2' }));
    const dialog = screen.getByRole('dialog', { name: 'Video 2 of 2' });
    const video = dialog.querySelector('video');
    expect(video).toHaveAttribute('controls');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('accepts and turns into the quote check on the same address', async () => {
    const { calls, path } = renderApp({
      at,
      answers: {
        ...offerAnswers(),
        ...answer(
          'offerRespond',
          { response: 'accepted', changed: true, jobId: JOB },
          { offerId: OFFER.offerId },
        ),
        ...answer('handymanQuote', handymanQuote(JOB), { jobId: JOB }),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Accept job' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Review quote' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Your pay £75.00' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send quote' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Accept job' })).not.toBeInTheDocument();
    expect(path()).toBe(at);
    const posted = calls.find((call) => call.method === 'POST');
    expect(posted?.path).toBe(`/v1/offers/${OFFER.offerId}/respond`);
    expect(posted?.body).toEqual({ response: 'accepted' });
  });

  it('accepts an offer with no drafted quote into the job sheet, not a quote that is not there', async () => {
    renderApp({
      at,
      answers: {
        ...offerAnswers(),
        ...answer(
          'offerRespond',
          { response: 'accepted', changed: true, jobId: JOB },
          { offerId: OFFER.offerId },
        ),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Accept job' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Hang three internal doors' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'New job offer' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Could not load the quote/)).not.toBeInTheDocument();
  });

  it('declines back to his work', async () => {
    const answers: Record<string, unknown> = {
      ...offerAnswers(),
      ...answer(
        'offerRespond',
        { response: 'declined', changed: true, jobId: JOB },
        { offerId: OFFER.offerId },
      ),
    };
    const declined = renderApp({ at, answers });
    const decline = await screen.findByRole('button', { name: 'Decline' });
    await screen.findByRole('region', { name: 'The job' });
    Object.assign(answers, work({ offers: [] }));
    // The work refresh can unmount the offer while another invalidated read is still pending.
    answers[`/v1/jobs/${JOB}`] = new Response(
      new ReadableStream({
        start(controller) {
          setTimeout(() => {
            controller.enqueue(new TextEncoder().encode(JSON.stringify(sheet())));
            controller.close();
          }, 100);
        },
      }),
    );
    await userEvent.click(decline);
    expect(declined.calls.find((call) => call.method === 'POST')?.body).toEqual({ response: 'declined' });
    expect(await screen.findByRole('heading', { name: 'My work' })).toBeInTheDocument();
    expect(declined.path()).toBe('/work');
  });

  it('keeps both buttons, and says so, when the answer does not go through', async () => {
    renderApp({ at, answers: offerAnswers() });
    await userEvent.click(await screen.findByRole('button', { name: 'Accept job' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Accept or decline did not go through. The offer is still yours. Try again.',
    );
    expect(screen.getByRole('button', { name: 'Decline' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Accept job' })).toBeInTheDocument();
  });

  it('says the offer has closed, and reads his work again, when the server refuses a late accept', async () => {
    const { calls } = renderApp({
      at,
      answers: { ...offerAnswers(), [`POST /v1/offers/${OFFER.offerId}/respond`]: refusal(409, 'closed') },
    });
    const reads = () =>
      calls.filter((call) => call.method === 'GET' && call.path === '/v1/handyman/work').length;
    const accept = await screen.findByRole('button', { name: 'Accept job' });
    const before = reads();
    await userEvent.click(accept);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /^This offer has closed and gone to another handyman\.$/,
    );
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    expect(screen.queryByRole('button', { name: 'Accept job' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to my work' })).toHaveAttribute('href', '/work');
  });

  it('says an offer that has run out has gone', async () => {
    const gone = { ...OFFER, expiresAt: minutesAgo(1) };
    renderApp({ at, answers: { ...offerAnswers(), ...work({ offers: [gone] }) } });
    expect(await screen.findByText('This has gone to the next handyman.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Accept job' })).not.toBeInTheDocument();
  });
});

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
    await userEvent.click(await screen.findByRole('button', { name: 'Review quote' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Your pay £75.00' })).toBeInTheDocument();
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
    expect(screen.queryByRole('button', { name: 'Send quote' })).not.toBeInTheDocument();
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
    await userEvent.click(await screen.findByRole('button', { name: 'Review quote' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Your pay £75.00' })).toBeInTheDocument();
  });
});
