// @vitest-environment jsdom
/** Me: his diary for this week and next, with one-off days by tap, his pay, and sign out. */
import type { HandymanAvailabilityView } from '@handy-os/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ukDayOf } from '../quote/format';
import { meAs } from '../test/fixtures';
import { answer, renderApp, type Call } from '../test/harness';
import { weekDays } from './WeekStrip';

const ME = '00000000-0000-4000-8000-000000000900';
const OWN = `/v1/handymen/${ME}/availability`;
const WORKTOP = '00000000-0000-4000-8000-000000000a01';
const SHELF = '00000000-0000-4000-8000-000000000a02';

// The harness clock is Tuesday 6 October 2026, 11:00 in London: the diary runs Mon 5 to Sun 18.
const diary: HandymanAvailabilityView = {
  partyId: ME,
  name: 'Test Person',
  state: 'published',
  week: [1, 2, 3, 4, 5].map((dayOfWeek) => ({
    dayOfWeek,
    isActive: true,
    evening: false,
    startTime: '08:00',
    endTime: '17:00',
    vouchedBy: 'Test Person',
    vouchedAt: '2026-10-01T09:00:00.000Z',
    lapsed: false,
  })),
  typedDays: [
    {
      day: '2026-10-07',
      isAvailable: false,
      evening: false,
      startTime: null,
      endTime: null,
      setBy: 'Test Person',
      setAt: '2026-10-05T09:00:00.000Z',
    },
  ],
  onCallNights: [],
  diary: [],
  bookings: [
    {
      jobId: WORKTOP,
      title: 'Fit a worktop',
      area: 'Nottingham NG2',
      day: '2026-10-08',
      startTime: '09:00',
      minutes: 120,
      status: 'confirmed',
    },
    {
      jobId: SHELF,
      title: 'Put up a shelf',
      area: 'Nottingham NG5',
      day: '2026-10-12',
      startTime: '11:00',
      minutes: 120,
      status: 'confirmed',
    },
  ],
};

const answers = () => ({
  ...answer('me', meAs('contractor')),
  ...answer('handymanWork', { offers: [], quoted: [], booked: [] }),
  ...answer('handymanAvailability', diary, { partyId: ME }),
  ...answer('setHandymanAvailability', { saved: true, clashes: [], diary }, { partyId: ME }),
});
const posts = (calls: Call[]) =>
  calls.filter((call) => call.method === 'POST' && call.path === OWN).map((call) => call.body);

