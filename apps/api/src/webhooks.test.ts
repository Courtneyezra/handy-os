import { customerInputSequence } from '@handy-os/comms';
/**
 * The channel routes, driven as a provider drives them: a signed request in, a turn on the record
 * in the business the URL names. Every provider webhook refuses an unsigned request, and refuses
 * everything when its secret is not set.
 */
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { sendStatuses, sendMessage, stagingPhoneAllowed, type ReceivedEmail } from '@handy-os/comms';
import {
  createFakeProviders,
  createFakeVoiceProvider,
  setTestSetting,
  signSvix,
  signTwilio,
  type FakeProviders,
} from '@handy-os/comms/testing';
import { partyActor, STAGING_DEMO_CUSTOMER, systemActor } from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import {
  createTestDatabase,
  refuseInserts,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  balanceExceptions,
  completeJob,
  createFakeDocumentStore,
  createFakePaymentProvider,
  issueInvoice,
} from '@handy-os/money';
import {
  addValidatedCompletion,
  addCompletionPhoto,
  newJob,
  pay,
  REPAIR_LINES,
  TEST,
} from '@handy-os/money/testing';
import { recordImportedQuote, setOffers } from '@handy-os/quoting';
import { memoryObjectStore } from '@handy-os/money';
import { createApp } from './app';
import { createChannelRoutes, MAX_WEBHOOK_BYTES, type ChannelSecrets } from './webhooks';

const BASE = 'https://api.handy.example.invalid';
const NOW = new Date('2026-10-06T12:00:00Z');
const RESEND_SECRET = `whsec_${Buffer.from('a resend signing secret for tests').toString('base64')}`;

let t: TestDatabase;
let seeded: SeededBusinesses;
let providers: FakeProviders;
let secrets: Map<string, ChannelSecrets>;
let errors: unknown[];
let routes: (request: Request) => Promise<Response>;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  providers = createFakeProviders();
  errors = [];
  secrets = new Map([
    [seeded.first.businessId, { twilioAuthToken: 'first-twilio-token', resendWebhookSecret: RESEND_SECRET }],
    [seeded.second.businessId, { twilioAuthToken: 'second-twilio-token' }],
  ]);
  routes = createChannelRoutes({
    db: t.db,
    publicBaseUrl: `${BASE}/`,
    secretsFor: (businessId) => secrets.get(businessId) ?? null,
    providersFor: () => providers,
    emailLogStore: memoryObjectStore({ durability: 'stored' }),
    now: () => NOW,
    onError: (error) => errors.push(error),
  });
});
afterAll(() => t.close());

let serial = 600;
const mobile = () => `+447700900${serial++}`;
const sid = (prefix = 'SM') => `${prefix}${randomUUID().replaceAll('-', '')}`;

interface TwilioPost {
  business?: SeededBusiness;
  /** The token the request is signed with; null sends no signature at all. */
  token?: string | null;
  /** Change the body after it was signed. */
  tamper?: (body: string) => string;
  /** A query string, including the `?`, which is part of the signed URL. */
  search?: string;
}
/** POST a form body to a Twilio route, signed the way Twilio signs it. */
function twilio(route: string, fields: Record<string, string>, post: TwilioPost = {}) {
  const business = post.business ?? seeded.first;
  const path = `/webhooks/twilio/${business.businessId}/${route}${post.search ?? ''}`;
  const body = new URLSearchParams(fields).toString();
  const token = post.token === undefined ? secrets.get(business.businessId)?.twilioAuthToken : post.token;
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
  if (token !== null && token !== undefined)
    headers['x-twilio-signature'] = signTwilio(token, `${BASE}${path}`, body);
  // The request arrives on an internal host; the signature is over the public URL.
  return routes(
    new Request(`http://internal:8080${path}`, {
      method: 'POST',
      headers,
      body: post.tamper ? post.tamper(body) : body,
    }),
  );
}

const whatsappFields = (
  from: string,
  business: SeededBusiness = seeded.first,
  over: Record<string, string> = {},
) => ({
  MessageSid: sid(),
  From: `whatsapp:${from}`,
  To: `whatsapp:${business.businessPhone}`,
  Body: 'Hi, can you fix my tap?',
  ProfileName: 'Karen Doyle',
  NumMedia: '0',
  ...over,
});

const turnsFrom = (phone: string) =>
  t.admin<{ business_id: string; channel: string; body: string }>(
    `select t.business_id, t.channel, t.body from turns t join party_identifiers i on i.business_id = t.business_id and i.id = t.party_identifier_id where i.value = $1 order by t.created_at`,
    [phone],
  );

