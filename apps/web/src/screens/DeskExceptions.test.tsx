// @vitest-environment jsdom
/** Ben's queue: only what needs him, ranked, each with the context to decide it. */
import type { ExceptionItem } from '@handy-os/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { pathOf } from '../api/client';
import { runningFineLabel } from '../lib/format';
import { emptyDeskHome, job, meAs, minutesAgo, sheet, trail, unassigned } from '../test/fixtures';
import { answer, atFor, DESK_CARD, refusal, renderApp as mount, asPhone } from '../test/harness';
import { exceptionLabel } from './DeskExceptions';

/**
 * A card in full lives at /desk/item/:id; the overview at /desk opens a slim one in place. A test
 * that gives one card opens it in full; a test with several, or none, sees the overview.
 */
const renderApp = (options: NonNullable<Parameters<typeof mount>[0]> = {}) => {
  // The card in full stands on Today (ruling 290), which reads the desk's own view around it. A test
  // changes its answers after rendering, so that read joins the object the test holds.
  const answers = options.answers ?? {};
  for (const [path, body] of Object.entries(answer('deskHome', emptyDeskHome()))) answers[path] ??= body;
  return mount({ at: atFor(answers), ...options, answers });
};

const ME = answer('me', meAs('operator', 'Test Operator'));

const outside: ExceptionItem = {
  id: 'outside_guardrails:quote-1',
  kind: 'outside_guardrails',
  reason: 'time_outside_steps',
  job: job(7, { title: 'Fit a new kitchen worktop' }),
  customerName: 'Test Customer',
  since: minutesAgo(45),
  urgency: 50,
  assignee: 'desk',
  handymanName: 'Test Handyman',
  estimatedMinutes: 240,
  proposedMinutes: 330,
  stepMinutes: 30,
  maxSteps: 1,
};
const held: ExceptionItem = {
  id: 'held:hold-1',
  kind: 'held',
  job: job(8, { title: 'Put up shelves in the study' }),
  customerName: 'Test Customer',
  since: minutesAgo(26 * 60),
  urgency: 30,
  assignee: 'desk',
  reason: 'refund_request',
};

/** The cards on the screen, in order. */
const cards = () => Array.from(document.querySelectorAll<HTMLElement>('.hs-ex'));
const findCards = async () => {
  await waitFor(() => expect(cards().length).toBeGreaterThan(0));
  return cards();
};
const part = (card: HTMLElement, term: string) => within(card).getByText(term).closest('div')!;

