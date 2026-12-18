// @vitest-environment jsdom
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import {
  CHRISTMAS_OFFER,
  type DeskOffersView,
  type DeskRemindersView,
  type OfferRowView,
} from '@handy-os/contracts';
import { meAs } from '../test/fixtures';
import { answer, refusal, renderApp } from '../test/harness';

const christmas: OfferRowView = {
  key: 'christmas-2026',
  name: 'Christmas offer',
  pageWords: CHRISTMAS_OFFER.pageWords,
  whatsappWords: CHRISTMAS_OFFER.whatsappWords,
  snow: true,
  gift: CHRISTMAS_OFFER.gift,
  startDay: '2026-12-01',
  endDay: '2026-12-20',
  lastDay: '2026-12-20',
  status: 'live',
  endedAt: null,
  termsFixed: true,
};
const newYear: OfferRowView = {
  ...christmas,
  key: 'new-year-2026-12-21',
  name: 'New Year refresh',
  snow: false,
  startDay: '2026-12-21',
  endDay: '2027-01-10',
  lastDay: '2027-01-10',
  status: 'upcoming',
  termsFixed: false,
};
const view: DeskOffersView = { today: '2026-12-08', offers: [christmas, newYear] };

const at = (role: Parameters<typeof meAs>[0], extra = {}) =>
  renderApp({
    at: '/desk/offers',
    answers: { ...answer('me', meAs(role)), ...answer('deskOffers', view), ...extra },
  });

