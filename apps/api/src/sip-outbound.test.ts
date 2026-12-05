/**
 * A call Ben dials himself from the office softphone (the founder, 20 Nov 2026), driven as Twilio
 * drives it: the softphone's SIP domain posts the dial, then the customer's leg answers and ends
 * through the bridge's own routes. The call is the same kind as one placed from a card: rung from the
 * business's main number, recorded with the notice, kept on the customer's conversation, and the
 * cards asking Ben to ring them close when they answer, and only then.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureConversation, noteBridgeRecording, NOT_A_NUMBER_LINE, NOT_OFFICE_LINE } from '@handy-os/comms';
import {
  createFakeProviders,
  createFakeTranscriber,
  setTestSetting,
  signTwilio,
  type FakeProviders,
} from '@handy-os/comms/testing';
import { BEN_MISSED_YOU_TEMPLATE, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { raiseException } from '@handy-os/desk';
import { addIdentifier, createParty } from '@handy-os/identity';
import { bookCallback, nextCallbackSlots, raiseCallTask } from '@handy-os/scheduling';
import { createChannelRoutes, type ChannelSecrets } from './webhooks';

const BASE = 'https://api.handy.example.invalid';
const NOW = new Date('2026-10-06T12:00:00Z');
/** The app's clock, which a test moves to let a call last. */
let clock = NOW;
const talkFor = (seconds: number) => {
  clock = new Date(clock.getTime() + seconds * 1000);
};
const SIP_DOMAIN = 'handy-test.sip.twilio.com';
const OFFICE = `sip:office@${SIP_DOMAIN}`;
const TEST = systemActor('test');
const MISSED_YOU_SID = `HX${'b'.repeat(32)}`;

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
    [seeded.first.businessId, { twilioAuthToken: 'first-twilio-token' }],
    [seeded.second.businessId, { twilioAuthToken: 'second-twilio-token' }],
  ]);
  routes = createChannelRoutes({
    db: t.db,
    publicBaseUrl: BASE,
    secretsFor: (businessId) => secrets.get(businessId) ?? null,
    providersFor: () => providers,
    now: () => clock,
    onError: (error) => errors.push(error),
  });
  await setTestSetting(t.db, seeded.first, 'call.office_sip', OFFICE, NOW);
  await setTestSetting(
    t.db,
    seeded.first,
    'comms.approved_templates',
    { [BEN_MISSED_YOU_TEMPLATE]: { approved: true, id: MISSED_YOU_SID } },
    NOW,
  );
});
afterAll(async () => {
  expect(errors).toEqual([]);
  await t.close();
});

let serial = 300;
const mobile = () => `+447700900${serial++}`;
const sid = (prefix = 'CA') => `${prefix}${randomUUID().replaceAll('-', '')}`;

/** POST a form body to a Twilio route, signed the way Twilio signs it. */
function twilio(
  route: string,
  fields: Record<string, string>,
  post: { business?: SeededBusiness; token?: string | null } = {},
) {
  const business = post.business ?? seeded.first;
  const path = `/webhooks/twilio/${business.businessId}/${route}`;
  const body = new URLSearchParams(fields).toString();
  const token = post.token === undefined ? secrets.get(business.businessId)?.twilioAuthToken : post.token;
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
  if (token !== null && token !== undefined)
    headers['x-twilio-signature'] = signTwilio(token, `${BASE}${path}`, body);
  return routes(new Request(`http://internal:8080${path}`, { method: 'POST', headers, body }));
}

/** The softphone dials: what Twilio's SIP domain posts, and the TwiML it is answered with. */
async function dial(dialled: string, over: { callSid?: string; from?: string } = {}) {
  const callSid = over.callSid ?? sid();
  const response = await twilio('sip-outbound', {
    CallSid: callSid,
    From: over.from ?? OFFICE,
    To: `sip:${dialled}@${SIP_DOMAIN}`,
  });
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('text/xml');
  return { callSid, twiml: await response.text() };
}

