/**
 * The offer to refuse quote reminders, as the one gate puts it on the desk's replies (HAO-2015): on
 * every channel, once to each channel and address, counted only once delivered there, and the quote
 * reminders it lets through bound to the channel and address they actually go to.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentActor, REMINDER_OPT_OUT_LINE, systemActor, type Actor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { addIdentifier, createParty, replaceIdentifier, reminderOptOutOffered } from '@handy-os/identity';
import { EMAIL_SIGN_OFF, quoteFollowUpWords, smsSegmentCount, SMS_MAX_SEGMENTS } from '@handy-os/desk';
import { deliveryReported, sendMessage, type OutboundMessage, type SendResult } from './gate';
import { receiveMessage } from './inbound';
import { customerInputSequence } from './inbound-currentness';
import { createFakeProviders, type FakeProviders } from './providers/fakes';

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

async function writesIn(channel: 'whatsapp' | 'sms', phone: string, body = 'Hi, can you fix my tap?') {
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
    { now: () => NOW },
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

/** The second quote follow-up as the worker sends it: a reminder that needs the offer first. */
const quoteReminder = async (
  partyId: string,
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
  quoteReminder: true,
  ...over,
});

const send = (message: OutboundMessage) =>
  sendMessage(t.db, seeded.first, message, { providers, now: () => NOW });

const sentTo = (to: string) => providers.messaging.sent.filter((m) => m.to === to);

function turnOf(result: SendResult): string {
  if (!('turnId' in result) || !result.turnId) throw new Error(`no turn: ${JSON.stringify(result)}`);
  return result.turnId;
}

/** Every provider message of the turn reported with this status. */
async function report(turnId: string, status: 'delivered' | 'failed', only?: (index: number) => boolean) {
  const parts = [...providers.messaging.sent, ...providers.email.sent].filter((m) => m.turnId === turnId);
  for (const [index, part] of parts.entries())
    if (!only || only(index))
      await deliveryReported(
        t.db,
        seeded.first,
        { deliveryId: part.id, status, ...(status === 'failed' ? { code: null } : {}) },
        { providers, now: () => NOW },
      );
}

const offered = (partyId: string, channel: 'whatsapp' | 'sms' | 'email', identifierId: string) =>
  withBusiness(t.db, seeded.first, (scope) =>
    reminderOptOutOffered(scope, partyId, { channel, identifierId }),
  );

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
      { payload: { identifierId: customer.identifierId, channel: 'whatsapp', attempt: 0 } },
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
    expect(await offered(customer.partyId, 'whatsapp', customer.identifierId)).toBe(false);
    expect(await send(await quoteReminder(customer.partyId, { channel: 'whatsapp' }))).toMatchObject({
      outcome: 'refused',
      reason: 'reminder_not_offered',
    });

    await report(offer, 'delivered');
    expect(await offered(customer.partyId, 'whatsapp', customer.identifierId)).toBe(true);
    expect(await offered(customer.partyId, 'email', await identifierOf(email))).toBe(false);
    // The same number by text is another recipient: the offer reached their WhatsApp only.
    expect(await offered(customer.partyId, 'sms', customer.identifierId)).toBe(false);
    expect(await send(await quoteReminder(customer.partyId, { channel: 'email' }))).toMatchObject({
      outcome: 'refused',
      reason: 'reminder_not_offered',
    });
    expect(await send(await quoteReminder(customer.partyId, { channel: 'whatsapp' }))).toMatchObject({
      outcome: 'sent',
      channel: 'whatsapp',
    });
  });

  it('keeps a quote reminder off a text in place of WhatsApp where no offer reached the text', async () => {
    const customer = await writesIn('whatsapp', mobile());
    // They have texted us too, so the approved reminder words could go by text if WhatsApp refused them.
    await writesIn('sms', customer.phone, 'Hello by text');
    await report(turnOf(await send(await deskReply(customer.partyId))), 'delivered');
    providers.messaging.failNext('whatsapp', customer.phone, 63003);
    const result = await send(await quoteReminder(customer.partyId, { channel: 'whatsapp' }));
    providers.messaging.stopFailing('whatsapp', customer.phone);
    expect(result).toMatchObject({ outcome: 'failed' });
    expect(sentTo(customer.phone).filter((m) => m.channel === 'sms')).toEqual([]);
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
    expect(await offered(customer.partyId, 'whatsapp', customer.identifierId)).toBe(false);
    expect(await send(await quoteReminder(customer.partyId, { channel: 'whatsapp' }))).toMatchObject({
      outcome: 'refused',
      reason: 'reminder_not_offered',
    });
    const again = await send(await deskReply(customer.partyId, { body: 'Thanks, noted.' }));
    expect(again).toMatchObject({ outcome: 'sent', offer: OFFER });
    expect(sentTo(changed).at(-1)?.body).toBe(REMINDER_OPT_OUT_LINE);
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