describe('the exceptions queue', () => {
  it('shows the lead flag notes on their card', async () => {
    const notes = ['Approve dropping the boiler service', 'Decide whether we should refer the gas work'];
    const item: ExceptionItem = {
      ...held,
      id: 'lead_flag:turn-1',
      reason: 'lead_flag',
      leadFlagNotes: notes,
    };
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [item] }) } });
    expect(await screen.findByText(notes[0]!)).toBeVisible();
    const [card] = cards();
    expect(within(card!).getByText(notes[1]!)).toBeVisible();
    expect(
      within(card!).getByText('Nothing is held: the desk carries on with the conversation.'),
    ).toBeVisible();
  });

  it('shows a late start as something to watch, with nothing to press', async () => {
    const item: ExceptionItem = {
      ...held,
      id: 'held:late_start:booking-1',
      reason: 'late_start',
    };
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [item] }) } });
    expect(
      await screen.findByText('The booked start has passed and the handyman has not set off.'),
    ).toBeVisible();
    const [card] = cards();
    expect(within(card!).getByText('Nothing is held: the customer is expecting him.')).toBeVisible();
    expect(within(card!).getByText('Call or message the handyman')).toBeVisible();
    expect(within(card!).queryByRole('button', { name: /done|take it|assign|close/i })).toBeNull();
  });

  it('shows a lead’s enquiry and places its call before a job exists', async () => {
    const conversationId = '10000000-0000-4000-8000-000000000001';
    const firstTurnId = '10000000-0000-4000-8000-000000000002';
    const item: ExceptionItem = {
      ...held,
      job: null,
      reason: 'call_task',
      callTask: {
        conversationId,
        firstTurnId,
        customerPartyId: '10000000-0000-4000-8000-000000000003',
        dueAt: new Date().toISOString(),
        outOfHours: false,
        mediaCount: 1,
        formFields: ['message', 'postcode'],
        contact: [{ kind: 'phone_e164', value: '+447700900123' }],
        message: 'Postcode: NG9 2AB\nPlease rehang the door.\n\nHere is the door photo.',
        media: [
          { documentId: '10000000-0000-4000-8000-000000000004', url: 'https://media.example.invalid/door' },
        ],
      },
    };
    const { calls } = renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [item] }),
        ...answer(
          'deskLeadCall',
          { bridgeId: '10000000-0000-4000-8000-000000000005', status: 'ringing_assignee' },
          { conversationId },
        ),
      },
    });
    expect(await screen.findByText('+447700900123')).toBeVisible();
    expect(screen.getByText(/Here is the door photo/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Opening message' })).toHaveAttribute(
      'href',
      `#turn-${firstTurnId}`,
    );
    expect(screen.getByRole('link', { name: `Conversation ${conversationId}` })).toHaveAttribute(
      'href',
      `#lead-${conversationId}`,
    );
    expect(screen.getByRole('link', { name: 'Open enquiry media' })).toHaveAttribute(
      'href',
      'https://media.example.invalid/door',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Call lead' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Ringing Ben');
    expect(calls).toContainEqual(
      expect.objectContaining({ path: pathOf('deskLeadCall', { conversationId }), method: 'POST' }),
    );
  });

  it('says what a call card is about in words, with what was said on the call', async () => {
    const withheld: ExceptionItem = {
      ...held,
      id: 'withheld_call:bridge-1',
      job: null,
      customerName: 'Withheld number',
      reason: 'withheld_call',
      urgency: 60,
      callWords: '[Customer]: Hi, I need a door fixed in NG9.',
    };
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [withheld] }) } });
    expect(await screen.findByText(/A withheld number rang/)).toBeVisible();
    expect(screen.getByText(/I need a door fixed in NG9/)).toBeVisible();
    expect(screen.getByText('There is no number to ring or text back.')).toBeVisible();
    expect(screen.queryByText(/held this for a person/)).toBeNull();
  });

  it('identifies an undelivered handyman notice without claiming the customer was messaged', async () => {
    const unsent: ExceptionItem = {
      id: 'message_unsent:worker-1',
      kind: 'message_unsent',
      job: job(9),
      customerName: 'Test Customer',
      since: minutesAgo(5),
      urgency: 40,
      assignee: 'desk',
      reason: 'handyman_notice_window_shut',
    };
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [unsent] }) } });
    expect(await screen.findByText(/A job notice to the handyman could not be delivered/)).toBeVisible();
    expect(screen.getByText('He may not have seen the job update.')).toBeVisible();
    expect(screen.queryByText('The customer has not had it.')).toBeNull();
  });

  it('tells Ben a handyman’s ask for photos is waiting for him when WhatsApp is closed', async () => {
    const unsent: ExceptionItem = {
      id: 'message_unsent:photo_request:job-9',
      kind: 'message_unsent',
      job: job(9),
      customerName: 'Test Customer',
      since: minutesAgo(5),
      urgency: 40,
      assignee: 'desk',
      reason: 'photo_request_window_shut',
    };
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [unsent] }) } });
    expect(await screen.findByText(/The handyman asked for photos or a video of the job/)).toBeVisible();
    expect(screen.getByText('He is quoting from the description until they arrive.')).toBeVisible();
    expect(screen.getByText('Ask the customer for photos another way')).toBeVisible();
    expect(screen.queryByText('The customer has not had it.')).toBeNull();
  });

  it('tells Ben a handyman must see a job before he quotes it, why, and on which line', async () => {
    const item = {
      ...held,
      id: 'visit_needed:job-8',
      reason: 'visit_needed',
      visit: { why: 'needs_measuring' as const, lineDescription: 'Put up three shelves' },
    };
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [item] }) } });
    expect(await screen.findByText('The handyman cannot quote this without seeing the job.')).toBeVisible();
    expect(screen.getByText('It needs measuring · Put up three shelves')).toBeVisible();
    expect(
      screen.getByText('His quote waits until you decide. The customer has not been told.'),
    ).toBeVisible();
    expect(screen.getByText('Arrange a visit with the customer and the handyman')).toBeVisible();
  });

  it('lets Ben select and assign a handyman for an accepted job held for review', async () => {
    const candidates = unassigned(6, 90, []);
    if (candidates.kind !== 'unassigned') throw new Error('expected candidates');
    const item = { ...held, reason: 'accepted_offer_review', handymen: candidates.handymen };
    const pick = candidates.handymen[0]!;
    const { calls } = renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [item] }),
        ...answer('reassignException', { id: item.id, outcome: 'assigned' }, { exceptionId: item.id }),
      },
    });
    const assign = await screen.findByRole('button', { name: 'Give it to this handyman' });
    expect(assign).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Offer it round again' })).toBeVisible();
    await userEvent.selectOptions(screen.getByLabelText('Handyman'), pick.partyId);
    expect(assign).toBeEnabled();
    await userEvent.click(assign);
    expect(calls).toContainEqual(
      expect.objectContaining({
        path: pathOf('reassignException', { exceptionId: item.id }),
        method: 'POST',
        body: { contractorPartyId: pick.partyId },
      }),
    );
  });

  it('carries, on the card, what happened, why it stopped and what he can do, for a job nobody took', async () => {
    renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', {
          items: [unassigned(6, 90, [trail(1), trail(2, { response: 'timed_out' })])],
        }),
      },
    });
    const [card] = await findCards();
    expect(card).toHaveTextContent('Unassigned');
    expect(card).toHaveTextContent('For Test Customer');
    expect(card).toHaveTextContent('Nottingham NG2');
    expect(part(card!, 'What happened')).toHaveTextContent('Offered to 2 handymen; nobody took it.');
    expect(part(card!, 'What happened')).toHaveTextContent('1. Test Handymandeclined, 09:10');
    expect(part(card!, 'What happened')).toHaveTextContent('2. Test Handyman Twono answer, 09:40');
    expect(part(card!, 'Why it stopped')).toHaveTextContent(
      'The offers ran out 09:30, so nobody holds the job.',
    );
    expect(
      within(part(card!, 'Your options'))
        .getAllByRole('listitem')
        .map((li) => li.textContent?.trim()),
    ).toEqual(['Assign a handyman by hand', 'Offer it round again']);
  });

  it.each(['ben_owns', 'dropped_claim', 'unclaimed'] as const)(
    'says paid tree work raised as %s waits for Ben to place the tree team and offers no way to offer it round',
    async (reason) => {
      const tree = { ...unassigned(9, 30, [], reason), treeWork: true };
      renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [tree] }) } });
      const [card] = await findCards();
      expect(part(card!, 'What happened')).toHaveTextContent('Tree work the customer has paid for.');
      expect(card!).not.toHaveTextContent('guide range');
      expect(within(card!).getByRole('button', { name: 'Give it to this handyman' })).toBeVisible();
      expect(within(card!).queryByRole('button', { name: 'Offer it round again' })).toBeNull();
      expect(
        within(part(card!, 'Your options'))
          .getAllByRole('listitem')
          .map((li) => li.textContent?.trim()),
      ).toEqual(['Assign a handyman by hand']);
    },
  );

  it('says the offers lapsed unanswered when the third expiry brought the job to him (PRD 15)', async () => {
    const lapsed = [1, 2, 3].map((rank) => trail(rank, { response: 'timed_out' }));
    renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [unassigned(7, 30, lapsed, 'offers_expired')] }),
      },
    });
    const [card] = await findCards();
    expect(part(card!, 'What happened')).toHaveTextContent(
      'Offered to 3 handymen; the offers ran out of time unanswered.',
    );
    expect(part(card!, 'Why it stopped')).toHaveTextContent(
      'Too many offers lapsed unanswered, so it came to you 10:30 rather than going round again.',
    );
  });

  it('says a job is waiting for a handyman’s working days, never that there was nobody to offer it to', async () => {
    const held = trail(1, {
      contractorName: 'Test Handyman No Days',
      offeredAt: minutesAgo(30),
      expiresAt: minutesAgo(-120),
      response: null,
      respondedAt: null,
      awaitingDays: true,
    });
    renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [unassigned(8, 30, [held], 'awaiting_handyman_days')] }),
      },
    });
    const [card] = await findCards();
    expect(part(card!, 'What happened')).toHaveTextContent(
      'Waiting for Test Handyman No Days to open his working days.',
    );
    expect(part(card!, 'What happened')).toHaveTextContent('the offer has not been sent');
    expect(part(card!, 'What happened')).toHaveTextContent(
      'held 10:30, not sent: waiting for his working days',
    );
    expect(card!).not.toHaveTextContent('no handyman to offer it to');
    expect(part(card!, 'Why it stopped')).toHaveTextContent(
      'It goes to him as soon as he saves days that fit. If he has not by 13:00, it moves on',
    );
    // Ben can still place it by hand or offer it round.
    expect(within(card!).getByRole('button', { name: 'Give it to this handyman' })).toBeVisible();
    expect(within(card!).getByRole('button', { name: 'Offer it round again' })).toBeVisible();
  });

  // The founder's ruling: Ben's unclaimed alert says the job was paid as Priority.
  it('says an unclaimed job was paid as Priority and is due sooner', async () => {
    renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [unassigned(9, 30, [], 'unclaimed_priority')] }),
      },
    });
    const [card] = await findCards();
    expect(part(card!, 'What happened')).toHaveTextContent(
      'Paid as Priority, and no handyman has claimed it.',
    );
    expect(part(card!, 'Why it stopped')).toHaveTextContent(
      'Priority is due sooner than a standard job. It came to you 10:30.',
    );
    expect(card!).not.toHaveTextContent('no handyman to offer it to');
  });

  // The ask: a paid job nobody claimed, or its handyman dropped, says so on its own page. The desk
  // raises `dropped_claim` for its own move to another handyman too, so those words cover both.
  it.each([
    ['unclaimed', 'Paid, and no handyman has claimed it.', 'It came to you 10:30 with no handyman on it.'],
    [
      'dropped_claim',
      'Its handyman dropped this paid job, or it was moved off them.',
      'It went back up for grabs, and came to you 10:30.',
    ],
  ] as const)('says why a paid job raised as %s is with him', async (reason, happened, stopped) => {
    renderApp({
      answers: { ...ME, ...answer('deskExceptions', { items: [unassigned(9, 30, [], reason)] }) },
    });
    const [card] = await findCards();
    expect(part(card!, 'What happened')).toHaveTextContent(happened);
    expect(part(card!, 'Why it stopped')).toHaveTextContent(stopped);
    expect(card!).not.toHaveTextContent('no handyman to offer it to');
  });

  // The ask: a card under a minute old reads "just now".
  it('heads a card under a minute old in full as just now', async () => {
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [unassigned(5, 0, [])] }) } });
    const [card] = await findCards();
    expect(within(card!).getByText('Just now')).toBeVisible();
    expect(card!).not.toHaveTextContent('Waiting just now');
  });

  it('says there was nobody to offer a job to, when there was not', async () => {
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [unassigned(5, 180, [])] }) } });
    const [card] = await findCards();
    expect(part(card!, 'What happened')).toHaveTextContent('There was no handyman to offer it to.');
    expect(part(card!, 'Why it stopped')).toHaveTextContent('It came to the desk 08:00 with nobody matched.');
  });

  it('shows a quote outside its guardrails with both times and the band, and never a price', async () => {
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [outside] }) } });
    const [card] = await findCards();
    expect(card).toHaveTextContent('Outside guardrails');
    expect(part(card!, 'What happened')).toHaveTextContent(
      'Test Handyman asked for 5h 30m for one of the jobs; its estimate was 4h (38% more).',
    );
    expect(part(card!, 'Why it stopped')).toHaveTextContent(
      'He may move that time by one step of 30 min himself. Beyond that it is yours to approve.',
    );
    expect(
      within(part(card!, 'Your options'))
        .getAllByRole('listitem')
        .map((li) => li.textContent?.trim()),
    ).toEqual(["Approve the handyman's time", 'Keep the estimate']);
    expect(document.body).not.toHaveTextContent('£');
  });

  it('words work with no estimate as his to approve, never as a time change', async () => {
    const added: ExceptionItem = { ...outside, id: 'outside_guardrails:quote-3', reason: 'no_ai_estimate' };
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [added] }) } });
    const [extra] = await findCards();
    expect(part(extra!, 'What happened')).toHaveTextContent(
      'Test Handyman added work the estimate has no time for.',
    );
    expect(part(extra!, 'Why it stopped')).toHaveTextContent(
      'There is no estimate to measure it against, so it is yours to approve.',
    );
    expect(extra).not.toHaveTextContent('%');
    expect(within(extra!).getByRole('button', { name: 'Keep the quote as it was' })).toBeInTheDocument();
  });

  it('names the lines a handyman sent over, and says the quote waits for Ben to finish and send', async () => {
    const sent: ExceptionItem = {
      ...outside,
      id: 'outside_guardrails:quote-4',
      reason: 'sent_to_operator',
      estimatedMinutes: 45,
      proposedMinutes: 45,
      stepMinutes: 15,
      lines: ['Re-hang the wardrobe door'],
    };
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [sent] }) } });
    const [card] = await findCards();
    expect(part(card!, 'What happened')).toHaveTextContent(
      'Test Handyman sent a line of this quote to you instead of approving it himself.',
    );
    expect(within(card!).getByRole('list', { name: 'Lines for you' })).toHaveTextContent(
      'Re-hang the wardrobe door',
    );
    expect(part(card!, 'Why it stopped')).toHaveTextContent(
      'The quote waits for you to finish and send it. The customer does not have it.',
    );
    expect(card).not.toHaveTextContent('%');
    expect(within(card!).getByRole('button', { name: 'Approve and send the quote' })).toBeInTheDocument();
    expect(within(card!).getByRole('button', { name: 'Hand it back to the handyman' })).toBeInTheDocument();
  });

  it('names the line whose time left the steps, when the card carries it', async () => {
    const timed: ExceptionItem = { ...outside, lines: ['Fit the worktop run'] };
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [timed] }) } });
    const [card] = await findCards();
    expect(within(card!).getByRole('list', { name: 'Lines for you' })).toHaveTextContent(
      'Fit the worktop run',
    );
  });

  it('tells Ben to open email attachments that were not imported in the inbox', async () => {
    const item = { ...held, reason: 'email_attachment_inbox' };
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [item] }) } });
    const [card] = await findCards();
    expect(part(card!, 'What happened')).toHaveTextContent(
      'attachment received by email that was not imported, open in the inbox',
    );
    expect(part(card!, 'Why it stopped')).toHaveTextContent('The customer’s message is still handled.');
    expect(card).toHaveTextContent('Mark it done after reviewing the attachment');
  });

  it('tells Ben a booked job sits on a day the handyman has taken off, and that it stands until moved', async () => {
    renderApp({
      answers: { ...ME, ...answer('deskExceptions', { items: [{ ...held, reason: 'date_clash' }] }) },
    });
    const [card] = await findCards();
    expect(part(card!, 'What happened')).toHaveTextContent(
      'This job is booked on a day the handyman has since taken off.',
    );
    expect(part(card!, 'Why it stopped')).toHaveTextContent('The booking stands');
    expect(card).toHaveTextContent(
      'Agree a new day with the customer and the handyman, and move the booking',
    );
  });

  it('tells Ben a customer has a quote to book and no day to book it on', async () => {
    renderApp({
      answers: { ...ME, ...answer('deskExceptions', { items: [{ ...held, reason: 'no_bookable_dates' }] }) },
    });
    const [card] = await findCards();
    expect(part(card!, 'What happened')).toHaveTextContent('the handyman’s diary has no day to offer');
    expect(card).toHaveTextContent('Check his working days and days off');
  });

  it('tells Ben a customer is still waiting for their price, and for how long', async () => {
    renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', {
          items: [{ ...held, reason: 'quote_wait', quoteWait: { waitingSince: minutesAgo(95) } }],
        }),
      },
    });
    const [card] = await findCards();
    expect(part(card!, 'What happened')).toHaveTextContent(
      'A customer was told their price was on its way and it has not been sent.',
    );
    expect(part(card!, 'What happened')).toHaveTextContent(/Waiting 1 hour 3[45] minutes, since \d\d:\d\d\./);
    expect(part(card!, 'Why it stopped')).toHaveTextContent('The customer is waiting to hear.');
    expect(card).toHaveTextContent('Chase the handyman, or price it yourself');
  });

  it('shows a held item with the reason it was held', async () => {
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [held] }) } });
    const [card] = await findCards();
    expect(card).toHaveTextContent('Held: refund request');
    expect(part(card!, 'What happened')).toHaveTextContent(
      'The desk held this for a person: refund request.',
    );
    expect(part(card!, 'Why it stopped')).toHaveTextContent('It goes no further until someone decides.');
  });

  it('shows a message held for which job with her words and both jobs, and offers routing only to a live one', async () => {
    const turnId = '22222222-2222-4222-8222-222222222222';
    const jobA = job(9, { title: 'Fix the upstairs tap' });
    const jobB = job(10, { title: 'Hang the back door' });
    const whichJob = (n: number, on: typeof jobA): ExceptionItem => ({
      id: `held:which_job:${turnId}:${n}`,
      kind: 'held',
      job: on,
      customerName: 'Test Customer',
      since: minutesAgo(5),
      reason: 'which_job',
      urgency: 30,
      assignee: 'desk',
      turnId,
    });
    const { calls } = renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [whichJob(1, jobA)] }),
        ...answer(
          'deskHeldTurn',
          {
            turnId,
            customerName: 'Test Customer',
            messages: [
              {
                id: turnId,
                at: minutesAgo(5),
                channel: 'whatsapp',
                body: 'Are you coming today?',
                photos: 1,
              },
            ],
            materialReviewRequired: true,
            jobs: [jobA, jobB],
            routableJobIds: [jobA.jobId],
          },
          { turnId },
        ),
        ...answer('deskRouteHeldTurn', { outcome: 'routed', jobId: jobA.jobId }, { turnId }),
      },
    });
    const [card] = await findCards();
    const message = await within(card!).findByRole('list', { name: 'Her message' });
    expect(within(card!).getByText(/Scope review: approved quotes are paused/)).toBeInTheDocument();
    expect(message).toHaveTextContent('Are you coming today?');
    expect(message).toHaveTextContent('1 photo');
    const jobs = within(card!).getByRole('list', { name: 'Her jobs' });
    const [live, ended] = within(jobs).getAllByRole('listitem');
    expect(live).toHaveTextContent('Fix the upstairs tap');
    expect(within(live!).getByRole('button', { name: 'Put it on this job' })).toBeInTheDocument();
    expect(ended).toHaveTextContent('Hang the back door');
    expect(within(ended!).queryByRole('button')).toBeNull();
    expect(within(card!).getByRole('button', { name: 'Close, I have answered her' })).toBeInTheDocument();
    await userEvent.click(within(live!).getByRole('button', { name: 'Put it on this job' }));
    const posted = calls.find((call) => call.method === 'POST');
    expect(posted).toMatchObject({
      path: `/v1/desk/held-turns/${turnId}/route`,
      body: { jobId: jobA.jobId },
    });
  });

  it('offers only Done when every job has ended, and Done clears the card', async () => {
    const turnId = '33333333-3333-4333-8333-333333333333';
    const ended = job(11, { title: 'Paint the hallway', stage: 'done' });
    const item: ExceptionItem = {
      id: `held:which_job:${turnId}:1`,
      kind: 'held',
      job: ended,
      customerName: 'Test Customer',
      since: minutesAgo(5),
      reason: 'which_job',
      urgency: 30,
      assignee: 'desk',
      turnId,
    };
    const answers = {
      ...ME,
      ...answer('deskExceptions', { items: [item] }),
      ...answer(
        'deskHeldTurn',
        {
          turnId,
          customerName: 'Test Customer',
          messages: [{ id: turnId, at: minutesAgo(5), channel: 'sms', body: 'Thanks for today.', photos: 0 }],
          jobs: [ended],
          routableJobIds: [],
        },
        { turnId },
      ),
      ...answer('deskCloseHeldTurn', { outcome: 'done' }, { turnId }),
    };
    const { calls } = renderApp({ answers });
    const [card] = await findCards();
    await within(card!).findByRole('list', { name: 'Her message' });
    expect(within(card!).queryByRole('button', { name: 'Put it on this job' })).toBeNull();
    Object.assign(answers, answer('deskExceptions', { items: [] }));
    expect(within(card!).getByRole('button', { name: 'Close, I have answered her' })).toBeDisabled();
    await userEvent.type(within(card!).getByLabelText('How you settled it'), 'Answered; no work remains.');
    await userEvent.click(within(card!).getByRole('button', { name: 'Close, I have answered her' }));
    expect(await screen.findByText('That is not on the list')).toBeInTheDocument();
    expect(calls.find((call) => call.method === 'POST')).toMatchObject({
      path: `/v1/desk/held-turns/${turnId}/done`,
      body: { note: 'Answered; no work remains.' },
    });
  });

  it('approves a time that left the steps, and shows a receipt with no price', async () => {
    const receipt: ExceptionItem = {
      id: 'receipt_to_check:doc-1',
      kind: 'receipt_to_check',
      job: job(9, { title: 'Fix the dripping kitchen tap' }),
      customerName: 'Test Customer',
      since: minutesAgo(10),
      urgency: 10,
      assignee: 'desk',
      material: null,
    };
    const first = renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [outside] }),
        ...answer('resolveException', { id: outside.id, outcome: 'resolved' }, { exceptionId: outside.id }),
      },
    });
    const [card] = await findCards();
    await userEvent.click(within(card!).getByRole('button', { name: "Approve the handyman's time" }));
    expect(first.calls).toContainEqual(
      expect.objectContaining({
        path: pathOf('resolveException', { exceptionId: outside.id }),
        method: 'POST',
        body: { resolution: 'approved' },
      }),
    );
    first.unmount();
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [receipt] }) } });
    const [receiptCard] = await findCards();
    expect(receiptCard).toHaveTextContent('Receipt to check');
    expect(receiptCard).toHaveTextContent('A receipt is waiting to be looked at.');
    expect(receiptCard).toHaveTextContent('It does not hold the job up.');
    expect(document.body).not.toHaveTextContent('£');
  });

  it('shows a receipt from the day with what the handyman says he paid', async () => {
    const receipt: ExceptionItem = {
      id: 'receipt_to_check:doc-2',
      kind: 'receipt_to_check',
      job: job(9, { title: 'Fix the dripping kitchen tap' }),
      customerName: 'Test Customer',
      since: minutesAgo(10),
      urgency: 10,
      assignee: 'desk',
      material: { name: 'Wall plugs', quantity: 3, receiptUnitPence: 120 },
    };
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [receipt] }) } });
    const [card] = await findCards();
    expect(card).toHaveTextContent('A receipt for Wall plugs × 3 is waiting to be looked at.');
    expect(card).toHaveTextContent('The handyman says he paid £1.20 each, £3.60 in all.');
    expect(within(card!).queryByRole('img', { name: 'Receipt photo' })).toBeNull();
  });

  it('shows the receipt photo when the queue has an address for it', async () => {
    const receipt: ExceptionItem = {
      id: 'receipt_to_check:doc-3',
      kind: 'receipt_to_check',
      job: job(9, { title: 'Fix the dripping kitchen tap' }),
      customerName: 'Test Customer',
      since: minutesAgo(10),
      urgency: 10,
      assignee: 'desk',
      material: { name: 'Wall plugs', quantity: 3, receiptUnitPence: 120 },
      photoUrl: 'https://files.example.invalid/receipt.jpg',
    };
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [receipt] }) } });
    const img = await screen.findByRole('img', { name: 'Receipt photo' });
    expect(img).toHaveAttribute('src', 'https://files.example.invalid/receipt.jpg');
  });

  it('says a quote material was priced from a shelf or web price photo, and the receipt is still owed', async () => {
    const receipt: ExceptionItem = {
      id: 'receipt_to_check:doc-4',
      kind: 'receipt_to_check',
      job: job(9, { title: 'Fix the leaking kitchen tap' }),
      customerName: 'Test Customer',
      since: minutesAgo(10),
      urgency: 10,
      assignee: 'desk',
      material: null,
      photoUrl: 'https://files.example.invalid/shelf.jpg',
      pricePhoto: true,
    };
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [receipt] }) } });
    const [card] = await findCards();
    expect(within(card!).getByRole('img', { name: 'Price photo' })).toHaveAttribute(
      'src',
      'https://files.example.invalid/shelf.jpg',
    );
    expect(card).toHaveTextContent('priced from a photo of the shelf price or the web page');
    expect(card).toHaveTextContent('The receipt is owed once he buys it.');
  });

  it('opens the job from its card, with the whole record one step away', async () => {
    const item = unassigned(6, 90, [trail(1)]);
    const job = item.job!;
    const { path } = renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [item] }),
        ...answer('jobSheet', sheet({ viewer: 'desk', job, lead: null, offers: [trail(1)] }), {
          jobId: job.jobId,
        }),
      },
    });
    await userEvent.click(await screen.findByRole('link', { name: 'Repair the garden fence' }));
    expect(await screen.findByRole('region', { name: 'Who holds it' })).toBeInTheDocument();
    expect(path()).toBe(`/jobs/${job.jobId}`);
  });

  it('approves a quote outside the guardrails from the card', async () => {
    const { calls } = renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [outside] }),
        ...answer('resolveException', { id: outside.id, outcome: 'resolved' }, { exceptionId: outside.id }),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: "Approve the handyman's time" }));
    expect(calls).toContainEqual(
      expect.objectContaining({
        path: pathOf('resolveException', { exceptionId: outside.id }),
        method: 'POST',
        body: { resolution: 'approved' },
      }),
    );
  });

  it('closes a held card only once he has written how he settled it', async () => {
    const { calls } = renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [held] }),
        ...answer('resolveException', { id: held.id, outcome: 'resolved' }, { exceptionId: held.id }),
      },
    });
    const done = await screen.findByRole('button', { name: 'Close, nothing sent' });
    expect(done).toBeDisabled();
    await userEvent.type(screen.getByLabelText('How you settled it'), 'Refunded the difference.');
    await userEvent.click(done);
    expect(calls).toContainEqual(
      expect.objectContaining({
        path: pathOf('resolveException', { exceptionId: held.id }),
        method: 'POST',
        body: { resolution: 'cleared', note: 'Refunded the difference.' },
      }),
    );
  });

  it('places a job nobody took on the handyman he picks', async () => {
    const item = unassigned(6, 90, [trail(1)]);
    const pick = item.kind === 'unassigned' ? item.handymen[0]! : null;
    const { calls } = renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [item] }),
        ...answer('reassignException', { id: item.id, outcome: 'assigned' }, { exceptionId: item.id }),
      },
    });
    const assign = await screen.findByRole('button', { name: 'Give it to this handyman' });
    expect(assign).toBeDisabled();
    await userEvent.selectOptions(screen.getByLabelText('Handyman'), pick!.name);
    await userEvent.click(assign);
    expect(calls).toContainEqual(
      expect.objectContaining({
        path: pathOf('reassignException', { exceptionId: item.id }),
        method: 'POST',
        body: { contractorPartyId: pick!.partyId },
      }),
    );
  });

  it('offers a job nobody took round again, and says so when there was nobody new', async () => {
    const item = unassigned(6, 90, [trail(1)]);
    const { calls } = renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [item] }),
        ...answer('reassignException', { id: item.id, outcome: 'escalated' }, { exceptionId: item.id }),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Offer it round again' }));
    expect(calls).toContainEqual(
      expect.objectContaining({
        path: pathOf('reassignException', { exceptionId: item.id }),
        method: 'POST',
        body: { reoffer: true },
      }),
    );
    expect(
      await screen.findByText('There was nobody new to offer it to. It is still yours.'),
    ).toBeInTheDocument();
  });

  // The ask: Ben decides each quote left in draft, sending it or closing it.
  const unsentQuote: ExceptionItem = {
    ...held,
    id: 'quote_not_sent:version-1',
    reason: 'quote_not_sent',
    unsentQuote: {
      draftedAt: '2026-09-19T14:05:00.000Z',
      state: 'ready',
      totalPence: 9500,
      lines: [{ description: 'Put up three shelves', pence: 9500 }],
      openQuestions: ['Are the walls brick or plasterboard?'],
    },
  };
  const unsentAnswers = (item: ExceptionItem) => ({
    ...ME,
    ...answer('deskExceptions', { items: [item] }),
    ...answer('resolveException', { id: item.id, outcome: 'resolved' }, { exceptionId: item.id }),
  });

  it.each([
    ['Send quote', 'sent'],
    ['Close without sending', 'declined'],
  ])('shows a quote never sent with its price, and %s is Ben’s to press', async (label, resolution) => {
    const { calls } = renderApp({ answers: unsentAnswers(unsentQuote) });
    expect(
      await screen.findByText('This quote was drafted on 19 September and has not been sent.'),
    ).toBeVisible();
    expect(screen.getByText('Put up three shelves: £95.00')).toBeVisible();
    expect(screen.getByText('Are the walls brick or plasterboard?')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: label }));
    expect(calls.filter((call) => call.method === 'POST')).toEqual([
      expect.objectContaining({
        path: pathOf('resolveException', { exceptionId: unsentQuote.id }),
        body: { resolution },
      }),
    ]);
  });

  it.each([
    ['work_changed', 'The work changed after it was priced, so it cannot be sent as it is.'],
    // No vetted handyman fits the job, as the price writer judges it: Ben is told why there is no Send.
    [
      'nobody_fits',
      'No approved, insured handyman covers this job’s trades, accreditations and area, so nobody could be booked. It cannot be sent yet.',
    ],
  ] as const)('offers only Close for a quote that is %s, and says why', async (state, why) => {
    const stuck: ExceptionItem = {
      ...unsentQuote,
      unsentQuote: { ...unsentQuote.unsentQuote!, state },
    };
    renderApp({ answers: unsentAnswers(stuck) });
    expect(await screen.findByText(why)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Close without sending' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /send quote|try sending/i })).toBeNull();
  });

  it('says a quote’s link has not reached the customer when sending it fails', async () => {
    renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [unsentQuote] }),
        [pathOf('resolveException', { exceptionId: unsentQuote.id })]: refusal(502, 'send_failed'),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Send quote' }));
    expect(
      await screen.findByText('The link has not reached the customer. The card stays here until it does.'),
    ).toBeVisible();
  });

  it('says when a decision did not save', async () => {
    renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [outside] }),
        [pathOf('resolveException', { exceptionId: outside.id })]: refusal(500, 'internal'),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Keep the estimate' }));
    expect(await screen.findByText('It did not save.')).toBeInTheDocument();
  });

  it('shows a card with no job yet by its customer, and why the last refund did not go', async () => {
    const unsent: ExceptionItem = {
      id: 'message_unsent:turn-1',
      kind: 'message_unsent',
      job: null,
      customerName: 'Test Enquirer',
      since: minutesAgo(5),
      urgency: 40,
      assignee: 'desk',
      reason: 'delivery_failed',
    };
    const refund: ExceptionItem = {
      id: 'refund:refund-3',
      kind: 'refund',
      job: job(9, { title: 'Repaint the hall' }),
      customerName: 'Test Customer',
      since: minutesAgo(20),
      urgency: 80,
      assignee: 'desk',
      amountPence: 4_000,
      refundFailed: 'insufficient_funds',
    };
    const first = renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [refund] }) } });
    const [refundCard] = await findCards();
    expect(refundCard).toHaveTextContent('The last refund did not go through (insufficient funds).');
    first.unmount();
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [unsent] }) } });
    const [unsentCard] = await findCards();
    expect(unsentCard).toHaveTextContent('No job yet');
    expect(unsentCard).toHaveTextContent('For Test Enquirer');
    expect(within(unsentCard!).queryByRole('link')).toBeNull();
  });

  it('shows a refund above £250 as the founder’s, and lets the owner take it', async () => {
    const refund: ExceptionItem = {
      id: 'refund:refund-1',
      kind: 'refund',
      job: job(9, { title: 'Repaint the hall' }),
      customerName: 'Test Customer',
      since: minutesAgo(20),
      urgency: 80,
      assignee: 'founder',
      amountPence: 30_000,
    };
    const operatorView = renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [refund] }) } });
    const [card] = await findCards();
    expect(card).toHaveTextContent('With the founder');
    expect(card).toHaveTextContent('£300.00');
    expect(within(card!).queryByRole('button')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Repaint the hall' })).toBeInTheDocument();
    operatorView.unmount();

    renderApp({
      at: DESK_CARD,
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer('deskExceptions', { items: [refund] }),
        ...answer('reassignException', { id: refund.id, outcome: 'reassigned' }, { exceptionId: refund.id }),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Take it from the founder' }));
  });

  // Intent: HAO-1848's review, an extra payment above £250 is the founder's to give back or keep held,
  // with the same Keep it held the desk has, not only by taking the card first; the card says it is
  // theirs to decide, and handing it to the desk comes last.
  it('lets the founder keep an extra payment held past £250, as the desk can', async () => {
    const item: ExceptionItem = {
      id: 'refund:held:checkout-1',
      kind: 'refund',
      reason: 'duplicate_payment',
      job: job(9, { title: 'Repaint the hall' }),
      customerName: 'Test Customer',
      since: minutesAgo(20),
      urgency: 80,
      assignee: 'founder',
      amountPence: 30_000,
      held: true,
    };
    const { calls } = renderApp({
      at: DESK_CARD,
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer('deskExceptions', { items: [item] }),
        ...answer('resolveException', { id: item.id, outcome: 'resolved' }, { exceptionId: item.id }),
      },
    });
    expect(screen.queryByRole('button', { name: 'Refuse the refund' })).toBeNull();
    const keep = await screen.findByRole('button', { name: 'Keep it held' });
    expect(
      screen.getByText('Past £250 on the job it is the founder’s, so it is yours to decide.'),
    ).toBeVisible();
    expect(screen.queryByText(/you do not decide it/)).toBeNull();
    const choices = ['Refund the customer', 'Keep it held', 'Take it from the founder'];
    expect(
      screen
        .getAllByRole('button')
        .map((button) => button.textContent)
        .filter((name) => choices.includes(name ?? '')),
    ).toEqual(choices);
    await userEvent.click(keep);
    expect(calls.filter((call) => call.method === 'POST').map((call) => call.body)).toEqual([
      { resolution: 'declined' },
    ]);
  });

  it('closes a founder’s complaint only with what was done to put it right', async () => {
    const item: ExceptionItem = {
      id: 'complaint:complaint-9',
      kind: 'complaint',
      reason: 'complaint',
      job: job(8, { title: 'Fix the dripping kitchen tap' }),
      customerName: 'Test Customer',
      since: minutesAgo(15),
      urgency: 90,
      assignee: 'founder',
      refundedPence: 0,
    };
    const { calls } = renderApp({
      at: DESK_CARD,
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer('deskExceptions', { items: [item] }),
        ...answer('resolveException', { id: item.id, outcome: 'resolved' }, { exceptionId: item.id }),
      },
    });
    const close = await screen.findByRole('button', { name: 'Close, nothing sent' });
    expect(close).toBeDisabled();
    await userEvent.type(
      screen.getByLabelText('What you did to put it right (include any refund or return visit)'),
      'Return visit booked.',
    );
    await userEvent.click(close);
    expect(calls).toContainEqual(
      expect.objectContaining({ body: { resolution: 'cleared', note: 'Return visit booked.' } }),
    );
  });

  it('closes a complaint, or refunds it, and sends more than £250 to the founder', async () => {
    const item: ExceptionItem = {
      id: 'complaint:complaint-1',
      kind: 'complaint',
      reason: 'complaint',
      job: job(4, { title: 'Fix the dripping kitchen tap' }),
      customerName: 'Test Customer',
      since: minutesAgo(15),
      urgency: 90,
      assignee: 'desk',
      refundedPence: 0,
    };
    const { calls } = renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [item] }),
        ...answer('resolveException', { id: item.id, outcome: 'resolved' }, { exceptionId: item.id }),
      },
    });
    expect(await screen.findByRole('button', { name: 'Close, no refund' })).toBeDisabled();
    await userEvent.type(
      screen.getByLabelText('What you did to put it right (include any refund or return visit)'),
      'Booked a no-charge return visit for 8 October.',
    );
    expect(screen.getByRole('button', { name: 'Close, no refund' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Refund' })).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Refund, in pounds'), '40');
    await userEvent.click(screen.getByRole('button', { name: 'Refund' }));
    expect(calls).toContainEqual(
      expect.objectContaining({
        path: pathOf('resolveException', { exceptionId: item.id }),
        method: 'POST',
        body: {
          resolution: 'refunded',
          amountPence: 4_000,
          note: 'Booked a no-charge return visit for 8 October.',
        },
      }),
    );
    await userEvent.clear(screen.getByLabelText('Refund, in pounds'));
    await userEvent.type(screen.getByLabelText('Refund, in pounds'), '300');
    await userEvent.click(screen.getByRole('button', { name: 'Send to the founder' }));
    expect(calls).toContainEqual(
      expect.objectContaining({
        body: {
          resolution: 'refunded',
          amountPence: 30_000,
          note: 'Booked a no-charge return visit for 8 October.',
        },
      }),
    );
  });

  it('sends a refund that would take the job past £250 with what it has had back to the founder', async () => {
    const item: ExceptionItem = {
      id: 'complaint:complaint-2',
      kind: 'complaint',
      reason: 'complaint',
      job: job(5, { title: 'Fix the dripping kitchen tap' }),
      customerName: 'Test Customer',
      since: minutesAgo(15),
      urgency: 90,
      assignee: 'desk',
      refundedPence: 20_000,
    };
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [item] }) } });
    await userEvent.type(await screen.findByLabelText('Refund, in pounds'), '50');
    expect(screen.getByRole('button', { name: 'Refund' })).toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText('Refund, in pounds'));
    await userEvent.type(screen.getByLabelText('Refund, in pounds'), '100');
    expect(screen.getByRole('button', { name: 'Send to the founder' })).toBeInTheDocument();
  });

  // Intent: HAO-1848's review, a refund that may already have gone back closes only as refunded, for that
  // same amount; the first mate's call on the captain's refund choice, the close as handled another way is
  // offered only for a refund the provider refused, since any part of this one may still be made.
  it('holds a complaint whose refund may already have gone to that amount, offering only to refund it', async () => {
    const item: ExceptionItem = {
      id: 'complaint:complaint-3',
      kind: 'complaint',
      reason: 'complaint',
      job: job(6, { title: 'Fix the dripping kitchen tap' }),
      customerName: 'Test Customer',
      since: minutesAgo(15),
      urgency: 90,
      assignee: 'desk',
      refundedPence: 20_000,
      refundFailed: 'refund_pending',
      pendingPence: 10_000,
    };
    const { calls } = renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [item] }),
        ...answer('resolveException', { id: item.id, outcome: 'resolved' }, { exceptionId: item.id }),
      },
    });
    expect(await screen.findByText(/A refund of £100.00 may already have gone back/)).toBeInTheDocument();
    expect(screen.getByLabelText('Refund, in pounds')).toHaveValue('100.00');
    expect(screen.queryByRole('button', { name: 'Close, no refund' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close, handled another way' })).not.toBeInTheDocument();
    await userEvent.type(
      screen.getByLabelText('What you did to put it right (include any refund or return visit)'),
      'Return visit arranged.',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Refund' }));
    expect(calls).toContainEqual(
      expect.objectContaining({
        body: { resolution: 'refunded', amountPence: 10_000, note: 'Return visit arranged.' },
      }),
    );
  });

  // Intent: HAO-1848's review, a refund the payment provider refused says so, and the card offers only to
  // close it once Ben has refunded it another way: it is never asked for again.
  it.each([
    [
      'a complaint',
      {
        id: 'complaint:complaint-5',
        kind: 'complaint',
        reason: 'complaint',
        job: job(8, { title: 'Fix the dripping kitchen tap' }),
        customerName: 'Test Customer',
        since: minutesAgo(15),
        urgency: 90,
        assignee: 'desk',
        refundedPence: 0,
        refundFailed: 'insufficient_funds',
        pendingPence: 10_000,
      },
      { resolution: 'cleared', note: 'Paid back by bank transfer.' },
    ],
    [
      'a refund we owe because we cancelled',
      {
        id: 'refund:cancelled:job-9',
        kind: 'refund',
        job: job(9, { title: 'Re-grout the bathroom tiles' }),
        customerName: 'Test Customer',
        since: minutesAgo(8),
        urgency: 80,
        assignee: 'desk',
        amountPence: 10_000,
        refundFailed: 'refund_failed',
        pendingPence: 10_000,
        guarantee: true,
      },
      { resolution: 'cleared' },
    ],
  ] satisfies [string, ExceptionItem, Record<string, unknown>][])(
    'says the provider refused the refund on %s, offering only to close it as handled another way',
    async (_, item, closed) => {
      const { calls } = renderApp({
        answers: {
          ...ME,
          ...answer('deskExceptions', { items: [item] }),
          ...answer('resolveException', { id: item.id, outcome: 'resolved' }, { exceptionId: item.id }),
        },
      });
      expect(
        await screen.findByText(
          'The payment provider refused this refund of £100.00. Refund it another way, then close this card.',
        ),
      ).toBeInTheDocument();
      expect(screen.queryByText(/may already have gone back/)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Refund/ })).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Refund, in pounds')).not.toBeInTheDocument();
      if (item.kind === 'complaint')
        await userEvent.type(
          screen.getByLabelText('What you did to put it right (include any refund or return visit)'),
          'Paid back by bank transfer.',
        );
      await userEvent.click(screen.getByRole('button', { name: 'Close, handled another way' }));
      expect(calls.filter((call) => call.method === 'POST').map((call) => call.body)).toEqual([closed]);
    },
  );

  it('reads the queue again when a refund fails, so the amount it may have sent is shown at once', async () => {
    const item: ExceptionItem = {
      id: 'complaint:complaint-4',
      kind: 'complaint',
      reason: 'complaint',
      job: job(7, { title: 'Fix the dripping kitchen tap' }),
      customerName: 'Test Customer',
      since: minutesAgo(15),
      urgency: 90,
      assignee: 'desk',
      refundedPence: 0,
    };
    const answers = {
      ...ME,
      ...answer('deskExceptions', { items: [item] }),
      [pathOf('resolveException', { exceptionId: item.id })]: refusal(502, 'refund_failed'),
    };
    renderApp({ answers });
    await userEvent.type(await screen.findByLabelText('Refund, in pounds'), '100');
    await userEvent.type(
      screen.getByLabelText('What you did to put it right (include any refund or return visit)'),
      'Refund requested after review.',
    );
    // The provider may have sent it: the server now holds the card pending at that amount.
    Object.assign(
      answers,
      answer('deskExceptions', {
        items: [{ ...item, refundFailed: 'refund_pending', pendingPence: 10_000 }],
      }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Refund' }));
    expect(await screen.findByText(/A refund of £100.00 may already have gone back/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close, no refund' })).not.toBeInTheDocument();
  });

  // Intent: the captain's choice for the held payment refund release, refunds pause during an update; a
  // press then sends nothing, and Ben is told to try again shortly rather than that it did not save.
  it('says refunds are paused for an update when a press is answered so', async () => {
    const item: ExceptionItem = {
      id: 'refund:refund-6',
      kind: 'refund',
      job: job(10, { title: 'Hang three internal doors' }),
      customerName: 'Test Customer',
      since: minutesAgo(8),
      urgency: 80,
      assignee: 'desk',
      amountPence: 4_000,
    };
    renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [item] }),
        [pathOf('resolveException', { exceptionId: item.id })]: refusal(503, 'refunds_paused'),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Refund the customer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Refunds are paused while Handy updates. Nothing was sent: try again in a few minutes.',
    );
  });

  it('refunds or declines a refund that is Ben’s to decide', async () => {
    const item: ExceptionItem = {
      id: 'refund:refund-2',
      kind: 'refund',
      job: job(5, { title: 'Hang three internal doors' }),
      customerName: 'Test Customer',
      since: minutesAgo(8),
      urgency: 80,
      assignee: 'desk',
      amountPence: 4_000,
    };
    const { calls } = renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [item] }),
        ...answer('resolveException', { id: item.id, outcome: 'resolved' }, { exceptionId: item.id }),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Refund the customer' }));
    await userEvent.click(screen.getByRole('button', { name: 'Refuse the refund' }));
    expect(calls.filter((call) => call.method === 'POST').map((call) => call.body)).toEqual([
      { resolution: 'refunded' },
      { resolution: 'declined' },
    ]);
  });

  // Intent: HAO-453 review, a refund the Handy Guarantee owes because we cancelled goes back at any
  // amount, so Ben is offered only to refund it: no refusal, and no £250 limit.
  it('offers only to refund what we owe because we cancelled, at any amount', async () => {
    const item: ExceptionItem = {
      id: 'refund:cancelled:job-4',
      kind: 'refund',
      job: job(4, { title: 'Re-grout the bathroom tiles' }),
      customerName: 'Test Customer',
      since: minutesAgo(8),
      urgency: 80,
      assignee: 'desk',
      amountPence: 32_000,
      refundFailed: 'insufficient_funds',
      guarantee: true,
    };
    const { calls } = renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [item] }),
        ...answer('resolveException', { id: item.id, outcome: 'resolved' }, { exceptionId: item.id }),
      },
    });
    const [card] = await findCards();
    expect(card).toHaveTextContent(
      'We cancelled the job, so the Handy Guarantee gives back £320.00, what is left of what the customer paid.',
    );
    expect(card).toHaveTextContent('The last refund did not go through (insufficient funds).');
    expect(card).not.toHaveTextContent('£250');
    expect(within(card!).queryByRole('button', { name: 'Refuse the refund' })).toBeNull();
    await userEvent.click(within(card!).getByRole('button', { name: 'Refund the customer' }));
    expect(calls.filter((call) => call.method === 'POST').map((call) => call.body)).toEqual([
      { resolution: 'refunded' },
    ]);
  });

  // Intent: HAO-453 review, a refund we owe whose last try waited for an earlier refund on the job says
  // that try waited, not that it failed, nor that the earlier refund is still unsettled now.
  it('says the last try of a refund we owe waited for an earlier one, and that a retry gives back the rest', async () => {
    const item: ExceptionItem = {
      id: 'refund:cancelled:job-5',
      kind: 'refund',
      job: job(5, { title: 'Re-grout the bathroom tiles' }),
      customerName: 'Test Customer',
      since: minutesAgo(8),
      urgency: 80,
      assignee: 'desk',
      amountPence: 32_000,
      refundFailed: 'earlier_refund_outstanding',
      guarantee: true,
    };
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [item] }) } });
    const [card] = await findCards();
    expect(card).toHaveTextContent(
      'The last try waited for an earlier refund on this job that the payment provider had not settled. Trying again gives back only what is left.',
    );
    expect(card).not.toHaveTextContent('did not go through');
  });

  // Intent: HAO-1848, a refund we owe that the provider made only in part has that part posted and the
  // rest asked anew; a card left between the two says part went back, never that nothing was refunded.
  it('says part of the last refund we owe went back, and that a retry gives back the rest', async () => {
    const item: ExceptionItem = {
      id: 'refund:cancelled:job-6',
      kind: 'refund',
      job: job(6, { title: 'Re-grout the bathroom tiles' }),
      customerName: 'Test Customer',
      since: minutesAgo(8),
      urgency: 80,
      assignee: 'desk',
      amountPence: 32_000,
      refundFailed: 'refund_partial',
      guarantee: true,
    };
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [item] }) } });
    const [card] = await findCards();
    expect(card).toHaveTextContent(
      'Part of the last refund went back and is in the books. The rest did not go: trying again gives back only what is left.',
    );
    expect(card).not.toHaveTextContent('Nothing was refunded');
  });

  // Intent: HAO-453 review, a refund Ben chose whose last try waited for an earlier one asks for its
  // amount in full when tried again, so its card never promises that a retry gives back only the rest.
  it('says a retry of a refund Ben chose asks for its amount in full after waiting for an earlier one', async () => {
    const item: ExceptionItem = {
      id: 'refund:raised:job-8',
      kind: 'refund',
      job: job(8, { title: 'Re-grout the bathroom tiles' }),
      customerName: 'Test Customer',
      since: minutesAgo(8),
      urgency: 80,
      assignee: 'desk',
      amountPence: 5_000,
      reason: 'goodwill',
      refundFailed: 'earlier_refund_outstanding',
    };
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [item] }) } });
    const [card] = await findCards();
    expect(card).toHaveTextContent(
      'The last try waited for an earlier refund on this job that the payment provider had not settled. Trying again asks for the amount in full, and is refused if less than that is left to give back.',
    );
    expect(card).not.toHaveTextContent('gives back only what is left');
  });

  // Intent: HAO-453 review, once earlier refunds gave back everything paid, a refund we owe says nothing
  // is left and offers to close it, never a refund of nothing.
  it('says a refund we owe has nothing left once earlier refunds gave it all back', async () => {
    const item: ExceptionItem = {
      id: 'refund:cancelled:job-6',
      kind: 'refund',
      job: job(6, { title: 'Re-grout the bathroom tiles' }),
      customerName: 'Test Customer',
      since: minutesAgo(8),
      urgency: 80,
      assignee: 'desk',
      amountPence: 0,
      refundFailed: 'earlier_refund_outstanding',
      guarantee: true,
    };
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [item] }) } });
    const [card] = await findCards();
    expect(card).toHaveTextContent(
      'We cancelled the job. Earlier refunds have given back everything the customer paid, so nothing is left to give back.',
    );
    expect(card).not.toHaveTextContent('£0.00');
    expect(within(card!).getByRole('button', { name: 'Close it, nothing is left to refund' })).toBeVisible();
    expect(within(card!).queryByRole('button', { name: /^Refund/ })).toBeNull();
  });

  // Intent: HAO-453 review, money paid on an older scope that a refund gave back asks only for the scope
  // check, never for the money to be placed.
  it('says money paid on an older scope was refunded and only the scope needs checking', async () => {
    const item: ExceptionItem = {
      id: 'unallocated_payment:older-scope:job-7',
      kind: 'unallocated_payment',
      job: job(7, { title: 'Re-grout the bathroom tiles' }),
      customerName: 'Test Customer',
      since: minutesAgo(8),
      urgency: 60,
      assignee: 'desk',
      amountPence: 2_500,
      needsScopeReview: true,
      returned: true,
    };
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [item] }) } });
    const [card] = await findCards();
    expect(card).toHaveTextContent(
      '£25.00 arrived for a version of the quote whose scope has changed since. It has been refunded.',
    );
    expect(card).toHaveTextContent('Nothing is left to place. The quote’s scope still needs checking.');
    expect(card).not.toHaveTextContent('It needs placing');
  });

  it('opens a quote outside the limits on its own screen', async () => {
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [outside] }) } });
    expect(await screen.findByRole('link', { name: 'Open and decide' })).toHaveAttribute(
      'href',
      `/desk/item/${encodeURIComponent(outside.id)}`,
    );
  });
});