describe('the Twilio message webhook', () => {
  it('uses signed intent correlation to recover a lost response without inventing delivery', async () => {
    const phone = mobile();
    await twilio('messages', whatsappFields(phone));
    const [party] = await t.admin<{ party_id: string }>(
      `select party_id from party_identifiers where business_id = $1 and value = $2`,
      [seeded.first.businessId, phone],
    );
    const accept = providers.messaging.sendWhatsApp.bind(providers.messaging);
    let sent;
    try {
      providers.messaging.sendWhatsApp = async (wire) => {
        await accept(wire);
        throw new Error('synthetic acknowledgement lost');
      };
      sent = await sendMessage(
        t.db,
        seeded.first,
        {
          preparedThrough: await withBusiness(t.db, seeded.first, (scope) =>
            customerInputSequence(scope, party!.party_id),
          ),
          sender: 'desk.human_reply',
          approver: partyActor(seeded.first.parties.operator),
          toPartyId: party!.party_id,
          body: 'What is the postcode?',
          idempotencyKey: `synthetic:${randomUUID()}`,
        },
        { providers, now: () => NOW },
      );
    } finally {
      providers.messaging.sendWhatsApp = accept;
    }
    if (sent.outcome !== 'unknown') throw new Error('expected uncertain acknowledgement');
    const accepted = providers.messaging.sent.filter((wire) => wire.to === phone)[0]!;
    const fields = { MessageSid: accepted.id, MessageStatus: 'sent' };
    const search = `?turnId=${sent.turnId}&channel=whatsapp`;
    expect((await twilio('message-status', fields, { search, token: null })).status).toBe(403);
    expect((await twilio('message-status', fields, { search })).status).toBe(204);
    expect((await t.admin(`select status, delivery_id from turns where id = $1`, [sent.turnId]))[0]).toEqual({
      status: 'sent',
      delivery_id: accepted.id,
    });
    expect(
      (await twilio('message-status', { ...fields, MessageStatus: 'delivered' }, { search })).status,
    ).toBe(204);
    expect((await t.admin(`select status from turns where id = $1`, [sent.turnId]))[0]).toEqual({
      status: 'delivered',
    });
    expect(providers.messaging.sent.filter((wire) => wire.to === phone)).toHaveLength(1);
  });

  it('a signed WhatsApp becomes a turn in the business the URL names, and Twilio is told to say nothing back', async () => {
    const phone = mobile();
    const response = await twilio('messages', whatsappFields(phone));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/xml');
    expect(await response.text()).toBe('<?xml version="1.0" encoding="UTF-8"?><Response/>');
    expect(await turnsFrom(phone)).toEqual([
      { business_id: seeded.first.businessId, channel: 'whatsapp', body: 'Hi, can you fix my tap?' },
    ]);
  });

  it('an SMS on the same route is an SMS, and its number is stored as E.164 however Twilio spelt it', async () => {
    const phone = mobile();
    const response = await twilio('messages', {
      MessageSid: sid(),
      From: phone,
      To: seeded.first.businessPhone,
      Body: 'Text me back please',
    });
    expect(response.status).toBe(200);
    expect(await turnsFrom(phone)).toMatchObject([{ channel: 'sms' }]);
  });

  it('refuses a request with no signature, a wrong one, a changed body, and another business’s token', async () => {
    const phone = mobile();
    const fields = whatsappFields(phone);
    for (const post of [
      { token: null },
      { token: 'not-the-token' },
      { tamper: (body: string) => body.replace('tap', 'bath') },
      // Signed correctly for the second business, posted to the first business's URL.
      { token: 'second-twilio-token' },
    ] satisfies TwilioPost[]) {
      const response = await twilio('messages', fields, post);
      expect(response.status).toBe(403);
    }
    expect(await turnsFrom(phone)).toEqual([]);
  });

  it('never fails open: a business with no auth token accepts nothing, signed or not', async () => {
    const phone = mobile();
    const held = secrets.get(seeded.second.businessId)!;
    for (const missing of [
      null,
      {},
      { twilioAuthToken: '' },
      { twilioAuthToken: null },
    ] as Array<ChannelSecrets | null>) {
      if (missing) secrets.set(seeded.second.businessId, missing);
      else secrets.delete(seeded.second.businessId);
      for (const token of [null, '', 'second-twilio-token']) {
        const response = await twilio('messages', whatsappFields(phone, seeded.second), {
          business: seeded.second,
          token,
        });
        expect(response.status, JSON.stringify({ missing, token })).toBe(503);
      }
    }
    secrets.set(seeded.second.businessId, held);
    expect(await turnsFrom(phone)).toEqual([]);
    expect(
      (await twilio('messages', whatsappFields(phone, seeded.second), { business: seeded.second })).status,
    ).toBe(200);
    expect(await turnsFrom(phone)).toMatchObject([{ business_id: seeded.second.businessId }]);
  });

  it('a replay of a signed message is answered and records nothing more', async () => {
    const phone = mobile();
    const fields = whatsappFields(phone);
    expect((await twilio('messages', fields)).status).toBe(200);
    expect((await twilio('messages', fields)).status).toBe(200);
    expect(await turnsFrom(phone)).toHaveLength(1);
  });

  // A bug fix: intake that failed answered 500, no second delivery came, and the message was lost.
  it('keeps a message intake cannot record, queues its next try and answers success', async () => {
    const phone = mobile();
    const fields = whatsappFields(phone, seeded.first, { Body: 'The boiler cupboard is leaking' });
    const reported: unknown[] = [];
    const original = routes;
    routes = createChannelRoutes({
      db: t.db,
      publicBaseUrl: BASE,
      secretsFor: (businessId) => secrets.get(businessId) ?? null,
      providersFor: () => providers,
      now: () => NOW,
      onError: (error) => reported.push(error),
    });
    const lift = await refuseInserts(t, 'turns', `new.body = 'The boiler cupboard is leaking'`);
    try {
      const response = await twilio('messages', fields);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe('<?xml version="1.0" encoding="UTF-8"?><Response/>');
      // The same delivery again is the same kept message and the same queued try.
      expect((await twilio('messages', fields)).status).toBe(200);
    } finally {
      await lift();
      routes = original;
    }
    expect(reported).toHaveLength(2);
    expect(await turnsFrom(phone)).toEqual([]);
    const kept = await t.admin<{ id: string }>(
      `select id, business_id, channel, provider_message_id, sender, body, profile_name, status, received_at
         from inbound_receipts where sender = $1`,
      [phone],
    );
    expect(kept).toEqual([
      {
        id: expect.any(String),
        business_id: seeded.first.businessId,
        channel: 'whatsapp',
        provider_message_id: fields.MessageSid,
        sender: phone,
        body: 'The boiler cupboard is leaking',
        profile_name: 'Karen Doyle',
        status: 'pending',
        received_at: NOW,
      },
    ]);
    expect(
      await t.admin(`select type, status, run_at from queue.jobs where payload->>'receiptId' = $1`, [
        kept[0]!.id,
      ]),
    ).toEqual([
      { type: 'inbound.message.retry', status: 'pending', run_at: new Date(NOW.getTime() + 30_000) },
    ]);
  });

  it('answers a failure when the message can be neither recorded nor kept, and stores nothing', async () => {
    const phone = mobile();
    const fields = whatsappFields(phone, seeded.first, { Body: 'The gate latch has snapped' });
    const liftTurns = await refuseInserts(t, 'turns', `new.body = 'The gate latch has snapped'`);
    const liftKept = await refuseInserts(t, 'inbound_receipts', `new.body = 'The gate latch has snapped'`);
    const before = errors.length;
    try {
      expect((await twilio('messages', fields)).status).toBe(500);
    } finally {
      await liftTurns();
      await liftKept();
      // The last test of the routes reads `errors` for failures it did not cause.
      errors.splice(before);
    }
    expect(await turnsFrom(phone)).toEqual([]);
    expect(await t.admin(`select id from inbound_receipts where sender = $1`, [phone])).toEqual([]);
  });

  it('a signed message for a number the business does not hold is refused', async () => {
    const phone = mobile();
    const response = await twilio(
      'messages',
      whatsappFields(phone, seeded.first, { To: `whatsapp:${seeded.second.businessPhone}` }),
    );
    expect(response.status).toBe(422);
    expect(await turnsFrom(phone)).toEqual([]);
  });

  it('a sender it cannot parse is answered and dropped; a STOP is recorded', async () => {
    expect((await twilio('messages', whatsappFields('', seeded.first, { From: 'HANDYCO' }))).status).toBe(
      200,
    );
    const phone = mobile();
    await twilio('messages', whatsappFields(phone, seeded.first, { Body: 'STOP' }));
    const optOuts = await t.admin(
      `select c.scope from consents c join party_identifiers i on i.id = c.party_identifier_id where i.value = $1`,
      [phone],
    );
    expect(optOuts).toEqual([{ scope: 'all' }]);
  });

  it.each(['image/jpeg', 'video/mp4'])(
    'keeps %s as a document, by the provider’s ids and never its URL',
    async (contentType) => {
      const phone = mobile();
      const messageSid = sid('MM');
      const mediaSid = `ME${'a'.repeat(32)}`;
      await twilio('messages', {
        ...whatsappFields(phone),
        MessageSid: messageSid,
        NumMedia: '1',
        MediaContentType0: contentType,
        MediaUrl0: `https://api.twilio.com/2010-04-01/Accounts/ACtest/Messages/${messageSid}/Media/${mediaSid}`,
      });
      const documents = await t.admin(
        `select d.storage_key from documents d join party_identifiers i on i.party_id = d.party_id where i.value = $1`,
        [phone],
      );
      expect(documents).toEqual([
        { storage_key: `provider/twilio/messages/${messageSid}/media/${mediaSid}` },
      ]);
    },
  );
});

