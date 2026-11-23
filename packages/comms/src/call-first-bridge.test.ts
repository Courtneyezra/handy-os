/**
 * The call-first bridge (WORK-PACKAGES.md WP2; PRD.md requirements 4 to 7; TECHNICAL-DECISIONS 11
 * and 12): Ben is rung first from the pool number, hears the job, the customer and the area with the
 * recording notice, and only a press of 1 dials the customer, from the pool number, with the notice
 * and a dual-channel recording. A missed inbound call takes a voicemail through the same transcript
 * path, and its text reads the line type first. Every recorded dial here carries the notice on both
 * legs (./notice-check.ts).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { exceptionKey, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { listOpenExceptions, raiseException } from '@handy-os/desk';
import { raiseCallTask } from '@handy-os/scheduling';
import { addIdentifier, createParty } from '@handy-os/identity';
import {
  beginInboundCall,
  noteBridgeRecording,
  onAssigneeAnswered,
  onAssigneeStatus,
  onBridgeAccepted,
  onBridgeWhisper,
  onCustomerAnswered,
  onCustomerDialEnded,
  onCustomerMachine,
  onInboundDialEnded,
  onVoicemailLeft,
  placeBenCall,
  type BridgeDeps,
} from './call-bridge';
import { DEFAULT_RECORDING_NOTICE } from './call-settings';
import { ensureConversation } from './conversations';
import { receiveMessage, recordCallRecording } from './inbound';
import type * as CallTwiml from './call-twiml';
import { missingNotice } from './notice-check';
import { createFakeProviders, type FakeProviders } from './providers/fakes';
import {
  createFakeTranscriber,
  createFakeVoiceProvider,
  type FakeVoiceProvider,
} from './providers/voice-fakes';
import { setTestSetting } from './test-settings';

const dials = vi.hoisted(() => [] as string[]);
vi.mock('./call-twiml', async (importOriginal) => {
  const real = await importOriginal<typeof CallTwiml>();
  return {
    ...real,
    dialTwiml: (dial: Parameters<typeof real.dialTwiml>[0]) => {
      const twiml = real.dialTwiml(dial);
      dials.push(twiml);
      return twiml;
    },
  };
});
let checkedDials = 0;
afterEach(() => {
  for (const twiml of dials.splice(0)) {
    expect(missingNotice(twiml), twiml).toBeNull();
    checkedDials++;
  }
});

const BASE = 'https://api.handy.example.invalid';
const BEN = '+441632960811';
/** The masked pool's numbers in these tests: drama-range mobiles, never a person's. */
const POOL = ['+447700900990', '+447700900991'];
const TEST = systemActor('test');

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
let voice: FakeVoiceProvider;
let now = new Date('2026-10-06T09:00:00Z');
let serial = 900;

const deps = (over: Partial<BridgeDeps> = {}): BridgeDeps => ({
  publicBaseUrl: BASE,
  now: () => now,
  providers,
  voice,
  ...over,
});

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
  voice = createFakeVoiceProvider();
  await setTestSetting(
    t.db,
    business,
    'comms.approved_templates',
    {
      missed_call_utility_v2: { approved: true, id: `HX${'a'.repeat(32)}` },
      ben_missed_you_v2: { approved: true, id: `HX${'b'.repeat(32)}` },
    },
    now,
  );
  await setTestSetting(t.db, business, 'call.ben_e164', BEN, now);
  await setTestSetting(t.db, business, 'call.pool_numbers', POOL, now);
});
afterAll(async () => {
  expect(checkedDials).toBeGreaterThan(0);
  await t.close();
});

/** A new lead's conversation, with Ben's call task on his list. */
async function lead(phone = `+447700900${serial++}`) {
  return withBusiness(t.db, business, async (scope) => {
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
    await raiseCallTask(scope, {
      conversationId,
      jobId: null,
      mediaCount: 0,
      by: TEST,
      at: now,
    });
    return { phone, partyId, conversationId };
  });
}

const parent = async (bridgeId: string) =>
  (
    await t.admin<{ parent_call_sid: string }>('select parent_call_sid from bridge_calls where id = $1', [
      bridgeId,
    ])
  )[0]!.parent_call_sid;

