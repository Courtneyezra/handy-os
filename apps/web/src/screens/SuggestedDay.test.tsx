// @vitest-environment jsdom
/** The handyman's suggested day: his pay, the drive between jobs, and a clear day. */
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { meAs, sheet } from '../test/fixtures';
import { answer, refusal, renderApp } from '../test/harness';

const ME = answer('me', meAs('contractor', 'Test Handyman'));
const DOORS = '11111111-1111-4111-8111-111111111111';
const GROUT = '22222222-2222-4222-8222-222222222222';
const OFFER = '33333333-3333-4333-8333-333333333333';
const SHELVES = '44444444-4444-4444-8444-444444444444';
const OTHER_OFFER = '55555555-5555-4555-8555-555555555555';

const populated = {
  day: '2026-10-12',
  aimPence: 20_000,
  totalPayPence: 12_500,
  jobCount: 2,
  workMinutes: 300,
  withinDriveLimit: true,
  maxDriveMinutes: 25,
  stops: [
    {
      jobId: DOORS,
      title: 'Hang three internal doors',
      area: 'Nottingham NG2',
      state: 'offer' as const,
      offerId: OFFER,
      expiresAt: '2026-10-06T10:20:00.000Z',
      startAt: '2026-10-12T08:00:00.000Z',
      durationMinutes: 240,
      driveMinutesBefore: 0,
      payPence: 10_000,
    },
    {
      jobId: GROUT,
      title: 'Re-grout the bathroom tiles',
      area: 'Nottingham NG3',
      state: 'accepted' as const,
      offerId: null,
      expiresAt: null,
      startAt: '2026-10-12T13:10:00.000Z',
      durationMinutes: 60,
      driveMinutesBefore: 10,
      payPence: 2_500,
    },
  ],
};

