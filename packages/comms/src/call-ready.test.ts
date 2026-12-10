/**
 * The wait for Ready and the line (the captain, HAO-711: "ring only after Ready; no tap in 2 minutes
 * is a miss", and the approved plan's one line): a call we place for the office warns the handler
 * first at emergency priority and rings only once they tap Ready, by Pushover's Acknowledge (read
 * from the receipt) or the desk's Ring me now. No tap is a miss that tells the customer at once; a
 * heads-up that cannot go, and an immediate call (an emergency, or Ben's own click), ring the office
 * as before. Calls we place wait in one line, oldest first, behind live callers, who hear the busy
 * line when the office is on a call. Everyone is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { takeThread } from '@handy-os/desk';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { addIdentifier, createParty } from '@handy-os/identity';
import { callAlertWords, latestHeadsUp, sendCallAlert } from './call-alert';
import {
  beginInboundCall,
  onAssigneeAnswered,
  onCustomerDialEnded,
  onInboundDialEnded,
  placeBenCall,
  ringWaitingCall,
  type BridgeDeps,
  callNowLive,
  withdrawCallNow,
} from './call-bridge';
import { checkReady, lineCheck, readyCall } from './call-ready';
import { ensureConversation } from './conversations';
import { receiveMessage } from './inbound';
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
const FOUNDER_KEY = 'f'.repeat(30);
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

/** Each test starts with an idle office and a fresh push, on a new working day 10:00 UK time, long past every earlier bridge. */
function fresh() {
  // One voice provider all along: its call sids are unique per provider, and a bridge keeps its sid.
  voice.placed.length = 0;
  push = createFakePushProvider();
  const next = new Date(Date.UTC(2027, 0, 12, 10, 0, 0));
  do {
    next.setTime(
      Math.max(next.getTime(), now.getTime()) +
        24 * 3600 * 1000 -
        (next.getTime() % (24 * 3600 * 1000)) +
        10 * 3600 * 1000,
    );
  } while ([0, 6].includes(next.getUTCDay()));
  now = next;
}

async function customer(name = 'Robin Example') {
  return withBusiness(t.db, business, async (scope) => {
    const partyId = await createParty(scope, { displayName: name, createdFrom: 'staff', by: TEST });
    const phone = `+447700900${serial++}`;
    await addIdentifier(scope, {
      partyId,
      address: { kind: 'phone_e164', value: phone },
      source: 'staff',
      by: TEST,
    });
    return { ...(await ensureConversation(scope, partyId, TEST)), phone };
  });
}