it('says one job is running fine, when there is one', () => {
  expect(runningFineLabel(1)).toBe('1 job is running fine and is not shown.');
  expect(runningFineLabel(37)).toBe('37 jobs are running fine and are not shown.');
});

it('shows a lead still waiting for a first human reply on the overview, and not one already answered', async () => {
  renderApp({
    answers: {
      ...ME,
      ...answer('deskExceptions', {
        items: [],
        leads: [
          {
            conversationId: '00000000-0000-4000-8000-000000000901',
            customerName: 'Test Waiting Lead',
            firstInboundAt: '2026-10-06T10:00:00Z',
            firstHumanContactAt: null,
            elapsedMinutes: 6,
            workingMinutes: 6,
            overdue: true,
          },
          {
            conversationId: '00000000-0000-4000-8000-000000000902',
            customerName: 'Test Contacted Lead',
            firstInboundAt: '2026-10-06T10:00:00Z',
            firstHumanContactAt: '2026-10-06T10:03:00Z',
            elapsedMinutes: 3,
            workingMinutes: 3,
            overdue: false,
          },
        ],
      }),
    },
    at: '/desk',
  });
  const lane = await screen.findByRole('region', { name: 'Waiting on you' });
  expect(await within(lane).findByText('Waiting for a first reply · 6 working minutes')).toBeInTheDocument();
  expect(within(lane).getByText('Overdue')).toBeInTheDocument();
  expect(within(lane).getByText('Test Waiting Lead')).toBeInTheDocument();
  expect(within(lane).queryByText('Test Contacted Lead')).toBeNull();
});