describe('the Twilio status webhooks', () => {
  it('a failed conversational WhatsApp is not resent as unapproved SMS', async () => {
    const phone = mobile();
    await twilio('messages', whatsappFields(phone));
    const [party] = await t.admin<{ party_id: string }>(
      `select party_id from party_identifiers where value = $1`,
      [phone],
    );
    const sent = await sendMessage(
      t.db,
      seeded.first,
      {
        preparedThrough: await withBusiness(t.db, seeded.first, (scope) =>
          customerInputSequence(scope, party!.party_id),
        ),
        sender: 'desk.human_reply',
        approver: partyActor(seeded.first.parties.operator),
        toPartyId: party!.party_id,
        body: 'Is it the hot or the cold tap?',
        idempotencyKey: `test:${randomUUID()}`,
      },
      { providers, now: () => NOW },
    );
    if (sent.outcome !== 'sent') throw new Error('the reply did not go');

    const unsigned = await twilio(
      'message-status',
      { MessageSid: sent.deliveryId!, MessageStatus: 'undelivered', ErrorCode: '63024' },
      { token: null },
    );
    expect(unsigned.status).toBe(403);
    expect(providers.messaging.sent.filter((m) => m.to === phone).map((m) => m.channel)).toEqual([
      'whatsapp',
    ]);

    const response = await twilio('message-status', {
      MessageSid: sent.deliveryId!,
      MessageStatus: 'undelivered',
      ErrorCode: '63024',
    });
    expect(response.status).toBe(204);
    expect(providers.messaging.sent.filter((m) => m.to === phone).map((m) => [m.channel, m.body])).toEqual([
      ['whatsapp', 'Is it the hot or the cold tap?'],
    ]);
    const [turn] = await t.admin(`select channel, status from turns where id = $1`, [sent.turnId]);
    expect(turn).toEqual({ channel: 'whatsapp', status: 'failed' });
    // A status in between says nothing we record.
    expect(
      (await twilio('message-status', { MessageSid: sent.deliveryId!, MessageStatus: 'queued' })).status,
    ).toBe(204);
  });

  it('a balance invoice whose WhatsApp fails later goes by SMS, and when that fails too it is the operator’s', async () => {
    const business = seeded.first;
    const { jobId, invoiceId } = await withBusiness(t.db, business, async (scope) => {
      const job = await newJob(scope, business);
      const invoice = await issueInvoice(scope, {
        jobId: job,
        lines: REPAIR_LINES,
        paymentOption: 'deposit_then_balance',
        by: TEST,
      });
      await pay(scope, invoice.invoiceId, invoice.dueOnAcceptancePence, NOW);
      await addCompletionPhoto(scope, job);
      await addValidatedCompletion(scope, job);
      return { jobId: job, invoiceId: invoice.invoiceId };
    });
    await completeJob(
      t.db,
      business,
      { jobId, by: TEST },
      {
        provider: createFakePaymentProvider(),
        pdf: { documents: createFakeDocumentStore(), publicBaseUrl: BASE },
        deliver: async () => {},
        at: NOW,
      },
    );
    const sent = await sendMessage(
      t.db,
      business,
      {
        preparedThrough: await withBusiness(t.db, business, (scope) =>
          customerInputSequence(scope, business.parties.customer),
        ),
        sender: 'system.invoice',
        approver: systemActor('invoice'),
        toPartyId: business.parties.customer,
        channel: 'whatsapp',
        body: 'Your invoice INV-1 is ready. £25.00 has been paid and £100.00 is due by 20 October 2026. The VAT inside the balance is £16.67.',
        template: { id: 'HX00000000000000000000000000000003', variables: { '1': 'INV-1' } },
        idempotencyKey: `invoice.balance:${invoiceId}:whatsapp`,
        jobId,
      },
      { providers, now: () => NOW },
    );
    if (sent.outcome !== 'sent') throw new Error('the invoice did not go');
    const listed = () =>
      withBusiness(t.db, business, (scope) => balanceExceptions(scope, NOW)).then((rows) =>
        rows.find((row) => row.invoiceId === invoiceId),
      );

    // A failure that is not "not on WhatsApp" still goes by SMS, because this is the invoice.
    await twilio('message-status', {
      MessageSid: sent.deliveryId!,
      MessageStatus: 'failed',
      ErrorCode: '63016',
    });
    const [fallback] = await t.admin<{ channel: string; status: string; delivery_id: string }>(
      `select channel, status, delivery_id from turns where id = $1`,
      [sent.turnId],
    );
    expect(fallback).toMatchObject({ channel: 'sms', status: 'sent' });
    expect(providers.messaging.sent.at(-1)).toMatchObject({
      channel: 'sms',
      body: 'Your invoice INV-1 is ready. £25.00 has been paid and £100.00 is due by 20 October 2026. The VAT inside the balance is £16.67.',
    });
    expect(await listed()).toBeUndefined();

    await twilio('message-status', {
      MessageSid: fallback!.delivery_id,
      MessageStatus: 'undelivered',
      ErrorCode: '30003',
    });
    expect(await listed()).toMatchObject({ invoiceId, reason: 'undelivered' });
  });

  /** Intent: a quote link WhatsApp refuses after accepting it still goes to the customer, by another way. */
  it('a quote link WhatsApp refuses later is queued to be sent again, once however often it is reported', async () => {
    const business = seeded.first;
    // A customer of this test's own: the refusal is remembered against her number.
    const phone = mobile();
    await twilio('messages', whatsappFields(phone));
    const [her] = await t.admin<{ party_id: string }>(
      `select party_id from party_identifiers where value = $1`,
      [phone],
    );
    const customer = her!.party_id;
    const { jobId, versionId } = await withBusiness(t.db, business, async (scope) => {
      const job = await newJob(scope, { ...business, parties: { ...business.parties, customer } });
      const quote = await recordImportedQuote(scope, {
        jobId: job,
        sourceKey: `test:link:${job}`,
        standing: 'approved',
        approvedByPartyId: business.parties.contractor,
        agreedLabourSharePercent: 60,
        lines: [
          { description: 'Tap repair', category: 'other', minutes: 60, labourPence: 6000, materialsPence: 0 },
        ],
        depositPence: 0,
        by: TEST,
      });
      return { jobId: job, versionId: quote.versionId };
    });
    const sent = await sendMessage(
      t.db,
      business,
      {
        preparedThrough: await withBusiness(t.db, business, (scope) =>
          customerInputSequence(scope, customer),
        ),
        sender: 'system.quote',
        approver: systemActor('quote'),
        toPartyId: customer,
        channel: 'whatsapp',
        body: 'Your quote: https://quotes.example.invalid/q/test-token',
        idempotencyKey: `quote.link:${versionId}`,
        jobId,
      },
      { providers, now: () => NOW },
    );
    if (sent.outcome !== 'sent') throw new Error(`the link did not go: ${sent.outcome}`);
    const report = { MessageSid: sent.deliveryId!, MessageStatus: 'undelivered', ErrorCode: '63024' };
    expect((await twilio('message-status', report)).status).toBe(204);
    expect((await twilio('message-status', report)).status).toBe(204);
    const queued = await t.admin<{ payload: unknown }>(
      `select payload from queue.jobs where type = 'quote.send_link' and payload->>'versionId' = $1`,
      [versionId],
    );
    expect(queued.map((row) => row.payload)).toEqual([expect.objectContaining({ jobId, versionId })]);
  });

  it('a call’s statuses and its recording are recorded, signed; unsigned they are refused', async () => {
    const phone = mobile();
    const callSid = sid('CA');
    const call = { CallSid: callSid, Direction: 'inbound', From: phone, To: seeded.first.businessPhone };
    expect((await twilio('voice-status', { ...call, CallStatus: 'ringing' }, { token: null })).status).toBe(
      403,
    );
    expect((await twilio('voice-status', { ...call, CallStatus: 'ringing' })).status).toBe(204);
    expect(
      (await twilio('voice-status', { ...call, CallStatus: 'completed', CallDuration: '41' })).status,
    ).toBe(204);
    expect((await twilio('voice-status', { ...call, CallStatus: 'ringing' })).status).toBe(204);
    expect(
      await t.admin(`select business_id, status, duration_seconds from calls where provider_call_id = $1`, [
        callSid,
      ]),
    ).toEqual([{ business_id: seeded.first.businessId, status: 'completed', duration_seconds: 41 }]);
    expect(await turnsFrom(phone)).toMatchObject([{ channel: 'call' }]);

    const recording = { CallSid: callSid, RecordingSid: 'REapi0001', RecordingStatus: 'completed' };
    expect((await twilio('recording-status', recording, { token: 'wrong' })).status).toBe(403);
    expect((await twilio('recording-status', { ...recording, RecordingStatus: 'in-progress' })).status).toBe(
      204,
    );
    expect((await twilio('recording-status', recording)).status).toBe(204);
    expect((await twilio('recording-status', recording)).status).toBe(204);
    expect(
      await t.admin(
        `select count(*)::int as n from documents where storage_key = 'provider/twilio/recordings/REapi0001'`,
      ),
    ).toEqual([{ n: 1 }]);

    expect((await twilio('recording-status', { ...recording, CallSid: 'CAunknown' })).status).toBe(409);
    expect((await twilio('voice-status', { ...call, CallStatus: 'teleporting' })).status).toBe(400);
    expect(
      (
        await twilio('voice-status', {
          ...call,
          CallSid: sid('CA'),
          To: seeded.second.businessPhone,
          CallStatus: 'ringing',
        })
      ).status,
    ).toBe(422);
  });
});