describe('Ben’s call to a lead: operative first, from the pool number', () => {
  it('rings Ben from the pool without machine detection, connects only on a press of 1, shows the pool number to the customer and records both channels', async () => {
    const customer = await lead();
    const placed = await placeBenCall(
      t.db,
      business,
      { conversationId: customer.conversationId, runId: randomUUID() },
      deps(),
    );
    if (!placed.ok || placed.duplicate) throw new Error(JSON.stringify(placed));
    const benLeg = voice.placed.at(-1)!;
    // The press of 1 proves a person; detection would only add seconds of silence (the founder, 19 Nov 2026).
    expect(benLeg).toMatchObject({ to: BEN, machineDetection: false });
    expect(POOL).toContain(benLeg.from);

    // Whatever answers hears the short whisper, which a key interrupts; the notice comes after the press.
    const screen = await onAssigneeAnswered(
      t.db,
      business,
      placed.bridgeId,
      { answeredBy: null, callSid: await parent(placed.bridgeId) },
      deps(),
    );
    expect(screen).toContain('<Gather input="dtmf" numDigits="1" timeout="8" bargeIn="true"');
    expect(screen).toContain(
      '<Say voice="Polly.Amy-Neural">Handy Services call: Robin, new enquiry. Press 1.</Say></Gather>',
    );
    expect(screen).not.toContain(DEFAULT_RECORDING_NOTICE);
    expect(screen).not.toContain(customer.phone);
    expect(await onBridgeAccepted(t.db, business, placed.bridgeId, '9', deps())).toContain('<Hangup/>');

    const dial = await onBridgeAccepted(t.db, business, placed.bridgeId, '1', deps());
    expect(dial).toContain(
      `<Number url="${BASE}/webhooks/twilio/${business.businessId}/bridge/${placed.bridgeId}/notice"`,
    );
    expect(dial).toContain(customer.phone);
    expect(dial).toContain(`callerId="${benLeg.from}"`);
    expect(dial).toContain('record="record-from-answer-dual"');
    expect(dial).toContain('recordingStatusCallback=');
    expect(dial).toContain(
      `action="${BASE}/webhooks/twilio/${business.businessId}/bridge/${placed.bridgeId}/dialled"`,
    );
    expect(dial).toContain(DEFAULT_RECORDING_NOTICE);

    // The customer picks up: Ben has made his call, so the task is off his list.
    await onCustomerAnswered(
      t.db,
      business,
      placed.bridgeId,
      { callStatus: 'in-progress', callSid: `CA${randomUUID().replaceAll('-', '')}`, durationSeconds: null },
      deps(),
    );
    const open = await withBusiness(t.db, business, listOpenExceptions);
    expect(open.some((row) => row.key === exceptionKey.callTask(customer.conversationId))).toBe(false);

    now = new Date(now.getTime() + 4 * 60_000);
    await onCustomerDialEnded(
      t.db,
      business,
      placed.bridgeId,
      { dialStatus: 'completed', dialCallSid: null, durationSeconds: 211 },
      deps(),
    );
    const ended = await t.admin<{ payload: Record<string, unknown>; occurred_at: Date }>(
      `select payload, occurred_at from events where subject_id = $1 and type = 'call.ended'`,
      [placed.bridgeId],
    );
    expect(ended).toEqual([
      {
        payload: { direction: 'outbound', outcome: 'completed', durationSeconds: 211 },
        occurred_at: now,
      },
    ]);
  });

  it("treats the customer's voicemail answering as their miss, never a completed call", async () => {
    const customer = await lead();
    const placed = await placeBenCall(
      t.db,
      business,
      { conversationId: customer.conversationId, runId: randomUUID() },
      deps(),
    );
    if (!placed.ok) throw new Error(JSON.stringify(placed));
    const dial = await onBridgeAccepted(t.db, business, placed.bridgeId, '1', deps());
    expect(dial).toContain(
      `machineDetection="Enable" amdStatusCallback="${BASE}/webhooks/twilio/${business.businessId}/bridge/${placed.bridgeId}/amd"`,
    );
    const status = async () =>
      (
        await t.admin<{ status: string; error: string | null }>(
          'select status, error from bridge_calls where id = $1',
          [placed.bridgeId],
        )
      )[0];
    await onCustomerAnswered(
      t.db,
      business,
      placed.bridgeId,
      { callStatus: 'in-progress', callSid: `CA${randomUUID().replaceAll('-', '')}`, durationSeconds: null },
      deps(),
    );
    // A person's reading changes nothing.
    await onCustomerMachine(t.db, business, placed.bridgeId, { answeredBy: 'human', callSid: null }, deps());
    expect(await status()).toEqual({ status: 'connected', error: null });
    await onCustomerMachine(
      t.db,
      business,
      placed.bridgeId,
      { answeredBy: 'machine_start', callSid: null },
      deps(),
    );
    expect(await status()).toEqual({ status: 'customer_missed', error: 'customer_machine' });
    // Ben hangs up on the greeting: the call never becomes a completed one.
    await onCustomerDialEnded(
      t.db,
      business,
      placed.bridgeId,
      { dialStatus: 'completed', dialCallSid: null, durationSeconds: 18 },
      deps(),
    );
    await onAssigneeStatus(
      t.db,
      business,
      placed.bridgeId,
      { callStatus: 'completed', callSid: await parent(placed.bridgeId), durationSeconds: 30 },
      deps(),
    );
    expect(await status()).toEqual({ status: 'customer_missed', error: 'customer_machine' });
    expect(
      await t.admin(
        `select 1 from events where subject_id = $1 and type = 'bridge.advanced' and payload->>'to' = 'completed'`,
        [placed.bridgeId],
      ),
    ).toEqual([]);
  });

  it.each([
    ['busy', false],
    ['no-answer', false],
    ['busy', true],
    ['no-answer', true],
  ] as const)(
    'records Ben’s note after the customer is %s with landline=%s',
    async (dialStatus, landline) => {
      const customer = await lead(landline ? `+441632960${serial++}` : undefined);
      if (landline) providers.messaging.lineTypes.set(customer.phone, 'landline');
      const placed = await placeBenCall(
        t.db,
        business,
        { conversationId: customer.conversationId, runId: randomUUID() },
        deps(),
      );
      if (!placed.ok) throw new Error(JSON.stringify(placed));
      await onBridgeAccepted(t.db, business, placed.bridgeId, '1', deps());
      const twiml = await onCustomerDialEnded(
        t.db,
        business,
        placed.bridgeId,
        { dialStatus, dialCallSid: null, durationSeconds: null },
        deps(),
      );
      expect(twiml).toContain('<Record ');
      expect(twiml.indexOf(DEFAULT_RECORDING_NOTICE)).toBeGreaterThan(-1);
      expect(twiml.indexOf(DEFAULT_RECORDING_NOTICE)).toBeLessThan(twiml.indexOf('<Record '));
      expect(providers.messaging.sent.some((message) => message.to === customer.phone)).toBe(!landline);
      const readCall = async () => {
        const [call] = await t.admin<{ status: string; ended_at: Date; turn_id: string | null }>(
          `select c.status, c.ended_at, c.turn_id from calls c
           join bridge_calls b on b.business_id=c.business_id and b.call_id=c.id
           where b.business_id=$1 and b.id=$2`,
          [business.businessId, placed.bridgeId],
        );
        return call!;
      };
      const missed = await readCall();
      expect(missed.status).toBe('no_answer');
      expect(missed.ended_at).toEqual(now);
      now = new Date(now.getTime() + 60_000);
      const callSid = await parent(placed.bridgeId);
      await recordCallRecording(t.db, business, {
        providerCallId: callSid,
        recordingId: `RE${randomUUID().replaceAll('-', '')}`,
      });
      const transcriber = createFakeTranscriber('[Ben]: Customer did not answer.');
      await noteBridgeRecording(t.db, business, callSid, deps({ transcriber }));
      expect(transcriber.calls).toHaveLength(1);
      const attached = await readCall();
      expect(attached.status).toBe(missed.status);
      expect(attached.ended_at).toEqual(missed.ended_at);
      expect(attached.turn_id).not.toBeNull();
      const completed = await t.admin(
        `select e.id from events e join bridge_calls b
         on b.business_id=e.business_id and b.call_id=e.subject_id
         where b.business_id=$1 and b.id=$2 and e.type='call.status_changed'
         and e.payload->>'to'='completed'`,
        [business.businessId, placed.bridgeId],
      );
      expect(completed).toEqual([]);
    },
  );

  it('refuses an empty pool and gives the same customer the same configured pool number every time', async () => {
    const customer = await lead();
    const ring = async () => {
      const placed = await placeBenCall(
        t.db,
        business,
        { conversationId: customer.conversationId, runId: randomUUID() },
        deps(),
      );
      if (!placed.ok || placed.duplicate) throw new Error(JSON.stringify(placed));
      await onAssigneeStatus(
        t.db,
        business,
        placed.bridgeId,
        { callStatus: 'no-answer', callSid: null, durationSeconds: null },
        deps(),
      );
      return voice.placed.at(-1)!.from;
    };
    const first = await ring();
    expect(await ring()).toBe(first);
    await setTestSetting(t.db, business, 'call.pool_numbers', [], now);
    try {
      const before = voice.placed.length;
      expect(
        await placeBenCall(
          t.db,
          business,
          { conversationId: customer.conversationId, runId: randomUUID() },
          deps(),
        ),
      ).toEqual({ ok: false, reason: 'no_pool_number' });
      expect(voice.placed).toHaveLength(before);
      expect(await withBusiness(t.db, business, listOpenExceptions)).toContainEqual(
        expect.objectContaining({
          reason: 'call_pool_unconfigured',
          conversationId: customer.conversationId,
        }),
      );
    } finally {
      await setTestSetting(t.db, business, 'call.pool_numbers', POOL, now);
    }
  });

  it('refuses the customer leg if the pool is removed after Ben was rung', async () => {
    const customer = await lead();
    const placed = await placeBenCall(
      t.db,
      business,
      { conversationId: customer.conversationId, runId: randomUUID() },
      deps(),
    );
    if (!placed.ok) throw new Error(JSON.stringify(placed));
    await setTestSetting(t.db, business, 'call.pool_numbers', [], now);
    try {
      expect(await onBridgeAccepted(t.db, business, placed.bridgeId, '1', deps())).toContain('<Hangup/>');
      expect(await withBusiness(t.db, business, listOpenExceptions)).toContainEqual(
        expect.objectContaining({ reason: 'call_pool_unconfigured' }),
      );
    } finally {
      await setTestSetting(t.db, business, 'call.pool_numbers', POOL, now);
    }
  });

  it('takes a call back to a pool number as a call to the business', async () => {
    const callSid = `CA${randomUUID().replaceAll('-', '')}`;
    const twiml = await beginInboundCall(
      t.db,
      business,
      { callSid, from: `+447700900${serial++}`, to: POOL[1]! },
      deps(),
    );
    expect(twiml).toContain(BEN);
    // A pool number calling in is ours, not a customer.
    expect(
      await beginInboundCall(
        t.db,
        business,
        { callSid: `CA${randomUUID().replaceAll('-', '')}`, from: POOL[0]!, to: business.businessPhone },
        deps(),
      ),
    ).toContain('<Hangup/>');
  });
});