/** Plan change 5: a failed completion check's card offers what would get the job invoiced, and no close. */
describe('a failed completion check', () => {
  const handymanId = '10000000-0000-4000-8000-000000000021';
  const check = (
    failures: string[],
    completion: Partial<NonNullable<Extract<ExceptionItem, { kind: 'held' }>['completion']>> = {},
  ): ExceptionItem => ({
    ...held,
    id: 'completion_validation:job-8',
    reason: 'completion_validation_failed',
    customerName: 'Nora Example',
    completionFailures: failures,
    completionReason: failures.includes('customer_not_happy') ? 'The invented shelf is loose.' : null,
    completion: {
      invoiceDuePence: 14_000,
      refundablePence: 5_000,
      doneBy: { name: 'Ravi Example', at: minutesAgo(24 * 60) },
      handyman: { partyId: handymanId, name: 'Ravi Example', mobile: '+447700900456' },
      ...completion,
    },
  });
  const show = (item: ExceptionItem, extra: ReturnType<typeof answer> = {}) =>
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [item] }), ...extra } });
  const posted = (calls: { method: string; body?: unknown }[]) =>
    calls.filter((call) => call.method === 'POST').map((call) => call.body);
  const at = (item: ExceptionItem) => ({ exceptionId: item.id });

  it('shows an unhappy customer’s words and the invoice on hold, and asks the handyman', async () => {
    const item = check(['customer_not_happy']);
    const answers = {
      ...ME,
      ...answer('deskExceptions', { items: [item] }),
      ...answer('deskCompletionAction', { outcome: 'asked' }, at(item)),
    };
    const { calls } = renderApp({ answers });
    expect(await screen.findByText('The invented shelf is loose.')).toBeVisible();
    const [card] = cards();
    expect(within(card!).getByText('Not happy with the work')).toBeVisible();
    expect(within(card!).getByText('£140.00, on hold')).toBeVisible();
    expect(within(card!).getByText('Ravi, yesterday')).toBeVisible();
    expect(within(card!).getByText('Free for Nora')).toBeVisible();
    expect(within(card!).queryByRole('button', { name: /close|done/i })).toBeNull();
    // The card leaves the queue once he has asked, and its own screen still says what was done.
    Object.assign(answers, answer('deskExceptions', { items: [] }));
    await userEvent.click(within(card!).getByRole('button', { name: 'Ask Ravi to fix it' }));
    await waitFor(() => expect(cards()).toHaveLength(0));
    expect(screen.getByText('Ravi has been told. The invoice waits until Nora confirms.')).toBeVisible();
    expect(screen.queryByText('That is not on the list')).toBeNull();
    expect(posted(calls)).toEqual([{ action: 'ask_handyman' }]);
  });

  it('refunds from under More, up to what has been received', async () => {
    const item = check(['customer_not_happy']);
    const { calls } = show(item, answer('deskCompletionAction', { outcome: 'refunded' }, at(item)));
    await userEvent.click(await screen.findByText('More'));
    const refund = screen.getByRole('button', { name: 'Refund' });
    await userEvent.type(screen.getByLabelText('Refund, in pounds (up to £50.00)'), '60');
    await userEvent.selectOptions(screen.getByLabelText(/why the refund/i), 'quality');
    expect(refund).toBeDisabled();
    await userEvent.clear(screen.getByLabelText('Refund, in pounds (up to £50.00)'));
    await userEvent.type(screen.getByLabelText('Refund, in pounds (up to £50.00)'), '10');
    await userEvent.click(refund);
    expect(await screen.findByText('Refunded. The invoice stays the same and waits.')).toBeVisible();
    expect(posted(calls)).toEqual([{ action: 'refund', amountPence: 1000, reason: 'quality' }]);
  });

  it('makes Ben choose a handyman when nobody holds the unhappy job', async () => {
    const item: ExceptionItem = {
      ...check(['customer_not_happy'], { handyman: null }),
      handymen: [{ partyId: handymanId, name: 'Ravi Example' }],
    } as ExceptionItem;
    const { calls } = show(item, answer('deskCompletionAction', { outcome: 'asked' }, at(item)));
    const give = await screen.findByRole('button', { name: 'Give it to a handyman' });
    expect(give).toBeDisabled();
    await userEvent.selectOptions(screen.getByLabelText('Handyman'), handymanId);
    await userEvent.click(give);
    expect(
      await screen.findByText('Ravi has been told. The invoice waits until Nora confirms.'),
    ).toBeVisible();
    expect(posted(calls)).toEqual([{ action: 'ask_handyman', contractorPartyId: handymanId }]);
  });

  it('names missing photos, and answers Check it again on the card', async () => {
    asPhone();
    const failures = ['photo_after:task-1'];
    const item = check(failures);
    const { calls } = show(item, answer('deskCompletionAction', { outcome: 'checked', failures }, at(item)));
    expect(await screen.findByText('This job can’t be invoiced yet')).toBeVisible();
    const [card] = cards();
    expect(within(card!).getByText('Finish not checked')).toBeVisible();
    expect(within(card!).getByText('After photos')).toBeVisible();
    expect(within(card!).getByText('It goes by itself once the photos are in.')).toBeVisible();
    expect(within(card!).getByRole('link', { name: 'Call Ravi' })).toHaveAttribute(
      'href',
      'tel:+447700900456',
    );
    await userEvent.click(within(card!).getByRole('button', { name: 'Check it again' }));
    expect(
      await screen.findByText('Checked. The after photos are still missing, so the invoice waits.'),
    ).toBeVisible();
    expect(posted(calls)).toEqual([{ action: 'check' }]);
  });

  it('leaves the call to the handyman out at a computer', async () => {
    show(check(['photo_after:task-1']));
    expect(await screen.findByRole('button', { name: 'Check it again' })).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Call Ravi' })).not.toBeInTheDocument();
  });

  it('names the other card that holds a happy sign-off, and opens it', async () => {
    show(
      check(['open_exceptions'], {
        otherCard: { id: 'held:test_issue:job-8', kind: 'held', reason: 'test_issue' },
      }),
    );
    expect(await screen.findByText('Settle Nora’s other card first')).toBeVisible();
    const [card] = cards();
    expect(within(card!).getByText('Held by another card')).toBeVisible();
    expect(within(card!).getByText('Happy with it')).toBeVisible();
    expect(within(card!).getByText('Test issue')).toBeVisible();
    expect(within(card!).getByRole('link', { name: 'Open that card' })).toHaveAttribute(
      'href',
      '/desk/item/held%3Atest_issue%3Ajob-8',
    );
    expect(within(card!).queryByRole('button', { name: /close|done|check/i })).toBeNull();
  });
});