type BridgeRow = {
  id: string;
  status: string;
  run_id: string;
  recording: string | null;
  customer_party_id: string | null;
  conversation_id: string | null;
  job_id: string | null;
  call_id: string | null;
  turn_id: string | null;
};
const bridgesOf = (callSid: string) =>
  t.admin<BridgeRow>(
    `select id, status, run_id, recording, customer_party_id, conversation_id, job_id, call_id, turn_id
     from bridge_calls where parent_call_sid = $1`,
    [callSid],
  );
const bridgeOf = async (callSid: string) => (await bridgesOf(callSid))[0]!;

/** The customer's leg, as Twilio reports it on the bridge's own routes. */
const answered = (bridgeId: string) =>
  twilio(`bridge/${bridgeId}/customer`, { CallStatus: 'in-progress', CallSid: sid() });
const dialEnded = (bridgeId: string, fields: Record<string, string>) =>
  twilio(`bridge/${bridgeId}/dialled`, fields);

type Card = 'call_task' | 'call_back_now' | 'callback_booked';

/** A customer with a conversation and one of the cards that asks Ben to ring them. */
async function customer(card?: Card) {
  const phone = mobile();
  return withBusiness(t.db, seeded.first, async (scope) => {
    const partyId = await createParty(scope, {
      displayName: 'Robin Example',
      createdFrom: 'staff',
      by: TEST,
    });
    await addIdentifier(scope, {
      partyId,
      address: { kind: 'phone_e164', value: phone },
      source: 'staff',
      by: TEST,
    });
    const { conversationId } = await ensureConversation(scope, partyId, TEST);
    if (card === 'call_task')
      await raiseCallTask(scope, {
        conversationId,
        jobId: null,
        mediaCount: 0,
        by: TEST,
        at: NOW,
        mustRing: true,
      });
    if (card === 'call_back_now')
      await raiseException(scope, {
        kind: 'held',
        reason: 'call_back_now',
        context: {},
        key: `call_back_now:${randomUUID()}`,
        jobId: null,
        conversationId,
        urgency: 95,
        by: TEST,
        at: NOW,
      });
    if (card === 'callback_booked') {
      const [slot] = await nextCallbackSlots(scope, NOW);
      const booked = await bookCallback(scope, conversationId, slot!, NOW, null);
      expect(booked.ok).toBe(true);
    }
    return { phone, partyId, conversationId };
  });
}

const cardsOf = (conversationId: string) =>
  t.admin<{ id: string; reason: string; resolution: string | null; resolved_by: string | null }>(
    `select id, reason, resolution, resolved_by from exceptions where conversation_id = $1 order by raised_at, id`,
    [conversationId],
  );
const resolutionsOf = (exceptionId: string) =>
  t.admin(`select id from events where subject_id = $1 and type = 'exception.resolved'`, [exceptionId]);
const counts = () =>
  t.admin(
    `select (select count(*) from parties) as parties, (select count(*) from party_identifiers) as identifiers,
            (select count(*) from bridge_calls) as bridges, (select count(*) from calls) as calls,
            (select count(*) from events) as events`,
  );
const textsTo = (phone: string) => providers.messaging.sent.filter((message) => message.to === phone);