describe('the office on a softphone (`call.office_sip`)', () => {
  const SIP = 'sip:office@handy-test.sip.twilio.com';
  /** One inbound call from a new number: what the caller's leg is told, then the office does not answer. */
  const ring = async (over: Partial<BridgeDeps> = {}) => {
    const callSid = `CA${randomUUID().replaceAll('-', '')}`;
    const twiml = await beginInboundCall(
      t.db,
      business,
      { callSid, from: `+447700900${serial++}`, to: business.businessPhone },
      deps(over),
    );
    await unanswered(over);
    return twiml;
  };
  /** The office answers no inbound call still ringing it, so Ben is free for the next. */
  const unanswered = async (over: Partial<BridgeDeps> = {}) => {
    const ringing = await t.admin<{ id: string }>(
      `select id from bridge_calls where business_id = $1 and direction = 'inbound' and status = 'ringing_business'`,
      [business.businessId],
    );
    for (const open of ringing)
      await onInboundDialEnded(
        t.db,
        business,
        open.id,
        'business',
        { dialStatus: 'no-answer', callStatus: 'completed', dialCallSid: null, durationSeconds: null },
        deps(over),
      );
  };
  beforeAll(() => unanswered());
  const statusOf = async (bridgeId: string) =>
    (await t.admin<{ status: string }>('select status from bridge_calls where id = $1', [bridgeId]))[0]
      ?.status;

  it('rings the SIP address on an inbound call, from the business line, screened and recorded as a handset is', async () => {
    const handset = await ring();
    expect(handset).toContain(`>${BEN}</Number>`);
    expect(handset).not.toContain('<Sip');

    await setTestSetting(t.db, business, 'call.office_sip', SIP, now);
    try {
      const callSid = `CA${randomUUID().replaceAll('-', '')}`;
      const twiml = await beginInboundCall(
        t.db,
        business,
        { callSid, from: `+447700900${serial++}`, to: business.businessPhone },
        deps(),
      );
      // Ahead of Ben's handset, which is still set.
      expect(twiml).toContain(`>${SIP}</Sip>`);
      expect(twiml).not.toContain('<Number');
      expect(twiml).not.toContain(BEN);
      expect(twiml).toContain(`<Dial callerId="${business.businessPhone}" timeout="25"`);
      expect(twiml).toContain('record="record-from-answer-dual"');
      const [open] = await t.admin<{ id: string }>('select id from bridge_calls where parent_call_sid = $1', [
        callSid,
      ]);
      expect(await statusOf(open!.id)).toBe('ringing_business');
      const root = `${BASE}/webhooks/twilio/${business.businessId}/bridge/${open!.id}`;
      expect(twiml).toContain(`action="${root}/inbound-result?leg=business"`);
      expect(twiml).toContain(`<Sip url="${root}/whisper" method="POST">`);

      // The softphone hears who is calling and the notice, and only a 1 connects it.
      const screen = await onBridgeWhisper(t.db, business, open!.id, deps());
      expect(screen).toContain('<Gather input="dtmf" numDigits="1"');
      expect(screen).toContain(DEFAULT_RECORDING_NOTICE);
      expect(screen).toContain('Press 1 to connect.');
      await onBridgeAccepted(t.db, business, open!.id, '1', deps());
      expect(await statusOf(open!.id)).toBe('connected');

      // The address is on no event: the event record cannot be erased.
      const [leaked] = await t.admin<{ count: number }>(
        `select count(*)::int as count from events where business_id = $1 and payload::text like '%sip:%'`,
        [business.businessId],
      );
      expect(leaked?.count).toBe(0);
      await onInboundDialEnded(
        t.db,
        business,
        open!.id,
        'business',
        { dialStatus: 'completed', callStatus: 'completed', dialCallSid: null, durationSeconds: 5 },
        deps(),
      );
    } finally {
      await setTestSetting(t.db, business, 'call.office_sip', '', now);
    }
    // Unset again, the handset is rung exactly as before.
    expect(await ring()).toContain(`>${BEN}</Number>`);
  });

  it('is the office leg with no handset set at all, and staging rings it only when it is listed', async () => {
    await setTestSetting(t.db, business, 'call.ben_e164', '', now);
    await setTestSetting(t.db, business, 'call.office_sip', SIP, now);
    try {
      expect(await ring()).toContain(`>${SIP}</Sip>`);
      const refused = await ring({ dialAllowed: (target) => target === '+447700900001' });
      expect(refused).not.toContain('<Dial');
      expect(await ring({ dialAllowed: (target) => target === SIP })).toContain(`>${SIP}</Sip>`);
    } finally {
      await setTestSetting(t.db, business, 'call.office_sip', '', now);
      await setTestSetting(t.db, business, 'call.ben_e164', BEN, now);
    }
  });

  it("rings the SIP address first on Ben's own call, without machine detection, then the customer", async () => {
    await setTestSetting(t.db, business, 'call.office_sip', SIP, now);
    try {
      const customer = await lead();
      const placed = await placeBenCall(
        t.db,
        business,
        { conversationId: customer.conversationId, runId: randomUUID() },
        deps(),
      );
      if (!placed.ok || placed.duplicate) throw new Error(JSON.stringify(placed));
      const officeLeg = voice.placed.at(-1)!;
      expect(officeLeg).toMatchObject({ to: SIP, machineDetection: false });
      expect(POOL).toContain(officeLeg.from);

      const screen = await onAssigneeAnswered(
        t.db,
        business,
        placed.bridgeId,
        { answeredBy: null, callSid: await parent(placed.bridgeId) },
        deps(),
      );
      expect(screen).toContain('Press 1.</Say></Gather>');
      const dial = await onBridgeAccepted(t.db, business, placed.bridgeId, '1', deps());
      expect(dial).toContain(`>${customer.phone}</Number>`);
      expect(dial).not.toContain('sip:');
      await onAssigneeStatus(
        t.db,
        business,
        placed.bridgeId,
        { callStatus: 'completed', callSid: await parent(placed.bridgeId), durationSeconds: 3 },
        deps(),
      );

      // A softphone that answers and never presses 1 (a voicemail, an auto-answer) is a miss, as a
      // handset's is: it hears the screen, the screen times out and the leg ends unpressed.
      const other = await lead();
      const unread = await placeBenCall(
        t.db,
        business,
        { conversationId: other.conversationId, runId: randomUUID() },
        deps(),
      );
      if (!unread.ok || unread.duplicate) throw new Error(JSON.stringify(unread));
      expect(voice.placed.at(-1)).toMatchObject({ to: SIP });
      expect(
        await onAssigneeAnswered(
          t.db,
          business,
          unread.bridgeId,
          { answeredBy: null, callSid: await parent(unread.bridgeId) },
          deps(),
        ),
      ).toContain('<Gather');
      await onAssigneeStatus(
        t.db,
        business,
        unread.bridgeId,
        { callStatus: 'completed', callSid: await parent(unread.bridgeId), durationSeconds: 12 },
        deps(),
      );
      expect(await statusOf(unread.bridgeId)).toBe('assignee_missed');
    } finally {
      await setTestSetting(t.db, business, 'call.office_sip', '', now);
    }
  });
});

