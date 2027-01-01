// @vitest-environment jsdom
/**
 * The approved desk layout (the card panels change): every card that needs Ben and every opened job
 * is read the same way, a label and the wait, what he decides, up to three facts, the thing itself,
 * its buttons, and the bar of Chat and More, with Call between them on a phone. One test a layout; no
 * stored word reaches the page.
 */
import {
  API_ROUTES,
  type DeskHomeView,
  type ExceptionItem,
  type HomeHandyman,
  type JobSheet,
} from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import {
  deskHandyman,
  emptyDeskHome,
  job,
  meAs,
  minutesAgo,
  sheet,
  unassigned,
  uuid,
} from '../test/fixtures';
import { answer, asPhone, renderApp, type Answers } from '../test/harness';

const base = {
  job: job(7, { title: 'Repair the garden fence', area: 'Nottingham NG2' }),
  customerName: 'Priya Example',
  since: minutesAgo(90),
  urgency: 50,
  assignee: 'desk' as const,
};
const held = (
  reason: string,
  over: Partial<Extract<ExceptionItem, { kind: 'held' }>> = {},
): ExceptionItem => ({
  ...base,
  id: `held:${reason}`,
  kind: 'held',
  reason,
  ...over,
});

const ravi: HomeHandyman = {
  partyId: uuid(901),
  name: 'Ravi Example',
  week: ['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09'].map((day, index) => ({
    day,
    am: index === 2,
    pm: index === 2,
    off: index === 4,
  })) as HomeHandyman['week'],
  bookedPercent: 20,
  bookedPence: 0,
  customers: [],
};

const booked: Partial<JobSheet> = {
  job: job(7, { title: 'Repair the garden fence', stage: 'scheduled', area: 'Nottingham NG2' }),
  lead: { partyId: uuid(901), name: 'Ravi Example', assignedAt: minutesAgo(200) },
  booking: { days: ['2026-11-10'], slot: 'am', movable: true, dayMovable: true, move: null },
  desk: { versions: [], quote: null, paidPence: 4900, refundedPence: 0, leftPence: 37100 },
};

const sheetOf = (over: Partial<JobSheet> = booked) =>
  answer('jobSheet', sheet({ viewer: 'desk', ...over }), { jobId: uuid(7) });

function open(
  items: ExceptionItem[],
  more: Answers = {},
  home: DeskHomeView = emptyDeskHome({ team: [ravi] }),
) {
  return renderApp({
    at: '/desk',
    answers: {
      ...answer('me', meAs('operator', 'Test Operator')),
      ...answer('deskExceptions', { items }),
      ...answer('deskHome', home),
      ...answer('settingProposals', { proposals: [] }),
      ...sheetOf(),
      ...more,
    },
  });
}

const needs = () => screen.findByRole('region', { name: 'Needs you' });
const text = (root: Element, selector: string) =>
  [...root.querySelectorAll(selector)].map((node) => node.textContent);
const facts = (card: Element) =>
  [...card.querySelectorAll('.dp-facts > div')].map(
    (row) => `${row.querySelector('dt')!.textContent}: ${row.querySelector('dd')!.textContent}`,
  );
const buttons = (card: Element) => text(card, '.dp-buttons :is(button, a)');
const bar = (card: Element) => text(card, '.dp-bar :is(button, a)');
const label = (card: Element) => card.querySelector('.hb-card-meta .hb-chip')!.textContent;
const decision = (card: Element) => card.querySelector('.dp-decision')!.textContent;
/** A stored word is lower case joined by underscores, or a dotted event name. */
const RAW = /[a-z]+_[a-z_]+|\b[a-z]+\.[a-z]+_[a-z]+\b/;

/** The card once its reads have answered. */
async function settled(expected: string[]) {
  const card = await needs();
  await expect.poll(() => facts(card)).toEqual(expected);
  expect(card.textContent).not.toMatch(RAW);
  return card;
}

