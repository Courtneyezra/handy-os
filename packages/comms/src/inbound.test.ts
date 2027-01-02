import { customerInputSequence } from './inbound-currentness';
/**
 * What arrives: every channel lands as a turn on the event record, in one business, once, from an
 * address in its one stored form.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { listOpenExceptions, readCommunicationRecovery, resolveException } from '@handy-os/desk';
import { eq } from 'drizzle-orm';
import {
  optOutBarring,
  recordMarketingConsent,
  hasMarketingConsent,
  recordOptOut,
  optOutsExceptReminderRefusals,
  optOutsOfParty,
  reminderOfferedOnForm,
  reminderRefusedOnEnquiry,
} from '@handy-os/identity';
import {
  createTestDatabase,
  failure,
  refuseInserts,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { deskEmailFor } from './conversations';
import { attributeTurnToJob } from './live-jobs';
import { deliveryReported, sendMessage } from './gate';
import { inboundDocumentIds, inboundUnopened, MAX_CUSTOMER_MEDIA_BYTES } from './inbound-media';
import { recordClassifiedOptOut } from './classified-opt-out';
import { parseMailbox } from './prefilter';
import {
  MAX_EMAIL_MEDIA,
  readCallRecording,
  receiveEmail,
  receiveForm,
  receiveMessage,
  recordCallRecording,
  recordCallStatus,
  type InboundMessage,
} from './inbound';
import { escalateInboundReceiptInScope, keepInboundForRetry, retryInboundReceipt } from './inbound-receipts';
import { createFakeProviders, type FakeProviders } from './providers/fakes';
import type { ReceivedEmail } from './providers/types';

const NOW = new Date('2026-10-06T12:00:00Z');
const now = () => NOW;

let t: TestDatabase;
let seeded: SeededBusinesses;
let providers: FakeProviders;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  providers = createFakeProviders();
});
afterAll(() => t.close());

let serial = 500;
const mobile = () => `+447700900${serial++}`;
const sid = (prefix = 'SM') => `${prefix}${randomUUID().replaceAll('-', '')}`;

const whatsapp = (
  from: string,
  over: Partial<InboundMessage> = {},
  business: SeededBusiness = seeded.first,
): InboundMessage => ({
  channel: 'whatsapp',
  from: `whatsapp:${from}`,
  to: `whatsapp:${business.businessPhone}`,
  body: 'Hi, my kitchen tap is dripping.',
  providerMessageId: sid(),
  ...over,
});
const receive = (message: InboundMessage, business: SeededBusiness = seeded.first) =>
  receiveMessage(t.db, business, message, { now });

const count = async (table: string, business: SeededBusiness) =>
  (
    await t.admin<{ n: number }>(`select count(*)::int as n from ${table} where business_id = $1`, [
      business.businessId,
    ])
  )[0]!.n;

describe('an inbound WhatsApp or SMS', () => {
  it('from a new number becomes a party, an E.164 identifier, a conversation and a turn, each with its event, in the one business', async () => {
    const phone = mobile();
    const elsewhere = await count('events', seeded.second);
    const message = whatsapp(phone, { profileName: 'Karen Doyle' });
    const result = await receive(message);
    expect(result).toMatchObject({ outcome: 'recorded', newParty: true, optOut: null, documents: 0 });
    if (result.outcome !== 'recorded') return;

    const [party] = await t.admin(
      `select business_id, display_name, created_from from parties where id = $1`,
      [result.partyId],
    );
    expect(party).toEqual({
      business_id: seeded.first.businessId,
      display_name: 'Karen Doyle',
      created_from: 'whatsapp',
    });
    const identifiers = await t.admin(
      `select kind, value, proven_on, source from party_identifiers where party_id = $1`,
      [result.partyId],
    );
    expect(identifiers).toEqual([
      { kind: 'phone_e164', value: phone, proven_on: 'whatsapp', source: 'whatsapp' },
    ]);
    const [turn] = await t.admin(
      `select business_id, conversation_id, direction, channel, status, body, delivery_id, approver from turns where id = $1`,
      [result.turnId],
    );
    expect(turn).toEqual({
      business_id: seeded.first.businessId,
      conversation_id: result.conversationId,
      direction: 'inbound',
      channel: 'whatsapp',
      status: 'received',
      body: 'Hi, my kitchen tap is dripping.',
      delivery_id: message.providerMessageId,
      approver: null,
    });

    const recorded = await t.admin<{
      type: string;
      actor: string;
      business_id: string;
      channel: string | null;
    }>(`select type, actor, business_id, channel from events where party_id = $1 order by seq`, [
      result.partyId,
    ]);
    expect(recorded.map((e) => e.type)).toEqual([
      'party.created',
      'party.identifier_added',
      'conversation.opened',
      'turn.recorded',
    ]);
    expect(recorded.every((e) => e.business_id === seeded.first.businessId)).toBe(true);
    // The turn is the person's own; the bookkeeping round it is the system's.
    expect(recorded.at(-1)).toMatchObject({ actor: partyActor(result.partyId), channel: 'whatsapp' });
    expect(recorded[0]!.actor).toBe(systemActor('intake'));
    // No event carries the number or the words.
    const payloads = await t.admin<{ payload: unknown }>(`select payload from events where party_id = $1`, [
      result.partyId,
    ]);
    expect(JSON.stringify(payloads)).not.toMatch(/7700900|dripping|Karen/);
    expect(await count('events', seeded.second)).toBe(elsewhere);
  });

  it('every spelling of one number, on either channel, is the same person and one stored identifier', async () => {
    const phone = mobile();
    const national = `0${phone.slice(3, 7)} ${phone.slice(7)}`;
    const first = await receive(whatsapp(phone));
    const spellings = [
      whatsapp(phone, { from: `whatsapp:${phone.slice(1)}` }),
      whatsapp(phone, { from: `${phone.slice(1)}@c.us` }),
      { ...whatsapp(phone), channel: 'sms' as const, from: national, to: seeded.first.businessPhone },
      {
        ...whatsapp(phone),
        channel: 'sms' as const,
        from: `+44 (0)${national.slice(1)}`,
        to: `0${seeded.first.businessPhone.slice(3)}`,
      },
    ];
    for (const message of spellings) {
      const again = await receive(message);
      expect(again, message.from).toMatchObject({
        outcome: 'recorded',
        newParty: false,
        partyId: (first as { partyId: string }).partyId,
      });
    }
    const stored = await t.admin(
      `select value from party_identifiers where business_id = $1 and value like $2`,
      [seeded.first.businessId, `%${phone.slice(-6)}%`],
    );
    expect(stored).toEqual([{ value: phone }]);
    expect(
      await t.admin(`select 1 from conversations where party_id = $1`, [
        (first as { partyId: string }).partyId,
      ]),
    ).toHaveLength(1);
  });

  it('a replay of the same provider message records nothing', async () => {
    const message = whatsapp(mobile());
    expect((await receive(message)).outcome).toBe('recorded');
    const before = await count('events', seeded.first);
    expect(await receive(message)).toEqual({ outcome: 'duplicate' });
    expect(await receive({ ...message, body: 'tampered' })).toEqual({ outcome: 'duplicate' });
    expect(await count('events', seeded.first)).toBe(before);
    expect(
      await t.admin(`select 1 from turns where delivery_id = $1`, [message.providerMessageId]),
    ).toHaveLength(1);
  });

  it('refuses a sender it cannot parse, a number that is not this business’s, and its own number looped back', async () => {
    const before = await count('events', seeded.first);
    for (const from of ['whatsapp:anonymous', 'HANDYCO', '0803 123 4567', ''])
      expect(await receive(whatsapp(mobile(), { from })), from).toEqual({
        outcome: 'refused',
        reason: 'unparseable_sender',
      });
    // Sent to the other business's number, on this business's route.
    expect(await receive(whatsapp(mobile(), { to: `whatsapp:${seeded.second.businessPhone}` }))).toEqual({
      outcome: 'refused',
      reason: 'not_our_address',
    });
    expect(await receive(whatsapp(mobile(), { to: '' }))).toEqual({
      outcome: 'refused',
      reason: 'not_our_address',
    });
    expect(await receive(whatsapp(seeded.first.businessPhone))).toEqual({
      outcome: 'refused',
      reason: 'own_address',
    });
    expect(await count('events', seeded.first)).toBe(before);
  });

  it('the same person writing to two businesses is two parties, each in its own business', async () => {
    const phone = mobile();
    const here = await receive(whatsapp(phone));
    const there = await receive(whatsapp(phone, {}, seeded.second), seeded.second);
    expect(here.outcome).toBe('recorded');
    expect(there).toMatchObject({ outcome: 'recorded', newParty: true });
    const rows = await t.admin<{ business_id: string }>(
      `select business_id from party_identifiers where value = $1`,
      [phone],
    );
    expect(rows.map((r) => r.business_id).sort()).toEqual(
      [seeded.first.businessId, seeded.second.businessId].sort(),
    );
  });

  it('keeps photos and videos as documents pointing at the provider, and counts what it did not keep', async () => {
    const result = await receive(
      whatsapp(mobile(), {
        media: [
          { contentType: 'image/jpeg', ref: 'twilio/messages/MM1/media/ME1' },
          { contentType: 'video/mp4', ref: 'twilio/messages/MM1/media/ME2' },
          { contentType: 'application/pdf', ref: 'twilio/messages/MM1/media/ME3' },
        ],
      }),
    );
    expect(result).toMatchObject({ outcome: 'recorded', documents: 2, mediaSkipped: 1 });
    if (result.outcome !== 'recorded') return;
    const [turn] = await t.admin<{ media: string[] }>(`select media from turns where id = $1`, [
      result.turnId,
    ]);
    expect(inboundUnopened(turn!.media)).toEqual(['document']);
    const kept = await t.admin(
      `select kind, storage_key, durability, party_id from documents where id = any($1::uuid[]) order by storage_key`,
      [inboundDocumentIds(turn!.media)],
    );
    expect(kept).toEqual([
      {
        kind: 'customer_photo',
        storage_key: 'provider/twilio/messages/MM1/media/ME1',
        durability: 'local_only',
        party_id: result.partyId,
      },
      {
        kind: 'customer_video',
        storage_key: 'provider/twilio/messages/MM1/media/ME2',
        durability: 'local_only',
        party_id: result.partyId,
      },
    ]);
    // A UK long code cannot receive MMS.
    const sms = await receive({
      ...whatsapp(mobile()),
      channel: 'sms',
      to: seeded.first.businessPhone,
      media: [{ contentType: 'image/jpeg', ref: 'x' }],
    });
    expect(sms).toMatchObject({ outcome: 'recorded', documents: 0, mediaSkipped: 1 });
  });

  it('the database itself refuses a phone that is not E.164 and an email that is not lower case', async () => {
    const insert = (kind: 'phone_e164' | 'email', value: string) =>
      withBusiness(t.db, seeded.first, ({ tx, businessId }) =>
        tx
          .insert(schema.partyIdentifiers)
          .values({ businessId, partyId: seeded.first.parties.tenant, kind, value, source: 'test' }),
      );
    for (const phone of ['07700 900123', '447700900123', '447700900123@c.us', '+44 7700 900123'])
      expect(await failure(insert('phone_e164', phone)), phone).toMatch(/party_identifiers_phone_check/);
    expect(await failure(insert('email', 'Karen@Example.invalid'))).toMatch(/party_identifiers_email_check/);
    expect(await failure(insert('email', 'not-an-address'))).toMatch(/party_identifiers_email_check/);
  });
});

// A bug fix for lost messages: one intake failed on is taken in again from the queue, and Ben is
// carded if it never is.
describe('a message intake could not take in', () => {
  const diskFull = Object.assign(new Error('could not extend file'), { name: 'DatabaseError' });
  const later = (ms: number) => () => new Date(NOW.getTime() + ms);
  const keep = async (message: InboundMessage) => {
    await keepInboundForRetry(t.db, seeded.first, message, diskFull, { now });
    const [row] = await t.admin<{ id: string }>(
      `select id from inbound_receipts where provider_message_id = $1`,
      [message.providerMessageId],
    );
    return row!.id;
  };
  const receiptRow = async (id: string) =>
    (
      await t.admin(
        `select status, sender, body, profile_name, redacted_at is not null as removed
           from inbound_receipts where id = $1`,
        [id],
      )
    )[0];
  const turnsOf = (providerMessageId: string) =>
    t.admin(`select body, occurred_at, status from turns where delivery_id = $1`, [providerMessageId]);
  const cardsFor = (receiptId: string) =>
    withBusiness(t.db, seeded.first, async (scope) => {
      const rows = (await listOpenExceptions(scope)).filter(
        (row) => row.kind === 'held' && row.context.recovery?.sourceId === receiptId,
      );
      return Promise.all(
        rows.map(async (row) => ({
          conversationId: row.kind === 'held' ? row.conversationId : null,
          recovery: row.kind === 'held' ? await readCommunicationRecovery(scope, row) : undefined,
        })),
      );
    });
  const escalate = (receiptId: string) =>
    withBusiness(t.db, seeded.first, (scope) =>
      escalateInboundReceiptInScope(scope, { receiptId, attempts: 5, at: later(8 * 60_000)() }),
    );

  it('is recorded once, at the time it arrived, and its kept words are then removed', async () => {
    const message = whatsapp(mobile(), {
      body: 'The loft hatch will not close.',
      profileName: 'Karen Doyle',
    });
    const id = await keep(message);
    expect(await keep(message)).toBe(id);

    expect(await retryInboundReceipt(t.db, seeded.first, id, { now: later(30_000) })).toMatchObject({
      outcome: 'recorded',
    });
    expect(await retryInboundReceipt(t.db, seeded.first, id, { now: later(60_000) })).toBe('skipped');

    expect(await turnsOf(message.providerMessageId)).toEqual([
      { body: 'The loft hatch will not close.', occurred_at: NOW, status: 'received' },
    ]);
    expect(await receiptRow(id)).toEqual({
      status: 'recorded',
      sender: null,
      body: '',
      profile_name: null,
      removed: true,
    });
    expect(await cardsFor(id)).toEqual([]);
  });

  it('stays kept with its words when a try fails again', async () => {
    const phone = mobile();
    const message = whatsapp(phone, { body: 'The side gate hinge has sheared.' });
    const id = await keep(message);
    const lift = await refuseInserts(t, 'turns', `new.body = 'The side gate hinge has sheared.'`);
    try {
      expect(await failure(retryInboundReceipt(t.db, seeded.first, id, { now: later(30_000) }))).toContain(
        'No space left on device',
      );
    } finally {
      await lift();
    }
    expect(await turnsOf(message.providerMessageId)).toEqual([]);
    expect(await receiptRow(id)).toMatchObject({
      status: 'pending',
      sender: phone,
      body: 'The side gate hinge has sheared.',
    });
  });

  it('after its last try, opens the conversation and gives Ben one card holding the words', async () => {
    const phone = mobile();
    const message: InboundMessage = {
      ...whatsapp(phone, {
        body: 'Water is coming through the kitchen ceiling.',
        profileName: 'Karen Doyle',
      }),
      channel: 'sms',
      from: phone,
      to: seeded.first.businessPhone,
    };
    const id = await keep(message);
    await escalate(id);
    await escalate(id);

    const cards = await cardsFor(id);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.recovery).toMatchObject({
      failureKind: 'inbound_not_recorded',
      attempts: 5,
      originalMessage: 'Water is coming through the kitchen ceiling.',
      request: 'Water is coming through the kitchen ceiling.',
      reason: 'This text message could not be recorded, so it is not on the conversation.',
      evidence: ['DatabaseError'],
    });
    expect(
      await t.admin(
        `select p.display_name, i.value from conversations c
           join parties p on p.business_id = c.business_id and p.id = c.party_id
           join party_identifiers i on i.business_id = p.business_id and i.party_id = p.id
          where c.id = $1`,
        [cards[0]!.conversationId],
      ),
    ).toEqual([{ display_name: 'Karen Doyle', value: phone }]);
    expect(await turnsOf(message.providerMessageId)).toEqual([]);
    expect(await receiptRow(id)).toMatchObject({ status: 'failed', sender: phone, removed: false });
    // A try the queue still held finds the card raised and takes nothing in.
    expect(await retryInboundReceipt(t.db, seeded.first, id, { now: later(9 * 60_000) })).toBe('skipped');
  });

  it('still stops contact when the message it could not record was a STOP', async () => {
    const phone = mobile();
    const id = await keep(whatsapp(phone, { body: 'STOP' }));
    await escalate(id);
    expect(
      await t.admin(
        `select c.kind, c.scope, c.recorded_from_turn_id from consents c
           join party_identifiers i on i.business_id = c.business_id and i.id = c.party_identifier_id
          where i.value = $1`,
        [phone],
      ),
    ).toEqual([{ kind: 'opt_out', scope: 'all', recorded_from_turn_id: null }]);
  });
});

describe('a STOP', () => {
  const optOuts = (partyId: string) =>
    t.admin(
      `select c.kind, c.scope, c.channel, c.recorded_from_turn_id, i.value from consents c join party_identifiers i on i.id = c.party_identifier_id where i.party_id = $1 and c.lifted_at is null order by c.recorded_at`,
      [partyId],
    );

  it.each([
    ['whatsapp', 'I have received no messages about my quote'],
    ['sms', 'I received no texts about my booking'],
    ['whatsapp', "my texts aren't coming through"],
  ] as const)('keeps marketing consent after a %s delivery-status report', async (channel, body) => {
    const phone = mobile();
    const first = await receive(whatsapp(phone, { channel, body: 'Please quote for my tap.' }));
    if (first.outcome !== 'recorded') throw Error(first.outcome);
    const [identifier] = await t.admin<{ id: string }>(
      'select id from party_identifiers where business_id=$1 and party_id=$2',
      [seeded.first.businessId, first.partyId],
    );
    await withBusiness(t.db, seeded.first, (scope) =>
      recordMarketingConsent(scope, {
        identifierId: identifier!.id,
        partyId: first.partyId,
        channel,
        turnId: first.turnId,
        by: partyActor(first.partyId),
      }),
    );
    const result = await receive(whatsapp(phone, { channel, body }));
    expect(result).toMatchObject({ outcome: 'recorded', optOut: null, partyId: first.partyId });
    expect(await optOuts(first.partyId)).toEqual([
      { kind: 'consent', scope: 'marketing', channel, recorded_from_turn_id: first.turnId, value: phone },
    ]);
    expect(await withBusiness(t.db, seeded.first, (scope) => hasMarketingConsent(scope, first.partyId))).toBe(
      true,
    );
  });

  it.each(['whatsapp', 'sms'] as const)(
    'keeps ordinary anything-else requests distinct from withdrawal on %s',
    async (channel) => {
      for (const [body, expected] of [
        [
          'Does my quote include materials or anything else, can you come on Friday, and please do not call me?',
          'call',
        ],
        ['Does my quote include materials or anything else?', null],
        ["don't message me or anything else", 'all'],
        ["don't call me or anything else", 'all'],
      ] as const) {
        const phone = mobile();
        const result = await receive(whatsapp(phone, { channel, body }));
        expect(result).toMatchObject({ outcome: 'recorded', optOut: null });
        if (result.outcome === 'recorded' && expected)
          await withBusiness(t.db, seeded.first, (scope) =>
            recordClassifiedOptOut(scope, {
              partyId: result.partyId,
              turnIds: [result.turnId],
              kind: expected === 'call' ? 'call_only' : 'all_contact',
              at: now(),
            }),
          );
        if (result.outcome !== 'recorded') throw Error(result.outcome);
        expect(await optOuts(result.partyId)).toEqual(
          expected
            ? [
                {
                  kind: 'opt_out',
                  scope: expected,
                  channel,
                  recorded_from_turn_id: result.turnId,
                  value: phone,
                },
              ]
            : [],
        );
      }
    },
  );

  it.each(['whatsapp', 'sms'] as const)(
    'persists an explicit call-only verdict after %s ingress and preserves marketing grants',
    async (channel) => {
      const phone = mobile();
      const first = await receive(whatsapp(phone, { channel, body: 'Please quote for my tap.' }));
      if (first.outcome !== 'recorded') throw Error(first.outcome);
      const [identifier] = await t.admin<{ id: string }>(
        'select id from party_identifiers where business_id=$1 and party_id=$2',
        [seeded.first.businessId, first.partyId],
      );
      await withBusiness(t.db, seeded.first, (scope) =>
        recordMarketingConsent(scope, {
          identifierId: identifier!.id,
          partyId: first.partyId,
          channel,
          by: partyActor(first.partyId),
          turnId: first.turnId,
        }),
      );
      const result = await receive(whatsapp(phone, { channel, body: "don't call me, text only" }));
      expect(result).toMatchObject({ outcome: 'recorded', optOut: null, partyId: first.partyId });
      if (result.outcome === 'recorded')
        await withBusiness(t.db, seeded.first, (scope) =>
          recordClassifiedOptOut(scope, {
            partyId: result.partyId,
            turnIds: [result.turnId],
            kind: 'call_only',
            at: now(),
          }),
        );
      if (result.outcome !== 'recorded') throw Error(result.outcome);
      expect(await optOuts(first.partyId)).toEqual([
        { kind: 'consent', scope: 'marketing', channel, recorded_from_turn_id: first.turnId, value: phone },
        {
          kind: 'opt_out',
          scope: 'call',
          channel,
          recorded_from_turn_id: result.turnId,
          value: phone,
        },
      ]);
      await withBusiness(t.db, seeded.first, async (scope) => {
        expect(await hasMarketingConsent(scope, first.partyId)).toBe(true);
        expect(await optOutBarring(scope, first.partyId, 'service_reply')).toBeNull();
        expect(await optOutBarring(scope, first.partyId, 'marketing')).toBeNull();
        expect(await optOutBarring(scope, first.partyId, 'service_reply', { channel: 'call' })).toMatchObject(
          { scope: 'call' },
        );
      });
      const repeated = await receive(whatsapp(phone, { channel, body: 'Please do not call me.' }));
      expect(repeated).toMatchObject({ outcome: 'recorded', optOut: null });
      if (repeated.outcome !== 'recorded') throw Error(repeated.outcome);
      await withBusiness(t.db, seeded.first, async (scope) => {
        const input = {
          partyId: repeated.partyId,
          turnIds: [repeated.turnId],
          kind: 'call_only' as const,
          at: now(),
        };
        await recordClassifiedOptOut(scope, input);
        await recordClassifiedOptOut(scope, input);
      });
      expect(await optOuts(first.partyId)).toHaveLength(2);
      expect(
        await t.admin(
          "select payload,channel from events where business_id=$1 and party_id=$2 and type='consent.recorded' order by seq",
          [seeded.first.businessId, first.partyId],
        ),
      ).toEqual([
        { payload: { kind: 'consent', scope: 'marketing' }, channel },
        { payload: { kind: 'opt_out', scope: 'call' }, channel },
        { payload: { kind: 'opt_out', scope: 'call' }, channel },
      ]);
      expect(await optOuts(first.partyId)).toContainEqual({
        kind: 'opt_out',
        scope: 'call',
        channel,
        recorded_from_turn_id: repeated.turnId,
        value: phone,
      });
    },
  );

  it.each(['whatsapp', 'sms'] as const)(
    'persists explicit all-contact verdicts after conjunction-linked %s input',
    async (channel) => {
      for (const body of ["Please don't call me, and no texts either.", "don't call, no messages"]) {
        const phone = mobile();
        const message = whatsapp(phone, { channel, body });
        const result = await receive(message);
        expect(result).toMatchObject({ outcome: 'recorded', optOut: null });
        if (result.outcome === 'recorded')
          await withBusiness(t.db, seeded.first, (scope) =>
            recordClassifiedOptOut(scope, {
              partyId: result.partyId,
              turnIds: [result.turnId],
              kind: 'all_contact',
              at: now(),
            }),
          );
        if (result.outcome !== 'recorded') throw Error(result.outcome);
        expect(await optOuts(result.partyId)).toEqual([
          {
            kind: 'opt_out',
            scope: 'all',
            channel,
            recorded_from_turn_id: result.turnId,
            value: phone,
          },
        ]);
        expect(
          await t.admin(
            "select actor,channel,payload from events where business_id=$1 and party_id=$2 and type='consent.recorded'",
            [seeded.first.businessId, result.partyId],
          ),
        ).toEqual([
          { actor: partyActor(result.partyId), channel, payload: { kind: 'opt_out', scope: 'all' } },
        ]);
        expect(await receive(message)).toEqual({ outcome: 'duplicate' });
        expect(await optOuts(result.partyId)).toHaveLength(1);
      }
    },
  );

  it('is recorded on the address it arrived on, with the turn that said it, and nothing is sent back', async () => {
    const phone = mobile();
    const wiresBefore = providers.messaging.sent.length;
    const result = await receive(whatsapp(phone, { body: 'STOP' }));
    expect(result).toMatchObject({ outcome: 'recorded', optOut: 'all' });
    if (result.outcome !== 'recorded') return;
    expect(await optOuts(result.partyId)).toEqual([
      {
        kind: 'opt_out',
        scope: 'all',
        channel: 'whatsapp',
        recorded_from_turn_id: result.turnId,
        value: phone,
      },
    ]);
    const [event] = await t.admin(
      `select actor, payload from events where type = 'consent.recorded' and party_id = $1`,
      [result.partyId],
    );
    expect(event).toEqual({
      actor: partyActor(result.partyId),
      payload: { kind: 'opt_out', scope: 'all' },
    });
    expect(providers.messaging.sent).toHaveLength(wiresBefore);
    // Saying it again adds no second row.
    await receive(whatsapp(phone, { body: 'stop' }));
    expect(await optOuts(result.partyId)).toHaveLength(1);
  });

  it('defers both contact language and job wording without mutating ingress consent', async () => {
    for (const body of ['Do not contact me again', 'Can you stop the leak under my sink?']) {
      const result = await receive(whatsapp(mobile(), { body }));
      expect(result).toMatchObject({ outcome: 'recorded', optOut: null });
      if (result.outcome !== 'recorded') throw Error(result.outcome);
      expect(await optOuts(result.partyId)).toEqual([]);
    }
  });

  it('is honoured by the gate: marketing is refused, their own enquiry is still answered, and a do-not-contact gets nothing', async () => {
    const operator = partyActor(seeded.first.parties.operator);
    const gate = async (toPartyId: string, sender: 'desk.human_reply' | 'system.lead_followup') =>
      sendMessage(
        t.db,
        seeded.first,
        {
          preparedThrough: await withBusiness(t.db, seeded.first, (scope) =>
            customerInputSequence(scope, toPartyId),
          ),
          sender,
          approver: sender === 'desk.human_reply' ? operator : systemActor('lead_followup'),
          toPartyId,
          body: 'Hello again',
          idempotencyKey: `test:${randomUUID()}`,
        },
        { providers, now },
      );
    const stopped = await receive(whatsapp(mobile(), { body: 'Please quote for my tap.' }));
    if (stopped.outcome !== 'recorded') throw Error(stopped.outcome);
    const partyId = stopped.partyId;
    const [identifier] = await t.admin<{ id: string }>(
      'select id from party_identifiers where business_id=$1 and party_id=$2',
      [seeded.first.businessId, partyId],
    );
    await withBusiness(t.db, seeded.first, (scope) =>
      recordOptOut(scope, {
        identifierId: identifier!.id,
        partyId,
        scope: 'marketing',
        channel: 'whatsapp',
        turnId: stopped.turnId,
        by: partyActor(partyId),
      }),
    );
    expect(await gate(partyId, 'system.lead_followup')).toMatchObject({
      outcome: 'refused',
      reason: 'opted_out',
    });
    expect(await gate(partyId, 'desk.human_reply')).toMatchObject({ outcome: 'sent' });

    const gone = await receive({
      ...whatsapp(mobile(), { body: 'leave me alone' }),
      channel: 'sms',
      to: seeded.first.businessPhone,
    });
    if (gone.outcome !== 'recorded') throw Error(gone.outcome);
    await withBusiness(t.db, seeded.first, (scope) =>
      recordClassifiedOptOut(scope, {
        partyId: gone.partyId,
        turnIds: [gone.turnId],
        kind: 'all_contact',
        at: now(),
      }),
    );
    expect(await gate((gone as { partyId: string }).partyId, 'desk.human_reply')).toMatchObject({
      outcome: 'refused',
      reason: 'opted_out',
    });
  });
});

describe('an inbound email', () => {
  const email = (over: Partial<ReceivedEmail> = {}): ReceivedEmail => {
    const id = randomUUID();
    const received: ReceivedEmail = {
      id,
      from: `karen.${serial++}@example.invalid`,
      to: [seeded.first.businessEmail],
      subject: 'Overflowing gutters',
      text: 'Hi, my gutters are overflowing at the front. Can you quote to clear them?',
      html: null,
      headers: {},
      messageId: `<${id}@mail.example.invalid>`,
      attachments: [],
      ...over,
    };
    providers.email.inbox.set(received.id, received);
    return received;
  };
  const take = (received: ReceivedEmail, business: SeededBusiness = seeded.first) =>
    receiveEmail(t.db, business, { emailId: received.id }, { email: providers.email, now });

  it.each([
    ['Please do not call me.', 'call'],
    ["don't call me, text only", 'call'],
    ["Please don't call me. No texts either.", 'all'],
    ['STOP', 'all'],
    [
      'Does my quote include materials or anything else, can you come on Friday, and please do not call me?',
      'call',
    ],
    ["don't call me or anything else", 'all'],
    ["Please don't call me, and no texts either.", 'all'],
    ["don't call, no messages", 'all'],
    ['I received no texts about my booking, and stop messaging me.', 'all'],
  ])('persists an explicit verdict linked to the full email source: %s', async (text, expected) => {
    const received = email({ subject: 'Re:', text });
    const result = await take(received);
    expect(result).toMatchObject({ outcome: 'recorded', optOut: null });
    if (result.outcome === 'recorded' && expected)
      await withBusiness(t.db, seeded.first, (scope) =>
        recordClassifiedOptOut(scope, {
          partyId: result.partyId,
          turnIds: [result.turnId],
          kind: expected === 'call' ? 'call_only' : 'all_contact',
          at: now(),
        }),
      );
    if (result.outcome !== 'recorded') throw Error(result.outcome);
    expect(
      await t.admin(
        'select scope,channel,recorded_from_turn_id from consents where business_id=$1 and recorded_from_turn_id=$2',
        [seeded.first.businessId, result.turnId],
      ),
    ).toEqual([{ scope: expected, channel: 'email', recorded_from_turn_id: result.turnId }]);
  });
  it.each(['I have received no messages about my quote', 'I received no texts about my booking'])(
    'keeps an email delivery-status report out of withdrawals: %s',
    async (text) => {
      const result = await take(email({ subject: 'Re:', text }));
      expect(result).toMatchObject({ outcome: 'recorded', optOut: null });
      if (result.outcome !== 'recorded') throw Error(result.outcome);
      expect(
        await t.admin('select id from consents where business_id=$1 and recorded_from_turn_id=$2', [
          seeded.first.businessId,
          result.turnId,
        ]),
      ).toEqual([]);
    },
  );

  it.each([
    ['Quote update', 'I have received no messages about my quote', null],
    ['Quote update', 'I received no texts about my booking', null],
    ['STOP', 'I have received no messages about my quote', 'all'],
    ['Quote update', 'I have received no messages about my quote. Stop messaging me.', 'all'],
  ])(
    'classifies ordinary email subjects and delivery reports together: %s',
    async (subject, text, expected) => {
      const initial = email();
      const first = await take(initial);
      if (first.outcome !== 'recorded') throw Error(first.outcome);
      const [identifier] = await t.admin<{ id: string }>(
        'select id from party_identifiers where business_id=$1 and party_id=$2',
        [seeded.first.businessId, first.partyId],
      );
      await withBusiness(t.db, seeded.first, (scope) =>
        recordMarketingConsent(scope, {
          identifierId: identifier!.id,
          partyId: first.partyId,
          channel: 'email',
          turnId: first.turnId,
          by: partyActor(first.partyId),
        }),
      );
      const received = email({ subject: subject!, text, from: initial.from });
      const result = await take(received);
      expect(result).toMatchObject({ outcome: 'recorded', optOut: null });
      if (result.outcome === 'recorded' && expected)
        await withBusiness(t.db, seeded.first, (scope) =>
          recordClassifiedOptOut(scope, {
            partyId: result.partyId,
            turnIds: [result.turnId],
            kind: expected === 'call' ? 'call_only' : 'all_contact',
            at: now(),
          }),
        );
      if (result.outcome !== 'recorded') throw Error(result.outcome);
      expect(
        await t.admin(
          'select scope,channel,recorded_from_turn_id from consents where business_id=$1 and recorded_from_turn_id=$2',
          [seeded.first.businessId, result.turnId],
        ),
      ).toEqual(
        expected ? [{ scope: expected, channel: 'email', recorded_from_turn_id: result.turnId }] : [],
      );
      expect(
        await withBusiness(t.db, seeded.first, (scope) => hasMarketingConsent(scope, first.partyId)),
      ).toBe(expected === null);
      expect(await take(received)).toEqual({ outcome: 'duplicate' });
    },
  );

  it('does not exempt an email whose subject withdraws texts', async () => {
    const result = await take(email({ subject: 'No texts either', text: 'Please do not call me.' }));
    expect(result).toMatchObject({ outcome: 'recorded', optOut: null });
    if (result.outcome !== 'recorded') throw Error(result.outcome);
    await withBusiness(t.db, seeded.first, (scope) =>
      recordClassifiedOptOut(scope, {
        partyId: result.partyId,
        turnIds: [result.turnId],
        kind: 'all_contact',
        at: now(),
      }),
    );
    expect(
      await t.admin('select scope from consents where recorded_from_turn_id=$1', [result.turnId]),
    ).toEqual([{ scope: 'all' }]);
  });

  const attachment = (contentType: string, size = 10000) => ({
    id: randomUUID(),
    filename: 'fixture',
    contentType,
    size,
    inline: false,
  });
  const heldFor = async (turnId: string) =>
    (await withBusiness(t.db, seeded.first, listOpenExceptions)).filter(
      (item) => item.key === `held:email_attachment_inbox:${turnId}`,
    );

  it.each([['image/jpeg'], ['video/mp4']])(
    'keeps an email %s as a document for import, with nothing for Ben to open',
    async (contentType) => {
      const result = await take(email({ attachments: [attachment(contentType)] }));
      if (result.outcome !== 'recorded') throw new Error('email was not recorded');
      expect(result.mediaSkipped).toBe(0);
      expect(await heldFor(result.turnId)).toEqual([]);
      const rows = await withBusiness(t.db, seeded.first, (scope) =>
        scope.tx.select().from(schema.documents).where(eq(schema.documents.partyId, result.partyId)),
      );
      expect(rows).toEqual([
        expect.objectContaining({
          kind: contentType.startsWith('image') ? 'customer_photo' : 'customer_video',
          durability: 'local_only',
          storageKey: expect.stringMatching(/^provider\/resend\/emails\/.+\/attachments\/.+$/),
        }),
      ]);
    },
  );

  it.each([
    ['an application/pdf attachment', [attachment('application/pdf')]],
    ['an audio/ogg attachment', [attachment('audio/ogg')]],
    ['a photo over the size limit', [attachment('image/jpeg', MAX_CUSTOMER_MEDIA_BYTES + 1)]],
    ['a video over the size limit', [attachment('video/mp4', MAX_CUSTOMER_MEDIA_BYTES + 1)]],
    ['a ninth photo', Array.from({ length: MAX_EMAIL_MEDIA + 1 }, () => attachment('image/jpeg'))],
  ])('puts %s on Ben’s desk for inbox review once', async (_name, attachments) => {
    const received = email({ attachments });
    const result = await take(received);
    if (result.outcome !== 'recorded') throw new Error('email was not recorded');
    expect(result.mediaSkipped).toBe(1);
    const key = `held:email_attachment_inbox:${result.turnId}`;
    expect(await heldFor(result.turnId)).toEqual([
      expect.objectContaining({
        kind: 'held',
        reason: 'email_attachment_inbox',
        conversationId: result.conversationId,
        assignee: 'desk',
      }),
    ]);
    expect(
      (await withBusiness(t.db, seeded.second, listOpenExceptions)).some((item) => item.key === key),
    ).toBe(false);
    await withBusiness(t.db, seeded.first, (scope) =>
      resolveException(scope, { key, resolution: 'checked', by: systemActor('test') }),
    );
    expect(await take(received)).toEqual({ outcome: 'duplicate' });
    expect(await heldFor(result.turnId)).toEqual([]);
  });

  it('becomes a turn from a lower-cased address, with its thread kept so the reply stays on it', async () => {
    const received = email({
      from: 'Karen.Doyle@Example.INVALID',
      headers: {
        From: '"Karen Doyle" <Karen.Doyle@Example.INVALID>',
        References: '<earlier@mail.example.invalid>',
      },
    });
    const result = await take(received);
    expect(result).toMatchObject({ outcome: 'recorded', newParty: true });
    if (result.outcome !== 'recorded') return;
    expect(
      await t.admin(`select kind, value, proven_on from party_identifiers where party_id = $1`, [
        result.partyId,
      ]),
    ).toEqual([{ kind: 'email', value: 'karen.doyle@example.invalid', proven_on: 'email' }]);
    const [party] = await t.admin(`select display_name from parties where id = $1`, [result.partyId]);
    expect(party).toEqual({ display_name: 'Karen Doyle' });
    const [turn] = await t.admin(`select channel, subject, delivery_id from turns where id = $1`, [
      result.turnId,
    ]);
    expect(turn).toEqual({ channel: 'email', subject: 'Overflowing gutters', delivery_id: received.id });

    const reply = await sendMessage(
      t.db,
      seeded.first,
      {
        preparedThrough: await withBusiness(t.db, seeded.first, (scope) =>
          customerInputSequence(scope, result.partyId),
        ),
        sender: 'desk.human_reply',
        approver: partyActor(seeded.first.parties.operator),
        toPartyId: result.partyId,
        body: 'Thanks Karen, is it a two-storey house?',
        idempotencyKey: `test:${randomUUID()}`,
      },
      { providers, now },
    );
    expect(reply).toMatchObject({ outcome: 'sent', channel: 'email' });
    expect(providers.email.sent.at(-1)).toMatchObject({
      to: 'karen.doyle@example.invalid',
      subject: 'Re: Overflowing gutters',
      inReplyTo: received.messageId,
      references: ['<earlier@mail.example.invalid>', received.messageId],
    });
  });

  it('is taken in once: a replay, or the provider retrying, records nothing more', async () => {
    const received = email();
    expect((await take(received)).outcome).toBe('recorded');
    const before = await count('events', seeded.first);
    expect(await take(received)).toEqual({ outcome: 'duplicate' });
    expect(await count('events', seeded.first)).toBe(before);
  });

  it('automated and bulk mail never becomes a turn', async () => {
    const before = await count('turns', seeded.first);
    expect(await take(email({ headers: { 'Auto-Submitted': 'auto-replied' } }))).toEqual({
      outcome: 'ignored',
      reason: 'auto_submitted',
    });
    expect(await take(email({ headers: { Precedence: 'bulk' } }))).toEqual({
      outcome: 'ignored',
      reason: 'precedence_bulk',
    });
    expect(await take(email({ from: 'No-Reply@example.invalid' }))).toEqual({
      outcome: 'ignored',
      reason: 'automated_sender',
    });
    expect(await take(email({ from: 'mailer-daemon@example.invalid' }))).toEqual({
      outcome: 'ignored',
      reason: 'automated_sender',
    });
    expect(await take(email({ headers: { 'X-Failed-Recipients': 'someone@example.invalid' } }))).toEqual({
      outcome: 'ignored',
      reason: 'bounce',
    });
    expect(await take(email({ subject: 'Automatic reply: your enquiry' }))).toEqual({
      outcome: 'ignored',
      reason: 'auto_reply',
    });
    expect(await count('turns', seeded.first)).toBe(before);
  });

  it('refuses mail not addressed to this business, mail from itself, and a sender it cannot read', async () => {
    expect(await take(email({ to: [seeded.second.businessEmail] }))).toEqual({
      outcome: 'refused',
      reason: 'not_our_address',
    });
    expect(await take(email({ from: seeded.first.businessEmail }))).toEqual({
      outcome: 'refused',
      reason: 'own_address',
    });
    expect(await take(email({ from: 'not an address' }))).toEqual({
      outcome: 'refused',
      reason: 'unparseable_sender',
    });
  });

  it('throws when the provider cannot be read, and records nothing, so the retry takes it', async () => {
    const received = email();
    providers.email.unreadable = true;
    await expect(take(received)).rejects.toThrow(/could not be read/);
    providers.email.unreadable = false;
    expect((await take(received)).outcome).toBe('recorded');
  });

  it('reads an opt-out, keeps photos, skips a signature logo, and falls back to the HTML for its words', async () => {
    const stop = await take(email({ subject: null, text: 'Unsubscribe' }));
    expect(stop).toMatchObject({ outcome: 'recorded', optOut: 'all' });

    const withMedia = await take(
      email({
        text: null,
        html: '<p>Photo attached.</p><p>Thanks,<br>Karen</p>',
        attachments: [
          { id: 'a1', filename: 'gutter.jpg', contentType: 'image/jpeg', size: 400_000, inline: false },
          { id: 'a2', filename: 'logo.png', contentType: 'image/png', size: 2_000, inline: true },
          { id: 'a3', filename: 'terms.pdf', contentType: 'application/pdf', size: 90_000, inline: false },
        ],
      }),
    );
    expect(withMedia).toMatchObject({ outcome: 'recorded', documents: 1, mediaSkipped: 1 });
    const [turn] = await t.admin(`select body from turns where id = $1`, [
      (withMedia as { turnId: string }).turnId,
    ]);
    expect(turn).toEqual({ body: 'Photo attached.\nThanks,\nKaren' });
  });

  // The journey map's S5: a customer who texts was told we cannot give an email address, and a text
  // cannot carry their photos to us. The desk gives them their own form of its address instead.
  it("files mail sent to a texting customer's own desk address on their conversation, from any mailbox", async () => {
    const phone = mobile();
    const texted = await receive({
      channel: 'sms',
      from: phone,
      to: seeded.first.businessPhone,
      body: 'My garden gate has dropped and drags on the path.',
      providerMessageId: sid(),
    });
    if (texted.outcome !== 'recorded') throw Error(texted.outcome);
    const issue = () =>
      withBusiness(t.db, seeded.first, (scope) =>
        deskEmailFor(scope, { conversationId: texted.conversationId, by: systemActor('desk') }),
      );
    const address = (await issue())!;
    const [mailbox, domain] = seeded.first.businessEmail.split('@');
    expect(address).toMatch(new RegExp(`^${mailbox}\\+[0-9a-hjkmnp-tv-z]{8}@${domain}$`));

    const from = `karen.${serial++}@example.invalid`;
    const photo = { id: 'p1', filename: 'gate.jpg', contentType: 'image/jpeg', size: 300_000, inline: false };
    const emailed = await take(
      email({ from, to: [address.toUpperCase()], text: 'Here it is', attachments: [photo] }),
    );
    expect(emailed).toMatchObject({
      outcome: 'recorded',
      partyId: texted.partyId,
      conversationId: texted.conversationId,
      newParty: false,
      documents: 1,
    });
    expect(
      await t.admin(
        'select party_id, proven_on from party_identifiers where business_id = $1 and value = $2',
        [seeded.first.businessId, from],
      ),
    ).toEqual([{ party_id: texted.partyId, proven_on: 'email' }]);
    // Kept: the address they were given still reaches them after an email thread is noted beside it.
    expect(await issue()).toBe(address);

    // Copied in, or delivered blind, it is theirs all the same.
    const copied = await take(email({ to: ['someone@example.invalid'], cc: [address] }));
    const blind = await take(email({ to: ['someone@example.invalid'], receivedFor: [address] }));
    expect([copied, blind]).toMatchObject([{ partyId: texted.partyId }, { partyId: texted.partyId }]);

    // An address another party holds stays theirs; a tag that is no key is the plain mailbox.
    const known = await take(email());
    if (known.outcome !== 'recorded') throw Error(known.outcome);
    const knownFrom = (
      await t.admin<{ value: string }>('select value from party_identifiers where party_id = $1', [
        known.partyId,
      ])
    )[0]!.value;
    expect(await take(email({ from: knownFrom, to: [address] }))).toMatchObject({ partyId: known.partyId });
    const tagged = await take(email({ to: [`${mailbox}+quotes@${domain}`] }));
    expect(tagged).toMatchObject({ outcome: 'recorded', newParty: true });
    expect(await take(email({ from: address }))).toEqual({ outcome: 'refused', reason: 'own_address' });
  });

  it('reads a mailbox with or without a display name', () => {
    expect(parseMailbox('"Karen Doyle" <Karen@Example.invalid>')).toEqual({
      name: 'Karen Doyle',
      address: 'karen@example.invalid',
    });
    expect(parseMailbox('karen@example.invalid')).toEqual({ name: null, address: 'karen@example.invalid' });
    expect(parseMailbox('=?UTF-8?B?S2FyZW4=?= <karen@example.invalid>')).toEqual({
      name: null,
      address: 'karen@example.invalid',
    });
    expect(parseMailbox('nobody')).toEqual({ name: null, address: null });
  });
});

describe('the web form', () => {
  const form = (over: Partial<Parameters<typeof receiveForm>[2]> = {}) => ({
    submissionId: randomUUID(),
    name: 'Nadia Farouk',
    phone: `07700 900${serial++}`,
    email: `Nadia.${serial}@Example.invalid`,
    message: 'Could I get a price for boxing in some exposed pipes in my bathroom?',
    postcode: 'NG11 8DR',
    ...over,
  });
  const submit = (enquiry: ReturnType<typeof form>, business: SeededBusiness = seeded.first) =>
    receiveForm(t.db, business, enquiry, { now });

  // HAO-1956, as the captain settled it: a form's address proves no one (ruling 126), so the box's
  // answer stays on the enquiry and never reaches an existing customer's record.
  describe('the reminder box', () => {
    const emailIdentifier = async (partyId: string) =>
      (
        await t.admin<{ id: string; value: string }>(
          `select id, value from party_identifiers where party_id = $1 and kind = 'email'`,
          [partyId],
        )
      )[0]!;
    const stateOf = async (partyId: string) =>
      withBusiness(t.db, seeded.first, async (scope) => {
        const all = await optOutsOfParty(scope, partyId);
        return {
          optOuts: all.map((o) => o.scope),
          refusals: all.length - (await optOutsExceptReminderRefusals(scope, partyId)).length,
        };
      });
    /** A job the desk opened for this customer, after everything recorded so far. */
    const openJobFor = async (partyId: string, jobId: string = randomUUID(), routeTurnId?: string) =>
      withBusiness(t.db, seeded.first, async (scope) => {
        const objectiveId = randomUUID();
        const by = systemActor('test');
        await scope.tx.insert(schema.objectives).values({
          id: objectiveId,
          businessId: scope.businessId,
          title: 'Fix a dripping tap',
          requestedByPartyId: partyId,
        });
        await appendEvent(scope, {
          type: 'objective.created',
          subjectId: objectiveId,
          payload: {},
          actor: by,
          idempotencyKey: `test:${objectiveId}`,
        });
        await scope.tx.insert(schema.jobs).values({
          id: jobId,
          businessId: scope.businessId,
          objectiveId,
          customerPartyId: partyId,
          stage: 'scoping',
          scope: { summary: 'Fix a dripping tap' },
        });
        await appendEvent(scope, {
          type: 'job.created',
          subjectId: jobId,
          payload: { objectiveId, stage: 'scoping' },
          actor: by,
          idempotencyKey: `test:${jobId}`,
        });
        if (routeTurnId) await attributeTurnToJob(scope, { turnId: routeTurnId, jobId, by });
        return jobId;
      });
    /**
     * Whether the form counts as the offer at the customer's email address. `answered` has us reply to the
     * enquiry there and the customer write back from it; `unasked` has them write with no reply from us.
     */
    const offeredOnForm = async (
      partyId: string,
      formTurnId: string,
      how: 'answered' | 'other' | 'reserved' | 'failed' | 'early' | 'unasked' | 'none',
      routed = true,
    ) => {
      const address = await emailIdentifier(partyId);
      // One job per enquiry: a second look at the same enquiry reads the job it was already routed to.
      const [routedTo] = await t.admin<{ job_id: string | null }>(`select job_id from turns where id = $1`, [
        formTurnId,
      ]);
      const jobId = routedTo?.job_id ?? randomUUID();
      if (!routedTo?.job_id || !routed) await openJobFor(partyId, jobId, routed ? formTurnId : undefined);
      let pending: string | undefined;
      if (
        how === 'answered' ||
        how === 'other' ||
        how === 'reserved' ||
        how === 'failed' ||
        how === 'early'
      ) {
        const reply = await sendMessage(
          t.db,
          seeded.first,
          {
            preparedThrough: await withBusiness(t.db, seeded.first, (scope) =>
              customerInputSequence(scope, partyId),
            ),
            sender: 'desk.human_reply',
            approver: partyActor(seeded.first.parties.operator),
            toPartyId: partyId,
            channel: 'email',
            body: 'Thanks, what is the postcode?',
            // Only the send that names the enquiry acknowledges it; `other` is a reply to something else.
            ...(how === 'other' ? {} : { answersEnquiry: formTurnId }),
            idempotencyKey: `test:${randomUUID()}`,
          },
          { providers, now },
        );
        if (reply.outcome !== 'sent') throw new Error(`the reply: ${JSON.stringify(reply)}`);
        // Only a reply that reads delivered was seen: a reservation or a failed send is no acknowledgement.
        pending = how === 'early' ? (reply.deliveryId ?? undefined) : undefined;
        if (how !== 'reserved' && how !== 'early')
          await deliveryReported(
            t.db,
            seeded.first,
            {
              deliveryId: reply.deliveryId!,
              status: how === 'failed' ? 'failed' : 'delivered',
              code: how === 'failed' ? 30008 : null,
            },
            { providers, now },
          );
      }
      if (how !== 'none') {
        const id = randomUUID();
        providers.email.inbox.set(id, {
          id,
          from: address.value,
          to: [seeded.first.businessEmail],
          subject: 'Re: your enquiry',
          text: 'It is 7 Example Road.',
          html: null,
          headers: {},
          messageId: `<${id}@mail.example.invalid>`,
          attachments: [],
        });
        await receiveEmail(t.db, seeded.first, { emailId: id }, { email: providers.email, now });
      }
      // A receipt that reads delivered only after the customer wrote proves nothing about that message.
      if (pending)
        await deliveryReported(
          t.db,
          seeded.first,
          { deliveryId: pending, status: 'delivered' },
          { providers, now },
        );
      return withBusiness(t.db, seeded.first, (scope) =>
        reminderOfferedOnForm(scope, partyId, { channel: 'email', identifierId: address.id }, jobId),
      );
    };
    const choiceOn = async (turnId: string) =>
      (
        await t.admin<{ payload: { noReminders: boolean } }>(
          `select payload from events where subject_id = $1 and type = 'enquiry.reminder_choice'`,
          [turnId],
        )
      ).map((row) => row.payload.noReminders);

    it('counts an unticked box as the offer to the new customer it made, once a message from the number has proved it', async () => {
      const result = await submit({ ...form(), noReminders: false });
      if (result.outcome !== 'recorded') throw new Error(result.outcome);
      expect(await choiceOn(result.turnId)).toEqual([false]);
      expect(await stateOf(result.partyId)).toEqual({ optOuts: [], refusals: 0 });
      expect(await offeredOnForm(result.partyId, result.turnId, 'none')).toBe(false);
      expect(await offeredOnForm(result.partyId, result.turnId, 'unasked')).toBe(false);
      expect(await offeredOnForm(result.partyId, result.turnId, 'answered')).toBe(true);
    });

    it.each(['reserved', 'failed'] as const)(
      'counts no offer when our reply to the enquiry reads %s and not delivered',
      async (how) => {
        const result = await submit({ ...form(), noReminders: false });
        if (result.outcome !== 'recorded') throw new Error(result.outcome);
        expect(await offeredOnForm(result.partyId, result.turnId, how)).toBe(false);
      },
    );

    it('counts no offer when the customer wrote before the acknowledgement was delivered, only after its reservation', async () => {
      const result = await submit({ ...form(), noReminders: false });
      if (result.outcome !== 'recorded') throw new Error(result.outcome);
      expect(await offeredOnForm(result.partyId, result.turnId, 'early')).toBe(false);
    });

    it('counts no offer for a reply to another send, though the customer wrote back and it was delivered', async () => {
      const result = await submit({ ...form(), noReminders: false });
      if (result.outcome !== 'recorded') throw new Error(result.outcome);
      expect(await offeredOnForm(result.partyId, result.turnId, 'other')).toBe(false);
    });

    it('counts no offer for a customer with no form turn, such as one a landlord made', async () => {
      const landlordMade = await openJobFor(seeded.first.parties.contractor);
      const none = await withBusiness(t.db, seeded.first, (scope) =>
        reminderOfferedOnForm(
          scope,
          seeded.first.parties.contractor,
          { channel: 'whatsapp', identifierId: randomUUID() },
          landlordMade,
        ),
      );
      expect(none).toBe(false);
    });

    it('holds back only the quote carrying the ticked enquiry, never one opened first or after, nor one it was never routed to', async () => {
      const enquiry = form();
      const earlier = await submit(enquiry);
      if (earlier.outcome !== 'recorded') throw new Error(earlier.outcome);
      const openedFirst = await openJobFor(earlier.partyId);
      const ticked = await submit({ ...enquiry, submissionId: randomUUID(), noReminders: true });
      if (ticked.outcome !== 'recorded') throw new Error(ticked.outcome);
      expect(ticked.partyId).toBe(earlier.partyId);
      const refused = (jobId: string) =>
        withBusiness(t.db, seeded.first, (scope) => reminderRefusedOnEnquiry(scope, jobId));
      const unrouted = await openJobFor(earlier.partyId);
      // Not routed to any quote yet: nothing is held or released by the order jobs were made in.
      expect([await refused(openedFirst), await refused(unrouted)]).toEqual([false, false]);
      const carrying = await openJobFor(earlier.partyId, randomUUID(), ticked.turnId);
      const after = await openJobFor(earlier.partyId);
      expect([await refused(carrying), await refused(openedFirst), await refused(after)]).toEqual([
        true,
        false,
        false,
      ]);
    });

    it('writes no refusal for an existing customer another form made when an enquiry without the box is sent again ticked', async () => {
      const enquiry = form();
      const first = await submit(enquiry);
      if (first.outcome !== 'recorded') throw new Error(first.outcome);
      const second = { ...enquiry, submissionId: randomUUID() };
      const recorded = await submit(second);
      if (recorded.outcome !== 'recorded') throw new Error(recorded.outcome);
      expect(recorded).toMatchObject({ partyId: first.partyId, newParty: false });
      expect(await submit({ ...second, noReminders: true })).toMatchObject({ outcome: 'duplicate' });
      expect(await choiceOn(recorded.turnId)).toEqual([true]);
      expect(await stateOf(first.partyId)).toEqual({ optOuts: [], refusals: 0 });
    });

    it('makes a new customer who ticked it a marketing-only refusal, marked as the reminder refusal, and no offer', async () => {
      const result = await submit({ ...form(), noReminders: true });
      if (result.outcome !== 'recorded') throw new Error(result.outcome);
      expect(await choiceOn(result.turnId)).toEqual([true]);
      expect(await stateOf(result.partyId)).toEqual({ optOuts: ['marketing'], refusals: 1 });
      expect(await offeredOnForm(result.partyId, result.turnId, 'answered')).toBe(false);
    });

    it.each([true, false])(
      'leaves an existing customer whose phone matches untouched, and unoffered, when the box says %s',
      async (noReminders) => {
        const enquiry = form();
        const known = await submit(enquiry);
        if (known.outcome !== 'recorded') throw new Error(known.outcome);
        const again = await submit({ ...enquiry, submissionId: randomUUID(), noReminders });
        if (again.outcome !== 'recorded') throw new Error(again.outcome);
        expect(again).toMatchObject({ partyId: known.partyId, newParty: false });
        expect(await choiceOn(again.turnId)).toEqual([noReminders]);
        expect(await stateOf(known.partyId)).toEqual({ optOuts: [], refusals: 0 });
        expect(await offeredOnForm(known.partyId, known.turnId, 'answered')).toBe(false);
      },
    );

    it('keeps the tick of a customer whose unticked submission was recorded but answered in a lost response, once and with no second enquiry', async () => {
      const enquiry = { ...form(), noReminders: false };
      const recorded = await submit(enquiry);
      if (recorded.outcome !== 'recorded') throw new Error(recorded.outcome);
      expect(await submit({ ...enquiry, noReminders: true })).toMatchObject({ outcome: 'duplicate' });
      expect(await submit({ ...enquiry, noReminders: true })).toMatchObject({ outcome: 'duplicate' });
      expect(await choiceOn(recorded.turnId)).toEqual([false, true]);
      expect(await stateOf(recorded.partyId)).toEqual({ optOuts: ['marketing'], refusals: 1 });
      expect(await offeredOnForm(recorded.partyId, recorded.turnId, 'answered')).toBe(false);
      const [counted] = await t.admin<{ count: string }>(
        `select count(*) from turns where business_id = $1 and channel = 'form' and delivery_id = $2`,
        [seeded.first.businessId, enquiry.submissionId],
      );
      expect(Number(counted?.count)).toBe(1);
    });

    it('keeps the tick on its own enquiry, and writes no customer-wide refusal, when an older route sent the enquiry without the field and then ticked it', async () => {
      const enquiry = form();
      const recorded = await submit(enquiry);
      if (recorded.outcome !== 'recorded') throw new Error(recorded.outcome);
      expect(await choiceOn(recorded.turnId)).toEqual([]);
      expect(await submit({ ...enquiry, noReminders: true })).toMatchObject({ outcome: 'duplicate' });
      expect(await choiceOn(recorded.turnId)).toEqual([true]);
      expect(await stateOf(recorded.partyId)).toEqual({ optOuts: [], refusals: 0 });
    });

    it('counts no offer when the enquiry was never routed to the quoted job', async () => {
      const result = await submit({ ...form(), noReminders: false });
      if (result.outcome !== 'recorded') throw new Error(result.outcome);
      expect(await offeredOnForm(result.partyId, result.turnId, 'answered', false)).toBe(false);
    });

    it('never lifts a tick that was kept when the same submission is sent again unticked', async () => {
      const enquiry = { ...form(), noReminders: true };
      const recorded = await submit(enquiry);
      if (recorded.outcome !== 'recorded') throw new Error(recorded.outcome);
      await submit({ ...enquiry, noReminders: false });
      expect(await choiceOn(recorded.turnId)).toEqual([true]);
      expect(await stateOf(recorded.partyId)).toEqual({ optOuts: ['marketing'], refusals: 1 });
    });

    it('keeps nothing from a form that never showed the box', async () => {
      const result = await submit(form());
      if (result.outcome !== 'recorded') throw new Error(result.outcome);
      expect(await choiceOn(result.turnId)).toEqual([]);
      expect(await stateOf(result.partyId)).toEqual({ optOuts: [], refusals: 0 });
      expect(await offeredOnForm(result.partyId, result.turnId, 'answered')).toBe(false);
    });
  });

  it('records a new person with the phone as E.164 and the email lower case, both unproven, and the job as a turn', async () => {
    const enquiry = form();
    const result = await submit(enquiry);
    expect(result).toMatchObject({ outcome: 'recorded', newParty: true });
    if (result.outcome !== 'recorded') return;
    const identifiers = await t.admin(
      `select kind, value, proven_on, source from party_identifiers where party_id = $1 order by kind desc`,
      [result.partyId],
    );
    expect(identifiers).toEqual([
      {
        kind: 'phone_e164',
        value: `+44${enquiry.phone!.replace(/\s/g, '').slice(1)}`,
        proven_on: null,
        source: 'web_form',
      },
      { kind: 'email', value: enquiry.email!.toLowerCase(), proven_on: null, source: 'web_form' },
    ]);
    const [turn] = await t.admin(`select channel, status, body, delivery_id from turns where id = $1`, [
      result.turnId,
    ]);
    expect(turn).toEqual({
      channel: 'form',
      status: 'received',
      body: `${enquiry.message}\n\nPostcode: NG11 8DR`,
      delivery_id: enquiry.submissionId,
    });
    const [party] = await t.admin(`select created_from, display_name from parties where id = $1`, [
      result.partyId,
    ]);
    expect(party).toEqual({ created_from: 'web_form', display_name: 'Nadia Farouk' });
  });

  it('the same submission posted twice is one turn', async () => {
    const enquiry = form();
    expect((await submit(enquiry)).outcome).toBe('recorded');
    expect(await submit(enquiry)).toEqual({ outcome: 'duplicate' });
  });

  it('sends a phone or an email it cannot parse back rather than storing it, and needs one of the two', async () => {
    const before = await count('events', seeded.first);
    expect(await submit(form({ phone: '0803 123 4567' }))).toEqual({
      outcome: 'refused',
      reason: 'unparseable_phone',
    });
    expect(await submit(form({ phone: '12345' }))).toEqual({
      outcome: 'refused',
      reason: 'unparseable_phone',
    });
    expect(await submit(form({ email: 'nadia at example' }))).toEqual({
      outcome: 'refused',
      reason: 'unparseable_email',
    });
    expect(await submit(form({ phone: '', email: null }))).toEqual({
      outcome: 'refused',
      reason: 'no_reply_address',
    });
    expect(await count('events', seeded.first)).toBe(before);
    expect(await submit(form({ phone: null }))).toMatchObject({ outcome: 'recorded' });
    expect(await submit(form({ email: undefined }))).toMatchObject({ outcome: 'recorded' });
  });

  it('a typed address finds the person who holds it, and proves and adds nothing to them', async () => {
    const phone = mobile();
    const known = await receive(whatsapp(phone));
    const partyId = (known as { partyId: string }).partyId;
    const result = await submit(form({ phone, email: `someone.else.${serial++}@example.invalid` }));
    expect(result).toMatchObject({ outcome: 'recorded', newParty: false, partyId });
    // The email somebody typed beside a known number is not theirs until a turn arrives from it.
    expect(
      await t.admin(`select kind, proven_on from party_identifiers where party_id = $1`, [partyId]),
    ).toEqual([{ kind: 'phone_e164', proven_on: 'whatsapp' }]);
  });

  it('a new person typing an email someone else holds does not take it from them', async () => {
    const result = await submit(form({ email: seeded.first.customerEmail }));
    expect(result).toMatchObject({ outcome: 'recorded', newParty: true });
    const [held] = await t.admin(
      `select party_id from party_identifiers where business_id = $1 and value = $2`,
      [seeded.first.businessId, seeded.first.customerEmail],
    );
    expect(held).toEqual({ party_id: seeded.first.parties.customer });
  });

  it("a bot's form never becomes a turn, and nothing is recorded (the router's pre-filter)", async () => {
    const before = await count('events', seeded.first);
    expect(await submit(form({ honeypot: 'https://example.invalid' }))).toEqual({
      outcome: 'ignored',
      reason: 'form_bot_honeypot',
    });
    expect(await submit(form({ elapsedMs: 400 }))).toEqual({
      outcome: 'ignored',
      reason: 'form_bot_too_fast',
    });
    expect(await count('events', seeded.first)).toBe(before);
    expect(await submit(form({ elapsedMs: 45_000, honeypot: '' }))).toMatchObject({ outcome: 'recorded' });
  });

  it('refuses a business that does not exist', async () => {
    expect(await receiveForm(t.db, { businessId: randomUUID() }, form(), { now })).toEqual({
      outcome: 'refused',
      reason: 'unknown_business',
    });
  });
});

