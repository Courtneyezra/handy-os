// @vitest-environment jsdom
/** The one job page: an open offer, then the quote to check, then the sheet, all at /jobs/:jobId. */
import type { JobSheet } from '@handy-os/contracts';
import { webcrypto } from 'node:crypto';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  assigned,
  handymanQuote,
  job,
  meAs,
  minutesAgo,
  offerCard,
  offerPack,
  sheet,
} from '../test/fixtures';
import { pathOf } from '../api/client';
import { answer, refusal, renderApp } from '../test/harness';

const ME = answer('me', meAs('contractor', 'Test Handyman'));
const OFFER = offerCard(1, { job: job(1, { title: 'Hang three internal doors' }), payPence: 9600 });
const JOB = OFFER.job.jobId;
const at = `/jobs/${JOB}`;

beforeEach(() => localStorage.clear());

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
  ...answer('handymanOfferPack', offerPack(OFFER.offerId, JOB), { offerId: OFFER.offerId }),
  ...day([proposed]),
});

describe('the job page, with an open offer', () => {
  beforeAll(() => {
    if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });
  });

  it('shows every booked day before a replacement accepts a job', async () => {
    renderApp({
      at,
      answers: {
        ...offerAnswers(),
        ...answer(
          'handymanOfferPack',
          {
            ...offerPack(OFFER.offerId, JOB),
            suggestedDays: [],
            booked: { days: ['2026-10-07', '2026-10-09'], slot: 'full_day' },
          },
          { offerId: OFFER.offerId },
        ),
      },
    });
    const panel = await screen.findByRole('region', { name: 'New job offer' });
    expect(await within(panel).findByText(/Booked:/)).toHaveTextContent(
      'Booked: Wed 7 Oct, Fri 9 Oct, full day',
    );
    expect(within(panel).getByRole('button', { name: /Accept/ })).toBeEnabled();
  });

  it('waits for all booked days before enabling acceptance', async () => {
    let release!: (value: ReturnType<typeof offerPack>) => void;
    const pending = new Promise<ReturnType<typeof offerPack>>((resolve) => {
      release = resolve;
    });
    const scheduled = { ...OFFER, job: { ...OFFER.job, stage: 'scheduled' as const } };
    const { calls } = renderApp({
      at,
      answers: {
        ...offerAnswers(),
        ...work({ offers: [scheduled] }),
        [pathOf('handymanOfferPack', { offerId: OFFER.offerId })]: pending,
      },
    });
    const accept = await screen.findByRole('button', { name: 'Accept job' });
    expect(accept).toBeDisabled();
    await userEvent.click(accept);
    expect(calls.filter((call) => call.method === 'POST')).toEqual([]);
    release(
      offerPack(OFFER.offerId, JOB, {
        booked: { days: ['2026-10-07', '2026-10-09'], slot: 'full_day' },
        suggestedDays: [],
      }),
    );
    await waitFor(() => expect(accept).toBeEnabled());
    expect(screen.getByText(/Booked:/)).toHaveTextContent('Wed 7 Oct, Fri 9 Oct');
  });

  it('keeps booked acceptance disabled when the offer pack fails', async () => {
    renderApp({
      at,
      answers: {
        ...offerAnswers(),
        ...work({ offers: [{ ...OFFER, job: { ...OFFER.job, stage: 'scheduled' } }] }),
        [pathOf('handymanOfferPack', { offerId: OFFER.offerId })]: refusal(503, 'unavailable'),
      },
    });
    expect(await screen.findByRole('button', { name: 'Accept job' })).toBeDisabled();
  });

  it('opens on the offer from a deep link, with his pay first and the biggest thing on it', async () => {
    renderApp({ at, answers: offerAnswers(customerPhotos) });
    const panel = await screen.findByRole('region', { name: 'New job offer' });
    const headings = within(panel).getAllByRole('heading');
    expect(headings[0]).toHaveAccessibleName('About £96');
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
    // One time figure, the priced quote's on-site time, and what the pay is an hour.
    expect(panel).toHaveTextContent('for 4 hours on site · £24/hr');
    expect(await within(panel).findByText(/£6\.50 each · £13\.00/)).toBeInTheDocument();
    expect(panel.textContent?.match(/£\d/g)).toHaveLength(4);
    const accept = within(panel).getByRole('button', { name: 'Accept job' });
    const decline = within(panel).getByRole('button', { name: 'Decline' });
    expect(accept).toHaveClass('hs-btn-amber', 'hs-btn-lg');
    expect(decline).not.toHaveClass('hs-btn-amber');
    expect(decline).toHaveClass('hs-linkbtn');
    expect(panel.textContent?.indexOf('About') ?? -1).toBeLessThan(
      panel.textContent?.indexOf('Accept job') ?? -1,
    );
  });

  it('uses task rows for the compact summary without repeating the scope paragraph', async () => {
    renderApp({
      at,
      answers: offerAnswers({
        scope: { summary: 'Rake out the old grout.\nRe-grout and seal. Clear up after.', version: 1 },
      }),
    });
    const scope = await screen.findByRole('region', { name: 'The job' });
    expect(within(scope).getAllByRole('listitem')).toHaveLength(2);
    expect(scope).toHaveTextContent('Rake out the old grout');
    // The task rows carry no time of their own: the offer shows one time figure.
    expect(scope).not.toHaveTextContent(/About|hour/);
    expect(scope).not.toHaveTextContent('Clear up after.');
  });

  it('lists every returned task, with no time of its own', async () => {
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
    await userEvent.click(await screen.findByText('+1 more'));
    const title = await screen.findByText('Clear up');
    expect(title.closest('li')).toHaveTextContent(/^Clear up$/);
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

  it('does not substitute artwork for missing media', async () => {
    renderApp({ at, answers: offerAnswers({ photos: [] }) });
    await screen.findByRole('region', { name: 'The job' });
    expect(screen.queryByRole('region', { name: 'From the customer' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Enlarge/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Accept job' })).toBeEnabled();
  });

  it('contains the whole customer photo over a decorative copy, with one accessible opener', async () => {
    renderApp({ at, answers: offerAnswers(customerPhotos) });
    const hero = await screen.findByRole('region', { name: 'From the customer' });
    expect(hero.querySelector('.hs-media-whole')).toBeInTheDocument();
    expect(hero.querySelector('.hs-media-blur')).toHaveAttribute('aria-hidden', 'true');
    expect(within(hero).getAllByRole('button', { name: /Enlarge photo/ })).toHaveLength(1);
  });

  it('uses scope points when the API returns no tasks', async () => {
    renderApp({
      at,
      answers: offerAnswers({
        tasks: [],
        scope: {
          summary: 'Rake out the old grout. Re-grout and seal.',
          version: 1,
        },
      }),
    });
    const scope = await screen.findByRole('region', { name: 'The job' });
    expect(
      within(scope)
        .getAllByRole('listitem')
        .map((row) => row.textContent),
    ).toEqual(['Rake out the old grout.', 'Re-grout and seal.']);
  });

  it('names the details loading state without substituting scope or photos', async () => {
    let complete!: ReadableStreamDefaultController<Uint8Array>;
    const pending = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          complete = controller;
        },
      }),
    );
    renderApp({ at, answers: { ...offerAnswers(), [`/v1/jobs/${JOB}`]: pending } });
    expect(await screen.findByText('Loading the job details')).toHaveAttribute('role', 'status');
    expect(screen.queryByRole('region', { name: 'The job' })).not.toBeInTheDocument();
    complete.enqueue(new TextEncoder().encode(JSON.stringify(sheet({ viewer: 'offered' }))));
    complete.close();
    expect(await screen.findByRole('region', { name: 'The job' })).toBeInTheDocument();
  });

  it('reports a details failure and offers a retry without inventing scope', async () => {
    renderApp({ at, answers: { ...offerAnswers(), [`/v1/jobs/${JOB}`]: refusal(503, 'unavailable') } });
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the job details.');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'The job' })).not.toBeInTheDocument();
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
    const accepted = await screen.findByRole('status');
    expect(accepted).toHaveTextContent("It's yours");
    expect(accepted).toHaveTextContent('Hang three internal doors');
    expect(accepted).toHaveTextContent('Next: check the quote');
    expect(within(accepted).queryByRole('button')).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: /^Next:/ }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Your pay £75.00' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send as Test' })).toBeInTheDocument();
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
      await screen.findByRole('heading', { level: 1, name: 'Hang three internal doors' }, { timeout: 5_000 }),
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
    await userEvent.click(await screen.findByRole('button', { name: 'Decline without a reason' }));
    expect(declined.calls.find((call) => call.method === 'POST')?.body).toEqual({ response: 'declined' });
    expect(await screen.findByRole('heading', { name: 'My work' })).toBeInTheDocument();
    expect(declined.path()).toBe('/work');
  });

  it('asks why on decline, optionally, and sends the reason he picks', async () => {
    const declined = renderApp({
      at,
      answers: {
        ...offerAnswers(),
        ...answer(
          'offerRespond',
          { response: 'declined', changed: true, jobId: JOB },
          { offerId: OFFER.offerId },
        ),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Decline' }));
    const why = screen.getByRole('group', { name: 'Why not?' });
    expect(why).toHaveTextContent('Optional. It never counts against you.');
    expect(
      within(why)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual([
      'Too far',
      'Busy that day',
      'Not my trade',
      'Pay too low',
      'Decline without a reason',
      'Keep the offer',
    ]);
    // Changing his mind puts the offer back as it was, with nothing sent.
    await userEvent.click(within(why).getByRole('button', { name: 'Keep the offer' }));
    expect(screen.getByRole('button', { name: 'Accept job' })).toBeEnabled();
    expect(declined.calls.filter((call) => call.method === 'POST')).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Decline' }));
    await userEvent.click(screen.getByRole('button', { name: 'Too far' }));
    await waitFor(() =>
      expect(declined.calls.find((call) => call.method === 'POST')?.body).toEqual({
        response: 'declined',
        declineReason: 'too_far',
      }),
    );
  });

  it('says the miles are from the district when the job was placed at its district centre', async () => {
    renderApp({
      at,
      answers: { ...offerAnswers(), ...work({ offers: [{ ...OFFER, distanceFromDistrict: true }] }) },
    });
    const panel = await screen.findByRole('region', { name: 'New job offer' });
    expect(panel).toHaveTextContent('Nottingham NG2 · about 2 miles away, from the district');
  });

  it('puts the best day for his route, and how far past his usual area it is, on the first screen', async () => {
    const offer = { ...OFFER, outsideRadiusMiles: 2.2, payMinutes: 300, payPence: 15_600 };
    renderApp({ at, answers: { ...offerAnswers(), ...work({ offers: [offer] }) } });
    const panel = await screen.findByRole('region', { name: 'New job offer' });
    const chips = within(panel).getByRole('list', { name: 'When and where' });
    expect(await within(chips).findByText('Best day: Wed 7 Oct')).toBeInTheDocument();
    expect(chips).toHaveTextContent('Near your 1 job in Nottingham NG2 that day, about 6 min extra driving');
    expect(chips).toHaveTextContent('2.2 miles past your usual area');
    expect(panel).toHaveTextContent('About £156');
    expect(panel).toHaveTextContent('for 5 hours on site · £31/hr');
  });

  it('disables both answers while the server records the choice, without celebrating early', async () => {
    let complete!: ReadableStreamDefaultController<Uint8Array>;
    const pending = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          complete = controller;
        },
      }),
    );
    const { calls } = renderApp({
      at,
      answers: {
        ...offerAnswers(),
        [`POST /v1/offers/${OFFER.offerId}/respond`]: pending,
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Accept job' }));
    expect(screen.getByRole('button', { name: 'Accept job' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Decline' })).toBeDisabled();
    expect(screen.queryByText("It's yours")).not.toBeInTheDocument();
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
    complete.enqueue(
      new TextEncoder().encode(JSON.stringify({ response: 'accepted', changed: true, jobId: JOB })),
    );
    complete.close();
    expect(await screen.findByText("It's yours")).toBeInTheDocument();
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

  it('shows the offer pack: Ben’s call, the draft quote’s time and materials, and the days with their route reason (PRD 16)', async () => {
    renderApp({ at, answers: offerAnswers() });
    const panel = await screen.findByRole('region', { name: 'New job offer' });
    expect(await within(panel).findByText('From Ben’s call')).toBeInTheDocument();
    expect(panel).toHaveTextContent('the customer wants three internal doors hung; frames are already in');
    const lines = within(panel).getByRole('list', { name: 'Draft quote lines' });
    expect(lines).toHaveTextContent('Hang three internal doors');
    expect(lines).toHaveTextContent('4h');
    expect(lines).toHaveTextContent('Door hinges × 6');
    const days = within(panel).getByRole('list', { name: 'Suggested days' });
    expect(
      within(days)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      'Wed 7 Oct Near your 1 job in Nottingham NG2 that day, about 6 min extra driving',
      'Thu 8 Oct A clear day: this would be your first job',
    ]);
    expect(panel).not.toHaveTextContent(/07700|@/);
  });

  it('says why a late or second accept was refused: taken, or his time ran out (PRD 16)', async () => {
    for (const [reason, words] of [
      ['taken', 'Another handyman has taken this job.'],
      ['expired', 'Your time to answer ran out, so it has gone to the next handyman.'],
    ] as const) {
      const view = renderApp({
        at,
        answers: {
          ...offerAnswers(),
          [`POST /v1/offers/${OFFER.offerId}/respond`]: refusal(409, 'closed', reason),
        },
      });
      await userEvent.click(await screen.findByRole('button', { name: 'Accept job' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(words);
      view.unmount();
    }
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
    await userEvent.click(await screen.findByRole('button', { name: /^Next:/ }));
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
    expect(screen.queryByRole('button', { name: /^Send as / })).not.toBeInTheDocument();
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
    await userEvent.click(await screen.findByRole('button', { name: /^Next:/ }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Your pay £75.00' })).toBeInTheDocument();
  });
});
