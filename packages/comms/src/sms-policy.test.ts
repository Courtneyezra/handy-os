import { customerInputSequence } from './inbound-currentness';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  agentActor,
  APPROVED_TEMPLATES,
  INBOUND_HOLDING_COPY,
  inboundHoldingBody,
  partyActor,
  QUOTE_READY_SMS_BODY,
  REMINDER_OPT_OUT_LINE,
  systemActor,
} from '@handy-os/contracts';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusiness,
} from '@handy-os/db/testing';
import { DEFAULT_CUSTOMER_MISSED_TEXT } from './call-settings';
import { receiveMessage } from './inbound';
import { sendMessage, deliveryReported } from './gate';
import { withBusiness } from '@handy-os/db';
import { addIdentifier } from '@handy-os/identity';
import { listOpenExceptions, RE_COMES_BACK } from '@handy-os/desk';
import { createFakeProviders } from './providers/fakes';
import { quoteFollowUpSms, quoteLinkSms, refusedMobile } from './sms-policy';

let t: TestDatabase;
let business: SeededBusiness;
const providers = createFakeProviders();
const now = () => new Date('2026-10-06T12:00:00Z');
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());
let serial = 850;
async function customer(channel: 'whatsapp' | 'sms' = 'whatsapp') {
  const phone = `+447700900${serial++}`;
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel,
      from: channel === 'whatsapp' ? `whatsapp:${phone}` : phone,
      to: channel === 'whatsapp' ? `whatsapp:${business.businessPhone}` : business.businessPhone,
      body: 'Hello',
      providerMessageId: randomUUID(),
    },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(arrived.outcome);
  const send = (body: string, channel: 'sms' | 'whatsapp' = 'whatsapp') =>
    sendMessage(
      t.db,
      business,
      {
        preparedThrough: 0,
        sender: 'desk.human_reply',
        approver: partyActor(business.parties.operator),
        toPartyId: arrived.partyId,
        body,
        channel,
        idempotencyKey: randomUUID(),
      },
      { providers, now },
    );
  return { phone, send, partyId: arrived.partyId, conversationId: arrived.conversationId };
}
async function receiveSms(phone: string) {
  return receiveMessage(
    t.db,
    business,
    {
      channel: 'sms',
      from: phone,
      to: business.businessPhone,
      body: 'Hello by SMS',
      providerMessageId: randomUUID(),
    },
    { now },
  );
}

it.each(['immediate', 'callback'] as const)(
  'an unproven SMS number reaches Ben after %s WhatsApp rejection',
  async (path) => {
    const c = await customer();
    await customer('sms');
    if (path === 'immediate') providers.messaging.failNext('whatsapp', c.phone, 63003);
    const sent = await c.send(inboundHoldingBody(business.businessPhone));
    if (path === 'callback') {
      if (sent.outcome !== 'sent') throw new Error(sent.outcome);
      expect(
        await deliveryReported(
          t.db,
          business,
          { deliveryId: sent.deliveryId!, status: 'failed', code: 63003 },
          { providers, now },
        ),
      ).toMatchObject({ outcome: 'failed' });
    } else expect(sent.outcome).toBe('failed');
    expect(providers.messaging.sent.filter((m) => m.to === c.phone && m.channel === 'sms')).toEqual([]);
    const open = await withBusiness(t.db, business, listOpenExceptions);
    expect(open.some((e) => e.conversationId === c.conversationId && e.reason === 'message_unsent')).toBe(
      true,
    );
  },
);

// Intent: the review's settled finding on Ben's held-thread quote: his free messages stay barred from text.
it('lets a person text the quote link’s approved words only with its quote version, and no others', () => {
  const approved = QUOTE_READY_SMS_BODY.replace(/\{\{\d\}\}/g, 'x');
  expect(quoteLinkSms(approved, 'desk.human_reply', 'version')).toBe(true);
  expect(quoteLinkSms(approved, 'desk.human_reply')).toBe(false);
  expect(quoteLinkSms('Your quote is ready, ring me.', 'desk.human_reply', 'version')).toBe(false);
  expect(quoteLinkSms(approved, 'contractor.message', 'version')).toBe(false);
});

