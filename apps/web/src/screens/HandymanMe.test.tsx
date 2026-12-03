// @vitest-environment jsdom
/** Me: his diary for this week and next, with one-off days by tap, his pay, and sign out. */
import type { HandymanAvailabilityView } from '@handy-os/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { meAs } from '../test/fixtures';
import { answer, refusal, renderApp, type Call } from '../test/harness';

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
      startTime: null,
      endTime: null,
      setBy: 'Test Person',
      setAt: '2026-10-05T09:00:00.000Z',
    },
  ],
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
  ...answer('handymanWork', { offers: [], toApprove: [], quoted: [], booked: [] }),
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
    const days = within(panel).getAllByRole('button');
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
  // claim and not the holder's own, and only Ben moves it.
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
});

describe('Me: the free extra his quotes carry', () => {
  const PATH = '/v1/feed/free-extra';
  const LIST = ['Reseal round the shower tray', 'Tighten loose door handles', 'Bleed the radiators'];
  const chosen = (calls: Call[]) =>
    calls.filter((call) => call.method === 'POST' && call.path === PATH).map((call) => call.body);

  it('marks the first on Handy’s list until he chooses, and saves the one he taps', async () => {
    const { calls } = renderApp({
      at: '/me',
      answers: {
        ...answers(),
        ...answer('feedFreeExtra', { extras: LIST, chosen: null }),
        ...answer('feedFreeExtraSet', { extras: [LIST[2]!, LIST[0]!, LIST[1]!], chosen: LIST[2]! }),
      },
    });
    // The card is small until he opens it.
    await userEvent.click(await screen.findByRole('button', { name: /Free extra/ }));
    const group = await screen.findByRole('radiogroup', { name: 'Free extra' });
    expect(screen.getByText('Added free to every quote you send')).toBeInTheDocument();
    const options = within(group).getAllByRole('radio');
    expect(options.map((option) => option.textContent)).toEqual(LIST);
    // Nothing chosen yet: the first on the list is the one that goes, so it is the one marked.
    expect(options.map((option) => option.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);

    await userEvent.click(within(group).getByRole('radio', { name: 'Bleed the radiators' }));
    await waitFor(() => expect(chosen(calls)).toEqual([{ extra: 'Bleed the radiators' }]));
    expect(await screen.findByRole('status')).toHaveTextContent('Saved');
  });

  it('marks the line he chose, and does not save it again when he taps it', async () => {
    const { calls } = renderApp({
      at: '/me',
      answers: {
        ...answers(),
        ...answer('feedFreeExtra', { extras: [LIST[1]!, LIST[0]!, LIST[2]!], chosen: LIST[1]! }),
      },
    });
    // The card is small until he opens it.
    await userEvent.click(await screen.findByRole('button', { name: /Free extra/ }));
    const group = await screen.findByRole('radiogroup', { name: 'Free extra' });
    const his = within(group).getByRole('radio', { name: 'Tighten loose door handles' });
    expect(his).toHaveAttribute('aria-checked', 'true');
    await userEvent.click(his);
    expect(chosen(calls)).toEqual([]);
  });

  it('says so when a choice does not save, and leaves the mark where it was', async () => {
    renderApp({
      at: '/me',
      answers: {
        ...answers(),
        ...answer('feedFreeExtra', { extras: LIST, chosen: LIST[0]! }),
        [`POST ${PATH}`]: refusal(422, 'extra_not_listed'),
      },
    });
    // The card is small until he opens it.
    await userEvent.click(await screen.findByRole('button', { name: /Free extra/ }));
    const group = await screen.findByRole('radiogroup', { name: 'Free extra' });
    await userEvent.click(within(group).getByRole('radio', { name: 'Bleed the radiators' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That did not save. Try again.');
    expect(within(group).getByRole('radio', { name: LIST[0]! })).toHaveAttribute('aria-checked', 'true');
  });

  it('draws nothing while the list cannot be read', async () => {
    renderApp({ at: '/me', answers: answers() });
    await screen.findByRole('region', { name: 'My diary' });
    expect(screen.queryByRole('button', { name: /Free extra/ })).not.toBeInTheDocument();
  });
});
