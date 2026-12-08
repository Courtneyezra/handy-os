/**
 * The wait for Ready (the captain, HAO-711: "ring only after Ready; no tap in 2 minutes is a miss"):
 * a call we place for the office warns it first at emergency priority and rings it only once it taps
 * Ready, by Pushover's Acknowledge (read from the receipt) or the desk's Ring me now. No tap is a
 * miss that tells the customer at once; a heads-up that cannot go, and an immediate call, ring the
 * office as before. Live callers go ahead of a waiting call and hear the busy line when the office
 * is on a call. Everyone is invented, on Ofcom's drama numbers.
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
import { addIdentifier, createParty } from '@handy-os/identity';
import { callAlertWords, sendCallAlert } from './call-alert';
import {
  beginInboundCall,
  onAssigneeAnswered,
  onCustomerDialEnded,
  onInboundDialEnded,
  placeBenCall,
  ringWaitingCall,
  type BridgeDeps,
} from './call-bridge';
import { checkReady, readyCall } from './call-ready';
import { ensureConversation } from './conversations';
import { createFakeProviders } from './providers/fakes';
import { createFakePushProvider, type FakePushProvider } from './providers/pushover';
import { createFakeVoiceProvider, type FakeVoiceProvider } from './providers/voice-fakes';
import { setTestSetting } from './test-settings';

const BASE = 'https://api.handy.example.invalid';
const ORIGIN = 'https://app.handy.example.invalid';
const BEN = '+441632960811';
const SIP = 'sip:office@handy-test.sip.twilio.com';
const POOL = ['+447700900990', '+447700900991'];
const BEN_KEY = 'b'.repeat(30);
const TEST = systemActor('test');

let t: TestDatabase;
let business: SeededBusiness;
let voice: FakeVoiceProvider;
let push: FakePushProvider;
/** Tuesday 12 January 2027, 10:00 UK time: inside call hours, and after everything the seed wrote. */
let now = new Date('2027-01-12T10:00:00Z');
let serial = 300;

const deps = (): BridgeDeps => ({
  publicBaseUrl: BASE,
  now: () => now,
  providers: createFakeProviders(),
  voice,
});
const later = (seconds: number) => {
  now = new Date(now.getTime() + seconds * 1000);
};

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  voice = createFakeVoiceProvider();
  await setTestSetting(t.db, business, 'call.ben_e164', BEN);
  await setTestSetting(t.db, business, 'call.pool_numbers', POOL);
  await setTestSetting(t.db, business, 'call.alert_pushover_keys', [BEN_KEY]);
  await setTestSetting(t.db, business, 'app.public_origin', ORIGIN);
}, 120_000);
afterAll(() => t.close());

/** Each test starts with an idle office, a fresh voice and push, and a clock past every earlier bridge. */
function fresh() {
  // One voice provider all along: its call sids are unique per provider, and a bridge keeps its sid.
  voice.placed.length = 0;
  push = createFakePushProvider();
  later(30 * 60);
}

async function customer(name = 'Robin Example') {
  return withBusiness(t.db, business, async (scope) => {
    const partyId = await createParty(scope, { displayName: name, createdFrom: 'staff', by: TEST });
    await addIdentifier(scope, {
      partyId,
      address: { kind: 'phone_e164', value: `+447700900${serial++}` },
      source: 'staff',
      by: TEST,
    });
    return ensureConversation(scope, partyId, TEST);
  });
}

async function place(options: { immediate?: boolean } = {}) {
  const { conversationId } = await customer();
  const placed = await placeBenCall(
    t.db,
    business,
    { conversationId, runId: `desk:${randomUUID()}:call_now`, ...options },
    deps(),
  );
  if (!placed.ok) throw new Error(JSON.stringify(placed));
  return { bridgeId: placed.bridgeId, conversationId };
}

const bridgeRow = async (id: string) =>
  (
    await t.admin<{ status: string; error: string | null; parent_call_sid: string | null }>(
      'select status, error, parent_call_sid from bridge_calls where id = $1',
      [id],
    )
  )[0]!;
const jobs = async (type: string, bridgeId: string) =>
  t.admin<{ payload: Record<string, unknown>; run_at: Date }>(
    `select payload, run_at from queue.jobs where type = $1 and payload->>'bridgeId' = $2 order by created_at`,
    [type, bridgeId],
  );
const alertKinds = async (bridgeId: string) =>
  (await jobs('call.alert', bridgeId)).map((job) => job.payload.kind);
