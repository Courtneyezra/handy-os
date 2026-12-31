// @vitest-environment jsdom
// Intent: HAO-1774 part oversee-live. Oversee draws every commitment of the live record under four
// filters (All, Needs a person, Waiting on others, Closed), in the Headline band look, and each card
// says who holds it, when it is due, what is next and what closes it.
import type { LoopRunner, OverseeLoop, OverseeLoopStage, ScreenView } from '@handy-os/contracts';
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

const JOB_WORK = {
  id: JOB,
  kind: 'job' as const,
  title: 'Fit a new kitchen tap',
  person: 'Priya Test',
  place: 'NG1',
  skill: 'quoted' as const,
  state: 'waiting' as const,
  lastUpdate: '2026-12-30T10:00:00.000Z',
  nextStep: 'Review the quote',
  dueLabel: 'Promised for Thu 31 Dec, 10:00',
  closes: 'The card is resolved',
  doneBy: 'Handy sent a message, Wed 30 Dec, 09:00',
  nextHolder: 'Handy · quote',
  steps: [],
  lead: {
    overview: ['2 messages: 1 from the customer, 1 from Handy.', 'Asked: “Can you fit a tap?”'],
    stage: 'quoted' as const,
  },
  receipt: { label: 'Accepted by the whatsapp provider; delivery not confirmed', delivered: false },
};
const OTHER_WORK = {
  ...JOB_WORK,
  id: CHAT,
  kind: 'chat' as const,
  title: 'Conversation',
  person: 'Sam Test',
  place: 'NG7',
  skill: 'scoping' as const,
  state: 'needs_person' as const,
  nextStep: 'Call the customer back',
  lead: null,
  receipt: null,
};
const work = {
  business: BUSINESS,
  activeSkills: ['scoping' as const, 'quoted' as const],
  needsPerson: 1,
  items: [JOB_WORK, OTHER_WORK],
};

const stage = (
  id: OverseeLoopStage['id'],
  label: string,
  runner: LoopRunner,
  because: string,
  extra: Partial<OverseeLoopStage> = {},
): OverseeLoopStage => ({
  id,
  label,
  runner,
  because,
  weekCount: 0,
  weekJobs: [],
  openCards: 0,
  cardJobs: [],
  lastJob: null,
  ...extra,
});
const loop: OverseeLoop = {
  business: BUSINESS,
  stages: [
    stage(
      'outreach',
      'Outreach',
      { kind: 'off', skill: 'outreach_prep' },
      'Switched off: outreach.enabled is off.',
    ),
    stage('enquiry', 'Enquiry', { kind: 'skill', skill: 'scoping' }, 'The scoping skill runs it.', {
      weekCount: 2,
      weekJobs: [{ jobId: JOB, title: 'Fit a new kitchen tap' }],
      lastJob: { jobId: JOB, title: 'Fit a new kitchen tap', at: '2026-12-30T09:00:00.000Z' },
    }),
    stage('quote', 'Quote', { kind: 'seat', seat: 'calls' }, 'A person sends each quote.', {
      openCards: 1,
      cardJobs: [{ jobId: JOB, title: 'Fit a new kitchen tap' }],
    }),
    stage('booking', 'Booking', { kind: 'rules' }, 'The booking skill is not built; the rules run it.'),
    stage('job', 'Job', { kind: 'skill', skill: 'job_day' }, 'The job_day skill runs it.'),
    stage('payment', 'Payment', { kind: 'rules' }, 'The money skill is not built; the rules run it.'),
    stage('review', 'Review', { kind: 'off', skill: 'aftercare' }, 'Switched off: no review link is set.'),
    stage('repeat', 'Repeat', { kind: 'off', skill: 'growth' }, 'Switched off: growth.drafting is off.'),
  ],
  reachPerson: { count: 11, of: 16, kinds: ['unassigned'] },
  untouched: { from: '2026-12-21', to: '2026-12-27', numerator: 1, denominator: 4, rate: 0.25 },
};