describe('the suggested day', () => {
  it.each(['on_my_way', 'arrived', 'complete'] as const)(
    'expands the current or next stop when the later job is %s',
    async (step) => {
      const earlier = {
        ...populated.stops[1]!,
        jobId: DOORS,
        title: 'Earlier job',
        startAt: '2026-10-06T08:00:00.000Z',
      };
      const later = { ...populated.stops[1]!, title: 'Later job' };
      renderApp({
        at: '/day',
        answers: {
          ...ME,
          ...answer('handymanDay', { ...populated, stops: [earlier, later] }),
          ...answer('jobSheet', sheet({ progress: { day: populated.day, step: 'complete' } }), {
            jobId: DOORS,
          }),
          ...answer('jobSheet', sheet({ progress: { day: populated.day, step } }), { jobId: GROUT }),
        },
      });
      const summary = await screen.findByText('Later job · open job');
      await waitFor(() => expect(summary.closest('details')?.open).toBe(step !== 'complete'));
      expect(screen.getByText('Earlier job · open job').closest('details')?.open).toBe(false);
    },
  );

  it.each(['on_my_way', 'arrived'] as const)(
    'expands a multi-day job with %s progress from its first booked day',
    async (step) => {
      const earlier = { ...populated.stops[1]!, jobId: DOORS, title: 'Earlier unfinished job' };
      const later = { ...populated.stops[1]!, title: 'Multi-day job' };
      renderApp({
        at: '/day',
        answers: {
          ...ME,
          ...answer('handymanDay', { ...populated, stops: [earlier, later] }),
          ...answer('jobSheet', sheet({ progress: undefined }), { jobId: DOORS }),
          ...answer('jobSheet', sheet({ progress: { day: '2026-10-11', step } }), { jobId: GROUT }),
        },
      });
      const summary = await screen.findByText('Multi-day job · open job');
      await waitFor(() => expect(summary.closest('details')?.open).toBe(true));
      expect(screen.getByText('Earlier unfinished job · open job').closest('details')?.open).toBe(false);
    },
  );

  it('marks a stop the customer is holding, and one they have booked (PRD 19)', async () => {
    const [offer, accepted] = populated.stops;
    renderApp({
      answers: {
        ...ME,
        ...answer('handymanDay', {
          ...populated,
          stops: [
            {
              ...offer!,
              state: 'accepted' as const,
              offerId: null,
              expiresAt: null,
              booking: 'held' as const,
            },
            { ...accepted!, booking: 'confirmed' as const },
          ],
        }),
      },
      at: '/day',
    });
    expect(await screen.findByText('Held')).toBeInTheDocument();
    expect(screen.getByText('Booked')).toBeInTheDocument();
    expect(screen.queryByText('Accepted')).not.toBeInTheDocument();
  });

  it('calls the route today only when it is today', async () => {
    renderApp({
      answers: { ...ME, ...answer('handymanDay', { ...populated, day: '2026-10-06' }) },
      at: '/day',
    });
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeInTheDocument();
  });

  it('shows the day, his pay against the aim, and the drive between jobs', async () => {
    renderApp({ answers: { ...ME, ...answer('handymanDay', populated) }, at: '/day' });
    // The route's day is Monday 12 October; the clock says Tuesday 6th, so it is not called today.
    expect(await screen.findByRole('heading', { name: 'Your next day' })).toBeInTheDocument();
    expect(screen.getByText(/Monday 12 October/)).toBeInTheDocument();
    expect(screen.getByText(/£125.00 towards £200.00/)).toBeInTheDocument();
    expect(screen.getByText('Hang three internal doors')).toBeInTheDocument();
    expect(screen.getByText('4h · Nottingham NG2')).toBeInTheDocument();
    expect(screen.getByText('Offer')).toBeInTheDocument();
    expect(screen.getByText('Your pay £100.00')).toBeInTheDocument();
    expect(screen.getByText('10 min drive')).toBeInTheDocument();
    expect(screen.getByText('Accepted')).toBeInTheDocument();
    expect(screen.getByText('Your pay £25.00')).toBeInTheDocument();
    expect(screen.queryByText(/customer/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/690|Yours for/)).not.toBeInTheDocument();
    // The pay meter is gone; the words stay. The day bar shows the work at its UK times.
    expect(screen.queryByRole('meter')).not.toBeInTheDocument();
    expect(screen.getByText(/£125.00 towards £200.00/)).toBeInTheDocument();
    expect(
      screen.getByRole('img', { name: /Your day from 8am to 6pm; work 9am to 1pm, 2:10pm to 3:10pm/ }),
    ).toBeInTheDocument();
    expect(screen.getByText('2h 50m free from 3:10pm')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open an offer on My work' })).toHaveAttribute('href', '/work');
    expect(screen.getByText(/Declining costs nothing/)).toBeInTheDocument();
  });

  it('accepts the open offers together, and says when one does not go through', async () => {
    const { calls } = renderApp({
      answers: {
        ...ME,
        ...answer('handymanDay', populated),
        ...answer('offerRespond', { response: 'accepted', changed: true, jobId: DOORS }, { offerId: OFFER }),
      },
      at: '/day',
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Accept the 1 open offer' }));
    const posted = calls.find((call) => call.method === 'POST');
    expect(posted?.path).toBe(`/v1/offers/${OFFER}/respond`);
    expect(posted?.body).toEqual({ response: 'accepted' });

    cleanup();
    const twoOffers = {
      ...populated,
      stops: [
        ...populated.stops,
        { ...populated.stops[0]!, jobId: SHELVES, title: 'Put up three shelves', offerId: OTHER_OFFER },
      ],
    };
    const second = renderApp({
      answers: {
        ...ME,
        ...answer('handymanDay', twoOffers),
        ...answer(
          'offerRespond',
          { response: 'accepted', changed: true, jobId: SHELVES },
          { offerId: OTHER_OFFER },
        ),
      },
      at: '/day',
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Accept the 2 open offers' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'One offer did not go through. The ones that went through still stand. Try again.',
    );
    await waitFor(() =>
      expect(second.calls.filter((call) => call.method === 'POST').map((call) => call.path)).toEqual([
        `/v1/offers/${OFFER}/respond`,
        `/v1/offers/${OTHER_OFFER}/respond`,
      ]),
    );
  });

  it('says the day is clear, and the way back to his work and his working days', async () => {
    renderApp({
      answers: {
        ...ME,
        ...answer('handymanDay', {
          day: '2026-10-06',
          aimPence: 20_000,
          totalPayPence: 0,
          jobCount: 0,
          workMinutes: 0,
          withinDriveLimit: true,
          maxDriveMinutes: 25,
          stops: [],
        }),
      },
      at: '/day',
    });
    expect(await screen.findByText('No suggested jobs')).toBeInTheDocument();
    const clear = screen.getByText(/The day is clear/);
    expect(within(clear).getByRole('link', { name: 'My work' })).toHaveAttribute('href', '/work');
    expect(within(clear).getByRole('link', { name: 'My working days' })).toHaveAttribute('href', '/days');
  });

  it('says it could not load, and loads when asked again', async () => {
    const answers: Record<string, unknown> = { ...ME, '/v1/handyman/day': refusal(500, 'internal') };
    renderApp({ answers, at: '/day' });
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the day.');
    Object.assign(answers, answer('handymanDay', populated));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Hang three internal doors')).toBeInTheDocument();
  });
});