const sendHeadsUp = (bridgeId: string, provider: FakePushProvider | null = push) =>
  sendCallAlert(t.db, business, { bridgeId, kind: 'office_heads_up' }, { push: provider, now: () => now });
const receiptsOf = async (bridgeId: string) =>
  ((await jobs('call.ready_check', bridgeId)).find((job) => (job.payload.receipts as string[]).length)
    ?.payload.receipts ?? []) as string[];
const readyCheck = (bridgeId: string, receipts: string[], round = 0) =>
  checkReady(t.db, business, { bridgeId, receipts, round }, { push, now: () => now });

describe('a call we place waits for Ready', () => {
  it('rings nobody when placed, sends the heads-up at emergency priority, and rings once after Acknowledge', async () => {
    fresh();
    const { bridgeId } = await place();
    expect(voice.placed).toHaveLength(0);
    expect(await bridgeRow(bridgeId)).toMatchObject({ status: 'ringing_assignee', parent_call_sid: null });
    expect(await alertKinds(bridgeId)).toEqual(['office_heads_up']);

    expect(await sendHeadsUp(bridgeId)).toEqual({ outcome: 'sent', recipients: 1, delivered: 1 });
    expect(push.sent).toHaveLength(1);
    expect(push.sent[0]).toMatchObject({
      userKey: BEN_KEY,
      title: 'Ready to call Robin Example?',
      emergency: { retrySeconds: 30, expireSeconds: 120 },
    });
    expect(push.sent[0]!.body).toContain('Tap Acknowledge when you are ready.');
    const receipts = await receiptsOf(bridgeId);
    expect(receipts).toHaveLength(1);

    // Still waiting a minute in: nobody has tapped, so nothing rings.
    later(60);
    expect(await readyCheck(bridgeId, receipts)).toBe('waiting');
    expect(voice.placed).toHaveLength(0);
    expect((await jobs('call.ready_check', bridgeId)).map((job) => job.payload.round)).toContain(1);

    push.acknowledge(receipts[0]!);
    later(5);
    expect(await readyCheck(bridgeId, receipts, 1)).toBe('ringing');
    expect(push.cancelled).toEqual(receipts);
    expect((await jobs('call.ring', bridgeId)).map((job) => job.payload.via)).toEqual(['ready']);

    // The handset may have a voicemail, so it keeps the 25 s ring even though the office's is 40.
    expect(await ringWaitingCall(t.db, business, { bridgeId, via: 'ready' }, deps())).toBe('rang');
    expect(voice.placed).toHaveLength(1);
    expect(voice.placed[0]).toMatchObject({ to: BEN, timeoutSeconds: 25 });
    expect((await bridgeRow(bridgeId)).parent_call_sid).toBeTruthy();

    // A second Ready, from the button or the queue, rings nothing more.
    expect(await ringWaitingCall(t.db, business, { bridgeId, via: 'button' }, deps())).toBe('gone');
    expect(await readyCall(t.db, business, bridgeId, now)).toBe('not_waiting');
    expect(voice.placed).toHaveLength(1);
  });

  it('rings the softphone for the office ring time, 40 s by default and the setting when set', async () => {
    fresh();
    await setTestSetting(t.db, business, 'call.office_sip', SIP);
    try {
      const first = await place();
      expect(await readyCall(t.db, business, first.bridgeId, now)).toBe('rang');
      await ringWaitingCall(t.db, business, { bridgeId: first.bridgeId, via: 'button' }, deps());
      expect(voice.placed.at(-1)).toMatchObject({ to: SIP, timeoutSeconds: 40, machineDetection: false });

      // Ready twice before the queue runs claims the ring once.
      expect(await readyCall(t.db, business, first.bridgeId, now)).toBe('not_waiting');

      fresh();
      await setTestSetting(t.db, business, 'call.office_ring_seconds', 55);
      const second = await place();
      await readyCall(t.db, business, second.bridgeId, now);
      await ringWaitingCall(t.db, business, { bridgeId: second.bridgeId, via: 'button' }, deps());
      expect(voice.placed.at(-1)).toMatchObject({ timeoutSeconds: 55 });
    } finally {
      await setTestSetting(t.db, business, 'call.office_sip', '');
      await setTestSetting(t.db, business, 'call.office_ring_seconds', 40);
    }
  });

  it('counts no tap in two minutes as a miss: nobody is rung, the customer is told at once, the office gets a Missed push', async () => {
    fresh();
    const { bridgeId } = await place();
    await sendHeadsUp(bridgeId);
    const receipts = await receiptsOf(bridgeId);

    later(119);
    expect(await readyCheck(bridgeId, receipts)).toBe('waiting');
    later(2);
    expect(await readyCheck(bridgeId, receipts, 1)).toBe('missed');
    expect(await ringWaitingCall(t.db, business, { bridgeId, via: 'expired' }, deps())).toBe('missed');

    expect(voice.placed).toHaveLength(0);
    expect(await bridgeRow(bridgeId)).toMatchObject({ status: 'assignee_missed', error: 'no_ready' });
    // A call-now is never retried: the existing fallback tells the customer straight away.
    const [missed] = await jobs('call.ben_missed', bridgeId);
    expect(missed!.run_at.getTime()).toBe(now.getTime());
    expect(await alertKinds(bridgeId)).toEqual(['office_heads_up', 'office_missed']);
    expect(push.cancelled).toEqual(receipts);

    // A tap that arrives after the miss rings nothing.
    push.acknowledge(receipts[0]!);
    expect(await readyCheck(bridgeId, receipts, 2)).toBe('over');
    expect(await readyCall(t.db, business, bridgeId, now)).toBe('not_waiting');
    expect(voice.placed).toHaveLength(0);
    const words = await withBusiness(t.db, business, (scope) =>
      callAlertWords(scope, bridgeId, 'office_missed'),
    );
    expect(words).toMatchObject({ title: 'Missed: Robin Example', urgent: true });
  });

  it('ends the wait even if the heads-up was never sent: the backstop read follows the deadline', async () => {
    fresh();
    const { bridgeId } = await place();
    const [backstop] = await t.admin<{ run_at: Date }>(
      `select run_at from queue.jobs where dedupe_key = $1`,
      [`call.ready_check:${bridgeId}:backstop`],
    );
    expect(backstop!.run_at.getTime()).toBe(now.getTime() + 125_000);
    later(125);
    expect(await readyCheck(bridgeId, [])).toBe('missed');
    expect((await jobs('call.ring', bridgeId)).map((job) => job.payload.via)).toEqual(['expired']);
  });

  it('uses the heads-up length setting', async () => {
    fresh();
    await setTestSetting(t.db, business, 'call.heads_up_seconds', 45);
    try {
      const { bridgeId } = await place();
      await sendHeadsUp(bridgeId);
      expect(push.sent[0]!.emergency).toEqual({ retrySeconds: 30, expireSeconds: 45 });
      later(46);
      expect(await readyCheck(bridgeId, await receiptsOf(bridgeId))).toBe('missed');
    } finally {
      await setTestSetting(t.db, business, 'call.heads_up_seconds', 120);
    }
  });
});

