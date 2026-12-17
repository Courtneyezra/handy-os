// @vitest-environment jsdom
/** The founder's week: the figures, the jobs behind them, and what cannot be counted. */
import type { FounderView as FounderBody } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { emptyFounderView, job, meAs, minutesAgo } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const door = { jobId: job(1).jobId, title: 'Hang a door' };
const tap = { jobId: job(2).jobId, title: 'Fix a tap' };

/** Door was booked; the tap's quote was sent and opened, and Book never tapped. */
const funnel: FounderBody['week']['funnel'] = [
  { label: 'Enquiries', count: 2, jobs: [door, tap] },
  { label: 'Scoped', count: 2, jobs: [door, tap] },
  { label: 'Quote sent', count: 2, jobs: [door, tap] },
  { label: 'Opened', count: 2, jobs: [door, tap] },
  { label: 'Book tapped', count: 1, jobs: [door] },
  { label: 'Accepted', count: 1, jobs: [door] },
  { label: 'Booked', count: 1, jobs: [door] },
];

/** A funnel as it reads on screen: each step's name and its figure. */
const drawn = (section: HTMLElement) =>
  [...section.querySelectorAll('.hs-fun .r')].map((row) => [
    row.querySelector('span')!.textContent,
    row.querySelector('b')!.textContent,
  ]);

function busyWeek(): FounderBody {
  const empty = emptyFounderView();
  return {
    ...empty,
    week: {
      ...empty.week,
      enquiries: { count: 2, jobs: [door, tap] },
      quoteToBooking: { rate: 0.5, numerator: 1, denominator: 2, jobs: [door] },
      firstReply: { seconds: 80, jobs: [door] },
      enquiryToQuote: { seconds: 11_400, jobs: [door] },
      funnel,
      largestDrop: { from: 'Opened', to: 'Book tapped', count: 1, jobs: [tap] },
      channels: [{ channel: 'whatsapp', funnel }],
      handymen: {
        firstTook: { rate: 0.5, numerator: 1, denominator: 2, jobs: [door] },
        typicalAnswer: { seconds: 540, jobs: [door] },
        draftedAsIs: { rate: 1, numerator: 1, denominator: 1, jobs: [door] },
        sentWithoutMedia: { rate: 0.5, numerator: 1, denominator: 2, jobs: [tap] },
        neededBen: { count: 1, jobs: [tap] },
      },
    },
    month: {
      ...empty.month,
      roster: {
        available: true,
        count: 1,
        jobs: [],
        people: [{ partyId: '00000000-0000-4000-8000-000000000901', name: 'Test Handyman' }],
      },
    },
    founderRefunds: [{ id: 'refund:1', amountPence: 32_000, since: minutesAgo(60), job: door }],
  };
}

const owner = answer('me', meAs('owner', 'Test Owner'));