describe('Me', () => {
  it('shows his diary for this week and next, Monday first, with his working days a row below', async () => {
    renderApp({ at: '/me', answers: answers() });
    const panel = await screen.findByRole('region', { name: 'My diary' });
    expect(panel).toHaveTextContent('5 to 18 October');
    const days = within(panel).getAllByRole('button', { name: /day \d+:/ });
    expect(days).toHaveLength(14);
    expect(days[0]).toHaveAccessibleName('Monday 5: all day');
    // Gone days are faded and cannot be changed; today is outlined.
    expect(days[0]).toHaveClass('past');
    expect(days[0]).toBeDisabled();
    expect(days[1]).toHaveClass('today');
    // His typed day off and the weekend have no bar and a dashed edge.
    expect(days[2]).toHaveAccessibleName('Wednesday 7: off');
    expect(days[2]).toHaveClass('off');
    expect(days[5]).toHaveClass('off');
    expect(days[5]!.querySelector('.hs-diary-bar')).toBeNull();
    // Booked work sits on the bar at its real time: 9am to 11am of an 8am to 6pm day.
    expect(days[3]).toHaveAccessibleName('Thursday 8: 1 booked, all day');
    const job = days[3]!.querySelector<HTMLElement>('.hs-diary-bar .job')!;
    expect(job.style.left).toBe('10%');
    expect(job.style.right).toBe('70%');
    // No colour key and no words on a free day.
    expect(days[4]).toHaveTextContent(/^9$/);
    expect(screen.getByRole('link', { name: 'My working days' })).toHaveAttribute('href', '/days');
    expect(screen.getByRole('link', { name: 'My pay' })).toHaveAttribute('href', '/statements');
  });

  // The task's goal: a home visit pays him through the same payouts as a job, so his week counts it.
  it('counts a home visit’s pay in this week’s cards', async () => {
    const visit = {
      visitId: '00000000-0000-4000-8000-000000000001',
      address: '14 Test Road, Beeston, NG9 2AB',
      // This week's Thursday: the cards read the browser's own week, whatever day the test runs.
      day: weekDays(ukDayOf(new Date()))[3]!,
      slot: 'am' as const,
      finished: false,
      payPence: 6000,
      owedPence: 0,
      paidPence: 0,
    };
    renderApp({
      at: '/me',
      answers: {
        ...answers(),
        ...answer('handymanWork', { offers: [], quoted: [], booked: [], visits: [visit] }),
      },
    });
    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'My pay' })).toHaveTextContent('Booked£60.00'),
    );
  });

  // Confirmed days only: a lapsed usual day is closed to customers, and his diary must say why.
  it('shows lapsed usual days as off and says how to open them', async () => {
    const lapsed = { ...diary, week: diary.week.map((row) => ({ ...row, lapsed: true })) };
    renderApp({
      at: '/me',
      answers: { ...answers(), ...answer('handymanAvailability', lapsed, { partyId: ME }) },
    });
    const panel = await screen.findByRole('region', { name: 'My diary' });
    expect(within(panel).getByRole('button', { name: 'Friday 9: off' })).toHaveClass('off');
    expect(panel).toHaveTextContent(
      'Customers cannot book your usual days until you confirm them. Use Confirm these days in My working days, reply YES to the weekly WhatsApp message, or tap the days you can work.',
    );
  });

  it('moves a free day on with each tap and saves it as a one-off for that date', async () => {
    const { calls } = renderApp({ at: '/me', answers: answers() });
    const panel = await screen.findByRole('region', { name: 'My diary' });
    const friday = within(panel).getByRole('button', { name: 'Friday 9: all day' });
    await userEvent.click(friday);
    expect(friday).toHaveAccessibleName('Friday 9: morning');
    await userEvent.click(friday);
    expect(friday).toHaveAccessibleName('Friday 9: afternoon');
    await userEvent.click(friday);
    expect(friday).toHaveAccessibleName('Friday 9: off');
    expect(friday).toHaveClass('off');
    await waitFor(() =>
      expect(posts(calls)).toEqual([{ days: [{ day: '2026-10-09', isAvailable: false }] }]),
    );
    // Nothing is said under a free day.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows a booked day’s work on the first tap, and never closes a half with work in it', async () => {
    const { calls } = renderApp({ at: '/me', answers: answers() });
    const panel = await screen.findByRole('region', { name: 'My diary' });
    const thursday = within(panel).getByRole('button', { name: 'Thursday 8: 1 booked, all day' });
    await userEvent.click(thursday);
    expect(thursday).toHaveAttribute('aria-pressed', 'true');
    expect(panel).toHaveTextContent('Thursday 8 October');
    expect(panel).toHaveTextContent('09:00 · 2h');
    expect(panel).toHaveTextContent('Fit a worktop · Nottingham NG2');
    // The work is in the morning: the next tap makes it a morning, then back to all day, never an
    // afternoon or off.
    await userEvent.click(thursday);
    expect(thursday).toHaveAccessibleName('Thursday 8: 1 booked, morning');
    await waitFor(() =>
      expect(posts(calls)).toEqual([
        { days: [{ day: '2026-10-08', isAvailable: true, startTime: '08:00', endTime: '12:00' }] },
      ]),
    );
    // Work across midday holds both halves: there is nothing a tap can move it to.
    const monday = within(panel).getByRole('button', { name: 'Monday 12: 1 booked, all day' });
    await userEvent.click(monday);
    await userEvent.click(monday);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'That shuts a day with Handy work on it. Ask Ben to move it.',
    );
  });

  // The ruling on the diary: a day held for a paid job nobody has claimed is marked as waiting for a
  // claim and not the holder's own, and only Ben moves it unless it is a flexible job's (below).
  it('marks a day held for an unclaimed paid job as waiting for a claim, not his work', async () => {
    const held = { ...diary, bookings: [{ ...diary.bookings[0]!, status: 'to_claim' as const }] };
    const { calls } = renderApp({
      at: '/me',
      answers: { ...answers(), ...answer('handymanAvailability', held, { partyId: ME }) },
    });
    const panel = await screen.findByRole('region', { name: 'My diary' });
    const thursday = within(panel).getByRole('button', {
      name: 'Thursday 8: 1 waiting for a claim, all day',
    });
    // Outlined on the bar, never filled as his own work is.
    expect(thursday.querySelector('.hs-diary-bar .to-claim')).not.toBeNull();
    expect(thursday.querySelector('.hs-diary-bar .job')).toBeNull();
    await userEvent.click(thursday);
    expect(panel).toHaveTextContent('Fit a worktop · Nottingham NG2');
    expect(panel).toHaveTextContent('Paid job waiting for a claim. Not yours yet.');
    // Its half still cannot be shut by a tap: morning is the only other kind of day offered.
    await userEvent.click(thursday);
    expect(thursday).toHaveAccessibleName('Thursday 8: 1 waiting for a claim, morning');
    await waitFor(() =>
      expect(posts(calls)).toEqual([
        { days: [{ day: '2026-10-08', isAvailable: true, startTime: '08:00', endTime: '12:00' }] },
      ]),
    );
  });

  // The captain's answer at review: a handyman may shut a day held for a flexible job, and Handy
  // moves the held job.
  it('closes a half held for a flexible job once he says to move it, and not before', async () => {
    const hold = { ...diary.bookings[0]!, status: 'to_claim' as const, movable: true as const };
    const view = { ...diary, bookings: [hold] };
    const asks = {
      saved: false,
      clashes: [
        {
          jobId: WORKTOP,
          title: 'Fit a worktop',
          day: '2026-10-08',
          slot: 'am' as const,
          status: 'to_claim' as const,
          movable: true as const,
        },
      ],
      diary: view,
    };
    const live = {
      ...answers(),
      ...answer('handymanAvailability', view, { partyId: ME }),
      ...answer('setHandymanAvailability', asks, { partyId: ME }),
    };
    const { calls } = renderApp({ at: '/me', answers: live });
    const panel = await screen.findByRole('region', { name: 'My diary' });
    const thursday = within(panel).getByRole('button', {
      name: 'Thursday 8: 1 waiting for a claim, all day',
    });
    // The work first, then morning, afternoon and off.
    for (let taps = 0; taps < 4; taps++) await userEvent.click(thursday);
    expect(thursday).toHaveAccessibleName('Thursday 8: 1 waiting for a claim, off');
    const question = await screen.findByRole('group', { name: 'Handy work on those days' });
    expect(question).toHaveTextContent('Handy is holding that time for a paid job.');
    expect(question).toHaveTextContent('Thursday 8 October: Fit a worktop');
    const off = { day: '2026-10-08', isAvailable: false };
    expect(posts(calls)).toEqual([{ days: [off] }]);

    Object.assign(
      live,
      answer('setHandymanAvailability', { saved: true, clashes: [], diary }, { partyId: ME }),
    );
    await userEvent.click(within(question).getByRole('button', { name: 'Shut it and move the job' }));
    await waitFor(() => expect(posts(calls)).toEqual([{ days: [off] }, { days: [off], clashes: 'move' }]));
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: 'Handy work on those days' })).not.toBeInTheDocument(),
    );
  });
});