const open = async () => {
  sessionStorage.clear();
  renderApp({
    at: '/desk/oversee',
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('deskOversee', view),
      ...answer('deskOverseeWork', work),
      ...answer('deskOverseeLoop', loop),
    },
  });
  await userEvent.click(await screen.findByRole('button', { name: 'Commitments' }));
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

it('lists the work by skill with counts, searches and filters, and keeps the chosen record on return', async () => {
  sessionStorage.clear();
  const mount = () =>
    renderApp({
      at: '/desk/oversee',
      answers: {
        ...answer('me', meAs('operator')),
        ...answer('deskOversee', view),
        ...answer('deskOverseeWork', work),
        ...answer('deskOverseeLoop', loop),
      },
    });
  const first = mount();
  const list = await screen.findByRole('list', { name: 'Work' });
  expect(screen.getByLabelText('Skills and workload')).toHaveTextContent(
    '2 active skills · 1 job needs a person',
  );
  expect(within(list).getAllByRole('listitem')).toHaveLength(2);

  await userEvent.type(screen.getByRole('searchbox', { name: 'Search by job, name or place' }), 'ng7');
  expect(within(list).getAllByRole('listitem')).toHaveLength(1);
  await userEvent.clear(screen.getByRole('searchbox', { name: 'Search by job, name or place' }));
  await userEvent.selectOptions(screen.getByLabelText('Filter by skill'), 'quoted');
  expect(within(list).getAllByRole('listitem')).toHaveLength(1);

  await userEvent.click(within(list).getByRole('button', { name: /Fit a new kitchen tap/ }));
  const record = screen.getByRole('region', { name: 'Work record' });
  expect(within(record).getByRole('link', { name: 'Fit a new kitchen tap' })).toHaveAttribute(
    'href',
    `/jobs/${JOB}`,
  );
  expect(within(record).getByRole('list', { name: 'Conversation overview' })).toHaveTextContent(
    'Asked: “Can you fit a tap?”',
  );
  expect(
    within(record).getByRole('list', { name: 'Stage overview' }).querySelector('[aria-current]'),
  ).toHaveTextContent('Quoted');
  expect(record).toHaveTextContent('Accepted by the whatsapp provider; delivery not confirmed');

  first.unmount();
  mount();
  const again = await screen.findByRole('region', { name: 'Work record' });
  expect(again).toHaveTextContent('Fit a new kitchen tap');
  expect(screen.getByLabelText('Filter by skill')).toHaveValue('quoted');
});

it('draws the loop in eight stages, opens the jobs behind a count and sends a job to its work record', async () => {
  sessionStorage.clear();
  renderApp({
    at: '/desk/oversee',
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('deskOversee', view),
      ...answer('deskOverseeWork', work),
      ...answer('deskOverseeLoop', loop),
    },
  });
  await userEvent.click(await screen.findByRole('button', { name: 'Loop' }));
  expect(screen.getByLabelText('Loop summary')).toHaveTextContent(
    '11 of 16 card kinds still reach a person · 25% of paid jobs nobody touched (1 of 4, 2026-12-21 to 2026-12-27)',
  );
  const stages = within(screen.getByRole('list', { name: 'Growth loop' })).getAllByRole('listitem');
  expect(stages.map((s) => s.getAttribute('aria-label'))).toEqual([
    'Outreach',
    'Enquiry',
    'Quote',
    'Booking',
    'Job',
    'Payment',
    'Review',
    'Repeat',
  ]);
  expect(stages[0]).toHaveTextContent('Switched off');
  expect(stages[3]).toHaveTextContent('The rules');
  expect(stages[2]).toHaveTextContent('The calls seat');
  expect(stages[1]).toHaveTextContent('The Scoping skill'.replace('The ', ''));

  await userEvent.click(within(stages[1]!).getByRole('button', { name: '2 this week' }));
  await userEvent.click(
    within(within(stages[1]!).getByRole('list', { name: 'Enquiry jobs' })).getByRole('button'),
  );
  const record = await screen.findByRole('region', { name: 'Work record' });
  expect(record).toHaveTextContent('Fit a new kitchen tap');
  expect(within(record).getByRole('link', { name: 'Fit a new kitchen tap' })).toHaveAttribute(
    'href',
    `/jobs/${JOB}`,
  );
});