describe('the Resend inbound email webhook', () => {
  interface ResendPost {
    secret?: string | null;
    /** Seconds from NOW the request is stamped. */
    age?: number;
    tamper?: (body: string) => string;
    business?: SeededBusiness;
  }
  function resend(event: unknown, post: ResendPost = {}) {
    const business = post.business ?? seeded.first;
    const body = JSON.stringify(event);
    const id = `msg_${randomUUID()}`;
    const timestamp = Math.floor(NOW.getTime() / 1000) - (post.age ?? 0);
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'svix-id': id,
      'svix-timestamp': String(timestamp),
    };
    const secret = post.secret === undefined ? RESEND_SECRET : post.secret;
    if (secret !== null) headers['svix-signature'] = signSvix(secret, id, timestamp, body);
    return routes(
      new Request(`http://internal:8080/webhooks/resend/${business.businessId}/inbound-email`, {
        method: 'POST',
        headers,
        body: post.tamper ? post.tamper(body) : body,
      }),
    );
  }
  function received(over: Partial<ReceivedEmail> = {}) {
    const id = randomUUID();
    const email: ReceivedEmail = {
      id,
      from: `karen.${serial++}@example.invalid`,
      to: [seeded.first.businessEmail],
      subject: 'Gutters',
      text: 'Can you quote to clear my gutters?',
      html: null,
      headers: {},
      messageId: `<${id}@mail.example.invalid>`,
      attachments: [],
      ...over,
    };
    providers.email.inbox.set(id, email);
    return { email, event: { type: 'email.received', data: { email_id: id } } };
  }
  const emailTurns = (emailId: string) =>
    t.admin(`select business_id, channel from turns where delivery_id = $1`, [emailId]);

  describe('the email log', () => {
    const logged = (emailId: string) =>
      t.admin<{ business_id: string; subject: string; attachments: Array<{ filename: string }> }>(
        'select business_id, subject, attachments from email_log where provider_email_id = $1',
        [emailId],
      );

    it('keeps an outside email to maintenance@ once with its attachment, and answers a repeat 200', async () => {
      const pdf = new Uint8Array(Buffer.from('%PDF-1.4 test'));
      const { email, event } = received({
        to: ['maintenance@handyservices.app'],
        subject: 'Boiler service invoice',
        attachments: [
          {
            id: 'att-1',
            filename: 'invoice.pdf',
            contentType: 'application/pdf',
            size: pdf.length,
            inline: false,
          },
        ],
      });
      providers.email.attachments.set(`${email.id}/att-1`, { bytes: pdf, contentType: 'application/pdf' });
      expect((await resend(event)).status).toBe(200);
      expect((await resend(event)).status).toBe(200);
      const kept = await logged(email.id);
      expect(kept).toHaveLength(1);
      expect(kept[0]).toMatchObject({
        business_id: seeded.first.businessId,
        subject: 'Boiler service invoice',
        attachments: [{ filename: 'invoice.pdf' }],
      });
      // Nothing for the desk to answer: it is not a customer's turn.
      expect(await emailTurns(email.id)).toEqual([]);
    });

    it('still gives mail also sent to the desk address to the desk', async () => {
      const { email, event } = received({
        to: [seeded.first.businessEmail, 'maintenance@handyservices.app'],
      });
      expect((await resend(event)).status).toBe(200);
      expect(await logged(email.id)).toHaveLength(1);
      expect(await emailTurns(email.id)).toEqual([
        { business_id: seeded.first.businessId, channel: 'email' },
      ]);
    });

    it('gives the desk mail also sent to maintenance@ even when the log cannot read its attachment', async () => {
      const { email, event } = received({
        to: [seeded.first.businessEmail, 'maintenance@handyservices.app'],
        attachments: [
          { id: 'gone', filename: 'x.pdf', contentType: 'application/pdf', size: 5, inline: false },
        ],
      });
      expect((await resend(event)).status).toBe(502);
      expect(String(errors.pop())).toMatch(/could not be read/);
      expect(await emailTurns(email.id)).toEqual([
        { business_id: seeded.first.businessId, channel: 'email' },
      ]);
      expect(await logged(email.id)).toEqual([]);
      providers.email.attachments.set(`${email.id}/gone`, {
        bytes: new Uint8Array(5),
        contentType: 'application/pdf',
      });
      expect((await resend(event)).status).toBe(200);
      expect(await logged(email.id)).toHaveLength(1);
      expect(await emailTurns(email.id)).toHaveLength(1);
    });

    it('keeps nothing of a desk-only email, and keeps one blind-copied to maintenance@', async () => {
      const desk = received();
      expect((await resend(desk.event)).status).toBe(200);
      expect(await logged(desk.email.id)).toEqual([]);
      const blind = received({
        to: ['someone@elsewhere.example.invalid'],
        receivedFor: ['maintenance@handyservices.app'],
      });
      expect((await resend(blind.event)).status).toBe(200);
      expect(await logged(blind.email.id)).toHaveLength(1);
    });

    it('answers an error so the provider retries when the email or its attachment cannot be read', async () => {
      const { email, event } = received({
        to: ['maintenance@handyservices.app'],
        attachments: [
          { id: 'lost', filename: 'x.pdf', contentType: 'application/pdf', size: 5, inline: false },
        ],
      });
      expect((await resend(event)).status).toBe(502);
      // The file's last test counts the failures reported behind the routes: this one is expected.
      expect(String(errors.pop())).toMatch(/could not be read/);
      expect(await logged(email.id)).toEqual([]);
      providers.email.attachments.set(`${email.id}/lost`, {
        bytes: new Uint8Array(5),
        contentType: 'application/pdf',
      });
      expect((await resend(event)).status).toBe(200);
      expect(await logged(email.id)).toHaveLength(1);
    });

    it('keeps nothing in staging', async () => {
      const original = routes;
      routes = createChannelRoutes({
        db: t.db,
        publicBaseUrl: BASE,
        secretsFor: (businessId) => secrets.get(businessId) ?? null,
        providersFor: () => providers,
        emailLogStore: memoryObjectStore({ durability: 'stored' }),
        now: () => NOW,
        stagingAllowlist: { phones: [], emails: ['tester@example.invalid'] },
      });
      try {
        const { email, event } = received({
          from: 'tester@example.invalid',
          to: ['maintenance@handyservices.app'],
        });
        expect((await resend(event)).status).toBe(200);
        expect(await logged(email.id)).toEqual([]);
        // Mail also sent to the desk's address gets past staging's own-mailbox check, so only the
        // staging guard keeps it out of the log.
        const both = received({
          from: 'tester@example.invalid',
          to: [seeded.first.businessEmail, 'maintenance@handyservices.app'],
        });
        expect((await resend(both.event)).status).toBe(200);
        expect(await emailTurns(both.email.id)).toHaveLength(1);
        expect(await logged(both.email.id)).toEqual([]);
      } finally {
        routes = original;
      }
    });
  });

  it('reconciles a lost email acknowledgement from signed tags, with acceptance separate from delivery', async () => {
    const { email, event } = received();
    await resend(event);
    const [party] = await t.admin<{ party_id: string }>(
      `select party_id from party_identifiers where business_id = $1 and value = $2`,
      [seeded.first.businessId, email.from],
    );
    const accept = providers.email.sendEmail.bind(providers.email);
    let sent;
    try {
      providers.email.sendEmail = async (wire) => {
        await accept(wire);
        throw new Error('synthetic email acknowledgement lost');
      };
      sent = await sendMessage(
        t.db,
        seeded.first,
        {
          preparedThrough: await withBusiness(t.db, seeded.first, (scope) =>
            customerInputSequence(scope, party!.party_id),
          ),
          sender: 'desk.human_reply',
          approver: partyActor(seeded.first.parties.operator),
          toPartyId: party!.party_id,
          channel: 'email',
          body: 'What is the postcode?',
          idempotencyKey: `synthetic-email:${randomUUID()}`,
        },
        { providers, now: () => NOW },
      );
    } finally {
      providers.email.sendEmail = accept;
    }
    if (sent.outcome !== 'unknown') throw new Error('expected uncertain acknowledgement');
    const accepted = providers.email.sent.filter((wire) => wire.to === email.from)[0]!;
    const receipt = {
      type: 'email.sent',
      data: { email_id: accepted.id, tags: { handy_turn_id: sent.turnId } },
    };
    expect((await resend(receipt, { secret: null })).status).toBe(403);
    expect((await resend(receipt)).status).toBe(200);
    expect((await t.admin(`select status, delivery_id from turns where id = $1`, [sent.turnId]))[0]).toEqual({
      status: 'sent',
      delivery_id: accepted.id,
    });
    expect((await resend({ ...receipt, type: 'email.delivered' })).status).toBe(200);
    expect((await t.admin(`select status from turns where id = $1`, [sent.turnId]))[0]).toEqual({
      status: 'delivered',
    });
    expect(providers.email.sent.filter((wire) => wire.to === email.from)).toHaveLength(1);
  });

  it.each(
    ['email.failed', 'email.bounced'].flatMap((type) =>
      [false, true].map((otherChannelAccepted) => ({ type, otherChannelAccepted })),
    ),
  )(
    'classifies signed $type balance failure with other acceptance $otherChannelAccepted',
    async ({ type, otherChannelAccepted }) => {
      const blocked = () => {
        throw new Error('SYNTHETIC_EXTERNAL_TRANSPORT_BLOCKED');
      };
      vi.stubGlobal('fetch', blocked);
      vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(blocked);
      try {
        const business = seeded.first;
        const { jobId, invoiceId } = await withBusiness(t.db, business, async (scope) => {
          const jobId = await newJob(scope, business);
          const invoice = await issueInvoice(scope, {
            jobId,
            lines: REPAIR_LINES,
            paymentOption: 'deposit_then_balance',
            by: TEST,
          });
          await pay(scope, invoice.invoiceId, invoice.dueOnAcceptancePence, NOW);
          await addCompletionPhoto(scope, jobId);
          await addValidatedCompletion(scope, jobId);
          return { jobId, invoiceId: invoice.invoiceId };
        });
        await completeJob(
          t.db,
          business,
          { jobId, by: TEST },
          {
            provider: createFakePaymentProvider(),
            pdf: { documents: createFakeDocumentStore(), publicBaseUrl: BASE },
            deliver: async () => {},
            at: NOW,
          },
        );
        const message = {
          preparedThrough: await withBusiness(t.db, business, (scope) =>
            customerInputSequence(scope, business.parties.customer),
          ),
          sender: 'system.invoice' as const,
          approver: systemActor('invoice'),
          toPartyId: business.parties.customer,
          body: 'Your invoice INV-1 is ready. £25.00 has been paid and £100.00 is due by 20 October 2026. The VAT inside the balance is £16.67.',
          jobId,
        };
        const sent = await sendMessage(
          t.db,
          business,
          {
            ...message,
            channel: 'email',
            idempotencyKey: `invoice.balance:${invoiceId}:email`,
          },
          { providers, now: () => NOW },
        );
        if (sent.outcome !== 'sent') throw new Error('missing email acceptance');
        if (otherChannelAccepted)
          expect(
            await sendMessage(
              t.db,
              business,
              {
                ...message,
                channel: 'sms',
                idempotencyKey: `invoice.balance:${invoiceId}:whatsapp:sms`,
              },
              { providers, now: () => NOW },
            ),
          ).toMatchObject({ outcome: 'sent' });
        const listed = () =>
          withBusiness(t.db, business, async (scope) =>
            (await balanceExceptions(scope, NOW)).find((row) => row.invoiceId === invoiceId),
          );
        expect(await listed()).toBeUndefined();
        const receipt = { type, data: { email_id: sent.deliveryId, tags: { handy_turn_id: sent.turnId } } };
        const attempts = providers.email.sent.length + providers.messaging.sent.length;
        expect((await resend(receipt, { secret: null })).status).toBe(403);
        expect(await listed()).toBeUndefined();
        expect((await resend(receipt)).status).toBe(200);
        expect((await resend(receipt)).status).toBe(200);
        if (otherChannelAccepted) expect(await listed()).toBeUndefined();
        else expect(await listed()).toMatchObject({ invoiceId, reason: 'undelivered' });
        expect(await t.admin(`select status from turns where id = $1`, [sent.turnId])).toEqual([
          { status: 'failed' },
        ]);
        const events = await t.admin<{ count: number }>(
          `select count(*)::int as count from events where subject_id = $1 and type = 'invoice.notice_undelivered'`,
          [invoiceId],
        );
        expect(events[0]!.count).toBe(otherChannelAccepted ? 0 : 1);
        expect(providers.email.sent.length + providers.messaging.sent.length).toBe(attempts);
      } finally {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
      }
    },
  );

  it.each(['email', 'sms', 'history-failed', 'history-unknown'] as const)(
    'preserves notice evidence across %s callback gaps',
    async (path) => {
      const blocked = () => {
        throw new Error('SYNTHETIC_EXTERNAL_TRANSPORT_BLOCKED');
      };
      vi.stubGlobal('fetch', blocked);
      vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(blocked);
      const originalRoutes = routes;
      const originalSms = providers.messaging.sendSms.bind(providers.messaging);
      try {
        const business = seeded.first;
        const { jobId, invoiceId } = await withBusiness(t.db, business, async (scope) => {
          const jobId = await newJob(scope, business);
          const invoice = await issueInvoice(scope, {
            jobId,
            lines: REPAIR_LINES,
            paymentOption: 'deposit_then_balance',
            by: TEST,
          });
          await pay(scope, invoice.invoiceId, invoice.dueOnAcceptancePence, NOW);
          await addCompletionPhoto(scope, jobId);
          await addValidatedCompletion(scope, jobId);
          return { jobId, invoiceId: invoice.invoiceId };
        });
        await completeJob(
          t.db,
          business,
          { jobId, by: TEST },
          {
            provider: createFakePaymentProvider(),
            pdf: { documents: createFakeDocumentStore(), publicBaseUrl: BASE },
            deliver: async () => {},
            at: NOW,
          },
        );
        const historical = path.startsWith('history');
        const key = `invoice.balance:${invoiceId}:${path === 'email' ? 'email' : historical ? 'whatsapp' : 'whatsapp:sms'}`;
        const message = {
          preparedThrough: await withBusiness(t.db, business, (scope) =>
            customerInputSequence(scope, business.parties.customer),
          ),
          sender: 'system.invoice' as const,
          approver: systemActor('invoice'),
          toPartyId: business.parties.customer,
          body: 'Your invoice INV-1 is ready. £25.00 has been paid and £100.00 is due by 20 October 2026. The VAT inside the balance is £16.67.',
          jobId,
          channel:
            path === 'email' ? ('email' as const) : historical ? ('whatsapp' as const) : ('sms' as const),
          ...(historical
            ? { template: { id: 'HX00000000000000000000000000000003', variables: { '1': 'INV-1' } } }
            : {}),
          idempotencyKey: key,
        };
        const sent = await sendMessage(t.db, business, message, { providers, now: () => NOW });
        if (sent.outcome !== 'sent') throw new Error('missing notice acceptance');
        const listed = () =>
          withBusiness(t.db, business, async (scope) =>
            (await balanceExceptions(scope, NOW)).find((row) => row.invoiceId === invoiceId),
          );
        if (historical) {
          if (path === 'history-unknown')
            providers.messaging.sendSms = async (wire) => {
              await originalSms(wire);
              throw new Error('synthetic SMS acknowledgement lost');
            };
          expect(
            (
              await twilio('message-status', {
                MessageSid: sent.deliveryId!,
                MessageStatus: 'failed',
                ErrorCode: '63024',
              })
            ).status,
          ).toBe(204);
          const before = await t.admin(`select * from turns where id = $1`, [sent.turnId]);
          expect(
            (
              await twilio('message-status', {
                MessageSid: sent.deliveryId!,
                MessageStatus: 'delivered',
              })
            ).status,
          ).toBe(204);
          const after = await t.admin(`select * from turns where id = $1`, [sent.turnId]);
          expect(after[0]).toMatchObject({
            status: before[0]!.status,
            channel: 'sms',
            delivery_id: before[0]!.delivery_id,
            send_pending_at: before[0]!.send_pending_at,
          });
          expect(await withBusiness(t.db, business, (scope) => sendStatuses(scope, [key]))).toEqual([
            'delivered',
          ]);
          const sms = providers.messaging.sent.at(-1)!;
          expect(
            (
              await twilio(
                'message-status',
                {
                  MessageSid: sms.id,
                  MessageStatus: 'failed',
                  ErrorCode: '30003',
                },
                { search: `?turnId=${sent.turnId}&channel=sms` },
              )
            ).status,
          ).toBe(204);
          expect(await withBusiness(t.db, business, (scope) => sendStatuses(scope, [key]))).toEqual([
            'delivered',
          ]);
          expect(await listed()).toBeUndefined();
          expect(
            (await t.admin(`select status, channel from turns where id = $1`, [sent.turnId]))[0],
          ).toEqual({ status: 'failed', channel: 'sms' });
        } else {
          let transactions = 0;
          const db = new Proxy(t.db, {
            get(target, property) {
              if (property === 'transaction')
                return (...args: Parameters<Database['transaction']>) => {
                  if (++transactions === 2) throw new Error('synthetic classification transaction lost');
                  return target.transaction(...args);
                };
              const value: unknown = Reflect.get(target, property);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          });
          routes = createChannelRoutes({
            db,
            publicBaseUrl: `${BASE}/`,
            secretsFor: (id) => secrets.get(id) ?? null,
            providersFor: () => providers,
            now: () => NOW,
          });
          const report = () =>
            path === 'email'
              ? resend({ type: 'email.bounced', data: { email_id: sent.deliveryId } })
              : twilio('message-status', {
                  MessageSid: sent.deliveryId!,
                  MessageStatus: 'failed',
                  ErrorCode: '30003',
                });
          const attempts = providers.messaging.sent.length + providers.email.sent.length;
          expect((await report()).status).toBe(500);
          expect((await t.admin(`select status from turns where id = $1`, [sent.turnId]))[0]).toEqual({
            status: 'failed',
          });
          expect(await listed()).toBeUndefined();
          expect((await report()).status).toBe(path === 'email' ? 200 : 204);
          expect((await report()).status).toBe(path === 'email' ? 200 : 204);
          expect(await listed()).toMatchObject({ invoiceId, reason: 'undelivered' });
          expect(providers.messaging.sent.length + providers.email.sent.length).toBe(attempts);
        }
        const events = await t.admin<{ count: number }>(
          `select count(*)::int as count from events where subject_id = $1 and type = 'invoice.notice_undelivered'`,
          [invoiceId],
        );
        expect(events[0]!.count).toBe(historical ? 0 : 1);
      } finally {
        routes = originalRoutes;
        providers.messaging.sendSms = originalSms;
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
      }
    },
  );

  it('a signed email.received is read back from the provider and becomes a turn', async () => {
    const { email, event } = received();
    const response = await resend(event);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, outcome: 'recorded' });
    expect(await emailTurns(email.id)).toEqual([{ business_id: seeded.first.businessId, channel: 'email' }]);
  });

  it('refuses a missing signature, a wrong secret, a changed body, and a request stamped too long ago', async () => {
    const { email, event } = received();
    expect((await resend(event, { secret: null })).status).toBe(403);
    expect(
      (await resend(event, { secret: `whsec_${Buffer.from('another secret entirely').toString('base64')}` }))
        .status,
    ).toBe(403);
    expect(
      (await resend(event, { tamper: (body) => body.replace('email.received', 'email.received ') })).status,
    ).toBe(403);
    expect((await resend(event, { age: 6 * 60 })).status).toBe(403);
    expect((await resend(event, { age: -6 * 60 })).status).toBe(403);
    expect(await emailTurns(email.id)).toEqual([]);
  });

  it('never fails open: a business with no signing secret accepts nothing', async () => {
    // The second business has a Twilio token and no Resend secret.
    const { email, event } = received({ to: [seeded.second.businessEmail] });
    for (const secret of [null, '', RESEND_SECRET])
      expect((await resend(event, { business: seeded.second, secret })).status).toBe(503);
    expect(await emailTurns(email.id)).toEqual([]);
  });

  it('a replay inside the tolerance, or a retry, records the email once', async () => {
    const { email, event } = received();
    expect(await (await resend(event)).json()).toEqual({ ok: true, outcome: 'recorded' });
    expect(await (await resend(event)).json()).toEqual({ ok: true, outcome: 'duplicate' });
    expect(await emailTurns(email.id)).toHaveLength(1);
  });

  it('answers 502 when the provider cannot be read, keeps nothing, and takes the retry', async () => {
    const { email, event } = received();
    providers.email.unreadable = true;
    expect((await resend(event)).status).toBe(502);
    expect(await emailTurns(email.id)).toEqual([]);
    providers.email.unreadable = false;
    expect((await resend(event)).status).toBe(200);
    expect(await emailTurns(email.id)).toHaveLength(1);
  });

  it('acknowledges other events, automated mail and mail for another mailbox without a turn', async () => {
    expect(await (await resend({ type: 'email.opened', data: {} })).json()).toEqual({
      ok: true,
      ignored: 'event_type',
    });
    expect((await resend({ type: 'email.received', data: {} })).status).toBe(400);
    const auto = received({ headers: { 'Auto-Submitted': 'auto-generated' } });
    expect(await (await resend(auto.event)).json()).toEqual({ ok: true, outcome: 'ignored' });
    // Resend sends every received email to every webhook of the account: mail for the other
    // environment's mailbox is answered 200, so it is not sent again, and kept nowhere.
    const stray = received({ to: [seeded.second.businessEmail] });
    const answered = await resend(stray.event);
    expect([answered.status, await answered.json()]).toEqual([
      200,
      { ok: true, outcome: 'refused', reason: 'not_our_address' },
    ]);
    expect(await emailTurns(stray.email.id)).toEqual([]);
  });
});