describe('rings at once where Ready cannot be asked', () => {
  it('rings at once with no push provider, with nobody to tell, and when Pushover refuses every key', async () => {
    fresh();
    const none = await place();
    expect(await sendHeadsUp(none.bridgeId, null)).toEqual({ outcome: 'skipped', reason: 'no_provider' });
    expect((await jobs('call.ring', none.bridgeId)).map((job) => job.payload.via)).toEqual(['direct']);
    expect(await ringWaitingCall(t.db, business, { bridgeId: none.bridgeId, via: 'direct' }, deps())).toBe(
      'rang',
    );
    expect(voice.placed).toHaveLength(1);

    fresh();
    push.failFor(BEN_KEY);
    const refused = await place();
    expect(await sendHeadsUp(refused.bridgeId)).toEqual({ outcome: 'skipped', reason: 'unreachable' });
    expect((await jobs('call.ring', refused.bridgeId)).map((job) => job.payload.via)).toEqual(['direct']);

    fresh();
    await setTestSetting(t.db, business, 'call.alert_pushover_keys', []);
    try {
      const nobody = await place();
      expect(await sendHeadsUp(nobody.bridgeId)).toEqual({ outcome: 'skipped', reason: 'no_recipients' });
      expect((await jobs('call.ring', nobody.bridgeId)).map((job) => job.payload.via)).toEqual(['direct']);
    } finally {
      await setTestSetting(t.db, business, 'call.alert_pushover_keys', [BEN_KEY]);
    }
  });

  it('rings an immediate call (an emergency, or Ben’s own click) with no heads-up, and tells the office as before', async () => {
    fresh();
    const { bridgeId } = await place({ immediate: true });
    expect(voice.placed).toHaveLength(1);
    expect(await alertKinds(bridgeId)).toEqual(['office_ringing']);
    expect(await jobs('call.ready_check', bridgeId)).toHaveLength(0);
  });
});