async function place(options: { immediate?: boolean } = {}) {
  // Calls placed in the same instant would be ordered by id, not by who came first.
  later(1);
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
const sendHeadsUp = (bridgeId: string, provider: FakePushProvider | null = push, attempt = 0) =>
  sendCallAlert(
    t.db,
    business,
    { bridgeId, kind: 'office_heads_up', ...(attempt ? { attempt } : {}) },
    { push: provider, now: () => now },
  );
const receiptsOf = async (bridgeId: string, attempt = 0) =>
  ((await jobs('call.ready_check', bridgeId)).find(
    (job) =>
      (job.payload.receipts as string[]).length &&
      ((job.payload.attempt as number | undefined) ?? 0) === attempt,
  )?.payload.receipts ?? []) as string[];
/** When the heads-up's wait ends, as the read of it carries it. */
const untilOf = async (bridgeId: string, attempt = 0) => {
  const reads = (await jobs('call.ready_check', bridgeId)).filter(
    (job) => ((job.payload.attempt as number | undefined) ?? 0) === attempt && job.payload.round === 0,
  );
  return (reads.find((job) => (job.payload.receipts as string[]).length) ?? reads[0])!.payload
    .until as string;
};
const readyCheck = async (bridgeId: string, receipts: string[], round = 0, attempt = 0) =>
  checkReady(
    t.db,
    business,
    { bridgeId, receipts, round, attempt, until: await untilOf(bridgeId, attempt) },
    { push, now: () => now },
  );
const ringVia = async (bridgeId: string) =>
  (await jobs('call.ring', bridgeId)).map((job) => `${job.payload.via}:${job.payload.attempt ?? '-'}`);
const lineCheckAt = (bridgeId: string, round = 0, attempt = 0) =>
  lineCheck(t.db, business, { bridgeId, round, attempt }, { now: () => now });
/** A live inbound call ringing the office; the bridge it opens holds the line. */
async function liveCaller() {
  const callSid = `CA${randomUUID().replaceAll('-', '')}`;
  await beginInboundCall(
    t.db,
    business,
    { callSid, from: `+447700900${serial++}`, to: business.businessPhone },
    deps(),
  );
  const [inbound] = await t.admin<{ id: string }>('select id from bridge_calls where parent_call_sid = $1', [
    callSid,
  ]);
  return inbound!.id;
}
/** A call whose end is never reported stops holding the line after three minutes (ruling 250). */
const endLiveCall = (_id: string) => later(181);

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
    expect(await ringVia(bridgeId)).toEqual(['ready:0']);

    // The handset may have a voicemail, so it keeps the 25 s ring even though the office's is 40.
    expect(await ringWaitingCall(t.db, business, { bridgeId, via: 'ready', attempt: 0 }, deps())).toBe(
      'rang',
    );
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
      await sendHeadsUp(first.bridgeId);
      expect(await readyCall(t.db, business, first.bridgeId, now)).toBe('rang');
      await ringWaitingCall(t.db, business, { bridgeId: first.bridgeId, via: 'button' }, deps());
      expect(voice.placed.at(-1)).toMatchObject({ to: SIP, timeoutSeconds: 40, machineDetection: false });

      // Ready twice before the queue runs claims the ring once.
      expect(await readyCall(t.db, business, first.bridgeId, now)).toBe('not_waiting');

      fresh();
      await setTestSetting(t.db, business, 'call.office_ring_seconds', 55);
      const second = await place();
      await sendHeadsUp(second.bridgeId);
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
    expect(await ringVia(bridgeId)).toEqual(['expired:0']);
    expect(await ringWaitingCall(t.db, business, { bridgeId, via: 'expired', attempt: 0 }, deps())).toBe(
      'missed',
    );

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
      [`call.ready_check:${bridgeId}:0:backstop`],
    );
    // The heads-up's length, 15 s of grace for the push to be sent first, and a second.
    expect(backstop!.run_at.getTime()).toBe(now.getTime() + 136_000);
    later(136);
    expect(await readyCheck(bridgeId, [])).toBe('missed');
    expect(await ringVia(bridgeId)).toEqual(['expired:0']);
  });

  it('uses the heads-up length setting', async () => {
    fresh();
    await setTestSetting(t.db, business, 'call.heads_up_seconds', 45);
    try {
      const { bridgeId } = await place();
      await sendHeadsUp(bridgeId);
      expect(push.sent[0]!.emergency).toEqual({ retrySeconds: 30, expireSeconds: 45 });
      expect(Date.parse(await untilOf(bridgeId))).toBe(now.getTime() + 45_000);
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
    expect(await ringVia(none.bridgeId)).toEqual(['direct:0']);
    expect(await ringWaitingCall(t.db, business, { bridgeId: none.bridgeId, via: 'direct' }, deps())).toBe(
      'rang',
    );
    expect(voice.placed).toHaveLength(1);

    fresh();
    push.failFor(BEN_KEY);
    const refused = await place();
    expect(await sendHeadsUp(refused.bridgeId)).toEqual({ outcome: 'skipped', reason: 'unreachable' });
    expect(await ringVia(refused.bridgeId)).toEqual(['direct:0']);

    fresh();
    await setTestSetting(t.db, business, 'call.alert_pushover_keys', []);
    try {
      const nobody = await place();
      expect(await sendHeadsUp(nobody.bridgeId)).toEqual({ outcome: 'skipped', reason: 'no_recipients' });
      expect(await ringVia(nobody.bridgeId)).toEqual(['direct:0']);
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
  it('rings a live caller ahead of a waiting call; a Ready that finds the line taken steps back and is sent again', async () => {
    fresh();
    const waiting = await place();
    await sendHeadsUp(waiting.bridgeId);
    const receipts = await receiptsOf(waiting.bridgeId);

    const inboundId = await liveCaller();
    const [inbound] = await t.admin<{ status: string }>('select status from bridge_calls where id = $1', [
      inboundId,
    ]);
    // The live caller rings the office although a call we placed is waiting for Ready.
    expect(inbound!.status).toBe('ringing_business');
    expect(await alertKinds(inboundId)).toEqual(['office_ringing']);
    expect(
      (await withBusiness(t.db, business, (scope) => callAlertWords(scope, inboundId, 'office_ringing')))
        ?.urgent,
    ).toBe(true);

    // The handler taps Ready, but the line is taken: the call is not lost, it goes back in line.
    push.acknowledge(receipts[0]!);
    expect(await readyCheck(waiting.bridgeId, receipts)).toBe('ringing');
    expect(
      await ringWaitingCall(t.db, business, { bridgeId: waiting.bridgeId, via: 'ready', attempt: 0 }, deps()),
    ).toBe('stepped_back');
    expect(await bridgeRow(waiting.bridgeId)).toMatchObject({
      status: 'ringing_assignee',
      parent_call_sid: null,
    });
    expect(voice.placed).toHaveLength(0);
    expect((await jobs('call.line_check', waiting.bridgeId)).map((job) => job.payload.attempt)).toEqual([1]);
    // Ring me now on the card says the call is in line, not that it is gone.
    expect(await readyCall(t.db, business, waiting.bridgeId, now)).toBe('in_line');

    // While the live call lasts it keeps waiting; the moment it ends a new heads-up is sent.
    later(5);
    expect(await lineCheckAt(waiting.bridgeId, 0, 1)).toBe('waiting');
    await endLiveCall(inboundId);
    later(5);
    expect(await lineCheckAt(waiting.bridgeId, 1, 1)).toBe('heads_up');
    expect(await alertKinds(waiting.bridgeId)).toEqual(['office_heads_up', 'office_heads_up']);
    expect(await sendHeadsUp(waiting.bridgeId, push, 1)).toMatchObject({ outcome: 'sent' });
    expect(await withBusiness(t.db, business, (scope) => latestHeadsUp(scope, waiting.bridgeId))).toBe(1);
    const again = await receiptsOf(waiting.bridgeId, 1);
    push.acknowledge(again[0]!);
    expect(await readyCheck(waiting.bridgeId, again, 0, 1)).toBe('ringing');
    expect(await ringVia(waiting.bridgeId)).toEqual(['ready:0', 'ready:1']);
    expect(
      await ringWaitingCall(t.db, business, { bridgeId: waiting.bridgeId, via: 'ready', attempt: 1 }, deps()),
    ).toBe('rang');
    expect(voice.placed).toHaveLength(1);
  });

  it('steps a heads-up nobody has tapped back when a live caller takes the line, and sends it again after', async () => {
    fresh();
    const waiting = await place();
    await sendHeadsUp(waiting.bridgeId);
    const receipts = await receiptsOf(waiting.bridgeId);
    const inboundId = await liveCaller();
    later(5);
    expect(await readyCheck(waiting.bridgeId, receipts)).toBe('stepped_back');
    expect(push.cancelled).toEqual(receipts);
    expect(await ringVia(waiting.bridgeId)).toEqual(['back:0']);
    expect(
      await ringWaitingCall(t.db, business, { bridgeId: waiting.bridgeId, via: 'back', attempt: 0 }, deps()),
    ).toBe('stepped_back');
    await endLiveCall(inboundId);
    later(5);
    expect(await lineCheckAt(waiting.bridgeId, 0, 1)).toBe('heads_up');
  });

  it('puts a second call we place in line behind the first, which keeps its turn', async () => {
    fresh();
    const first = await place();
    const second = await place();
    // The second was placed, not refused as busy; only the oldest has a heads-up.
    expect(await alertKinds(first.bridgeId)).toEqual(['office_heads_up']);
    expect(await alertKinds(second.bridgeId)).toEqual([]);
    expect((await jobs('call.line_check', second.bridgeId)).map((job) => job.payload.attempt)).toEqual([0]);

    // Ring me now on the one behind says it is in line and rings nothing.
    expect(await readyCall(t.db, business, second.bridgeId, now)).toBe('in_line');
    later(5);
    expect(await lineCheckAt(second.bridgeId)).toBe('waiting');
    // The first one's turn: it is rung, and the second keeps waiting behind its live call.
    await sendHeadsUp(first.bridgeId);
    expect(await readyCall(t.db, business, first.bridgeId, now)).toBe('rang');
    expect(
      await ringWaitingCall(t.db, business, { bridgeId: first.bridgeId, via: 'button', attempt: 0 }, deps()),
    ).toBe('rang');
    later(5);
    expect(await lineCheckAt(second.bridgeId, 1)).toBe('waiting');

    // The first call ends: the second's turn comes and its heads-up goes.
    endLiveCall(first.bridgeId);
    later(5);
    expect(await lineCheckAt(second.bridgeId, 2)).toBe('heads_up');
    expect(await alertKinds(second.bridgeId)).toEqual(['office_heads_up']);
  });

  it('tells the customer once, two minutes in, and ends the line’s wait as a miss after ten', async () => {
    fresh();
    const first = await place();
    const second = await place();
    later(100);
    expect(await lineCheckAt(second.bridgeId, 1)).toBe('waiting');
    expect(await jobs('call.line_notice', second.bridgeId)).toHaveLength(0);
    later(25);
    expect(await lineCheckAt(second.bridgeId, 2)).toBe('waiting');
    expect(await lineCheckAt(second.bridgeId, 3)).toBe('waiting');
    expect(await jobs('call.line_notice', second.bridgeId)).toHaveLength(1);

    later(8 * 60);
    expect(await lineCheckAt(second.bridgeId, 4)).toBe('missed');
    expect(await ringVia(second.bridgeId)).toEqual(['expired:-']);
    expect(await ringWaitingCall(t.db, business, { bridgeId: second.bridgeId, via: 'expired' }, deps())).toBe(
      'missed',
    );
    expect(await bridgeRow(second.bridgeId)).toMatchObject({ status: 'assignee_missed', error: 'no_ready' });
    expect(await jobs('call.ben_missed', second.bridgeId)).toHaveLength(1);
    // The first was never rung, and keeps waiting on its own heads-up.
    expect(await bridgeRow(first.bridgeId)).toMatchObject({ status: 'ringing_assignee' });
  });

  it('rings an emergency at once even while a heads-up waits, and refuses it only for a live call', async () => {
    fresh();
    await place();
    const { conversationId } = await customer();
    const urgent = await placeBenCall(
      t.db,
      business,
      { conversationId, runId: `emergency:${randomUUID()}:call_now`, immediate: true },
      deps(),
    );
    expect(urgent).toMatchObject({ ok: true });
    expect(voice.placed).toHaveLength(1);

    // The office is now ringing for it: a second immediate call finds the line busy.
    const other = await customer();
    expect(
      await placeBenCall(
        t.db,
        business,
        { conversationId: other.conversationId, runId: `desk:${randomUUID()}:call_now`, immediate: true },
        deps(),
      ),
    ).toEqual({ ok: false, reason: 'assignee_busy' });
  });

  const writeDuringWait = async (phone: string, body: string) => {
    later(10);
    await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: phone,
        to: business.businessPhone,
        body,
        providerMessageId: randomUUID(),
      },
      { now: () => now },
    );
  };

  it.each(['ok, thanks', 'It is the mixer tap in the kitchen, dripping from the spout'])(
    'still rings a call whose customer wrote "%s" during the wait (the captain, HAO-717 review)',
    async (body) => {
      fresh();
      const { conversationId, phone } = await customer();
      const placed = await placeBenCall(
        t.db,
        business,
        { conversationId, runId: `desk:${randomUUID()}:call_now` },
        deps(),
      );
      if (!placed.ok) throw new Error('not placed');
      await writeDuringWait(phone, body);
      expect(
        await ringWaitingCall(
          t.db,
          business,
          { bridgeId: placed.bridgeId, via: 'ready', attempt: 0 },
          deps(),
        ),
      ).toBe('rang');
    },
  );

  it('ends a waiting call the desk withdrew: the heads-up is cleared and no unconnected line follows', async () => {
    fresh();
    const { conversationId } = await customer();
    const placed = await placeBenCall(
      t.db,
      business,
      { conversationId, runId: `desk:${randomUUID()}:call_now` },
      deps(),
    );
    if (!placed.ok) throw new Error('not placed');
    await sendHeadsUp(placed.bridgeId);
    const receipts = await receiptsOf(placed.bridgeId);
    later(10);
    expect(await callNowLive(t.db, business, placed.bridgeId)).toBe(true);
    expect(await withdrawCallNow(t.db, business, placed.bridgeId, now)).toBe(true);
    expect(await callNowLive(t.db, business, placed.bridgeId)).toBe(false);
    expect(await readyCheck(placed.bridgeId, receipts)).toBe('over');
    expect(push.cancelled).toEqual(receipts);
    expect(await bridgeRow(placed.bridgeId)).toMatchObject({ status: 'refused', error: 'withdrawn' });
    // Their own message is the one the desk answers: no couldn't-get-to-the-phone line.
    expect(await jobs('call.ben_missed', placed.bridgeId)).toHaveLength(0);
    // A late tap rings nothing.
    expect(
      await ringWaitingCall(t.db, business, { bridgeId: placed.bridgeId, via: 'button', attempt: 0 }, deps()),
    ).toBe('gone');
    expect(voice.placed).toHaveLength(0);
  });

  it('refuses the ring of a call whose conversation a person has taken over, and tells the customer', async () => {
    fresh();
    const { conversationId } = await customer();
    const placed = await placeBenCall(
      t.db,
      business,
      { conversationId, runId: `desk:${randomUUID()}:call_now` },
      deps(),
    );
    if (!placed.ok) throw new Error('not placed');
    later(10);
    await withBusiness(t.db, business, (scope) =>
      takeThread(scope, {
        conversationId,
        by: `party:${business.parties.operator}`,
        idempotencyKey: `takeover:${randomUUID()}`,
        at: now,
      }),
    );
    expect(
      await ringWaitingCall(t.db, business, { bridgeId: placed.bridgeId, via: 'ready', attempt: 0 }, deps()),
    ).toBe('refused');
    expect(voice.placed).toHaveLength(0);
    expect(await bridgeRow(placed.bridgeId)).toMatchObject({ status: 'refused', error: 'superseded' });
    // A call-now falls back at once when it is refused.
    expect(await jobs('call.ben_missed', placed.bridgeId)).toHaveLength(1);
  });

  it('makes a ring that cannot be placed a miss the customer is told of, and so for no voice provider', async () => {
    fresh();
    const failing = await place();
    voice.failNext();
    expect(
      await ringWaitingCall(
        t.db,
        business,
        { bridgeId: failing.bridgeId, via: 'button', attempt: 0 },
        deps(),
      ),
    ).toBe('failed');
    expect(await bridgeRow(failing.bridgeId)).toMatchObject({ status: 'failed', error: 'dial_failed' });
    expect(await jobs('call.ben_missed', failing.bridgeId)).toHaveLength(1);
    expect(await alertKinds(failing.bridgeId)).toContain('office_missed');

    fresh();
    const noVoice = await place();
    expect(
      await ringWaitingCall(
        t.db,
        business,
        { bridgeId: noVoice.bridgeId, via: 'ready', attempt: 0 },
        {
          publicBaseUrl: BASE,
          now: () => now,
        },
      ),
    ).toBe('missed');
    expect(await bridgeRow(noVoice.bridgeId)).toMatchObject({
      status: 'assignee_missed',
      error: 'dial_failed',
    });
    expect(await jobs('call.ben_missed', noVoice.bridgeId)).toHaveLength(1);
  });

  it('keeps the busy line for a second live caller', async () => {
    fresh();
    await liveCaller();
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
    expect(words).toMatchObject({ title: 'No answer: Robin Example', urgent: true });
  });
});

