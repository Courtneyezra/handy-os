/**
 * A customer rings the business number. The office answering is the acceptance (the founder,
 * 23 Nov 2026): nothing is said to the caller before the ringing or to the office as it answers, and
 * a push alert says who it is. A missed caller is texted first, and Ben has one card only if no text
 * can reach them or they stay silent (the approved "text first", 5 Dec 2026). A card closes only once
 * a call has lasted. A stop covers messages, not their call; outside call hours nobody is rung and
 * the caller is told when we ring back; a withheld caller's call has somewhere to land. A call back soon after the office rang them is the office's, whoever holds the job; and while
 * the office is on a call a second caller is told the line is busy and rings nobody.
 * Everyone is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { INBOUND_MISSED_LINE, listOpenExceptions, openEnquiryJob, raiseException } from '@handy-os/desk';
import {
  OFFICE_BUSY,
  beginInboundCall,
  checkMissedCall,
  beginOfficeDial,
  onBridgeAccepted,
  onBridgeWhisper,
  onCustomerDialEnded,
  OFFICE_MACHINE,
  noteBridgeRecording,
  onInboundDialEnded,
  onOfficeAnswered,
  onOfficeMachine,
  type BridgeDeps,
} from './call-bridge';
import { OFFICE_BUSY_LINE } from './call-twiml';
import { receiveMessage, recordCallRecording } from './inbound';
import { createFakeProviders, type FakeProviders } from './providers/fakes';
import { createFakeTranscriber, createFakeVoiceProvider } from './providers/voice-fakes';
import { setTestSetting } from './test-settings';

const BASE = 'https://api.handy.example.invalid';
const BEN = '+441632960811';
/** Tuesday 13 October 2026, 11:00 UK time: inside call hours. */
const OPEN = new Date('2026-10-13T10:00:00Z');
/** Saturday 17 October 2026, 02:30 UK time: outside them, until Monday. */
const SATURDAY_NIGHT = new Date('2026-10-17T01:30:00Z');
/** Tuesday 13 October 2026, 21:00 UK time: outside them, until the next morning. */
const TUESDAY_EVENING = new Date('2026-10-13T20:00:00Z');

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
let now = OPEN;
let serial = 600;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
  await setTestSetting(t.db, business, 'call.ben_e164', BEN);
}, 120_000);
afterAll(() => t.close());

const deps = (): BridgeDeps => ({ publicBaseUrl: BASE, now: () => now, providers });
const said = (twiml: string) =>
  [...twiml.matchAll(/<Say[^>]*>([^<]*)<\/Say>/g)]
    .map((match) => (match[1] ?? '').replaceAll('&apos;', "'").replaceAll('&amp;', '&'))
    .join(' ');
const mobile = () => `+447700900${serial++}`;
const sentTo = (phone: string) =>
  providers.messaging.sent.filter((m) => m.to === phone || m.to === `whatsapp:${phone}`);

async function ring(from: string) {
  const callSid = `CA${randomUUID().replaceAll('-', '')}`;
  const twiml = await beginInboundCall(t.db, business, { callSid, from, to: business.businessPhone }, deps());
  const [bridge] = await t.admin<{
    id: string;
    status: string;
    conversation_id: string | null;
    customer_party_id: string | null;
  }>(
    'select id, status, conversation_id, customer_party_id from bridge_calls where business_id = $1 and parent_call_sid = $2',
    [business.businessId, callSid],
  );
  return { callSid, twiml, bridge: bridge! };
}

const openCards = async (conversationId: string | null) =>
  (await withBusiness(t.db, business, listOpenExceptions)).filter(
    (item) => item.conversationId === conversationId,
  );
const status = async (id: string) =>
  (await t.admin<{ status: string }>('select status from bridge_calls where id = $1', [id]))[0]!.status;
const ended = (dialStatus: string, durationSeconds = 20) => ({
  dialStatus,
  dialCallSid: null,
  durationSeconds,
});
/** The kinds of push alert queued for a bridge (`call.alert`), in order. */
const alertsFor = async (bridgeId: string) =>
  (
    await t.admin<{ payload: { kind: string } }>(
      `select payload from queue.jobs where type = 'call.alert' and payload->>'bridgeId' = $1 order by created_at`,
      [bridgeId],
    )
  ).map((job) => job.payload.kind);
const pass = (seconds: number) => {
  now = new Date(now.getTime() + seconds * 1000);
};
/** The office takes the call and they talk for this long. */
async function talk(bridgeId: string, seconds: number) {
  await onOfficeAnswered(t.db, business, bridgeId, deps());
  pass(seconds);
  await onInboundDialEnded(t.db, business, bridgeId, 'business', ended('completed', seconds), deps());
}

