// @vitest-environment jsdom
/** The handyman's work: their quoted and booked jobs in groups, each card opening the one job page. */
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { assigned, meAs, sheet } from '../test/fixtures';
import { answer, refusal, renderApp } from '../test/harness';
import { ukDayOf } from '../quote/format';
import { weekDays } from './WeekStrip';

const ME = answer('me', meAs('contractor', 'Test Handyman'));
/** Which of the two fixed tabs a group sits under. */
const TAB_OF: Record<string, string> = {
  Quoted: 'Waiting',
  'With the customer': 'Waiting',
  'With Handy': 'Waiting',
  'Done · being paid': 'Waiting',
  Booked: 'Booked',
  'Finished work': 'Booked',
};
const openTab = (label: string) =>
  fireEvent.click(screen.getByRole('tab', { name: new RegExp(`^${label}`) }));
/** A group once the page has loaded. */
const found = async (name: string) => {
  await screen.findByRole('tablist', { name: 'My work' });
  return section(name);
};
/** A group on the page, opening its tab first: one list shows at a time. */
const section = (name: string) => {
  openTab(TAB_OF[name]!);
  return screen.getByRole('region', { name });
};
const work = (over: Partial<Parameters<typeof answer<'handymanWork'>>[1]> = {}) =>
  answer('handymanWork', { offers: [], quoted: [], booked: [], ...over });