describe('the softphone’s dial webhook', () => {
  it('refuses an unsigned or mis-signed dial, and everything when the business has no token', async () => {
    const lead = await customer();
    const fields = { CallSid: sid(), From: OFFICE, To: `sip:${lead.phone}@${SIP_DOMAIN}` };
    const before = await counts();
    expect((await twilio('sip-outbound', fields, { token: null })).status).toBe(403);
    expect((await twilio('sip-outbound', fields, { token: 'second-twilio-token' })).status).toBe(403);
    secrets.set(seeded.first.businessId, {});
    try {
      expect((await twilio('sip-outbound', fields)).status).toBe(503);
    } finally {
      secrets.set(seeded.first.businessId, { twilioAuthToken: 'first-twilio-token' });
    }
    expect(await counts()).toEqual(before);
  });

  it('serves only the office’s own softphone: another address, or a business with none set, is told so and hung up', async () => {
    const lead = await customer('call_task');
    const before = await counts();
    for (const from of [`sip:someone@${SIP_DOMAIN}`, 'sip:office@another.sip.twilio.com', lead.phone, '']) {
      const { twiml } = await dial(lead.phone, { from });
      expect(twiml).toContain(NOT_OFFICE_LINE);
      expect(twiml).toContain('<Hangup/>');
      expect(twiml).not.toContain('<Dial');
    }
    const other = await twilio(
      'sip-outbound',
      { CallSid: sid(), From: OFFICE, To: `sip:${seeded.second.customerPhone}@${SIP_DOMAIN}` },
      { business: seeded.second },
    );
    expect(await other.text()).toContain(NOT_OFFICE_LINE);
    expect(await counts()).toEqual(before);
  });

  it('says so and hangs up when what was dialled is not a number, keeping nothing', async () => {
    const before = await counts();
    for (const dialled of ['999', 'office', '0770090', '+']) {
      const { twiml } = await dial(dialled);
      expect(twiml).toContain(NOT_A_NUMBER_LINE);
      expect(twiml).toContain('<Hangup/>');
      expect(twiml).not.toContain('<Dial');
    }
    expect(await counts()).toEqual(before);
  });

  it('never rings one of the business’s own numbers', async () => {
    const before = await counts();
    const { twiml } = await dial(seeded.first.businessPhone);
    expect(twiml).toContain('<Hangup/>');
    expect(twiml).not.toContain('<Dial');
    expect(await counts()).toEqual(before);
  });
});

