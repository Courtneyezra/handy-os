// @vitest-environment jsdom
/** The founder's figures for the accountant: a quarter's VAT return and a bookkeeping export, as files, unfiled. */
import type { BookkeepingExportView, VatReturnView } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { meAs } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';
import { lastEndedQuarterStart } from './FounderAccounts';

const adviserNote =
  'These figures come from the ledger and are not filed with HMRC. An adviser checks them before anything is filed.';

const quarter: VatReturnView = {
  scheme: 'standard',
  flatRateBps: null,
  periodStart: '2026-04-01',
  periodEnd: '2026-06-30',
  boxes: {
    vatDueOnSalesPence: 1_200,
    vatReclaimedPence: 1_000,
    netVatPence: 200,
    salesPence: 6_000,
    purchasesPence: 5_000,
  },
  adviserNote,
  csv: 'Period start,Period end\r\n',
};

const book: BookkeepingExportView = {
  periodStart: '2026-04-01',
  periodEnd: '2026-06-30',
  rowCount: 3,
  adviserNote,
  csv: 'Date,Type\r\n',
};

describe('the founder’s figures for the accountant', () => {
  it('names the first day of the last calendar quarter to have ended', () => {
    expect(lastEndedQuarterStart(new Date('2026-10-06T10:00:00Z'))).toBe('2026-07-01');
    expect(lastEndedQuarterStart(new Date('2026-01-03T10:00:00Z'))).toBe('2025-10-01');
    expect(lastEndedQuarterStart(new Date('2026-06-30T10:00:00Z'))).toBe('2026-01-01');
  });

  it('shows the boxes with the adviser note, and offers the VAT return as a file', async () => {
    renderApp({
      at: '/founder/settings',
      answers: {
        ...answer('me', meAs('owner')),
        ...answer('founderSettings', { groups: [] }),
        ...answer('founderVatReturn', quarter, { quarterStart: '2026-04-01' }),
      },
    });
    const section = await screen.findByRole('region', { name: 'For the accountant' });
    const input = within(section).getByLabelText('VAT quarter starting');
    await userEvent.clear(input);
    await userEvent.type(input, '2026-04-01');
    await userEvent.click(within(section).getByRole('button', { name: 'Show the VAT return' }));
    const table = await screen.findByRole('table', { name: 'VAT return boxes' });
    expect(within(table).getByRole('row', { name: /Box 5 Net VAT to pay/ })).toHaveTextContent('£2.00');
    expect(screen.getByRole('note')).toHaveTextContent(adviserNote);
    const link = screen.getByRole('link', { name: 'Download the VAT return (CSV)' });
    expect(link).toHaveAttribute('download', 'vat-return-2026-04-01-to-2026-06-30.csv');
  });

  it('refuses a quarter that does not start on the first of a month', async () => {
    renderApp({
      at: '/founder/settings',
      answers: { ...answer('me', meAs('owner')), ...answer('founderSettings', { groups: [] }) },
    });
    const input = await screen.findByLabelText('VAT quarter starting');
    await userEvent.clear(input);
    await userEvent.type(input, '2026-04-15');
    expect(screen.getByRole('button', { name: 'Show the VAT return' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('first of a month');
  });

  it('offers the bookkeeping export for a chosen period as a file', async () => {
    renderApp({
      at: '/founder/settings',
      answers: {
        ...answer('me', meAs('owner')),
        ...answer('founderSettings', { groups: [] }),
        ...answer('founderBookkeepingExport', book, { from: '2026-04-01', to: '2026-06-30' }),
      },
    });
    const from = await screen.findByLabelText('Bookkeeping export from');
    await userEvent.clear(from);
    await userEvent.type(from, '2026-04-01');
    const to = screen.getByLabelText('to');
    await userEvent.clear(to);
    await userEvent.type(to, '2026-06-30');
    await userEvent.click(screen.getByRole('button', { name: 'Show the bookkeeping export' }));
    expect(await screen.findByText('3 rows from 2026-04-01 to 2026-06-30.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download the bookkeeping export (CSV)' })).toHaveAttribute(
      'download',
      'bookkeeping-2026-04-01-to-2026-06-30.csv',
    );
  });
});