describe('the web form', () => {
  const post = (
    body: unknown,
    business: string = seeded.first.businessId,
    contentType = 'application/json',
  ) =>
    routes(
      new Request(`http://internal:8080/v1/forms/${business}/enquiry`, {
        method: 'POST',
        headers: { 'content-type': contentType },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
    );
  const enquiry = (over: Record<string, unknown> = {}) => ({
    submissionId: randomUUID(),
    name: 'Nadia Farouk',
    phone: `07700 900${serial++}`,
    message: 'Could I get a price for boxing in some pipes?',
    postcode: 'NG11 8DR',
    ...over,
  });

  it('records an enquiry in the business the URL names, once', async () => {
    const form = enquiry();
    const first = await post(form);
    expect(first.status).toBe(201);
    expect(await first.json()).toEqual({ ok: true });
    expect((await post(form)).status).toBe(200);
    expect(
      await t.admin(`select business_id, channel from turns where delivery_id = $1`, [form.submissionId]),
    ).toEqual([{ business_id: seeded.first.businessId, channel: 'form' }]);
  });

  it('sends back a number it cannot parse, a form with no way to reply, and a shape it does not know', async () => {
    const bad = await post(enquiry({ phone: '0803 123 4567' }));
    expect(bad.status).toBe(422);
    expect(await bad.json()).toEqual({ error: 'unparseable_phone', fields: ['phone'] });
    expect(await (await post(enquiry({ phone: undefined }))).json()).toEqual({
      error: 'no_reply_address',
      fields: ['phone', 'email'],
    });
    expect(await (await post(enquiry({ message: '  ' }))).json()).toEqual({
      error: 'invalid',
      fields: ['message'],
    });
    expect((await post(enquiry({ isAdmin: true }))).status).toBe(422);
    expect((await post(enquiry({ submissionId: 'again' }))).status).toBe(422);
    expect((await post('{not json')).status).toBe(400);
    expect((await post(enquiry(), seeded.first.businessId, 'text/plain')).status).toBe(415);
    expect((await post(enquiry({ message: 'x'.repeat(40_000) }))).status).toBe(413);
  });

  it('keeps the page and campaign tags a form carries, and takes a forged tag without refusing the form', async () => {
    const tagged = enquiry({ touch: { page: '/boiler-repair/leeds', source: 'seo', campaign: 'leeds' } });
    expect((await post(tagged)).status).toBe(201);
    const forged = enquiry({ touch: { page: 7, source: { x: 1 }, campaign: '<b>' } });
    expect((await post(forged)).status).toBe(201);
    const touchOfForm = async (form: { submissionId: string }) =>
      (
        await t.admin<{ first_touch: unknown }>(
          `select p.first_touch from parties p join party_identifiers i on i.party_id = p.id join turns u on u.party_identifier_id = i.id where u.delivery_id = $1`,
          [form.submissionId],
        )
      )[0]!.first_touch;
    expect(await touchOfForm(tagged)).toEqual({
      page: '/boiler-repair/leeds',
      source: 'seo',
      campaign: 'leeds',
      via: 'form',
    });
    expect(await touchOfForm(forged)).toBeNull();
  });

  it('is not found for a business that does not exist', async () => {
    expect((await post(enquiry(), randomUUID())).status).toBe(404);
  });

  it('lets the web app read the form from another origin when that origin is named', async () => {
    const open = createChannelRoutes({
      db: t.db,
      publicBaseUrl: `${BASE}/`,
      webBaseUrl: 'https://app.handy.example.invalid',
      secretsFor: (businessId) => secrets.get(businessId) ?? null,
      providersFor: () => providers,
      now: () => NOW,
    });
    const preflight = await open(
      new Request(`http://internal:8080/v1/forms/${seeded.first.businessId}/enquiry`, { method: 'OPTIONS' }),
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('https://app.handy.example.invalid');
    const posted = await open(
      new Request(`http://internal:8080/v1/forms/${seeded.first.businessId}/enquiry`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(enquiry()),
      }),
    );
    expect(posted.headers.get('access-control-allow-origin')).toBe('https://app.handy.example.invalid');
    expect(posted.status).toBe(201);
  });
});

/**
 * The offer a first contact came from (HAO-723): a form's offer field or an offer button's fixed
 * WhatsApp words count only while the offer is live, and never make a form fail.
 */
describe('the offer on a first contact', () => {
  const DAY = 86_400_000;
  const offer = (overrides: Record<string, unknown> = {}) => ({
    key: 'christmas-2026',
    name: 'Christmas offer',
    pageWords: 'Book a job over £100 and get one small job on us.',
    whatsappWords: 'Hi Handy, I’d like the Christmas offer: one small job on us',
    start: new Date(NOW.getTime() - DAY).toISOString(),
    end: new Date(NOW.getTime() + 10 * DAY).toISOString(),
    snow: true,
    gift: {
      minQuotePence: 10_000,
      firstTimeOnly: false,
      excludeQuotedCategories: true,
      maxMinutes: 45,
      handymanPayBps: 10_000,
    },
    ...overrides,
  });
  const use = (value: Record<string, unknown>) =>
    withBusiness(t.db, seeded.first, (scope) => setOffers(scope, { offers: [value] }, systemActor('test')));
  const form = (over: Record<string, unknown>) =>
    routes(
      new Request(`http://internal:8080/v1/forms/${seeded.first.businessId}/enquiry`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          submissionId: randomUUID(),
          phone: mobile(),
          message: 'Could I get a price for hanging three shelves?',
          ...over,
        }),
      }),
    );
  const tagOf = async (submissionId: string) => {
    const [turn] = await t.admin<{ offer_key: string | null }>(
      `select offer_key from turns where delivery_id = $1`,
      [submissionId],
    );
    if (!turn) throw new Error('no turn was recorded');
    return turn.offer_key;
  };

  it('is recorded on a form that names the live offer, and not on one that names none', async () => {
    await use(offer());
    const tagged = randomUUID();
    const plain = randomUUID();
    expect((await form({ submissionId: tagged, offer: 'christmas-2026' })).status).toBe(201);
    expect((await form({ submissionId: plain })).status).toBe(201);
    expect(await tagOf(tagged)).toBe('christmas-2026');
    expect(await tagOf(plain)).toBeNull();
  });

  it('is accepted and ignored for an offer nobody holds or one that has closed, so a cached page never fails', async () => {
    const unknown = randomUUID();
    expect((await form({ submissionId: unknown, offer: 'easter-2030' })).status).toBe(201);
    expect(await tagOf(unknown)).toBeNull();
    await use(
      offer({
        start: new Date(NOW.getTime() - 5 * DAY).toISOString(),
        end: new Date(NOW.getTime() - DAY).toISOString(),
      }),
    );
    const late = randomUUID();
    expect((await form({ submissionId: late, offer: 'christmas-2026' })).status).toBe(201);
    expect(await tagOf(late)).toBeNull();
  });

  it('is recorded on a WhatsApp that opens with the offer button’s words, and on no other', async () => {
    await use(offer());
    const words = offer().whatsappWords;
    const named = mobile();
    const other = mobile();
    const sidNamed = sid();
    const sidOther = sid();
    await twilio(
      'messages',
      whatsappFields(named, seeded.first, { MessageSid: sidNamed, Body: `${words}. My tap drips` }),
    );
    await twilio('messages', whatsappFields(other, seeded.first, { MessageSid: sidOther }));
    expect(await tagOf(sidNamed)).toBe('christmas-2026');
    expect(await tagOf(sidOther)).toBeNull();
  });
});