describe('the office on an inbound call', () => {
  it('is rung at once with nothing said, and its answer is the acceptance: no whisper, no key', async () => {
    now = OPEN;
    const call = await ring(mobile());
    // The caller hears ringing straight away: no notice, and no words at all before the dial.
    expect(call.twiml).toMatch(/^<\?xml[^>]*\?><Response><Dial /);
    expect(said(call.twiml)).toBe('');
    expect(call.twiml).toContain(`>${BEN}</Number>`);
    expect(call.twiml).toContain(
      `<Number url="${BASE}/webhooks/twilio/${business.businessId}/bridge/${call.bridge.id}/direct"`,
    );
    expect(call.twiml).not.toContain('/whisper');
    // Still recorded.
    expect(call.twiml).toContain('record="record-from-answer-dual"');
    expect(await status(call.bridge.id)).toBe('ringing_business');
    // Who is calling is pushed to the office as its phone starts ringing, once.
    expect(await alertsFor(call.bridge.id)).toEqual(['office_ringing']);
    // The office answers: joined at once, hearing nothing.
    const answered = await onOfficeAnswered(t.db, business, call.bridge.id, deps());
    expect(answered).toBe('<?xml version="1.0" encoding="UTF-8"?><Response/>');
    expect(await status(call.bridge.id)).toBe('connected');
    // A repeated fetch changes nothing.
    expect(await onOfficeAnswered(t.db, business, call.bridge.id, deps())).toBe(answered);
    expect(await status(call.bridge.id)).toBe('connected');
    await onInboundDialEnded(t.db, business, call.bridge.id, 'business', ended('completed'), deps());
    expect(await status(call.bridge.id)).toBe('completed');
    // The call is over: its leg is hung up, not joined again.
    expect(await onOfficeAnswered(t.db, business, call.bridge.id, deps())).toContain('<Hangup/>');
    expect(await alertsFor(call.bridge.id)).toEqual(['office_ringing']);
  });

  it('joins a call that was still at the old screen when this was deployed, on its answer or its key', async () => {
    now = OPEN;
    const whispered = await ring(mobile());
    const screen = await onBridgeWhisper(t.db, business, whispered.bridge.id, deps());
    expect(screen).not.toContain('<Gather');
    expect(said(screen)).toBe('');
    expect(await status(whispered.bridge.id)).toBe('connected');
    await onInboundDialEnded(t.db, business, whispered.bridge.id, 'business', ended('completed'), deps());

    const pressed = await ring(mobile());
    expect(await onBridgeAccepted(t.db, business, pressed.bridge.id, '1', deps())).not.toContain('<Hangup');
    expect(await status(pressed.bridge.id)).toBe('connected');
    await onInboundDialEnded(t.db, business, pressed.bridge.id, 'business', ended('completed'), deps());
  });

  it('says a recording notice to both only when the business has set one', async () => {
    now = OPEN;
    const NOTICE = 'This call is recorded so it can be kept on the job.';
    await setTestSetting(t.db, business, 'call.recording_notice', NOTICE, now);
    try {
      const call = await ring(mobile());
      expect(said(call.twiml)).toBe(NOTICE);
      expect(said(await onOfficeAnswered(t.db, business, call.bridge.id, deps()))).toBe(NOTICE);
      await onInboundDialEnded(t.db, business, call.bridge.id, 'business', ended('completed'), deps());
    } finally {
      await setTestSetting(t.db, business, 'call.recording_notice', '', now);
    }
    const quiet = await ring(mobile());
    expect(said(quiet.twiml)).toBe('');
    await onInboundDialEnded(t.db, business, quiet.bridge.id, 'business', ended('no-answer'), deps());
  });

  it('treats no answer as a miss: one card, the voicemail prompt with no notice, nothing else', async () => {
    now = OPEN;
    const call = await ring(mobile());
    const missed = await onInboundDialEnded(
      t.db,
      business,
      call.bridge.id,
      'business',
      ended('no-answer'),
      deps(),
    );
    expect(await status(call.bridge.id)).toBe('missed');
    expect(said(missed)).toBe(
      'Sorry we missed you. Please leave a short message about the job after the tone.',
    );
    expect(missed).toContain('<Record ');
    // A new caller's one card is "Call back now.": no call task is raised by default (the founder’s decision of 18 Nov 2026).
    expect((await openCards(call.bridge.conversation_id)).map((c) => c.reason)).toEqual(['call_back_now']);
    // An answer that comes after the miss joins nobody.
    expect(await onOfficeAnswered(t.db, business, call.bridge.id, deps())).toContain('<Hangup/>');
    expect(await status(call.bridge.id)).toBe('missed');
  });

  it('closes "Call back now." only once a call has lasted: a pick-up of a few seconds leaves it', async () => {
    now = OPEN;
    const phone = mobile();
    const first = await ring(phone);
    await onInboundDialEnded(t.db, business, first.bridge.id, 'business', ended('no-answer'), deps());
    // A recording nobody has read yet has its own card, which is not this one.
    const cards = async () =>
      (await openCards(first.bridge.conversation_id))
        .map((c) => c.reason)
        .filter((reason) => reason === 'call_back_now');
    expect(await cards()).toEqual(['call_back_now']);

    // They ring again and the office picks up, but the call is gone in two seconds: not a conversation.
    pass(10 * 60);
    const brief = await ring(phone);
    expect(brief.bridge.conversation_id).toBe(first.bridge.conversation_id);
    await onOfficeAnswered(t.db, business, brief.bridge.id, deps());
    expect(await status(brief.bridge.id)).toBe('connected');
    // Picking up closes nothing.
    expect(await cards()).toEqual(['call_back_now']);
    pass(2);
    await onInboundDialEnded(t.db, business, brief.bridge.id, 'business', ended('completed', 2), deps());
    expect(await status(brief.bridge.id)).toBe('completed');
    expect(await cards()).toEqual(['call_back_now']);

    // Nineteen seconds is still short of the default twenty.
    pass(60);
    const short = await ring(phone);
    await talk(short.bridge.id, 19);
    expect(await cards()).toEqual(['call_back_now']);

    // A call that lasts is the call the card asked for.
    pass(60);
    const proper = await ring(phone);
    await talk(proper.bridge.id, 20);
    expect(await cards()).toEqual([]);
  });

  it('closes a call the router sent to Ben on the same rule: the office picking up is not yet the call', async () => {
    now = OPEN;
    const phone = mobile();
    const first = await ring(phone);
    await onInboundDialEnded(t.db, business, first.bridge.id, 'business', ended('no-answer'), deps());
    const key = `held:router_escalation:${randomUUID()}`;
    await withBusiness(t.db, business, (scope) =>
      raiseException(scope, {
        kind: 'held',
        key,
        reason: 'router_escalation',
        conversationId: first.bridge.conversation_id,
        jobId: null,
        context: {},
        by: 'system:test',
        at: now,
      }),
    );
    const cards = async () =>
      (await openCards(first.bridge.conversation_id))
        .map((c) => c.reason)
        .filter((reason) => reason === 'router_escalation');
    expect(await cards()).toEqual(['router_escalation']);

    pass(10 * 60);
    const brief = await ring(phone);
    await onOfficeAnswered(t.db, business, brief.bridge.id, deps());
    expect(await status(brief.bridge.id)).toBe('connected');
    expect(await cards()).toEqual(['router_escalation']);
    pass(5);
    await onInboundDialEnded(t.db, business, brief.bridge.id, 'business', ended('completed', 5), deps());
    expect(await cards()).toEqual(['router_escalation']);

    pass(60);
    const proper = await ring(phone);
    await talk(proper.bridge.id, 20);
    expect(await cards()).toEqual([]);
  });

  it('judges the talk by the shorter of its own clock and the provider’s report, against call.min_talk_seconds', async () => {
    now = OPEN;
    const phone = mobile();
    const first = await ring(phone);
    await onInboundDialEnded(t.db, business, first.bridge.id, 'business', ended('no-answer'), deps());
    // A recording nobody has read yet has its own card, which is not this one.
    const cards = async () =>
      (await openCards(first.bridge.conversation_id))
        .map((c) => c.reason)
        .filter((reason) => reason === 'call_back_now');

    // The provider says 45 seconds, but the two were joined for three: the leg's length is not the talk.
    pass(60);
    const padded = await ring(phone);
    await onOfficeAnswered(t.db, business, padded.bridge.id, deps());
    pass(3);
    await onInboundDialEnded(t.db, business, padded.bridge.id, 'business', ended('completed', 45), deps());
    expect(await cards()).toEqual(['call_back_now']);

    // Joined for a minute by our clock, three seconds by the provider's: still not a conversation.
    pass(60);
    const clipped = await ring(phone);
    await onOfficeAnswered(t.db, business, clipped.bridge.id, deps());
    pass(60);
    await onInboundDialEnded(t.db, business, clipped.bridge.id, 'business', ended('completed', 3), deps());
    expect(await cards()).toEqual(['call_back_now']);

    // The business may ask for less.
    await setTestSetting(t.db, business, 'call.min_talk_seconds', 5, now);
    try {
      pass(60);
      const quick = await ring(phone);
      await talk(quick.bridge.id, 6);
      expect(await cards()).toEqual([]);
    } finally {
      await setTestSetting(t.db, business, 'call.min_talk_seconds', 20, now);
    }
  });

  it('leaves a known caller with an open job one "Call back now." card', async () => {
    now = OPEN;
    const phone = mobile();
    const arrived = await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: `whatsapp:${phone}`,
        to: `whatsapp:${business.businessPhone}`,
        body: 'Hi, can you hang a mirror?',
        providerMessageId: randomUUID(),
      },
      { now: () => now },
    );
    if (arrived.outcome !== 'recorded') throw new Error(arrived.outcome);
    await withBusiness(t.db, business, (scope) =>
      openEnquiryJob(scope, { customerPartyId: arrived.partyId, by: systemActor('test') }),
    );
    const call = await ring(phone);
    // A caller with a job is taken by the office exactly as a new one is: no screen.
    expect(call.twiml).toContain(`/bridge/${call.bridge.id}/direct`);
    expect(said(call.twiml)).toBe('');
    await onInboundDialEnded(t.db, business, call.bridge.id, 'business', ended('no-answer'), deps());
    const callCards = async () =>
      (await openCards(call.bridge.conversation_id))
        .map((c) => c.reason)
        .filter((r) => r.startsWith('call_') && r !== 'call_thread');
    expect(await callCards()).toEqual([]);
    await checkMissedCall(t.db, business, call.bridge.id, deps());
    expect(await callCards()).toEqual(['call_back_now']);
    // Their WhatsApp window is open: Ben's own words go, once.
    expect(sentTo(phone).map((m) => m.body)).toContain(INBOUND_MISSED_LINE);
  });
});