describe('a call Ben dials himself to a customer', () => {
  it.each(['call_task', 'call_back_now', 'callback_booked'] as const)(
    'rings them from the main number, recorded with nothing said, and closes their open %s card once they have spoken',
    async (card) => {
      const lead = await customer(card);
      // However he typed it: the softphone sends the digits, and the one parser reads them.
      const { callSid, twiml } = await dial(`0${lead.phone.slice(3)}`);
      const bridge = await bridgeOf(callSid);
      const root = `${BASE}/webhooks/twilio/${seeded.first.businessId}`;
      expect(twiml).toContain(`callerId="${seeded.first.businessPhone}"`);
      expect(twiml).toContain(`>${lead.phone}</Number>`);
      expect(twiml).toContain('record="record-from-answer-dual"');
      expect(twiml).toContain(`recordingStatusCallback="${root}/recording-status"`);
      // No recording notice (the founder, 23 Nov 2026): Ben hears ringing at once, and the customer's
      // leg fetches nothing as they answer.
      expect(twiml).not.toContain('<Say');
      expect(twiml).toContain(`<Number statusCallback="${root}/bridge/${bridge.id}/customer"`);
      expect(twiml).toContain(`action="${root}/bridge/${bridge.id}/dialled"`);
      expect(await (await twilio(`bridge/${bridge.id}/notice`, {})).text()).not.toContain('<Say');

      expect(bridge).toMatchObject({
        status: 'connecting',
        run_id: `ben:dialled:${callSid}`,
        recording: 'pending',
        customer_party_id: lead.partyId,
        conversation_id: lead.conversationId,
      });
      // The call is on the customer from the start, through the one event path.
      expect(
        await t.admin(
          `select c.direction, c.party_id, c.conversation_id, e.party_id as event_party, e.payload
           from calls c join events e on e.subject_id = c.id and e.type = 'call.recorded'
           where c.provider_call_id = $1`,
          [callSid],
        ),
      ).toEqual([
        {
          direction: 'outbound',
          party_id: lead.partyId,
          conversation_id: lead.conversationId,
          event_party: lead.partyId,
          payload: { direction: 'outbound', status: 'ringing' },
        },
      ]);

      // Ringing closes nothing, and nor does their picking up: only a call that lasted does.
      const [open] = await cardsOf(lead.conversationId);
      expect(open).toMatchObject({ reason: card, resolution: null });

      expect((await answered(bridge.id)).status).toBe(204);
      expect(await cardsOf(lead.conversationId)).toEqual([expect.objectContaining({ resolution: null })]);
      // Twilio repeats the answer, and the dial itself: one call stands.
      await answered(bridge.id);
      expect((await dial(lead.phone, { callSid })).twiml).toBe(twiml);
      expect(await bridgesOf(callSid)).toHaveLength(1);

      // The call ends after three minutes: the card it answers closes, once, on the bridge's own
      // after-call path. Intent: waiting for the words raises no card (the approved call-card plan,
      // 5 Dec 2026).
      talkFor(185);
      const ended = await dialEnded(bridge.id, { DialCallStatus: 'completed', DialCallDuration: '185' });
      expect(await ended.text()).toContain('<Hangup/>');
      await dialEnded(bridge.id, { DialCallStatus: 'completed', DialCallDuration: '185' });
      expect((await cardsOf(lead.conversationId)).find((row) => row.id === open!.id)).toEqual({
        id: open!.id,
        reason: card,
        resolution: 'cleared',
        resolved_by: 'system:call_bridge',
      });
      expect(await resolutionsOf(open!.id)).toHaveLength(1);
      const finished = await bridgeOf(callSid);
      expect(finished).toMatchObject({ status: 'completed' });
      expect(finished.turn_id).not.toBeNull();
      expect(
        await t.admin(`select conversation_id, channel, direction from turns where id = $1`, [
          finished.turn_id,
        ]),
      ).toEqual([{ conversation_id: lead.conversationId, channel: 'call', direction: 'inbound' }]);
      expect(
        await t.admin(`select type from events where subject_id = $1 and type = 'turn.call_completed'`, [
          finished.turn_id,
        ]),
      ).toHaveLength(1);
      expect((await cardsOf(lead.conversationId)).filter((row) => row.resolution === null)).toEqual([]);
      expect(textsTo(lead.phone)).toEqual([]);

      // The recording arrives on the softphone's call, and its words land on the call's turn.
      expect(
        (
          await twilio('recording-status', {
            CallSid: callSid,
            RecordingSid: sid('RE'),
            RecordingStatus: 'completed',
          })
        ).status,
      ).toBe(204);
      const transcriber = createFakeTranscriber('[Ben]: Send us a photo of the tap.\n[Customer]: Will do.');
      await noteBridgeRecording(t.db, seeded.first, callSid, {
        publicBaseUrl: BASE,
        now: () => clock,
        providers,
        transcriber,
      });
      expect(transcriber.calls).toEqual([expect.objectContaining({ speakers: ['Ben', 'Customer'] })]);
      expect(await t.admin(`select body from turns where id = $1`, [finished.turn_id])).toEqual([
        { body: '[Ben]: Send us a photo of the tap.\n[Customer]: Will do.' },
      ]);
      expect((await bridgeOf(callSid)).recording).toBe('transcribed');
      expect((await cardsOf(lead.conversationId)).filter((row) => row.resolution === null)).toEqual([]);
    },
  );

  it.each(['call_task', 'call_back_now', 'callback_booked'] as const)(
    'leaves their %s card open when they do not answer, and sends the one missed-you message',
    async (card) => {
      const lead = await customer(card);
      const { callSid } = await dial(lead.phone);
      const bridge = await bridgeOf(callSid);
      const unanswered = await dialEnded(bridge.id, { DialCallStatus: 'no-answer' });
      // As on a call from a card: Ben is asked for a note.
      expect(await unanswered.text()).toContain('<Record ');
      await dialEnded(bridge.id, { DialCallStatus: 'no-answer' });
      expect((await bridgeOf(callSid)).status).toBe('customer_missed');
      expect(await cardsOf(lead.conversationId)).toEqual([
        expect.objectContaining({ reason: card, resolution: null }),
      ]);
      expect(textsTo(lead.phone)).toEqual([
        expect.objectContaining({ template: expect.objectContaining({ id: MISSED_YOU_SID }) }),
      ]);
      // He is not rung again for it, and nothing waits to tell the customer he missed them.
      expect(
        await t.admin(
          `select id from queue.jobs where type = 'call.ben_missed' and payload->>'bridgeId' = $1`,
          [bridge.id],
        ),
      ).toEqual([]);
    },
  );

  it('asks a customer who does not answer to reply or send photos, never to name a time for a call (the desk books none, 5 Dec 2026)', async () => {
    const unanswered = async () => {
      const lead = await customer();
      const { callSid } = await dial(lead.phone);
      const bridge = await bridgeOf(callSid);
      await dialEnded(bridge.id, { DialCallStatus: 'no-answer' });
      await dialEnded(bridge.id, { DialCallStatus: 'no-answer' });
      expect((await bridgeOf(callSid)).status).toBe('customer_missed');
      return lead;
    };
    const told = await unanswered();
    expect(textsTo(told.phone)).toEqual([
      expect.objectContaining({
        channel: 'whatsapp',
        template: expect.objectContaining({ id: MISSED_YOU_SID }),
        body: "Hi Robin, it's Ben from Handy Services. I tried to give you a ring just now about your job. Reply here with what needs doing, or send me a few photos or a quick video of the job and I'll get it priced up.",
      }),
    ]);

    // The earlier approval asked them to name a time: with only it configured nothing goes, and Ben is told.
    await setTestSetting(t.db, seeded.first, 'comms.approved_templates', {
      ben_missed_you_v2: { approved: true, id: `HX${'d'.repeat(32)}` },
    });
    try {
      const untold = await unanswered();
      expect(textsTo(untold.phone)).toEqual([]);
      expect(await cardsOf(untold.conversationId)).toEqual([
        expect.objectContaining({ reason: 'call_template_unconfigured', resolution: null }),
      ]);
    } finally {
      await setTestSetting(t.db, seeded.first, 'comms.approved_templates', {
        [BEN_MISSED_YOU_TEMPLATE]: { approved: true, id: MISSED_YOU_SID },
      });
    }
  });

  it('closes every call card on their conversation at once, and no other customer’s', async () => {
    const lead = await customer('call_task');
    const bystander = await customer('call_task');
    await withBusiness(t.db, seeded.first, async (scope) => {
      const [slot] = await nextCallbackSlots(scope, NOW);
      await bookCallback(scope, lead.conversationId, slot!, NOW, null);
      await raiseException(scope, {
        kind: 'held',
        reason: 'call_template_unconfigured',
        context: {},
        key: `call_template:${randomUUID()}`,
        jobId: null,
        conversationId: lead.conversationId,
        by: TEST,
        at: NOW,
      });
    });
    const { callSid } = await dial(lead.phone);
    const bridge = await bridgeOf(callSid);
    await answered(bridge.id);
    talkFor(60);
    await dialEnded(bridge.id, { DialCallStatus: 'completed', DialCallDuration: '60' });
    const cards = (await cardsOf(lead.conversationId)).filter((row) => row.reason !== 'call_to_reconcile');
    expect(cards.map((row) => [row.reason, row.resolution]).sort()).toEqual([
      ['call_task', 'cleared'],
      ['call_template_unconfigured', null],
      ['callback_booked', 'cleared'],
    ]);
    expect(await cardsOf(bystander.conversationId)).toEqual([
      expect.objectContaining({ reason: 'call_task', resolution: null }),
    ]);
  });

  it('puts the call on the job their conversation is about', async () => {
    const { callSid } = await dial(seeded.first.customerPhone);
    expect(await bridgeOf(callSid)).toMatchObject({
      customer_party_id: seeded.first.parties.customer,
      conversation_id: seeded.first.conversationId,
      job_id: seeded.first.jobId,
    });
    expect(
      await t.admin(
        `select e.job_id from calls c join events e on e.subject_id = c.id and e.type = 'call.recorded'
         where c.provider_call_id = $1`,
        [callSid],
      ),
    ).toEqual([{ job_id: seeded.first.jobId }]);
  });
});

