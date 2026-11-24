// @vitest-environment jsdom
/** Ben's Messages inbox at `/desk/messages`: the list, who waits on us, and the thread beside it. */
import type { DeskMessagesRow, DeskMessagesView } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { meAs, minutesAgo, NOW, uuid } from '../test/fixtures';
import { answer, refusal, renderApp } from '../test/harness';

const ME = answer('me', meAs('operator', 'Test Operator'));
const WAITING = uuid(901);
const ANSWERED = uuid(902);
const ENQUIRY = uuid(903);
const JOB = uuid(911);

const row = (over: Partial<DeskMessagesRow> & Pick<DeskMessagesRow, 'conversationId'>): DeskMessagesRow => ({
  jobId: JOB,
  customerName: 'Test Customer',
  title: 'Leaking kitchen tap',
  stage: 'quoted',
  holder: 'desk',
  holderName: null,
  last: { at: minutesAgo(5), from: 'customer', fromName: null, channel: 'whatsapp', body: 'Hello' },
  waitingSince: null,
  ...over,
});

const inbox = (rows: DeskMessagesRow[]): DeskMessagesView => ({ at: NOW.toISOString(), rows });

const ROWS = [
  row({
    conversationId: ENQUIRY,
    jobId: null,
    customerName: 'Robin Example',
    title: null,
    stage: null,
    last: {
      at: minutesAgo(6),
      from: 'customer',
      fromName: null,
      channel: 'sms',
      body: 'Do you fit loft hatches?',
    },
    waitingSince: minutesAgo(6),
  }),
  row({
    conversationId: ANSWERED,
    customerName: 'Sam Sample',
    title: 'Fence panel',
    stage: 'scheduled',
    holder: 'handyman',
    holderName: 'Test Handyman 1',
    last: {
      at: minutesAgo(20),
      from: 'handyman',
      fromName: 'Test Handyman 1',
      channel: 'whatsapp',
      body: 'On my way, about 20 minutes',
    },
  }),
  row({
    conversationId: WAITING,
    customerName: 'Pat Placeholder',
    last: {
      at: minutesAgo(42),
      from: 'customer',
      fromName: null,
      channel: 'whatsapp',
      body: 'Could he come Thursday instead?',
    },
    waitingSince: minutesAgo(45),
  }),
];

const THREAD = answer(
  'deskThread',
  {
    conversationId: WAITING,
    jobId: JOB,
    control: 'desk',
    held: false,
    by: null,
    since: null,
    partyId: uuid(921),
    stop: null,
    messages: [
      {
        id: uuid(931),
        at: minutesAgo(70),
        direction: 'outbound',
        body: 'Your quote is ready.',
        from: 'ai',
        fromName: null,
        channel: 'whatsapp',
      },
      {
        id: uuid(932),
        at: minutesAgo(50),
        direction: 'outbound',
        body: 'We tried to ring you.',
        from: 'staff',
        fromName: 'Test Operator',
        channel: 'sms',
      },
      { id: uuid(933), at: minutesAgo(45), direction: 'inbound', body: 'Could he come Thursday instead?' },
    ],
  },
  { conversationId: WAITING },
);