describe('calls', () => {
  const ringing = (from: string, business: SeededBusiness = seeded.first) => ({
    providerCallId: sid('CA'),
    direction: 'inbound' as const,
    from,
    to: business.businessPhone,
    status: 'ringing' as const,
  });
  const status = (report: Parameters<typeof recordCallStatus>[2], business: SeededBusiness = seeded.first) =>
    recordCallStatus(t.db, business, report, { now });

  it('an inbound call lands on the caller’s conversation as a turn, and its later statuses move it forward only', async () => {
    const phone = mobile();
    const call = ringing(phone);
    const first = await status(call);
    expect(first).toMatchObject({ outcome: 'recorded' });
    if (first.outcome !== 'recorded') return;
    expect(first.partyId).not.toBeNull();
    const [turn] = await t.admin(
      `select channel, direction, delivery_id, business_id from turns where id = $1`,
      [first.turnId],
    );
    expect(turn).toEqual({
      channel: 'call',
      direction: 'inbound',
      delivery_id: call.providerCallId,
      business_id: seeded.first.businessId,
    });
    expect(
      await t.admin(`select value, proven_on from party_identifiers where party_id = $1`, [first.partyId]),
    ).toEqual([{ value: phone, proven_on: 'call' }]);

    expect(await status({ ...call, status: 'ringing' })).toEqual({
      outcome: 'unchanged',
      callId: first.callId,
    });
    expect(await status({ ...call, status: 'in_progress' })).toEqual({
      outcome: 'updated',
      callId: first.callId,
      status: 'in_progress',
    });
    expect(await status({ ...call, status: 'completed', durationSeconds: 62 })).toMatchObject({
      outcome: 'updated',
      status: 'completed',
    });
    // A late or replayed report never moves a finished call.
    expect(await status({ ...call, status: 'ringing' })).toEqual({
      outcome: 'unchanged',
      callId: first.callId,
    });
    expect(await status({ ...call, status: 'no_answer' })).toEqual({
      outcome: 'unchanged',
      callId: first.callId,
    });

    const [row] = await t.admin(
      `select status, duration_seconds, ended_at is not null as ended, turn_id from calls where id = $1`,
      [first.callId],
    );
    expect(row).toEqual({ status: 'completed', duration_seconds: 62, ended: true, turn_id: first.turnId });
    const types = await t.admin<{ type: string }>(
      `select type from events where subject_id = $1 order by seq`,
      [first.callId],
    );
    expect(types.map((e) => e.type)).toEqual(['call.recorded', 'call.status_changed', 'call.status_changed']);
  });

  it('a withheld number is a call on record with nobody on it', async () => {
    const result = await status(ringing('anonymous'));
    expect(result).toMatchObject({ outcome: 'recorded', partyId: null, turnId: null });
  });

  it('a call to a number that is not this business’s is refused', async () => {
    expect(await status({ ...ringing(mobile()), to: seeded.second.businessPhone })).toEqual({
      outcome: 'refused',
      reason: 'not_our_address',
    });
    // An outbound call is ours when it is from our number.
    expect(
      await status({ ...ringing(mobile()), direction: 'outbound', from: mobile(), to: mobile() }),
    ).toEqual({ outcome: 'refused', reason: 'not_our_address' });
    const placed = await status({
      providerCallId: sid('CA'),
      direction: 'outbound',
      from: seeded.first.businessPhone,
      to: seeded.first.customerPhone,
      status: 'queued',
    });
    expect(placed).toMatchObject({
      outcome: 'recorded',
      partyId: seeded.first.parties.customer,
      turnId: null,
    });
  });

  it('a recording is kept once as a document on the call; one for an unknown call is refused', async () => {
    const call = ringing(mobile());
    const recorded = await status(call);
    const attached = await recordCallRecording(t.db, seeded.first, {
      providerCallId: call.providerCallId,
      recordingId: 'REtest0001',
    });
    expect(attached).toMatchObject({ outcome: 'recording_attached' });
    if (attached.outcome !== 'recording_attached' || recorded.outcome !== 'recorded') return;
    const [document] = await t.admin(
      `select kind, storage_key, durability, retention_class, party_id from documents where id = $1`,
      [attached.documentId],
    );
    expect(document).toEqual({
      kind: 'call_recording',
      storage_key: 'provider/twilio/recordings/REtest0001',
      durability: 'local_only',
      retention_class: 'call_recording',
      party_id: recorded.partyId,
    });
    expect(
      await recordCallRecording(t.db, seeded.first, {
        providerCallId: call.providerCallId,
        recordingId: 'REtest0001',
      }),
    ).toEqual({ outcome: 'duplicate' });
    expect(
      await recordCallRecording(t.db, seeded.first, {
        providerCallId: 'CAunknown',
        recordingId: 'REtest0002',
      }),
    ).toEqual({ outcome: 'refused', reason: 'unknown_call' });
    // The other business cannot attach to this call.
    expect(
      await recordCallRecording(t.db, seeded.second, {
        providerCallId: call.providerCallId,
        recordingId: 'REtest0003',
      }),
    ).toEqual({ outcome: 'refused', reason: 'unknown_call' });
  });

  it('a recording the store does not hold yet, or will not give, reads as nothing and is marked on the call once', async () => {
    const notStored = async (callId: string) =>
      t.admin<{ payload: unknown }>(
        `select payload from events where type = 'call.recording_not_stored' and subject_id = $1`,
        [callId],
      );
    const told: unknown[] = [];
    const tell = (about: { documentId: string; callId: string | null }, reason: unknown) =>
      told.push({ ...about, reason: reason instanceof Error ? reason.message : reason });
    let asked = 0;
    const refusing = {
      get: () => {
        asked++;
        return Promise.reject(new Error('the store refused'));
      },
    };

    const call = ringing(mobile());
    const recorded = await status(call);
    const attached = await recordCallRecording(t.db, seeded.first, {
      providerCallId: call.providerCallId,
      recordingId: 'REtest0010',
    });
    if (attached.outcome !== 'recording_attached' || recorded.outcome !== 'recorded')
      throw new Error('the recording was not attached');
    // The provider's copy only: the store is not asked.
    for (let i = 0; i < 2; i++)
      expect(await readCallRecording(t.db, seeded.first, attached.documentId, refusing, tell)).toBeNull();
    expect(asked).toBe(0);
    expect(await notStored(attached.callId)).toEqual([{ payload: { documentId: attached.documentId } }]);
    expect(told).toEqual([
      { documentId: attached.documentId, callId: attached.callId, reason: 'recording not stored yet' },
      { documentId: attached.documentId, callId: attached.callId, reason: 'recording not stored yet' },
    ]);

    // A recording the row says is stored, which the store will not give.
    const storedId = randomUUID();
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx.insert(schema.documents).values({
        id: storedId,
        businessId: scope.businessId,
        kind: 'call_recording',
        storageKey: `recordings/${storedId}`,
        durability: 'stored',
        retentionClass: 'call_recording',
      });
      await appendEvent(scope, {
        type: 'document.recorded',
        actor: systemActor('test'),
        subjectId: storedId,
        payload: { kind: 'call_recording' },
        idempotencyKey: `document.recorded:${storedId}`,
      });
      await scope.tx
        .update(schema.calls)
        .set({ recordingDocumentId: storedId })
        .where(eq(schema.calls.id, attached.callId));
      await appendEvent(scope, {
        type: 'call.recording_attached',
        actor: systemActor('test'),
        subjectId: attached.callId,
        payload: { documentId: storedId },
        idempotencyKey: `call.recording_attached:${attached.callId}:${storedId}`,
      });
    });
    told.length = 0;
    expect(await readCallRecording(t.db, seeded.first, storedId, refusing, tell)).toBeNull();
    expect(asked).toBe(1);
    expect(told).toEqual([{ documentId: storedId, callId: attached.callId, reason: 'the store refused' }]);
    expect(await notStored(attached.callId)).toHaveLength(2);

    // Once the store gives the bytes, they are the recording, and nothing more is marked.
    const audio = { bytes: new Uint8Array([1, 2, 3]), contentType: 'audio/wav' };
    expect(await readCallRecording(t.db, seeded.first, storedId, { get: async () => audio }, tell)).toEqual(
      audio,
    );
    expect(told).toHaveLength(1);
    // Another business has no such document.
    expect(
      await readCallRecording(t.db, seeded.second, storedId, { get: async () => audio }, tell),
    ).toBeNull();
    expect(told).toHaveLength(1);
  });
});
