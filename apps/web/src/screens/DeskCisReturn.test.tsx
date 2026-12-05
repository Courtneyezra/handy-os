// @vitest-environment jsdom
/** The monthly CIS return: pick a tax month, read each subcontractor's line and the totals, download it. */
import type { CisReturnView } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { meAs } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';
import { lastEndedTaxMonth } from './DeskCisReturn';

const september: CisReturnView = {
  taxMonthStartsOn: '2026-09-06',
  taxMonthEndsOn: '2026-10-05',
  dueOn: '2026-10-19',
  employerReference: '000/XX00000',
  rows: [
    {
      partyId: '00000000-0000-4000-8000-000000000901',
      legalName: 'Test Handyman',
      utr: '0000000000',
      verificationReference: 'V0000000000',
      grossPence: 6200,
      materialsPence: 1200,
      deductedPence: 1000,
    },
  ],
  totals: { grossPence: 6200, materialsPence: 1200, deductedPence: 1000 },
  csv: 'subcontractor,utr\nTest Handyman,0000000000\n',
};

const august: CisReturnView = {
  ...september,
  taxMonthStartsOn: '2026-08-06',
  taxMonthEndsOn: '2026-09-05',
  dueOn: '2026-09-19',
  employerReference: null,
  rows: [],
  totals: { grossPence: 0, materialsPence: 0, deductedPence: 0 },
  csv: 'subcontractor,utr\n',
};

describe('the monthly CIS return', () => {
  it('names the last tax month to have ended, from the 6th to the 5th', () => {
    expect(lastEndedTaxMonth(new Date('2026-10-06T10:00:00Z'))).toBe('2026-09');
    expect(lastEndedTaxMonth(new Date('2026-10-05T10:00:00Z'))).toBe('2026-08');
    expect(lastEndedTaxMonth(new Date('2026-01-03T10:00:00Z'))).toBe('2025-11');
  });

  it('shows the last finished tax month, with totals, and offers it as a file', async () => {
    const { calls } = renderApp({
      at: '/desk/cis-return',
      answers: {
        ...answer('me', meAs('operator')),
        ...answer('deskCisReturn', september, { date: '2026-09-06' }),
      },
    });
    expect(await screen.findByRole('heading', { name: 'Tax month 2026-09-06 to 2026-10-05' })).toBeVisible();
    expect(screen.getByText('Due to HMRC by 2026-10-19.')).toBeInTheDocument();
    expect(screen.getByText('Employer reference 000/XX00000')).toBeInTheDocument();
    const table = screen.getByRole('table', { name: 'Subcontractors on the return' });
    const [, line, totals] = within(table).getAllByRole('row');
    expect(line).toHaveTextContent('Test Handyman0000000000V0000000000£62.00£12.00£10.00');
    expect(totals).toHaveTextContent('Totals£62.00£12.00£10.00');
    const download = screen.getByRole('link', { name: 'Download the return (CSV)' });
    expect(download).toHaveAttribute('download', 'cis-return-2026-09-06-to-2026-10-05.csv');
    expect(decodeURIComponent(download.getAttribute('href')!)).toBe(
      'data:text/csv;charset=utf-8,subcontractor,utr\nTest Handyman,0000000000\n',
    );
    expect(calls.map((call) => call.path)).toContain('/v1/desk/cis/returns/2026-09-06');
  });

  it('reads another month when one is picked, and says when nothing was paid or no reference is set', async () => {
    const { calls } = renderApp({
      at: '/desk/cis-return',
      answers: {
        ...answer('me', meAs('operator')),
        ...answer('deskCisReturn', september, { date: '2026-09-06' }),
        ...answer('deskCisReturn', august, { date: '2026-08-06' }),
      },
    });
    await screen.findByRole('heading', { name: 'Tax month 2026-09-06 to 2026-10-05' });
    const month = screen.getByLabelText('Tax month starting the 6th of');
    expect(month).toHaveAttribute('max', '2026-09');
    await userEvent.clear(month);
    await userEvent.type(month, '2026-08');
    expect(await screen.findByRole('heading', { name: 'Tax month 2026-08-06 to 2026-09-05' })).toBeVisible();
    expect(screen.getByText('No payments under the scheme this tax month')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('No employer reference is set');
    expect(calls.map((call) => call.path)).toContain('/v1/desk/cis/returns/2026-08-06');
  });

  it('is not there for a handyman', async () => {
    renderApp({ at: '/desk/cis-return', answers: answer('me', meAs('contractor')) });
    expect(await screen.findByText('There is nothing at this address')).toBeInTheDocument();
  });

  it('is reached from owed money', async () => {
    renderApp({
      at: '/desk/payouts',
      answers: {
        ...answer('me', meAs('operator')),
        ...answer('deskPayouts', { jobs: [], visits: [] }),
        ...answer('deskPayoutRuns', { runs: [], nextRunOn: '2026-10-09', waiting: 0 }),
      },
    });
    expect(await screen.findByRole('link', { name: 'Monthly CIS return' })).toHaveAttribute(
      'href',
      '/desk/cis-return',
    );
  });
});
