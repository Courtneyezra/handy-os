// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import type { DeskJobMoneyView } from '@handy-os/contracts';
import { job, meAs, sheet } from '../test/fixtures';
import { pathOf } from '../api/client';
import { answer, renderApp } from '../test/harness';

const jobId = sheet().job.jobId;
const params = { jobId };
const money: DeskJobMoneyView = {
  approvedPayPence: 9200,
  materialsPence: 200,
  owedPence: 9200,
  paidPence: 0,
  status: 'awaiting_sign_off',
  paidOn: null,
  payoutId: null,
  customerPaid: true,
  blockers: [],
  transferReference: null,
};
function open(view: DeskJobMoneyView, extra = {}) {
  return renderApp({
    at: `/jobs/${jobId}`,
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('jobSheet', sheet({ job: job(3, { jobId, stage: 'done' }), viewer: 'desk' }), params),
      ...answer('deskJobMoney', view, params),
      ...extra,
    },
  });
}

it('Ben approves the payout of a fully paid job', async () => {
  const { calls } = open(
    money,
    answer(
      'signOffJob',
      { ...money, payoutId: '00000000-0000-4000-8000-000000000711', status: 'owed' },
      params,
    ),
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Approve handyman payout' }));
  // The page keeps one live region mounted for announcements; the result is the status that speaks.
  await waitFor(() =>
    expect(
      screen.getAllByRole('status').some((status) => status.textContent?.includes('Payout approved.')),
    ).toBe(true),
  );
  expect(calls.find((call) => call.path.endsWith('/sign-off'))?.body).toEqual({});
});

it('shows why an unpaid or undocumented job waits', async () => {
  open({ ...money, customerPaid: false, blockers: ['balance_unpaid', 'tax_profile_missing'] });
  const sign = await screen.findByRole('button', { name: 'Approve handyman payout' });
  expect(sign).toBeDisabled();
  const region = screen.getByRole('region', { name: 'Handyman payment' });
  expect(region).toHaveTextContent('Customer balance unpaid');
  expect(region).toHaveTextContent('Tax paperwork missing');
});

it('blocks transfer recording while completion photos or paperwork are missing', async () => {
  open({
    ...money,
    payoutId: '00000000-0000-4000-8000-000000000711',
    status: 'owed',
    blockers: ['no_completion_photos', 'payout_paperwork_missing'],
  });
  const button = await screen.findByRole('button', { name: 'Record bank transfer' });
  await userEvent.type(screen.getByLabelText('Bank transfer reference'), 'EXAMPLE-BANK-REF');
  await userEvent.type(screen.getByLabelText('Transfer date'), '2026-10-06');
  await userEvent.click(screen.getByRole('checkbox'));
  expect(button).toBeDisabled();
  expect(screen.getByRole('region', { name: 'Handyman payment' })).toHaveTextContent(
    'Completion photos missing',
  );
});

it('records the amount, date and reference only after Ben verifies the bank transfer', async () => {
  const due = { ...money, payoutId: '00000000-0000-4000-8000-000000000711', status: 'owed' as const };
  const { calls } = open(
    due,
    answer(
      'recordManualPayout',
      {
        ...due,
        owedPence: 0,
        paidPence: 9200,
        status: 'paid',
        paidOn: '2026-10-06',
        transferReference: 'EXAMPLE-BANK-REF',
      },
      params,
    ),
  );
  const region = await screen.findByRole('region', { name: 'Handyman payment' });
  const button = within(region).getByRole('button', { name: 'Record bank transfer' });
  expect(button).toBeDisabled();
  await userEvent.type(screen.getByLabelText('Bank transfer reference'), 'EXAMPLE-BANK-REF');
  await userEvent.type(screen.getByLabelText('Transfer date'), '2026-10-06');
  expect(button).toBeDisabled();
  await userEvent.click(screen.getByRole('checkbox'));
  await userEvent.click(button);
  // The page keeps one live region mounted for announcements; the result is the status that speaks.
  await waitFor(() =>
    expect(
      screen.getAllByRole('status').some((status) => status.textContent?.includes('Bank transfer recorded.')),
    ).toBe(true),
  );
  expect(calls.find((call) => call.path.endsWith('/manual-payout'))?.body).toEqual({
    reference: 'EXAMPLE-BANK-REF',
    paidOn: '2026-10-06',
    amountPence: 9200,
    verified: true,
  });
});

it('lets Ben reverse a paid payout with a reason, and says a reversed one is neither owed nor paid', async () => {
  const payoutId = '00000000-0000-4000-8000-000000000712';
  const paid = {
    ...money,
    payoutId,
    owedPence: 0,
    paidPence: 9200,
    status: 'paid' as const,
    paidOn: '2026-10-06',
    transferReference: 'EXAMPLE-BANK-REF',
  };
  const { calls } = open(
    paid,
    answer('deskReversePayout', { payoutId, reversed: true, netPence: 9200 }, { payoutId }),
  );
  const form = await screen.findByRole('form', { name: 'Reverse the payout' });
  expect(within(form).getByText(/sends no money/)).toBeVisible();
  const button = within(form).getByRole('button', { name: 'Reverse the payout' });
  expect(button).toBeDisabled();
  await userEvent.selectOptions(within(form).getByLabelText('Why it is reversed'), 'paid_in_error');
  await userEvent.click(button);
  expect(await within(form).findByRole('status')).toHaveTextContent('Payout reversed in the books.');
  expect(calls.find((call) => call.path.endsWith('/reverse'))?.body).toEqual({ reason: 'paid_in_error' });
});

it('shows a reversed payout as reversed, with nothing to record', async () => {
  open({ ...money, payoutId: '00000000-0000-4000-8000-000000000713', owedPence: 0, status: 'reversed' });
  expect(await screen.findByText('This payout was reversed. Nothing is owed or paid on it.')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Record bank transfer' })).toBeNull();
});

const left = {
  contractorPartyId: '00000000-0000-4000-8000-000000000a11',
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

it('Ben types his own part for a handyman who left the job, in exact pounds and pence up to his row', async () => {
  const { calls } = open(
    { ...money, leftJob: [left] },
    answer('approveLeftJobPart', { ...money, leftJob: [{ ...left, partPence: 4000 }] }, params),
  );
  const field = await screen.findByLabelText(/Part to pay him/);
  const button = screen.getByRole('button', { name: 'Approve part for Joel Example' });
  for (const wrong of ['88.01', '40.505', '1e2', '-5', '£40', '']) {
    await userEvent.clear(field);
    if (wrong) await userEvent.type(field, wrong);
    expect(button).toBeDisabled();
  }
  await userEvent.clear(field);
  await userEvent.type(field, '40.5');
  expect(button).toBeEnabled();
  await userEvent.clear(field);
  await userEvent.type(field, '40');
  await userEvent.click(button);
  await waitFor(() =>
    expect(calls.find((call) => call.path.endsWith('/left-job-part'))?.body).toEqual({
      contractorPartyId: left.contractorPartyId,
      partPence: 4000,
    }),
  );
});

it('sends a part of £0 as a decision to pay nothing', async () => {
  const { calls } = open(
    { ...money, leftJob: [left] },
    answer('approveLeftJobPart', { ...money, leftJob: [{ ...left, partPence: 0 }] }, params),
  );
  await userEvent.type(await screen.findByLabelText(/Part to pay him/), '0.00');
  await userEvent.click(screen.getByRole('button', { name: 'Approve part for Joel Example' }));
  await waitFor(() =>
    expect(calls.find((call) => call.path.endsWith('/left-job-part'))?.body).toEqual({
      contractorPartyId: left.contractorPartyId,
      partPence: 0,
    }),
  );
});

it('shows what holds a part and keeps its button shut until it is cleared', async () => {
  open({
    ...money,
    leftJob: [{ ...left, blockers: ['balance_unpaid', 'tax_profile_missing'], jobHolds: ['balance_unpaid'] }],
  });
  await userEvent.type(await screen.findByLabelText(/Part to pay him/), '40');
  expect(screen.getByRole('button', { name: 'Approve part for Joel Example' })).toBeDisabled();
  const region = screen.getByRole('region', { name: 'Part for Joel Example' });
  expect(region).toHaveTextContent('Customer balance unpaid');
  expect(region).toHaveTextContent('Tax paperwork missing');
});

it('lets Ben decide £0 while only his paperwork is missing, but not while the job is held', async () => {
  const paperwork = { ...left, blockers: ['tax_profile_missing'], jobHolds: [] };
  const { unmount } = open({ ...money, leftJob: [paperwork] });
  const field = await screen.findByLabelText(/Part to pay him/);
  await userEvent.type(field, '0');
  expect(screen.getByRole('button', { name: 'Approve part for Joel Example' })).toBeEnabled();
  await userEvent.clear(field);
  await userEvent.type(field, '40');
  expect(screen.getByRole('button', { name: 'Approve part for Joel Example' })).toBeDisabled();
  unmount();
  open({ ...money, leftJob: [{ ...paperwork, blockers: ['balance_unpaid'], jobHolds: ['balance_unpaid'] }] });
  await userEvent.type(await screen.findByLabelText(/Part to pay him/), '0');
  expect(screen.getByRole('button', { name: 'Approve part for Joel Example' })).toBeDisabled();
});

it('pays, records and reverses the part through the same payment controls, against its own payout', async () => {
  const owed = {
    ...left,
    partPence: 4000,
    payoutId: '00000000-0000-4000-8000-000000000b22',
    status: 'owed' as const,
    owedPence: 3200,
  };
  const { calls } = open(
    { ...money, leftJob: [owed] },
    answer('recordManualPayout', { ...money, leftJob: [{ ...owed, status: 'paid' as const }] }, params),
  );
  const region = await screen.findByRole('region', { name: 'Payment to Joel Example' });
  await userEvent.type(within(region).getByLabelText('Bank transfer reference'), 'PART-REF');
  await userEvent.type(within(region).getByLabelText('Transfer date'), '2026-10-06');
  await userEvent.click(within(region).getByRole('checkbox'));
  await userEvent.click(within(region).getByRole('button', { name: 'Record bank transfer' }));
  await waitFor(() =>
    expect(calls.find((call) => call.path.endsWith('/manual-payout'))?.body).toEqual({
      reference: 'PART-REF',
      paidOn: '2026-10-06',
      amountPence: 3200,
      verified: true,
      payoutId: owed.payoutId,
    }),
  );
});

it('reverses a paid part against its own payout, not the lead’s', async () => {
  const partPayoutId = '00000000-0000-4000-8000-000000000b22';
  const { calls } = open(
    {
      ...money,
      payoutId: '00000000-0000-4000-8000-000000000b11',
      leftJob: [
        {
          ...left,
          partPence: 4000,
          payoutId: partPayoutId,
          status: 'paid' as const,
          paidPence: 3200,
          paidOn: '2026-10-06',
          transferReference: 'PART-REF',
        },
      ],
    },
    answer(
      'deskReversePayout',
      { payoutId: partPayoutId, reversed: true, netPence: 3200 },
      { payoutId: partPayoutId },
    ),
  );
  const region = await screen.findByRole('region', { name: 'Payment to Joel Example' });
  expect(region).toHaveTextContent('Paid on 2026-10-06. Reference: PART-REF');
  await userEvent.selectOptions(within(region).getByLabelText('Why it is reversed'), 'paid_in_error');
  await userEvent.click(within(region).getByRole('button', { name: 'Reverse the payout' }));
  await waitFor(() =>
    expect(calls.filter((call) => call.path.endsWith('/reverse')).map((call) => call.path)).toEqual([
      pathOf('deskReversePayout', { payoutId: partPayoutId }),
    ]),
  );
});

// Intent (HAO-2203, from HAO-876 Part 3's plan: "Pay: each part is paid on its own lines"): a team day's
// partner has their own payment beside the lead's, recorded against their own payout.
const partner = {
  ...money,
  approvedPayPence: 5400,
  agreedPayPence: 5400,
  materialsPence: 0,
  contractorPartyId: '00000000-0000-4000-8000-000000000c33',
  handymanName: 'Casey Example',
};

it('shows a team day partner’s payment beside the lead’s, and what holds the sign-off for them', async () => {
  open({
    ...money,
    blockers: ['partner_not_ready'],
    partner: { ...partner, blockers: ['tax_profile_missing'] },
  });
  const lead = await screen.findByRole('region', { name: 'Handyman payment' });
  expect(lead).toHaveTextContent('The partner’s payment is not ready: see their payment below');
  expect(within(lead).getByRole('button', { name: 'Approve handyman payout' })).toBeDisabled();
  const theirs = screen.getByRole('region', { name: 'Casey Example’s payment' });
  expect(theirs).toHaveTextContent('Handyman pay £54.00');
  expect(theirs).toHaveTextContent('Tax paperwork missing');
});

it('records the partner’s transfer against their own payout, not the lead’s', async () => {
  const owed = {
    ...partner,
    payoutId: '00000000-0000-4000-8000-000000000c44',
    status: 'owed' as const,
    owedPence: 5400,
  };
  const { calls } = open(
    { ...money, payoutId: '00000000-0000-4000-8000-000000000b11', status: 'owed', partner: owed },
    answer('recordManualPayout', { ...money, partner: { ...owed, status: 'paid' as const } }, params),
  );
  const region = await screen.findByRole('region', { name: 'Casey Example’s payment' });
  await userEvent.type(within(region).getByLabelText('Bank transfer reference'), 'PARTNER-REF');
  await userEvent.type(within(region).getByLabelText('Transfer date'), '2026-10-06');
  await userEvent.click(within(region).getByRole('checkbox'));
  await userEvent.click(within(region).getByRole('button', { name: 'Record bank transfer' }));
  await waitFor(() =>
    expect(calls.find((call) => call.path.endsWith('/manual-payout'))?.body).toEqual({
      reference: 'PARTNER-REF',
      paidOn: '2026-10-06',
      amountPence: 5400,
      verified: true,
      payoutId: owed.payoutId,
    }),
  );
});