describe('a number nobody on record holds', () => {
  it('is connected and recorded on a party of its own, closes nothing, and is never texted', async () => {
    const bystander = await customer('call_task');
    const phone = mobile();
    const { callSid, twiml } = await dial(phone);
    expect(twiml).toContain(`>${phone}</Number>`);
    expect(twiml).toContain('record="record-from-answer-dual"');
    const bridge = await bridgeOf(callSid);
    expect(bridge).toMatchObject({ status: 'connecting', run_id: `ben:dialled:new:${callSid}` });
    expect(bridge.customer_party_id).not.toBeNull();
    expect(bridge.conversation_id).not.toBeNull();
    // Ben typed the number: it is theirs on record, proven on no channel.
    expect(
      await t.admin(`select party_id, source, proven_on from party_identifiers where value = $1`, [phone]),
    ).toEqual([{ party_id: bridge.customer_party_id, source: 'call', proven_on: null }]);

    await answered(bridge.id);
    await dialEnded(bridge.id, { DialCallStatus: 'completed', DialCallDuration: '40' });
    const finished = await bridgeOf(callSid);
    expect(finished.status).toBe('completed');
    expect(await t.admin(`select conversation_id from turns where id = $1`, [finished.turn_id])).toEqual([
      { conversation_id: bridge.conversation_id },
    ]);
    expect(await cardsOf(bystander.conversationId)).toEqual([
      expect.objectContaining({ reason: 'call_task', resolution: null }),
    ]);

    const second = mobile();
    const missed = await dial(second);
    const unanswered = await dialEnded((await bridgeOf(missed.callSid)).id, { DialCallStatus: 'no-answer' });
    const said = await unanswered.text();
    expect(said).toContain('No answer.');
    expect(said).not.toContain('<Record ');
    expect(textsTo(second)).toEqual([]);
  });
});

