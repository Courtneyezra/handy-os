// @vitest-environment jsdom
/**
 * "Move this job" on Ben's job page: he says where a booked job goes and why, reads what will
 * happen, and confirms. To another handyman the day and the price stay; to another day nothing
 * changes until the customer picks. A handyman is never shown it.
 */
import type { JobBookingView } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { pathOf } from '../api/client';
import { job, meAs, NOW, sheet } from '../test/fixtures';
import { answer, refusal, renderApp, type Answers } from '../test/harness';
import { bookedWords } from './MoveJob';

const booking = (over: Partial<JobBookingView> = {}): JobBookingView => ({
  days: ['2026-10-07'],
  slot: 'am',
  movable: true,
  dayMovable: true,
  move: null,
  ...over,
});
const booked = (over: Partial<JobBookingView> = {}, lead = sheet().lead) =>
  sheet({
    viewer: 'desk',
    job: job(1, { title: 'Re-grout the bathroom tiles', stage: 'scheduled' }),
    lead,
    booking: booking(over),
  });
const JOB_ID = booked().job.jobId;
const MOVE = pathOf('deskMoveJob', { jobId: JOB_ID });

const open = (body = booked(), more: Answers = {}, role: 'operator' | 'contractor' = 'operator') =>
  renderApp({
    at: `/jobs/${JOB_ID}`,
    answers: { ...answer('me', meAs(role)), ...answer('jobSheet', body, { jobId: JOB_ID }), ...more },
  });
const panel = () => screen.findByRole('region', { name: 'Move this job' });
const posts = (calls: { path: string; method: string; body?: unknown }[]) =>
  calls.filter((call) => call.method === 'POST' && call.path === MOVE).map((call) => call.body);