describe('the founder’s week', () => {
  it.each([false, true])(
    'preserves pence in refund thresholds with a populated queue: %s',
    async (populated) => {
      const view = populated ? busyWeek() : emptyFounderView();
      view.refundLimitPence = 25_050;
      renderApp({ answers: { ...owner, ...answer('founderView', view) } });
      const refunds = await screen.findByRole('region', { name: 'Refunds past £250.50 on the job' });
      expect(within(refunds).getByText('Past £250.50 on the job')).toBeInTheDocument();
      if (populated) {
        expect(within(refunds).getByRole('link', { name: 'Hang a door' })).toBeInTheDocument();
      } else {
        expect(within(refunds).getByText('No refund past £250.50 on a job is waiting.')).toBeInTheDocument();
      }
      await userEvent.click(screen.getByRole('button', { name: 'Monthly' }));
      expect(screen.getByRole('region', { name: 'Refunds past £250.50 on the job' })).toBeInTheDocument();
    },
  );

  // The approved plan for quotes to send themselves (December 2026): what used to be a card is a
  // line in the founder's week.
  it('lists the jobs waiting for a handyman and the prices honoured below the floor', async () => {
    const view = emptyFounderView();
    view.waitingForHandyman = [
      { job: door, since: minutesAgo(90), why: 'nobody_fits' },
      { job: tap, since: minutesAgo(30), why: 'no_days' },
    ];
    view.honouredBelowFloor = [{ job: tap, since: minutesAgo(60) }];
    renderApp({ answers: { ...owner, ...answer('founderView', view) } });
    const waiting = await screen.findByRole('region', { name: 'Waiting for a handyman' });
    expect(
      within(waiting)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Hang a door no handyman fits yet', 'Fix a tap no day is free']);
    const honoured = screen.getByRole('region', { name: 'Honoured below the floor, last 7 days' });
    expect(within(honoured).getByRole('link', { name: 'Fix a tap' })).toHaveAttribute(
      'href',
      `/jobs/${tap.jobId}`,
    );
    expect(honoured).toHaveTextContent('price agreed before');
  });

  // Intent: HAO-1117, the founder's week leads with the share of paid jobs nobody touched, and
  // opens the jobs behind it.
  it('leads with the share of paid jobs nobody touched, and opens the jobs', async () => {
    const view = busyWeek();
    view.week.untouched = { rate: 0.75, numerator: 3, denominator: 4, jobs: [door] };
    view.previousWeek.untouched = { rate: 0.5, numerator: 1, denominator: 2, jobs: [] };
    renderApp({ answers: { ...owner, ...answer('founderView', view) } });
    const first = (await screen.findByText('Fully paid jobs nobody touched')).closest('.hs-kpi')!;
    expect(first.parentElement!.firstElementChild).toBe(first);
    expect(first).toHaveTextContent('75%');
    expect(first).toHaveTextContent('3 of 4 · 25 points up');
    await userEvent.click(screen.getByRole('button', { name: 'Show the 1 fully paid job nobody touched' }));
    const list = screen.getByRole('list', { name: 'Show the 1 fully paid job nobody touched' });
    expect(within(list).getByRole('link', { name: 'Hang a door' })).toBeInTheDocument();
  });

  it('opens each paid job somebody touched with who touched it and why', async () => {
    const view = busyWeek();
    view.week.touched = [
      {
        jobId: door.jobId,
        title: 'Hang a door',
        touches: [
          { by: 'card', why: 'complaint' },
          { by: 'person', why: 'took_thread' },
        ],
      },
    ];
    renderApp({ answers: { ...owner, ...answer('founderView', view) } });
    await userEvent.click(
      await screen.findByRole('button', { name: 'Show the 1 paid job somebody touched' }),
    );
    const list = screen.getByRole('list', { name: 'Show the 1 paid job somebody touched' });
    expect(within(list).getByRole('link', { name: 'Hang a door' })).toHaveAttribute(
      'href',
      `/jobs/${door.jobId}`,
    );
    expect(list).toHaveTextContent('a complaint card, a person took the chat');
  });

  it('shows an empty week as zeros, and does not draw a funnel or a review', async () => {
    renderApp({ answers: { ...owner, ...answer('founderView', emptyFounderView()) } });
    expect(await screen.findByRole('heading', { name: 'Your week' })).toBeInTheDocument();
    expect(screen.getByText('28 Sept to 4 Oct')).toBeInTheDocument();
    expect(screen.getByText('No enquiries that week.')).toBeInTheDocument();
    expect(screen.queryByText('Where enquiries went')).not.toBeInTheDocument();
    expect(screen.getByText('No refund past £250.00 on a job is waiting.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Show the/ })).not.toBeInTheDocument();
    const enquiries = screen.getByText('Enquiries');
    expect(enquiries.closest('button')).toBeNull();
    expect(enquiries.closest('.hs-kpi')).toHaveTextContent('the same as the week before');

    await userEvent.click(screen.getByRole('button', { name: 'Monthly' }));
    expect(screen.getByRole('heading', { name: 'Your month' })).toBeInTheDocument();
    const reviews = screen.getByText('Reviews').closest('.hs-kpi');
    expect(reviews).toHaveTextContent('—');
    expect(reviews).toHaveTextContent('not available');
    expect(screen.getByText('No handymen on the roster.')).toBeInTheDocument();
  });

  // Intent: the week shows every step from enquiry to booked, and each channel the same steps.
  it('draws each step of the week’s funnel, and the same steps for each channel', async () => {
    renderApp({ answers: { ...owner, ...answer('founderView', busyWeek()) } });
    const week = await screen.findByRole('region', { name: 'Where enquiries went' });
    const steps = [
      ['Enquiries', '2'],
      ['Scoped', '2'],
      ['Quote sent', '2'],
      ['Opened', '2'],
      ['Book tapped', '1'],
      ['Accepted', '1'],
      ['Booked', '1'],
    ];
    expect(drawn(week)).toEqual(steps);
    expect(week).toHaveTextContent('Biggest drop: 1 from Opened to Book tapped.');
    // The Booked step can hold a job no quote link reached, so this list names the narrower count.
    expect(screen.getByRole('button', { name: 'Show the 1 job booked from a sent quote' })).toBeVisible();
    const whatsapp = within(screen.getByRole('region', { name: 'By channel' })).getByRole('group', {
      name: 'WhatsApp',
    });
    expect(drawn(whatsapp)).toEqual(steps);
    await userEvent.click(within(whatsapp).getByRole('button', { name: 'Show the 2 WhatsApp enquiries' }));
    expect(within(whatsapp).getByRole('link', { name: 'Fix a tap' })).toHaveAttribute(
      'href',
      `/jobs/${tap.jobId}`,
    );
  });

  it('opens the jobs behind a figure, and lists a refund past £250 on the job without a way to pay it here', async () => {
    renderApp({ answers: { ...owner, ...answer('founderView', busyWeek()) } });
    expect(await screen.findByText('Where enquiries went')).toBeInTheDocument();
    expect(screen.getByRole('meter', { name: 'Offers taken by the first handyman' })).toHaveAttribute(
      'aria-valuenow',
      '50',
    );
    const enquiries = screen
      .getAllByText('Enquiries')
      .map((node) => node.closest('.hs-kpi'))
      .find((node) => node !== null);
    expect(enquiries).toHaveTextContent('2 more than the week before');
    expect(enquiries?.closest('button')).toBeNull();

    const show = screen.getByRole('button', { name: 'Show the 2 enquiries' });
    expect(show).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(show);
    expect(show).toHaveAttribute('aria-expanded', 'true');
    const opened = screen.getByRole('list', { name: 'Show the 2 enquiries' });
    expect(within(opened).getByRole('link', { name: 'Hang a door' })).toHaveAttribute(
      'href',
      `/jobs/${door.jobId}`,
    );

    const media = screen.getByText('Quotes sent with no photos or video').closest('div')!.parentElement!;
    expect(media).toHaveTextContent('50%');
    expect(media).toHaveTextContent('1 of 2');
    await userEvent.click(
      screen.getByRole('button', { name: 'Show the 1 quotes sent with no photos or video' }),
    );
    expect(
      within(screen.getByRole('list', { name: 'Show the 1 quotes sent with no photos or video' })).getByRole(
        'link',
        { name: 'Fix a tap' },
      ),
    ).toHaveAttribute('href', `/jobs/${tap.jobId}`);

    const refunds = screen.getByRole('region', { name: 'Refunds past £250.00 on the job' });
    expect(within(refunds).getByText('£320.00')).toBeInTheDocument();
    expect(within(refunds).getByRole('link', { name: 'Hang a door' })).toHaveAttribute(
      'href',
      `/jobs/${door.jobId}`,
    );
    expect(within(refunds).queryByRole('button')).not.toBeInTheDocument();
    expect(within(refunds).getByRole('link', { name: 'Open the queue' })).toHaveAttribute('href', '/desk');

    await userEvent.click(screen.getByRole('button', { name: 'Monthly' }));
    expect(screen.getByRole('list', { name: 'Handymen on the roster' })).toHaveTextContent('Test Handyman');
  });
});