describe('the heads-up alarms the handler alone', () => {
  it('sends the emergency heads-up to the first key, a normal copy to the rest, and counts only the handler’s tap', async () => {
    fresh();
    await setTestSetting(t.db, business, 'call.alert_pushover_keys', [BEN_KEY, FOUNDER_KEY]);
    try {
      const { bridgeId } = await place();
      expect(await sendHeadsUp(bridgeId)).toEqual({ outcome: 'sent', recipients: 2, delivered: 2 });
      const handler = push.sent.find((m) => m.userKey === BEN_KEY)!;
      const other = push.sent.find((m) => m.userKey === FOUNDER_KEY)!;
      expect(handler.emergency).toEqual({ retrySeconds: 30, expireSeconds: 120 });
      expect(other.emergency).toBeUndefined();
      // Normal level: silent in the recipient's quiet hours.
      expect(other.urgent).toBe(false);
      expect(other.title).toBe('About to call Robin Example');
      expect(other.body).not.toContain('Acknowledge');
      // Only the handler's receipt is read for Ready.
      expect(await receiptsOf(bridgeId)).toHaveLength(1);
    } finally {
      await setTestSetting(t.db, business, 'call.alert_pushover_keys', [BEN_KEY]);
    }
  });

  it('rings at once when the handler’s key is refused, even if another recipient was reached', async () => {
    fresh();
    await setTestSetting(t.db, business, 'call.alert_pushover_keys', [BEN_KEY, FOUNDER_KEY]);
    try {
      push.failFor(BEN_KEY);
      const { bridgeId } = await place();
      expect(await sendHeadsUp(bridgeId)).toEqual({ outcome: 'skipped', reason: 'unreachable' });
      expect(await ringVia(bridgeId)).toEqual(['direct:0']);
    } finally {
      await setTestSetting(t.db, business, 'call.alert_pushover_keys', [BEN_KEY]);
    }
  });
});

describe('what the pushes say', () => {
  it('says the first miss of a booked callback is tried again, and claims nothing else about the customer', async () => {
    fresh();
    const { conversationId } = await customer();
    const callback = await placeBenCall(
      t.db,
      business,
      { conversationId, runId: `callback:${randomUUID()}` },
      deps(),
    );
    if (!callback.ok) throw new Error('not placed');
    const missed = await withBusiness(t.db, business, (scope) =>
      callAlertWords(scope, callback.bridgeId, 'office_missed'),
    );
    expect(missed!.body).toContain('Nobody took the call. It is tried again in five minutes.');
    const now1 = await place();
    const callNow = await withBusiness(t.db, business, (scope) =>
      callAlertWords(scope, now1.bridgeId, 'office_missed'),
    );
    expect(callNow!.body).toContain('Nobody took the call.');
    expect(callNow!.body).not.toContain('tried again');
    expect(callNow!.body).not.toContain('been told');
    const noAnswer = await withBusiness(t.db, business, (scope) =>
      callAlertWords(scope, now1.bridgeId, 'customer_no_answer'),
    );
    expect(noAnswer!.body).not.toContain('been told');
  });
});
