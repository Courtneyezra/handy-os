// @vitest-environment jsdom
/**
 * A customer's verified erasure request, from All jobs: it says what is forgotten and what is kept,
 * asks how they proved it was them and asks again before anything is erased. Only whoever may erase
 * data is offered it.
 */
import type { DeskJobCard, Role } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { job, meAs } from '../test/fixtures';
import { answer, refusal, renderApp } from '../test/harness';

const CUSTOMER = '00000000-0000-4000-8000-000000000800';
const card: DeskJobCard = {
  ...job(1, { title: 'Hang three internal doors', stage: 'quoted' }),
  customerName: 'Taylor Sample',
  customerPartyId: CUSTOMER,
  leadName: null,
};
const jobs = answer('deskJobs', { jobs: [card] });
const as = (role: Role) => ({ ...answer('me', meAs(role)), ...jobs });

describe('erasing a customer’s data', () => {
  it('is offered only to someone who may erase data', async () => {
    const meNoErase = {
      ...meAs('operator'),
      capabilities: meAs('operator').capabilities.filter((c) => c !== 'data.erase'),
    };
    renderApp({ at: '/desk/jobs', answers: { ...answer('me', meNoErase), ...jobs } });
    expect(await screen.findByRole('heading', { name: 'Hang three internal doors' })).toBeVisible();
    expect(screen.queryByRole('button', { name: "Erase Taylor Sample's data" })).not.toBeInTheDocument();
  });

  it('shows what is forgotten and kept, and erases only once the method and the warning are confirmed', async () => {
    const { calls } = renderApp({
      at: '/desk/jobs',
      answers: {
        ...as('owner'),
        ...answer(
          'erasePerson',
          {
            requestId: '00000000-0000-4000-8000-000000000990',
            redacted: { parties: 1, party_identifiers: 2, turns: 4 },
            kept: { invoices: 1, jobs: 1 },
          },
          { partyId: CUSTOMER },
        ),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: "Erase Taylor Sample's data" }));
    const panel = screen.getByRole('region', { name: "Erase Taylor Sample's personal data" });
    expect(within(panel).getByRole('list', { name: 'Forgotten' })).toHaveTextContent(
      'Their name, phone numbers and email addresses',
    );
    expect(within(panel).getByRole('list', { name: 'Kept' })).toHaveTextContent(
      'Invoices, payments and the ledger',
    );
    const erase = within(panel).getByRole('button', { name: 'Erase for good' });
    expect(erase).toBeDisabled();
    await userEvent.selectOptions(within(panel).getByLabelText('How they showed it was them'), 'call_back');
    expect(erase).toBeDisabled();
    await userEvent.click(within(panel).getByLabelText('I understand this cannot be undone'));
    expect(erase).toBeEnabled();
    await userEvent.click(erase);
    expect(await screen.findByText(/^Erased\./)).toHaveTextContent(
      'Erased. 7 records of theirs were removed; 2 financial and job records are kept.',
    );
    expect(calls.filter((call) => call.method === 'POST')).toEqual([
      expect.objectContaining({
        path: `/v1/desk/people/${CUSTOMER}/erasure`,
        body: { verifiedBy: 'call_back' },
      }),
    ]);
  });

  it('says why when the customer still has work in hand, and can be cancelled', async () => {
    renderApp({
      at: '/desk/jobs',
      answers: {
        ...as('admin'),
        [`POST /v1/desk/people/${CUSTOMER}/erasure`]: refusal(409, 'work_in_hand'),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: "Erase Taylor Sample's data" }));
    const panel = screen.getByRole('region', { name: "Erase Taylor Sample's personal data" });
    await userEvent.selectOptions(within(panel).getByLabelText('How they showed it was them'), 'written');
    await userEvent.click(within(panel).getByLabelText('I understand this cannot be undone'));
    await userEvent.click(within(panel).getByRole('button', { name: 'Erase for good' }));
    expect(await within(panel).findByRole('alert')).toHaveTextContent(
      'They have work accepted, booked or in progress.',
    );
    await userEvent.click(within(panel).getByRole('button', { name: 'Cancel' }));
    expect(
      screen.queryByRole('region', { name: "Erase Taylor Sample's personal data" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: "Erase Taylor Sample's data" })).toBeVisible();
  });
});
