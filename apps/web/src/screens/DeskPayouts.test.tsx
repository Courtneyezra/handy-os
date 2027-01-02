// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import type { DeskJobMoneyView, DeskPayoutRunsView } from '@handy-os/contracts';
import { emptyDeskHome, job, meAs } from '../test/fixtures';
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
  // Ruling 290: the page is a sheet on Today.
  expect(
    within(screen.getByRole('region', { name: 'Payments' })).getByRole('link', { name: /Finished tap/ }),
  ).toBe(blocked);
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

// Ruling 290: an unfinished payment keeps the Payments due card on Today's pile, with its row among
// what waits on Ben, and both go once the last transfer is recorded.
it('keeps Payments due on Today while a payment is unfinished, and takes it off once its transfer is recorded', async () => {
  const ready = job(12);
  const answers = {
    ...answer('me', meAs('operator')),
    ...answer('deskHome', emptyDeskHome()),
    ...answer('deskExceptions', { items: [] }),
    ...answer('settingProposals', { proposals: [] }),
    ...answer('deskPayouts', {
      jobs: [{ jobId: ready.jobId, title: 'Finished shelves', handymanName: 'Taylor Example', money }],
      visits: [],
    }),
    ...answer('deskJobMoney', money, { jobId: ready.jobId }),
    ...answer(
      'recordManualPayout',
      {
        ...money,
        owedPence: 0,
        paidPence: 7800,
        status: 'paid',
        paidOn: '2026-10-06',
        transferReference: 'FPS 0001',
      },
      { jobId: ready.jobId },
    ),
  };
  const { calls } = renderApp({ at: '/desk', answers });
  const card = await screen.findByRole('region', { name: 'Payments due' });
  expect(screen.getByRole('region', { name: 'Needs you' })).toContainElement(card);
  expect(within(card).getByRole('listitem')).toHaveTextContent(
    'Finished shelvesTaylor Example · Approved: pay by bank transfer, then record it£78.00',
  );
  const row = () => screen.queryByRole('button', { name: /^Payments due/ });
  expect(row()).toHaveTextContent('1 not finished');

  await userEvent.click(within(card).getByText('Finished shelves'));
  await userEvent.type(await within(card).findByLabelText('Bank transfer reference'), 'FPS 0001');
  await userEvent.type(within(card).getByLabelText('Transfer date'), '2026-10-06');
  await userEvent.click(within(card).getByRole('checkbox'));
  // What the desk reads once the transfer is recorded: no payment is unfinished.
  Object.assign(answers, answer('deskPayouts', { jobs: [], visits: [] }));
  await userEvent.click(within(card).getByRole('button', { name: 'Record bank transfer' }));
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Payments due' })).toBeNull());
  expect(row()).toBeNull();
  expect(calls.filter((call) => call.method === 'POST')).toEqual([
    expect.objectContaining({
      path: `/v1/desk/jobs/${ready.jobId}/manual-payout`,
      body: { reference: 'FPS 0001', paidOn: '2026-10-06', amountPence: 7800, verified: true },
    }),
  ]);
});

it('opens a part owed to a handyman who left with only his payment controls, not the lead’s', async () => {
  const ready = job(12);
  const partyId = '00000000-0000-4000-8000-000000000a11';
  const left = {
    contractorPartyId: partyId,
    handymanName: 'Joel Example',
    agreedPayPence: 8800,
    partPence: 4000,
    payoutId: job(14).jobId,
    status: 'owed' as const,
    owedPence: 3200,
    paidPence: 0,
    paidOn: null,
    transferReference: null,
    blockers: [],
    jobHolds: [],
  };
  const jobMoney = { ...money, leftJob: [left] };
  renderApp({
    at: '/desk',
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('deskHome', emptyDeskHome()),
      ...answer('deskExceptions', { items: [] }),
      ...answer('settingProposals', { proposals: [] }),
      ...answer('deskPayouts', {
        jobs: [
          {
            jobId: ready.jobId,
            title: 'Finished shelves',
            handymanName: 'Joel Example',
            leftJobPartyId: partyId,
            money: { ...jobMoney, payoutId: left.payoutId, owedPence: 3200 },
          },
        ],
        visits: [],
      }),
      ...answer('deskJobMoney', jobMoney, { jobId: ready.jobId }),
    },
  });
  const card = await screen.findByRole('region', { name: 'Payments due' });
  await userEvent.click(within(card).getByText('Finished shelves'));
  expect(await within(card).findByRole('region', { name: 'Payment to Joel Example' })).toBeVisible();
  expect(within(card).queryByRole('region', { name: 'Handyman payment' })).toBeNull();
});

