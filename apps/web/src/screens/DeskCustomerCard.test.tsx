// @vitest-environment jsdom
/**
 * The words on the desk's Customer card. Intent, the captain's report: "we dont underertant
 * information on display for timeline jobs in the card", and the clearer card he picked for it.
 */
import type { DeskCustomerView, PipelineCard } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { emptyDeskHome, meAs, minutesAgo, uuid } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const CALLER = uuid(600);
const tile: PipelineCard = {
  key: 'call:one',
  place: 'calls',
  jobId: null,
  callerPartyId: CALLER,
  exceptionId: null,
  title: 'New caller',
  district: null,
  holder: null,
  standing: 'missed_call',
  since: minutesAgo(12),
  bookedDay: null,
  slot: null,
  hold: null,
};

const sales: DeskCustomerView = {
  partyId: CALLER,
  name: 'Example Accounts',
  contact: [{ kind: 'phone_e164', value: '+447700900931' }],
  jobs: [],
  money: { owedPence: 0, paidPence: 0 },
  stopContact: null,
  firstContact: null,
  quotes: [],
  invoices: [],
  notCustomer: 'spam',
  total: 412,
  timeline: [
    {
      id: uuid(1),
      type: 'exception.resolved',
      at: minutesAgo(5),
      by: 'system',
      outcome: null,
      jobId: null,
    },
    {
      id: uuid(2),
      type: 'turn.intake_settled',
      at: minutesAgo(10),
      by: 'system',
      outcome: 'read_as_not_a_customer',
      jobId: null,
    },
    { id: uuid(3), type: 'turn.recorded', at: minutesAgo(10), by: 'them', outcome: 'wrote', jobId: null },
    {
      id: uuid(4),
      type: 'turn.recorded',
      at: '2025-03-04T09:30:00.000Z',
      by: 'staff',
      outcome: 'we_wrote',
      jobId: null,
    },
    {
      id: uuid(5),
      type: 'send.refused',
      at: '2025-03-04T09:00:00.000Z',
      by: 'system',
      outcome: null,
      jobId: null,
    },
  ],
};

const open = (view: DeskCustomerView) =>
  renderApp({
    at: '/desk/pipeline',
    answers: {
      ...answer('me', meAs('operator', 'Test Operator')),
      ...answer('deskExceptions', { items: [] }),
      ...answer('deskHome', emptyDeskHome({ pipeline: [tile] })),
      ...answer('settingProposals', { proposals: [] }),
      ...answer('deskCustomer', view, { partyId: CALLER }),
    },
  });

it('says they are not a customer, what became of each message, and what is left off', async () => {
  open(sales);
  await userEvent.click(await screen.findByRole('button', { name: /New caller/ }));
  const card = await screen.findByRole('region', { name: 'Not a customer' });
  expect(
    await within(card).findByText(
      'The desk read their message as spam or a sales pitch. No reply was sent and no job was opened.',
    ),
  ).toBeVisible();
  expect(within(card).getByText('Newest 5 of 412.')).toBeVisible();

  const lines = () =>
    within(card)
      .getAllByRole('listitem')
      .map((item) => [
        item.querySelector('b')!.textContent,
        item.querySelector('small')?.textContent.trim() ?? '',
      ]);
  expect(lines()).toEqual([
    ['No longer needed Ben', 'by the system'],
    ['Read as not a customer: no reply sent', ''],
    ['Wrote to us', ''],
    ['We wrote to them', 'by staff'],
  ]);
  // A moment from another year carries it.
  expect(within(card).getAllByRole('listitem')[3]!.querySelector('time')).toHaveTextContent(
    'Tue 4 Mar 2025, 09:30',
  );

  await userEvent.click(within(card).getByRole('button', { name: 'Everything' }));
  expect(lines()[4]).toEqual(['Send refused', 'by the system']);

  await userEvent.click(within(card).getByRole('tab', { name: /Jobs/ }));
  expect(within(card).getByText('No job was opened: not a customer.')).toBeVisible();
});

it('leaves a tagged sender’s stopped message to the spam tick', async () => {
  open({
    ...sales,
    notCustomer: 'stopped',
    spam: { ticked: true, addresses: ['+447700900931'], since: '2026-10-02T09:15:00Z' },
  });
  await userEvent.click(await screen.findByRole('button', { name: /New caller/ }));
  const card = await screen.findByRole('region', { name: 'Not a customer' });
  expect(await within(card).findByText('Spam since Fri 2 Oct, 10:15')).toBeVisible();
  expect(within(card).queryByText(/No reply was sent and no job was opened/)).toBeNull();
});

// Intent: HAO-1101's approved plan: the customer card shows one tool character, its level and a line for Ben.
it('shows the customer’s character, level and the line for Ben', async () => {
  open({
    ...sales,
    notCustomer: null,
    name: 'Sam Example',
    money: { owedPence: 0, paidPence: 24000 },
    character: {
      character: 'spirit_level',
      level: 'returning',
      line: 'Full courteous sentences, exact details and dates; answer every point.',
      because: 'Writes formally or asks for detail.',
      jobsPaid: 3,
    },
  });
  await userEvent.click(await screen.findByRole('button', { name: /New caller/ }));
  const card = await screen.findByRole('region', { name: 'Customer' });
  const line = await within(card).findByRole('region', { name: 'Customer character' });
  expect(within(line).getByText('Spirit Level')).toBeVisible();
  expect(within(line).getByText(/Returning/)).toBeVisible();
  expect(within(line).getByText(/Full courteous sentences/)).toBeVisible();
  expect(within(line).getByText(/3 jobs paid/)).toBeVisible();
  expect(within(card).getByAltText('Spirit Level, Returning')).toHaveAttribute(
    'src',
    '/characters/spirit_level-calm.webp',
  );
});
