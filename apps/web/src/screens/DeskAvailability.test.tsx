// @vitest-environment jsdom
/**
 * One handyman's working days, as Ben keeps them: he confirms the working week (in his name), types a
 * day off or a one-off working day, takes a typed day back, and sees the fortnight customers are offered.
 */
import {
  ROLE_CAPABILITIES,
  type AvailabilityChangeView,
  type HandymanAvailabilityView,
} from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { assigned, deskHandyman, meAs } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const CRAIG = '00000000-0000-4000-8000-000000000911';
const AT = `/desk/handymen/${CRAIG}/availability`;
const PATH = `/v1/handymen/${CRAIG}/availability`;

const imported: HandymanAvailabilityView = {
  partyId: CRAIG,
  name: 'Test Handyman',
  state: 'unconfirmed',
  isStale: false,
  week: [1, 2, 3, 4, 5].map((dayOfWeek) => ({
    dayOfWeek,
    isActive: true,
    startTime: '08:00',
    endTime: '17:00',
    vouchedBy: null,
    vouchedAt: null,
  })),
  typedDays: [
    {
      day: '2026-10-09',
      isAvailable: false,
      startTime: null,
      endTime: null,
      setBy: 'Test Person',
      setAt: '2026-10-05T09:00:00.000Z',
    },
  ],
  diary: [
    {
      day: '2026-10-06',
      offered: false,
      basis: 'nothing',
      startTime: null,
      endTime: null,
      morningMinutes: 0,
      afternoonMinutes: 0,
    },
  ],
};

/** What the route answers once the week is confirmed. */
const confirmed: HandymanAvailabilityView = {
  ...imported,
  state: 'published',
  week: imported.week.map((row) => ({
    ...row,
    vouchedBy: 'Test Person',
    vouchedAt: '2026-10-06T10:00:00.000Z',
  })),
  diary: [
    {
      day: '2026-10-06',
      offered: true,
      basis: 'standing_pattern',
      startTime: '08:00',
      endTime: '17:00',
      morningMinutes: 240,
      afternoonMinutes: 240,
    },
  ],
};

const answers = (after: AvailabilityChangeView = { saved: true, clashes: [], diary: confirmed }) => ({
  ...answer('me', meAs('operator')),
  ...answer('handymanAvailability', imported, { partyId: CRAIG }),
  ...answer('setHandymanAvailability', after, { partyId: CRAIG }),
});
const posts = (calls: Array<{ method: string; path: string; body?: unknown }>) =>
  calls.filter((call) => call.method === 'POST' && call.path === PATH).map((call) => call.body);