describe('the handyman’s work', () => {
  it.each([true, false])(
    'uses booked-day membership for the glance and date badge (working today: %s)',
    async (workingToday) => {
      const today = ukDayOf(new Date());
      const date = new Date(`${today}T12:00:00Z`);
      date.setUTCDate(date.getUTCDate() - 1);
      const firstDay = ukDayOf(date);
      date.setUTCDate(date.getUTCDate() + 2);
      const lastDay = ukDayOf(date);
      renderApp({
        at: '/work',
        answers: {
          ...ME,
          ...work({
            booked: [
              assigned(4, {
                title: 'Fit a worktop',
                bookingDay: firstDay,
                bookingDays: workingToday ? [firstDay, today, lastDay] : [firstDay, lastDay],
              }),
            ],
          }),
        },
      });
      await screen.findByRole('tablist', { name: 'My work' });
      const card = within(section('Booked')).getByRole('link');
      const badge = within(card).getByLabelText(workingToday ? today : firstDay);
      if (workingToday) {
        expect(screen.getByText('Today, fit a worktop')).toBeInTheDocument();
        expect(badge).toHaveTextContent('Today');
        expect(badge).toHaveTextContent(String(new Date(`${today}T12:00:00Z`).getUTCDate()));
        expect(badge).toHaveClass('today');
      } else {
        expect(screen.getByText('Nothing booked today.')).toBeInTheDocument();
        expect(badge).not.toHaveTextContent('Today');
        expect(badge).not.toHaveClass('today');
      }
    },
  );

  // The accepted plan: only the extra work gets a later day, so that day is a visit of his too.
  it('shows today’s later visit for extra work on the card and in the glance, past the booked day', async () => {
    const today = ukDayOf(new Date());
    const before = new Date(`${today}T12:00:00Z`);
    before.setUTCDate(before.getUTCDate() - 7);
    const firstDay = ukDayOf(before);
    renderApp({
      at: '/work',
      answers: {
        ...ME,
        ...work({
          booked: [
            assigned(4, {
              title: 'Fit a worktop',
              bookingDay: firstDay,
              bookingDays: [firstDay],
              bookingSlot: 'am',
              extraVisits: [{ days: [today], slot: 'pm' }],
            }),
          ],
        }),
      },
    });
    expect(await screen.findByText('Today, fit a worktop')).toBeInTheDocument();
    const card = within(section('Booked')).getByRole('link');
    expect(within(card).getByLabelText(today)).toHaveTextContent('Today');
    expect(card).toHaveTextContent('Afternoon');
  });

  // Bug fix: a booked home visit sat above "Nothing booked yet." while the tab counted it.
  it('does not say nothing is booked under a booked home visit', async () => {
    renderApp({
      at: '/work',
      answers: {
        ...ME,
        ...work({
          visits: [
            {
              visitId: '00000000-0000-4000-8000-000000000001',
              day: '2026-10-09',
              slot: 'am',
              address: '14 Test Road, Beeston, NG9 2AB',
              finished: false,
              payPence: 6000,
              owedPence: 0,
              paidPence: 0,
            },
          ],
        }),
      },
    });
    await screen.findByRole('tablist', { name: 'My work' });
    expect(screen.getByRole('link', { name: /14 Test Road/ })).toBeInTheDocument();
    expect(screen.queryByText('Nothing booked yet.')).not.toBeInTheDocument();
  });

  it('shows his week at the top: what it is worth to him, and which halves of its days are booked', async () => {
    // The Monday and Tuesday of this week, so the test reads the same on any day it runs.
    const [monday, tuesday, , thursday] = weekDays(ukDayOf(new Date())) as [string, string, string, string];
    const pay = {
      approvedPayPence: 9000,
      materialsPence: 0,
      owedPence: 0,
      paidPence: 0,
      status: 'not_approved' as const,
      paidOn: null,
    };
    renderApp({
      at: '/work',
      answers: {
        ...ME,
        ...work({
          booked: [
            assigned(4, {
              bookingDay: monday,
              bookingDays: [monday],
              bookingSlot: 'am',
              // The later visit extra work was given fills its own half.
              extraVisits: [{ days: [thursday], slot: 'pm' }],
              pay,
            }),
          ],
          completed: [
            assigned(5, {
              bookingDay: tuesday,
              bookingDays: [tuesday],
              bookingSlot: 'full_day',
              pay: { ...pay, approvedPayPence: 5000, paidPence: 5000, status: 'paid', paidOn: tuesday },
            }),
          ],
        }),
      },
    });
    // Booked work that has not paid yet, plus what this week's finished work has paid. His pay only.
    const strip = await screen.findByRole('link', { name: 'This week £140.00. My pay' });
    expect(strip).toHaveAttribute('href', '/statements');
    expect(strip).toHaveTextContent('Paid £50.00 · Booked £90.00');
    // Weekdays, each the calendar's card: a morning job fills the top half, a full day both.
    const days = within(strip).getAllByRole('listitem');
    expect(days.map((day) => day.getAttribute('aria-label'))).toEqual([
      'Monday: morning booked',
      'Tuesday: booked',
      'Wednesday: free',
      'Thursday: afternoon booked',
      'Friday: free',
    ]);
    expect(days[0]).toHaveClass('t-booked');
    expect(days[0]).not.toHaveClass('b-booked');
    expect(days[1]).toHaveClass('t-booked', 'b-booked');
  });

  // The task's goal: a home visit pays him through the same payouts as a job, so his week counts it.
  it('counts his home visits’ pay in his week: what a finished one owes and what a booked one will pay', async () => {
    const [monday, , , thursday] = weekDays(ukDayOf(new Date())) as [string, string, string, string];
    const visit = { address: '14 Test Road, Beeston, NG9 2AB', slot: 'am' as const, payPence: 6000 };
    renderApp({
      at: '/work',
      answers: {
        ...ME,
        ...work({
          visits: [
            {
              ...visit,
              visitId: '00000000-0000-4000-8000-000000000001',
              day: monday,
              finished: true,
              // Approved: £60 less the £12 withheld.
              owedPence: 4800,
              paidPence: 0,
            },
            {
              ...visit,
              visitId: '00000000-0000-4000-8000-000000000002',
              day: thursday,
              finished: false,
              owedPence: 0,
              paidPence: 0,
            },
          ],
        }),
      },
    });
    const strip = await screen.findByRole('link', { name: 'This week £108.00. My pay' });
    expect(strip).toHaveTextContent('Owed £48.00 · Booked £60.00');
  });

  // The captain, 3 Dec 2026: only Handy's AI or Ben prices, so nothing here waits on a handyman.
  it('opens on booked jobs, keeps quoted ones under Waiting, and each card opens the job page', async () => {
    const booked = assigned(4, { title: 'Fit a new kitchen worktop' });
    const quoted = assigned(3, { title: 'Re-grout the bathroom tiles' });
    renderApp({ at: '/work', answers: { ...ME, ...work({ booked: [booked], quoted: [quoted] }) } });
    expect(await screen.findByRole('heading', { name: 'My work' })).toBeInTheDocument();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Booked1', 'Waiting1']);
    expect(screen.getByRole('tab', { name: /^Booked/ })).toHaveAttribute('aria-selected', 'true');

    expect(within(section('Booked')).getByRole('link')).toHaveAttribute('href', `/jobs/${booked.jobId}`);
    expect(within(section('With the customer')).getByRole('link')).toHaveAttribute(
      'href',
      `/jobs/${quoted.jobId}`,
    );
    expect(section('With the customer')).toHaveTextContent('Quote sent');
  });

  // HAO-965: the approved plan puts the agreed date on each job in his work list.
  it('shows when each booked job was agreed', async () => {
    const booked = assigned(4, { title: 'Fit a worktop', agreedOn: '2026-12-03T10:00:00.000Z' });
    renderApp({ at: '/work', answers: { ...ME, ...work({ booked: [booked] }) } });
    await screen.findByRole('tablist', { name: 'My work' });
    expect(within(section('Booked')).getByRole('link')).toHaveTextContent('Agreed Thu 3 Dec');
  });

  it('keeps completed work visible with owed and paid amounts', async () => {
    const finished = assigned(8, {
      stage: 'closed',
      title: 'Finished shelf job',
      pay: {
        approvedPayPence: 9200,
        materialsPence: 200,
        owedPence: 0,
        paidPence: 9200,
        status: 'paid',
        paidOn: '2026-10-06',
      },
    });
    renderApp({ at: '/work', answers: { ...ME, ...work({ completed: [finished] }) } });
    const region = await found('Finished work');
    expect(region).toHaveTextContent('Owed £0.00 · Paid £92.00');
    expect(region).toHaveTextContent('Materials £2.00');
    expect(region).toHaveTextContent('Paid on 2026-10-06');
    expect(within(region).getByRole('link')).toHaveAttribute('href', `/jobs/${finished.jobId}`);
  });

  // HAO-1283: the headline is the pay he agreed to; the materials repaid at cost are on their own line, and what he is owed still includes them.
  it('says the agreed pay on its own, apart from materials, on a booked card', async () => {
    const pay = {
      approvedPayPence: 9200,
      agreedPayPence: 8800,
      materialsPence: 400,
      owedPence: 9200,
      paidPence: 0,
      status: 'awaiting_sign_off' as const,
      paidOn: null,
    };
    renderApp({
      at: '/work',
      answers: { ...ME, ...work({ booked: [assigned(1, { title: 'With parts', pay })] }) },
    });
    const card = within(await found('Booked')).getByRole('link', { name: /With parts/ });
    expect(card).toHaveTextContent('About £88.00');
    expect(card).not.toHaveTextContent('About £92.00');
    expect(card).toHaveTextContent('Materials £4.00');
    expect(card).toHaveTextContent('Owed £92.00 · Paid £0.00');
  });

  it.each([
    ['quoted', 'With the customer'],
    ['booked', 'Booked'],
    ['verifying', 'Done · being paid'],
    ['completed', 'Finished work'],
  ] as const)('identifies materials separately on %s cards when pay data exists', async (group, name) => {
    const pay = {
      approvedPayPence: 9200,
      materialsPence: 200,
      owedPence: 9200,
      paidPence: 0,
      status: 'awaiting_sign_off' as const,
      paidOn: null,
    };
    renderApp({
      at: '/work',
      answers: {
        ...ME,
        ...work({
          [group]: [
            assigned(1, { title: 'With materials', pay }),
            assigned(2, { title: 'No materials', pay: { ...pay, materialsPence: 0 } }),
            assigned(3, { title: 'Pay unavailable', pay: undefined }),
            assigned(4, { title: 'Pay not approved', pay: { ...pay, approvedPayPence: null } }),
          ],
        }),
      },
    });
    const cards = within(await found(name));
    expect(screen.getByRole('region', { name })).not.toHaveTextContent('deposit paid');
    const withMaterials = cards.getByRole('link', { name: /With materials/ });
    expect(withMaterials).toHaveTextContent('Materials £2.00');
    // Nothing spent on materials: the card says nothing about them.
    expect(cards.getByRole('link', { name: /No materials/ })).not.toHaveTextContent('Materials £');
    expect(cards.getByRole('link', { name: /Pay unavailable/ })).not.toHaveTextContent('Materials');
    expect(cards.getByRole('link', { name: /Pay not approved/ })).toHaveTextContent('Materials £2.00');
    if (group === 'quoted') expect(withMaterials).toHaveTextContent('Quote sent · about £92.00 for you');
    if (group === 'booked') {
      expect(withMaterials).toHaveTextContent('Owed £92.00 · Paid £0.00');
      expect(withMaterials).toHaveTextContent('About £92.00');
    }
  });

  it('shows card thumbnails, sorts booked work by day, and separates work being checked for payment', async () => {
    const earlier = assigned(4, {
      title: 'Earlier booking',
      bookingDay: '2026-10-13',
      bookingSlot: 'am',
      thumbnailUrl: '/earlier.jpg',
      stage: 'scheduled',
    });
    const later = assigned(5, {
      title: 'Later booking',
      bookingDay: '2026-10-18',
      bookingSlot: 'pm',
      stage: 'scheduled',
    });
    const verifying = assigned(6, { title: 'Payment check', stage: 'verifying' });
    renderApp({
      at: '/work',
      answers: {
        ...ME,
        ...work({
          booked: [later, earlier],
          verifying: [{ ...verifying, thumbnailUrl: '/check.jpg' }],
        }),
      },
    });

    await screen.findByRole('tablist', { name: 'My work' });
    const booked = within(section('Booked'));
    expect(booked.getAllByRole('link').map((link) => link.textContent)).toEqual([
      expect.stringContaining('Earlier booking'),
      expect.stringContaining('Later booking'),
    ]);
    expect(booked.getByRole('link', { name: /Earlier booking/ })).toHaveTextContent(
      'Morning · Nottingham NG2',
    );
    const checking = within(section('Done · being paid')).getByRole('link');
    expect(checking).toHaveTextContent('Payment check');
    expect(checking.querySelector('img')).toHaveAttribute('src', '/check.jpg');
  });

  // The captain, 3 Dec 2026: only Handy's AI or Ben prices.
  it('lists a job still to be priced as with Handy, beside what is booked', async () => {
    renderApp({
      at: '/work',
      answers: {
        ...ME,
        ...work({
          withDesk: [assigned(2, { title: 'Fix the dripping kitchen tap', quoteAttention: 'pricing' })],
          booked: [assigned(4, { title: 'Fit a new kitchen worktop' })],
        }),
      },
    });
    expect(await screen.findByRole('heading', { name: 'My work' })).toBeInTheDocument();
    expect(within(section('Booked')).getByRole('listitem')).toHaveTextContent('Fit a new kitchen worktop');
    const waiting = within(section('With Handy')).getByRole('listitem');
    expect(waiting).toHaveTextContent('Fix the dripping kitchen tap');
    expect(waiting).toHaveTextContent('Handy is pricing this. The customer does not have it yet.');
    expect(screen.queryByRole('region', { name: 'With the customer' })).not.toBeInTheDocument();
  });

  it('says so when there is nothing at all, and offers his day', async () => {
    renderApp({ at: '/work', answers: { ...ME, ...work() } });
    expect(await screen.findByText('Nothing waiting')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'My day' })).toHaveAttribute('href', '/day');
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('opens a job’s sheet from its card, and comes back', async () => {
    const quoted = assigned(3, { title: 'Re-grout the bathroom tiles' });
    const { path } = renderApp({
      at: '/work',
      answers: {
        ...ME,
        ...work({ quoted: [quoted] }),
        ...answer('jobSheet', sheet(), { jobId: quoted.jobId }),
      },
    });
    await found('With the customer');
    await userEvent.click(screen.getByRole('link', { name: /Re-grout the bathroom tiles/ }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Re-grout the bathroom tiles' }),
    ).toBeInTheDocument();
    expect(path()).toBe(`/jobs/${quoted.jobId}`);
    await userEvent.click(screen.getByRole('link', { name: 'Back' }));
    expect(await screen.findByRole('heading', { name: 'My work' })).toBeInTheDocument();
  });

  it('says it could not load, and loads when asked again', async () => {
    const answers: Record<string, unknown> = { ...ME, '/v1/handyman/work': refusal(500, 'internal') };
    renderApp({ at: '/work', answers });
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load your work.');
    Object.assign(answers, work({ booked: [assigned(4)] }));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await within(await screen.findByRole('region', { name: 'Booked' })).findByRole('listitem'),
    ).toBeInTheDocument();
    cleanup();
  });
  it('keeps held and undelivered quotes with Handy', async () => {
    renderApp({
      at: '/work',
      answers: {
        ...ME,
        ...work({
          withDesk: [
            assigned(8, { title: 'Synthetic held quote', quoteAttention: 'held' }),
            assigned(9, { title: 'Synthetic undelivered quote', quoteAttention: 'approved_not_sent' }),
          ],
        }),
      },
    });
    const group = await found('With Handy');
    expect(group).toHaveTextContent('Ben is checking a change. The customer does not have it yet.');
    expect(group).toHaveTextContent('Approved · customer link not sent. Handy needs to send the link.');
    expect(within(group).getAllByRole('link')).toHaveLength(2);
  });
});