it('shows recovery request, evidence, role owner and missing acknowledgement, then submits an actual disposition', async () => {
  const item: ExceptionItem = {
    ...held,
    id: 'held:communication:delivery_unknown:source-1',
    reason: 'communication_delivery_unknown',
    reviewDueAt: '2026-10-06T11:30:00Z',
    recovery: {
      sourceId: 'source-1',
      failureKind: 'delivery_unknown',
      nextAction: 'reconcile_delivery',
      conversationId: '00000000-0000-4000-8000-000000000901',
      customerPartyId: '00000000-0000-4000-8000-000000000902',
      request: 'Can you repair my tap?',
      originalMessage: 'Can you repair my tap?',
      outgoingMessage: 'Simulated operator request for more details',
      outgoingStatus: 'delivered',
      reason: null,
      evidence: ['SyntheticProviderError'],
      attempts: 5,
      control: 'human',
      contactStopped: true,
      notification: 'not_recorded',
      acknowledgement: 'not_recorded',
    },
  };
  const { calls } = renderApp({
    answers: {
      ...ME,
      ...answer('deskExceptions', { items: [item] }),
      ...answer('resolveException', { id: item.id, outcome: 'resolved' }, { exceptionId: item.id }),
    },
  });
  expect(await screen.findByText('Can you repair my tap?')).toBeVisible();
  expect(screen.getByText('SyntheticProviderError')).toBeVisible();
  expect(screen.getByText('Attempts: 5')).toBeVisible();
  expect(screen.getByText('Stored outgoing status: delivered')).toBeVisible();
  expect(
    screen.getByText('Owner: Desk (role). Notification not recorded. Human acknowledgement not recorded.'),
  ).toBeVisible();
  expect(screen.getByText('Conversation control: human.')).toBeVisible();
  expect(screen.getByText('Customer asked to stop. Keep contact silent.')).toBeVisible();
  expect(screen.getByText('Record the actual disposition without contacting the customer')).toBeVisible();
  const done = screen.getByRole('button', { name: 'Close, nothing sent' });
  expect(done).toBeDisabled();
  await userEvent.type(
    screen.getByLabelText('How you settled it'),
    'Simulated review: STOP retained; no contact made.',
  );
  await userEvent.click(done);
  expect(calls).toContainEqual(
    expect.objectContaining({
      path: pathOf('resolveException', { exceptionId: item.id }),
      method: 'POST',
      body: { resolution: 'cleared', note: 'Simulated review: STOP retained; no contact made.' },
    }),
  );
});

