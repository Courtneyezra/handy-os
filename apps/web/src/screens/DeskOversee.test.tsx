// @vitest-environment jsdom
// Intent: HAO-1774 part oversee-live. Oversee draws every commitment of the live record under four
// filters (All, Needs a person, Waiting on others, Closed), in the Headline band look, and each card
// says who holds it, when it is due, what is next and what closes it.
import type { ScreenView } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { meAs } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const BUSINESS = 'b1000000-0000-4000-8000-000000000001';
const sub = (id: string, kind: 'job' | 'chat', label: string) => ({
  business: BUSINESS,
  id,
  kind,
  label,
  facts: {},
});
const JOB = 'c0000000-0000-4000-8000-000000000001';
const CHAT = 'c0000000-0000-4000-8000-000000000002';
const CARD = 'd0000000-0000-4000-8000-000000000003';

const view: ScreenView = {
  surface: 'desk',
  role: 'operator',
  business: BUSINESS,
  subjects: [sub(JOB, 'job', 'Fit a new kitchen tap'), sub(CHAT, 'chat', 'Conversation')],
  obligations: [
    {
      subjects: [{ business: BUSINESS, id: CHAT }],
      accountableRole: 'operator',
      accountableLabel: 'The desk',
      holder: { kind: 'system', id: 'seat:calls' },
      dueAt: '2026-12-30T12:00:00.000Z',
      dueLabel: 'Review by Wed 30 Dec, 12:00',
      nextAction: { id: 'call_back', label: 'Call the customer back' },
      acknowledgement: { state: 'pending' },
      state: 'open',
    },
    {
      subjects: [{ business: BUSINESS, id: JOB }],
      accountableRole: 'operator',
      accountableLabel: 'The desk',
      holder: { kind: 'agent', id: 'quote' },
      dueAt: '2026-12-31T10:00:00.000Z',
      dueLabel: 'Promised for Thu 31 Dec, 10:00',
      nextAction: { id: 'review_quote', label: 'Review the quote' },
      acknowledgement: { state: 'none' },
      state: 'open',
    },
    {
      subjects: [{ business: BUSINESS, id: JOB }],
      accountableRole: 'owner',
      accountableLabel: 'The founder',
      holder: { kind: 'party', id: 'a0000000-0000-4000-8000-000000000004' },
      dueAt: '2026-12-29T10:00:00.000Z',
      dueLabel: 'Review by Tue 29 Dec, 10:00',
      nextAction: { id: 'decide_refund', label: 'Decide the refund' },
      closingEvidence: `card:${CARD}:resolved:cleared`,
      acknowledgement: { state: 'acknowledged', at: '2026-12-29T09:00:00.000Z' },
      state: 'closed',
    },
  ],
};

const open = async () => {
  renderApp({
    at: '/desk/oversee',
    answers: { ...answer('me', meAs('operator')), ...answer('deskOversee', view) },
  });
  return screen.findByRole('list', { name: 'Commitments' });
};

it('lists every commitment with its holder, due time, next step and closing proof', async () => {
  const list = await open();
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
    'Everything Handy has promised, and who has it.',
  );
  const cards = within(list).getAllByRole('listitem');
  expect(cards).toHaveLength(3);
  const call = cards.find((c) => c.textContent?.includes('Call the customer back'))!;
  expect(call).toHaveTextContent('The calls seat');
  expect(call).toHaveTextContent('Review by Wed 30 Dec, 12:00');
  expect(call).toHaveTextContent('The call is recorded on the card');
  const quote = cards.find((c) => c.textContent?.includes('Review the quote'))!;
  expect(quote).toHaveTextContent('Handy · quote');
  expect(quote).toHaveTextContent('Promised for Thu 31 Dec, 10:00');
  const closed = cards.find((c) => c.textContent?.includes('Decide the refund'))!;
  expect(closed).toHaveTextContent('The card was resolved: cleared');
});

it('filters into Needs a person, Waiting on others and Closed, and counts each', async () => {
  const list = await open();
  const bar = screen.getByRole('group', { name: 'Filter commitments' });
  const pick = (name: RegExp) => within(bar).getByRole('button', { name });
  expect(pick(/^All 3$/)).toHaveAttribute('aria-pressed', 'true');
  await userEvent.click(pick(/^Needs a person 1$/));
  expect(within(list).getAllByRole('listitem')).toHaveLength(1);
  expect(list).toHaveTextContent('Call the customer back');
  await userEvent.click(pick(/^Waiting on others 1$/));
  expect(list).toHaveTextContent('Review the quote');
  expect(list).not.toHaveTextContent('Call the customer back');
  await userEvent.click(pick(/^Closed 1$/));
  expect(list).toHaveTextContent('Decide the refund');
  expect(pick(/^Closed 1$/)).toHaveAttribute('aria-pressed', 'true');
});