describe('the cards that need Ben, one layout each', () => {
  // The ask: a card under a minute old reads "just now", never "now ago".
  it('a card under a minute old: just now as its wait and as the time of the call', async () => {
    open([held('call_handoff_failed', { since: minutesAgo(0) })]);
    const card = await settled(['Call: just now', 'Why: It failed to send']);
    expect(card.querySelector('.hb-card-meta .hb-mono')).toHaveTextContent(/^just now$/);
  });

  it('a reply to approve: the wait and who holds the job, their words, the reply, send or not', async () => {
    open([
      held('customer_waiting', {
        recovery: {
          sourceId: 'turn:fence',
          failureKind: 'customer_waiting',
          nextAction: 'inspect_and_answer',
          conversationId: uuid(61),
          customerPartyId: uuid(500),
          request: 'Can the new panel match the others?',
          originalMessage: 'The old panel is green. Will the new one look the same?',
          outgoingMessage: 'Yes, we will match them.',
          outgoingStatus: null,
          reason: null,
          evidence: [],
          control: 'desk',
          contactStopped: false,
          sendProposed: true,
          notification: 'not_recorded',
          acknowledgement: 'not_recorded',
        },
      }),
    ]);
    const card = await settled(['Waiting: 1h', 'Handyman: Ravi Example']);
    expect(label(card)).toBe('Reply to approve');
    expect(card.querySelector('.hb-card-meta .hb-mono')).toHaveTextContent('1h');
    expect(card.querySelector('.hb-card-title')).toHaveTextContent('Priya Example · Nottingham NG2');
    expect(decision(card)).toBe('Send this reply?');
    const wrote = within(card).getByRole('region', { name: 'Priya wrote' });
    expect(wrote).toHaveTextContent('The old panel is green. Will the new one look the same?');
    expect(wrote).toHaveTextContent('Can the new panel match the others?');
    expect(within(card).getByRole('textbox', { name: /Reply to send/ })).toHaveValue(
      'Yes, we will match them.',
    );
    expect(buttons(card)).toEqual(['Send reply', 'Don’t send it']);
    expect(bar(card)).toEqual(['Chat', 'More']);
  });

  // Closing a frozen quote's card settles every change held on it, so the card lists them first.
  it('a quote on hold: what they said, and the other things closing the card settles', async () => {
    open([
      held('quote_frozen', {
        recovery: {
          sourceId: 'turn:fence',
          failureKind: 'unresolved_hold',
          nextAction: 'inspect_and_answer',
          conversationId: uuid(61),
          customerPartyId: uuid(500),
          request: 'Can you add the side gate as well?',
          alsoAsked: ['And paint the new panels.'],
          originalMessage: null,
          outgoingMessage: null,
          outgoingStatus: null,
          reason: null,
          evidence: [],
          control: 'desk',
          contactStopped: false,
          sendProposed: false,
          notification: 'not_recorded',
          acknowledgement: 'not_recorded',
        },
      }),
    ]);
    const card = await settled(['Quote: Hidden', 'Priya can pay: Not until you decide']);
    expect(decision(card)).toBe('Does this change the work?');
    const wrote = within(card).getByRole('region', { name: 'Priya wrote' });
    expect(wrote).toHaveTextContent('Can you add the side gate as well?');
    expect(wrote).toHaveTextContent('Closing this card also settlesAnd paint the new panels.');
  });

  // The goals: "gas work is never priced, Ben is told at once", and "Extra work whose words name
  // asbestos is never priced by Handy: Ben has it".
  it.each([
    [
      'gas' as const,
      'They’ve asked if I can replace the gas valve while I’m here.',
      'Gas work: what happens now?',
      'It names gas work, which Handy never prices: it needs a Gas Safe registered engineer.',
    ],
    [
      'asbestos' as const,
      'The panel over the cupboard’s cracked. It looks like old asbestos board to me.',
      'Asbestos: what happens now?',
      'It names asbestos, which Handy never prices: it needs an asbestos specialist.',
    ],
  ])('%s found on site says so on the card, and asks no price', async (reason, description, asks, why) => {
    open([
      {
        ...base,
        id: `found_work:${uuid(881)}`,
        kind: 'found_work',
        reason,
        handymanName: 'Ravi Example',
        description,
        video: null,
        videoWords: null,
        questions: [],
        agreed: [],
        removeLineKeys: [],
        photos: [],
        estimate: [],
      },
    ]);
    const card = await settled(['Found by: Ravi Example', 'Handy’s estimate: No price']);
    expect(decision(card)).toBe(asks);
    expect(within(card).getByRole('region', { name: 'What was found' })).toHaveTextContent(why);
  });

  // Filmed work may take agreed work off as well as add to it; neither reads as having no price.
  it('extra work that takes agreed work off is not shown as unpriced', async () => {
    open([
      {
        ...base,
        id: `found_work:${uuid(880)}`,
        kind: 'found_work',
        reason: 'checks',
        handymanName: 'Ravi Example',
        description: 'The second panel is sound and can stay.',
        video: null,
        videoWords: null,
        questions: [],
        agreed: [
          { lineKey: 'line_1', title: 'Replace the first panel', pricePence: 21000 },
          { lineKey: 'line_2', title: 'Replace the second panel', pricePence: 21000 },
        ],
        removeLineKeys: ['line_2'],
        photos: [],
        estimate: [],
      },
    ]);
    const card = await settled(['Found by: Ravi Example', 'Handy’s estimate: Changes agreed work']);
    expect(decision(card)).toBe('What should this change cost?');
    expect(within(card).getByRole('region', { name: 'What was found' })).toHaveTextContent(
      'Take off: Replace the second panel',
    );
  });

  it('a call to make: when they rang, by when, what they sent, ring from a phone or say it is done', async () => {
    asPhone();
    const { calls } = open(
      [
        held('call_task', {
          since: minutesAgo(20),
          callTask: {
            dueAt: '2026-10-06T11:00:00.000Z',
            outOfHours: false,
            mediaCount: 0,
            formFields: [],
            conversationId: uuid(61),
            customerPartyId: uuid(500),
            contact: [{ kind: 'phone', value: '+447700900123' }],
            message: 'The gate will not shut.',
            media: [],
          },
        }),
      ],
      answer(
        'deskLeadCall',
        { bridgeId: uuid(77), status: 'ringing_assignee' },
        { conversationId: uuid(61) },
      ),
    );
    const card = await settled([
      'Rang: 20 min ago',
      'Ring by: Tue 6 Oct, 12:00',
      'Job: Repair the garden fence',
    ]);
    expect(label(card)).toBe('Ring them');
    expect(decision(card)).toBe('Ring Priya back');
    expect(within(card).getByRole('region', { name: 'What they sent' })).toHaveTextContent(
      'The gate will not shut.',
    );
    expect(buttons(card)).toEqual(['Call Priya', 'Done, I rang']);
    await userEvent.click(within(card).getByRole('button', { name: 'Call Priya' }));
    expect(calls).toContainEqual(
      expect.objectContaining({ path: API_ROUTES.deskLeadCall.path.replace(':conversationId', uuid(61)) }),
    );
  });

  it('a price to check: the total, the work, why it is checked, and Handy’s lines', async () => {
    open([
      held('quote_review', {
        review: {
          versionId: uuid(88),
          reasons: ['over_money_line'],
          totalPence: 42000,
          lines: [{ lineKey: 'panel', description: 'Replace two fence panels', minutes: 180, pence: 42000 }],
        },
      }),
    ]);
    const card = await settled([
      'Total: £420.00',
      'Work: 3h',
      'Checked because: at or over the price check line',
    ]);
    expect(label(card)).toBe('Price to check');
    expect(decision(card)).toBe('Send this price?');
    expect(within(card).getByRole('region', { name: 'Handy’s price' })).toHaveTextContent(
      'Replace two fence panels£420.00',
    );
    expect(buttons(card)).toEqual(['Send at £420.00']);
    expect(within(card).getByText('Change the price')).toBeVisible();
  });

  // Change 2 of the approved landlord plan (tenant repairs): the price goes to the landlord, who
  // alone is spoken to about the money.
  it('a price sent on a tenant’s repair is answered with the landlord it goes to', async () => {
    const item = held('quote_review', {
      customerName: 'Maya Example',
      payerName: 'Priya Example',
      review: {
        versionId: uuid(88),
        reasons: ['over_money_line'],
        totalPence: 42000,
        lines: [{ lineKey: 'panel', description: 'Replace two fence panels', minutes: 180, pence: 42000 }],
      },
    });
    open([item], answer('resolveException', { id: item.id, outcome: 'resolved' }, { exceptionId: item.id }));
    await userEvent.click(await screen.findByRole('button', { name: 'Send at £420.00' }));
    expect(await screen.findByText('The quote is on its way to Priya.')).toBeVisible();
  });

  it('a new total below what was paid on a tenant’s repair: the landlord, and no way to the tenant', async () => {
    open([
      {
        ...base,
        id: `below_paid:${uuid(5)}`,
        kind: 'below_paid',
        customerName: 'Maya Example',
        payerName: 'Priya Example',
        proposedTotalPence: 3000,
        paidPence: 4900,
      },
    ]);
    const card = await settled(['New total: £30.00', 'Paid: £49.00', 'Accepted: No']);
    expect(decision(card)).toBe('Settle the new total with Priya');
    expect(buttons(card)).toEqual(['Close, it is settled']);
  });

  it('a price still awaited on a tenant’s repair offers no words about it in the tenant’s chat', async () => {
    open([
      held('quote_wait', {
        customerName: 'Maya Example',
        payerName: 'Priya Example',
        quoteWait: { waitingSince: minutesAgo(95) },
      }),
    ]);
    const card = await needs();
    await expect.poll(() => buttons(card)).toEqual(['Make the quote', 'Close, nothing sent']);
  });

  it('a paid job nobody took: what is paid, the day, how long, who is free, give or offer again', async () => {
    const full: HomeHandyman = {
      ...ravi,
      partyId: uuid(902),
      name: 'Sam Example',
      week: ravi.week.map((day) => ({ ...day, am: true, pm: true })),
    };
    open(
      [{ ...unassigned(7, 120, [], 'unclaimed'), customerName: 'Priya Example' }],
      {},
      emptyDeskHome({ team: [full, ravi] }),
    );
    const card = await settled(['Paid: £49.00', 'Day: Tue 10 Nov, morning', 'Up for grabs: 2h']);
    expect(label(card)).toBe('Paid, nobody took it');
    expect(decision(card)).toBe('Who should do this?');
    expect(within(card).getByRole('region', { name: 'Free this week' })).toHaveTextContent(
      'Ravi ExampleTue, Thu',
    );
    expect(within(card).getByRole('region', { name: 'Free this week' })).not.toHaveTextContent('Sam');
    expect(buttons(card)).toEqual(['Give it to this handyman', 'Offer it round again']);
  });

  // The approved plan's unhappy finish card, in this layout: no close, and its refund under More.
  it('an unhappy finish: the invoice on hold, their words, ask the handyman or them, refund under More', async () => {
    const item = held('completion_validation_failed', {
      completionFailures: ['customer_not_happy'],
      completionReason: 'The new panel is loose.',
      completion: {
        invoiceDuePence: 37_100,
        refundablePence: 4900,
        doneBy: { name: 'Ravi Example', at: minutesAgo(24 * 60) },
        handyman: { partyId: uuid(901), name: 'Ravi Example', mobile: '+447700900456' },
      },
    });
    const answers: Answers = answer('deskCompletionAction', { outcome: 'asked' }, { exceptionId: item.id });
    const { calls } = open([item], answers);
    const card = await settled([
      'Invoice: £371.00, on hold',
      'Done by: Ravi, yesterday',
      'To put right: Free for Priya',
    ]);
    expect(label(card)).toBe('Not happy with the work');
    expect(decision(card)).toBe('Put this right with Priya');
    expect(within(card).getByRole('region', { name: 'Priya wrote' })).toHaveTextContent(
      'The new panel is loose.',
    );
    expect(within(card).getByRole('region', { name: 'What happens to the invoice' })).toHaveTextContent(
      'Ask Ravi to fix itIt waitsPriya confirmsIt goes by itselfRefundIt stays the same and waits',
    );
    expect(buttons(card)).toEqual(['Ask Ravi to fix it', 'Ask Priya to confirm']);
    await userEvent.click(within(card).getByRole('button', { name: 'More' }));
    expect(within(card).getByText('Open a complaint', { selector: 'summary' })).toBeVisible();
    expect(within(card).queryByText('Ask for a refund')).toBeNull();
    await userEvent.click(within(card).getByText('Refund money already paid'));
    expect(within(card).getByLabelText('Refund, in pounds (up to £49.00)')).toBeVisible();
    await userEvent.click(within(card).getByRole('button', { name: 'Ask Ravi to fix it' }));
    expect(
      await within(card).findByText('Ravi has been told. The invoice waits until Priya confirms.'),
    ).toBeVisible();
    expect(calls.filter((call) => call.method === 'POST').map((call) => call.body)).toEqual([
      { action: 'ask_handyman' },
    ]);
  });

  // Change 2 of the approved landlord plan (tenant repairs): the landlord pays and confirms the work,
  // and what is written in the card's chat goes to the tenant.
  it('an unhappy finish on a tenant’s repair: the landlord’s words and confirming, by their name', async () => {
    open([
      held('completion_validation_failed', {
        customerName: 'Maya Example',
        payerName: 'Priya Example',
        completionFailures: ['customer_not_happy'],
        completionReason: 'The new panel is loose.',
        completion: {
          invoiceDuePence: 37_100,
          refundablePence: 4900,
          doneBy: { name: 'Ravi Example', at: minutesAgo(24 * 60) },
          handyman: { partyId: uuid(901), name: 'Ravi Example', mobile: '+447700900456' },
        },
      }),
    ]);
    const card = await settled([
      'Invoice: £371.00, on hold',
      'Done by: Ravi, yesterday',
      'To put right: Free for Priya',
    ]);
    expect(decision(card)).toBe('Put this right with Priya');
    expect(card).toHaveTextContent('Priya wrote');
    expect(card).toHaveTextContent('Priya confirms');
    expect(buttons(card)).toEqual(['Ask Ravi to fix it']);
  });

  it('a failed payment on a tenant’s repair: whose payment, and no ask written to the tenant', async () => {
    open([
      {
        ...base,
        id: `payment_failed:${uuid(4)}`,
        kind: 'payment_failed',
        customerName: 'Maya Example',
        payerName: 'Priya Example',
        stage: 'deposit',
        amountPence: 4900,
      },
    ]);
    const card = await needs();
    await expect.poll(() => decision(card)).toBe('Priya’s payment failed');
    expect(buttons(card).join()).not.toContain('pay again');
  });

  // A handyman is rung from a phone only in this layout, so at a computer the check is the one button.
  it('an unchecked finish: what is missing and check it again', async () => {
    open([
      held('completion_validation_failed', {
        completionFailures: ['photo_after:panel'],
        completion: {
          invoiceDuePence: 37_100,
          refundablePence: 4900,
          doneBy: { name: 'Ravi Example', at: minutesAgo(24 * 60) },
          handyman: { partyId: uuid(901), name: 'Ravi Example', mobile: '+447700900456' },
        },
      }),
    ]);
    const card = await settled([
      'Done by: Ravi, yesterday',
      'Missing: After photos',
      'Invoice: £371.00, on hold',
    ]);
    expect(label(card)).toBe('Finish not checked');
    expect(decision(card)).toBe('This job can’t be invoiced yet');
    expect(within(card).getByRole('region', { name: 'What happens to the invoice' })).toHaveTextContent(
      'It goes by itself once the photos are in.',
    );
    expect(buttons(card)).toEqual(['Check it again']);
  });

  it('a booked day now shut: the booking and with whom, move it or he still goes', async () => {
    open([held('date_clash')]);
    const card = await settled(['Booked: Tue 10 Nov, morning', 'With: Ravi Example']);
    expect(label(card)).toBe('Booked day shut');
    expect(decision(card)).toBe('Ravi is off on the booked day');
    expect(buttons(card)).toEqual(['Ravi will still go']);
    await userEvent.click(within(card).getByRole('button', { name: 'More' }));
    expect(within(card).getByText('Move the booking')).toBeVisible();
  });

  // The production error sweep's err-000630cb: Call on a desk card about a job went through the
  // handyman's own button, which was refused while he held no Handy number. Ben's Call is his own call.
  it('a booked day now shut, on a phone: Call rings the customer through Ben, not the handyman', async () => {
    asPhone();
    const { calls } = open(
      [held('date_clash')],
      answer('deskJobCall', { bridgeId: uuid(77), status: 'ringing_assignee' }, { jobId: uuid(7) }),
    );
    const card = await settled(['Booked: Tue 10 Nov, morning', 'With: Ravi Example']);
    await userEvent.click(within(card).getByRole('button', { name: 'Call' }));
    expect(await within(card).findByRole('status')).toHaveTextContent(
      'Calling Priya through the Handy number.',
    );
    expect(calls.filter((call) => call.method === 'POST').map((call) => call.path)).toEqual([
      API_ROUTES.deskJobCall.path.replace(':jobId', uuid(7)),
    ]);
  });

  it('a complaint: what is paid and refunded, who did it, the refund and the close', async () => {
    open([{ ...base, id: `complaint:${uuid(1)}`, kind: 'complaint', reason: 'complaint', refundedPence: 0 }]);
    const card = await settled(['Paid: £49.00', 'Refunded: £0.00', 'Done by: Ravi Example']);
    expect(label(card)).toBe('Complaint');
    expect(decision(card)).toBe('Put this right with Priya');
    expect(buttons(card)).toEqual(['Close, no refund']);
    await userEvent.type(within(card).getByRole('textbox', { name: 'Refund, in pounds' }), '45');
    expect(buttons(card)).toEqual(['Refund £45.00', 'Close, no refund']);
  });

  // Intent: HAO-453 review, a refund the Handy Guarantee owes is worked out again when it is pressed,
  // so the card shows what is owed now and its press names no amount it may no longer give back.
  it('a refund we owe because we cancelled: what is owed, and its press answered without an amount', async () => {
    const item: ExceptionItem = {
      ...base,
      id: `refund:${uuid(4)}`,
      kind: 'refund',
      reason: 'cancelled',
      amountPence: 4900,
      guarantee: true,
    };
    open([item], answer('resolveException', { id: item.id, outcome: 'resolved' }, { exceptionId: item.id }));
    const card = await settled(['Owed: £49.00', 'Paid: £49.00', 'With: You']);
    await userEvent.click(within(card).getByRole('button', { name: 'Refund £49.00' }));
    expect(
      await screen.findByText('What was left of what Priya paid is going back to their card.'),
    ).toBeVisible();
  });

  // Intent: HAO-453 review, a refund we owe with nothing left, earlier refunds having given it all back,
  // is closed by its press, which is named for that and says nothing went back.
  it('a refund we owe with nothing left: closed, never a refund of nothing', async () => {
    const item: ExceptionItem = {
      ...base,
      id: `refund:${uuid(5)}`,
      kind: 'refund',
      reason: 'cancelled',
      amountPence: 0,
      guarantee: true,
    };
    open([item], answer('resolveException', { id: item.id, outcome: 'resolved' }, { exceptionId: item.id }));
    const card = await settled(['Owed: £0.00', 'Paid: £49.00', 'With: You']);
    expect(decision(card)).toBe('Nothing is left to give back to Priya');
    expect(buttons(card)).not.toContain('Refund £0.00');
    await userEvent.click(within(card).getByRole('button', { name: 'Close it, nothing is left to refund' }));
    expect(
      await screen.findByText('Nothing was left of what Priya paid to give back. It is off your list.'),
    ).toBeVisible();
  });

  // Intent: HAO-1848 and its review: Ben gives back an extra payment on a job already paid, or
  // keeps it held, and the line after his press says what the server did with the money, including
  // handing it to the founder unrefunded when earlier refunds take the job past his limit.
  it.each([
    [
      'Refund £49.00',
      { outcome: 'resolved', heldPayment: 'refunded' },
      '£49.00 is on its way back to Priya.',
    ],
    [
      'Refund £49.00',
      { outcome: 'resolved', heldPayment: 'held' },
      'The money stays held, and its card is back on your list.',
    ],
    [
      'Refund £49.00',
      { outcome: 'reassigned' },
      'With the earlier refunds it is past your limit, so it is with the founder now. Nothing went back.',
    ],
    [
      'Keep it held',
      { outcome: 'resolved', heldPayment: 'held' },
      'The money stays held, and its card is back on your list.',
    ],
    [
      'Keep it held',
      { outcome: 'resolved', heldPayment: 'gone' },
      'None of Priya’s payment is held any more, so nothing was asked. It is off your list.',
    ],
  ] as const)(
    'an extra payment on a job already paid: %s, and the server answers %j',
    async (press, result, said) => {
      const item: ExceptionItem = {
        ...base,
        id: `refund:held:${uuid(6)}`,
        kind: 'refund',
        reason: 'duplicate_payment',
        amountPence: 4900,
        held: true,
      };
      open([item], answer('resolveException', { id: item.id, ...result }, { exceptionId: item.id }));
      const card = await settled(['Extra payment: £49.00', 'Paid on the invoice: £49.00', 'With: You']);
      expect(label(card)).toBe('Paid twice');
      expect(decision(card)).toBe('Give Priya back the extra payment?');
      expect(buttons(card)).toEqual(['Refund £49.00', 'Keep it held']);
      await userEvent.click(within(card).getByRole('button', { name: press }));
      expect(await screen.findByText(said)).toBeVisible();
    },
  );

  // Intent: HAO-453 review, money paid on an older scope that a refund gave back needs no placing: its
  // card asks only for the scope check it was also held for.
  it('money paid on an older scope and refunded: the scope to check, nothing to place', async () => {
    open([
      {
        ...base,
        id: `unallocated_payment:${uuid(7)}`,
        kind: 'unallocated_payment',
        amountPence: 2500,
        needsScopeReview: true,
        returned: true,
      },
    ]);
    const card = await settled(['Arrived: Tue 6 Oct, 9:30', 'Amount: £25.00', 'Money: Refunded']);
    expect(label(card)).toBe('Scope to check');
    expect(decision(card)).toBe('Check the quote’s scope');
    expect(buttons(card)).toContain('Close, the scope is checked');
    expect(buttons(card)).not.toContain('Close, it is placed');
  });

  it('money that is wrong: the new total against what was paid, write or settle', async () => {
    open([
      { ...base, id: `below_paid:${uuid(2)}`, kind: 'below_paid', proposedTotalPence: 3000, paidPence: 4900 },
    ]);
    const card = await settled(['New total: £30.00', 'Paid: £49.00', 'Accepted: No']);
    expect(label(card)).toBe('Extra below paid');
    expect(decision(card)).toBe('Settle the new total with Priya');
    expect(buttons(card)).toEqual(['Write to Priya', 'Close, it is settled']);
  });

  it('a message that did not arrive: who, when and why, write to them or say they were told', async () => {
    open([{ ...base, id: `message_unsent:${uuid(3)}`, kind: 'message_unsent', reason: 'outside_window' }]);
    const card = await settled(['To: Priya Example', 'Tried: Tue 6 Oct, 9:30', 'Why: WhatsApp is closed']);
    expect(label(card)).toBe('Not delivered');
    expect(decision(card)).toBe('Priya did not get a message');
    expect(buttons(card)).toEqual(['Write to Priya', 'Done, I told Priya']);
  });

  // The owner's approved change: a handyman not on WhatsApp has one card, named for him.
  it('a handyman not getting job notices: named for him, with a call to him and no customer chat', async () => {
    asPhone();
    open(
      [
        {
          ...base,
          id: `message_unsent:handyman_not_on_whatsapp:${uuid(901)}`,
          kind: 'message_unsent',
          reason: 'handyman_notice_not_on_whatsapp',
          job: null,
          customerName: 'Ravi Example',
          handymanPartyId: uuid(901),
        },
      ],
      answer('deskHandymen', {
        people: [deskHandyman({ partyId: uuid(901), name: 'Ravi Example', mobile: '+447700900123' })],
        spareMaskedNumbers: [],
      }),
    );
    const card = await settled(['Handyman: Ravi Example', 'Since: Tue 6 Oct, 9:30', 'Why: Not on WhatsApp']);
    expect(decision(card)).toBe('Ravi is not getting job notices');
    expect(await within(card).findByRole('link', { name: 'Call Ravi' })).toHaveAttribute(
      'href',
      'tel:+447700900123',
    );
    expect(buttons(card)).toEqual(['Call Ravi', 'Done, Ravi knows']);
    expect(bar(card)).toEqual([]);
    expect(card).not.toHaveTextContent('No job yet');
  });

  // A renewal ask that cannot be sent goes to Ben, who must know whom to ring.
  it('an unsent message to a handyman with no job: named for them, with a call to them', async () => {
    asPhone();
    open(
      [
        {
          ...base,
          id: `message_unsent:gas_card.renewal:${uuid(902)}:2026-10-31`,
          kind: 'message_unsent',
          reason: 'handyman_notice_no_address',
          job: null,
          customerName: 'Ravi Example',
          customerPartyId: uuid(901),
        },
      ],
      answer('deskHandymen', {
        people: [deskHandyman({ partyId: uuid(901), name: 'Ravi Example', mobile: '+447700900123' })],
        spareMaskedNumbers: [],
      }),
    );
    const card = await settled(['To: Ravi Example', 'Tried: Tue 6 Oct, 9:30', 'Why: No number or email']);
    expect(decision(card)).toBe('Ravi did not get a message');
    expect(await within(card).findByRole('link', { name: 'Call Ravi' })).toHaveAttribute(
      'href',
      'tel:+447700900123',
    );
    expect(card).not.toHaveTextContent('The handyman did not');
    expect(card).not.toHaveTextContent('No job yet');
    expect(card).not.toHaveTextContent('job update');
  });

  it('something good to know: one Got it that clears it and says so, with nothing written', async () => {
    const { calls } = open(
      [held('lead_flag', { leadFlagNotes: ['They asked whether we paint fences.'] })],
      answer(
        'resolveException',
        { id: 'held:lead_flag', outcome: 'resolved' },
        { exceptionId: 'held:lead_flag' },
      ),
    );
    await userEvent.click(
      within(await screen.findByRole('list', { name: 'Good to know' })).getByRole('button'),
    );
    const card = await settled(['Waiting: 1h', 'Handyman: Ravi Example']);
    expect(label(card)).toBe('Note for you');
    expect(card).toHaveTextContent('They asked whether we paint fences.');
    expect(within(card).queryByRole('textbox')).toBeNull();
    expect(buttons(card)).toEqual(['Got it']);
    await userEvent.click(within(card).getByRole('button', { name: 'Got it' }));
    expect(await within(card).findByText('Cleared.')).toBeVisible();
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({ resolution: 'cleared' });
  });

  it('a reason nobody has named reads as a reply, and the stored word is never shown', async () => {
    open([held('a_brand_new_reason')]);
    const card = await settled(['Waiting: 1h', 'Handyman: Ravi Example']);
    expect(label(card)).toBe('Reply');
    expect(decision(card)).toBe('Decide what happens next');
  });

  it('a withheld number has nobody to chat to or ring, so it has no bar', async () => {
    open([
      held('withheld_call', { job: null, conversationId: uuid(61), callWords: 'Call me about the shed.' }),
    ]);
    // Intent: a withheld-number call is a line to know, not a card that needs Ben (the approved
    // call-card plan, 5 Dec 2026).
    await userEvent.click(
      within(await screen.findByRole('list', { name: 'Good to know' })).getByRole('button'),
    );
    const card = await settled(['Rang: 1h ago', 'Number: Withheld']);
    expect(buttons(card)).toEqual(['Done']);
    expect(bar(card)).toEqual([]);
  });

  it('a call-thread card shows the chat before the call, the customer and us told apart', async () => {
    // Intent: Ben joins a call having seen the chat (HAO-503 H6).
    open([
      held('call_thread', {
        conversationId: uuid(61),
        callThread: [
          { from: 'customer', at: minutesAgo(30), text: 'The back gate will not shut.' },
          { from: 'us', at: minutesAgo(25), text: 'Could you send a photo of the hinge?' },
        ],
      }),
    ]);
    const card = await settled(['Call: 1h ago']);
    expect(card.textContent).toContain('The back gate will not shut.');
    expect(card.textContent).toContain('Us: Could you send a photo of the hinge?');
  });

  it('a call-thread card names the one thing still to learn when scoping took the call route', async () => {
    // Intent: staff get the existing chat and one gap (HAO-1988 part scoping-staff-call).
    open([
      held('call_thread', {
        conversationId: uuid(61),
        callThread: [{ from: 'customer', at: minutesAgo(30), text: 'The back gate will not shut.' }],
        callGap: { key: 'line:1:confidence', detail: 'more evidence on Re-hang the back gate' },
      }),
    ]);
    const card = await settled(['Call: 1h ago']);
    expect(card.textContent).toContain('Still to learn: more evidence on Re-hang the back gate');
  });

  it('a call-thread card for a call waiting on Ready offers Ring me now, and a ringing call does not', async () => {
    // Intent: the captain's Ring me now button on the call_thread card (HAO-711).
    const { calls } = open(
      [
        held('call_thread', {
          conversationId: uuid(61),
          callThread: [{ from: 'customer', at: minutesAgo(5), text: 'Can you ring me about the gate?' }],
          callWaiting: { bridgeId: uuid(77) },
        }),
      ],
      answer('deskReadyCall', { outcome: 'rang' }, { bridgeId: uuid(77) }),
    );
    const card = await settled(['Call: 1h ago']);
    await userEvent.click(within(card).getByRole('button', { name: 'Ring me now' }));
    expect(calls).toContainEqual(
      expect.objectContaining({ path: API_ROUTES.deskReadyCall.path.replace(':bridgeId', uuid(77)) }),
    );
    expect(await within(card).findByText('Ringing you now.')).toBeInTheDocument();
  });

  it('a call-thread card with no waiting call has no Ring me now button', async () => {
    open([held('call_thread', { conversationId: uuid(61), callThread: [] })]);
    const card = await settled(['Call: 1h ago']);
    expect(within(card).queryByRole('button', { name: 'Ring me now' })).toBeNull();
  });

  // A call's turn carries its whole transcript; the card keeps the short box the chat shows.
  it('a card whose customer last rang shows the call in short, not its transcript', async () => {
    const thread = {
      conversationId: uuid(61),
      jobId: uuid(7),
      control: 'desk' as const,
      held: false,
      by: null,
      since: null,
      partyId: uuid(500),
      stop: null,
    };
    const transcript = 'Customer: The back gate will not shut.\nHandyman: I can look on Friday.';
    open(
      [held('call_fit_uncertain', { conversationId: uuid(61) })],
      answer(
        'deskThread',
        {
          ...thread,
          messages: [
            {
              id: 'turn-call',
              at: minutesAgo(90),
              direction: 'inbound',
              writer: { kind: 'customer', name: 'Priya' },
              body: transcript,
              call: {
                state: 'ended',
                customer: 'Priya',
                durationSeconds: 240,
                summary: 'Her back gate will not shut.',
                lines: null,
              },
            },
          ],
        },
        { conversationId: uuid(61) },
      ),
    );
    const card = await settled(['Waiting: 1h', 'Read as: Unclear']);
    const call = await within(card).findByRole('region', { name: 'Call with Priya' });
    expect(call).toHaveTextContent('4 min');
    expect(call).toHaveTextContent('Her back gate will not shut.');
    expect(card).not.toHaveTextContent('I can look on Friday.');
  });
});