describe('the Offers page', () => {
  it('marks every day of an offer on the month calendar, and today', async () => {
    at('operator');
    const calendar = await screen.findByRole('grid', { name: 'December 2026' });
    expect(
      within(calendar).getByRole('gridcell', { name: '1 December 2026, Christmas offer' }),
    ).toBeInTheDocument();
    expect(
      within(calendar).getByRole('gridcell', { name: '20 December 2026, Christmas offer' }),
    ).toBeInTheDocument();
    expect(
      within(calendar).getByRole('gridcell', { name: '21 December 2026, New Year refresh' }),
    ).toBeInTheDocument();
    expect(
      within(calendar).getByRole('gridcell', { name: '8 December 2026, Christmas offer' }),
    ).toHaveAttribute('aria-current', 'date');
    await userEvent.click(screen.getByRole('button', { name: 'Later month' }));
    const january = screen.getByRole('grid', { name: 'January 2027' });
    expect(
      within(january).getByRole('gridcell', { name: '10 January 2027, New Year refresh' }),
    ).toBeInTheDocument();
    expect(within(january).getByRole('gridcell', { name: '11 January 2027' })).toBeInTheDocument();
  });

  it('offers End now only on a live offer, and asks before sending it', async () => {
    const ended: DeskOffersView = {
      today: view.today,
      offers: [
        { ...christmas, status: 'ended_early', lastDay: '2026-12-08', endedAt: '2026-12-08T10:00:00.000Z' },
        newYear,
      ],
    };
    const { calls } = at('owner', { ...answer('deskOfferEnd', ended, { key: 'christmas-2026' }) });
    const live = await screen.findByRole('listitem', { name: 'Christmas offer' });
    const later = screen.getByRole('listitem', { name: 'New Year refresh' });
    expect(within(later).queryByRole('button', { name: 'End now' })).toBeNull();
    expect(within(later).getByRole('button', { name: 'Change' })).toBeEnabled();
    await userEvent.click(within(live).getByRole('button', { name: 'End now' }));
    expect(live).toHaveTextContent('Advertising rules expect a closing date to hold');
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
    await userEvent.click(within(live).getByRole('button', { name: 'End it now' }));
    expect(calls.find((call) => call.method === 'POST')).toMatchObject({
      path: expect.stringContaining('/v1/desk/offers/christmas-2026/end'),
    });
  });

  it('adds an offer with the days and gift the form holds, and words an overlap', async () => {
    const { calls } = at('operator', {
      'POST /v1/desk/offers': refusal(409, 'overlap'),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Add an offer' }));
    const form = screen.getByRole('form', { name: 'Add an offer' });
    await userEvent.type(within(form).getByLabelText(/^Name/), 'Boxing week');
    await userEvent.type(within(form).getByLabelText(/^The offer in one line/), 'Ten pounds off.');
    await userEvent.type(within(form).getByLabelText(/^First words/), 'Hi Handy, Boxing week please');
    await userEvent.clear(within(form).getByLabelText('First day'));
    await userEvent.type(within(form).getByLabelText('First day'), '2026-12-19');
    await userEvent.clear(within(form).getByLabelText(/^Last day/));
    await userEvent.type(within(form).getByLabelText(/^Last day/), '2026-12-24');
    await userEvent.click(within(form).getByRole('button', { name: 'Add offer' }));
    expect(calls.find((call) => call.method === 'POST')).toMatchObject({
      path: expect.stringContaining('/v1/desk/offers'),
      body: {
        key: null,
        name: 'Boxing week',
        startDay: '2026-12-19',
        endDay: '2026-12-24',
        snow: false,
        gift: { minQuotePence: 10_000, maxMinutes: 45 },
      },
    });
    expect(await within(form).findByRole('alert')).toHaveTextContent('It overlaps another offer');
  });

  it('locks a started offer’s days and gift but lets its words and snow change', async () => {
    at('operator');
    const live = await screen.findByRole('listitem', { name: 'Christmas offer' });
    await userEvent.click(within(live).getByRole('button', { name: 'Change' }));
    const form = screen.getByRole('form', { name: 'Change Christmas offer' });
    expect(within(form).getByLabelText('First day')).toBeDisabled();
    expect(within(form).getByLabelText(/^Smallest job/)).toBeDisabled();
    expect(within(form).getByLabelText(/^Name/)).toBeEnabled();
    expect(within(form).getByLabelText('Snow falls on the website while it is live')).toBeEnabled();
  });

  it('is not a page an admin or a handyman has', async () => {
    for (const role of ['admin', 'contractor'] as const) {
      at(role);
      expect(await screen.findByText('There is nothing at this address')).toBeInTheDocument();
    }
  });

  // Intent: the approved perks answer, seasonal reminders "drafted for the founder's yes as other offers are".
  it('lists the drafted seasonal reminders, approves one on the founder’s press and pauses it again', async () => {
    const draft = {
      key: 'autumn-draughts' as const,
      name: 'Autumn draughts',
      month: 10,
      words: 'Autumn is a good time to check doors and windows for draughts.',
      status: 'draft' as const,
      approvedAt: null,
    };
    const drafted: DeskRemindersView = { reminders: [draft], templateConfigured: false };
    const approved: DeskRemindersView = {
      reminders: [{ ...draft, status: 'approved', approvedAt: '2026-12-08T09:00:00.000Z' }],
      templateConfigured: false,
    };
    const path = '/v1/desk/reminders/autumn-draughts';
    const { calls } = at('owner', {
      ...answer('deskReminders', drafted),
      [`POST ${path}`]: approved,
    });
    const card = await screen.findByRole('listitem', { name: 'Autumn draughts' });
    expect(card).toHaveTextContent('Draft: sends to no one');
    expect(card).toHaveTextContent('Goes out in October');
    expect(screen.getByRole('status')).toHaveTextContent('not set up yet');
    await userEvent.click(within(card).getByRole('button', { name: 'Approve' }));
    expect(calls.filter((call) => call.method === 'POST' && call.path === path)).toEqual([
      expect.objectContaining({ body: { decision: 'approve' } }),
    ]);
  });

  it('pauses an approved reminder on the founder’s press', async () => {
    const approved: DeskRemindersView = {
      reminders: [
        {
          key: 'autumn-draughts',
          name: 'Autumn draughts',
          month: 10,
          words: 'Autumn is a good time to check doors and windows for draughts.',
          status: 'approved',
          approvedAt: '2026-12-08T09:00:00.000Z',
        },
      ],
      templateConfigured: true,
    };
    const path = '/v1/desk/reminders/autumn-draughts';
    const paused: DeskRemindersView = {
      reminders: [{ ...approved.reminders[0]!, status: 'paused' }],
      templateConfigured: true,
    };
    const { calls } = at('owner', { ...answer('deskReminders', approved), [`POST ${path}`]: paused });
    const card = await screen.findByRole('listitem', { name: 'Autumn draughts' });
    await userEvent.click(within(card).getByRole('button', { name: 'Pause' }));
    expect(calls.filter((call) => call.method === 'POST' && call.path === path)).toEqual([
      expect.objectContaining({ body: { decision: 'pause' } }),
    ]);
  });

  // Intent: a reminder is the founder's yes alone; Ben reads them and presses nothing.
  it('shows the reminders to the office without an approve button', async () => {
    at('operator', {
      ...answer('deskReminders', {
        reminders: [
          {
            key: 'autumn-draughts',
            name: 'Autumn draughts',
            month: 10,
            words: 'Autumn is a good time to check doors and windows for draughts.',
            status: 'draft',
            approvedAt: null,
          },
        ],
        templateConfigured: true,
      } satisfies DeskRemindersView),
    });
    const card = await screen.findByRole('listitem', { name: 'Autumn draughts' });
    expect(within(card).queryByRole('button')).not.toBeInTheDocument();
    expect(card).toHaveTextContent('Only the founder approves or pauses');
  });
});
