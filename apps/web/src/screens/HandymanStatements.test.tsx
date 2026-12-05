// @vitest-environment jsdom
import { screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { HandymanStatementsView, HandymanWeeklyStatementsView } from '@handy-os/contracts';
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
      homeVisitId: null,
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
      homeVisitId: null,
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

const line = (
  n: number,
  over: Partial<HandymanWeeklyStatementsView['weeks'][number]['lines'][number]> = {},
) => ({
  payoutId: `66666666-6666-4666-8666-${String(n).padStart(12, '0')}`,
  jobId: `77777777-7777-4777-8777-${String(n).padStart(12, '0')}`,
  homeVisitId: null as string | null,
  statementNumber: n,
  signedOffOn: '2026-10-12',
  paidOn: '2026-10-16' as string | null,
  status: 'paid' as const,
  labourPence: 5000,
  materialsPence: 1200,
  cisDeductionPence: 1000,
  vatPence: 0,
  netPence: 5200,
  ...over,
});

const weekly: HandymanWeeklyStatementsView = {
  nextRunOn: '2026-10-09',
  weeks: [
    {
      weekEndingOn: '2026-10-09',
      upcoming: true,
      run: null,
      paidPence: 0,
      owedPence: 4000,
      lines: [
        line(5, {
          status: 'due',
          paidOn: null,
          labourPence: 4000,
          materialsPence: 0,
          cisDeductionPence: 0,
          netPence: 4000,
        }),
      ],
    },
    {
      weekEndingOn: '2026-10-02',
      upcoming: false,
      run: { runId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', status: 'reconciled' },
      paidPence: 10400,
      owedPence: 0,
      lines: [line(4), line(3)],
    },
    {
      weekEndingOn: '2026-09-25',
      upcoming: false,
      run: null,
      paidPence: 5200,
      owedPence: 0,
      lines: [line(2, { paidOn: '2026-09-23' })],
    },
  ],
};
const NO_WEEKS = answer('handymanWeeklyStatements', { weeks: [], nextRunOn: '2026-10-09' });

it('shows his pay week by week: each run that paid him, line by line, and what waits for the next', async () => {
  renderApp({
    at: '/statements',
    answers: {
      ...answer('me', meAs('contractor')),
      ...answer('handymanStatements', { monthly: [], jobs: [] }),
      ...answer('handymanWeeklyStatements', weekly),
    },
  });
  const weeks = within(await screen.findByRole('list', { name: 'Weeks' }));
  const next = screen.getByRole('heading', { name: 'Week ending 2026-10-09' }).closest('li')!;
  expect(next).toHaveTextContent('Approved, to be paid by bank transfer');
  expect(next).toHaveTextContent('Paid to you £0.00 · Still owed £40.00');
  expect(next).toHaveTextContent('Statement 5 · Approved, Handy will pay you by bank transfer');
  const run = screen.getByRole('heading', { name: 'Week ending 2026-10-02' }).closest('li')!;
  expect(run).toHaveTextContent('Paid by the weekly run');
  expect(run).toHaveTextContent('Paid to you £104.00');
  expect(run).not.toHaveTextContent('Still owed');
  const lines = within(
    within(run).getByRole('list', { name: 'Payouts in the week ending 2026-10-02' }),
  ).getAllByRole('listitem');
  expect(lines).toHaveLength(2);
  expect(lines[0]).toHaveTextContent('Statement 4 · Paid');
  expect(lines[0]).toHaveTextContent(
    'Labour £50.00 · Materials £12.00 · Tax withheld £10.00 · To you £52.00',
  );
  expect(lines[0]).toHaveTextContent('Signed off 2026-10-12, paid 2026-10-16');
  const manual = screen.getByRole('heading', { name: 'Week ending 2026-09-25' }).closest('li')!;
  expect(manual).toHaveTextContent('Paid by bank transfer');
  expect(weeks.getAllByRole('heading').map((heading) => heading.textContent)).toEqual([
    'Week ending 2026-10-09',
    'Week ending 2026-10-02',
    'Week ending 2026-09-25',
  ]);
  expect(
    screen.getByText('Handy pays you by bank transfer once a job or home visit is signed off.'),
  ).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent(/Next run|goes with/i);
});

it('says when no week has any pay of his yet', async () => {
  renderApp({
    at: '/statements',
    answers: {
      ...answer('me', meAs('contractor')),
      ...answer('handymanStatements', statements),
      ...NO_WEEKS,
    },
  });
  expect(await screen.findByText('No weekly pay yet')).toBeInTheDocument();
});

it('keeps his monthly and job statements when the weekly read fails', async () => {
  renderApp({
    at: '/statements',
    answers: { ...answer('me', meAs('contractor')), ...answer('handymanStatements', statements) },
  });
  expect(await screen.findByText('Could not load your weekly pay.')).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Statement 3' })).toBeInTheDocument();
});

it('shows the handyman his monthly deduction statement and each job statement, with what is paid and owed', async () => {
  renderApp({
    at: '/statements',
    answers: {
      ...answer('me', meAs('contractor')),
      ...answer('handymanStatements', statements),
      ...NO_WEEKS,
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
  expect(owed).toHaveTextContent('Approved, Handy will pay you by bank transfer');
  expect(screen.getByRole('link', { name: 'Me' })).toHaveAttribute('aria-current', 'page');
});

it('says when no statement has been issued yet', async () => {
  renderApp({
    at: '/statements',
    answers: {
      ...answer('me', meAs('contractor')),
      ...answer('handymanStatements', { monthly: [], jobs: [] }),
      ...NO_WEEKS,
    },
  });
  expect(await screen.findByText('No monthly statement yet')).toBeInTheDocument();
  expect(screen.getByText('No job or visit statements yet')).toBeInTheDocument();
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
      ...NO_WEEKS,
    },
  });
  expect(await screen.findByText('Version 2 · Current')).toBeInTheDocument();
  expect(screen.getByText('Version 1 · Superseded')).toBeInTheDocument();
  expect(screen.getByText(/Gross £72.00/)).toBeInTheDocument();
  expect(screen.getByText(/Gross £62.00/)).toBeInTheDocument();
});

it.each(['failed', 'sending', 'reversed'] as const)(
  'does not call a reconciled run paid when his payout is %s',
  async (status) => {
    renderApp({
      at: '/statements',
      answers: {
        ...answer('me', meAs('contractor')),
        ...answer('handymanStatements', { monthly: [], jobs: [] }),
        ...answer('handymanWeeklyStatements', {
          nextRunOn: weekly.nextRunOn,
          weeks: [
            {
              ...weekly.weeks[1]!,
              paidPence: 0,
              owedPence: status === 'reversed' ? 0 : 5200,
              lines: [line(1, { status, paidOn: null })],
            },
          ],
        }),
      },
    });
    const weeks = await screen.findByRole('list', { name: 'Weeks' });
    expect(weeks).not.toHaveTextContent('Paid by the weekly run');
    expect(weeks).not.toHaveTextContent('Paid by bank transfer');
    expect(weeks).toHaveTextContent(
      status === 'failed'
        ? 'The bank refused a payment'
        : status === 'sending'
          ? 'With the bank'
          : 'Reversed by Handy',
    );
  },
);
