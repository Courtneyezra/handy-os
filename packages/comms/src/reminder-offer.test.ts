/**
 * The offer to refuse quote reminders, as the one gate puts it on the desk's replies (HAO-2015): on
 * every channel, once to each channel and address, counted only once the offer itself was delivered
 * there before the quote went, and the quote reminders it lets through bound to the channel and
 * address they actually go to.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  agentActor,
  APPROVED_TEMPLATES,
  REMINDER_OPT_OUT_LINE,
  systemActor,
  UNSURE_STOP_QUESTION,
  type Actor,
} from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { addIdentifier, createParty, replaceIdentifier, reminderOptOutOffered } from '@handy-os/identity';
import {
  EMAIL_SIGN_OFF,
  EMERGENCY_HOLDING_LINE,
  quoteFollowUpWords,
  smsSegmentCount,
  SMS_MAX_SEGMENTS,
} from '@handy-os/desk';
import { deliveryReported, sendMessage, type OutboundMessage, type SendResult } from './gate';
import { receiveMessage } from './inbound';
import { customerInputSequence } from './inbound-currentness';
import { createFakeProviders, type FakeProviders } from './providers/fakes';
import type { Providers } from './providers/types';

const TEST: Actor = systemActor('test');
const NOW = new Date('2026-10-06T12:00:00Z');
const OFFER = { kind: 'reminder_opt_out', text: REMINDER_OPT_OUT_LINE, kbId: null };

let t: TestDatabase;
let seeded: SeededBusinesses;
let providers: FakeProviders;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  providers = createFakeProviders();
});
afterAll(() => t.close());

let serial = 700;
const mobile = () => `+447700900${serial++}`;

async function identifierOf(value: string) {
  const [row] = await t.admin<{ id: string }>(
    `select id from party_identifiers where business_id = $1 and value = $2`,
    [seeded.first.businessId, value],
  );
  return row!.id;
}

async function writesIn(
  channel: 'whatsapp' | 'sms',
  phone: string,
  body = 'Hi, can you fix my tap?',
  at = NOW,
) {
  const arrived = await receiveMessage(
    t.db,
    seeded.first,
    {
      channel,
      from: channel === 'whatsapp' ? `whatsapp:${phone}` : phone,
      to: channel === 'whatsapp' ? `whatsapp:${seeded.first.businessPhone}` : seeded.first.businessPhone,
      body,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now: () => at },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the customer's message was ${arrived.outcome}`);
  return { phone, partyId: arrived.partyId, identifierId: await identifierOf(phone) };
}

const preparedThrough = (partyId: string) =>
  withBusiness(t.db, seeded.first, (scope) => customerInputSequence(scope, partyId));

const deskReply = async (partyId: string, over: Partial<OutboundMessage> = {}): Promise<OutboundMessage> => ({
  sender: 'agent.desk',
  approver: agentActor('desk'),
  runId: `run-${randomUUID()}`,
  preparedThrough: await preparedThrough(partyId),
  toPartyId: partyId,
  body: 'Thanks for getting in touch. Is it dripping from the spout or the base?',
  idempotencyKey: `test:${randomUUID()}`,
  reminderOffer: true,
  ...over,
});

/** The desk's reply that carries a quote's link, as it sends one: the quote a later reminder is about. */
async function quoteGoes(partyId: string, over: Partial<OutboundMessage> = {}): Promise<string> {
  const quoteVersionId = randomUUID();
  const sent = await send(
    await deskReply(partyId, {
      body: 'Here is your quote: https://handy.invalid/q/abc',
      quoteVersionId,
      ...over,
    }),
  );
  expect(sent).toMatchObject({ outcome: 'sent' });
  expect(sent).not.toHaveProperty('offer');
  return quoteVersionId;
}