describe('the Messages inbox', () => {
  it('lists every current conversation with the job, the last message, who sent it and who waits', async () => {
    renderApp({ at: '/desk/messages', answers: { ...ME, ...answer('deskMessages', inbox(ROWS)) } });
    expect(await screen.findByRole('heading', { level: 1, name: 'Messages' })).toBeVisible();
    const list = screen.getByRole('region', { name: 'Conversations' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((item) => within(item).getByRole('link').getAttribute('href'))).toEqual(
      [ENQUIRY, ANSWERED, WAITING].map((id) => `/desk/messages/${id}`),
    );
    // A new enquiry, waiting.
    expect(within(rows[0]!).getByText('Robin Example')).toBeVisible();
    expect(within(rows[0]!).getByText('New enquiry · SMS')).toBeVisible();
    expect(within(rows[0]!).getByText('Robin: Do you fit loft hatches?')).toBeVisible();
    expect(within(rows[0]!).getByText('Waiting 6 min')).toBeVisible();
    expect(within(rows[0]!).getByText('6 min ago')).toBeVisible();
    // A booked job the handyman is answering: nobody waits.
    expect(within(rows[1]!).getByText('Fence panel · Booked · With Test · WhatsApp')).toBeVisible();
    expect(within(rows[1]!).getByText('Test: On my way, about 20 minutes')).toBeVisible();
    expect(within(rows[1]!).queryByText(/^Waiting/)).toBeNull();
    expect(within(rows[2]!).getByText('Leaking kitchen tap · Quoted · WhatsApp')).toBeVisible();
    // The bar counts who waits on us.
    expect(screen.getByRole('link', { name: 'Messages, 2 waiting on us' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByText('Pick a conversation to read it here.')).toBeInTheDocument();
  });

  it('shows only who is waiting on us, longest wait first', async () => {
    renderApp({ at: '/desk/messages', answers: { ...ME, ...answer('deskMessages', inbox(ROWS)) } });
    await userEvent.click(await screen.findByRole('button', { name: 'Waiting on us 2' }));
    const list = screen.getByRole('region', { name: 'Conversations' });
    expect(
      within(list)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href')),
    ).toEqual([WAITING, ENQUIRY].map((id) => `/desk/messages/${id}`));
    await userEvent.click(screen.getByRole('button', { name: 'All 3' }));
    expect(within(list).getAllByRole('link')).toHaveLength(3);
  });

  it('opens a thread beside the list, each message with who sent it, and the take over under it', async () => {
    renderApp({
      at: '/desk/messages',
      answers: { ...ME, ...answer('deskMessages', inbox(ROWS)), ...THREAD },
    });
    await userEvent.click(await screen.findByRole('link', { name: /Pat Placeholder/ }));
    const pane = screen.getByRole('region', { name: 'Conversation' });
    expect(await within(pane).findByRole('heading', { level: 2, name: 'Pat Placeholder' })).toBeVisible();
    const log = await within(pane).findByRole('log', { name: 'Messages with Pat Placeholder' });
    expect(within(log).getByText('Your quote is ready.')).toBeVisible();
    expect(within(log).getByText(/^Handy AI · /)).toBeVisible();
    expect(within(log).getByText(/^Test · .* · SMS$/)).toBeVisible();
    expect(within(log).getByText(/^Pat · /)).toBeVisible();
    expect(within(pane).getByRole('link', { name: 'Open the job' })).toHaveAttribute('href', `/jobs/${JOB}`);
    expect(await within(pane).findByRole('button', { name: 'Take over' })).toBeVisible();
    // The list stays, with the open row marked.
    expect(screen.getByRole('link', { name: /Pat Placeholder/ })).toHaveAttribute('aria-current', 'true');
    expect(within(pane).getByRole('link', { name: 'All messages' })).toHaveAttribute(
      'href',
      '/desk/messages',
    );
  });

  it('says so when there is nothing current, and when nobody waits', async () => {
    renderApp({ at: '/desk/messages', answers: { ...ME, ...answer('deskMessages', inbox([])) } });
    expect(await screen.findByText('No current conversations')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Messages' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Waiting on us 0' }));
    expect(screen.getByText('Nobody is waiting on us')).toBeVisible();
  });

  it('is not offered to a handyman, and says so when the list cannot be read', async () => {
    const { unmount } = renderApp({ at: '/desk/messages', answers: answer('me', meAs('contractor')) });
    expect(await screen.findByText('There is nothing at this address')).toBeVisible();
    unmount();
    renderApp({ at: '/desk/messages', answers: { ...ME, '/v1/desk/messages': refusal(500, 'fault') } });
    expect(await screen.findByText('Could not load the messages.')).toBeVisible();
  });
});
