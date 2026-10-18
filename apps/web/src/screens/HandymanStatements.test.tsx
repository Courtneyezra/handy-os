// @vitest-environment jsdom
import { screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { HandymanStatementsView } from '@handy-os/contracts';
import { meAs } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const statements: HandymanStatementsView = {
  monthly: [
    {
      statementId: '55555555-5555-4555-8555-555555555555',
      version: 1,
      current: true,
      taxMonthStartsOn: '2026-10-06',
      taxMonthEndsOn: '2026-11-05',
      dueOn: '2026-11-19',
      issuedAt: '2026-11-06T07:00:00.000Z',
      grossPence: 6200,
      materialsPence: 1200,
      deductedPence: 1000,
      payablePence: 5200,
      payments: 1,
      text: 'CONSTRUCTION INDUSTRY SCHEME\nStatement of payment and deduction',
    },
  ],
  jobs: [
    {
      payoutId: '66666666-6666-4666-8666-666666666666',
      jobId: '77777777-7777-4777-8777-777777777777',
      statementNumber: 3,
      document: 'job_statement',
      signedOffOn: '2026-10-12',
      paidOn: '2026-10-16',
      status: 'paid',
      labourPence: 5000,
      materialsPence: 1200,
      cisDeductionPence: 1000,
      vatPence: 0,
      netPence: 5200,
      text: 'STATEMENT OF PAYMENT 3',
    },
    {
      payoutId: '88888888-8888-4888-8888-888888888888',
      jobId: '99999999-9999-4999-8999-999999999999',
      statementNumber: 4,
      document: 'job_statement',
      signedOffOn: '2026-10-20',
      paidOn: null,
      status: 'due',
      labourPence: 4000,
      materialsPence: 0,
      cisDeductionPence: 0,
      vatPence: 0,
      netPence: 4000,
      text: 'STATEMENT OF PAYMENT 4',
    },
  ],
};

it('shows the handyman his monthly deduction statement and each job statement, with what is paid and owed', async () => {
  renderApp({
    at: '/statements',
    answers: {
      ...answer('me', meAs('contractor')),
      ...answer('handymanStatements', statements),
    },
  });
  const monthly = await screen.findByRole('heading', { name: 'Tax month 2026-10-06 to 2026-11-05' });
  const card = monthly.closest('li')!;
  expect(card).toHaveTextContent('Gross £62.00 · Materials £12.00 · Deducted £10.00 · Paid to you £52.00');
  expect(card).toHaveTextContent('Issued 2026-11-06, due by 2026-11-19. 1 payment under the scheme.');
  expect(within(card).getByText(/Statement of payment and deduction/)).toBeInTheDocument();
  const paid = screen.getByRole('heading', { name: 'Statement 3' }).closest('li')!;
  expect(paid).toHaveTextContent('Paid');
  expect(paid).toHaveTextContent('Labour £50.00 · Materials £12.00 · Tax withheld £10.00 · To you £52.00');
  expect(paid).toHaveTextContent('Signed off 2026-10-12, paid 2026-10-16');
  const owed = screen.getByRole('heading', { name: 'Statement 4' }).closest('li')!;
  expect(owed).toHaveTextContent('Owed, goes with the next weekly run');
  expect(screen.getByRole('link', { name: 'Statements' })).toHaveAttribute('aria-current', 'page');
});

it('says when no statement has been issued yet', async () => {
  renderApp({
    at: '/statements',
    answers: {
      ...answer('me', meAs('contractor')),
      ...answer('handymanStatements', { monthly: [], jobs: [] }),
    },
  });
  expect(await screen.findByText('No monthly statement yet')).toBeInTheDocument();
  expect(screen.getByText('No job statements yet')).toBeInTheDocument();
});

it('labels the corrected version current and retains the superseded statement', async () => {
  const original = statements.monthly[0]!;
  renderApp({
    at: '/statements',
    answers: {
      ...answer('me', meAs('contractor')),
      ...answer('handymanStatements', {
        monthly: [
          {
            ...original,
            statementId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            version: 2,
            current: true,
            grossPence: 7200,
          },
          { ...original, current: false },
        ],
        jobs: [],
      }),
    },
  });
  expect(await screen.findByText('Version 2 · Current')).toBeInTheDocument();
  expect(screen.getByText('Version 1 · Superseded')).toBeInTheDocument();
  expect(screen.getByText(/Gross £72.00/)).toBeInTheDocument();
  expect(screen.getByText(/Gross £62.00/)).toBeInTheDocument();
});
