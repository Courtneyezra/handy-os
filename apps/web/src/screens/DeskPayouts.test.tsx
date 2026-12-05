// @vitest-environment jsdom
import { screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { DeskJobMoneyView, DeskPayoutRunsView } from '@handy-os/contracts';
import { job, meAs } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const runs: DeskPayoutRunsView = {
  nextRunOn: '2026-10-09',
  waiting: 1,
  runs: [
    {
      runId: '33333333-3333-4333-8333-333333333333',
      provider: 'revolut',
      weekEndingOn: '2026-10-02',
      startedAt: '2026-10-02T07:00:00.000Z',
      finishedAt: '2026-10-02T07:00:03.000Z',
      status: 'reconciled',
      payoutsSent: 2,
      payoutsFailed: 0,
      sentPence: 15600,
      postedPence: 15600,
    },
    {
      runId: '44444444-4444-4444-8444-444444444444',
      provider: 'revolut',
      weekEndingOn: '2026-09-25',
      startedAt: '2026-09-25T07:00:00.000Z',
      finishedAt: '2026-09-25T07:00:03.000Z',
      status: 'unreconciled',
      payoutsSent: 1,
      payoutsFailed: 1,
      sentPence: 7800,
      postedPence: 7800,
    },
  ],
};

const money: DeskJobMoneyView = {
  approvedPayPence: 9600,
  materialsPence: 600,
  owedPence: 7800,
  paidPence: 0,
  status: 'owed',
  paidOn: null,
  payoutId: job(11).jobId,
  customerPaid: true,
  blockers: [],
  transferReference: null,
};

it('lists ready and blocked payments with the handyman, amounts and a route to record the transfer', async () => {
  const ready = job(12);
  const waiting = job(13);
  renderApp({
    at: '/desk/payouts',
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('deskPayoutRuns', runs),
      ...answer('deskPayouts', {
        jobs: [
          { jobId: ready.jobId, title: 'Finished shelves', handymanName: 'Taylor Example', money },
          {
            jobId: waiting.jobId,
            title: 'Finished tap',
            handymanName: 'Morgan Example',
            money: {
              ...money,
              payoutId: null,
              customerPaid: false,
              blockers: ['balance_unpaid', 'no_completion_photos'],
            },
          },
        ],
        visits: [],
      }),
    },
  });
  const readyLink = await screen.findByRole('link', { name: /Finished shelves/ });
  expect(readyLink).toHaveAttribute('href', `/jobs/${ready.jobId}`);
  expect(readyLink).toHaveTextContent('Taylor Example');
  expect(readyLink).toHaveTextContent('Owed £78.00 · Materials £6.00');
  expect(readyLink).toHaveTextContent('Approved: pay by bank transfer, then record it');
  expect(screen.getByText(/Payments are made by hand\./)).toHaveTextContent('Record bank transfer');
  expect(document.body).not.toHaveTextContent(/goes with the weekly run|Next run/);
  const weekly = await screen.findByRole('region', { name: 'Weekly runs' });
  expect(weekly).toHaveTextContent('1 payout approved and waiting to be paid by hand');
  expect(weekly).toHaveTextContent('No bank is connected, so the weekly run sends no money.');
  expect(weekly).toHaveTextContent('Run of 2026-10-02 through revolut');
  expect(weekly).toHaveTextContent('Reconciled to the ledger');
  expect(weekly).toHaveTextContent('2 sent for £156.00, ledger £156.00');
  expect(weekly).toHaveTextContent('Not reconciled: see Needs you');
  expect(weekly).toHaveTextContent('1 refused');
  const blocked = screen.getByRole('link', { name: /Finished tap/ });
  expect(blocked).toHaveTextContent('Customer balance unpaid');
  expect(blocked).toHaveTextContent('Completion photos missing');
  expect(
    within(screen.getByRole('navigation', { name: 'Desk' })).getByRole('link', { name: 'Owed money' }),
  ).toHaveAttribute('aria-current', 'page');
});

it('shows an empty queue when all payments have been recorded', async () => {
  renderApp({
    at: '/desk/payouts',
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('deskPayoutRuns', { ...runs, runs: [], waiting: 0 }),
      ...answer('deskPayouts', { jobs: [], visits: [] }),
    },
  });
  expect(await screen.findByText('No handyman payments outstanding')).toBeInTheDocument();
  expect(
    await screen.findByText('No bank is connected, so the weekly run sends no money.'),
  ).toBeInTheDocument();
  expect(screen.getByText('0 payouts approved and waiting to be paid by hand')).toBeInTheDocument();
});

// A finished home visit pays its handyman through the same payouts as jobs, so Ben owes it from here.
it('lists a finished home visit’s pay with a route to its payment', async () => {
  const visitId = '55555555-5555-4555-8555-555555555555';
  renderApp({
    at: '/desk/payouts',
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('deskPayoutRuns', { ...runs, runs: [], waiting: 0 }),
      ...answer('deskPayouts', {
        jobs: [],
        visits: [
          {
            visitId,
            landlordId: '66666666-6666-4666-8666-666666666666',
            address: '14 Test Road, Beeston, NG9 2AB',
            visitedOn: '2026-10-08',
            handymanName: 'Taylor Example',
            money: {
              approvedPayPence: 6000,
              materialsPence: 0,
              owedPence: 6000,
              paidPence: 0,
              status: 'awaiting_sign_off',
              paidOn: null,
              payoutId: null,
              blockers: [],
              transferReference: null,
            },
          },
        ],
      }),
    },
  });
  const link = await screen.findByRole('link', { name: /14 Test Road/ });
  expect(link).toHaveAttribute('href', `/desk/visits/${visitId}`);
  expect(link).toHaveTextContent('Taylor Example');
  expect(link).toHaveTextContent('Owed £60.00');
  expect(screen.queryByText('No handyman payments outstanding')).not.toBeInTheDocument();
});