// The intent: home visits appear in the handyman's calendar labels.
describe('a home visit in My diary', () => {
  it('counts on its day, sits on the bar at its time, and opens from the first tap', async () => {
    const VISIT = '00000000-0000-4000-8000-000000000a03';
    const visiting: HandymanAvailabilityView = {
      ...diary,
      homeVisits: [
        {
          visitId: VISIT,
          landlordId: '00000000-0000-4000-8000-000000000a04',
          area: 'Beeston NG9',
          day: '2026-10-09',
          startTime: '09:00',
          minutes: 120,
        },
      ],
    };
    const { calls } = renderApp({
      at: '/me',
      answers: { ...answers(), ...answer('handymanAvailability', visiting, { partyId: ME }) },
    });
    const panel = await screen.findByRole('region', { name: 'My diary' });
    const friday = within(panel).getByRole('button', { name: 'Friday 9: 1 home visit booked, all day' });
    const bar = friday.querySelector<HTMLElement>('.hs-diary-bar .job')!;
    expect([bar.style.left, bar.style.right]).toEqual(['10%', '70%']);
    await userEvent.click(friday);
    expect(within(panel).getByRole('link', { name: 'Home visit' })).toHaveAttribute(
      'href',
      `/visits/${VISIT}`,
    );
    expect(panel).toHaveTextContent('Beeston NG9');
    expect(posts(calls)).toEqual([]);
  });
});