/**
 * The fault (the ask: a call answered by Ben's voicemail is spotted and treated as missed): the
 * office presses no key, so its handset's voicemail answering read as the office taking the call, and
 * the caller was neither texted nor put on Ben's call-back list.
 */
describe('the office handset’s voicemail answering', () => {
  const MISSED = `HX${'a'.repeat(32)}`;
  const configure = (templates: object) =>
    setTestSetting(t.db, business, 'comms.approved_templates', templates, now);
  // A caller who has never written has a shut WhatsApp window: a miss reaches them as the template.
  beforeAll(() => configure({ missed_call_utility_v2: { approved: true, id: MISSED } }));
  afterAll(() => configure({}));
  const leg = () => `CA${randomUUID().replaceAll('-', '')}`;
  const reading = (
    bridgeId: string,
    answeredBy: string | null,
    callSid: string,
    voice?: ReturnType<typeof createFakeVoiceProvider>,
  ) =>
    onOfficeMachine(
      t.db,
      business,
      bridgeId,
      { answeredBy, callSid },
      { ...deps(), ...(voice ? { voice } : {}) },
    );
  const row = async (bridgeId: string) =>
    (
      await t.admin<{ status: string; error: string | null; turn_id: string | null }>(
        'select status, error, turn_id from bridge_calls where id = $1',
        [bridgeId],
      )
    )[0]!;

  it('is listened for on a handset’s leg, and not on a softphone’s', async () => {
    now = OPEN;
    const handset = await ring(mobile());
    expect(handset.twiml).toContain(
      `machineDetection="Enable" amdStatusCallback="${BASE}/webhooks/twilio/${business.businessId}/bridge/${handset.bridge.id}/amd"`,
    );
    await onInboundDialEnded(t.db, business, handset.bridge.id, 'business', ended('no-answer'), deps());

    const SIP = 'sip:office@handy-test.sip.twilio.com';
    await setTestSetting(t.db, business, 'call.office_sip', SIP, now);
    try {
      const softphone = await ring(mobile());
      expect(softphone.twiml).toContain(`>${SIP}</Sip>`);
      expect(softphone.twiml).not.toMatch(/machineDetection|amdStatusCallback/);
      await onInboundDialEnded(t.db, business, softphone.bridge.id, 'business', ended('no-answer'), deps());
    } finally {
      await setTestSetting(t.db, business, 'call.office_sip', '', now);
    }
  });

  it.each(['machine_start', 'fax'])(
    'makes the call a miss on a %s reading: the greeting is hung up and the caller gets what a miss gets',
    async (answeredBy) => {
      now = OPEN;
      const from = mobile();
      const call = await ring(from);
      await onOfficeAnswered(t.db, business, call.bridge.id, deps());
      const voice = createFakeVoiceProvider();
      const greeting = leg();
      await reading(call.bridge.id, answeredBy, greeting, voice);
      expect(await row(call.bridge.id)).toMatchObject({ status: 'missed', error: OFFICE_MACHINE });
      expect(voice.ended).toEqual([greeting]);
      expect(await openCards(call.bridge.conversation_id)).toEqual([]);
      // The text waits for the dial's end, which the hang-up brings.
      expect(sentTo(from)).toEqual([]);
      const after = await onInboundDialEnded(
        t.db,
        business,
        call.bridge.id,
        'business',
        { ...ended('completed', 4), callStatus: 'in-progress' },
        deps(),
      );
      expect(said(after)).toContain('Sorry we missed you.');
      expect(after).toContain('<Record ');
      expect(sentTo(from)).toMatchObject([{ template: { id: MISSED } }]);
      expect(await row(call.bridge.id)).toMatchObject({ status: 'missed' });
      await checkMissedCall(t.db, business, call.bridge.id, deps());
      expect((await openCards(call.bridge.conversation_id)).map((c) => c.reason)).toEqual(['call_back_now']);
    },
  );

  it.each(['human', 'unknown', null])('leaves the call joined on a %s reading', async (answeredBy) => {
    now = OPEN;
    const call = await ring(mobile());
    await onOfficeAnswered(t.db, business, call.bridge.id, deps());
    const voice = createFakeVoiceProvider();
    await reading(call.bridge.id, answeredBy, leg(), voice);
    expect(await status(call.bridge.id)).toBe('connected');
    expect(voice.ended).toEqual([]);
    await onInboundDialEnded(t.db, business, call.bridge.id, 'business', ended('completed'), deps());
    expect(await status(call.bridge.id)).toBe('completed');
  });

  it('joins nobody when the reading arrives before the greeting’s leg asks to be joined', async () => {
    now = OPEN;
    const call = await ring(mobile());
    await reading(call.bridge.id, 'machine_start', leg(), createFakeVoiceProvider());
    expect(await onOfficeAnswered(t.db, business, call.bridge.id, deps())).toContain('<Hangup/>');
    expect(await status(call.bridge.id)).toBe('missed');
  });

  it('texts the caller at once when the greeting cannot be hung up', async () => {
    now = OPEN;
    const refusedFrom = mobile();
    const refused = await ring(refusedFrom);
    await onOfficeAnswered(t.db, business, refused.bridge.id, deps());
    const voice = createFakeVoiceProvider();
    voice.failNext();
    await expect(reading(refused.bridge.id, 'machine_start', leg(), voice)).rejects.toThrow(
      'refused to end the call',
    );
    expect(sentTo(refusedFrom)).toHaveLength(1);
    await onInboundDialEnded(t.db, business, refused.bridge.id, 'business', ended('completed'), deps());
    expect(sentTo(refusedFrom)).toHaveLength(1);

    const unwiredFrom = mobile();
    const unwired = await ring(unwiredFrom);
    await onOfficeAnswered(t.db, business, unwired.bridge.id, deps());
    await reading(unwired.bridge.id, 'machine_start', leg());
    expect(await status(unwired.bridge.id)).toBe('missed');
    expect(sentTo(unwiredFrom)).toHaveLength(1);
  });

  it('reads the message the caller left, never the greeting', async () => {
    now = OPEN;
    const call = await ring(mobile());
    await onOfficeAnswered(t.db, business, call.bridge.id, deps());
    await reading(call.bridge.id, 'machine_start', leg(), createFakeVoiceProvider());
    await onInboundDialEnded(
      t.db,
      business,
      call.bridge.id,
      'business',
      { ...ended('completed', 4), callStatus: 'in-progress' },
      deps(),
    );
    const report = (source: string) =>
      recordCallRecording(t.db, business, {
        providerCallId: call.callSid,
        recordingId: `RE${randomUUID().replaceAll('-', '')}`,
        source,
      });
    const greeting = await report('DialVerb');
    expect(greeting.outcome).toBe('recording_set_aside');
    const transcriber = createFakeTranscriber('[Customer]: My kitchen tap is leaking.');
    await noteBridgeRecording(t.db, business, call.callSid, { ...deps(), transcriber });
    expect(transcriber.calls).toEqual([]);

    const left = await report('RecordVerb');
    if (left.outcome !== 'recording_attached') throw new Error(`the message was ${left.outcome}`);
    await noteBridgeRecording(t.db, business, call.callSid, { ...deps(), transcriber });
    expect(transcriber.calls.map((c) => c.recordingDocumentId)).toEqual([left.documentId]);
    const [turn] = await t.admin<{ body: string }>('select body from turns where id = $1', [
      (await row(call.bridge.id)).turn_id,
    ]);
    expect(turn?.body).toBe('[Customer]: My kitchen tap is leaking.');
    // The greeting is still on record against the caller, so retention and erasure reach it.
    const kept = await t.admin<{ id: string }>(
      `select id from documents where kind = 'call_recording' and party_id = $1`,
      [call.bridge.customer_party_id],
    );
    expect(kept).toHaveLength(2);
  });

  it('keeps an answered call’s recording when no voicemail was read', async () => {
    now = OPEN;
    const call = await ring(mobile());
    await talk(call.bridge.id, 60);
    expect(
      await recordCallRecording(t.db, business, {
        providerCallId: call.callSid,
        recordingId: `RE${randomUUID().replaceAll('-', '')}`,
        source: 'DialVerb',
      }),
    ).toMatchObject({ outcome: 'recording_attached' });
  });

  it('changes nothing for a call already over, or one ringing a handyman', async () => {
    now = OPEN;
    const over = await ring(mobile());
    await talk(over.bridge.id, 60);
    const voice = createFakeVoiceProvider();
    await reading(over.bridge.id, 'machine_start', leg(), voice);
    expect(await status(over.bridge.id)).toBe('completed');

    // The seeded customer's job is a handyman's, so their call rings him.
    pass(60 * 60);
    const his = await ring(business.customerPhone);
    expect(his.bridge.status).toBe('ringing_assignee');
    expect(his.twiml).not.toMatch(/machineDetection|amdStatusCallback/);
    await reading(his.bridge.id, 'machine_start', leg(), voice);
    expect(await status(his.bridge.id)).toBe('ringing_assignee');
    expect(voice.ended).toEqual([]);
    await onInboundDialEnded(t.db, business, his.bridge.id, 'assignee', ended('no-answer'), deps());
  });
});

