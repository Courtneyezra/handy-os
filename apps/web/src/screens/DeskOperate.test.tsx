// @vitest-environment jsdom
// Intent: HAO-1774 part operate-live. Operate draws what needs a person from the live view, the lead
// card open and the rest one line; a complaint chat says Handy is paused and its suggestion hidden;
// Ben's three steps are commands on the commitment, and a decision needs his words.
import type { OperateView } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { meAs } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const BUSINESS = 'b1000000-0000-4000-8000-000000000001';
const JOB = 'c0000000-0000-4000-8000-000000000001';
const CHAT = 'c0000000-0000-4000-8000-000000000002';
const COMPLAINT = 'd0000000-0000-4000-8000-000000000011';
const ESCALATION = 'd0000000-0000-4000-8000-000000000012';

const view: OperateView = {
  business: BUSINESS,
  subjects: [
    { business: BUSINESS, id: JOB, kind: 'job', label: 'Fit a new kitchen tap', facts: {} },
    { business: BUSINESS, id: CHAT, kind: 'chat', label: 'Conversation', facts: {} },
  ],
  items: [
    {
      commitmentId: COMPLAINT,
      kind: 'complaint',
      reason: 'complaint',
      rule: 'H1',
      obligation: {
        subjects: [{ business: BUSINESS, id: JOB }],
        accountableRole: 'operator',
        accountableLabel: 'The desk',
        holder: { kind: 'system', id: 'seat:complaints' },
        dueAt: '2026-12-30T11:00:00.000Z',
        dueLabel: 'Review by Wed 30 Dec, 11:00',
        nextAction: { id: 'resolve_card', label: 'Resolve the card' },
        acknowledgement: { state: 'pending' },
        state: 'open',
      },
      handyPaused: true,
      suggestionHidden: true,
      assignee: 'Nobody has taken it yet',
      nextStep: 'Resolve the card',
      actions: [
        { id: 'accept', label: 'Take it' },
        { id: 'hand_on', label: 'Hand to the founder' },
        { id: 'decide', label: 'Record my decision' },
      ],
    },
    {
      commitmentId: ESCALATION,
      kind: 'escalation',
      reason: 'legal',
      rule: 'H1',
      obligation: {
        subjects: [{ business: BUSINESS, id: CHAT }],
        accountableRole: 'operator',
        accountableLabel: 'The desk',
        holder: { kind: 'agent', id: 'scoping' },
        dueAt: '2026-12-30T12:00:00.000Z',
        dueLabel: 'Review by Wed 30 Dec, 12:00',
        nextAction: { id: 'resolve_card', label: 'Resolve the card' },
        acknowledgement: { state: 'none' },
        state: 'open',
      },
      handyPaused: false,
      suggestionHidden: false,
      assignee: 'Nobody has taken it yet',
      nextStep: 'Resolve the card',
      actions: [
        { id: 'accept', label: 'Take it' },
        { id: 'hand_on', label: 'Hand to the founder' },
        { id: 'decide', label: 'Record my decision' },
      ],
    },
  ],
  onTodaysDesk: 3,
  routineReachedBen: 1,
  closedToday: 2,
};

const open = async (extra = {}) => {
  const app = renderApp({
    at: '/desk/operate',
    answers: { ...answer('me', meAs('operator')), ...answer('deskOperate', view), ...extra },
  });
  await screen.findByRole('article', { name: 'Fit a new kitchen tap' });
  return app;
};

it('draws the first card open, the second as a line, and says what stays on today’s desk', async () => {
  await open();
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
    'What needs a person, and nothing else.',
  );
  const lead = screen.getByRole('article', { name: 'Fit a new kitchen tap' });
  expect(lead).toHaveTextContent('Complaint · 1 of 2');
  expect(lead).toHaveTextContent('Handy’s replies in this chat are paused.');
  expect(lead).toHaveTextContent('suggestion stays hidden until you record a decision');
  expect(lead).toHaveTextContent('rule H1 of the desk rulebook');
  expect(screen.getByRole('article', { name: 'Conversation' })).toHaveTextContent('Needs a person · 2 of 2');
  expect(screen.getByRole('link', { name: /Open today’s desk/ })).toHaveAttribute('href', '/desk');
  const tiles = screen.getAllByRole('listitem').map((li) => li.textContent);
  expect(tiles).toContain('3On today’s desk');
  expect(tiles).toContain('1Routine, not on your list');
});

it('takes a card with one press', async () => {
  const { calls } = await open(
    answer(
      'deskOperateAccept',
      { commitmentId: COMPLAINT, outcome: 'accepted' },
      { commitmentId: COMPLAINT },
    ),
  );
  await userEvent.click(screen.getByRole('button', { name: 'Take it' }));
  expect(calls).toContainEqual(
    expect.objectContaining({ method: 'POST', path: `/v1/desk/operate/${COMPLAINT}/accept`, body: {} }),
  );
});

it('hands a card on to the founder', async () => {
  const { calls } = await open(
    answer(
      'deskOperateHandOn',
      { commitmentId: COMPLAINT, outcome: 'handed_on' },
      { commitmentId: COMPLAINT },
    ),
  );
  await userEvent.click(screen.getByRole('button', { name: 'Hand to the founder' }));
  expect(calls).toContainEqual(
    expect.objectContaining({ path: `/v1/desk/operate/${COMPLAINT}/hand-on`, body: { to: 'founder' } }),
  );
});

it('records a decision only with Ben’s words', async () => {
  const { calls } = await open(
    answer('deskOperateDecide', { commitmentId: COMPLAINT, outcome: 'decided' }, { commitmentId: COMPLAINT }),
  );
  await userEvent.click(screen.getByRole('button', { name: 'Record my decision' }));
  const lead = screen.getByRole('article', { name: 'Fit a new kitchen tap' });
  const save = within(lead).getByRole('button', { name: 'Save decision' });
  expect(save).toBeDisabled();
  await userEvent.type(within(lead).getByRole('textbox'), 'Rang them, visit rebooked.');
  await userEvent.click(save);
  expect(calls).toContainEqual(
    expect.objectContaining({
      path: `/v1/desk/operate/${COMPLAINT}/decide`,
      body: { note: 'Rang them, visit rebooked.' },
    }),
  );
});

it('says so when nothing needs a person', async () => {
  renderApp({
    at: '/desk/operate',
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('deskOperate', { ...view, items: [], subjects: [] }),
    },
  });
  expect(await screen.findByRole('region', { name: 'Nothing needs a person right now' })).toBeVisible();
});

it('draws a prospect who asked for a call with the phone next step, from the same Operate view (HAO-1815)', async () => {
  const call = {
    ...view.items[0]!,
    commitmentId: 'f0000000-0000-4000-8000-0000000000f1',
    kind: 'held' as const,
    reason: 'outreach_call_ready',
    rule: 'U3',
    handyPaused: false,
    suggestionHidden: false,
    nextStep:
      'Ring the prospect from your own phone: taking the call does not dial, and a logged call is not a booking',
  };
  renderApp({
    at: '/desk/operate',
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('deskOperate', { ...view, items: [call] }),
    },
  });
  const card = await screen.findByRole('article', { name: 'Fit a new kitchen tap' });
  expect(card).toHaveTextContent('Call a prospect');
  expect(card).toHaveTextContent('taking the call does not dial');
  expect(card).toHaveTextContent('rule U3 of the desk rulebook');
});