// The captain, 6 Dec 2026, asked for follow-ups on every channel: a quote that went by text is
// followed up by text, in its approved words.
it('lets the quote follow-ups go by text in their approved words alone, without the pointing hand', () => {
  const link = 'https://quotes.example.invalid/q/abc123';
  const first = `Hi Alex, just checking your quote came through OK. It's all on the link, and you can book it there.\n\nSee your quote: ${link}`;
  const second = `Morning Alex, your quote's still there whenever you're ready. Just reply if you need us.\n\nSee your quote: ${link}\n\n${REMINDER_OPT_OUT_LINE}`;
  expect(quoteFollowUpSms(first, 'system.quote_followup')).toBe(true);
  expect(quoteFollowUpSms(second, 'system.quote_followup')).toBe(true);
  expect(quoteFollowUpSms(second.replace('See your', '👉 See your'), 'system.quote_followup')).toBe(false);
  expect(
    quoteFollowUpSms(second.replace('whenever', 'until Friday, whenever'), 'system.quote_followup'),
  ).toBe(false);
  expect(quoteFollowUpSms(second, 'desk.human_reply')).toBe(false);
});

it('words the WhatsApp pointer without a promise to come back (the 18 Sep 2026 ruling)', () => {
  expect(inboundHoldingBody('+447700900123')).toBe(
    "Hi, this is Handy Services. We're on WhatsApp at +447700900123, message us there and we'll get you sorted.",
  );
  expect(RE_COMES_BACK.test(INBOUND_HOLDING_COPY)).toBe(false);
});

it('refuses free text and approved SMS when WhatsApp availability is present or unknown', async () => {
  const c = await customer();
  expect(await c.send('arbitrary free text', 'sms')).toMatchObject({
    outcome: 'refused',
    reason: 'not_permitted',
  });
  expect(await c.send(inboundHoldingBody(business.businessPhone), 'sms')).toMatchObject({
    outcome: 'refused',
    reason: 'not_permitted',
  });
  expect(providers.messaging.sent.filter((m) => m.to === c.phone)).toEqual([]);
  const unknown = await customer('sms');
  expect(await unknown.send(inboundHoldingBody(business.businessPhone), 'sms')).toMatchObject({
    outcome: 'refused',
  });
});
it('permits only approved copy after a synchronous recipient rejection', async () => {
  const c = await customer();
  providers.messaging.failNext('whatsapp', c.phone, 63003);
  expect(await c.send('arbitrary free text')).toMatchObject({ outcome: 'failed' });
  expect(providers.messaging.sent.filter((m) => m.to === c.phone)).toEqual([]);
  expect(await c.send('arbitrary free text', 'sms')).toMatchObject({ outcome: 'refused' });
  expect(await c.send(inboundHoldingBody(business.businessPhone), 'sms')).toMatchObject({
    outcome: 'sent',
    channel: 'sms',
  });
  await receiveSms(c.phone);
  // The refusal is remembered: WhatsApp is not asked again, and the approved copy goes straight by SMS.
  const again = await c.send(inboundHoldingBody(business.businessPhone));
  expect(again).toMatchObject({ outcome: 'sent', channel: 'sms', fellBack: false });
  if (again.outcome === 'sent') expect(again.attempts.map((a) => a.channel)).toEqual(['sms']);
});
it('applies approved copy to delivery-callback fallback too', async () => {
  for (const approved of [false, true]) {
    const c = await customer();
    await receiveSms(c.phone);
    const sent = await c.send(approved ? inboundHoldingBody(business.businessPhone) : 'free text');
    if (sent.outcome !== 'sent') throw new Error(sent.outcome);
    const report = await deliveryReported(
      t.db,
      business,
      {
        deliveryId: sent.deliveryId!,
        status: 'failed',
        code: 63003,
        correlation: { turnId: sent.turnId, channel: 'whatsapp' },
      },
      { providers, now },
    );
    expect(report.outcome).toBe(approved ? 'fell_back' : 'failed');
    expect(providers.messaging.sent.filter((m) => m.to === c.phone && m.channel === 'sms')).toHaveLength(
      approved ? 1 : 0,
    );
  }
});