describe('a caller who has said stop', () => {
  it('is still put through to Ben, and is sent no text when the call is missed', async () => {
    now = OPEN;
    const phone = mobile();
    for (const body of ['Hi, can you fix a tap?', 'STOP'])
      await receiveMessage(
        t.db,
        business,
        {
          channel: 'whatsapp',
          from: `whatsapp:${phone}`,
          to: `whatsapp:${business.businessPhone}`,
          body,
          providerMessageId: randomUUID(),
        },
        { now: () => now },
      );
    const before = sentTo(phone).length;
    const call = await ring(phone);
    expect(call.twiml).toContain(`>${BEN}</Number>`);
    expect(call.bridge.status).toBe('ringing_business');
    const missed = await onInboundDialEnded(
      t.db,
      business,
      call.bridge.id,
      'business',
      ended('no-answer'),
      deps(),
    );
    expect(said(missed)).not.toContain("We've just sent you a message.");
    expect(sentTo(phone)).toHaveLength(before);
  });
});

describe('outside call hours', () => {
  it.each([true, false])(
    'rings nobody, and asks Ben to ring a caller no message can reach, with call-first=%s',
    async (enabled) => {
      await setTestSetting(t.db, business, 'call.first_enabled', enabled, now);
      now = SATURDAY_NIGHT;
      const call = await ring(mobile());
      expect(call.bridge.status).toBe('missed');
      expect(call.twiml).not.toContain('<Dial');
      expect(said(call.twiml)).toContain("We're closed now, we'll ring you back on Monday from 8am.");
      expect(call.twiml).toContain('<Record ');
      // Nobody was rung, so nobody is alerted.
      expect(await alertsFor(call.bridge.id)).toEqual([]);
      await onInboundDialEnded(t.db, business, call.bridge.id, 'business', ended('completed'), deps());
      const cards = await openCards(call.bridge.conversation_id);
      // A new caller, and no approved template: the text cannot go, so the card does not wait.
      expect(cards.map((c) => c.reason)).toEqual(['call_back_now']);
      await setTestSetting(t.db, business, 'call.first_enabled', true, now);
    },
  );

  it('rings the office at any hour when call.inbound_hours is always', async () => {
    await setTestSetting(t.db, business, 'call.inbound_hours', 'always', now);
    now = SATURDAY_NIGHT;
    const call = await ring(mobile());
    expect(call.bridge.status).toBe('ringing_business');
    expect(call.twiml).toContain('<Dial');
    expect(said(call.twiml)).not.toContain("We're closed now");
    await setTestSetting(t.db, business, 'call.inbound_hours', 'office', now);
    await onInboundDialEnded(t.db, business, call.bridge.id, 'business', ended('no-answer'), deps());
  });

  it('promises a ring back only to a caller who stays silent, and cards nobody until two hours into the morning', async () => {
    now = TUESDAY_EVENING;
    const phone = mobile();
    await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: `whatsapp:${phone}`,
        to: `whatsapp:${business.businessPhone}`,
        body: 'Hi, can you put up a shelf?',
        providerMessageId: randomUUID(),
      },
      { now: () => now },
    );
    const call = await ring(phone);
    await onInboundDialEnded(t.db, business, call.bridge.id, 'business', ended('completed'), deps());
    expect(said(call.twiml)).toContain(
      "We're closed now. We've just sent you a message. Reply with what needs doing and a photo, and we'll start on your price straight away. If we don't hear from you, we'll ring you back from 8am.",
    );
    const reasons = async () => (await openCards(call.bridge.conversation_id)).map((c) => c.reason);
    expect(await reasons()).toEqual([]);
    const [check] = await t.admin<{ run_at: Date }>(
      `select run_at from queue.jobs where type = 'call.missed_check' and payload->>'bridgeId' = $1`,
      [call.bridge.id],
    );
    // Wednesday 14 October, 10:00 UK time: two working hours after the office opens.
    expect(new Date(check!.run_at).toISOString()).toBe('2026-10-14T09:00:00.000Z');
    now = new Date('2026-10-14T09:00:00Z');
    await checkMissedCall(t.db, business, call.bridge.id, deps());
    expect(await reasons()).toEqual(['call_back_now']);
  });
});

