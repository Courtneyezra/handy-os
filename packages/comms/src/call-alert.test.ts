/**
 * The call alert (the founder, 23 Nov 2026): a push to the office in place of a whisper. What it
 * says for each kind of call, who it goes to, that it is sent once, and that its words are kept
 * nowhere here. Everyone is invented, on Ofcom's drama numbers.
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
import { raiseException } from '@handy-os/desk';
import { callAlertWords, sendCallAlert } from './call-alert';
import { beginInboundCall, onInboundDialEnded, type BridgeDeps } from './call-bridge';
import { receiveMessage } from './inbound';
import { createFakeProviders } from './providers/fakes';
import { createFakePushProvider } from './providers/pushover';
import { setTestSetting } from './test-settings';

const BASE = 'https://api.handy.example.invalid';
const ORIGIN = 'https://app.handy.example.invalid';
const BEN = '+441632960811';
/** Two invented Pushover user keys: Ben's and the founder's. */
const BEN_KEY = 'b'.repeat(30);
const FOUNDER_KEY = 'f'.repeat(30);
/** Tuesday 12 January 2027, 10:00 UK time: inside call hours, and after everything the seed wrote. */
let now = new Date('2027-01-12T10:00:00Z');

let t: TestDatabase;
let business: SeededBusiness;
let other: SeededBusiness;
let serial = 700;

beforeAll(async () => {
  t = await createTestDatabase();
  const seeded = await seedTestBusinesses(t.db);
  business = seeded.first;
  other = seeded.second;
  await setTestSetting(t.db, business, 'call.ben_e164', BEN);
  await setTestSetting(t.db, business, 'app.public_origin', ORIGIN);
}, 120_000);
afterAll(() => t.close());

const providers = createFakeProviders();
const deps = (): BridgeDeps => ({ publicBaseUrl: BASE, now: () => now, providers });
const mobile = () => `+447700900${serial++}`;

/** One inbound call, left as the test asks: still ringing, or ended unanswered. */
async function ring(from: string, end = true) {
  const callSid = `CA${randomUUID().replaceAll('-', '')}`;
  await beginInboundCall(t.db, business, { callSid, from, to: business.businessPhone }, deps());
  const [bridge] = await t.admin<{ id: string; status: string; conversation_id: string }>(
    'select id, status, conversation_id from bridge_calls where parent_call_sid = $1',
    [callSid],
  );
  if (end && bridge!.status.startsWith('ringing_'))
    await onInboundDialEnded(
      t.db,
      business,
      bridge!.id,
      bridge!.status === 'ringing_assignee' ? 'assignee' : 'business',
      { dialStatus: 'no-answer', callStatus: 'completed', dialCallSid: null, durationSeconds: null },
      deps(),
    );
  now = new Date(now.getTime() + 5 * 60_000);
  return bridge!;
}
const words = (bridgeId: string, kind: Parameters<typeof callAlertWords>[2]) =>
  withBusiness(t.db, business, (scope) => callAlertWords(scope, bridgeId, kind));