describe('a colleague’s number', () => {
  it('is connected and logged as a call, with no recording and no conversation', async () => {
    const before = await t.admin(`select count(*) as n from conversations`);
    const { callSid, twiml } = await dial(seeded.first.contractorPhone);
    expect(twiml).toContain(`>${seeded.first.contractorPhone}</Number>`);
    expect(twiml).toContain(`callerId="${seeded.first.businessPhone}"`);
    expect(twiml).not.toContain('record=');
    expect(twiml).not.toContain('<Say');
    const bridge = await bridgeOf(callSid);
    expect(bridge).toMatchObject({
      recording: null,
      customer_party_id: null,
      conversation_id: null,
      job_id: null,
    });
    await answered(bridge.id);
    await dialEnded(bridge.id, { DialCallStatus: 'completed', DialCallDuration: '12' });
    expect(await bridgeOf(callSid)).toMatchObject({ status: 'completed', turn_id: null });
    expect(await t.admin(`select status from calls where provider_call_id = $1`, [callSid])).toEqual([
      { status: 'ringing' },
    ]);
    expect(await t.admin(`select count(*) as n from conversations`)).toEqual(before);
  });
});

describe('on staging', () => {
  it('rings nobody off the list and keeps nothing of the number', async () => {
    const original = routes;
    const listed = mobile();
    const unlisted = mobile();
    routes = createChannelRoutes({
      db: t.db,
      publicBaseUrl: BASE,
      secretsFor: (businessId) => secrets.get(businessId) ?? null,
      providersFor: () => providers,
      now: () => clock,
      stagingAllowlist: { phones: [listed], emails: [] },
      dialAllowed: (target) => target === listed || target === OFFICE,
    });
    try {
      const before = await counts();
      const refused = await dial(unlisted);
      expect(refused.twiml).toContain('<Hangup/>');
      expect(refused.twiml).not.toContain('<Dial');
      expect(await counts()).toEqual(before);
      expect((await dial(listed)).twiml).toContain(`>${listed}</Number>`);
    } finally {
      routes = original;
    }
  });
});