describe('a withheld number', () => {
  it('lands on a party of its own: the office is rung unscreened, and a miss takes a voicemail and his card', async () => {
    now = OPEN;
    const before = providers.messaging.sent.length;
    const call = await ring('anonymous');
    expect(call.bridge.customer_party_id).not.toBeNull();
    expect(call.bridge.conversation_id).not.toBeNull();
    expect(call.twiml).toContain(`/bridge/${call.bridge.id}/direct`);
    expect(await alertsFor(call.bridge.id)).toEqual(['office_ringing']);
    const missed = await onInboundDialEnded(
      t.db,
      business,
      call.bridge.id,
      'business',
      ended('no-answer'),
      deps(),
    );
    expect(missed).toContain('<Record ');
    expect(providers.messaging.sent).toHaveLength(before);
    expect((await openCards(call.bridge.conversation_id)).map((c) => c.reason)).toEqual(['withheld_call']);
  });

  it('puts Ben’s card up when he took the call, as there is no number to ring back', async () => {
    now = OPEN;
    const call = await ring('anonymous');
    await talk(call.bridge.id, 40);
    const reasons = (await openCards(call.bridge.conversation_id)).map((c) => c.reason);
    expect(reasons).toContain('withheld_call');
    expect(reasons).not.toContain('call_task');
  });
});