it('labels the stall watch’s card as a customer waiting with no reply, and says why', async () => {
  const item: ExceptionItem = {
    ...held,
    id: 'held:communication:customer_waiting:00000000-0000-4000-8000-000000000910',
    reason: 'communication_customer_waiting',
    recovery: {
      sourceId: '00000000-0000-4000-8000-000000000910',
      failureKind: 'customer_waiting',
      nextAction: 'inspect_and_answer',
      failureCode: 'router_unattached',
      conversationId: '00000000-0000-4000-8000-000000000901',
      customerPartyId: '00000000-0000-4000-8000-000000000902',
      request: 'SW1A 1AA',
      originalMessage: 'SW1A 1AA',
      outgoingMessage: null,
      outgoingStatus: null,
      reason: 'No reply was sent and no card raised within 2 minutes. Last known reason: router unattached.',
      evidence: [],
      control: 'desk',
      contactStopped: false,
      notification: 'not_recorded',
      acknowledgement: 'not_recorded',
    },
  };
  renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [item] }) } });
  expect(await screen.findByText('Customer waiting: no reply sent')).toBeVisible();
  expect(screen.getByText('SW1A 1AA')).toBeVisible();
  expect(
    screen.getByText(
      'No reply was sent and no card raised within 2 minutes. Last known reason: router unattached.',
    ),
  ).toBeVisible();
});

it('labels a quote hidden by a change held for a person as frozen, with a customer waiting to book', async () => {
  const item: ExceptionItem = {
    ...held,
    id: 'held:communication:unresolved_hold:held_00000000-0000-4000-8000-000000000920',
    reason: 'quote_frozen',
    urgency: 80,
    recovery: {
      sourceId: 'held_00000000-0000-4000-8000-000000000920',
      failureKind: 'unresolved_hold',
      nextAction: 'inspect_and_answer',
      conversationId: '00000000-0000-4000-8000-000000000901',
      customerPartyId: '00000000-0000-4000-8000-000000000902',
      request: 'Could you take the old one away as well',
      originalMessage: 'Could you take the old one away as well',
      outgoingMessage: null,
      outgoingStatus: null,
      reason: null,
      evidence: [],
      control: 'desk',
      contactStopped: false,
      notification: 'not_recorded',
      acknowledgement: 'not_recorded',
    },
  };
  renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [item] }) } });
  expect(await screen.findByText('Quote frozen: customer waiting to book')).toBeVisible();
  expect(screen.getByText('Could you take the old one away as well')).toBeVisible();
  expect(
    screen.getByText(/Her quote is hidden from her page and she cannot pay until this is decided/),
  ).toBeVisible();
});

// Intent: the reported defect that cleared desk cards come back. One close settles every change the
// card stands for, so Ben reads them all on it first.
it('shows everything a close of the frozen-quote card settles', async () => {
  const item: ExceptionItem = {
    ...held,
    id: 'held:communication:unresolved_hold:held_00000000-0000-4000-8000-000000000921',
    reason: 'quote_frozen',
    urgency: 80,
    recovery: {
      sourceId: 'held_00000000-0000-4000-8000-000000000921',
      failureKind: 'unresolved_hold',
      nextAction: 'inspect_and_answer',
      conversationId: '00000000-0000-4000-8000-000000000901',
      customerPartyId: '00000000-0000-4000-8000-000000000902',
      request: 'Could you fit two blinds while you are here',
      alsoAsked: ['And can the blinds be white, not cream', 'A shelf as well'],
      originalMessage: 'Could you fit two blinds while you are here',
      outgoingMessage: null,
      outgoingStatus: null,
      reason: null,
      evidence: [],
      control: 'desk',
      contactStopped: false,
      notification: 'not_recorded',
      acknowledgement: 'not_recorded',
    },
  };
  renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [item] }) } });
  expect(
    await screen.findByText('Closing this card also settles what else she said about the work:'),
  ).toBeVisible();
  expect(screen.getByText('And can the blinds be white, not cream')).toBeVisible();
  expect(screen.getByText('A shelf as well')).toBeVisible();
});