describe('Move this job', () => {
  it('words a booked place as Ben reads it', () => {
    expect(bookedWords({ days: ['2026-10-07'], slot: 'am' })).toBe('Wed 7 Oct, morning');
    expect(bookedWords({ days: ['2026-10-07', '2026-10-08'], slot: 'full_day' })).toBe(
      'Wed 7 Oct to Thu 8 Oct, full day',
    );
  });

  it('moves it to another handyman after Ben has read what happens to the first one and the customer', async () => {
    const { calls } = open(
      booked(),
      answer('deskMoveJob', { jobId: JOB_ID, to: 'handyman', outcome: 'offered' }, { jobId: JOB_ID }),
    );
    const move = await panel();
    expect(move).toHaveTextContent('Booked for Wed 7 Oct, morning with Test Handyman.');

    await userEvent.click(within(move).getByRole('radio', { name: 'Test Handyman gave notice' }));
    await userEvent.click(within(move).getByRole('button', { name: 'To another handyman, same day' }));
    // Nothing is sent until he confirms.
    expect(posts(calls)).toEqual([]);
    const confirm = within(move).getByRole('group', { name: 'Confirm the move' });
    expect(confirm).toHaveTextContent('His pay for it is released, with no penalty.');
    expect(confirm).toHaveTextContent('He is not messaged about it: tell him yourself.');
    expect(confirm).toHaveTextContent('for Wed 7 Oct, morning at its fixed pay');
    expect(confirm).toHaveTextContent('If nobody takes it, it comes to your queue.');
    expect(confirm).toHaveTextContent('The customer keeps their day and their price');

    await userEvent.click(within(confirm).getByRole('button', { name: 'Move it to another handyman' }));
    expect(
      await within(move).findByText(
        'Offered to the next handyman at its fixed pay. The customer is told once somebody takes it.',
      ),
    ).toBeInTheDocument();
    expect(posts(calls)).toEqual([{ to: 'handyman', reason: 'handyman_notice' }]);
  });

  it('asks the customer for another day, saying their price and deposit stay and there is no fee', async () => {
    const { calls } = open(
      booked(),
      answer('deskMoveJob', { jobId: JOB_ID, to: 'day', outcome: 'link_sent' }, { jobId: JOB_ID }),
    );
    const move = await panel();
    await userEvent.click(within(move).getByRole('button', { name: 'To another day' }));
    const confirm = within(move).getByRole('group', { name: 'Confirm the move' });
    expect(confirm).toHaveTextContent(
      'Their price and their deposit stay the same and there is no fee. Nothing changes until they pick.',
    );
    // He can still leave it.
    await userEvent.click(within(confirm).getByRole('button', { name: 'Leave it' }));
    expect(within(move).queryByRole('group', { name: 'Confirm the move' })).not.toBeInTheDocument();
    expect(posts(calls)).toEqual([]);

    await userEvent.click(within(move).getByRole('button', { name: 'To another day' }));
    await userEvent.click(within(move).getByRole('button', { name: 'Send the customer the link' }));
    expect(
      await within(move).findByText('The customer has the link to choose another day.'),
    ).toBeInTheDocument();
    expect(posts(calls)).toEqual([{ to: 'day', reason: 'desk' }]);
  });

  it('says so when nobody could be asked, when the link is held, and when the move is refused', async () => {
    const first = open(
      booked(),
      answer('deskMoveJob', { jobId: JOB_ID, to: 'handyman', outcome: 'with_ben' }, { jobId: JOB_ID }),
    );
    let move = await panel();
    await userEvent.click(within(move).getByRole('button', { name: 'To another handyman, same day' }));
    await userEvent.click(within(move).getByRole('button', { name: 'Move it to another handyman' }));
    expect(
      await within(move).findByText('Nobody is free to take it that day. It is on your queue to place.'),
    ).toBeInTheDocument();
    first.unmount();

    const second = open(
      booked(),
      answer('deskMoveJob', { jobId: JOB_ID, to: 'day', outcome: 'link_held' }, { jobId: JOB_ID }),
    );
    move = await panel();
    await userEvent.click(within(move).getByRole('button', { name: 'To another day' }));
    await userEvent.click(within(move).getByRole('button', { name: 'Send the customer the link' }));
    expect(
      await within(move).findByText('The link could not be sent. It is on your queue: ring the customer.'),
    ).toBeInTheDocument();
    second.unmount();

    open(booked(), { [`POST ${MOVE}`]: refusal(409, 'offer_open') });
    move = await panel();
    await userEvent.click(within(move).getByRole('button', { name: 'To another handyman, same day' }));
    await userEvent.click(within(move).getByRole('button', { name: 'Move it to another handyman' }));
    expect(await within(move).findByRole('alert')).toHaveTextContent(
      'It is with another handyman to answer, or waiting to be placed. Settle that first.',
    );
  });

  it('shows a move that is open, and what cannot be done meanwhile', async () => {
    // Asked for another day: he can send the link again.
    const asked = open(booked({ move: { kind: 'day', reason: 'desk', requestedAt: NOW.toISOString() } }));
    let move = await panel();
    expect(within(move).getByRole('status')).toHaveTextContent(
      'The customer has been asked to choose another day. Nothing changes until they pick.',
    );
    expect(within(move).getByRole('button', { name: 'Send the link again' })).toBeEnabled();
    asked.unmount();

    // With Ben to place, nobody holding it: another day is not on offer, offering it round again is.
    const waiting = open(
      booked(
        {
          dayMovable: false,
          move: { kind: 'handyman', reason: 'handyman_notice', requestedAt: NOW.toISOString() },
        },
        null,
      ),
    );
    move = await panel();
    expect(move).toHaveTextContent('Booked for Wed 7 Oct, morning, with nobody holding it.');
    expect(within(move).getByRole('status')).toHaveTextContent(
      'Being moved to another handyman. The day and the price stay the same.',
    );
    expect(within(move).getByRole('button', { name: 'Offer it round again' })).toBeEnabled();
    expect(within(move).getByRole('button', { name: 'To another day' })).toBeDisabled();
    waiting.unmount();

    // In front of a handyman: nothing to press until he answers.
    open(
      booked(
        {
          movable: false,
          dayMovable: false,
          move: { kind: 'handyman', reason: 'desk', requestedAt: NOW.toISOString() },
        },
        null,
      ),
    );
    move = await panel();
    expect(move).toHaveTextContent('It is in front of a handyman now.');
    expect(within(move).queryByRole('button')).not.toBeInTheDocument();
  });

  it('is not on a job with nothing booked, nor on a handyman’s own job sheet', async () => {
    const unbooked = open(sheet({ viewer: 'desk', booking: null }));
    expect(await screen.findByRole('region', { name: 'For Ben' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Move this job' })).not.toBeInTheDocument();
    unbooked.unmount();

    open(sheet({ job: job(1, { stage: 'scheduled' }) }), {}, 'contractor');
    expect(await screen.findByRole('region', { name: 'The visit' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Move this job' })).not.toBeInTheDocument();
  });
});
