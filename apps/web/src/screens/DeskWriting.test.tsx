// @vitest-environment jsdom
/**
 * Ben writes to a customer from a card (the approved card plan's chat change): the box stays under
 * the chat, a button that asks the customer something puts the words ready, nothing goes until he
 * presses Send, and a card rings only from a phone.
 */
import {
  API_ROUTES,
  type ConversationThreadView,
  type ExceptionItem,
  type PipelineCard,
} from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { emptyDeskHome, job, meAs, minutesAgo, sheet, unassigned, uuid } from '../test/fixtures';
import { answer, asPhone, refusal, renderApp, type Answers } from '../test/harness';

const JOB = uuid(7);
const CHAT = uuid(61);
const WRITING = `${API_ROUTES.deskWriting.path.replace(':conversationId', CHAT)}?jobId=${JOB}`;
const SEND = API_ROUTES.deskSendMessage.path.replace(':conversationId', CHAT);
const PICK =
  'Hi Priya, your payment is in but your job has no day yet, sorry. Pick one here: https://handy.invalid/q/abc#pick-day';

const noDay: ExceptionItem = {
  id: `paid_without_date:${JOB}`,
  kind: 'paid_without_date',
  job: job(7, { title: 'Repair the garden fence', stage: 'accepted' }),
  customerName: 'Priya Example',
  since: minutesAgo(90),
  urgency: 50,
  assignee: 'desk',
};

const holding: Omit<ConversationThreadView, 'messages'> = {
  conversationId: CHAT,
  jobId: JOB,
  control: 'desk',
  held: false,
  by: null,
  since: null,
  partyId: uuid(500),
  stop: null,
};

const thread: ConversationThreadView = {
  ...holding,
  messages: [
    {
      id: 'turn-1',
      at: minutesAgo(100),
      direction: 'inbound',
      writer: { kind: 'customer', name: 'Priya' },
      body: 'Any news on my Friday?',
    },
  ],
};

const CONFIRM =
  'Hi Priya, are you happy with the work now? You can confirm on your job page: https://handy.invalid/q/abc';

const unhappy: ExceptionItem = {
  ...noDay,
  id: `held:${JOB}`,
  kind: 'held',
  reason: 'completion_validation_failed',
  completionFailures: ['customer_not_happy'],
  completionReason: 'The new panel is loose.',
  completion: {
    invoiceDuePence: 37_100,
    refundablePence: 4900,
    doneBy: { name: 'Ravi Example', at: minutesAgo(24 * 60) },
    handyman: { partyId: uuid(901), name: 'Ravi Example', mobile: '+447700900456' },
  },
};

function open(items: ExceptionItem[], more: Answers = {}, at = '/desk') {
  return renderApp({
    at,
    answers: {
      ...answer('me', meAs('operator', 'Test Operator')),
      ...answer('deskExceptions', { items }),
      ...answer('deskHome', emptyDeskHome()),
      ...answer('settingProposals', { proposals: [] }),
      ...answer('jobSheet', sheet({ viewer: 'desk' }), { jobId: JOB }),
      ...answer('deskJobThread', holding, { jobId: JOB }),
      ...answer('deskThread', thread, { conversationId: CHAT }),
      [WRITING]: { channel: 'whatsapp', blocked: null },
      ...answer('deskReadyWords', { words: PICK, why: null }, { jobId: JOB }),
      ...answer(
        'deskSendMessage',
        { outcome: 'sent', turnId: uuid(70), channel: 'whatsapp' },
        {
          conversationId: CHAT,
        },
      ),
      ...more,
    },
  });
}

const needs = () => screen.findByRole('region', { name: 'Needs you' });
const buttons = (card: Element) =>
  [...card.querySelectorAll('.dp-buttons :is(button, a)')].map((node) => node.textContent);
const bar = (card: Element) =>
  [...card.querySelectorAll('.dp-bar :is(button, a)')].map((node) => node.textContent);