describe('the ops console cards (WP9; PRD section 6 requirement 26)', () => {
  it('shows an escalation with what the router flagged, and offers no answer of its own', async () => {
    const item: ExceptionItem = {
      id: 'escalation:held-1',
      kind: 'escalation',
      reason: 'safety',
      escalations: ['safety', 'complaint'],
      conversationId: '00000000-0000-4000-8000-000000000903',
      job: null,
      customerName: 'Test Customer',
      since: minutesAgo(3),
      urgency: 95,
      assignee: 'desk',
    };
    renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [item] }),
        ...answer(
          'deskThread',
          {
            conversationId: item.conversationId!,
            jobId: null,
            control: 'desk',
            held: false,
            by: null,
            since: null,
            partyId: '00000000-0000-4000-8000-0000000000d4',
            stop: null,
            messages: [
              {
                id: 'turn-1',
                at: minutesAgo(3),
                direction: 'inbound',
                writer: { kind: 'customer', name: 'Test' },
                body: 'There is a gas smell in the kitchen.',
              },
            ],
          },
          { conversationId: item.conversationId! },
        ),
      },
    });
    expect(await screen.findByText('Sent to you first')).toBeVisible();
    expect(await screen.findByText('There is a gas smell in the kitchen.')).toBeVisible();
    expect(screen.getByText(/a safety matter, a complaint/)).toBeVisible();
    expect(screen.getByText(/Nothing more is sent until a person answers/)).toBeVisible();
  });

  // The founder, 24 Nov 2026: a refund handed to Ben is told apart from a complaint.
  it('labels a refund hand-over as a refund, a complaint hand-over as a complaint, and any other by its kind', async () => {
    const handedOver = (reason: 'refund' | 'complaint' | 'legal'): ExceptionItem => ({
      id: `escalation:${reason}-1`,
      kind: 'escalation',
      reason,
      escalations: [reason],
      conversationId: null,
      job: null,
      customerName: 'Test Customer',
      since: minutesAgo(3),
      urgency: reason === 'refund' ? 87 : 88,
      assignee: 'desk',
    });
    expect(exceptionLabel(handedOver('refund'))).toBe('Refund');
    expect(exceptionLabel(handedOver('complaint'))).toBe('Complaint');
    expect(exceptionLabel(handedOver('legal'))).toBe('Sent to you first');
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [handedOver('refund')] }) } });
    expect(await screen.findByText('Refund')).toBeVisible();
    expect(screen.getByText(/a refund asked for/)).toBeVisible();
    expect(screen.queryByText('Complaint')).toBeNull();
    expect(screen.queryByText(/a complaint/)).toBeNull();
  });

  it('shows a failed customer payment with its stage and amount', async () => {
    const item: ExceptionItem = {
      id: 'payment_failed:job-4:deposit',
      kind: 'payment_failed',
      stage: 'deposit',
      amountPence: 6_900,
      job: job(4),
      customerName: 'Test Customer',
      since: minutesAgo(10),
      urgency: 75,
      assignee: 'desk',
    };
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [item] }) } });
    expect(await screen.findByText(/deposit payment of £69.00 failed/)).toBeVisible();
    expect(screen.getByText(/The date they chose has been given back/)).toBeVisible();
  });

  it('shows a failed landlord plan month with its fee and that nothing is booked without asking', async () => {
    const item: ExceptionItem = {
      id: 'payment_failed:job-4:plan',
      kind: 'payment_failed',
      stage: 'plan',
      amountPence: 3_000,
      job: job(4),
      customerName: 'Test Customer',
      since: minutesAgo(10),
      urgency: 75,
      assignee: 'desk',
    };
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [item] }) } });
    expect(
      await screen.findByText(/monthly fee of £30.00 on the customer’s landlord plan was tried three times/),
    ).toBeVisible();
    expect(screen.getByText('Nothing is booked without asking them until it is paid.')).toBeVisible();
  });

  it('reverses the payout an anomaly is about, with a reason off the list', async () => {
    const payoutId = '7c5b0a8e-2f1d-4d8b-9a51-3e7f4c2b1a09';
    const item: ExceptionItem = {
      id: 'anomaly:refund_after_payout:job-5',
      kind: 'anomaly',
      check: 'refund_after_payout',
      expectedPence: 0,
      actualPence: 1_000,
      payoutId,
      job: job(5),
      customerName: 'Test Customer',
      since: minutesAgo(10),
      urgency: 70,
      assignee: 'desk',
    };
    const { calls } = renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [item] }),
        ...answer('deskReversePayout', { payoutId, reversed: true, netPence: 4_000 }, { payoutId }),
      },
    });
    expect(await screen.findByText(/had £10.00 back after the handyman was paid/)).toBeVisible();
    const reverse = screen.getByRole('button', { name: 'Reverse the payout' });
    expect(reverse).toBeDisabled();
    await userEvent.selectOptions(screen.getByLabelText('Why it is reversed'), 'job_refunded');
    await userEvent.click(reverse);
    expect(await screen.findByText('Payout reversed in the books.')).toBeVisible();
    expect(calls).toContainEqual(
      expect.objectContaining({
        path: pathOf('deskReversePayout', { payoutId }),
        body: { reason: 'job_refunded' },
      }),
    );
  });

  it('names whose payout an anomaly reverses, and asks again when the anomaly moves to another payout', async () => {
    const first = '7c5b0a8e-2f1d-4d8b-9a51-3e7f4c2b1a09';
    const second = '9d1e2f30-4b5c-4a6d-8e7f-0a1b2c3d4e5f';
    const anomaly = (payoutId: string, name: string): ExceptionItem => ({
      id: 'anomaly:refund_after_payout:job-5',
      kind: 'anomaly',
      check: 'refund_after_payout',
      expectedPence: 0,
      actualPence: 1_000,
      payoutId,
      payoutNetPence: 4_000,
      payoutHandymanName: name,
      job: job(5),
      customerName: 'Test Customer',
      since: minutesAgo(10),
      urgency: 70,
      assignee: 'desk',
    });
    const answers = {
      ...ME,
      ...answer('deskExceptions', { items: [anomaly(first, 'Joel Example')] }),
      ...answer(
        'deskReversePayout',
        { payoutId: first, reversed: true, netPence: 4_000 },
        { payoutId: first },
      ),
      ...answer(
        'deskReversePayout',
        { payoutId: second, reversed: true, netPence: 4_000 },
        { payoutId: second },
      ),
    };
    const { calls } = renderApp({ answers });
    const reversals = () => calls.filter((call) => call.method === 'POST' && call.path.endsWith('/reverse'));
    expect(await screen.findByText(/£40.00 payout to Joel Example out of the books/)).toBeVisible();
    await userEvent.selectOptions(screen.getByLabelText('Why it is reversed'), 'job_refunded');
    // The reversal is done; the same card now stands about the other handyman's payout of the same amount.
    Object.assign(answers, answer('deskExceptions', { items: [anomaly(second, 'Callum Example')] }));
    await userEvent.click(screen.getByRole('button', { name: 'Reverse the payout' }));
    expect(await screen.findByText(/£40.00 payout to Callum Example out of the books/)).toBeVisible();
    expect(screen.getByLabelText('Why it is reversed')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Reverse the payout' })).toBeDisabled();
    expect(screen.queryByText('Payout reversed in the books.')).toBeNull();
    // Only the first payout was reversed, with the first choice; the refresh sent nothing.
    expect(reversals().map((call) => [call.path, call.body])).toEqual([
      [pathOf('deskReversePayout', { payoutId: first }), { reason: 'job_refunded' }],
    ]);
    await userEvent.selectOptions(screen.getByLabelText('Why it is reversed'), 'wrong_amount');
    await userEvent.click(screen.getByRole('button', { name: 'Reverse the payout' }));
    await waitFor(() => expect(reversals()).toHaveLength(2));
    expect(reversals()[1]).toEqual(
      expect.objectContaining({
        path: pathOf('deskReversePayout', { payoutId: second }),
        body: { reason: 'wrong_amount' },
      }),
    );
  });

  it('sends the reason Ben picks with a complaint’s refund', async () => {
    const item: ExceptionItem = {
      id: 'complaint:complaint-9',
      kind: 'complaint',
      reason: 'complaint',
      job: job(6, { title: 'Fix the dripping kitchen tap' }),
      customerName: 'Test Customer',
      since: minutesAgo(15),
      urgency: 90,
      assignee: 'desk',
      refundedPence: 0,
    };
    const { calls } = renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [item] }),
        ...answer('resolveException', { id: item.id, outcome: 'resolved' }, { exceptionId: item.id }),
      },
    });
    await userEvent.type(await screen.findByLabelText('Refund, in pounds'), '40');
    await userEvent.selectOptions(screen.getByLabelText('Why the refund is given'), 'quality');
    await userEvent.type(
      screen.getByLabelText('What you did to put it right (include any refund or return visit)'),
      'Part refund for the finish.',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Refund' }));
    expect(calls).toContainEqual(
      expect.objectContaining({
        body: {
          resolution: 'refunded',
          amountPence: 4_000,
          note: 'Part refund for the finish.',
          refundReason: 'quality',
        },
      }),
    );
  });
});

it.each(['payment_failed', 'anomaly', 'held'] as const)(
  'shows the customer conversation next to takeover on a %s card',
  async (kind) => {
    const conversationId = '00000000-0000-4000-8000-000000000903';
    const base = {
      id: `${kind}:thread-test`,
      job: job(4),
      customerName: 'Test Customer',
      since: minutesAgo(10),
      urgency: 75,
      assignee: 'desk' as const,
    };
    const item: ExceptionItem =
      kind === 'payment_failed'
        ? { ...base, kind, stage: 'deposit', amountPence: 6900 }
        : kind === 'anomaly'
          ? { ...base, kind, check: 'refund_after_payout', expectedPence: 0, actualPence: 1000 }
          : { ...held, ...base };
    const thread = {
      conversationId,
      jobId: base.job.jobId,
      control: 'desk' as const,
      held: false,
      by: null,
      since: null,
      partyId: '00000000-0000-4000-8000-0000000000d4',
      stop: null,
    };
    renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [item] }),
        ...answer('deskJobThread', thread, { jobId: base.job.jobId }),
        ...answer(
          'deskThread',
          {
            ...thread,
            messages: [
              {
                id: 'turn-thread-test',
                at: minutesAgo(3),
                direction: 'inbound',
                writer: { kind: 'customer', name: 'Test' },
                body: 'Please explain the payment for my invented shelf job.',
              },
            ],
          },
          { conversationId },
        ),
      },
    });
    const conversation = await screen.findByRole('region', { name: 'Conversation' });
    expect(conversation).toHaveTextContent('Please explain the payment for my invented shelf job.');
    expect(screen.getByRole('button', { name: 'Take over' })).toBeVisible();
  },
);

it.each(['SMS', 'email'])(
  'shows a no-job %s enquiry’s conversation and takeover from the shared card ID',
  async (channel) => {
    const conversationId = '00000000-0000-4000-8000-000000000908';
    const item: ExceptionItem = {
      ...held,
      id: `held:email_attachment_inbox:${conversationId}`,
      job: null,
      conversationId,
      reason: 'email_attachment_inbox',
    };
    const body = `Please fix the invented cupboard hinge from my ${channel} enquiry.`;
    const thread = {
      conversationId,
      jobId: null,
      control: 'desk' as const,
      held: false,
      by: null,
      since: null,
      partyId: '00000000-0000-4000-8000-0000000000d4',
      stop: null,
    };
    const { calls } = renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [item] }),
        ...answer(
          'deskThread',
          {
            ...thread,
            messages: [
              {
                id: 'enquiry-turn',
                at: minutesAgo(3),
                direction: 'inbound',
                writer: { kind: 'customer', name: 'Test' },
                body,
              },
            ],
          },
          { conversationId },
        ),
        ...answer(
          'deskTakeThread',
          { ...thread, control: 'human', held: true, changed: true },
          { conversationId },
        ),
      },
    });
    expect(await screen.findByRole('region', { name: 'Conversation' })).toHaveTextContent(body);
    await userEvent.click(screen.getByRole('button', { name: 'Take over' }));
    expect(calls).toContainEqual(
      expect.objectContaining({ method: 'POST', path: pathOf('deskTakeThread', { conversationId }) }),
    );
  },
);

it.each([
  { closureProposed: true, label: 'Close the conversation', resolution: 'approved' },
  { closureProposed: true, label: 'Keep it open', resolution: 'declined' },
  // 17 Nov 2026: closing sends nothing; only the answer button asks the desk to reply.
  { closureProposed: false, label: 'Close, nothing sent', resolution: 'cleared' },
  { closureProposed: false, label: 'Send my answer to the customer', resolution: 'cleared', reply: true },
  { closureProposed: false, sendProposed: true, label: 'Release reply to customer', resolution: 'approved' },
  { closureProposed: false, sendProposed: true, label: 'Do not send it', resolution: 'declined' },
])(
  'submits $resolution for a recovery card with closureProposed=$closureProposed sendProposed=$sendProposed',
  async ({ closureProposed, sendProposed = false, label, resolution, reply }) => {
    const item: ExceptionItem = {
      ...held,
      reason: 'communication_unresolved_hold',
      recovery: {
        sourceId: 'source-closure',
        failureKind: 'unresolved_hold',
        nextAction: 'inspect_and_answer',
        conversationId: '00000000-0000-4000-8000-000000000901',
        customerPartyId: '00000000-0000-4000-8000-000000000902',
        request: 'Repair a gas boiler',
        originalMessage: null,
        outgoingMessage: null,
        outgoingStatus: null,
        reason: 'Ben must decide',
        evidence: [],
        control: 'desk',
        contactStopped: false,
        closureProposed,
        sendProposed,
        ...(sendProposed ? { outgoingMessage: 'Thanks. Is it a mixer tap with one lever?' } : {}),
        notification: 'not_recorded',
        acknowledgement: 'not_recorded',
      },
    };
    const { calls } = renderApp({
      answers: {
        ...ME,
        ...answer('deskExceptions', { items: [item] }),
        ...answer('resolveException', { id: item.id, outcome: 'resolved' }, { exceptionId: item.id }),
      },
    });
    const button = await screen.findByRole('button', { name: label });
    if (sendProposed && resolution === 'approved') expect(button).toBeEnabled();
    else expect(button).toBeDisabled();
    if (!closureProposed)
      expect(screen.queryByRole('button', { name: 'Close the conversation' })).not.toBeInTheDocument();
    if (!closureProposed && !sendProposed)
      expect(screen.queryByRole('button', { name: 'Keep it open' })).not.toBeInTheDocument();
    if (sendProposed)
      expect(
        screen.getByText('Outgoing message: Thanks. Is it a mixer tap with one lever?'),
      ).toBeInTheDocument();
    await userEvent.type(
      screen.getByLabelText(
        sendProposed
          ? 'A note (needed only to decline)'
          : closureProposed
            ? 'How you settled it'
            : 'How you settled it, or the answer to send',
      ),
      'Reviewed the proposal',
    );
    await userEvent.click(button);
    expect(calls).toContainEqual(
      expect.objectContaining({
        path: pathOf('resolveException', { exceptionId: item.id }),
        method: 'POST',
        body: { resolution, note: 'Reviewed the proposal', ...(reply ? { reply } : {}) },
      }),
    );
  },
);