describe('a handyman’s working days', () => {
  it('shows a week nobody has confirmed, so nothing is offered, and the fortnight ahead', async () => {
    renderApp({ answers: answers(), at: AT });
    expect(await screen.findByRole('heading', { name: 'Test Handyman: working days' })).toBeInTheDocument();
    expect(screen.getByText('Not confirmed: no day is offered')).toBeInTheDocument();
    const week = screen.getByRole('list', { name: 'Weekdays' });
    expect(within(week).getAllByText('Not confirmed by anyone yet')).toHaveLength(5);
    expect(within(week).getByLabelText('Monday starts')).toHaveValue('08:00');
    expect(within(week).queryByLabelText('Saturday starts')).not.toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Typed days' })).toHaveTextContent(
      'Fri 9 Oct day off · by Test Person',
    );
    expect(screen.getByRole('list', { name: 'Next two weeks' })).toHaveTextContent(
      'Tue 6 Octnot a working day',
    );
  });

  it('confirms the whole week in Ben’s name, and refuses hours that end before they start', async () => {
    const { calls } = renderApp({ answers: answers(), at: AT });
    const form = await screen.findByRole('form', { name: 'Working week for Test Handyman' });
    await userEvent.click(within(form).getByLabelText('Saturday'));
    const ends = within(form).getByLabelText('Saturday ends');
    await userEvent.clear(ends);
    await userEvent.type(ends, '07:00');
    await userEvent.click(within(form).getByRole('button', { name: 'Confirm working week' }));
    expect(within(form).getByRole('status')).toHaveTextContent(
      'Saturday: the hours must end after they start.',
    );
    expect(posts(calls)).toEqual([]);

    await userEvent.click(within(form).getByLabelText('Saturday'));
    await userEvent.click(within(form).getByRole('button', { name: 'Confirm working week' }));
    expect(await screen.findByText(/Working week confirmed in your name/)).toBeInTheDocument();
    expect(posts(calls)).toEqual([
      {
        week: [
          ...[1, 2, 3, 4, 5].map((dayOfWeek) => ({
            dayOfWeek,
            isActive: true,
            startTime: '08:00',
            endTime: '17:00',
          })),
          { dayOfWeek: 6, isActive: false, startTime: '08:00', endTime: '17:00' },
          { dayOfWeek: 0, isActive: false, startTime: '08:00', endTime: '17:00' },
        ],
      },
    ]);
    // The diary is read again, so what was stored shows.
    expect(calls.filter((call) => call.method === 'GET' && call.path === PATH).length).toBeGreaterThan(1);
  });

  it('types a day off and takes a typed day back', async () => {
    const { calls } = renderApp({ answers: answers(), at: AT });
    await userEvent.click(await screen.findByText('Add a day'));
    const form = screen.getByRole('form', { name: 'Add a day for Test Handyman' });
    await userEvent.click(within(form).getByRole('button', { name: 'Save day' }));
    expect(within(form).getByRole('status')).toHaveTextContent('Pick a day from today on.');
    await userEvent.type(within(form).getByLabelText('Day'), '2026-10-12');
    await userEvent.click(within(form).getByRole('button', { name: 'Save day' }));
    expect(await within(form).findByText('Mon 12 Oct saved in your name.')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Take back Fri 9 Oct' }));
    expect(await screen.findByText('Fri 9 Oct follows his working week again.')).toBeInTheDocument();
    expect(posts(calls)).toEqual([
      { days: [{ day: '2026-10-12', isAvailable: false }] },
      { clearDays: ['2026-10-09'] },
    ]);
  });

  it('names the Handy work a day off would shut, and saves only once Ben keeps it or asks for it to be moved', async () => {
    const live = answers({
      saved: false,
      clashes: [
        {
          jobId: '00000000-0000-4000-8000-000000000921',
          title: 'Fix the dripping kitchen tap',
          day: '2026-10-12',
          slot: 'am',
          status: 'confirmed',
        },
      ],
      diary: imported,
    });
    const { calls } = renderApp({ answers: live, at: AT });
    await userEvent.click(await screen.findByText('Add a day'));
    const form = screen.getByRole('form', { name: 'Add a day for Test Handyman' });
    await userEvent.type(within(form).getByLabelText('Day'), '2026-10-12');
    await userEvent.click(within(form).getByRole('button', { name: 'Save day' }));
    const question = await within(form).findByRole('group', { name: 'Handy work on those days' });
    expect(question).toHaveTextContent('Mon 12 Oct, morning: Fix the dripping kitchen tap (booked)');
    expect(within(form).queryByRole('status')).not.toBeInTheDocument();

    Object.assign(
      live,
      answer('setHandymanAvailability', { saved: true, clashes: [], diary: confirmed }, { partyId: CRAIG }),
    );
    await userEvent.click(within(question).getByRole('button', { name: 'Ask Ben to move it' }));
    expect(await within(form).findByText('Mon 12 Oct saved in your name.')).toBeInTheDocument();
    expect(within(form).queryByRole('group', { name: 'Handy work on those days' })).not.toBeInTheDocument();
    expect(posts(calls)).toEqual([
      { days: [{ day: '2026-10-12', isAvailable: false }] },
      { days: [{ day: '2026-10-12', isAvailable: false }], clashes: 'move' },
    ]);
  });

  it('is reached from the handyman’s card', async () => {
    const { path } = renderApp({
      answers: {
        ...answers(),
        ...answer('deskHandymen', {
          people: [deskHandyman({ partyId: CRAIG })],
          spareMaskedNumbers: [],
        }),
      },
      at: '/desk/handymen',
    });
    await userEvent.click(await screen.findByRole('link', { name: 'Working days and days off' }));
    expect(path()).toBe(AT);
    expect(await screen.findByRole('heading', { name: 'Test Handyman: working days' })).toBeInTheDocument();
  });
});