/** The second quote follow-up as the worker sends it: a reminder about a quote that needs the offer first. */
const quoteReminder = async (
  partyId: string,
  quoteVersionId: string,
  over: Partial<OutboundMessage> = {},
): Promise<OutboundMessage> => ({
  sender: 'system.quote_followup',
  approver: systemActor('quote_followup'),
  preparedThrough: await preparedThrough(partyId),
  toPartyId: partyId,
  body: quoteFollowUpWords('unopened', {
    firstName: 'Sam',
    link: 'https://handy.invalid/q/abc',
    morning: false,
    byText: true,
  }),
  idempotencyKey: `test:${randomUUID()}`,
  quoteReminder: { quoteVersionId },
  ...over,
});

const send = (message: OutboundMessage, db: Database = t.db, through: Providers = providers) =>
  sendMessage(db, seeded.first, message, { providers: through, now: () => NOW });

const sentTo = (to: string) => providers.messaging.sent.filter((m) => m.to === to);

function turnOf(result: SendResult): string {
  if (!('turnId' in result) || !result.turnId) throw new Error(`no turn: ${JSON.stringify(result)}`);
  return result.turnId;
}

/** Every provider message of the turn reported with this status (a failure with this provider code). */
async function report(
  turnId: string,
  status: 'delivered' | 'failed',
  only?: (index: number) => boolean,
  code: number | null = null,
) {
  const parts = [...providers.messaging.sent, ...providers.email.sent].filter((m) => m.turnId === turnId);
  for (const [index, part] of parts.entries())
    if (!only || only(index))
      await deliveryReported(
        t.db,
        seeded.first,
        { deliveryId: part.id, status, ...(status === 'failed' ? { code } : {}) },
        { providers, now: () => NOW },
      );
}

const offered = (
  partyId: string,
  channel: 'whatsapp' | 'sms' | 'email',
  identifierId: string,
  quoteVersionId: string,
) =>
  withBusiness(t.db, seeded.first, (scope) =>
    reminderOptOutOffered(scope, partyId, { channel, identifierId }, quoteVersionId),
  );

const turnRow = async (turnId: string) =>
  (
    await t.admin<{ channel: string; status: string; body: string; lines: Array<{ kind: string }> }>(
      `select channel, status, body, lines from turns where id = $1`,
      [turnId],
    )
  )[0]!;

const offerClaims = (identifierId: string) =>
  t.admin<{ payload: { attempt: number; channel: string } }>(
    `select payload from events where business_id = $1 and type = 'reminder.offered' and payload->>'identifierId' = $2 order by seq`,
    [seeded.first.businessId, identifierId],
  );

const linesOf = async (turnId: string) =>
  (await t.admin<{ lines: Array<{ kind: string }> }>(`select lines from turns where id = $1`, [turnId]))[0]!
    .lines;