describe('the routes', () => {
  it('serve nothing else: an unknown path, a business that is not a uuid, a GET, and a body too large', async () => {
    const get = (path: string, init: RequestInit = {}) =>
      routes(new Request(`http://internal:8080${path}`, init));
    expect((await get('/webhooks/twilio/messages', { method: 'POST' })).status).toBe(404);
    expect((await get(`/webhooks/twilio/not-a-uuid/messages`, { method: 'POST' })).status).toBe(404);
    expect((await get(`/webhooks/meta/${seeded.first.businessId}/messages`, { method: 'POST' })).status).toBe(
      404,
    );
    expect((await get(`/webhooks/twilio/${seeded.first.businessId}/messages`)).status).toBe(405);
    const large = await twilio(
      'messages',
      whatsappFields(mobile(), seeded.first, { Body: 'x'.repeat(MAX_WEBHOOK_BYTES) }),
    );
    expect(large.status).toBe(413);
  });

  it('reported no failure behind any route but the provider that was made unreadable', () => {
    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toMatch(/could not be read/);
  });
});

describe('the call bridge webhooks', () => {
  const voiceFields = (callSid: string, business: SeededBusiness = seeded.second) => ({
    CallSid: callSid,
    From: business.customerPhone,
    To: business.businessPhone,
  });

  it('refuses an unsigned call, and a call when the business has no token', async () => {
    const fields = voiceFields(sid('CA'));
    expect((await twilio('voice', fields, { business: seeded.second, token: null })).status).toBe(403);
    const saved = secrets.get(seeded.second.businessId)!;
    secrets.set(seeded.second.businessId, {});
    try {
      expect((await twilio('voice', fields, { business: seeded.second })).status).toBe(503);
    } finally {
      secrets.set(seeded.second.businessId, saved);
    }
  });

  it('rings the assignee from the business number, sends the missed-call text once, and keeps the recording', async () => {
    await setTestSetting(
      t.db,
      seeded.second,
      'comms.approved_templates',
      { missed_call_utility_v2: { approved: true, id: `HX${'a'.repeat(32)}` } },
      NOW,
    );
    const callSid = sid('CA');
    const first = await twilio('voice', voiceFields(callSid), { business: seeded.second });
    expect(first.headers.get('content-type')).toBe('text/xml');
    const body = await first.text();
    expect(body).toContain(seeded.second.contractorPhone);
    expect(body).toContain(seeded.second.businessPhone);
    const replay = await twilio('voice', voiceFields(callSid), { business: seeded.second });
    expect(await replay.text()).toBe(body);

    const [bridge] = await t.admin<{ id: string }>(`select id from bridge_calls where parent_call_sid = $1`, [
      callSid,
    ]);
    const before = providers.messaging.sent.filter((message) => message.to === seeded.second.customerPhone);
    const missed = await twilio(
      `bridge/${bridge!.id}/inbound-result`,
      { DialCallStatus: 'no-answer' },
      { business: seeded.second, search: '?leg=assignee' },
    );
    // Her handyman's miss: she hears that he has been told, and nothing the office would have to do.
    expect(await missed.text()).toMatch(
      /<Say[^>]*>Sorry, \S+ couldn&apos;t take your call just now\. They&apos;ve been told you rang and will ring you back\./,
    );
    const after = providers.messaging.sent.filter((message) => message.to === seeded.second.customerPhone);
    // The seeded customer wrote on WhatsApp within the day: the words go as free text, not the template.
    expect(after.slice(before.length)).toEqual([
      expect.objectContaining({
        channel: 'whatsapp',
        to: seeded.second.customerPhone,
        body: expect.stringMatching(
          /^Sorry, \S+ couldn't take your call just now\. They've been told you rang and will ring you back\.$/,
        ),
      }),
    ]);
    await twilio(
      `bridge/${bridge!.id}/inbound-result`,
      { DialCallStatus: 'no-answer' },
      { business: seeded.second, search: '?leg=assignee' },
    );
    expect(
      providers.messaging.sent.filter((message) => message.to === seeded.second.customerPhone),
    ).toHaveLength(after.length);

    const recordingSid = sid('RE');
    expect(
      (
        await twilio(
          'recording-status',
          { CallSid: callSid, RecordingSid: recordingSid, RecordingStatus: 'completed' },
          { business: seeded.second },
        )
      ).status,
    ).toBe(204);
    expect(await t.admin(`select recording from bridge_calls where id = $1`, [bridge!.id])).toEqual([
      { recording: 'recorded' },
    ]);

    const foreign = await twilio(`bridge/${bridge!.id}/whisper`, {}, { business: seeded.first });
    expect(await foreign.text()).toBe('<?xml version="1.0" encoding="UTF-8"?><Response/>');
  });

  it('screens the assignee, and only his press of 1 connects the call', async () => {
    const callSid = sid('CA');
    await twilio('voice', voiceFields(callSid), { business: seeded.second });
    const [bridge] = await t.admin<{ id: string }>(`select id from bridge_calls where parent_call_sid = $1`, [
      callSid,
    ]);
    const screen = await (
      await twilio(`bridge/${bridge!.id}/whisper`, {}, { business: seeded.second })
    ).text();
    expect(screen).toContain(`/bridge/${bridge!.id}/accept`);
    const wrong = await twilio(`bridge/${bridge!.id}/accept`, { Digits: '2' }, { business: seeded.second });
    expect(await wrong.text()).toContain('<Hangup/>');
    const accepted = await twilio(
      `bridge/${bridge!.id}/accept`,
      { Digits: '1' },
      { business: seeded.second },
    );
    expect(await accepted.text()).not.toContain('<Hangup/>');
    await twilio(
      `bridge/${bridge!.id}/inbound-result`,
      { DialCallStatus: 'completed', DialCallDuration: '30' },
      { business: seeded.second, search: '?leg=assignee' },
    );
    expect(await t.admin(`select status from bridge_calls where id = $1`, [bridge!.id])).toEqual([
      { status: 'completed' },
    ]);
  });

  it('screens a handyman on an inbound call, and joins the office to its caller on answer with nothing said', async () => {
    const office = '+441632960877';
    const bridgeOf = async (callSid: string) =>
      (
        await t.admin<{ id: string; status: string }>(
          `select id, status from bridge_calls where parent_call_sid = $1`,
          [callSid],
        )
      )[0]!;
    try {
      // A known customer with a job, rung through to her handyman: his screen and the key, since his
      // mobile has a voicemail.
      const known = sid('CA');
      const assignee = await (await twilio('voice', voiceFields(known), { business: seeded.second })).text();
      const knownBridge = await bridgeOf(known);
      expect(assignee).toContain(seeded.second.contractorPhone);
      expect(assignee).toContain(`/bridge/${knownBridge.id}/whisper`);
      expect(assignee).not.toContain('/direct');
      expect(
        await (await twilio(`bridge/${knownBridge.id}/whisper`, {}, { business: seeded.second })).text(),
      ).toContain('<Gather');
      await twilio(
        `bridge/${knownBridge.id}/inbound-result`,
        { DialCallStatus: 'no-answer', CallStatus: 'completed' },
        { business: seeded.second, search: '?leg=assignee' },
      );

      // A caller put through to the office: joined on answer, with no whisper, no key and no notice.
      await setTestSetting(t.db, seeded.second, 'call.ben_e164', office, NOW);
      const fresh = sid('CA');
      const dial = await (
        await twilio(
          'voice',
          { CallSid: fresh, From: '+447700900871', To: seeded.second.businessPhone },
          { business: seeded.second },
        )
      ).text();
      const bridge = await bridgeOf(fresh);
      expect(dial).toContain(`>${office}</Number>`);
      expect(dial).toContain(`/bridge/${bridge.id}/direct`);
      expect(dial).not.toContain('/whisper');
      // Another business's signature does not reach it.
      const foreign = await twilio(`bridge/${bridge.id}/direct`, {}, { business: seeded.first });
      expect(await foreign.text()).toContain('<Hangup/>');
      expect((await bridgeOf(fresh)).status).toBe('ringing_business');
      const answered = await twilio(`bridge/${bridge.id}/direct`, {}, { business: seeded.second });
      expect(answered.headers.get('content-type')).toBe('text/xml');
      const joined = await answered.text();
      expect(joined).not.toContain('<Gather');
      expect(joined).not.toContain('<Hangup');
      expect(joined).not.toContain('<Say');
      // The caller heard nothing before the ringing either.
      expect(dial).not.toContain('<Say');
      expect((await bridgeOf(fresh)).status).toBe('connected');
      await twilio(
        `bridge/${bridge.id}/inbound-result`,
        { DialCallStatus: 'completed', DialCallDuration: '30' },
        { business: seeded.second, search: '?leg=business' },
      );
      expect((await bridgeOf(fresh)).status).toBe('completed');
    } finally {
      // Not a number: the reader ignores it, so the business has no office leg again.
      await setTestSetting(t.db, seeded.second, 'call.ben_e164', '', NOW);
    }
  });
});