it.each(['agent.desk', 'system.case_router'] as const)(
  'lets %s answer by SMS, in any words, someone who wrote to us by SMS (the founder’s decision of 18 Nov 2026)',
  async (sender) => {
    const c = await customer('sms');
    const words = "Thanks, what's the postcode for the job?";
    const answer = async (to: string) =>
      sendMessage(
        t.db,
        business,
        {
          preparedThrough: await withBusiness(t.db, business, (scope) => customerInputSequence(scope, to)),
          sender,
          approver: sender === 'agent.desk' ? agentActor('desk') : systemActor('case_router'),
          toPartyId: to,
          channel: 'sms',
          body: words,
          ...(sender === 'agent.desk' ? { runId: randomUUID() } : {}),
          idempotencyKey: randomUUID(),
        },
        { providers, now },
      );
    expect(await answer(c.partyId)).toMatchObject({ outcome: 'sent', channel: 'sms' });
    expect(providers.messaging.sent.filter((m) => m.to === c.phone)).toMatchObject([
      { channel: 'sms', body: words },
    ]);
    // Ben's own words keep the approved-copy rule, and someone who wrote only on WhatsApp gets no SMS.
    expect(await c.send(words, 'sms')).toMatchObject({ outcome: 'refused', reason: 'not_permitted' });
    const other = await customer();
    expect(await answer(other.partyId)).toMatchObject({ outcome: 'refused', reason: 'not_permitted' });
  },
);

it.each([
  // Intent: a booking's confirmation and day-before reminder go by SMS until their WhatsApp
  // templates are approved, so their fixed lines are approved SMS copy.
  [
    'system.notification',
    "Hi Test, you're booked with Sam on Tuesday 6 October 2026, arriving between 9am and 1pm. We'll message you when he sets off.",
  ],
  [
    'system.notification',
    "Hi Test, a reminder that you're booked with Sam tomorrow, Tuesday 6 October 2026, arriving from 9am. We'll message you when he sets off.",
  ],
  ['system.notification', 'Test Handyman is on the way.'],
  ['system.notification', 'Test Handyman has arrived.'],
  ['system.notification', 'Test Handyman has finished the work.'],
  [
    'system.notification',
    'Test Handyman has found extra work: tap, £25.00; new job total £125.00. It waits for you to accept it before he starts. Accept or decline it here: https://quotes.example.invalid/test',
  ],
  ['system.notification', 'Test Handyman will do the extra work (tap).'],
  [
    'system.invoice',
    'Your invoice INV-1 is ready. £25.00 has been paid and £100.00 is due by 20 October 2026. The VAT inside the balance is £16.67.',
  ],
  ['system.call_bridge', DEFAULT_CUSTOMER_MISSED_TEXT],
  [
    'system.call_bridge',
    "Sorry, Test couldn't take your call just now. They've been told you rang and will ring you back.",
  ],
] as const)('retains approved %s SMS copy: %s', async (sender, body) => {
  const c = await customer('sms');
  const send = async (words: string) =>
    sendMessage(
      t.db,
      business,
      {
        preparedThrough: await withBusiness(t.db, business, (scope) =>
          customerInputSequence(scope, c.partyId),
        ),
        sender,
        approver: systemActor(sender.slice('system.'.length)),
        toPartyId: c.partyId,
        channel: 'sms',
        body: words,
        idempotencyKey: randomUUID(),
      },
      { providers, now },
    );
  expect(await send(body)).toMatchObject({ outcome: 'sent', channel: 'sms' });
  expect(providers.messaging.sent.filter((m) => m.to === c.phone)).toMatchObject([{ body }]);
  expect(await send(`${body} Changed copy.`)).toMatchObject({
    outcome: 'refused',
    reason: 'not_permitted',
  });
  expect(await c.send(body, 'sms')).toMatchObject({ outcome: 'refused', reason: 'not_permitted' });
});

it.each(['immediate', 'callback'] as const)(
  'delivers the approved missed-call acknowledgement by SMS after %s recipient rejection',
  async (path) => {
    const c = await customer();
    if (path === 'immediate') providers.messaging.failNext('whatsapp', c.phone, 63003);
    const sent = await sendMessage(
      t.db,
      business,
      {
        preparedThrough: await withBusiness(t.db, business, (scope) =>
          customerInputSequence(scope, c.partyId),
        ),
        sender: 'system.call_bridge',
        approver: systemActor('call_bridge'),
        toPartyId: c.partyId,
        channel: 'whatsapp',
        template: { id: 'missed_call_ack' },
        body: '',
        idempotencyKey: randomUUID(),
      },
      { providers, now },
    );
    if (path === 'callback') {
      if (sent.outcome !== 'sent') throw new Error(sent.outcome);
      expect(
        await deliveryReported(
          t.db,
          business,
          { deliveryId: sent.deliveryId!, status: 'failed', code: 63003 },
          { providers, now },
        ),
      ).toMatchObject({ outcome: 'fell_back' });
    } else expect(sent).toMatchObject({ outcome: 'sent', channel: 'sms', fellBack: true });
    expect(providers.messaging.sent.filter((m) => m.to === c.phone && m.channel === 'sms')).toMatchObject([
      { body: expect.stringContaining('sorry we missed your call') },
    ]);
  },
);