// Intent (approved plan for evening work): My diary switches a date's evening on or off, and its day
// bar reaches 9pm when the evening is on.
describe('evenings in My diary', () => {
  const friday = {
    day: '2026-10-09',
    isAvailable: true,
    evening: true,
    startTime: '08:00',
    endTime: '17:00',
    setBy: 'Test Person',
    setAt: '2026-10-05T09:00:00.000Z',
  };

  it('switches the evening of each day tapped, and leaves its daytime alone', async () => {
    const { calls } = renderApp({ at: '/me', answers: answers() });
    const panel = await screen.findByRole('region', { name: 'My diary' });
    await userEvent.click(within(panel).getByRole('button', { name: 'Evenings 6pm–9pm' }));
    const day = within(panel).getByRole('button', { name: 'Friday 9: all day' });
    const saturday = within(panel).getByRole('button', { name: 'Saturday 10: off' });
    await userEvent.click(day);
    await userEvent.click(saturday);
    expect(day).toHaveAccessibleName('Friday 9: all day, evening on');
    expect(saturday).toHaveAccessibleName('Saturday 10: off, evening on');
    expect(saturday).not.toHaveClass('off');
    await waitFor(() =>
      expect(posts(calls)).toEqual([
        {
          days: [
            { day: '2026-10-09', evening: true },
            { day: '2026-10-10', evening: true },
          ],
        },
      ]),
    );
  });

  it('draws its bars to 9pm once an evening is on, and a day tapped to off loses it', async () => {
    const view = { ...diary, typedDays: [...diary.typedDays, friday] };
    const { calls } = renderApp({
      at: '/me',
      answers: { ...answers(), ...answer('handymanAvailability', view, { partyId: ME }) },
    });
    const panel = await screen.findByRole('region', { name: 'My diary' });
    const day = within(panel).getByRole('button', { name: 'Friday 9: all day, evening on' });
    // 6pm to 9pm of a bar that runs from 8am to 9pm.
    const evening = day.querySelector<HTMLElement>('.hs-diary-bar .evening')!;
    expect(Number.parseFloat(evening.style.left)).toBeCloseTo(76.92, 1);
    expect(evening.style.right).toBe('0%');
    for (let taps = 0; taps < 3; taps++) await userEvent.click(day);
    expect(day).toHaveAccessibleName('Friday 9: off');
    await waitFor(() =>
      expect(posts(calls)).toEqual([{ days: [{ day: '2026-10-09', isAvailable: false }] }]),
    );
  });

  // The task's goal: "add the handyman app guide", shown only while the day packer is on.
  it('shows no guide on how jobs are given out while the day packer is off', async () => {
    renderApp({ at: '/me', answers: answers() });
    await screen.findByRole('region', { name: 'My diary' });
    expect(screen.queryByText('How jobs are given out')).toBeNull();
  });

  it('says he is offered jobs, gets a head start, comes first at his home, and is last in line after a late hand-back', async () => {
    renderApp({
      at: '/me',
      answers: {
        ...answers(),
        ...answer('handymanWork', {
          offers: [],
          quoted: [],
          booked: [],
          jobGuide: {
            strategy: 'full_days',
            headStartMinutes: 10,
            handBackMinutes: 90,
            lateHandback: 'last_in_line',
          },
        }),
      },
    });
    const guide = await screen.findByText('How jobs are given out');
    const text = guide.closest('details')!.textContent!;
    expect(text).toContain('never orders you');
    expect(text).toContain('10 minutes before the others');
    expect(text).toContain('a day you already work nearby, then a day it fills, then the least driving.');
    expect(text).toContain('the one who last worked at the home comes first.');
    expect(text).toContain(
      'other than within the free 90 minutes you get when a booking is made for you, puts you last in line for new jobs for 7 days. You can still book and claim jobs.',
    );
  });
});
