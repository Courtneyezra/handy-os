// @vitest-environment jsdom
/**
 * One handyman's working days, as Ben keeps them and as he keeps his own: the one calendar of weekdays,
 * each tap moving a day on, saved together in the name of whoever tapped. A usual week nobody has
 * confirmed lately is closed to customers (the founder's ask for live availability), and shows so.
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
import { answer, renderApp, teamAround } from '../test/harness';

const CRAIG = '00000000-0000-4000-8000-000000000911';
const AT = `/desk/handymen/${CRAIG}/availability`;
const PATH = `/v1/handymen/${CRAIG}/availability`;

const imported: HandymanAvailabilityView = {
  partyId: CRAIG,
  name: 'Test Handyman',
  state: 'unconfirmed',
  week: [1, 2, 3, 4, 5].map((dayOfWeek) => ({
    dayOfWeek,
    isActive: true,
    evening: false,
    startTime: '08:00',
    endTime: '17:00',
    vouchedBy: null,
    vouchedAt: null,
    lapsed: false,
  })),
  typedDays: [
    {
      day: '2026-10-09',
      isAvailable: false,
      evening: false,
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
      eveningMinutes: 0,
    },
  ],
  onCallNights: [],
  bookings: [],
};

/** A confirmed week gone stale, with a Saturday of other hours and a Sunday switched off. */
const stale: HandymanAvailabilityView = {
  ...imported,
  state: 'lapsed',
  week: [
    ...imported.week.map((row) => ({
      ...row,
      vouchedBy: 'Test Person',
      vouchedAt: '2026-09-01T10:00:00.000Z',
      lapsed: true,
    })),
    {
      dayOfWeek: 6,
      isActive: true,
      evening: false,
      startTime: '09:00',
      endTime: '12:00',
      vouchedBy: 'Test Person',
      vouchedAt: '2026-09-01T10:00:00.000Z',
      lapsed: true,
    },
    {
      dayOfWeek: 0,
      isActive: false,
      evening: false,
      startTime: '09:00',
      endTime: '12:00',
      vouchedBy: 'Test Person',
      vouchedAt: '2026-09-01T10:00:00.000Z',
      lapsed: false,
    },
  ],
};
/** What pressing Confirm these days writes for it: the days that are on, as they stand. */
const staleConfirmed = {
  week: [
    ...[1, 2, 3, 4, 5].map((dayOfWeek) => ({
      dayOfWeek,
      isActive: true,
      evening: false,
      startTime: '08:00',
      endTime: '17:00',
    })),
    { dayOfWeek: 6, isActive: true, evening: false, startTime: '09:00', endTime: '12:00' },
  ],
};
const STALE_DAYS = 'Usual days: Mon to Fri 08:00 to 17:00; Sat 09:00 to 12:00.';

