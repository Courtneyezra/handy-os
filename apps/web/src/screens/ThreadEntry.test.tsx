// @vitest-environment jsdom
/**
 * Who wrote each message, and a call as one element (HAO-269 change 6): a name and Customer, Agent or
 * Human on every message; a call's speakers, length and summary, with the full transcript behind a
 * button.
 */
import type { ExceptionItem, ConversationMessage } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { job, meAs, minutesAgo } from '../test/fixtures';
import { answer, DESK_CARD, renderApp } from '../test/harness';

const conversationId = '00000000-0000-4000-8000-0000000000c6';
const complaint: ExceptionItem = {
  id: 'complaint:job-6',
  kind: 'complaint',
  reason: 'customer_complaint',
  job: job(6, { title: 'Fix the kitchen tap' }),
  customerName: 'Priya Testwell',
  since: minutesAgo(20),
  urgency: 90,
  assignee: 'desk',
  refundedPence: 0,
};
const message = (
  id: string,
  kind: ConversationMessage['writer']['kind'],
  name: string,
  body: string,
): ConversationMessage => ({
  id,
  at: minutesAgo(30),
  direction: kind === 'customer' ? 'inbound' : 'outbound',
  body,
  writer: { kind, name },
});
const call = (summary: string | null): ConversationMessage => ({
  ...message('turn-call', 'customer', 'Priya', '[Ben]: When would suit you?\n[Customer]: This week.'),
  call: {
    state: 'ended',
    customer: 'Priya',
    durationSeconds: 247,
    summary,
    lines: [
      { speaker: 'Ben', said: 'When would suit you?' },
      { speaker: 'Priya', said: 'This week.' },
    ],
  },
});

async function conversation(messages: ConversationMessage[]) {
  const thread = {
    conversationId,
    jobId: complaint.job!.jobId,
    control: 'desk' as const,
    held: false,
    by: null,
    since: null,
    partyId: '00000000-0000-4000-8000-0000000000d6',
    stop: null,
  };
  const app = renderApp({
    answers: {
      ...answer('me', meAs('operator', 'Test Operator')),
      ...answer('deskExceptions', { items: [complaint] }),
      ...answer('deskJobThread', thread, { jobId: complaint.job!.jobId }),
      ...answer('deskThread', { ...thread, messages }, { conversationId }),
      ...answer('deskSummariseCall', { queued: true }, { conversationId, turnId: 'turn-call' }),
    },
    at: DESK_CARD,
  });
  const region = await screen.findByRole('region', { name: 'Conversation' });
  const summaryAsked = () =>
    app.calls.filter((made) => made.path.endsWith('/calls/turn-call/summary')).length;
  return { region: within(region), summaryAsked };
}

it('puts each writer’s name and kind on their message', async () => {
  const { region } = await conversation([
    message('turn-1', 'customer', 'Priya', 'My tap is dripping.'),
    message('turn-2', 'agent', 'Handy', 'Is it the spout?'),
    message('turn-3', 'human', 'Ben', 'I will ring you now.'),
  ]);
  for (const [body, who] of [
    ['My tap is dripping.', 'Priya Customer'],
    ['Is it the spout?', 'Handy Agent'],
    ['I will ring you now.', 'Ben Human'],
  ]) {
    const bubble = (await region.findByText(body!, { exact: false })).closest('.hs-msg');
    expect(bubble).toHaveTextContent(`${who}${body}`);
  }
});

// A message that never went read like any other.
it('says on a message that it has not gone, or may not have', async () => {
  const { region } = await conversation([
    message('turn-1', 'human', 'Ben', 'I have your key.'),
    { ...message('turn-2', 'agent', 'Handy', 'Is it the spout?'), undelivered: 'sending' },
    { ...message('turn-3', 'human', 'Ben', 'See you at nine.'), undelivered: 'unconfirmed' },
    { ...message('turn-4', 'agent', 'Handy', 'Thanks. Any photos?'), undelivered: 'part' },
    { ...message('turn-5', 'human', 'Ben', 'The tap is fitted.'), undelivered: 'failed' },
  ]);
  const said = async (body: string) =>
    (await region.findByText(body, { exact: false })).closest('.hs-msg')!.textContent!.split(body)[1];
  const when = await said('I have your key.');
  expect(when).not.toMatch(/deliver|confirm|send/i);
  expect(await said('Is it the spout?')).toBe(`Sending${when}`);
  expect(await said('See you at nine.')).toBe(`Not confirmed: it may not have arrived${when}`);
  expect(await said('Thanks. Any photos?')).toBe(`Only part of this was delivered${when}`);
  expect(await said('The tap is fitted.')).toBe(`Not delivered${when}`);
});

it('shows a call short, and its transcript named line by line when asked', async () => {
  const { region, summaryAsked } = await conversation([call('A visit this week was discussed.')]);
  const element = within(await region.findByRole('region', { name: 'Call: Ben and Priya' }));
  expect(element.getByText('4 min')).toBeVisible();
  expect(element.getByText('A visit this week was discussed.')).toBeVisible();
  expect(element.queryByText('When would suit you?')).toBeNull();
  await userEvent.click(element.getByRole('button', { name: 'Read the full call' }));
  expect(element.getByText('When would suit you?').previousElementSibling).toHaveTextContent('Ben');
  expect(element.getByText('This week.').previousElementSibling).toHaveTextContent('Priya');
  await userEvent.click(element.getByRole('button', { name: 'Hide the full call' }));
  expect(element.queryByText('When would suit you?')).toBeNull();
  expect(summaryAsked()).toBe(0);
});

it('leaves a call with no summary readable, and asks for one only when it is opened', async () => {
  const { region, summaryAsked } = await conversation([call(null)]);
  const element = within(await region.findByRole('region', { name: 'Call: Ben and Priya' }));
  expect(element.getByText('4 min')).toBeVisible();
  expect(summaryAsked()).toBe(0);
  await userEvent.click(element.getByRole('button', { name: 'Read the full call' }));
  expect(element.getByText('When would suit you?')).toBeVisible();
  expect(summaryAsked()).toBe(1);
});