const said = (phone: string, body: string) =>
  receiveMessage(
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

describe('what a call alert says', () => {
  it('names a caller nobody knows as a new caller, with no job, and links to the desk', async () => {
    const call = await ring(mobile());
    // The miss raised their one card, which is where the link opens them.
    const [card] = await t.admin<{ id: string }>(
      'select id from exceptions where conversation_id = $1 and resolved_at is null',
      [call.conversation_id],
    );
    expect(await words(call.id, 'office_ringing')).toEqual({
      title: 'Call: New caller',
      body: 'No job on record',
      url: `${ORIGIN}/desk/item/${card!.id}`,
      urlTitle: 'Open on the desk',
      urgent: false,
    });
  });

  it('gives the name, the job in one line, where it has got to, the last message and the job’s page', async () => {
    await said(
      business.customerPhone,
      'Morning, is Thursday still on?\nThe tap is   dripping worse than it was.',
    );
    const call = await ring(business.customerPhone);
    const alert = await words(call.id, 'handyman_missed');
    expect(alert).toEqual({
      title: 'Test missed a call: Test Customer',
      body: [
        'Fix the dripping kitchen tap, Nottingham NG1',
        'Being scoped',
        'Last message: "Morning, is Thursday still on? The tap is dripping worse than it was."',
        'The call did not come to the office.',
      ].join('\n'),
      url: `${ORIGIN}/jobs/${business.jobId}`,
      urlTitle: 'Open on the desk',
      urgent: true,
    });
    // No phone number, and never the door: the area is the town and the outward half of the postcode.
    expect(JSON.stringify(alert)).not.toMatch(/\+44|1 Test Street|NG1 1AA/);
    // The same call as the office would be told of it while its own phone rang.
    expect((await words(call.id, 'office_ringing'))?.title).toBe('Call: Test Customer');
  });

  it('cuts a long last message short, says a withheld number is one, and tells a busy line plainly', async () => {
    const phone = mobile();
    await said(phone, `Hi, ${'please can you come and look at the fence '.repeat(12)}`);
    const call = await ring(phone);
    const long = await words(call.id, 'office_busy');
    const quoted = /Last message: "(.*)"$/m.exec(long!.body)![1]!;
    expect(quoted.length).toBeLessThanOrEqual(240);
    expect(quoted.endsWith('…')).toBe(true);

    const withheld = await words((await ring('anonymous')).id, 'office_busy');
    expect(withheld).toMatchObject({
      title: 'Line busy: Withheld number rang',
      body: 'No job on record\nThey were told we will ring back.',
      urgent: true,
    });
  });

  it('opens the desk itself when there is no job and no card, leaves the link out without an origin, and sees no other business’s call', async () => {
    const call = await ring(mobile(), false);
    expect((await words(call.id, 'office_ringing'))?.url).toBe(`${ORIGIN}/desk`);
    await setTestSetting(t.db, business, 'app.public_origin', '');
    try {
      const bare = await words(call.id, 'office_ringing');
      expect(bare).not.toHaveProperty('url');
      expect(bare).not.toHaveProperty('urlTitle');
    } finally {
      await setTestSetting(t.db, business, 'app.public_origin', ORIGIN);
    }
    expect(
      await withBusiness(t.db, other, (scope) => callAlertWords(scope, call.id, 'office_ringing')),
    ).toBeNull();
    await onInboundDialEnded(
      t.db,
      business,
      call.id,
      'business',
      { dialStatus: 'no-answer', callStatus: 'completed', dialCallSid: null, durationSeconds: null },
      deps(),
    );
  });
});

describe('the chat before a call (HAO-503 H6)', () => {
  const threadCard = (bridgeId: string) =>
    t.admin<{ reason: string; conversation_id: string }>(
      `select reason, conversation_id from exceptions where public_key = $1 and resolved_at is null`,
      [`call_thread:${bridgeId}`],
    );

  it('puts the chat so far in the ringing alert, oldest first, the customer and us told apart', async () => {
    const phone = mobile();
    await said(phone, 'My fence panel blew down in the wind.');
    now = new Date(now.getTime() + 60_000);
    await said(phone, 'It is about two metres wide, can you come Thursday?');
    const call = await ring(phone, false);
    const alert = await words(call.id, 'office_ringing');
    expect(alert!.body).toContain(
      [
        'Chat so far:',
        'Customer: My fence panel blew down in the wind.',
        'Customer: It is about two metres wide, can you come Thursday?',
      ].join('\n'),
    );
    expect(alert!.body.length).toBeLessThanOrEqual(1024);
  });

  it('keeps the newest messages when the chat is too long for a push', async () => {
    const phone = mobile();
    for (let i = 1; i <= 8; i++) {
      await said(phone, `Message ${i}: ${'x'.repeat(150)}`);
      now = new Date(now.getTime() + 1_000);
    }
    const call = await ring(phone, false);
    const body = (await words(call.id, 'office_ringing'))!.body;
    expect(body.length).toBeLessThanOrEqual(1024);
    expect(body).toContain('Message 8:');
    expect(body).not.toContain('Message 1:');
  });

  it('raises one card with the chat for the call, and none for a caller with no chat', async () => {
    const phone = mobile();
    await said(phone, 'Can you look at a leaking gutter?');
    const call = await ring(phone, false);
    expect(await threadCard(call.id)).toEqual([
      { reason: 'call_thread', conversation_id: call.conversation_id },
    ]);
    const stranger = await ring(mobile(), false);
    expect(await threadCard(stranger.id)).toEqual([]);
  });
});

describe('sending a call alert', () => {
  const alertEvents = (bridgeId: string) =>
    t.admin<{ payload: Record<string, unknown>; actor: string }>(
      `select payload, actor from events where subject_id = $1 and type = 'call.alert_sent'`,
      [bridgeId],
    );

  it('does nothing with no provider, and nothing with nobody to tell', async () => {
    const call = await ring(mobile());
    const alert = { bridgeId: call.id, kind: 'office_ringing' as const };
    expect(await sendCallAlert(t.db, business, alert, {})).toEqual({
      outcome: 'skipped',
      reason: 'no_provider',
    });
    const push = createFakePushProvider();
    expect(await sendCallAlert(t.db, business, alert, { push })).toEqual({
      outcome: 'skipped',
      reason: 'no_recipients',
    });
    expect(push.sent).toEqual([]);
    expect(await alertEvents(call.id)).toEqual([]);
  });

  it('pushes to Ben and the founder once, and records ids and counts only', async () => {
    await setTestSetting(t.db, business, 'call.alert_pushover_keys', [BEN_KEY, FOUNDER_KEY]);
    const phone = mobile();
    await said(phone, 'Can you fit a cat flap?');
    const call = await ring(phone);
    // A card raised since puts the newest one behind the link.
    await withBusiness(t.db, business, (scope) =>
      raiseException(scope, {
        kind: 'held',
        reason: 'call_back_now',
        context: {},
        key: `call_back_now:test:${call.id}`,
        jobId: null,
        conversationId: call.conversation_id,
        by: systemActor('test'),
        at: now,
      }),
    );
    const push = createFakePushProvider();
    const alert = { bridgeId: call.id, kind: 'office_busy' as const };
    expect(await sendCallAlert(t.db, business, alert, { push, now: () => now })).toEqual({
      outcome: 'sent',
      recipients: 2,
      delivered: 2,
    });
    expect(push.sent.map((sent) => sent.userKey)).toEqual([BEN_KEY, FOUNDER_KEY]);
    expect(push.sent[0]).toMatchObject({
      title: 'Line busy: New caller rang',
      body: expect.stringContaining('Last message: "Can you fit a cat flap?"'),
      url: expect.stringMatching(new RegExp(`^${ORIGIN}/desk/item/[0-9a-f-]{36}$`)),
      urgent: true,
    });
    // The event cannot be erased, so it holds no words, name or number.
    expect(await alertEvents(call.id)).toEqual([
      { payload: { kind: 'office_busy', recipients: 2, delivered: 2 }, actor: 'system:call_alert' },
    ]);
    // The queue may run it again: nothing more is sent.
    expect(await sendCallAlert(t.db, business, alert, { push })).toEqual({
      outcome: 'skipped',
      reason: 'already_sent',
    });
    expect(push.sent).toHaveLength(2);
    // A different kind for the same call is its own alert.
    expect(
      (await sendCallAlert(t.db, business, { ...alert, kind: 'office_ringing' }, { push })).outcome,
    ).toBe('sent');
    expect(push.sent).toHaveLength(4);
  });

  it('counts a recipient the provider refused, and is tried again only when it reached nobody', async () => {
    const call = await ring(mobile());
    const one = createFakePushProvider();
    one.failFor(FOUNDER_KEY);
    expect(
      await sendCallAlert(t.db, business, { bridgeId: call.id, kind: 'office_ringing' }, { push: one }),
    ).toEqual({ outcome: 'sent', recipients: 2, delivered: 1 });
    expect((await alertEvents(call.id)).map((event) => event.payload)).toEqual([
      { kind: 'office_ringing', recipients: 2, delivered: 1 },
    ]);

    const next = await ring(mobile());
    const none = createFakePushProvider();
    none.failFor(BEN_KEY);
    none.failFor(FOUNDER_KEY);
    await expect(
      sendCallAlert(t.db, business, { bridgeId: next.id, kind: 'office_ringing' }, { push: none }),
    ).rejects.toThrow('the call alert reached nobody');
    expect(await alertEvents(next.id)).toEqual([]);
    // The retry, with the provider back, sends it.
    const back = createFakePushProvider();
    expect(
      (await sendCallAlert(t.db, business, { bridgeId: next.id, kind: 'office_ringing' }, { push: back }))
        .outcome,
    ).toBe('sent');
    expect(back.sent).toHaveLength(2);
  });

  it('skips a bridge that is not there', async () => {
    const push = createFakePushProvider();
    expect(
      await sendCallAlert(t.db, business, { bridgeId: randomUUID(), kind: 'office_ringing' }, { push }),
    ).toEqual({ outcome: 'skipped', reason: 'no_bridge' });
  });
});