/** What the route answers once the week is confirmed. */
const confirmed: HandymanAvailabilityView = {
  ...imported,
  state: 'published',
  week: imported.week.map((row) => ({
    ...row,
    vouchedBy: 'Test Person',
    vouchedAt: '2026-10-06T10:00:00.000Z',
    lapsed: false,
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
      eveningMinutes: 0,
    },
  ],
};

/** Ben's working-days screen stands in the handyman's record on the desk's Team view (ruling 290). */
const CRAIGS = [deskHandyman({ partyId: CRAIG })];
const answers = (after: AvailabilityChangeView = { saved: true, clashes: [], diary: confirmed }) => ({
  ...answer('me', meAs('operator')),
  ...answer('deskHandymen', { people: CRAIGS, spareMaskedNumbers: [] }),
  ...teamAround(CRAIGS),
  ...answer('handymanAvailability', imported, { partyId: CRAIG }),
  ...answer('setHandymanAvailability', after, { partyId: CRAIG }),
});
const posts = (calls: Array<{ method: string; path: string; body?: unknown }>) =>
  calls.filter((call) => call.method === 'POST' && call.path === PATH).map((call) => call.body);

describe('a handyman’s working days', () => {
  it('shows his calendar, with a week nobody has confirmed as off, so nothing is offered', async () => {
    renderApp({ answers: answers(), at: AT });
    expect(await screen.findByRole('heading', { name: 'Test Handyman: working days' })).toBeInTheDocument();
    expect(screen.getByText('No day offered to customers yet')).toBeInTheDocument();
    // The same calendar he keeps: four weeks of weekdays, and no week form or day form beside it.
    const calendar = screen.getByRole('list', { name: 'Calendar' });
    expect(within(calendar).getAllByRole('listitem')).toHaveLength(20);
    expect(within(calendar).getByRole('button', { name: 'Mon 12 Oct, off' })).toHaveClass('t-shut', 'b-shut');
    expect(within(calendar).getByRole('button', { name: 'Fri 9 Oct, off' })).toBeInTheDocument();
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('saves Ben’s taps together, through the same route, and shows the diary again', async () => {
    const { calls } = renderApp({ answers: answers(), at: AT });
    const calendar = await screen.findByRole('list', { name: 'Calendar' });
    await userEvent.click(within(calendar).getByRole('button', { name: 'Mon 12 Oct, off' }));
    await userEvent.click(within(calendar).getByRole('button', { name: 'Tue 13 Oct, off' }));
    await userEvent.click(within(calendar).getByRole('button', { name: 'Tue 13 Oct, full day' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Saved.');
    expect(posts(calls)).toEqual([
      {
        days: [
          { day: '2026-10-12', isAvailable: true, startTime: '08:00', endTime: '17:00' },
          { day: '2026-10-13', isAvailable: true, startTime: '08:00', endTime: '12:00' },
        ],
      },
    ]);
    expect(calls.filter((call) => call.method === 'GET' && call.path === PATH).length).toBeGreaterThan(1);
  });

  it('names the Handy work a day off would shut, and saves only once Ben keeps it or moves it', async () => {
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
      diary: confirmed,
    });
    Object.assign(live, answer('handymanAvailability', confirmed, { partyId: CRAIG }));
    const { calls } = renderApp({ answers: live, at: AT });
    const calendar = await screen.findByRole('list', { name: 'Calendar' });
    // A confirmed week opens Monday as a full day; three taps take it round to off.
    await userEvent.click(within(calendar).getByRole('button', { name: 'Mon 12 Oct, full day' }));
    await userEvent.click(within(calendar).getByRole('button', { name: 'Mon 12 Oct, morning' }));
    await userEvent.click(within(calendar).getByRole('button', { name: 'Mon 12 Oct, afternoon' }));
    const question = await screen.findByRole('group', { name: 'Handy work on those days' });
    expect(question).toHaveTextContent('Mon 12 Oct, morning: Fix the dripping kitchen tap (booked)');

    Object.assign(
      live,
      answer('setHandymanAvailability', { saved: true, clashes: [], diary: confirmed }, { partyId: CRAIG }),
    );
    await userEvent.click(within(question).getByRole('button', { name: 'Move it to another day' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Saved.');
    expect(screen.queryByRole('group', { name: 'Handy work on those days' })).not.toBeInTheDocument();
    expect(posts(calls)).toEqual([
      { days: [{ day: '2026-10-12', isAvailable: false }] },
      { days: [{ day: '2026-10-12', isAvailable: false }], clashes: 'move' },
    ]);
  });

  // Only the handyman is held back from a job nobody has claimed: Ben decides what becomes of it, and
  // the review of this change settled that his choice is worded as what happens to such a job.
  const PAID = 'Moving a paid job nobody has claimed passes its day to another handyman.';
  const FLEXIBLE = 'Moving a paid flexible job nobody has claimed moves it to another day or handyman.';
  const PAYING =
    'Whether you keep or move it, a job being paid for passes to another handyman when the payment lands.';
  it.each([
    [['to_claim'], ['paid job waiting for a claim'], [PAID], 'Pass it to another handyman'],
    [['to_claim movable'], ['paid job waiting for a claim'], [FLEXIBLE], 'Move the held job'],
    [['awaiting_payment'], ['job being paid for'], [PAYING], 'Pass it to another handyman'],
    [['confirmed', 'to_claim'], ['booked', 'paid job waiting for a claim'], [PAID], 'Move the work'],
  ] as const)(
    'tells Ben what moving %s work does, and leaves him both choices',
    async (statuses, marks, says, move) => {
      const live = answers({
        saved: false,
        clashes: statuses.map((row, index) => ({
          jobId: `00000000-0000-4000-8000-00000000092${index}`,
          title: 'Fit a curtain pole',
          day: '2026-10-12',
          slot: 'am' as const,
          status: row === 'to_claim movable' ? ('to_claim' as const) : row,
          ...(row === 'to_claim movable' ? { movable: true as const } : {}),
        })),
        diary: confirmed,
      });
      Object.assign(live, answer('handymanAvailability', confirmed, { partyId: CRAIG }));
      const { calls } = renderApp({ answers: live, at: AT });
      const calendar = await screen.findByRole('list', { name: 'Calendar' });
      await userEvent.click(within(calendar).getByRole('button', { name: 'Mon 12 Oct, full day' }));
      await userEvent.click(within(calendar).getByRole('button', { name: 'Mon 12 Oct, morning' }));
      await userEvent.click(within(calendar).getByRole('button', { name: 'Mon 12 Oct, afternoon' }));

      const question = await screen.findByRole('group', { name: 'Handy work on those days' });
      for (const mark of marks)
        expect(question).toHaveTextContent(`Mon 12 Oct, morning: Fit a curtain pole (${mark})`);
      expect(question).not.toHaveTextContent('not yours');
      for (const words of says) expect(question).toHaveTextContent(words);
      expect(question).toHaveTextContent('you get a Paid, no date card.');
      expect(
        within(question)
          .getAllByRole('button')
          .map((button) => button.textContent),
      ).toEqual(['Keep the Handy job', move, 'Change nothing']);
      await userEvent.click(within(question).getByRole('button', { name: move }));
      expect(posts(calls).at(-1)).toEqual({
        days: [{ day: '2026-10-12', isAvailable: false }],
        clashes: 'move',
      });
    },
  );

  // The captain's choice at review: a Confirm these days button reopens a lapsed week for Ben too.
  it('lets Ben confirm a lapsed usual week, naming the days he vouches for', async () => {
    const live = { ...answers(), ...answer('handymanAvailability', stale, { partyId: CRAIG }) };
    const { calls } = renderApp({ answers: live, at: AT });
    const button = await screen.findByRole('button', { name: 'Confirm these days' });
    expect(screen.getByText(STALE_DAYS)).toBeVisible();
    Object.assign(live, answer('handymanAvailability', confirmed, { partyId: CRAIG }));
    await userEvent.click(button);
    expect(await screen.findByRole('status')).toHaveTextContent('Confirmed.');
    expect(posts(calls)).toEqual([staleConfirmed]);
    expect(screen.queryByRole('button', { name: 'Confirm these days' })).not.toBeInTheDocument();
  });

  it('offers no confirm button for a week that has not lapsed', async () => {
    renderApp({
      answers: { ...answers(), ...answer('handymanAvailability', confirmed, { partyId: CRAIG }) },
      at: AT,
    });
    await screen.findByRole('list', { name: 'Calendar' });
    expect(screen.queryByRole('button', { name: 'Confirm these days' })).not.toBeInTheDocument();
  });

  it('is reached from his Details, opens in the record’s place, and leads back to them', async () => {
    const { path } = renderApp({ answers: answers(), at: `/desk/handymen/${CRAIG}` });
    await userEvent.click(await screen.findByRole('link', { name: /^Working days/ }));
    expect(path()).toBe(`/desk/team/${CRAIG}/days`);
    const days = await screen.findByRole('region', { name: 'Working days' });
    expect(
      await within(days).findByRole('heading', { name: 'Test Handyman: working days' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('tab')).toBeNull();
    await userEvent.click(within(days).getByRole('link', { name: 'Back to his details' }));
    expect(path()).toBe(`/desk/team/${CRAIG}/details`);
    expect(await screen.findByRole('tab', { name: 'Details' })).toHaveAttribute('aria-selected', 'true');
  });
});

describe('his own working days', () => {
  const ME = '00000000-0000-4000-8000-000000000900';
  const OWN = `/v1/handymen/${ME}/availability`;
  const own = (view: HandymanAvailabilityView) => ({ ...view, partyId: ME, name: 'Test Person' });
  const mine = () => ({
    ...answer('me', meAs('contractor')),
    ...answer('handymanWork', { offers: [], quoted: [], booked: [] }),
    ...answer('handymanAvailability', own(confirmed), { partyId: ME }),
    ...answer(
      'setHandymanAvailability',
      { saved: true, clashes: [], diary: own(confirmed) },
      { partyId: ME },
    ),
  });

  // The captain's choice for the working-days page: mark a held job nobody has claimed as not theirs
  // and have them ask Ben, as My diary does.
  it.each([
    ['to_claim', 'paid job waiting for a claim, not yours yet'],
    ['awaiting_payment', 'job being paid for, not yours yet'],
  ] as const)('marks a %s job on a day they would shut, and only has them ask Ben', async (status, mark) => {
    const clash = {
      jobId: '00000000-0000-4000-8000-000000000921',
      title: 'Fit a curtain pole',
      day: '2026-10-12',
      slot: 'am' as const,
      status,
    };
    const { calls } = renderApp({
      at: '/days',
      answers: {
        ...mine(),
        ...answer(
          'setHandymanAvailability',
          { saved: false, clashes: [clash], diary: own(confirmed) },
          { partyId: ME },
        ),
      },
    });
    const calendar = await screen.findByRole('list', { name: 'Calendar' });
    await userEvent.click(within(calendar).getByRole('button', { name: 'Mon 12 Oct, full day' }));
    await userEvent.click(within(calendar).getByRole('button', { name: 'Mon 12 Oct, morning' }));
    await userEvent.click(within(calendar).getByRole('button', { name: 'Mon 12 Oct, afternoon' }));

    const sheet = await screen.findByRole('group', { name: 'Handy work on those days' });
    expect(sheet).toHaveTextContent('That shuts a day with Handy work on it. Ask Ben to move it.');
    expect(sheet).toHaveTextContent(`Mon 12 Oct, morning: Fit a curtain pole (${mark})`);
    const choices = within(sheet).getAllByRole('button');
    expect(choices.map((button) => button.textContent)).toEqual(['Change nothing']);

    await userEvent.click(choices[0]!);
    expect(screen.queryByRole('group', { name: 'Handy work on those days' })).not.toBeInTheDocument();
    expect(within(calendar).getByRole('button', { name: 'Mon 12 Oct, full day' })).toBeInTheDocument();
    expect(calls.filter((call) => call.method === 'POST' && call.path === OWN)).toHaveLength(1);
  });

  // The captain's answer at review: a handyman may shut a day held for a flexible job, and Handy
  // moves the held job.
  it('lets them shut a day held for a flexible job, moving it', async () => {
    const held = {
      saved: false,
      clashes: [
        {
          jobId: '00000000-0000-4000-8000-000000000921',
          title: 'Fit a curtain pole',
          day: '2026-10-12',
          slot: 'am' as const,
          status: 'to_claim' as const,
          movable: true as const,
        },
      ],
      diary: own(confirmed),
    };
    const live = { ...mine(), ...answer('setHandymanAvailability', held, { partyId: ME }) };
    const { calls } = renderApp({ at: '/days', answers: live });
    const calendar = await screen.findByRole('list', { name: 'Calendar' });
    await userEvent.click(within(calendar).getByRole('button', { name: 'Mon 12 Oct, full day' }));
    await userEvent.click(within(calendar).getByRole('button', { name: 'Mon 12 Oct, morning' }));
    await userEvent.click(within(calendar).getByRole('button', { name: 'Mon 12 Oct, afternoon' }));

    const sheet = await screen.findByRole('group', { name: 'Handy work on those days' });
    expect(sheet).toHaveTextContent('If you shut it, Handy moves the job to another day or handyman.');
    expect(
      within(sheet)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Shut it and move the job', 'Change nothing']);
    Object.assign(
      live,
      answer('setHandymanAvailability', { saved: true, clashes: [], diary: own(confirmed) }, { partyId: ME }),
    );
    await userEvent.click(within(sheet).getByRole('button', { name: 'Shut it and move the job' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Saved.');
    expect(calls.filter((call) => call.method === 'POST' && call.path === OWN).at(-1)?.body).toEqual({
      days: [{ day: '2026-10-12', isAvailable: false }],
      clashes: 'move',
    });
  });

  // Review finding on this change: booked work shut along with a held flexible job keeps its two
  // usual choices.
  it.each([
    ['Keep my booked work', 'keep'],
    ['Ask the customer to pick a day', 'move'],
  ] as const)('on a day with booked work and a held flexible job, offers %s', async (button, clashes) => {
    const clash = { title: 'Fit a curtain pole', day: '2026-10-12', slot: 'am' as const };
    const asks = {
      saved: false,
      clashes: [
        { ...clash, jobId: '00000000-0000-4000-8000-000000000921', status: 'confirmed' as const },
        {
          ...clash,
          jobId: '00000000-0000-4000-8000-000000000922',
          slot: 'pm' as const,
          status: 'to_claim' as const,
          movable: true as const,
        },
      ],
      diary: own(confirmed),
    };
    const live = { ...mine(), ...answer('setHandymanAvailability', asks, { partyId: ME }) };
    const { calls } = renderApp({ at: '/days', answers: live });
    const calendar = await screen.findByRole('list', { name: 'Calendar' });
    await userEvent.click(within(calendar).getByRole('button', { name: 'Mon 12 Oct, full day' }));
    await userEvent.click(within(calendar).getByRole('button', { name: 'Mon 12 Oct, morning' }));
    await userEvent.click(within(calendar).getByRole('button', { name: 'Mon 12 Oct, afternoon' }));

    const sheet = await screen.findByRole('group', { name: 'Handy work on those days' });
    expect(sheet).toHaveTextContent(
      'Either way, Handy moves the paid job waiting for a claim to another day or handyman. Your booked work stays if you keep it. Otherwise its customer is asked to pick another day.',
    );
    expect(
      within(sheet)
        .getAllByRole('button')
        .map((choice) => choice.textContent),
    ).toEqual(['Keep my booked work', 'Ask the customer to pick a day', 'Change nothing']);
    await userEvent.click(within(sheet).getByRole('button', { name: button }));
    expect(calls.filter((call) => call.method === 'POST' && call.path === OWN).at(-1)?.body).toEqual({
      days: [{ day: '2026-10-12', isAvailable: false }],
      clashes,
    });
  });

  it('shows lapsed usual days as off, says how to open them, and a tap opens his usual hours', async () => {
    const lapsed = own({
      ...confirmed,
      state: 'lapsed',
      week: confirmed.week.map((row) => ({ ...row, lapsed: true })),
      typedDays: [],
      diary: imported.diary,
    });
    const { calls } = renderApp({
      at: '/days',
      answers: { ...mine(), ...answer('handymanAvailability', lapsed, { partyId: ME }) },
    });
    const calendar = await screen.findByRole('list', { name: 'Calendar' });
    expect(screen.getByText(/Customers cannot book your usual days until you confirm them/)).toBeVisible();
    await userEvent.click(within(calendar).getByRole('button', { name: 'Mon 12 Oct, off' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Saved.');
    expect(
      calls.filter((call) => call.method === 'POST' && call.path === OWN).map((call) => call.body),
    ).toEqual([{ days: [{ day: '2026-10-12', isAvailable: true, startTime: '08:00', endTime: '17:00' }] }]);
  });

  // The captain's choice at review: a Confirm these days button for the handyman.
  it('lets him confirm his lapsed usual week without waiting for the weekly message', async () => {
    const answered = { ...mine(), ...answer('handymanAvailability', own(stale), { partyId: ME }) };
    const { calls } = renderApp({ at: '/days', answers: answered });
    const button = await screen.findByRole('button', { name: 'Confirm these days' });
    expect(screen.getByText(STALE_DAYS)).toBeVisible();
    Object.assign(answered, answer('handymanAvailability', own(confirmed), { partyId: ME }));
    await userEvent.click(button);
    expect(await screen.findByRole('status')).toHaveTextContent('Confirmed.');
    expect(
      calls.filter((call) => call.method === 'POST' && call.path === OWN).map((call) => call.body),
    ).toEqual([staleConfirmed]);
    expect(screen.queryByRole('button', { name: 'Confirm these days' })).not.toBeInTheDocument();
  });

  it('shows one calendar of weekdays: a tap moves a day on, and the taps are saved together', async () => {
    // The harness clock stands at the fixtures' week; days later in it are still ahead of him.
    const { calls } = renderApp({
      at: '/days',
      answers: {
        ...mine(),
        ...answer('handymanWork', {
          offers: [],
          quoted: [],
          booked: [
            assigned(4, {
              title: 'Fit a worktop',
              bookingDay: '2026-10-08',
              bookingDays: ['2026-10-08'],
              bookingSlot: 'am',
              // The accepted plan: extra work that does not fit gets a later day of its own.
              extraVisits: [{ days: ['2026-10-14'], slot: 'pm' }],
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
    const [job, later] = within(screen.getByRole('list', { name: 'Jobs booked' })).getAllByRole('link');
    expect(job).toHaveAttribute('href', expect.stringMatching(/^\/jobs\//));
    expect(job).toHaveTextContent('Fit a worktopThu 8 Oct · morning');
    expect(later).toHaveTextContent('Fit a worktopWed 14 Oct · afternoon');
    expect(within(calendar).getByRole('link', { name: /^Wed 14 Oct, .*1 job booked$/ })).toHaveClass(
      'b-booked',
    );
  });

  it('is reached from Me, not from his top bar, on his own screen', async () => {
    const { path } = renderApp({ answers: mine(), at: '/me' });
    expect(screen.queryByRole('link', { name: 'My days' })).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole('link', { name: 'My working days' }));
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

// The intent: home visits appear in Ben's calendar labels and on the handyman's own calendar.
describe('a booked home visit on a calendar', () => {
  const VISIT = '00000000-0000-4000-8000-000000000931';
  const LANDLORD = '00000000-0000-4000-8000-000000000932';
  const visiting: HandymanAvailabilityView = {
    ...confirmed,
    homeVisits: [
      {
        visitId: VISIT,
        landlordId: LANDLORD,
        area: 'Beeston NG9',
        day: '2026-10-12',
        startTime: '08:00',
        minutes: 120,
      },
    ],
  };

  it('marks its half of the day for Ben, who can still set the day, and leads to the landlord', async () => {
    renderApp({
      at: AT,
      answers: { ...answers(), ...answer('handymanAvailability', visiting, { partyId: CRAIG }) },
    });
    const calendar = await screen.findByRole('list', { name: 'Calendar' });
    const day = within(calendar).getByRole('button', { name: 'Mon 12 Oct, full day, 1 home visit booked' });
    expect(day).toHaveClass('t-booked', 'b-free');
    const visit = within(screen.getByRole('list', { name: 'Home visits booked' })).getByRole('link');
    expect(visit).toHaveTextContent('Home visit · Beeston NG9Mon 12 Oct · morning');
    expect(visit).toHaveAttribute('href', `/desk/landlords/${LANDLORD}`);
  });

  it('opens the visit from the handyman’s own calendar', async () => {
    const ME = '00000000-0000-4000-8000-000000000900';
    renderApp({
      at: '/days',
      answers: {
        ...answer('me', meAs('contractor')),
        ...answer('handymanWork', { offers: [], quoted: [], booked: [] }),
        ...answer('handymanAvailability', { ...visiting, partyId: ME }, { partyId: ME }),
      },
    });
    const calendar = await screen.findByRole('list', { name: 'Calendar' });
    expect(
      within(calendar).getByRole('link', { name: 'Mon 12 Oct, full day, 1 home visit booked' }),
    ).toHaveAttribute('href', `/visits/${VISIT}`);
  });
});

// Intent (approved plan for evening work): the working-days panel, the handyman's and Ben's, gains a
// 6pm to 9pm evening switch for each weekday; nobody's existing hours start selling evenings.
describe('the usual evenings on the working-days panel', () => {
  const panel = () => screen.findByRole('group', { name: 'Usual evenings, 6pm to 9pm' });
  const showing = (view: HandymanAvailabilityView) =>
    renderApp({
      answers: { ...answers(), ...answer('handymanAvailability', view, { partyId: CRAIG }) },
      at: AT,
    });
  const monday = { dayOfWeek: 1, isActive: true, evening: true, startTime: '08:00', endTime: '17:00' };

  it('are all off until one is pressed, which writes that weekday with its daytime as it stands', async () => {
    const { calls } = showing(confirmed);
    const switches = within(await panel()).getAllByRole('button');
    expect(switches.map((button) => button.getAttribute('aria-pressed'))).toEqual(Array(7).fill('false'));
    await userEvent.click(within(await panel()).getByRole('button', { name: 'Monday evenings' }));
    await userEvent.click(within(await panel()).getByRole('button', { name: 'Saturday evenings' }));
    expect(posts(calls)).toEqual([
      { week: [monday] },
      // A weekday nobody has written gains an evening and no daytime.
      { week: [{ ...monday, dayOfWeek: 6, isActive: false }] },
    ]);
  });

  it('ask before switching on would also confirm a daytime nobody has vouched for', async () => {
    const { calls } = showing(imported);
    const press = async () =>
      userEvent.click(within(await panel()).getByRole('button', { name: 'Monday evenings' }));
    await press();
    const question = within(await panel()).getByRole('group', { name: 'Confirm the daytime too' });
    expect(question).toHaveTextContent(
      'This also confirms Monday 08:00 to 17:00 as a usual day customers can book.',
    );
    await userEvent.click(within(question).getByRole('button', { name: 'Change nothing' }));
    expect(posts(calls)).toEqual([]);
    await press();
    await userEvent.click(screen.getByRole('button', { name: 'Confirm and switch on' }));
    expect(posts(calls)).toEqual([{ week: [monday] }]);
  });

  it('show on a date that has one, until a tap takes its daytime to off', async () => {
    const withEvening: HandymanAvailabilityView = {
      ...confirmed,
      typedDays: [
        {
          ...imported.typedDays[0]!,
          day: '2026-10-12',
          isAvailable: true,
          evening: true,
          startTime: '08:00',
          endTime: '17:00',
        },
      ],
    };
    showing(withEvening);
    const calendar = await screen.findByRole('list', { name: 'Calendar' });
    const day = within(calendar).getByRole('button', { name: 'Mon 12 Oct, full day, evening on' });
    expect(day).toHaveTextContent('126–9pm');
    for (let taps = 0; taps < 3; taps++) await userEvent.click(day);
    expect(day).toHaveAccessibleName('Mon 12 Oct, off');
  });
});

// Intent (HAO-765, piece 2): handymen mark on-call nights on the working-days panel; a night is paid by
// call-out only, so a press saves at once and takes nothing else with it.
describe('the on-call nights on the working-days panel', () => {
  const panel = () => screen.findByRole('group', { name: 'Nights on call, 6pm to 8am' });
  const showing = (view: HandymanAvailabilityView) =>
    renderApp({
      answers: { ...answers(), ...answer('handymanAvailability', view, { partyId: CRAIG }) },
      at: AT,
    });

  it('shows no night on call until one is marked, and a press marks that night alone', async () => {
    const { calls } = showing(imported);
    const night = within(await panel()).getByRole('button', { name: /^Tue,? 6 Oct on call$/ });
    expect(night).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(night);
    expect(posts(calls)).toEqual([{ onCall: [{ night: '2026-10-06', onCall: true }] }]);
  });

  it('shows a marked night pressed, and a press takes it back', async () => {
    const { calls } = showing({ ...imported, onCallNights: ['2026-10-06'] });
    const night = within(await panel()).getByRole('button', { name: /^Tue,? 6 Oct on call$/ });
    expect(night).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(night);
    expect(posts(calls)).toEqual([{ onCall: [{ night: '2026-10-06', onCall: false }] }]);
  });
});