describe('no barging: a second caller while the office is on a call', () => {
  const busyRow = async (id: string) =>
    (
      await t.admin<{ status: string; error: string | null; business_tried: boolean }>(
        'select status, error, business_tried from bridge_calls where id = $1',
        [id],
      )
    )[0];

  it('rings nobody, tells them the line is busy, cards the call back and alerts the office', async () => {
    now = OPEN;
    const first = await ring(mobile());
    expect(first.bridge.status).toBe('ringing_business');

    // While the office's phone is still ringing for the first caller.
    const phone = mobile();
    const second = await ring(phone);
    expect(second.twiml).not.toContain('<Dial');
    expect(second.twiml).not.toContain('<Record');
    expect(said(second.twiml)).toBe(OFFICE_BUSY_LINE);
    expect(second.twiml).toContain('<Hangup/>');
    expect(await busyRow(second.bridge.id)).toEqual({
      status: 'missed',
      error: OFFICE_BUSY,
      business_tried: true,
    });
    expect((await openCards(second.bridge.conversation_id)).map((c) => c.reason)).toEqual(['call_back_now']);
    expect(await alertsFor(second.bridge.id)).toEqual(['office_busy']);
    // They were told by voice: no text follows, and a replay of the same call says the same thing.
    expect(sentTo(phone)).toEqual([]);
    const replay = await beginInboundCall(
      t.db,
      business,
      { callSid: second.callSid, from: phone, to: business.businessPhone },
      deps(),
    );
    expect(replay).toBe(second.twiml);
    expect(sentTo(phone)).toEqual([]);
    expect(await alertsFor(second.bridge.id)).toEqual(['office_busy']);

    // And while the office is talking to the first caller.
    await onOfficeAnswered(t.db, business, first.bridge.id, deps());
    pass(90);
    const third = await ring(mobile());
    expect(said(third.twiml)).toBe(OFFICE_BUSY_LINE);
    expect((await busyRow(third.bridge.id))?.error).toBe(OFFICE_BUSY);
    // The first call was never interrupted, and is the conversation it was.
    expect(await status(first.bridge.id)).toBe('connected');
    await onInboundDialEnded(t.db, business, first.bridge.id, 'business', ended('completed', 90), deps());

    // The line is free again: the next caller rings the office.
    const fourth = await ring(mobile());
    expect(fourth.twiml).toContain(`>${BEN}</Number>`);
    expect(fourth.bridge.status).toBe('ringing_business');
    await onInboundDialEnded(t.db, business, fourth.bridge.id, 'business', ended('no-answer'), deps());
  });

  it('stops holding the line busy for a ring whose end was never reported', async () => {
    now = OPEN;
    const lost = await ring(mobile());
    expect(lost.bridge.status).toBe('ringing_business');
    pass(60);
    const during = await ring(mobile());
    expect(said(during.twiml)).toBe(OFFICE_BUSY_LINE);
    // No ring lasts three minutes: after that the lost one no longer counts.
    pass(3 * 60);
    const after = await ring(mobile());
    expect(after.bridge.status).toBe('ringing_business');
    await onInboundDialEnded(t.db, business, after.bridge.id, 'business', ended('no-answer'), deps());
    await onInboundDialEnded(t.db, business, lost.bridge.id, 'business', ended('no-answer'), deps());
  });

  it('stops holding the line busy an hour into a connected call whose end was never reported', async () => {
    now = OPEN;
    const lost = await ring(mobile());
    await onOfficeAnswered(t.db, business, lost.bridge.id, deps());
    expect(await status(lost.bridge.id)).toBe('connected');
    // Just short of the hour the office still counts as on that call.
    pass(59 * 60);
    const during = await ring(mobile());
    expect(said(during.twiml)).toBe(OFFICE_BUSY_LINE);
    expect((await busyRow(during.bridge.id))?.error).toBe(OFFICE_BUSY);
    // An hour, not four (the founder, 24 Nov 2026): the lost call no longer holds the line.
    pass(60);
    const after = await ring(mobile());
    expect(after.twiml).toContain(`>${BEN}</Number>`);
    expect(after.bridge.status).toBe('ringing_business');
    await onInboundDialEnded(t.db, business, after.bridge.id, 'business', ended('no-answer'), deps());
    await onInboundDialEnded(t.db, business, lost.bridge.id, 'business', ended('completed', 3600), deps());
  });
});

