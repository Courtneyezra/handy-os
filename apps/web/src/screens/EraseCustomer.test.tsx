// @vitest-environment jsdom
/**
 * A customer's verified erasure request, on the customer's card (ruling 290): it says what is
 * forgotten and what is kept, asks how they proved it was them and asks again before anything is
 * erased. Only whoever may erase data is offered it.
 */
import type { DeskCustomerView, MeView, PipelineCard, Role } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { emptyDeskHome, meAs, minutesAgo, uuid } from '../test/fixtures';
import { answer, refusal, renderApp, type Answers } from '../test/harness';

const CUSTOMER = uuid(800);
const tile: PipelineCard = {
  key: 'call:one',
  place: 'calls',
  jobId: null,
  callerPartyId: CUSTOMER,
  exceptionId: null,
  title: 'Taylor Sample',
  district: null,
  holder: null,
  standing: 'missed_call',
  since: minutesAgo(12),
  bookedDay: null,
  slot: null,
  hold: null,
};
const customer: DeskCustomerView = {
  partyId: CUSTOMER,
  name: 'Taylor Sample',
  contact: [{ kind: 'phone_e164', value: '+447700900931' }],
  jobs: [],
  money: { owedPence: 0, paidPence: 0 },
  stopContact: null,
  firstContact: null,
  quotes: [],
  invoices: [],
  notCustomer: null,
  total: 0,
  timeline: [],
};
/** The customer's card, opened from their tile on the Pipeline. */
const cardFor = async (me: MeView, more: Answers = {}) => {
  const view = renderApp({
    at: '/desk/pipeline',
    answers: {
      ...answer('me', me),
      ...answer('deskExceptions', { items: [] }),
      ...answer('deskHome', emptyDeskHome({ pipeline: [tile] })),
      ...answer('settingProposals', { proposals: [] }),
      ...answer('deskCustomer', customer, { partyId: CUSTOMER }),
      ...more,
    },
  });
  await userEvent.click(await screen.findByRole('button', { name: /Taylor Sample/ }));
  const card = await screen.findByRole('region', { name: 'Customer' });
  await within(card).findByText('+447700900931');
  return { ...view, card };
};
const as = (role: Role) => meAs(role);

describe('erasing a customer’s data', () => {
  it('is offered only to someone who may erase data', async () => {
    const meNoErase = {
      ...meAs('operator'),
      capabilities: meAs('operator').capabilities.filter((c) => c !== 'data.erase'),
    };
    const { card, unmount } = await cardFor(meNoErase);
    expect(within(card).queryByRole('button', { name: "Erase Taylor Sample's data" })).toBeNull();
    unmount();
    const withIt = await cardFor(meAs('operator'));
    expect(within(withIt.card).getByRole('button', { name: "Erase Taylor Sample's data" })).toBeVisible();
  });

  it('shows what is forgotten and kept, and erases only once the method and the warning are confirmed', async () => {
    const { calls } = await cardFor(
      as('owner'),
      answer(
        'erasePerson',
        {
          requestId: '00000000-0000-4000-8000-000000000990',
          redacted: { parties: 1, party_identifiers: 2, turns: 4 },
          kept: { invoices: 1, jobs: 1 },
        },
        { partyId: CUSTOMER },
      ),
    );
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
    await cardFor(as('admin'), {
      [`POST /v1/desk/people/${CUSTOMER}/erasure`]: refusal(409, 'work_in_hand'),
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