describe('his own working days', () => {
  const ME = '00000000-0000-4000-8000-000000000900';
  const OWN = `/v1/handymen/${ME}/availability`;
  const own = (view: HandymanAvailabilityView) => ({ ...view, partyId: ME, name: 'Test Person' });
  const mine = () => ({
    ...answer('me', meAs('contractor')),
    ...answer('handymanWork', { offers: [], toApprove: [], quoted: [], booked: [] }),
    ...answer('handymanAvailability', own(imported), { partyId: ME }),
    ...answer(
      'setHandymanAvailability',
      { saved: true, clashes: [], diary: own(confirmed) },
      { partyId: ME },
    ),
  });

  it('shows one calendar of weekdays: a tap moves a day on, and the taps are saved together', async () => {
    // The harness clock stands at the fixtures' week; days later in it are still ahead of him.
    const { calls } = renderApp({
      at: '/days',
      answers: {
        ...mine(),
        ...answer('handymanWork', {
          offers: [],
          toApprove: [],
          quoted: [],
          booked: [
            assigned(4, {
              title: 'Fit a worktop',
              bookingDay: '2026-10-08',
              bookingDays: ['2026-10-08'],
              bookingSlot: 'am',
            }),
          ],
        }),
      },
    });
    // Four weeks of weekdays, five across: no weekend, no usual-week form, nothing to open.
    const calendar = await screen.findByRole('list', { name: 'Calendar' });
    expect(within(calendar).getAllByRole('listitem')).toHaveLength(20);
    expect(screen.queryByRole('form', { name: 'My working week' })).not.toBeInTheDocument();
    // His usual week makes the 12th a full day. One tap makes it a morning, a second an afternoon.
    const monday = within(calendar).getByRole('button', { name: 'Mon 12 Oct, full day' });
    await userEvent.click(monday);
    expect(monday).toHaveAccessibleName('Mon 12 Oct, morning');
    await userEvent.click(monday);
    expect(monday).toHaveAccessibleName('Mon 12 Oct, afternoon');
    // No words on the card: the morning is the top half, the afternoon the bottom, green when open.
    expect(monday).toHaveTextContent(/^12$/);
    expect(monday).toHaveClass('t-shut', 'b-free');
    // Three taps take a full day round to off.
    await userEvent.click(within(calendar).getByRole('button', { name: 'Tue 13 Oct, full day' }));
    await userEvent.click(within(calendar).getByRole('button', { name: 'Tue 13 Oct, morning' }));
    await userEvent.click(within(calendar).getByRole('button', { name: 'Tue 13 Oct, afternoon' }));
    expect(within(calendar).getByRole('button', { name: 'Tue 13 Oct, off' })).toHaveClass('t-shut', 'b-shut');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // One save, a moment after the last tap, with each day as it was left.
    expect(await screen.findByRole('status')).toHaveTextContent('Saved.');
    expect(
      calls.filter((call) => call.method === 'POST' && call.path === OWN).map((call) => call.body),
    ).toEqual([
      {
        days: [
          { day: '2026-10-12', isAvailable: true, startTime: '12:00', endTime: '17:00' },
          { day: '2026-10-13', isAvailable: false },
        ],
      },
    ]);
    // The morning job fills the top half of its day in the booked colour, and the day opens the job.
    const bookedDay = within(calendar).getByRole('link', { name: /^Thu 8 Oct, .*1 job booked$/ });
    expect(bookedDay).toHaveClass('t-booked', 'b-free');
    expect(bookedDay).toHaveAttribute('href', expect.stringMatching(/^\/jobs\//));
    const job = within(screen.getByRole('list', { name: 'Jobs booked' })).getByRole('link');
    expect(job).toHaveAttribute('href', expect.stringMatching(/^\/jobs\//));
    expect(job).toHaveTextContent('Fit a worktopThu 8 Oct · morning');
  });

  it('is reached from his account sheet, on his own screen', async () => {
    const { path } = renderApp({ answers: mine(), at: '/work' });
    await userEvent.click(await screen.findByRole('button', { name: /Your account/ }));
    await userEvent.click(screen.getByRole('link', { name: 'My working days' }));
    expect(path()).toBe('/days');
    expect(await screen.findByRole('heading', { name: 'My working days' })).toBeInTheDocument();
    // His screen, not Ben's: no desk tabs and no way back to the handymen list.
    expect(screen.queryByRole('link', { name: '← Handymen' })).not.toBeInTheDocument();
    expect(await screen.findByRole('list', { name: 'Calendar' })).toBeInTheDocument();
  });

  it('is not on Ben’s account: he keeps diaries from the desk', () => {
    expect(ROLE_CAPABILITIES.operator).not.toContain('diary.manage_own');
  });
});
