// @vitest-environment jsdom
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import type { DeskJobMoneyView } from '@handy-os/contracts';
import { job, meAs, sheet } from '../test/fixtures';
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
  expect(await screen.findByRole('status')).toHaveTextContent('Payout approved.');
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
  expect(await screen.findByRole('status')).toHaveTextContent('Bank transfer recorded.');
  expect(calls.find((call) => call.path.endsWith('/manual-payout'))?.body).toEqual({
    reference: 'EXAMPLE-BANK-REF',
    paidOn: '2026-10-06',
    amountPence: 9200,
    verified: true,
  });
});