describe('a reply to the masked pool number', () => {
  it('lands on the customer’s record as theirs, so a reply to a handyman’s text is never lost', async () => {
    const phone = `+447700900${serial++}`;
    const arrived = await receiveMessage(
      t.db,
      business,
      {
        channel: 'sms',
        from: phone,
        to: POOL[0]!,
        body: 'Thanks, see you then',
        providerMessageId: randomUUID(),
      },
      { now: () => now },
    );
    expect(arrived.outcome).toBe('recorded');
    const refused = await receiveMessage(
      t.db,
      business,
      {
        channel: 'sms',
        from: phone,
        to: '+447700900989',
        body: 'Wrong number',
        providerMessageId: randomUUID(),
      },
      { now: () => now },
    );
    expect(refused.outcome).toBe('refused');
  });
});

describe('a missed inbound call', () => {
  async function missed(phone: string) {
    const callSid = `CA${randomUUID().replaceAll('-', '')}`;
    await beginInboundCall(t.db, business, { callSid, from: phone, to: business.businessPhone }, deps());
    const [bridge] = await t.admin<{ id: string; conversation_id: string }>(
      'select id, conversation_id from bridge_calls where parent_call_sid = $1',
      [callSid],
    );
    const twiml = await onInboundDialEnded(
      t.db,
      business,
      bridge!.id,
      'business',
      { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null },
      deps(),
    );
    return { callSid, bridgeId: bridge!.id, conversationId: bridge!.conversation_id, twiml };
  }

  it('sends no legacy SMS while the utility template is unconfigured, and leaves Ben one card', async () => {
    await setTestSetting(t.db, business, 'comms.approved_templates', {});
    try {
      const phone = `+447700900${serial++}`;
      const call = await missed(phone);
      expect(providers.messaging.lookedUp).toContain(phone);
      expect(providers.messaging.sent.filter((message) => message.to === phone)).toEqual([]);
      expect(call.twiml).toContain('<Record ');
      expect(call.twiml).not.toContain('sent you a message');
      // The one card for the miss is "Call back now." (no call task by default, the founder’s decision of 18 Nov 2026); the
      // template is noted on the bridge.
      const open = (await withBusiness(t.db, business, listOpenExceptions)).filter(
        (item) => item.conversationId === call.conversationId,
      );
      expect(open.map((item) => item.reason)).toEqual(['call_back_now']);
      const [bridge] = await t.admin<{ error: string | null }>(
        'select error from bridge_calls where id = $1',
        [call.bridgeId],
      );
      expect(bridge?.error).toBe('template_unconfigured');
    } finally {
      await setTestSetting(t.db, business, 'comms.approved_templates', {
        missed_call_utility_v2: { approved: true, id: `HX${'a'.repeat(32)}` },
        ben_missed_you_v2: { approved: true, id: `HX${'b'.repeat(32)}` },
      });
    }
  });

  it('raises no call task for a missed new caller by default, only the one "Call back now." card (the founder’s decision of 18 Nov 2026)', async () => {
    const call = await missed(`+447700900${serial++}`);
    const open = (await withBusiness(t.db, business, listOpenExceptions)).filter(
      (item) => item.conversationId === call.conversationId,
    );
    expect(open.map((item) => item.reason)).toEqual(['call_back_now']);
  });

  it('closes "Call back now." and a booked callback once Ben has the customer on the phone', async () => {
    const phone = `+447700900${serial++}`;
    const call = await missed(phone);
    const startsAt = new Date(now.getTime() + 24 * 60 * 60_000);
    await withBusiness(t.db, business, (scope) =>
      raiseException(scope, {
        kind: 'held',
        reason: 'callback_booked',
        key: `callback:${call.conversationId}:${startsAt.toISOString()}`,
        conversationId: call.conversationId,
        jobId: null,
        context: {
          callback: {
            startsAt: startsAt.toISOString(),
            endsAt: new Date(startsAt.getTime() + 30 * 60_000).toISOString(),
          },
        },
        by: TEST,
        at: now,
      }),
    );
    const cards = async () =>
      (await withBusiness(t.db, business, listOpenExceptions))
        .filter((item) => item.conversationId === call.conversationId)
        .map((item) => item.reason)
        .sort();
    expect(await cards()).toEqual(['call_back_now', 'callback_booked']);
    const placed = await placeBenCall(
      t.db,
      business,
      { conversationId: call.conversationId, runId: randomUUID() },
      deps(),
    );
    if (!placed.ok || placed.duplicate) throw new Error(JSON.stringify(placed));
    await onAssigneeAnswered(
      t.db,
      business,
      placed.bridgeId,
      { answeredBy: 'human', callSid: await parent(placed.bridgeId) },
      deps(),
    );
    await onBridgeAccepted(t.db, business, placed.bridgeId, '1', deps());
    // Ben answering is not the call: the cards stand until the customer picks up.
    expect(await cards()).toEqual(['call_back_now', 'callback_booked']);
    await onCustomerAnswered(
      t.db,
      business,
      placed.bridgeId,
      { callStatus: 'in-progress', callSid: `CA${randomUUID().replaceAll('-', '')}`, durationSeconds: null },
      deps(),
    );
    expect(await cards()).toEqual([]);
    await onCustomerDialEnded(
      t.db,
      business,
      placed.bridgeId,
      { dialStatus: 'completed', dialCallSid: null, durationSeconds: 30 },
      deps(),
    );
  });

  it.each([false, true])(
    'creates one callback task at inbound arrival when call tasks are switched on, voicemail=%s',
    async (voicemail) => {
      await setTestSetting(t.db, business, 'call.task_on_new_lead', true);
      onTestFinished(() => setTestSetting(t.db, business, 'call.task_on_new_lead', false));
      const phone = `+447700900${serial++}`;
      const call = await missed(phone);
      const [bridge] = await t.admin<{ conversation_id: string; turn_id: string }>(
        'select conversation_id, turn_id from bridge_calls where id=$1',
        [call.bridgeId],
      );
      if (voicemail) {
        await recordCallRecording(t.db, business, {
          providerCallId: call.callSid,
          recordingId: `RE${randomUUID().replaceAll('-', '')}`,
        });
        await noteBridgeRecording(
          t.db,
          business,
          call.callSid,
          deps({ transcriber: createFakeTranscriber('[Customer]: Please call about my leaking tap.') }),
        );
      }
      await onInboundDialEnded(
        t.db,
        business,
        call.bridgeId,
        'business',
        { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null },
        deps(),
      );
      const tasks = (await withBusiness(t.db, business, listOpenExceptions)).filter(
        (item) => item.key === exceptionKey.callTask(bridge!.conversation_id),
      );
      expect(tasks).toHaveLength(1);
      expect(tasks[0]).toMatchObject({
        context: {
          callTask: {
            firstTurnId: bridge!.turn_id,
            turnIds: [bridge!.turn_id],
            dueAt: new Date(now.getTime() + 15 * 60_000).toISOString(),
          },
        },
      });
      const [turn] = await t.admin<{ body: string }>('select body from turns where id=$1', [bridge!.turn_id]);
      expect(turn!.body).toBe(voicemail ? '[Customer]: Please call about my leaking tap.' : '');
    },
  );

  it('does not duplicate a lead’s existing callback task', async () => {
    await setTestSetting(t.db, business, 'call.task_on_new_lead', true);
    onTestFinished(() => setTestSetting(t.db, business, 'call.task_on_new_lead', false));
    const customer = await lead();
    await missed(customer.phone);
    expect(
      (await withBusiness(t.db, business, listOpenExceptions)).filter(
        (item) => item.key === exceptionKey.callTask(customer.conversationId),
      ),
    ).toHaveLength(1);
  });

  it('uses WhatsApp on unknown line type and never guesses SMS after WhatsApp fails', async () => {
    const available = `+447700900${serial++}`;
    providers.messaging.lineTypes.set(available, 'error');
    await missed(available);
    expect(
      providers.messaging.sent
        .filter((message) => message.to === available)
        .map((message) => message.channel),
    ).toEqual(['whatsapp']);
    const unavailable = `+447700900${serial++}`;
    providers.messaging.lineTypes.set(unavailable, 'error');
    providers.messaging.failNext('whatsapp', unavailable, 63003);
    const call = await missed(unavailable);
    expect(providers.messaging.sent.filter((message) => message.to === unavailable)).toEqual([]);
    expect(call.twiml).not.toContain('sent you a message');
    const [bridge] = await t.admin<{ conversation_id: string }>(
      'select conversation_id from bridge_calls where id=$1',
      [call.bridgeId],
    );
    expect(await withBusiness(t.db, business, listOpenExceptions)).toContainEqual(
      expect.objectContaining({ kind: 'message_unsent', conversationId: bridge!.conversation_id }),
    );
  });

  it('takes a voicemail, whose words land on their conversation as the call, and the call stays a missed one', async () => {
    const phone = `+447700900${serial++}`;
    const call = await missed(phone);
    expect(call.twiml).toContain(DEFAULT_RECORDING_NOTICE);
    expect(call.twiml.indexOf(DEFAULT_RECORDING_NOTICE)).toBeLessThan(call.twiml.indexOf('<Record '));
    expect(call.twiml).toContain('Sorry we missed you. We&apos;ve just sent you a message.');
    expect(call.twiml).toContain('Please leave a short message about the job after the tone.');
    expect(call.twiml).toMatch(
      new RegExp(
        `<Record [^>]*action="${BASE}/webhooks/twilio/${business.businessId}/bridge/${call.bridgeId}/voicemail"[^>]*recordingStatusCallback="${BASE}/webhooks/twilio/${business.businessId}/recording-status"`,
      ),
    );
    expect(await onVoicemailLeft(t.db, business, call.bridgeId)).toContain('Thank you. Goodbye.');
    const ended = await t.admin<{ payload: { outcome: string } }>(
      `select payload from events where subject_id = $1 and type = 'call.ended'`,
      [call.bridgeId],
    );
    expect(ended.map((e) => e.payload.outcome)).toEqual(['missed']);

    await recordCallRecording(t.db, business, {
      providerCallId: call.callSid,
      recordingId: `RE${randomUUID().replaceAll('-', '')}`,
    });
    const transcriber = createFakeTranscriber(
      '[Customer]: Hi, it is about the leaking tap, please ring me back.',
    );
    await noteBridgeRecording(t.db, business, call.callSid, deps({ transcriber }));
    expect(transcriber.calls.at(-1)).toMatchObject({ speakers: ['Customer', 'Ben'] });
    const [turn] = await t.admin<{ body: string; channel: string; direction: string }>(
      `select t.body, t.channel, t.direction from turns t join bridge_calls b on b.business_id = t.business_id and b.turn_id = t.id where b.id = $1`,
      [call.bridgeId],
    );
    expect(turn).toEqual({
      body: '[Customer]: Hi, it is about the leaking tap, please ring me back.',
      channel: 'call',
      direction: 'inbound',
    });
    const [provider] = await t.admin<{ status: string }>(
      'select c.status from calls c join bridge_calls b on b.call_id = c.id where b.id = $1',
      [call.bridgeId],
    );
    expect(provider?.status).toBe('no_answer');
  });

  it('says the notice when going directly to voicemail without an office handset', async () => {
    await setTestSetting(t.db, business, 'call.ben_e164', '', now);
    try {
      const twiml = await beginInboundCall(
        t.db,
        business,
        {
          callSid: `CA${randomUUID().replaceAll('-', '')}`,
          from: `+447700900${serial++}`,
          to: business.businessPhone,
        },
        deps(),
      );
      expect(twiml).toContain('<Record ');
      expect(twiml.indexOf(DEFAULT_RECORDING_NOTICE)).toBeGreaterThan(-1);
      expect(twiml.indexOf(DEFAULT_RECORDING_NOTICE)).toBeLessThan(twiml.indexOf('<Record '));
    } finally {
      await setTestSetting(t.db, business, 'call.ben_e164', BEN, now);
    }
  });

  it('reads the line type before the missed-call text: a landline gets none', async () => {
    const phone = `+441632960${serial++}`;
    providers.messaging.lineTypes.set(phone, 'landline');
    const before = providers.messaging.sent.length;
    const call = await missed(phone);
    expect(providers.messaging.lookedUp).toContain(phone);
    expect(providers.messaging.sent.slice(before).filter((m) => m.to === phone)).toEqual([]);
    expect(call.twiml).toContain('Sorry we missed you.');
    expect(call.twiml).not.toContain('sent you a message');
    const [bridge] = await t.admin<{ error: string | null }>('select error from bridge_calls where id = $1', [
      call.bridgeId,
    ]);
    expect(bridge?.error).toBe('not_mobile');
  });

  it('goes as the approved utility template naming the call once it is configured, falling back to the same words by SMS only when they are not on WhatsApp', async () => {
    const sid = `HX${'a'.repeat(32)}`;
    await setTestSetting(t.db, business, 'comms.approved_templates', {
      missed_call_utility_v2: { approved: true, id: sid },
    });
    try {
      const onWhatsApp = `+447700900${serial++}`;
      await missed(onWhatsApp);
      const [whatsapp] = providers.messaging.sent.filter((m) => m.to === onWhatsApp);
      expect(whatsapp).toMatchObject({ channel: 'whatsapp', template: { id: sid } });
      expect(whatsapp?.body).toMatch(
        /^Hi there, it's Ben from Handy Services\. Sorry I missed your call just now\./,
      );

      const notOnWhatsApp = `+447700900${serial++}`;
      providers.messaging.failNext('whatsapp', notOnWhatsApp, 63003);
      await missed(notOnWhatsApp);
      const sms = providers.messaging.sent.filter((m) => m.to === notOnWhatsApp);
      expect(sms).toEqual([expect.objectContaining({ channel: 'sms', body: whatsapp!.body })]);
    } finally {
      await setTestSetting(t.db, business, 'comms.approved_templates', {});
    }
  });
});