/** A send by a system sender or the desk, prepared against everything the party has said. */
async function sendAs(
  sender: 'agent.desk' | 'system.quote',
  toPartyId: string,
  body: string,
  channel: 'sms' | 'whatsapp' = 'whatsapp',
) {
  return sendMessage(
    t.db,
    business,
    {
      preparedThrough: await withBusiness(t.db, business, (scope) => customerInputSequence(scope, toPartyId)),
      sender,
      approver: sender === 'agent.desk' ? agentActor('desk') : systemActor('quote'),
      ...(sender === 'agent.desk' ? { runId: randomUUID() } : {}),
      toPartyId,
      channel,
      body,
      idempotencyKey: randomUUID(),
    },
    { providers, now },
  );
}
const wiresTo = (phone: string) => providers.messaging.sent.filter((m) => m.to === phone);

const QUOTE_LINK = 'https://quotes.example.invalid/q/test-token';
/** `quote_ready_link` and `quote_ready_picks_v3` as texts, typed from their copy with the slots filled. */
const QUOTE_TEXTS = [
  `Hi Test, your quote is ready. Everything is on the link, the itemised price and the booking: ${QUOTE_LINK}. Any questions, just reply here.`,
  `Hi Test, your quote for dripping tap is ready. Everything is on the link, the itemised price and the booking. Any questions, just reply here. See your quote: ${QUOTE_LINK}`,
];
/** Words of the sender's own, and the instant price's copy without the link a text has no button for. */
const NOT_QUOTE_TEXTS = [
  `Hi Test, I have priced your dripping tap and it is all here: ${QUOTE_LINK}`,
  'Hi Test, your quote for dripping tap is ready. Everything is on the link, the itemised price and the booking. Any questions, just reply here.',
];

/**
 * Intent: once WhatsApp refuses a number the quote link goes by SMS as approved fixed copy (ruling
 * 250), as it does to someone who texts us, and in no words of the sender's own (ruling 34).
 */
it.each(['refused', 'texting'] as const)(
  'lets system.quote text a %s number the quote-ready words and nothing else',
  async (evidence) => {
    const c = await customer(evidence === 'texting' ? 'sms' : 'whatsapp');
    const text = (body: string) => sendAs('system.quote', c.partyId, body, 'sms');
    if (evidence === 'refused') {
      // Neither refused nor ever texting: the link stays on WhatsApp.
      for (const body of QUOTE_TEXTS)
        expect(await text(body)).toMatchObject({ outcome: 'refused', reason: 'not_permitted' });
      providers.messaging.failNext('whatsapp', c.phone, 63003);
      expect(await sendAs('system.quote', c.partyId, NOT_QUOTE_TEXTS[0]!)).toMatchObject({
        outcome: 'failed',
        whatsappFailure: 'not_on_whatsapp',
      });
    }
    for (const body of NOT_QUOTE_TEXTS)
      expect(await text(body)).toMatchObject({ outcome: 'refused', reason: 'not_permitted' });
    for (const body of QUOTE_TEXTS)
      expect(await text(body)).toMatchObject({ outcome: 'sent', channel: 'sms' });
    expect(wiresTo(c.phone).map((m) => [m.channel, m.body])).toEqual(QUOTE_TEXTS.map((b) => ['sms', b]));
  },
);

/** Intent: once WhatsApp refuses a number, the system stops trying WhatsApp there. */
it('remembers a refusal that went by SMS at once, until they write on WhatsApp', async () => {
  const c = await customer();
  await receiveSms(c.phone);
  providers.messaging.failNext('whatsapp', c.phone, 63003);
  const pointer = inboundHoldingBody(business.businessPhone);
  const channels = async () => {
    const sent = await c.send(pointer);
    return 'attempts' in sent ? sent.attempts?.map((a) => a.channel) : sent.outcome;
  };
  expect(await channels()).toEqual(['whatsapp', 'sms']);
  expect(await channels()).toEqual(['sms']);
  await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${c.phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body: 'I am on here now',
      providerMessageId: randomUUID(),
    },
    { now },
  );
  expect(await channels()).toEqual(['whatsapp', 'sms']);
});