describe('an opened job, in the same layout', () => {
  const nudges = emptyDeskHome({
    proposals: [
      {
        kind: 'nudge',
        jobId: uuid(7),
        title: 'Repair the garden fence',
        district: 'NG2',
        handyman: { partyId: uuid(901), name: 'Ravi Example' },
        waitingSince: minutesAgo(50),
      },
    ],
  });
  const openJob = async (over: Partial<JobSheet>) => {
    open([], sheetOf(over), nudges);
    const waiting = await screen.findByRole('list', { name: 'Waiting on a handyman' });
    await userEvent.click(within(waiting).getByRole('button', { name: /^Repair the garden fence/ }));
    return screen.findByRole('region', { name: 'Job' });
  };
  const stageOf = (card: HTMLElement) =>
    within(card).getByRole('list', { name: 'Stage' }).querySelector('[aria-current="step"]')!.textContent;

  it('a booked job: its stage, the day, the handyman, what is paid, and moving it', async () => {
    const card = await openJob(booked);
    await expect
      .poll(() => facts(card))
      .toEqual(['Day: Tue 10 Nov, morning', 'Handyman: Ravi Example', 'Paid so far: £49.00']);
    expect(label(card)).toBe('Booked');
    expect(stageOf(card)).toBe('Booked');
    expect(decision(card)).toBe('Booked with Ravi');
    expect(within(card).getByRole('region', { name: 'Getting in' })).toHaveTextContent(
      'Side gate is unlocked.',
    );
    expect(within(card).getAllByText('Move the booking')[0]).toBeVisible();
    expect(bar(card)).toEqual(['Chat', 'More']);
    expect(card.textContent).not.toMatch(RAW);
  });

  it('a quote with the customer: its total, when it went and was first opened, and its lines', async () => {
    const card = await openJob({
      ...booked,
      job: job(7, { title: 'Repair the garden fence', stage: 'quoted' }),
      booking: null,
      desk: {
        versions: [],
        quote: {
          fromOldApp: false,
          totalPence: 42000,
          lines: [{ description: 'Replace two fence panels', pence: 42000 }],
          sentAt: '2026-10-05T08:00:00.000Z',
          openedAt: null,
          followUps: 1,
        },
        paidPence: 0,
        refundedPence: 0,
        leftPence: null,
      },
    });
    await expect
      .poll(() => facts(card))
      .toEqual(['Quote: £420.00', 'Sent: Mon 5 Oct, 9:00', 'First opened: Not yet']);
    expect(label(card)).toBe('With customer');
    expect(stageOf(card)).toBe('Quoted');
    expect(within(card).getByRole('region', { name: 'Follow-ups' })).toHaveTextContent('1 follow-up sent.');
    expect(buttons(card)).toEqual(['Got it']);
    expect(card.textContent).not.toMatch(RAW);
  });

  it('a drafted price nobody has been sent stands at Priced, with the draft to see', async () => {
    const card = await openJob({
      ...booked,
      job: job(7, { title: 'Repair the garden fence', stage: 'chat_scoping' }),
      booking: null,
      desk: {
        versions: [],
        quote: {
          fromOldApp: false,
          totalPence: 42000,
          lines: [{ description: 'Replace two fence panels', pence: 42000 }],
          sentAt: null,
          openedAt: null,
          followUps: 0,
        },
        paidPence: 0,
        refundedPence: 0,
        leftPence: null,
      },
    });
    await expect.poll(() => label(card)).toBe('Being priced');
    expect(stageOf(card)).toBe('Priced');
    expect(buttons(card)).toEqual(['See the draft']);
    expect(card.textContent).not.toMatch(RAW);
  });
});