describe('one line at the office', () => {
  it('rings a live caller ahead of a waiting call, and a second call we place is refused while one waits', async () => {
    fresh();
    const waiting = await place();
    const { conversationId } = await customer();
    expect(
      await placeBenCall(t.db, business, { conversationId, runId: `desk:${randomUUID()}:call_now` }, deps()),
    ).toEqual({ ok: false, reason: 'assignee_busy' });

    const live = `+447700900${serial++}`;
    const callSid = `CA${randomUUID().replaceAll('-', '')}`;
    const twiml = await beginInboundCall(
      t.db,
      business,
      { callSid, from: live, to: business.businessPhone },
      deps(),
    );
    expect(twiml).toContain('<Dial');
    expect(twiml).toContain(`timeout="25"`);
    const [inbound] = await t.admin<{ id: string; status: string }>(
      'select id, status from bridge_calls where parent_call_sid = $1',
      [callSid],
    );
    expect(inbound!.status).toBe('ringing_business');
    expect(await alertKinds(inbound!.id)).toEqual(['office_ringing']);
    // Pushover's quiet hours do not hold a live caller's ring back.
    expect(
      (await withBusiness(t.db, business, (scope) => callAlertWords(scope, inbound!.id, 'office_ringing')))
        ?.urgent,
    ).toBe(true);

    // The office is now on a live call: Ready finds the line taken, so the waiting call is a miss.
    expect(await ringWaitingCall(t.db, business, { bridgeId: waiting.bridgeId, via: 'ready' }, deps())).toBe(
      'missed',
    );
    expect(await bridgeRow(waiting.bridgeId)).toMatchObject({
      status: 'assignee_missed',
      error: 'office_busy',
    });
    expect(voice.placed).toHaveLength(0);

    // A second live caller hears the busy line and the office is told, as built.
    const busySid = `CA${randomUUID().replaceAll('-', '')}`;
    const busy = await beginInboundCall(
      t.db,
      business,
      { callSid: busySid, from: `+447700900${serial++}`, to: business.businessPhone },
      deps(),
    );
    expect(busy).not.toContain('<Dial');
    const [second] = await t.admin<{ id: string }>('select id from bridge_calls where parent_call_sid = $1', [
      busySid,
    ]);
    expect(await alertKinds(second!.id)).toEqual(['office_busy']);
  });

  it('a live call nobody takes sends the Missed push once', async () => {
    fresh();
    const callSid = `CA${randomUUID().replaceAll('-', '')}`;
    await beginInboundCall(
      t.db,
      business,
      { callSid, from: `+447700900${serial++}`, to: business.businessPhone },
      deps(),
    );
    const [inbound] = await t.admin<{ id: string }>(
      'select id from bridge_calls where parent_call_sid = $1',
      [callSid],
    );
    const ended = {
      dialStatus: 'no-answer',
      callStatus: 'completed',
      dialCallSid: null,
      durationSeconds: null,
    };
    await onInboundDialEnded(t.db, business, inbound!.id, 'business', ended, deps());
    await onInboundDialEnded(t.db, business, inbound!.id, 'business', ended, deps());
    expect(await alertKinds(inbound!.id)).toEqual(['office_ringing', 'office_missed']);
  });
});

describe('the customer does not answer', () => {
  it('sends the No-answer push, once, for a call we placed', async () => {
    fresh();
    const { bridgeId } = await place({ immediate: true });
    const sid = (await bridgeRow(bridgeId)).parent_call_sid!;
    await onAssigneeAnswered(t.db, business, bridgeId, { answeredBy: 'human', callSid: sid }, deps());
    await onCustomerDialEnded(
      t.db,
      business,
      bridgeId,
      { dialStatus: 'no-answer', callStatus: 'in-progress', dialCallSid: null, durationSeconds: null },
      deps(),
    );
    expect(await bridgeRow(bridgeId)).toMatchObject({ status: 'customer_missed' });
    expect(await alertKinds(bridgeId)).toEqual(['office_ringing', 'customer_no_answer']);
    const words = await withBusiness(t.db, business, (scope) =>
      callAlertWords(scope, bridgeId, 'customer_no_answer'),
    );
    expect(words).toMatchObject({ title: 'No answer: Robin Example', urgent: false });
  });
});