describe('the offer to refuse quote reminders (HAO-2015)', () => {
  it("goes as the last bubble of the desk's first WhatsApp reply to a number, and on no later reply there", async () => {
    const customer = await writesIn('whatsapp', mobile());
    const first = await deskReply(customer.partyId, { body: 'Got that.\n---\nWhat is the postcode?' });
    const sent = await send(first);
    expect(sent).toMatchObject({ outcome: 'sent', channel: 'whatsapp', offer: OFFER });
    expect(sentTo(customer.phone).map((m) => m.body)).toEqual([
      'Got that.',
      'What is the postcode?',
      REMINDER_OPT_OUT_LINE,
    ]);
    expect(await linesOf(turnOf(sent))).toEqual([OFFER]);

    // A receipt for the photos they send next is another reply to the same number: it carries none,
    // and neither does the first reply retried under its own key.
    const receipt = await send(
      await deskReply(customer.partyId, { body: "Thanks for the photos, we'll take a look." }),
    );
    expect(receipt).toMatchObject({ outcome: 'sent' });
    expect(receipt).not.toHaveProperty('offer');
    expect(sentTo(customer.phone).at(-1)?.body).toBe("Thanks for the photos, we'll take a look.");
    expect(await send(first)).toMatchObject({ duplicate: true, lines: [OFFER] });
    expect(sentTo(customer.phone)).toHaveLength(4);
    expect(await offerClaims(customer.identifierId)).toEqual([
      { payload: { identifierId: customer.identifierId, channel: 'whatsapp', revision: 0, attempt: 0 } },
    ]);
  });

  it('goes as the last line of a desk text only where the text stays within two segments', async () => {
    const customer = await writesIn('sms', mobile(), 'Hi, my tap is dripping');
    // 260 characters: two segments alone, three with the offer's line under it.
    const long = `${'The tap washer usually needs changing when it drips from the spout. '.repeat(3)}${'x'.repeat(56)}`;
    expect(long).toHaveLength(260);
    const over = await send(await deskReply(customer.partyId, { channel: 'sms', body: long }));
    expect(over).toMatchObject({ outcome: 'sent', channel: 'sms' });
    expect(over).not.toHaveProperty('offer');
    expect(sentTo(customer.phone).at(-1)?.body).toBe(long);

    const short = await send(
      await deskReply(customer.partyId, { channel: 'sms', body: 'Thanks. What is the postcode?' }),
    );
    expect(short).toMatchObject({ outcome: 'sent', channel: 'sms', offer: OFFER });
    expect(sentTo(customer.phone).at(-1)?.body).toBe(
      `Thanks. What is the postcode?\n${REMINDER_OPT_OUT_LINE}`,
    );
    for (const text of sentTo(customer.phone))
      expect(smsSegmentCount(text.body)).toBeLessThanOrEqual(SMS_MAX_SEGMENTS);
  });

  it("goes as a desk email's last paragraph, before its sign-off", async () => {
    const email = `pat.${serial++}@example.invalid`;
    const partyId = await withBusiness(t.db, seeded.first, async (scope) => {
      const id = await createParty(scope, { displayName: 'Pat Example', createdFrom: 'staff', by: TEST });
      await addIdentifier(scope, {
        partyId: id,
        address: { kind: 'email', value: email },
        source: 'staff',
        by: TEST,
      });
      return id;
    });
    const sent = await send(
      await deskReply(partyId, {
        channel: 'email',
        subject: 'Your enquiry',
        body: `Hello Pat,\n\nThanks for your email. What is the postcode?\n\n${EMAIL_SIGN_OFF}`,
      }),
    );
    expect(sent).toMatchObject({ outcome: 'sent', channel: 'email', offer: OFFER });
    expect(providers.email.sent.at(-1)).toMatchObject({
      to: email,
      text: `Hello Pat,\n\nThanks for your email. What is the postcode?\n\n${REMINDER_OPT_OUT_LINE}\n\n${EMAIL_SIGN_OFF}`,
    });
  });

  it('lets a quote reminder go only once the offer was delivered, and only by the channel and to the address it reached', async () => {
    const customer = await writesIn('whatsapp', mobile());
    const email = `sam.${serial++}@example.invalid`;
    await withBusiness(t.db, seeded.first, (scope) =>
      addIdentifier(scope, {
        partyId: customer.partyId,
        address: { kind: 'email', value: email },
        source: 'staff',
        by: TEST,
      }),
    );
    const offer = turnOf(await send(await deskReply(customer.partyId)));
    await report(offer, 'delivered');
    const quote = await quoteGoes(customer.partyId);
    expect(await offered(customer.partyId, 'whatsapp', customer.identifierId, quote)).toBe(true);
    expect(await offered(customer.partyId, 'email', await identifierOf(email), quote)).toBe(false);
    // The same number by text is another recipient: the offer reached their WhatsApp only.
    expect(await offered(customer.partyId, 'sms', customer.identifierId, quote)).toBe(false);
    expect(await send(await quoteReminder(customer.partyId, quote, { channel: 'email' }))).toMatchObject({
      outcome: 'refused',
      reason: 'reminder_not_offered',
    });
    expect(await send(await quoteReminder(customer.partyId, quote, { channel: 'whatsapp' }))).toMatchObject({
      outcome: 'sent',
      channel: 'whatsapp',
    });
  });

  it('lets no reminder go about a quote that went before the offer was delivered', async () => {
    const customer = await writesIn('whatsapp', mobile());
    const offer = turnOf(await send(await deskReply(customer.partyId)));
    // The quote goes while the offer is still on its way: it carries no second offer.
    const early = await quoteGoes(customer.partyId);
    expect(await send(await quoteReminder(customer.partyId, early, { channel: 'whatsapp' }))).toMatchObject({
      outcome: 'refused',
      reason: 'reminder_not_offered',
    });
    await report(offer, 'delivered');
    expect(await offered(customer.partyId, 'whatsapp', customer.identifierId, early)).toBe(false);
    expect(await send(await quoteReminder(customer.partyId, early, { channel: 'whatsapp' }))).toMatchObject({
      outcome: 'refused',
      reason: 'reminder_not_offered',
    });

    // A quote that went once the offer had arrived may be followed up.
    const later = await quoteGoes(customer.partyId);
    expect(await send(await quoteReminder(customer.partyId, later, { channel: 'whatsapp' }))).toMatchObject({
      outcome: 'sent',
      channel: 'whatsapp',
    });
  });

  it("sends a quote reminder by no text in WhatsApp's place, at once, later or once WhatsApp refused the number, though an offer reached the text", async () => {
    /** A customer on WhatsApp who has texted us too, the offer delivered on both, and a quote by WhatsApp. */
    const offeredOnBoth = async () => {
      const customer = await writesIn('whatsapp', mobile());
      await writesIn('sms', customer.phone, 'Hello by text');
      await report(turnOf(await send(await deskReply(customer.partyId))), 'delivered');
      await report(
        turnOf(await send(await deskReply(customer.partyId, { channel: 'sms', body: 'Thanks, noted.' }))),
        'delivered',
      );
      const quote = await quoteGoes(customer.partyId, { channel: 'whatsapp' });
      expect(await offered(customer.partyId, 'sms', customer.identifierId, quote)).toBe(true);
      return { ...customer, quote };
    };
    const texts = (phone: string) => sentTo(phone).filter((m) => m.channel === 'sms').length;

    // WhatsApp's callback refuses the number after the reminder went.
    const later = await offeredOnBoth();
    const textsBefore = texts(later.phone);
    const went = await send(await quoteReminder(later.partyId, later.quote, { channel: 'whatsapp' }));
    expect(went).toMatchObject({ outcome: 'sent', channel: 'whatsapp' });
    await report(turnOf(went), 'failed', undefined, 63003);
    expect(await turnRow(turnOf(went))).toMatchObject({ channel: 'whatsapp', status: 'failed' });
    expect(texts(later.phone)).toBe(textsBefore);

    // WhatsApp refuses the number as the reminder is handed over, and the next is asked of a number it refused.
    const atOnce = await offeredOnBoth();
    const before = texts(atOnce.phone);
    providers.messaging.failNext('whatsapp', atOnce.phone, 63003);
    const refused = await send(await quoteReminder(atOnce.partyId, atOnce.quote, { channel: 'whatsapp' }));
    providers.messaging.stopFailing('whatsapp', atOnce.phone);
    expect(refused).toMatchObject({ outcome: 'failed' });
    expect(
      await send(await quoteReminder(atOnce.partyId, atOnce.quote, { channel: 'whatsapp' })),
    ).toMatchObject({
      outcome: 'refused',
      reason: 'not_permitted',
    });
    expect(texts(atOnce.phone)).toBe(before);
  });

  it('counts the offer by its own bubble: another bubble failing neither repeats it nor keeps a reminder back', async () => {
    const customer = await writesIn('whatsapp', mobile());
    const first = turnOf(
      await send(await deskReply(customer.partyId, { body: 'Got that.\n---\nWhat is the postcode?' })),
    );
    await report(first, 'failed', (index) => index === 0);
    await report(first, 'delivered', (index) => index > 0);
    const next = await send(await deskReply(customer.partyId, { body: 'Thanks for the photos.' }));
    expect(next).toMatchObject({ outcome: 'sent' });
    expect(next).not.toHaveProperty('offer');
    expect(await offerClaims(customer.identifierId)).toHaveLength(1);
    const quote = await quoteGoes(customer.partyId);
    expect(await send(await quoteReminder(customer.partyId, quote, { channel: 'whatsapp' }))).toMatchObject({
      outcome: 'sent',
      channel: 'whatsapp',
    });
  });

  it('keeps an offer that arrived on the record when the rest of its reply goes on by email', async () => {
    const customer = await writesIn('whatsapp', mobile());
    await withBusiness(t.db, seeded.first, (scope) =>
      addIdentifier(scope, {
        partyId: customer.partyId,
        address: { kind: 'email', value: `kit.${serial++}@example.invalid` },
        source: 'staff',
        by: TEST,
      }),
    );
    const first = turnOf(
      await send(await deskReply(customer.partyId, { body: 'Got that.\n---\nWhat is the postcode?' })),
    );
    await report(first, 'delivered', (index) => index === 2);
    await report(first, 'failed', (index) => index === 0, 63003);
    expect(await turnRow(first)).toMatchObject({ channel: 'email' });
    const quote = randomUUID();
    const quoted = await deskReply(customer.partyId, {
      body: 'Your quote: https://handy.invalid/q/abc',
      quoteVersionId: quote,
    });
    expect(await send(quoted)).toMatchObject({ outcome: 'sent' });
    expect(await offered(customer.partyId, 'whatsapp', customer.identifierId, quote)).toBe(true);
  });

  it('holds an offer whose own bubble is on its way when the rest of its reply goes by email, and takes its late word', async () => {
    const fallsBackFirst = async (late: 'delivered' | 'failed') => {
      const customer = await writesIn('whatsapp', mobile());
      await withBusiness(t.db, seeded.first, (scope) =>
        addIdentifier(scope, {
          partyId: customer.partyId,
          address: { kind: 'email', value: `ash.${serial++}@example.invalid` },
          source: 'staff',
          by: TEST,
        }),
      );
      const first = turnOf(
        await send(await deskReply(customer.partyId, { body: 'Got that.\n---\nWhat is the postcode?' })),
      );
      await report(first, 'failed', (index) => index === 0, 63003);
      expect(await turnRow(first)).toMatchObject({ channel: 'email' });
      // They write on WhatsApp again, so the next reply goes there: the offer on its way is not repeated.
      await writesIn('whatsapp', customer.phone, 'Back on WhatsApp now');
      const again = await send(await deskReply(customer.partyId, { body: 'No problem.' }));
      expect(again).toMatchObject({ outcome: 'sent', channel: 'whatsapp' });
      expect(again).not.toHaveProperty('offer');
      await report(first, late, (index) => index === 2);
      return customer;
    };
    const arrived = await fallsBackFirst('delivered');
    const quote = randomUUID();
    const quoted = await deskReply(arrived.partyId, {
      body: 'Your quote: https://handy.invalid/q/abc',
      quoteVersionId: quote,
    });
    expect(await send(quoted)).toMatchObject({ outcome: 'sent' });
    expect(await offered(arrived.partyId, 'whatsapp', arrived.identifierId, quote)).toBe(true);

    const lost = await fallsBackFirst('failed');
    expect(await send(await deskReply(lost.partyId, { body: 'Thanks, noted.' }))).toMatchObject({
      outcome: 'sent',
      channel: 'whatsapp',
      offer: OFFER,
    });
  });

  it('neither repeats nor counts an offer whose hand-off got no answer, and goes again after a day with no word of it', async () => {
    const customer = await writesIn('whatsapp', mobile());
    // The provider takes both bubbles, and the answer to the offer's hand-off is lost on the way back.
    const dropping = createFakeProviders('drop', (message) => {
      if (message.body === REMINDER_OPT_OUT_LINE) throw new Error('socket hang up');
    });
    expect(
      await send(await deskReply(customer.partyId, { body: 'Got that.' }), t.db, dropping),
    ).toMatchObject({ outcome: 'failed' });
    expect(dropping.messaging.sent.map((m) => m.body)).toEqual(['Got that.', REMINDER_OPT_OUT_LINE]);
    const next = await send(await deskReply(customer.partyId, { body: 'Thanks for the photos.' }));
    expect(next).toMatchObject({ outcome: 'sent' });
    expect(next).not.toHaveProperty('offer');
    expect(await offerClaims(customer.identifierId)).toHaveLength(1);
    const quote = await quoteGoes(customer.partyId);
    expect(await offered(customer.partyId, 'whatsapp', customer.identifierId, quote)).toBe(false);

    // A day and an hour on, still with no word of it, they write again: this reply carries the offer.
    const dayLater = new Date(NOW.getTime() + 25 * 60 * 60 * 1000);
    await writesIn('whatsapp', customer.phone, 'Any news?', dayLater);
    const again = await sendMessage(
      t.db,
      seeded.first,
      await deskReply(customer.partyId, { body: 'Yes, Tuesday works.' }),
      { providers, now: () => dayLater },
    );
    expect(again).toMatchObject({ outcome: 'sent', channel: 'whatsapp', offer: OFFER });
    expect((await offerClaims(customer.identifierId)).map((claim) => claim.payload.attempt)).toEqual([0, 1]);
  });

  it('holds an offer the provider took beyond a day with no word of it, until its receipt says it failed', async () => {
    const customer = await writesIn('whatsapp', mobile());
    const first = turnOf(await send(await deskReply(customer.partyId, { body: 'Got that.' })));
    const replyAt = async (at: Date, body: string) => {
      await writesIn('whatsapp', customer.phone, 'Any news?', at);
      return sendMessage(t.db, seeded.first, await deskReply(customer.partyId, { body }), {
        providers,
        now: () => at,
      });
    };
    // Their phone is off, so no receipt comes for either bubble; a day and an hour on they write again.
    const dayLater = new Date(NOW.getTime() + 25 * 60 * 60 * 1000);
    const held = await replyAt(dayLater, 'Yes, Tuesday works.');
    expect(held).toMatchObject({ outcome: 'sent', channel: 'whatsapp' });
    expect(held).not.toHaveProperty('offer');
    // The offer's bubble is then reported failed: the next reply carries it.
    await report(first, 'failed', (index) => index === 1);
    expect(await replyAt(new Date(dayLater.getTime() + 60_000), 'See you then.')).toMatchObject({
      outcome: 'sent',
      offer: OFFER,
    });
  });

  it("finds a bubble's receipt only by the provider's id stored on it, when the answer to its hand-off was lost", async () => {
    const customer = await writesIn('whatsapp', mobile());
    // The provider takes the first bubble but its answer is lost on the way back, so the offer's bubble
    // after it is never handed over.
    const losing = createFakeProviders('lost', (message) => {
      if (message.body === 'Got that.') throw new Error('socket hang up');
    });
    // The provider's signed word on that first bubble lands as soon as its hand-off ends, before the
    // send settles.
    let reported = false;
    const db = new Proxy(t.db, {
      get(database, key) {
        if (key !== 'transaction') {
          const value: unknown = Reflect.get(database, key);
          return typeof value === 'function' ? value.bind(database) : value;
        }
        return async (work: Parameters<Database['transaction']>[0]) => {
          const result = await database.transaction(work);
          const taken = losing.messaging.sent.find((m) => m.to === customer.phone);
          if (!reported && taken?.turnId) {
            reported = true;
            await deliveryReported(
              t.db,
              seeded.first,
              {
                deliveryId: taken.id,
                status: 'delivered',
                correlation: { turnId: taken.turnId, channel: 'whatsapp' },
              },
              { providers: losing, now: () => NOW },
            );
          }
          return result;
        };
      },
    });
    const lost = await send(await deskReply(customer.partyId, { body: 'Got that.' }), db, losing);
    expect(lost).toMatchObject({ outcome: 'unknown' });
    expect(reported).toBe(true);
    expect(losing.messaging.sent.map((m) => m.body)).toEqual(['Got that.']);
    // The offer never went, so the next reply carries it.
    expect(await send(await deskReply(customer.partyId, { body: 'Thanks for the photos.' }))).toMatchObject({
      outcome: 'sent',
      offer: OFFER,
    });
  });

  it('leaves no offer on the text that carried a WhatsApp reply, even where its receipt came first', async () => {
    const customer = await writesIn('whatsapp', mobile());
    await writesIn('sms', customer.phone, 'Hello by text');
    // The text's signed receipt lands as soon as the text is handed over, before the send settles.
    let reported = false;
    const db = new Proxy(t.db, {
      get(database, key) {
        if (key !== 'transaction') {
          const value: unknown = Reflect.get(database, key);
          return typeof value === 'function' ? value.bind(database) : value;
        }
        return async (work: Parameters<Database['transaction']>[0]) => {
          const result = await database.transaction(work);
          const text = sentTo(customer.phone).find((m) => m.channel === 'sms');
          if (!reported && text?.turnId) {
            reported = true;
            await deliveryReported(
              t.db,
              seeded.first,
              {
                deliveryId: text.id,
                status: 'delivered',
                correlation: { turnId: text.turnId, channel: 'sms' },
              },
              { providers, now: () => NOW },
            );
          }
          return result;
        };
      },
    });
    providers.messaging.failNext('whatsapp', customer.phone, 63003);
    // The desk's call-request words are approved copy, so a text may carry them where WhatsApp refuses the number.
    const words = APPROVED_TEMPLATES.call_request!.body.replace('{{1}}', 'Sam');
    const sent = await send(await deskReply(customer.partyId, { body: words }), db);
    providers.messaging.stopFailing('whatsapp', customer.phone);
    expect(reported).toBe(true);
    expect(
      sentTo(customer.phone)
        .filter((m) => m.channel === 'sms')
        .map((m) => m.body),
    ).toEqual([words]);
    expect(await turnRow(turnOf(sent))).toMatchObject({
      channel: 'sms',
      status: 'delivered',
      body: words,
      lines: [],
    });
    // So the next text to the number is the first that carries it.
    expect(
      await send(await deskReply(customer.partyId, { channel: 'sms', body: 'Thanks, noted.' })),
    ).toMatchObject({ outcome: 'sent', channel: 'sms', offer: OFFER });
  });

  it.each([
    ['the one question about an unsure stop', 'communication_preference', UNSURE_STOP_QUESTION],
    ['an emergency call we are making now', 'call_offer_now', EMERGENCY_HOLDING_LINE],
  ])('goes on no reply carrying %s', async (_about, kind, text) => {
    const customer = await writesIn('whatsapp', mobile());
    const held = await send(
      await deskReply(customer.partyId, { body: text, lines: [{ kind, text, kbId: null }] }),
    );
    expect(held).toMatchObject({ outcome: 'sent' });
    expect(held).not.toHaveProperty('offer');
    expect(sentTo(customer.phone).at(-1)?.body).toBe(text);
    expect(await offerClaims(customer.identifierId)).toEqual([]);
    // The next ordinary reply carries it.
    expect(await send(await deskReply(customer.partyId))).toMatchObject({ outcome: 'sent', offer: OFFER });
  });

  it('goes again on the next reply when it failed to arrive', async () => {
    const customer = await writesIn('whatsapp', mobile());
    const first = turnOf(await send(await deskReply(customer.partyId, { body: 'Got that.' })));
    // The bubble that carried the offer never arrived.
    await report(first, 'failed', (index) => index === 1);
    const again = await send(await deskReply(customer.partyId, { body: 'What is the postcode?' }));
    expect(again).toMatchObject({ outcome: 'sent', offer: OFFER });
    expect(sentTo(customer.phone).at(-1)?.body).toBe(REMINDER_OPT_OUT_LINE);
    expect((await offerClaims(customer.identifierId)).map((claim) => claim.payload.attempt)).toEqual([0, 1]);
  });

  it('goes again to a changed number, and an offer to the old number lets no reminder go to the new one', async () => {
    const customer = await writesIn('whatsapp', mobile());
    await report(turnOf(await send(await deskReply(customer.partyId))), 'delivered');
    const quote = await quoteGoes(customer.partyId);
    expect(await offered(customer.partyId, 'whatsapp', customer.identifierId, quote)).toBe(true);
    const changed = mobile();
    await withBusiness(t.db, seeded.first, (scope) =>
      replaceIdentifier(scope, {
        partyId: customer.partyId,
        address: { kind: 'phone_e164', value: changed },
        source: 'staff',
        by: TEST,
      }),
    );
    expect(await identifierOf(changed)).toBe(customer.identifierId);
    await writesIn('whatsapp', changed, 'This is my new number');
    expect(await offered(customer.partyId, 'whatsapp', customer.identifierId, quote)).toBe(false);
    expect(await send(await quoteReminder(customer.partyId, quote, { channel: 'whatsapp' }))).toMatchObject({
      outcome: 'refused',
      reason: 'reminder_not_offered',
    });
    const again = await send(await deskReply(customer.partyId, { body: 'Thanks, noted.' }));
    expect(again).toMatchObject({ outcome: 'sent', offer: OFFER });
    expect(sentTo(changed).at(-1)?.body).toBe(REMINDER_OPT_OUT_LINE);
  });

  it('sends nothing to a number changed, even back again, after the reply was decided, and offers again there', async () => {
    const customer = await writesIn('whatsapp', mobile());
    const changed = mobile();
    // Staff change the number once the gate has decided the reply and claimed the offer for it, then
    // change it back: the value is the one decided, the record is not.
    let moved = false;
    const db = new Proxy(t.db, {
      get(database, key) {
        if (key !== 'transaction') {
          const value: unknown = Reflect.get(database, key);
          return typeof value === 'function' ? value.bind(database) : value;
        }
        return async (work: Parameters<Database['transaction']>[0]) => {
          const result = await database.transaction(work);
          if (!moved && (await offerClaims(customer.identifierId)).length > 0) {
            moved = true;
            for (const value of [changed, customer.phone])
              await withBusiness(t.db, seeded.first, (scope) =>
                replaceIdentifier(scope, {
                  partyId: customer.partyId,
                  address: { kind: 'phone_e164', value },
                  source: 'staff',
                  by: TEST,
                }),
              );
          }
          return result;
        };
      },
    });
    const decided = await send(await deskReply(customer.partyId), db);
    expect(moved).toBe(true);
    expect(decided).toMatchObject({ outcome: 'failed' });
    expect(sentTo(customer.phone)).toEqual([]);
    expect(sentTo(changed)).toEqual([]);

    await writesIn('whatsapp', customer.phone, 'Still this number');
    expect(await send(await deskReply(customer.partyId, { body: 'Thanks, noted.' }))).toMatchObject({
      outcome: 'sent',
      offer: OFFER,
    });
    expect(sentTo(customer.phone).at(-1)?.body).toBe(REMINDER_OPT_OUT_LINE);
  });

  it('goes without the offer by email where WhatsApp refuses the number, and the email then carries it', async () => {
    const customer = await writesIn('whatsapp', mobile());
    const email = `lee.${serial++}@example.invalid`;
    await withBusiness(t.db, seeded.first, (scope) =>
      addIdentifier(scope, {
        partyId: customer.partyId,
        address: { kind: 'email', value: email },
        source: 'staff',
        by: TEST,
      }),
    );
    providers.messaging.failNext('whatsapp', customer.phone, 63003);
    const instead = await send(await deskReply(customer.partyId, { body: 'Thanks. What is the postcode?' }));
    providers.messaging.stopFailing('whatsapp', customer.phone);
    expect(instead).toMatchObject({ outcome: 'sent', channel: 'email' });
    expect(instead).not.toHaveProperty('offer');
    expect(providers.email.sent.at(-1)).toMatchObject({ to: email, text: 'Thanks. What is the postcode?' });
    expect(await linesOf(turnOf(instead))).toEqual([]);

    // WhatsApp refused the number, so the next reply is written to the email address: it carries the offer.
    const next = await send(await deskReply(customer.partyId, { body: 'Thanks, noted.' }));
    expect(next).toMatchObject({ outcome: 'sent', channel: 'email', offer: OFFER });
    expect(providers.email.sent.at(-1)?.text).toBe(`Thanks, noted.\n\n${REMINDER_OPT_OUT_LINE}`);
  });
});