// The ask: a call answered by Ben's voicemail is spotted and treated as missed.
describe('the office handset’s voicemail, through the app', () => {
  it('hangs up the greeting with the call provider, and keeps only the message the caller left', async () => {
    const original = routes;
    const voice = createFakeVoiceProvider();
    const app = createApp({
      auth: { db: t.db, provider: null, clerkWebhookSigningSecret: null },
      calls: { voice, publicBaseUrl: BASE },
      channels: {
        publicBaseUrl: BASE,
        secretsFor: (businessId) => secrets.get(businessId) ?? null,
        providersFor: () => providers,
        now: () => NOW,
      },
    });
    routes = async (request) => app.request(request);
    const business = seeded.second;
    const parent = sid('CA');
    const greeting = sid('CA');
    const bridgeRow = async () =>
      (
        await t.admin<{ id: string; status: string; recording_document_id: string | null }>(
          `select id, status, recording_document_id from bridge_calls where parent_call_sid = $1`,
          [parent],
        )
      )[0]!;
    const recording = async (source: string) =>
      (
        await twilio(
          'recording-status',
          { CallSid: parent, RecordingSid: sid('RE'), RecordingStatus: 'completed', RecordingSource: source },
          { business },
        )
      ).status;
    try {
      await setTestSetting(t.db, business, 'call.ben_e164', '+441632960877', NOW);
      await twilio(
        'voice',
        { CallSid: parent, From: '+447700900872', To: business.businessPhone },
        { business },
      );
      const { id } = await bridgeRow();
      await twilio(`bridge/${id}/direct`, {}, { business });
      const read = await twilio(
        `bridge/${id}/amd`,
        { CallSid: greeting, AnsweredBy: 'machine_start' },
        { business },
      );
      expect(read.status).toBeLessThan(300);
      expect(voice.ended).toEqual([greeting]);
      expect((await bridgeRow()).status).toBe('missed');
      const after = await twilio(
        `bridge/${id}/inbound-result`,
        { DialCallStatus: 'completed', DialCallDuration: '4', CallStatus: 'in-progress' },
        { business, search: '?leg=business' },
      );
      expect(await after.text()).toContain('<Record ');
      expect(await recording('DialVerb')).toBe(204);
      expect((await bridgeRow()).recording_document_id).toBeNull();
      expect(await recording('RecordVerb')).toBe(204);
      expect((await bridgeRow()).recording_document_id).not.toBeNull();
    } finally {
      routes = original;
      await setTestSetting(t.db, business, 'call.ben_e164', '', NOW);
    }
  });
});