// Intent (HAO-2203, from HAO-876 Part 3's plan: "Pay: each part is paid on its own lines"): a team day
// partner's payout is its own line of the queue, opened with only their payment controls.
it('opens a team day partner’s payout with only their payment controls, not the lead’s', async () => {
  const ready = job(12);
  const partyId = '00000000-0000-4000-8000-000000000c33';
  const partner = {
    ...money,
    approvedPayPence: 5400,
    materialsPence: 0,
    owedPence: 5400,
    payoutId: job(15).jobId,
    contractorPartyId: partyId,
    handymanName: 'Casey Example',
  };
  renderApp({
    at: '/desk',
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('deskHome', emptyDeskHome()),
      ...answer('deskExceptions', { items: [] }),
      ...answer('settingProposals', { proposals: [] }),
      ...answer('deskPayouts', {
        jobs: [
          { jobId: ready.jobId, title: 'Finished shelves', handymanName: 'Taylor Example', money },
          {
            jobId: ready.jobId,
            title: 'Finished shelves',
            handymanName: 'Casey Example',
            partnerPartyId: partyId,
            money: { ...money, payoutId: partner.payoutId, owedPence: 5400 },
          },
        ],
        visits: [],
      }),
      ...answer('deskJobMoney', { ...money, partner }, { jobId: ready.jobId }),
    },
  });
  const card = await screen.findByRole('region', { name: 'Payments due' });
  const [lead, theirs] = within(card)
    .getAllByText('Finished shelves')
    .map((title) => title.closest('li')!);
  await userEvent.click(within(theirs!).getByText('Finished shelves'));
  expect(await within(theirs!).findByRole('region', { name: 'Casey Example’s payment' })).toBeVisible();
  expect(within(theirs!).queryByRole('region', { name: 'Handyman payment' })).toBeNull();
  // The lead's own line keeps the lead's payment alone.
  expect(within(lead!).queryByRole('region', { name: 'Casey Example’s payment' })).toBeNull();
});

it('tells Ben at the lead’s sign-off that a handyman who left still needs a decision on a part', async () => {
  const ready = job(12);
  const partyId = '00000000-0000-4000-8000-000000000a11';
  const undecided = {
    contractorPartyId: partyId,
    handymanName: 'Joel Example',
    agreedPayPence: 8800,
    partPence: null,
    payoutId: null,
    status: 'not_approved' as const,
    owedPence: 0,
    paidPence: 0,
    paidOn: null,
    transferReference: null,
    blockers: [],
    jobHolds: [],
  };
  renderApp({
    at: '/desk',
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('deskHome', emptyDeskHome()),
      ...answer('deskExceptions', { items: [] }),
      ...answer('settingProposals', { proposals: [] }),
      ...answer('deskPayouts', {
        jobs: [{ jobId: ready.jobId, title: 'Finished shelves', handymanName: 'Taylor Example', money }],
        visits: [],
      }),
      ...answer('deskJobMoney', { ...money, leftJob: [undecided] }, { jobId: ready.jobId }),
    },
  });
  const card = await screen.findByRole('region', { name: 'Payments due' });
  await userEvent.click(within(card).getByText('Finished shelves'));
  expect(await within(card).findByText(/Joel Example left this job and needs your decision/)).toBeVisible();
  expect(within(card).getByRole('link', { name: 'Open the job' })).toHaveAttribute(
    'href',
    `/jobs/${ready.jobId}`,
  );
  expect(within(card).queryByRole('region', { name: /Part for/ })).toBeNull();
});