const chat = () => screen.findByRole('complementary', { name: 'Conversation with Priya Example' });
const box = async (root: HTMLElement) =>
  within(root).findByRole<HTMLTextAreaElement>('textbox', { name: 'Write to Priya' });
const sends = (calls: Array<{ method: string; path: string; body?: unknown }>) =>
  calls.filter((call) => call.method === 'POST' && call.path === SEND).map((call) => call.body);

describe('Ben writes to a customer from a card', () => {
  it('opens the chat with the words ready, and sends them only when he presses Send', async () => {
    const { calls } = open([noDay]);
    const card = await needs();
    await userEvent.click(await within(card).findByRole('button', { name: 'Ask Priya to pick' }));
    const side = await chat();
    expect(await within(side).findByText('Any news on my Friday?')).toBeVisible();
    const words = await box(side);
    await expect.poll(() => words.value).toBe(PICK);
    expect(calls).toContainEqual(
      expect.objectContaining({
        path: API_ROUTES.deskReadyWords.path.replace(':jobId', JOB),
        body: { purpose: 'pick_day' },
      }),
    );
    expect(sends(calls)).toEqual([]);

    await userEvent.type(words, ' Thank you.');
    await userEvent.click(within(side).getByRole('button', { name: 'Send' }));
    expect(await within(side).findByRole('status')).toHaveTextContent('Sent to Priya.');
    expect(words.value).toBe('');
    expect(sends(calls)).toEqual([
      { words: `${PICK} Thank you.`, jobId: JOB, requestId: expect.any(String) },
    ]);
  });

  // HAO-952 part 4: a message takes the chat, and the label says who has it without the live stream.
  it('shows who holds the chat, and Release, as soon as his message is sent', async () => {
    const taken = { value: false };
    const answers: Answers = {
      ...answer('me', meAs('operator', 'Test Operator')),
      ...answer('deskExceptions', { items: [unhappy] }),
      ...answer('deskHome', emptyDeskHome()),
      ...answer('settingProposals', { proposals: [] }),
      ...answer('jobSheet', sheet({ viewer: 'desk' }), { jobId: JOB }),
      ...answer('deskThread', thread, { conversationId: CHAT }),
      [WRITING]: { channel: 'whatsapp', blocked: null },
      ...answer(
        'deskSendMessage',
        { outcome: 'sent', turnId: uuid(70), channel: 'whatsapp' },
        { conversationId: CHAT },
      ),
    };
    const heldByHim = {
      ...holding,
      control: 'human' as const,
      held: true,
      by: 'Test Operator',
      since: minutesAgo(0),
    };
    // The server takes the chat when the message goes, so the next read of either thread says so.
    const [jobThread] = Object.keys(answer('deskJobThread', holding, { jobId: JOB }));
    const [chatThread] = Object.keys(answer('deskThread', thread, { conversationId: CHAT }));
    Object.defineProperty(answers, jobThread!, {
      enumerable: true,
      get: () => (taken.value ? heldByHim : holding),
    });
    Object.defineProperty(answers, chatThread!, {
      enumerable: true,
      get: () => (taken.value ? { ...thread, ...heldByHim } : thread),
    });
    const sendKey = `POST ${SEND}`;
    const sent = answers[sendKey];
    Object.defineProperty(answers, sendKey, {
      enumerable: true,
      get: () => {
        taken.value = true;
        return sent;
      },
    });
    renderApp({ at: `/desk/item/${encodeURIComponent(unhappy.id)}`, answers });
    const words = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Write to Priya' });
    expect(screen.queryByText('Test Operator holds this thread')).toBeNull();
    await userEvent.type(words, 'I will sort it.');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Test Operator holds this thread')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Release/ })).toBeInTheDocument();
  });

  // A send whose answer was lost may have gone: pressed again, it is the same send to the server.
  it('keeps the same send when a lost one is pressed again, and starts a new one once the words change', async () => {
    const { calls } = open([noDay], { [`POST ${SEND}`]: refusal(502, 'bad_gateway') });
    await userEvent.click(within(await needs()).getByRole('button', { name: 'Chat' }));
    const side = await chat();
    const words = await box(side);
    const send = within(side).getByRole('button', { name: 'Send' });
    expect(send).toBeDisabled();
    await userEvent.type(words, 'Pick another day');
    for (const press of [1, 2]) {
      await userEvent.click(send);
      await expect.poll(() => sends(calls).length).toBe(press);
      await expect.poll(() => (send as HTMLButtonElement).disabled).toBe(false);
    }
    expect(within(side).getByRole('alert')).toHaveTextContent(
      'That did not go through. Press Send to try again; it will not go twice.',
    );
    expect(words.value).toBe('Pick another day');
    await userEvent.type(words, '.');
    await userEvent.click(send);
    await expect.poll(() => sends(calls).length).toBe(3);
    const ids = sends(calls).map((body) => (body as { requestId: string }).requestId);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it('keeps his typed words when a card button puts words ready, and says them once however often pressed', async () => {
    const { calls } = open([noDay]);
    const card = await needs();
    await userEvent.click(within(card).getByRole('button', { name: 'Chat' }));
    const words = await box(await chat());
    await userEvent.type(words, 'Sorry for the wait.');
    const ready = `Sorry for the wait.\n\n${PICK}`;
    for (const press of [1, 2]) {
      await userEvent.click(within(card).getByRole('button', { name: 'Ask Priya to pick' }));
      await expect.poll(() => calls.filter((call) => call.path.endsWith('/ready-words')).length).toBe(press);
      await expect.poll(() => words.value).toBe(ready);
    }
  });

  it('files words written from a customer’s history on no job, since the page names none', async () => {
    const caller = uuid(600);
    const tile: PipelineCard = {
      key: 'call:one',
      place: 'calls',
      jobId: null,
      callerPartyId: caller,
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
    const { calls } = open(
      [],
      {
        ...answer('deskHome', emptyDeskHome({ pipeline: [tile] })),
        ...answer(
          'deskCustomer',
          {
            partyId: caller,
            name: 'Priya Example',
            contact: [],
            jobs: [
              {
                jobId: JOB,
                title: 'Repair the garden fence',
                stage: 'accepted',
                createdAt: minutesAgo(900),
                address: null,
                propertyId: null,
                bookedDay: null,
                handyman: null,
                acceptedPence: null,
              },
            ],
            timeline: [],
            money: { owedPence: 0, paidPence: 0 },
            stopContact: null,
            firstContact: null,
            quotes: [],
            invoices: [],
            notCustomer: null,
            total: 0,
          },
          { partyId: caller },
        ),
        [WRITING.split('?')[0]!]: { channel: 'whatsapp', blocked: null },
      },
      '/desk/pipeline',
    );
    await userEvent.click(await screen.findByRole('button', { name: /New caller/ }));
    const card = await screen.findByRole('region', { name: 'Customer' });
    await userEvent.click(await within(card).findByRole('button', { name: 'Write to Priya' }));
    await userEvent.type(await box(card), 'Sorry we missed you.');
    await userEvent.click(within(card).getByRole('button', { name: 'Send' }));
    await expect
      .poll(() => sends(calls))
      .toEqual([{ words: 'Sorry we missed you.', requestId: expect.any(String) }]);
  });

  it('writes from a customer’s history opened from a job’s card, with the job’s chat above the box', async () => {
    const { calls } = open([noDay], {
      ...answer(
        'deskJobCustomer',
        {
          partyId: uuid(500),
          name: 'Priya Example',
          contact: [],
          jobs: [
            {
              jobId: JOB,
              title: 'Repair the garden fence',
              stage: 'accepted',
              createdAt: minutesAgo(900),
              address: null,
              propertyId: null,
              bookedDay: null,
              handyman: null,
              acceptedPence: null,
            },
          ],
          timeline: [],
          money: { owedPence: 0, paidPence: 0 },
          stopContact: null,
          firstContact: null,
          quotes: [],
          invoices: [],
          notCustomer: null,
          total: 0,
        },
        { jobId: JOB },
      ),
    });
    const card = await needs();
    await userEvent.click(within(card).getByRole('button', { name: 'More' }));
    await userEvent.click(await within(card).findByRole('button', { name: 'The customer’s history' }));
    const history = await screen.findByRole('region', { name: 'Customer' });
    await userEvent.click(await within(history).findByRole('button', { name: 'Write to Priya' }));
    const said = within(history).getByRole('region', { name: 'Conversation' });
    expect(await within(said).findByText('Any news on my Friday?')).toBeVisible();
    await userEvent.type(await box(history), 'Your day is nearly set.');
    await userEvent.click(within(history).getByRole('button', { name: 'Send' }));
    await expect
      .poll(() => sends(calls))
      .toEqual([{ words: 'Your day is nearly set.', jobId: JOB, requestId: expect.any(String) }]);
  });

  it('asks a customer to confirm from the unhappy finish card, with the words and their page ready', async () => {
    const { calls } = open([unhappy], {
      ...answer('deskReadyWords', { words: CONFIRM, why: null }, { jobId: JOB }),
    });
    await userEvent.click(await within(await needs()).findByRole('button', { name: 'Ask Priya to confirm' }));
    const words = await box(await chat());
    await expect.poll(() => words.value).toBe(CONFIRM);
    expect(calls).toContainEqual(expect.objectContaining({ body: { purpose: 'confirm_work' } }));
    expect(sends(calls)).toEqual([]);
  });

  it('offers to tell a customer nobody fits, with the words ready', async () => {
    const cannot = 'Hi Priya, sorry, none of our handymen can take this job on.';
    const nobody: ExceptionItem = {
      ...unassigned(7, 120, [], 'nobody_to_offer'),
      customerName: 'Priya Example',
    };
    const { calls } = open([nobody], answer('deskReadyWords', { words: cannot, why: null }, { jobId: JOB }));
    const card = await needs();
    await userEvent.click(await within(card).findByRole('button', { name: 'Tell Priya we can’t' }));
    const words = await box(await chat());
    await expect.poll(() => words.value).toBe(cannot);
    expect(calls).toContainEqual(expect.objectContaining({ body: { purpose: 'cannot_do' } }));
    expect(sends(calls)).toEqual([]);
  });

  it('says why nothing can be sent and keeps Send shut', async () => {
    const why = 'WhatsApp is closed until Priya writes again. Your words cannot go by text instead.';
    const { calls } = open([noDay], { [WRITING]: { channel: null, blocked: why } });
    await userEvent.click(within(await needs()).getByRole('button', { name: 'Chat' }));
    const side = await chat();
    expect(await within(side).findByText(why)).toBeVisible();
    await userEvent.type(await box(side), 'Hello');
    expect(within(side).getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(sends(calls)).toEqual([]);
  });

  // HAO-371: a paid customer with no day, WhatsApp shut and no email, is sent the approved message.
  it('gives way to the approved pick-a-day message where nothing typed can go, and sends it on his press', async () => {
    const why = 'WhatsApp is closed until Priya writes again. Your words cannot go by text instead.';
    const message =
      'Hi Priya, we have your payment for repair the garden fence, but it has no day booked yet, sorry. Pick the day that suits you on your job page. Any questions, just reply here.';
    const path = API_ROUTES.deskSendPickDay.path.replace(':conversationId', CHAT);
    const { calls } = open([noDay], {
      [WRITING]: { channel: null, blocked: why, pickDay: { words: message, button: 'Pick your day' } },
      ...answer(
        'deskSendPickDay',
        { outcome: 'sent', turnId: uuid(71), channel: 'whatsapp' },
        { conversationId: CHAT },
      ),
    });
    await userEvent.click(await within(await needs()).findByRole('button', { name: 'Ask Priya to pick' }));
    const side = await chat();
    expect(await within(side).findByText(message)).toBeVisible();
    expect(within(side).getByText(why)).toBeVisible();
    expect(within(side).getByText('Button: Pick your day, which opens their job page')).toBeVisible();
    expect(within(side).queryByRole('textbox')).toBeNull();
    const posted = () => calls.filter((call) => call.method === 'POST' && call.path === path);
    expect(posted()).toEqual([]);

    const press = within(side).getByRole('button', { name: 'Send this message' });
    await userEvent.click(press);
    expect(await within(side).findByRole('status')).toHaveTextContent('Sent to Priya.');
    // The sent message is in the chat now: neither its preview nor a second press stays under it.
    expect(press).not.toBeInTheDocument();
    expect(within(side).queryByText(message)).toBeNull();
    expect(posted().map((call) => call.body)).toEqual([{ jobId: JOB, requestId: expect.any(String) }]);
    expect(sends(calls)).toEqual([]);
  });

  it('keeps the box under the chat on a card’s own page, where its button fills it', async () => {
    const { calls } = open(
      [unhappy],
      answer('deskReadyWords', { words: CONFIRM, why: null }, { jobId: JOB }),
      `/desk/item/${encodeURIComponent(unhappy.id)}`,
    );
    const words = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Write to Priya' });
    expect(words.value).toBe('');
    expect(await screen.findByRole('region', { name: 'Conversation' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Ask Priya to confirm' }));
    await expect.poll(() => words.value).toBe(CONFIRM);
    expect(sends(calls)).toEqual([]);
  });

  it('opens an opened job’s chat to write from its main button', async () => {
    const quoted = sheet({
      viewer: 'desk',
      job: job(7, { title: 'Repair the garden fence', stage: 'quoted' }),
    });
    open([], {
      ...answer('jobSheet', quoted, { jobId: JOB }),
      ...answer(
        'deskHome',
        emptyDeskHome({
          proposals: [
            {
              kind: 'nudge',
              jobId: JOB,
              title: 'Repair the garden fence',
              district: 'NG2',
              handyman: { partyId: uuid(901), name: 'Ravi Example' },
              waitingSince: minutesAgo(50),
            },
          ],
        }),
      ),
    });
    const waiting = await screen.findByRole('list', { name: 'Waiting on a handyman' });
    await userEvent.click(within(waiting).getByRole('button', { name: /^Repair the garden fence/ }));
    const card = await screen.findByRole('region', { name: 'Job' });
    await userEvent.click(await within(card).findByRole('button', { name: 'Write to the customer' }));
    const words = await within(card).findByRole('textbox', { name: /^Write to / });
    await expect.poll(() => document.activeElement).toBe(words);
    expect(within(card).getByRole('region', { name: 'Conversation' })).toBeVisible();
  });
});

describe('a card rings only from a phone', () => {
  it('offers a message in place of the call at a computer', async () => {
    open([noDay]);
    const card = await needs();
    await within(card).findByRole('button', { name: 'Ask Priya to pick' });
    expect(buttons(card).slice(0, 1)).toEqual(['Ask Priya to pick']);
    expect(buttons(card)).not.toContain('Call Priya');
    expect(bar(card)).toEqual(['Chat', 'More']);
  });

  it('keeps the call beside the message on a phone, and the chat takes the card’s place', async () => {
    asPhone();
    open([noDay]);
    const card = await needs();
    await within(card).findByRole('button', { name: 'Ask Priya to pick' });
    expect(buttons(card).slice(0, 2)).toEqual(['Ask Priya to pick', 'Call Priya']);
    expect(bar(card)).toEqual(['Chat', 'Call', 'More']);
    await userEvent.click(within(card).getByRole('button', { name: 'Ask Priya to pick' }));
    const side = await chat();
    expect(screen.queryByRole('region', { name: 'Needs you' })).toBeNull();
    await userEvent.click(within(side).getByRole('button', { name: 'Back to the card' }));
    expect(await needs()).toBeVisible();
  });
});