/** Intent: a refusal stands until something shows the number can be reached on WhatsApp. */
it('asks WhatsApp again once the provider reports the refused message delivered after all', async () => {
  const c = await customer();
  await receiveSms(c.phone);
  const pointer = inboundHoldingBody(business.businessPhone);
  const first = await c.send(pointer);
  if (first.outcome !== 'sent') throw new Error(first.outcome);
  for (const [status, code] of [
    ['failed', 63003],
    ['delivered', null],
  ] as const)
    await deliveryReported(
      t.db,
      business,
      { deliveryId: first.deliveryId!, status, code },
      { providers, now },
    );
  expect(await c.send(pointer)).toMatchObject({ outcome: 'sent', channel: 'whatsapp' });
});

/**
 * Intent (the captain, 1 Dec 2026): the reminder after a call goes by text, in its approved words,
 * only to a number WhatsApp has refused, from the desk or from a person approving it; the desk's own
 * words still never go by text to a number that never texted (ruling 34).
 */
it('lets the call reminder’s words go by text only once WhatsApp has refused the mobile', async () => {
  const c = await customer();
  const words = APPROVED_TEMPLATES.call_request!.body.replace('{{1}}', 'Test');
  const desk = (body: string) => sendAs('agent.desk', c.partyId, body, 'sms');
  const textable = () => withBusiness(t.db, business, (scope) => refusedMobile(scope, c.partyId));
  expect(await desk(words)).toMatchObject({ outcome: 'refused', reason: 'not_permitted' });
  expect(await c.send(words, 'sms')).toMatchObject({ outcome: 'refused', reason: 'not_permitted' });
  expect(await textable()).toBe(false);
  providers.messaging.failNext('whatsapp', c.phone, 63003);
  expect(await c.send('Which tap is it?')).toMatchObject({ outcome: 'failed' });
  expect(await textable()).toBe(true);
  expect(await desk(DESK_WORDS)).toMatchObject({ outcome: 'refused', reason: 'not_permitted' });
  expect(await sendAs('system.quote', c.partyId, words, 'sms')).toMatchObject({
    outcome: 'refused',
    reason: 'not_permitted',
  });
  expect(await desk(words)).toMatchObject({ outcome: 'sent', channel: 'sms' });
  expect(await c.send(words, 'sms')).toMatchObject({ outcome: 'sent', channel: 'sms' });
  expect(wiresTo(c.phone).map((m) => m.body)).toEqual([words, words]);
});

/** Intent (the captain, 1 Dec 2026): a reminder a landline cannot get by text goes as it did before. */
it('does not call a refused landline a number to text', async () => {
  const phone = '+441632960877';
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body: 'Hello',
      providerMessageId: randomUUID(),
    },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(arrived.outcome);
  providers.messaging.failNext('whatsapp', phone, 63003);
  await sendAs('agent.desk', arrived.partyId, 'Which tap is it?');
  expect(await withBusiness(t.db, business, (scope) => refusedMobile(scope, arrived.partyId))).toBe(false);
});

/** A WhatsApp customer who also gave an email address. */
async function withEmail() {
  const c = await customer();
  const email = `lead.${c.phone.slice(-6)}@example.invalid`;
  await withBusiness(t.db, business, (scope) =>
    addIdentifier(scope, {
      partyId: c.partyId,
      address: { kind: 'email', value: email },
      source: 'staff',
      by: partyActor(business.parties.operator),
    }),
  );
  return { ...c, email };
}
const lettersTo = (email: string) => providers.email.sent.filter((m) => m.to === email);
const unsentCards = async (conversationId: string) =>
  (await withBusiness(t.db, business, listOpenExceptions)).filter(
    (e) => e.conversationId === conversationId && e.reason === 'message_unsent',
  );
const DESK_WORDS = 'Thanks, Test.\n---\nWhat is the postcode for the *new tap*?';
const AS_A_LETTER = 'Thanks, Test.\n\nWhat is the postcode for the new tap?';

/**
 * Intent: a lead WhatsApp cannot reach still gets the desk's reply, by email when they gave one, and
 * the desk's own words never go by SMS to a number that never texted (ruling 34).
 */
