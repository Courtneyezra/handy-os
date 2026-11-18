// @vitest-environment jsdom
/** An offer to a handyman with no working days open: he accepts by picking days inside the window. */
import { webcrypto } from 'node:crypto';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { job, meAs, offerCard, offerPack, sheet } from '../test/fixtures';
import { answer, refusal, renderApp } from '../test/harness';
import { ACCEPT_TIMING, windowWords } from './JobOffer';

const PICK = { urgency: 'this_week' as const, through: '2026-10-11', days: ['2026-10-08', '2026-10-09'] };
const OFFER = offerCard(1, {
  job: job(1, { title: 'Hang three internal doors' }),
  payPence: 9600,
  pickDays: PICK,
});
const JOB = OFFER.job.jobId;
const at = `/jobs/${JOB}`;
const RESPOND = `POST /v1/offers/${OFFER.offerId}/respond`;

const LONG_TIMING = { ...ACCEPT_TIMING };
beforeEach(() => {
  localStorage.clear();
  Object.assign(ACCEPT_TIMING, { grow: 30, confirm: 60, settle: 30, calm: 15 });
});
afterEach(() => Object.assign(ACCEPT_TIMING, LONG_TIMING));
beforeAll(() => {
  if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });
});

const answers = () => ({
  ...answer('me', meAs('contractor', 'Test Handyman')),
  ...answer('handymanWork', { offers: [OFFER], toApprove: [], quoted: [], booked: [] }),
  ...answer('jobSheet', sheet({ job: OFFER.job, viewer: 'offered' }), { jobId: JOB }),
  ...answer('handymanOfferPack', offerPack(OFFER.offerId, JOB, { pickDays: PICK }), {
    offerId: OFFER.offerId,
  }),
  ...answer('handymanDay', {
    day: '2026-10-08',
    aimPence: 20_000,
    totalPayPence: 0,
    jobCount: 0,
    workMinutes: 0,
    withinDriveLimit: true,
    maxDriveMinutes: 25,
    stops: [],
  } as never),
});

describe('an offer that asks him to pick days', () => {
  it('says the window in words', () => {
    expect(windowWords(PICK)).toBe('The customer wants this done this week.');
    expect(windowWords({ ...PICK, urgency: 'urgent' })).toMatch(/urgently/);
    expect(windowWords({ ...PICK, urgency: 'next_two_weeks' })).toMatch(/within two weeks/);
    expect(windowWords({ ...PICK, urgency: 'by_date', through: '2026-11-27' })).toBe(
      'The customer wants this done by Fri 27 Nov.',
    );
  });

  it('keeps Accept off until a day is picked, then sends the days with the accept', async () => {
    const { calls } = renderApp({
      at,
      answers: {
        ...answers(),
        ...answer(
          'offerRespond',
          { response: 'accepted', changed: true, jobId: JOB },
          { offerId: OFFER.offerId },
        ),
      },
    });
    const picker = await screen.findByRole('group', { name: 'Days you can do this job' });
    expect(screen.getByText(/You have no working days open/)).toBeInTheDocument();
    expect(screen.getByText(/wants this done this week/)).toBeInTheDocument();
    const accept = screen.getByRole('button', { name: 'Accept job' });
    expect(accept).toBeDisabled();
    await userEvent.click(within(picker).getByRole('button', { name: 'Fri 9 Oct' }));
    expect(within(picker).getByRole('button', { name: 'Fri 9 Oct' })).toHaveAttribute('aria-pressed', 'true');
    expect(accept).toBeEnabled();
    await userEvent.click(within(picker).getByRole('button', { name: 'Thu 8 Oct' }));
    await userEvent.click(accept);
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      response: 'accepted',
      days: ['2026-10-08', '2026-10-09'],
    });
  });

  it('says plainly when the job does not fit the days picked, and lets him pick again', async () => {
    const { calls } = renderApp({
      at,
      answers: { ...answers(), [RESPOND]: refusal(422, 'days', 'days_dont_fit') },
    });
    const picker = await screen.findByRole('group', { name: 'Days you can do this job' });
    await userEvent.click(within(picker).getByRole('button', { name: 'Thu 8 Oct' }));
    await userEvent.click(screen.getByRole('button', { name: 'Accept job' }));
    expect(await screen.findByRole('alert', {}, { timeout: 5_000 })).toHaveTextContent(
      'The job does not fit those days. It may need more days than you picked. Pick again.',
    );
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
    expect(screen.getByRole('region', { name: 'New job offer' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Accept job' })).toBeEnabled());
  });

  it('is the plain offer when no days are asked for', async () => {
    const plain = offerCard(1, { job: OFFER.job, payPence: 9600 });
    renderApp({
      at,
      answers: {
        ...answers(),
        ...answer('handymanWork', { offers: [plain], toApprove: [], quoted: [], booked: [] }),
        ...answer('handymanOfferPack', offerPack(OFFER.offerId, JOB), { offerId: OFFER.offerId }),
      },
    });
    const accept = await screen.findByRole('button', { name: 'Accept job' });
    expect(screen.queryByRole('group', { name: 'Days you can do this job' })).not.toBeInTheDocument();
    await waitFor(() => expect(accept).toBeEnabled());
  });
});