describe('a call back after the office rang them', () => {
  const SIP = 'sip:office@handy-test.sip.twilio.com';
  const contractorPhone = () => business.contractorPhone;

  /** The office dials the seeded customer, whose job a handyman holds, by hand from the softphone. */
  async function officeDials(outcome: 'no-answer' | 'completed') {
    const callSid = `CA${randomUUID().replaceAll('-', '')}`;
    const twiml = await beginOfficeDial(
      t.db,
      business,
      { callSid, from: SIP, to: `sip:${business.customerPhone}@handy-test.sip.twilio.com` },
      deps(),
    );
    expect(twiml).toContain(`>${business.customerPhone}</Number>`);
    // Dialled by hand from the softphone: nothing is said to anyone, and it is still recorded.
    expect(said(twiml)).toBe('');
    expect(twiml).toContain('record="record-from-answer-dual"');
    const [bridge] = await t.admin<{ id: string }>(
      'select id from bridge_calls where business_id = $1 and parent_call_sid = $2',
      [business.businessId, callSid],
    );
    pass(15);
    await onCustomerDialEnded(
      t.db,
      business,
      bridge!.id,
      { dialStatus: outcome, dialCallSid: null, durationSeconds: outcome === 'completed' ? 15 : null },
      deps(),
    );
    return bridge!.id;
  }
  const customerRings = async () => {
    const call = await ring(business.customerPhone);
    const leg = call.bridge.status === 'ringing_assignee' ? 'assignee' : 'business';
    await onInboundDialEnded(t.db, business, call.bridge.id, leg, ended('no-answer'), deps());
    return { twiml: call.twiml, status: call.bridge.status, id: call.bridge.id };
  };

  it('rings the office first, whoever holds the job, for ten minutes; then the handyman again', async () => {
    now = OPEN;
    await setTestSetting(t.db, business, 'call.office_sip', SIP, now);
    try {
      // The existing rule: a customer whose job a handyman holds rings that handyman.
      const usual = await customerRings();
      expect(usual.status).toBe('ringing_assignee');
      expect(usual.twiml).toContain(contractorPhone());
      // He did not take it: nobody else is rung, and the office is told.
      expect(await status(usual.id)).toBe('missed');
      expect(await alertsFor(usual.id)).toEqual(['handyman_missed']);

      // The office rings them and they do not answer; four minutes on they ring straight back.
      pass(60);
      await officeDials('no-answer');
      pass(4 * 60);
      const back = await customerRings();
      expect(back.status).toBe('ringing_business');
      expect(back.twiml).toContain(`>${SIP}</Sip>`);
      expect(back.twiml).not.toContain(contractorPhone());
      // The helper ends the office's ring unanswered, so the office is also told it missed the call.
      expect(await alertsFor(back.id)).toEqual(['office_ringing', 'office_missed']);

      // Ten minutes after the office's call ended, it is an ordinary call again.
      pass(6 * 60 + 1);
      expect((await customerRings()).status).toBe('ringing_assignee');
    } finally {
      await setTestSetting(t.db, business, 'call.office_sip', '', now);
    }
  });

  it('counts a call that was answered too, from when it ended, and keeps to call.ringback_minutes', async () => {
    now = new Date(OPEN.getTime() + 2 * 60 * 60_000);
    await setTestSetting(t.db, business, 'call.office_sip', SIP, now);
    try {
      await officeDials('completed');
      pass(9 * 60);
      expect((await customerRings()).status).toBe('ringing_business');

      // A shorter window: three minutes on it has shut.
      await setTestSetting(t.db, business, 'call.ringback_minutes', 2, now);
      pass(30 * 60);
      await officeDials('no-answer');
      pass(3 * 60);
      expect((await customerRings()).status).toBe('ringing_assignee');

      // Zero turns it off.
      await setTestSetting(t.db, business, 'call.ringback_minutes', 0, now);
      pass(30 * 60);
      await officeDials('no-answer');
      pass(30);
      expect((await customerRings()).status).toBe('ringing_assignee');
    } finally {
      await setTestSetting(t.db, business, 'call.ringback_minutes', 10, now);
      await setTestSetting(t.db, business, 'call.office_sip', '', now);
    }
  });

  it('does not count a call the office made to somebody else', async () => {
    now = new Date(OPEN.getTime() + 5 * 60 * 60_000);
    // The office rang another customer a minute ago.
    await setTestSetting(t.db, business, 'call.office_sip', SIP, now);
    try {
      const other = mobile();
      const callSid = `CA${randomUUID().replaceAll('-', '')}`;
      await beginOfficeDial(
        t.db,
        business,
        { callSid, from: SIP, to: `sip:${other}@handy-test.sip.twilio.com` },
        deps(),
      );
      const [bridge] = await t.admin<{ id: string }>(
        'select id from bridge_calls where parent_call_sid = $1',
        [callSid],
      );
      await onCustomerDialEnded(
        t.db,
        business,
        bridge!.id,
        { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null },
        deps(),
      );
      pass(60);
      expect((await customerRings()).status).toBe('ringing_assignee');
    } finally {
      await setTestSetting(t.db, business, 'call.office_sip', '', now);
    }
  });
});