describe('staging inbound allowlists', () => {
  it('refuses unlisted messages, calls, status callbacks, forms and email without storing identities', async () => {
    const original = routes;
    const phone = '+447700900998';
    const address = 'unlisted@example.invalid';
    routes = createChannelRoutes({
      db: t.db,
      publicBaseUrl: BASE,
      secretsFor: (businessId) => secrets.get(businessId) ?? null,
      providersFor: () => providers,
      now: () => NOW,
      stagingAllowlist: { phones: ['+447700900997'], emails: ['tester@example.invalid'] },
    });
    const counts = () =>
      t.admin(
        'select (select count(*) from parties) as parties, (select count(*) from party_identifiers) as identifiers, (select count(*) from turns) as turns, (select count(*) from calls) as calls, (select count(*) from events) as events',
      );
    try {
      const before = await counts();
      for (const from of [phone, `whatsapp:${phone}`]) {
        expect((await twilio('messages', { ...whatsappFields(phone), From: from })).status).toBe(403);
      }
      const call = { CallSid: sid('CA'), From: phone, To: seeded.first.businessPhone };
      expect(await (await twilio('voice', call)).text()).toContain('<Hangup');
      expect((await twilio('voice-status', { ...call, CallStatus: 'completed' })).status).toBe(403);
      expect(
        (
          await twilio('voice-status', {
            ...call,
            From: seeded.first.businessPhone,
            To: phone,
            Direction: 'outbound-api',
            CallStatus: 'completed',
          })
        ).status,
      ).toBe(403);
      for (const contact of [{ phone }, { email: address }, { phone: '+447700900997', email: address }]) {
        const response = await routes(
          new Request(`${BASE}/v1/forms/${seeded.first.businessId}/enquiry`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              submissionId: randomUUID(),
              name: 'Invented tester',
              message: 'Fix a tap',
              ...contact,
            }),
          }),
        );
        expect(response.status).toBe(403);
      }
      const email = async (to: string, from: string, headers: Record<string, string> = {}) => {
        const id = randomUUID();
        providers.email.inbox.set(id, {
          id,
          from,
          to: [to],
          subject: 'Test',
          text: 'Fix a tap',
          html: null,
          headers,
          messageId: null,
          attachments: [],
        });
        const body = JSON.stringify({ type: 'email.received', data: { email_id: id } });
        const timestamp = Math.floor(NOW.getTime() / 1000);
        return (
          await routes(
            new Request(`${BASE}/webhooks/resend/${seeded.first.businessId}/inbound-email`, {
              method: 'POST',
              body,
              headers: {
                'svix-id': id,
                'svix-timestamp': String(timestamp),
                'svix-signature': signSvix(RESEND_SECRET, id, timestamp, body),
              },
            }),
          )
        ).status;
      };
      expect(await email(seeded.first.businessEmail, address)).toBe(403);
      expect(
        await email(seeded.first.businessEmail, 'tester@example.invalid', { From: `Stranger <${address}>` }),
      ).toBe(403);
      // Mail for the other environment's mailbox, on the receiving domain they share, comes from its
      // customers: answered 200 so the provider stops sending it, and kept nowhere.
      expect(await email(seeded.second.businessEmail, address)).toBe(200);
      expect(await counts()).toEqual(before);
      const accepted = await twilio('messages', whatsappFields('+447700900997'));
      expect(accepted.status).toBe(200);
      expect(await turnsFrom('+447700900997')).toHaveLength(1);
    } finally {
      routes = original;
    }
  });

  // Source: the staging demo loop's acceptance 3 (HAO-1940 plan, milestone 4).
  it("admits the demo loop's own pair at the form and still sends it nothing; a stranger is refused", async () => {
    const original = routes;
    const allow = { phones: ['+447700900997'], emails: ['tester@example.invalid'] };
    routes = createChannelRoutes({
      db: t.db,
      publicBaseUrl: BASE,
      secretsFor: (businessId) => secrets.get(businessId) ?? null,
      providersFor: () => providers,
      now: () => NOW,
      stagingAllowlist: allow,
    });
    const form = async (contact: { phone?: string; email?: string }) =>
      (
        await routes(
          new Request(`${BASE}/v1/forms/${seeded.first.businessId}/enquiry`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              submissionId: randomUUID(),
              name: 'Demo loop 31 Dec 2026',
              message: 'A dripping kitchen tap needs fixing',
              ...contact,
            }),
          }),
        )
      ).status;
    try {
      expect(await form({ phone: '+447700900432', email: STAGING_DEMO_CUSTOMER.email })).toBe(403);
      expect(await form({ phone: STAGING_DEMO_CUSTOMER.phone, email: 'someone@example.invalid' })).toBe(403);
      expect(await form({ phone: STAGING_DEMO_CUSTOMER.phone })).toBe(403);
      expect(await form({ phone: STAGING_DEMO_CUSTOMER.phone, email: STAGING_DEMO_CUSTOMER.email })).toBe(
        201,
      );
      // Staging's providers send through this predicate, so the admitted pair is still sent nothing.
      expect(stagingPhoneAllowed(allow)(STAGING_DEMO_CUSTOMER.phone)).toBe(false);
      expect(stagingPhoneAllowed(allow)('+447700900997')).toBe(true);
    } finally {
      routes = original;
    }
  });
});
