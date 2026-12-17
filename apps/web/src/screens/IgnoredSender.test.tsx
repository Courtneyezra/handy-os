// @vitest-environment jsdom
/**
 * Intent: the spam choice the captain picked for Ben's card on 10 Dec 2026, "it closes the card and
 * ignores the number, with an undo", and his answer of the same day on tagging, a tick he can untick
 * on the customer's card (HAO-937 piece 2). What Ben presses on each screen and what the page then
 * asks of the API; what the API does with it is tools/v1/spam-sender.test.ts.
 */
import type { ExceptionItem, PipelineCard } from '@handy-os/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { pathOf } from '../api/client';
import { emptyDeskHome, meAs, minutesAgo, uuid } from '../test/fixtures';
import { answer, atFor, renderApp } from '../test/harness';

const partyId = uuid(902);
const item: ExceptionItem = {
  id: 'held:communication:customer_waiting:00000000-0000-4000-8000-000000000910',
  kind: 'held',
  reason: 'communication_customer_waiting',
  job: null,
  customerName: 'Test Sender',
  since: minutesAgo(45),
  urgency: 50,
  assignee: 'desk',
  recovery: {
    sourceId: uuid(910),
    turnId: uuid(910),
    failureKind: 'customer_waiting',
    failureCode: 'router_unattached',
    nextAction: 'inspect_and_answer',
    senderToIgnore: '+447700900801',
    conversationId: uuid(901),
    customerPartyId: partyId,
    request: 'We offer a free accounts review',
    originalMessage: 'We offer a free accounts review',
    outgoingMessage: null,
    outgoingStatus: null,
    reason: 'No reply was sent.',
    evidence: [],
    control: 'desk',
    contactStopped: false,
    notification: 'not_recorded',
    acknowledgement: 'not_recorded',
  },
};

it('offers the spam choice beside closing the card, and presses it with no note', async () => {
  const answers = {
    ...answer('me', meAs('operator', 'Test Operator')),
    ...answer('deskExceptions', { items: [item] }),
    ...answer('closeAsSpam', { id: item.id, outcome: 'resolved' }, { exceptionId: item.id }),
  };
  const { calls } = renderApp({ answers, at: atFor(answers) });
  await userEvent.click(await screen.findByRole('button', { name: 'Spam: close and ignore this number' }));
  await waitFor(() =>
    expect(calls).toContainEqual(
      expect.objectContaining({
        path: pathOf('closeAsSpam', { exceptionId: item.id }),
        method: 'POST',
        body: {},
      }),
    ),
  );
});

it('shows a tagged sender ticked on their card, and unticking asks for them to be answered', async () => {
  const tile: PipelineCard = {
    key: 'call:one',
    place: 'calls',
    jobId: null,
    callerPartyId: partyId,
    exceptionId: null,
    title: 'Test Sender',
    district: null,
    holder: null,
    standing: 'missed_call',
    since: minutesAgo(12),
    bookedDay: null,
    slot: null,
    hold: null,
  };
  const { calls } = renderApp({
    at: '/desk/pipeline',
    answers: {
      ...answer('me', meAs('operator', 'Test Operator')),
      ...answer('deskExceptions', { items: [] }),
      ...answer('deskHome', emptyDeskHome({ pipeline: [tile] })),
      ...answer(
        'deskCustomer',
        {
          partyId,
          name: 'Test Sender',
          contact: [{ kind: 'whatsapp', value: '+447700900801' }],
          spam: { ticked: true, addresses: ['+447700900801'], since: '2026-10-02T09:15:00Z' },
          money: { owedPence: 0, paidPence: 0 },
          stopContact: null,
          firstContact: null,
          quotes: [],
          invoices: [],
          notCustomer: 'spam',
          jobs: [],
          timeline: [],
          total: 0,
        },
        { partyId },
      ),
      ...answer('stopIgnoringSender', { outcome: 'done' }, { partyId }),
    },
  });
  await userEvent.click(await screen.findByRole('button', { name: /Test Sender/ }));
  const card = await screen.findByRole('region', { name: 'Not a customer' });
  expect(await within(card).findByText('Spam since Fri 2 Oct, 10:15')).toBeVisible();
  const tick = within(card).getByRole('checkbox', { name: 'Spam' });
  expect(tick).toBeChecked();
  await userEvent.click(tick);
  await waitFor(() =>
    expect(calls).toContainEqual(
      expect.objectContaining({
        path: pathOf('stopIgnoringSender', { partyId }),
        method: 'POST',
        body: {},
      }),
    ),
  );
});
