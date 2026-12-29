// @vitest-environment jsdom
/** Messages through the Handy number: the thread, the quick messages, and a block he can fix. */
import type { HandymanThreadView } from '@handy-os/contracts';
import { cleanup, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { meAs, minutesAgo } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const JOB = '00000000-0000-4000-8000-000000000004';
const ME = answer('me', meAs('contractor', 'Test Handyman'));

const thread = (over: Partial<HandymanThreadView> = {}): HandymanThreadView => ({
  jobId: JOB,
  customerName: 'Test Customer',
  banner: 'She sees the business number, never yours. This thread is kept on the job.',
  window: { state: 'open', channel: 'whatsapp', opensUntil: null, notice: null },
  presets: [
    { id: 'on_my_way', label: 'On my way', body: 'On my way.' },
    { id: 'running_late', label: 'Running late', body: 'Running late. On my way.' },
    { id: 'arrived', label: 'Arrived', body: "I've arrived." },
    { id: 'need_access', label: 'Need access', body: 'Which door should I use?' },
  ],
  messages: [
    {
      id: '00000000-0000-4000-8000-000000000701',
      at: minutesAgo(20),
      direction: 'in',
      from: 'customer',
      body: 'The side gate is unlocked.',
      status: 'received',
    },
  ],
  events: [],
  ...over,
});

const sent = {
  outcome: 'sent' as const,
  turnId: '00000000-0000-4000-8000-000000000702',
  channel: 'whatsapp' as const,
  fellBackToSms: false,
  body: 'On my way.',
};

describe('messages on the job', () => {
  it('shows the thread and the banner, and sends a quick message', async () => {
    const { calls } = renderApp({
      at: `/jobs/${JOB}/messages`,
      answers: {
        ...ME,
        ...answer('handymanThread', thread(), { jobId: JOB }),
        ...answer('handymanMessage', sent, { jobId: JOB }),
      },
    });
    expect(await screen.findByRole('heading', { name: 'Test Customer' })).toBeInTheDocument();
    expect(screen.getByText(thread().banner)).toBeInTheDocument();
    expect(screen.getByText('The side gate is unlocked.')).toBeInTheDocument();
    expect(screen.getByText('Test Customer')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/3 Example Road|\+44|07700/);
    await userEvent.click(screen.getByRole('button', { name: 'On my way' }));
    expect(await screen.findByText(/Sent/)).toBeInTheDocument();
    const posted = calls.find((call) => call.method === 'POST' && call.path.endsWith('/messages'));
    expect(posted?.body).toMatchObject({ preset: 'on_my_way' });
    expect(posted?.body).toHaveProperty('idempotencyKey');
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', `/jobs/${JOB}`);
  });

  it('sends a routine message unlinked, and links a reply only when he ticks that it answers the complaint', async () => {
    const complaint = '00000000-0000-4000-8000-000000000801';
    const { calls } = renderApp({
      at: `/jobs/${JOB}/messages`,
      answers: {
        ...ME,
        ...answer('handymanThread', thread({ openComplaintTurnId: complaint }), { jobId: JOB }),
        ...answer('handymanMessage', sent, { jobId: JOB }),
      },
    });
    const box = await screen.findByRole('checkbox', { name: "This answers the customer's complaint" });
    expect(box).not.toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: 'On my way' }));
    await screen.findByText(/Sent/);
    await userEvent.click(box);
    await userEvent.click(screen.getByRole('button', { name: 'Arrived' }));
    await userEvent.click(await screen.findByText(/Sent/));
    const posts = calls.filter((call) => call.method === 'POST' && call.path.endsWith('/messages'));
    expect(posts[0]?.body).toMatchObject({ preset: 'on_my_way' });
    expect(posts[0]?.body).not.toHaveProperty('answersComplaint');
    expect(posts[1]?.body).toMatchObject({ preset: 'arrived', answersComplaint: complaint });
  });

  it('names the complaint the box answers, and drops his tick when a refresh shows another one', async () => {
    const first = '00000000-0000-4000-8000-000000000801';
    const second = '00000000-0000-4000-8000-000000000802';
    const said = (id: string, body: string) => ({
      id,
      at: minutesAgo(30),
      direction: 'in' as const,
      from: 'customer' as const,
      body,
      status: 'received' as const,
    });
    const messages = [
      said(first, 'The bath seal has started peeling.'),
      said(second, 'The tap is dripping again.'),
    ];
    const answers = {
      ...ME,
      ...answer('handymanThread', thread({ messages, openComplaintTurnId: first }), { jobId: JOB }),
      ...answer('handymanMessage', sent, { jobId: JOB }),
    };
    const { calls } = renderApp({ at: `/jobs/${JOB}/messages`, answers });
    const box = await screen.findByRole('checkbox', {
      name: /This answers the customer's complaint.*The bath seal has started peeling/,
    });
    await userEvent.click(box);
    expect(box).toBeChecked();
    // A blocked send leaves his tick standing; the thread then refreshes with a newer complaint.
    Object.assign(
      answers,
      answer('handymanThread', thread({ messages, openComplaintTurnId: second }), { jobId: JOB }),
      answer(
        'handymanMessage',
        { outcome: 'blocked', explanations: ['No phone numbers.'], presets: thread().presets },
        { jobId: JOB },
      ),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Arrived' }));
    const next = await screen.findByRole('checkbox', {
      name: /This answers the customer's complaint.*The tap is dripping again/,
    });
    expect(next).not.toBeChecked();
    // The first is offered again once the second is answered elsewhere: his old tick does not come back.
    Object.assign(
      answers,
      answer('handymanThread', thread({ messages, openComplaintTurnId: first }), { jobId: JOB }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Running late' }));
    const again = await screen.findByRole('checkbox', {
      name: /This answers the customer's complaint.*The bath seal has started peeling/,
    });
    expect(again).not.toBeChecked();
    Object.assign(answers, answer('handymanMessage', sent, { jobId: JOB }));
    await userEvent.click(screen.getByRole('button', { name: 'Need access' }));
    await screen.findByText(/Sent/);
    const posts = calls.filter((call) => call.method === 'POST' && call.path.endsWith('/messages'));
    expect(posts[0]?.body).toMatchObject({ preset: 'arrived', answersComplaint: first });
    expect(posts[2]?.body).toMatchObject({ preset: 'need_access' });
    expect(posts[2]?.body).not.toHaveProperty('answersComplaint');
  });

  it('names the complaint by the customer messages that follow its first one, so a greeting alone is not the label', async () => {
    const first = '00000000-0000-4000-8000-000000000811';
    const said = (id: string, body: string) => ({
      id,
      at: minutesAgo(30),
      direction: 'in' as const,
      from: 'customer' as const,
      body,
      status: 'received' as const,
    });
    const messages = [
      said(first, 'Hi'),
      said('00000000-0000-4000-8000-000000000812', 'The bath seal is peeling'),
    ];
    renderApp({
      at: `/jobs/${JOB}/messages`,
      answers: {
        ...ME,
        ...answer(
          'handymanThread',
          thread({
            messages,
            openComplaintTurnId: first,
            openComplaintTurnIds: [first, '00000000-0000-4000-8000-000000000812'],
          }),
          { jobId: JOB },
        ),
      },
    });
    expect(
      await screen.findByRole('checkbox', {
        name: /This answers the customer's complaint.*Hi The bath seal is peeling/,
      }),
    ).toBeInTheDocument();
  });

  it('quotes only the offered complaint when another one sits beside it unanswered', async () => {
    const offered = '00000000-0000-4000-8000-000000000821';
    const said = (id: string, body: string) => ({
      id,
      at: minutesAgo(30),
      direction: 'in' as const,
      from: 'customer' as const,
      body,
      status: 'received' as const,
    });
    renderApp({
      at: `/jobs/${JOB}/messages`,
      answers: {
        ...ME,
        ...answer(
          'handymanThread',
          thread({
            messages: [
              said(offered, 'The bath seal is peeling'),
              said('00000000-0000-4000-8000-000000000822', 'The shower tray has cracked'),
            ],
            openComplaintTurnId: offered,
            openComplaintTurnIds: [offered],
          }),
          { jobId: JOB },
        ),
      },
    });
    const box = await screen.findByRole('checkbox', { name: /This answers the customer's complaint/ });
    expect(box).toHaveAccessibleName(/The bath seal is peeling/);
    expect(box).not.toHaveAccessibleName(/shower tray/);
  });

  it("shows the customer's photo and what was said on a call", async () => {
    renderApp({
      at: `/jobs/${JOB}/messages`,
      answers: {
        ...ME,
        ...answer(
          'handymanThread',
          thread({
            messages: [
              {
                id: '00000000-0000-4000-8000-000000000711',
                at: minutesAgo(10),
                direction: 'in',
                from: 'customer',
                body: '',
                media: [{ url: 'https://objects.example.invalid/photo.jpg', kind: 'photo' }],
                status: 'received',
              },
              {
                id: '00000000-0000-4000-8000-000000000712',
                at: minutesAgo(5),
                direction: 'out',
                from: 'handyman',
                body: '[Handyman]: I can come Thursday.\n[Customer]: Thursday is fine, the key is under the pot.',
                call: true,
                office: true,
                status: 'sent',
              },
            ],
          }),
          { jobId: JOB },
        ),
      },
    });
    expect(await screen.findByRole('img', { name: "Customer's photo" })).toHaveAttribute(
      'src',
      'https://objects.example.invalid/photo.jpg',
    );
    const call = screen.getByRole('region', { name: /^Office took a call at/ });
    expect(call).toHaveTextContent('You I can come Thursday.');
    expect(call).toHaveTextContent('Customer Thursday is fine, the key is under the pot.');
  });

  it('places job event rows in the conversation timeline', async () => {
    renderApp({
      answers: {
        ...ME,
        ...answer(
          'handymanThread',
          thread({
            messages: [],
            events: [
              {
                id: '00000000-0000-4000-8000-000000000702',
                at: minutesAgo(2),
                label: 'Quote sent',
                tone: 'neutral',
              },
              {
                id: '00000000-0000-4000-8000-000000000703',
                at: minutesAgo(1),
                label: 'Booked',
                tone: 'success',
              },
            ],
          }),
          { jobId: JOB },
        ),
      },
      at: `/jobs/${JOB}/messages`,
    });
    expect(await screen.findByText('Quote sent')).toBeInTheDocument();
    expect(screen.getByText('Booked').closest('.hs-thread-event')).toHaveClass('hs-thread-event-success');
  });

  it('makes an unsupported customer voice note visible after he takes over contact', async () => {
    const voice = { ...thread().messages[0]!, body: '', unopened: ['voice note'] as const };
    renderApp({
      at: `/jobs/${JOB}/messages`,
      answers: {
        ...ME,
        ...answer('handymanThread', thread({ messages: [{ ...voice, unopened: [...voice.unopened] }] }), {
          jobId: JOB,
        }),
      },
    });
    expect(
      await screen.findByText('Voice note unavailable here. Text or a call may help.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message Test Customer' })).toBeEnabled();
  });

  it('lets him type while the window is open, and only the quick messages once it is shut', async () => {
    const open = renderApp({
      at: `/jobs/${JOB}/messages`,
      answers: {
        ...ME,
        ...answer('handymanThread', thread({ messages: [] }), { jobId: JOB }),
        ...answer('handymanMessage', { ...sent, body: 'On my way now.' }, { jobId: JOB }),
      },
    });
    const box = await screen.findByRole('textbox', { name: 'Message Test Customer' });
    expect(box).toBeEnabled();
    await userEvent.type(box, 'On my way now.');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    const typed = open.calls.find((call) => call.method === 'POST');
    expect(typed?.body).toMatchObject({ text: 'On my way now.' });

    cleanup();
    renderApp({
      at: `/jobs/${JOB}/messages`,
      answers: {
        ...ME,
        ...answer(
          'handymanThread',
          thread({
            messages: [],
            window: {
              state: 'shut',
              channel: 'sms',
              opensUntil: null,
              notice: 'WhatsApp is closed until they message. Pick a quick message.',
            },
          }),
          { jobId: JOB },
        ),
        ...answer('handymanMessage', sent, { jobId: JOB }),
      },
    });
    expect(await screen.findByRole('textbox', { name: 'Message Test Customer' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(screen.getByText(/Pick a quick message/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Running late' })).toBeEnabled();
  });

  it('stops a blocked message, and lets him send it without the blocked part', async () => {
    const { calls } = renderApp({
      at: `/jobs/${JOB}/messages`,
      answers: {
        ...ME,
        ...answer('handymanThread', thread({ messages: [] }), { jobId: JOB }),
        ...answer(
          'handymanMessage',
          {
            outcome: 'blocked',
            explanations: ['Take out "07700900123".'],
            presets: thread().presets,
          },
          { jobId: JOB },
        ),
      },
    });
    const box = await screen.findByRole('textbox', { name: 'Message Test Customer' });
    await userEvent.type(box, 'I will ring 07700900123 when I arrive');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Take out "07700900123".')).toBeInTheDocument();
    expect(screen.getByText('Not sent')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByRole('textbox', { name: 'Message Test Customer' })).toHaveValue(
      'I will ring 07700900123 when I arrive',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Send without the blocked part' }));
    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts[1]?.body).toMatchObject({ text: 'I will ring when I arrive' });
  });

  it('keeps a message that failed, so he can send it again', async () => {
    const { calls } = renderApp({
      at: `/jobs/${JOB}/messages`,
      answers: {
        ...ME,
        ...answer('handymanThread', thread({ messages: [] }), { jobId: JOB }),
        ...answer(
          'handymanMessage',
          { outcome: 'failed', explanation: 'The message did not go.' },
          { jobId: JOB },
        ),
      },
    });
    await userEvent.type(
      await screen.findByRole('textbox', { name: 'Message Test Customer' }),
      'At the door.',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The message did not go.');
    expect(screen.getAllByText('At the door.')).toHaveLength(2);
    await userEvent.click(screen.getByRole('button', { name: 'Send again' }));
    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts).toHaveLength(2);
    expect(posts[0]?.body).toMatchObject({ text: 'At the door.' });
    expect(posts[1]?.body).toMatchObject({ text: 'At the door.' });
    expect((posts[0]?.body as { idempotencyKey: string }).idempotencyKey).not.toBe(
      (posts[1]?.body as { idempotencyKey: string }).idempotencyKey,
    );
  });

  it('sends a failed quick message again as that quick message, not an older typed one', async () => {
    const answers: Record<string, unknown> = {
      ...ME,
      ...answer('handymanThread', thread({ messages: [] }), { jobId: JOB }),
      ...answer('handymanMessage', { ...sent, body: 'Earlier words.' }, { jobId: JOB }),
    };
    const { calls } = renderApp({ at: `/jobs/${JOB}/messages`, answers });
    await userEvent.type(
      await screen.findByRole('textbox', { name: 'Message Test Customer' }),
      'Earlier words.',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText(/Sent/)).toBeInTheDocument();
    Object.assign(
      answers,
      answer(
        'handymanMessage',
        { outcome: 'failed', explanation: 'The message did not go.' },
        { jobId: JOB },
      ),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Running late' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The message did not go.');
    expect(screen.getByText('Running late. On my way.')).toBeInTheDocument();
    expect(screen.queryByText('Earlier words.')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Send again' }));
    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts).toHaveLength(3);
    expect(posts[1]?.body).toEqual({ preset: 'running_late', idempotencyKey: expect.any(String) });
    expect(posts[2]?.body).toEqual({ preset: 'running_late', idempotencyKey: expect.any(String) });
    expect((posts[1]?.body as { idempotencyKey: string }).idempotencyKey).not.toBe(
      (posts[2]?.body as { idempotencyKey: string }).idempotencyKey,
    );
  });

  it('holds a blocked quick message as its own words, not an older typed one', async () => {
    const answers: Record<string, unknown> = {
      ...ME,
      ...answer('handymanThread', thread({ messages: [] }), { jobId: JOB }),
      ...answer('handymanMessage', { ...sent, body: 'Earlier words.' }, { jobId: JOB }),
    };
    renderApp({ at: `/jobs/${JOB}/messages`, answers });
    await userEvent.type(
      await screen.findByRole('textbox', { name: 'Message Test Customer' }),
      'Earlier words.',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText(/Sent/)).toBeInTheDocument();
    Object.assign(
      answers,
      answer(
        'handymanMessage',
        { outcome: 'blocked', explanations: ['Not now.'], presets: thread().presets },
        { jobId: JOB },
      ),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Need access' }));
    expect(await screen.findByText('Not now.')).toBeInTheDocument();
    expect(screen.getByText('Which door should I use?')).toBeInTheDocument();
    expect(screen.queryByText('Earlier words.')).not.toBeInTheDocument();
  });
});