it.each(['immediate', 'callback'] as const)(
  'sends the desk’s words by email after an %s WhatsApp refusal, and straight by email from then on',
  async (path) => {
    const c = await withEmail();
    if (path === 'immediate') providers.messaging.failNext('whatsapp', c.phone, 63003);
    const first = await sendAs('agent.desk', c.partyId, DESK_WORDS);
    if (path === 'callback') {
      if (first.outcome !== 'sent') throw new Error(first.outcome);
      expect(lettersTo(c.email)).toEqual([]);
      const report = { deliveryId: first.deliveryId!, status: 'failed' as const, code: 63003 };
      expect(await deliveryReported(t.db, business, report, { providers, now })).toMatchObject({
        outcome: 'fell_back',
      });
      // The provider repeating itself sends nothing more.
      await deliveryReported(t.db, business, report, { providers, now });
    } else expect(first).toMatchObject({ outcome: 'sent', channel: 'email', fellBack: false });
    expect(lettersTo(c.email).map((m) => m.text)).toEqual([AS_A_LETTER]);
    expect(await unsentCards(c.conversationId)).toEqual([]);

    const whatsappBefore = wiresTo(c.phone).length;
    const next = await sendAs('agent.desk', c.partyId, 'Which floor is the bathroom on?');
    expect(next).toMatchObject({ outcome: 'sent', channel: 'email' });
    if (next.outcome === 'sent') expect(next.attempts.map((a) => a.channel)).toEqual(['email']);
    expect(lettersTo(c.email).map((m) => m.text)).toEqual([AS_A_LETTER, 'Which floor is the bathroom on?']);
    expect(wiresTo(c.phone)).toHaveLength(whatsappBefore);
  },
);

/** Intent: with no email, Ben gets the existing unsent-message card and WhatsApp is not asked again. */
it('records the desk’s words to a refused number with no email as unsent, for Ben', async () => {
  const c = await customer();
  providers.messaging.failNext('whatsapp', c.phone, 63003);
  expect(await sendAs('agent.desk', c.partyId, DESK_WORDS)).toMatchObject({ outcome: 'failed' });
  const next = await sendAs('agent.desk', c.partyId, 'Which floor is the bathroom on?');
  expect(next).toMatchObject({ outcome: 'failed', whatsappFailure: 'not_on_whatsapp', attempts: [] });
  expect(wiresTo(c.phone)).toEqual([]);
  if (next.outcome !== 'failed') return;
  const open = await withBusiness(t.db, business, listOpenExceptions);
  expect(open.map((e) => e.key)).toContain(`message_unsent:${next.turnId}`);
});

/**
 * Intent: a refused number changes nothing for a person's own reply outside the window: it never
 * becomes a text (ruling 34) and they are told at once.
 */
it('refuses a person’s reply to a refused number outside the window, so they are told at once', async () => {
  const c = await customer();
  providers.messaging.failNext('whatsapp', c.phone, 63003);
  await sendAs('agent.desk', c.partyId, DESK_WORDS);
  const reply = await sendMessage(
    t.db,
    business,
    {
      preparedThrough: await withBusiness(t.db, business, (scope) => customerInputSequence(scope, c.partyId)),
      sender: 'desk.human_reply',
      approver: partyActor(business.parties.operator),
      toPartyId: c.partyId,
      channel: 'whatsapp',
      body: 'I can come on Thursday.',
      idempotencyKey: randomUUID(),
    },
    { providers, now: () => new Date('2026-10-08T12:00:00Z') },
  );
  expect(reply).toMatchObject({ outcome: 'refused', reason: 'window_shut' });
  expect(wiresTo(c.phone)).toEqual([]);
});

/** Intent: by email "when there is no usable mobile": approved copy a text cannot carry goes there. */
it.each(['immediate', 'callback'] as const)(
  'moves approved desk copy to email when the refused number takes no text (%s)',
  async (path) => {
    const c = await withEmail();
    await receiveSms(c.phone);
    providers.messaging.lineTypes.set(c.phone, 'voip');
    if (path === 'immediate') providers.messaging.failNext('whatsapp', c.phone, 63003);
    const pointer = inboundHoldingBody(business.businessPhone);
    const sent = await sendAs('agent.desk', c.partyId, pointer);
    if (path === 'callback') {
      if (sent.outcome !== 'sent') throw new Error(sent.outcome);
      expect(
        await deliveryReported(
          t.db,
          business,
          { deliveryId: sent.deliveryId!, status: 'failed', code: 63003 },
          { providers, now },
        ),
      ).toMatchObject({ outcome: 'fell_back' });
    } else expect(sent).toMatchObject({ outcome: 'sent', channel: 'email' });
    expect(wiresTo(c.phone).filter((m) => m.channel === 'sms')).toEqual([]);
    expect(lettersTo(c.email).map((m) => m.text)).toEqual([pointer]);
  },
);