it('approves a held reply with no note, and sends Ben’s changed words when he edits it', async () => {
  const item: ExceptionItem = {
    ...held,
    reason: 'communication_unresolved_hold',
    recovery: {
      sourceId: 'source-send',
      failureKind: 'unresolved_hold',
      nextAction: 'inspect_and_answer',
      conversationId: '00000000-0000-4000-8000-000000000901',
      customerPartyId: '00000000-0000-4000-8000-000000000902',
      request: 'My kitchen tap drips',
      originalMessage: null,
      outgoingMessage: 'Thanks. Is it a mixer tap with one lever?',
      outgoingStatus: null,
      reason: 'Ben approves it before it goes',
      evidence: [],
      control: 'desk',
      contactStopped: false,
      closureProposed: false,
      sendProposed: true,
      notification: 'not_recorded',
      acknowledgement: 'not_recorded',
    },
  };
  const { calls } = renderApp({
    answers: {
      ...ME,
      ...answer('deskExceptions', { items: [item] }),
      ...answer('resolveException', { id: item.id, outcome: 'resolved' }, { exceptionId: item.id }),
    },
  });
  const words = await screen.findByLabelText('Reply to send (change the words if you want to)');
  expect(words).toHaveValue('Thanks. Is it a mixer tap with one lever?');
  await userEvent.clear(words);
  expect(screen.getByRole('button', { name: 'Release reply to customer' })).toBeDisabled();
  await userEvent.type(words, 'Thanks. Is it a mixer tap?');
  await userEvent.click(screen.getByRole('button', { name: 'Release reply to customer' }));
  expect(calls).toContainEqual(
    expect.objectContaining({
      path: pathOf('resolveException', { exceptionId: item.id }),
      method: 'POST',
      body: { resolution: 'approved', editedBody: 'Thanks. Is it a mixer tap?' },
    }),
  );
});

// HAO-172: a held reply that goes by text says so before Ben presses, and a refused approval says why.
it.each([
  [
    'text_not_allowed',
    'Test has not written to us by text, so this reply cannot go by text. Nothing was sent.',
  ],
  [undefined, 'That cannot be sent from here. Nothing was sent.'],
])('holds a texted reply as written and says why approving it failed: %s', async (reason, said) => {
  const item: ExceptionItem = {
    ...held,
    reason: 'communication_unresolved_hold',
    recovery: {
      sourceId: 'source-text',
      failureKind: 'unresolved_hold',
      nextAction: 'inspect_and_answer',
      conversationId: '00000000-0000-4000-8000-000000000901',
      customerPartyId: '00000000-0000-4000-8000-000000000902',
      request: 'My kitchen tap drips',
      originalMessage: null,
      outgoingMessage: 'Thanks. Is it a mixer tap with one lever?',
      outgoingStatus: null,
      reason: 'Ben approves it before it goes',
      evidence: [],
      control: 'desk',
      contactStopped: false,
      closureProposed: false,
      sendProposed: true,
      sendChannel: 'sms',
      notification: 'not_recorded',
      acknowledgement: 'not_recorded',
    },
  };
  renderApp({
    answers: {
      ...ME,
      ...answer('deskExceptions', { items: [item] }),
      [pathOf('resolveException', { exceptionId: item.id })]: refusal(502, 'send_failed', reason),
    },
  });
  const words = await screen.findByRole('region', { name: 'Reply to send by text, as written' });
  expect(words).toHaveTextContent('Thanks. Is it a mixer tap with one lever?');
  expect(screen.queryByRole('textbox', { name: /Reply to send/ })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Release reply to customer' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(said);
});

it.each([
  ['Confirm no calls', 'confirm_opt_out'],
  ['Decline opt-out', 'decline_opt_out'],
])('opt-out workflow submits %s through the exception action', async (label, resolution) => {
  const item: ExceptionItem = {
    ...held,
    id: 'held:communication:unresolved_hold:confirm_opt_out:source',
    reason: 'communication_unresolved_hold',
    recovery: {
      sourceId: 'confirm_opt_out:source',
      failureKind: 'unresolved_hold',
      nextAction: 'inspect_and_answer',
      conversationId: '00000000-0000-4000-8000-000000000901',
      customerPartyId: '00000000-0000-4000-8000-000000000902',
      request: 'Synthetic contact preference',
      originalMessage: 'Synthetic contact preference',
      outgoingMessage: null,
      outgoingStatus: null,
      reason: null,
      evidence: [],
      control: 'human',
      contactStopped: false,
      notification: 'not_recorded',
      acknowledgement: 'not_recorded',
      communicationReview: {
        requiresConfirmation: true,
        sourceTurnIds: ['00000000-0000-4000-8000-000000000903'],
        proposedKind: 'call_only',
        confidence: 0.5,
        threshold: 0.9,
        previousControl: 'desk',
        previousRevision: 'contact.initial',
        reviewRevision: 'review-revision',
      },
    },
  };
  const { calls } = renderApp({
    answers: {
      ...ME,
      ...answer('deskExceptions', { items: [item] }),
      ...answer('resolveException', { id: item.id, outcome: 'resolved' }, { exceptionId: item.id }),
    },
  });
  expect(await screen.findByRole('button', { name: 'Confirm no calls' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Decline opt-out' })).toBeDisabled();
  await userEvent.type(screen.getByLabelText('How you settled it'), 'Synthetic source reviewed');
  await userEvent.click(screen.getByRole('button', { name: label }));
  expect(calls).toContainEqual(
    expect.objectContaining({
      path: pathOf('resolveException', { exceptionId: item.id }),
      method: 'POST',
      body: { resolution, note: 'Synthetic source reviewed' },
    }),
  );
});

it('shows the hard contribution floor and a cost review for an economics exception', async () => {
  const item: ExceptionItem = {
    id: 'quote_economics:quote-1',
    kind: 'held',
    reason: 'quote_economics',
    job: job(7),
    customerName: 'Test Customer',
    since: minutesAgo(5),
    urgency: 30,
    assignee: 'desk',
    economics: { contributionPence: 1500, netSalesPence: 10_000, variableCostsPence: 8500 },
  };
  renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [item] }) } });
  expect(await screen.findByText('Contribution: £15.00 after expected variable costs.')).toBeVisible();
  expect(screen.getByText(/both £20 and 20% contribution/)).toBeVisible();
  expect(screen.getByText('Review the scope, agreed costs and pricing configuration')).toBeVisible();
});

it('explains an economics notice that honors an existing commitment', async () => {
  const item: ExceptionItem = {
    id: 'quote_economics:legacy',
    kind: 'held',
    reason: 'quote_economics',
    job: job(7),
    customerName: 'Test Customer',
    since: minutesAgo(5),
    urgency: 30,
    assignee: 'desk',
    economics: {
      contributionPence: 1500,
      netSalesPence: 10_000,
      variableCostsPence: 8500,
      grandfathered: true,
    },
  };
  renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [item] }) } });
  expect(await screen.findByText(/existing price and agreed pay are being honored/)).toBeVisible();
  expect(screen.queryByText(/quote cannot be issued or paid/)).toBeNull();
});

/** A big price waiting for Ben ("Ben checks Handy's price first, then the link goes out"; ruling 159). */
const heldPrice: ExceptionItem = {
  ...held,
  id: 'held:quote_review:job-8',
  reason: 'quote_review',
  review: {
    versionId: '20000000-0000-4000-8000-000000000001',
    reasons: ['over_money_line', 'survey_needed'],
    totalPence: 61_200,
    lines: [
      { lineKey: 'line-1', description: 'Rehang the kitchen door', minutes: 220, pence: 30_600 },
      { lineKey: 'line-2', description: 'Rehang the bathroom door', minutes: 220, pence: 30_600 },
    ],
  },
};

it('shows a price to check with why it waits, and sends the price on screen', async () => {
  const { calls } = renderApp({
    answers: {
      ...ME,
      ...answer('deskExceptions', { items: [heldPrice] }),
      [`POST ${pathOf('resolveException', { exceptionId: heldPrice.id })}`]: {
        id: heldPrice.id,
        outcome: 'resolved',
      },
    },
  });
  expect(await screen.findByText('Price to check before it goes')).toBeVisible();
  expect(
    screen.getByText(
      'The customer would pay £612.00. Why it is checked: at or over the price check line, someone needs to see it first.',
    ),
  ).toBeVisible();
  expect(screen.getByText('Rehang the kitchen door: 3h 40m, £306.00')).toBeVisible();
  // "Remove Close, so Ben either sends or changes the price" (the founder's answer, 30 Nov 2026).
  expect(screen.queryByRole('button', { name: /^close/i })).toBeNull();
  expect(screen.queryByText(/send nothing/i)).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Send at £612.00' }));
  await waitFor(() =>
    expect(calls).toContainEqual(
      expect.objectContaining({
        method: 'POST',
        body: { resolution: 'approved', versionId: '20000000-0000-4000-8000-000000000001' },
      }),
    ),
  );
});

// Either-or quote lines: the price can wait for its option alone, so the card gives that figure too.
it('gives what an either-or price can come to beside the price it sends', async () => {
  const eitherOr: ExceptionItem = {
    ...heldPrice,
    review: {
      versionId: '20000000-0000-4000-8000-000000000001',
      reasons: ['over_money_line'],
      totalPence: 10_800,
      dearestTotalPence: 50_200,
      lines: [
        { lineKey: 'line-1', description: 'Rehang the kitchen door', minutes: 90, pence: 10_800 },
        { lineKey: 'line-2', description: 'Or: Replace the kitchen door', minutes: 440, pence: 50_200 },
      ],
    },
  };
  renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [eitherOr] }) } });
  expect(
    await screen.findByText(
      'The customer would pay £108.00, or up to £502.00 depending on the either-or choice. Why it is checked: at or over the price check line.',
    ),
  ).toBeVisible();
  expect(screen.getByRole('button', { name: 'Send at £108.00' })).toBeEnabled();
});

it('posts only what he changed on a held price, and only for the price on screen', async () => {
  const changePath = pathOf('deskHeldPriceChange', { exceptionId: heldPrice.id });
  const { calls } = renderApp({
    answers: {
      ...ME,
      ...answer('deskExceptions', { items: [heldPrice] }),
      [`POST ${changePath}`]: { versionId: '20000000-0000-4000-8000-000000000002', totalPence: 20_400 },
    },
  });
  await userEvent.click(await screen.findByText('Change the price'));
  const work = screen.getByRole('button', { name: 'Work out the new price' });
  expect(work).toBeDisabled();
  const minutes = screen.getByRole('spinbutton', { name: 'Minutes for Rehang the kitchen door' });
  await userEvent.clear(minutes);
  await userEvent.type(minutes, '150');
  await userEvent.click(screen.getByRole('checkbox', { name: 'Take off Rehang the bathroom door' }));
  await userEvent.click(work);
  await waitFor(() =>
    expect(calls).toContainEqual(
      expect.objectContaining({
        path: changePath,
        method: 'POST',
        body: {
          versionId: '20000000-0000-4000-8000-000000000001',
          lines: [
            { lineKey: 'line-1', minutes: 150 },
            { lineKey: 'line-2', remove: true },
          ],
        },
      }),
    ),
  );
  expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
});

// The intent: a visit's running-late and failed-pricing cards reach Ben saying which home they are for.
describe('a card about a home visit', () => {
  it('names the home, since there is no job, and leads Ben to the landlord', async () => {
    const landlordId = '00000000-0000-4000-8000-000000000c02';
    const late: ExceptionItem = {
      id: 'held:hold-late-visit',
      kind: 'held',
      job: null,
      customerName: 'Sam Tenant',
      since: minutesAgo(5),
      urgency: 30,
      assignee: 'desk',
      reason: 'late_visit',
      homeVisit: {
        visitId: '00000000-0000-4000-8000-000000000c01',
        landlordId,
        address: '14 Test Road, Beeston, NG9 2AB',
        day: '2026-10-06',
      },
    };
    renderApp({ answers: { ...ME, ...answer('deskExceptions', { items: [late] }) } });
    const [card] = await findCards();
    expect(
      within(card!).getByRole('link', { name: 'Home visit: 14 Test Road, Beeston, NG9 2AB' }),
    ).toHaveAttribute('href', `/desk/landlords/${landlordId}`);
    expect(card).toHaveTextContent(
      'The handyman is running late and may not be able to fit this home visit into today.',
    );
  });
});
