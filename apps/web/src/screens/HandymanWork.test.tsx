// @vitest-environment jsdom
/** The handyman's work: his offers, quotes, and booked jobs in groups, each card opening the one job page. */
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { assigned, job, meAs, minutesAgo, offerCard, sheet } from '../test/fixtures';
import { answer, refusal, renderApp } from '../test/harness';
import { ukDayOf } from '../quote/format';
import { weekDays } from './WeekStrip';

const ME = answer('me', meAs('contractor', 'Test Handyman'));
/** Which of the three fixed tabs a group sits under. */
const TAB_OF: Record<string, string> = {
  'New offers': 'To do',
  'Quotes to check': 'To do',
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
  answer('handymanWork', { offers: [], toApprove: [], quoted: [], booked: [], ...over });

describe('the handyman’s work', () => {
  it.each([
    ['nothing waiting', [], [], 'No offers waiting.'],
    ['expired offer', [offerCard(1, { expiresAt: minutesAgo(1) })], [], 'That offer has moved on.'],
    ['open offer', [offerCard(1)], [], '1 need you'],
    ['quote to check', [], [assigned(2)], '1 need you'],
  ] as const)('keeps today’s booking in the glance line with %s', async (_label, offers, toApprove, lead) => {
    renderApp({
      at: '/work',
      answers: {
        ...ME,
        ...work({
          offers: [...offers],
          toApprove: [...toApprove],
          booked: [
            assigned(4, {
              title: 'Fit a worktop',
              bookingDay: ukDayOf(new Date()),
              bookingDays: [ukDayOf(new Date())],
            }),
          ],
        }),
      },
    });
    expect(await screen.findByText(`${lead} · today, fit a worktop`)).toBeInTheDocument();
  });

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
        expect(screen.getByText('No offers waiting. · today, fit a worktop')).toBeInTheDocument();
        expect(badge).toHaveTextContent('Today');
        expect(badge).toHaveTextContent(String(new Date(`${today}T12:00:00Z`).getUTCDate()));
        expect(badge).toHaveClass('today');
      } else {
        expect(screen.getByText('No offers waiting.')).toBeInTheDocument();
        expect(badge).not.toHaveTextContent('Today');
        expect(badge).not.toHaveClass('today');
      }
    },
  );

  it('shows his week at the top: what it is worth to him, and which halves of its days are booked', async () => {
    // The Monday and Tuesday of this week, so the test reads the same on any day it runs.
    const [monday, tuesday] = weekDays(ukDayOf(new Date())) as [string, string];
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
          booked: [assigned(4, { bookingDay: monday, bookingDays: [monday], bookingSlot: 'am', pay })],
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
      'Thursday: free',
      'Friday: free',
    ]);
    expect(days[0]).toHaveClass('t-booked');
    expect(days[0]).not.toHaveClass('b-booked');
    expect(days[1]).toHaveClass('t-booked', 'b-booked');
  });

  it('groups offers, quotes to check and booked jobs, and each card opens the job page', async () => {
    const offer = offerCard(1, {
      job: job(1, {
        title: 'Hang three internal doors',
        customerTimeframe: { urgency: 'flexible', byDate: null, label: 'No rush' },
      }),
      payPence: 9600,
    });
    const quote = assigned(2, { title: 'Fix the dripping kitchen tap' });
    const booked = assigned(4, { title: 'Fit a new kitchen worktop' });
    const quoted = assigned(3, { title: 'Re-grout the bathroom tiles' });
    renderApp({
      at: '/work',
      answers: {
        ...ME,
        ...work({ offers: [offer], toApprove: [quote], booked: [booked], quoted: [quoted] }),
      },
    });
    expect(await screen.findByRole('heading', { name: 'My work' })).toBeInTheDocument();
    // Three tabs that never move, each with its count; To do is open first.
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'To do2',
      'Waiting1',
      'Booked1',
    ]);
    expect(screen.getByRole('tab', { name: /^To do/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([
      'New offers1',
      'Quotes to check1',
    ]);

    const card = within(section('New offers')).getByRole('link');
    expect(card).toHaveAttribute('href', `/jobs/${offer.job.jobId}`);
    expect(card).toHaveTextContent('Hang three internal doors');
    expect(card).toHaveTextContent('Nottingham NG2');
    expect(card).toHaveTextContent('£96.00');
    expect(card).toHaveTextContent('No rush');
    expect(within(card).getByRole('img', { name: /20 minutes/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Accept job' })).not.toBeInTheDocument();

    expect(within(section('Quotes to check')).getByRole('link')).toHaveAttribute(
      'href',
      `/jobs/${quote.jobId}`,
    );
    expect(within(section('Booked')).getByRole('link')).toHaveAttribute('href', `/jobs/${booked.jobId}`);
    expect(within(section('With the customer')).getByRole('link')).toHaveAttribute(
      'href',
      `/jobs/${quoted.jobId}`,
    );
    expect(section('With the customer')).toHaveTextContent('Quote sent');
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
          offers: [offerCard(1, { job: job(1, { thumbnailUrl: '/offer.jpg' }) })],
          toApprove: [assigned(2, { title: 'Quote check', thumbnailUrl: '/quote.jpg' })],
          booked: [later, earlier],
          verifying: [verifying],
        }),
      },
    });

    const offers = within(await screen.findByRole('region', { name: 'New offers' }));
    expect(offers.getByRole('link').querySelector('img')).toHaveAttribute('src', '/offer.jpg');
    const quotes = within(section('Quotes to check'));
    expect(quotes.getByRole('link').querySelector('img')).toHaveAttribute('src', '/quote.jpg');
    const booked = within(section('Booked'));
    expect(booked.getAllByRole('link').map((link) => link.textContent)).toEqual([
      expect.stringContaining('Earlier booking'),
      expect.stringContaining('Later booking'),
    ]);
    expect(booked.getByRole('link', { name: /Earlier booking/ })).toHaveTextContent(
      'Morning · Nottingham NG2',
    );
    expect(within(section('Done · being paid')).getByRole('link')).toHaveTextContent('Payment check');
  });

  it('shows a paused priced offer while its clock waits for the morning', async () => {
    renderApp({
      at: '/work',
      answers: {
        ...ME,
        ...work({ offers: [offerCard(1, { paused: true, expiresAt: minutesAgo(-690), payPence: 5000 })] }),
      },
    });
    const card = within(await screen.findByRole('region', { name: 'New offers' })).getByRole('link');
    expect(card).toHaveTextContent('£50.00');
    expect(card).toHaveTextContent('Paused until 8am');
    expect(card).not.toHaveTextContent('min left');
  });

  it('opens an offer on the job page, where it is answered', async () => {
    const offer = offerCard(1, { job: job(1, { title: 'Hang three internal doors' }), payPence: 9600 });
    const { path } = renderApp({
      at: '/work',
      answers: {
        ...ME,
        ...work({ offers: [offer] }),
        ...answer('jobSheet', sheet(), { jobId: offer.job.jobId }),
        ...answer('handymanDay', {
          day: '2026-10-12',
          aimPence: 20_000,
          totalPayPence: 0,
          jobCount: 0,
          workMinutes: 0,
          withinDriveLimit: true,
          maxDriveMinutes: 25,
          stops: [],
        }),
      },
    });
    await userEvent.click(await screen.findByRole('link', { name: /Hang three internal doors/ }));
    expect(await screen.findByRole('button', { name: 'Accept job' })).toBeInTheDocument();
    expect(path()).toBe(`/jobs/${offer.job.jobId}`);
  });

  it('says an offer that has run out has gone, and still lists the jobs that are his', async () => {
    renderApp({
      at: '/work',
      answers: {
        ...ME,
        ...work({ offers: [offerCard(1, { expiresAt: minutesAgo(1) })], quoted: [assigned(3)] }),
      },
    });
    expect(await screen.findByRole('heading', { name: 'My work' })).toBeInTheDocument();
    expect(screen.getByText('That offer has moved on.')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('This has gone to the next handyman.');
    expect(screen.queryByRole('region', { name: 'New offers' })).not.toBeInTheDocument();
    expect(within(section('Quotes to check')).getByText('Nothing to approve.')).toBeInTheDocument();
    expect(within(section('Booked')).getByText('Nothing booked yet.')).toBeInTheDocument();
    expect(within(section('With the customer')).getAllByRole('listitem')).toHaveLength(1);
  });

  it('lists what is already his when nothing is offered, with the customer named', async () => {
    renderApp({
      at: '/work',
      answers: {
        ...ME,
        ...work({
          toApprove: [
            assigned(2, {
              title: 'Fix the dripping kitchen tap',
              estimatedMinutes: 90,
              photoCount: 1,
              materialCount: 0,
            }),
          ],
          booked: [assigned(4, { title: 'Fit a new kitchen worktop' })],
        }),
      },
    });
    expect(await screen.findByRole('heading', { name: 'My work' })).toBeInTheDocument();
    const toCheck = within(section('Quotes to check')).getByRole('listitem');
    expect(toCheck).toHaveTextContent('Fix the dripping kitchen tap');
    expect(toCheck).toHaveTextContent('Ready for your check');
    expect(within(toCheck).getByRole('link')).toHaveAttribute('href', expect.stringMatching(/^\/jobs\//));
    expect(within(section('Booked')).getByRole('listitem')).toHaveTextContent('Fit a new kitchen worktop');
    expect(screen.queryByRole('region', { name: 'With the customer' })).not.toBeInTheDocument();
  });

  it('shows a drafted quote as a card: who it is for, the jobs, the area and what he would earn', async () => {
    const drafted = assigned(2, {
      title: 'Extractor fan, wardrobe door, smoke alarms',
      customerName: 'Sam Sample',
      area: 'Sherwood NG5',
      quoteDraft: { lineCount: 3, payPence: 10800 },
    });
    renderApp({ at: '/work', answers: { ...ME, ...work({ toApprove: [drafted] }) } });
    // The same card as every other job: the job as its title, then who, how many and where, then his pay.
    const card = await screen.findByRole('link', { name: /Extractor fan, wardrobe door, smoke alarms/ });
    expect(card).toHaveAttribute('href', `/jobs/${drafted.jobId}`);
    expect(card).toHaveTextContent('Sam Sample · 3 jobs · Sherwood NG5');
    expect(card).toHaveTextContent("You'd earn £108.00");
    // His pay is the only money on it.
    expect(card.textContent?.match(/£/g)).toHaveLength(1);
    expect(card).not.toHaveTextContent(/deposit|VAT|total/i);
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
    Object.assign(answers, work({ toApprove: [assigned(2)] }));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await within(await screen.findByRole('region', { name: 'Quotes to check' })).findByRole('listitem'),
    ).toBeInTheDocument();
    cleanup();
  });
  it('keeps held and undelivered quotes with Handy without counting them as needing the handyman', async () => {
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
    expect(
      within(group)
        .getAllByRole('link')
        .every((link) => link.getAttribute('href')?.endsWith('/quote')),
    ).toBe(true);
    expect(screen.getByText('No offers waiting.')).toBeInTheDocument();
  });
});
