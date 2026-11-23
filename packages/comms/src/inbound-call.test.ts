/**
 * A customer rings the business number (the captain, 26 Oct 2026): Ben is screened like the assignee,
 * hearing who is calling before he presses 1, so his voicemail is a miss; a missed call leaves Ben one
 * card; a stop covers messages, not their call; outside call hours nobody is rung, the caller is told
 * when we ring back and a morning call task is raised; a withheld caller's call has somewhere to land.
 * With `call.new_caller_screen` at `direct` the office is joined to a new caller as soon as it answers.
 * Everyone is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exceptionKey, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { listOpenExceptions, openEnquiryJob } from '@handy-os/desk';
import {
  beginInboundCall,
  onBridgeAccepted,
  onBridgeWhisper,
  onCustomerAnswered,
  onInboundDialEnded,
  onOfficeAnswered,
  type BridgeDeps,
} from './call-bridge';
import { receiveMessage } from './inbound';
import { createFakeProviders, type FakeProviders } from './providers/fakes';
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
const ended = (dialStatus: string) => ({ dialStatus, dialCallSid: null, durationSeconds: 20 });

describe('Ben on an inbound call', () => {
  it('is screened: he hears who is calling and presses 1, and only then is the call his', async () => {
    now = OPEN;
    const call = await ring(mobile());
    // The caller hears the notice; Ben's leg is fetched for his screen, with no answered callback.
    expect(call.twiml).toContain(`>${BEN}</Number>`);
    expect(call.twiml).toContain(`/bridge/${call.bridge.id}/whisper`);
    expect(call.twiml).not.toContain('/direct');
    expect(call.twiml).not.toContain('statusCallback=');
    const screen = await onBridgeWhisper(t.db, business, call.bridge.id, deps());
    expect(screen).toContain('<Gather');
    expect(said(screen)).toMatch(/call from a customer\./);
    expect(said(screen)).toContain('Press 1 to connect.');
    // No call task by default (the founder’s decision of 18 Nov 2026): nothing is on Ben's list while his phone rings.
    await onCustomerAnswered(
      t.db,
      business,
      call.bridge.id,
      { callStatus: 'in-progress', callSid: null, durationSeconds: null },
      deps(),
    );
    expect(await status(call.bridge.id)).toBe('ringing_business');
    expect(await openCards(call.bridge.conversation_id)).toEqual([]);
    await onBridgeAccepted(t.db, business, call.bridge.id, '1', deps());
    expect(await status(call.bridge.id)).toBe('connected');
    expect(await openCards(call.bridge.conversation_id)).toEqual([]);
    await onInboundDialEnded(t.db, business, call.bridge.id, 'business', ended('completed'), deps());
    expect(await status(call.bridge.id)).toBe('completed');
  });

  it('treats his voicemail picking up as a miss: one card, the voicemail prompt, nothing else', async () => {
    now = OPEN;
    const phone = mobile();
    const call = await ring(phone);
    // Answered by his voicemail: the screen lapsed with no 1, so the dial ends "completed".
    const missed = await onInboundDialEnded(
      t.db,
      business,
      call.bridge.id,
      'business',
      ended('completed'),
      deps(),
    );
    expect(await status(call.bridge.id)).toBe('missed');
    expect(said(missed)).toContain('Sorry we missed you.');
    expect(missed).toContain('<Record ');
    // A new caller's one card is "Call back now.": no call task is raised by default (the founder’s decision of 18 Nov 2026).
    expect((await openCards(call.bridge.conversation_id)).map((c) => c.reason)).toEqual(['call_back_now']);
  });

  it('closes "Call back now." when the caller rings again and Ben takes the call', async () => {
    now = OPEN;
    const phone = mobile();
    const first = await ring(phone);
    await onInboundDialEnded(t.db, business, first.bridge.id, 'business', ended('no-answer'), deps());
    expect((await openCards(first.bridge.conversation_id)).map((c) => c.reason)).toEqual(['call_back_now']);
    now = new Date(now.getTime() + 10 * 60_000);
    const again = await ring(phone);
    expect(again.bridge.conversation_id).toBe(first.bridge.conversation_id);
    // Ringing is not speaking: the card stands until he has the caller.
    expect((await openCards(first.bridge.conversation_id)).map((c) => c.reason)).toEqual(['call_back_now']);
    await onBridgeAccepted(t.db, business, again.bridge.id, '1', deps());
    expect(await status(again.bridge.id)).toBe('connected');
    expect(await openCards(first.bridge.conversation_id)).toEqual([]);
    await onInboundDialEnded(t.db, business, again.bridge.id, 'business', ended('completed'), deps());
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
    await onInboundDialEnded(t.db, business, call.bridge.id, 'business', ended('no-answer'), deps());
    const reasons = (await openCards(call.bridge.conversation_id)).map((c) => c.reason);
    expect(reasons.filter((r) => r.startsWith('call_'))).toEqual(['call_back_now']);
    // Their WhatsApp window is open: Ben's own words go, once.
    expect(sentTo(phone).map((m) => m.body)).toContain(
      'Sorry we missed your call, when suits for a call back? Or send us some photos or a quick video here.',
    );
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
  it.each([true, false])('rings nobody and raises the morning task with call-first=%s', async (enabled) => {
    await setTestSetting(t.db, business, 'call.first_enabled', enabled, now);
    now = SATURDAY_NIGHT;
    const call = await ring(mobile());
    expect(call.bridge.status).toBe('missed');
    expect(call.twiml).not.toContain('<Dial');
    expect(said(call.twiml)).toContain("We're closed now, we'll ring you back on Monday from 8am.");
    expect(call.twiml).toContain('<Record ');
    await onInboundDialEnded(t.db, business, call.bridge.id, 'business', ended('completed'), deps());
    const cards = await openCards(call.bridge.conversation_id);
    expect(cards.map((c) => c.reason)).toEqual(['call_task']);
    expect(cards[0]).toMatchObject({ key: exceptionKey.callTask(call.bridge.conversation_id!) });
    await setTestSetting(t.db, business, 'call.first_enabled', true, now);
  });

  it('rings the office at any hour when call.inbound_hours is always', async () => {
    await setTestSetting(t.db, business, 'call.inbound_hours', 'always', now);
    now = SATURDAY_NIGHT;
    const call = await ring(mobile());
    expect(call.bridge.status).toBe('ringing_business');
    expect(call.twiml).toContain('<Dial');
    expect(said(call.twiml)).not.toContain("We're closed now");
    await setTestSetting(t.db, business, 'call.inbound_hours', 'office', now);
  });

  it('says the captain’s words when the next morning is tomorrow, and gives a known job its call task too', async () => {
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
    expect(said(call.twiml)).toContain("We're closed now, we'll ring you back from 8am.");
    const reasons = (await openCards(call.bridge.conversation_id)).map((c) => c.reason);
    expect(reasons).toContain('call_task');
    expect(reasons).not.toContain('call_back_now');
  });
});

describe('a withheld number', () => {
  it('lands on a party of its own: Ben hears it is withheld, and a miss takes a voicemail and his card', async () => {
    now = OPEN;
    const before = providers.messaging.sent.length;
    const call = await ring('anonymous');
    expect(call.bridge.customer_party_id).not.toBeNull();
    expect(call.bridge.conversation_id).not.toBeNull();
    const screen = await onBridgeWhisper(t.db, business, call.bridge.id, deps());
    expect(said(screen)).toContain('call from a withheld number');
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
    await onBridgeAccepted(t.db, business, call.bridge.id, '1', deps());
    await onInboundDialEnded(t.db, business, call.bridge.id, 'business', ended('completed'), deps());
    const reasons = (await openCards(call.bridge.conversation_id)).map((c) => c.reason);
    expect(reasons).toContain('withheld_call');
    expect(reasons).not.toContain('call_task');
  });
});

describe('call.new_caller_screen at direct', () => {
  const NOTICE = 'This call is recorded so it can be kept on the job.';
  const direct = (value: 'screen' | 'direct') =>
    setTestSetting(t.db, business, 'call.new_caller_screen', value, now);
  const withJob = async (phone: string) => {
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
  };

  it('joins the office to a new caller on answer: no whisper, no key, the call task cleared', async () => {
    now = OPEN;
    await direct('direct');
    try {
      const call = await ring(mobile());
      // The caller hears the notice exactly as before; the office leg fetches no whisper.
      expect(said(call.twiml)).toBe(NOTICE);
      expect(call.twiml).toContain(`>${BEN}</Number>`);
      expect(call.twiml).toContain(
        `<Number url="${BASE}/webhooks/twilio/${business.businessId}/bridge/${call.bridge.id}/direct"`,
      );
      expect(call.twiml).not.toContain('/whisper');
      expect(call.twiml).toContain('record="record-from-answer-dual"');
      expect(await status(call.bridge.id)).toBe('ringing_business');
      expect(await openCards(call.bridge.conversation_id)).toEqual([]);
      // The office answers: connected at once, hearing only the notice.
      const answered = await onOfficeAnswered(t.db, business, call.bridge.id, deps());
      expect(answered).not.toContain('<Gather');
      expect(answered).not.toContain('<Hangup');
      expect(said(answered)).toBe(NOTICE);
      expect(await status(call.bridge.id)).toBe('connected');
      expect(await openCards(call.bridge.conversation_id)).toEqual([]);
      // A repeated fetch changes nothing.
      expect(await onOfficeAnswered(t.db, business, call.bridge.id, deps())).toBe(answered);
      expect(await status(call.bridge.id)).toBe('connected');
      await onInboundDialEnded(t.db, business, call.bridge.id, 'business', ended('completed'), deps());
      expect(await status(call.bridge.id)).toBe('completed');
      // The call is over: its leg is hung up, not joined again.
      expect(await onOfficeAnswered(t.db, business, call.bridge.id, deps())).toContain('<Hangup/>');
    } finally {
      await direct('screen');
    }
  });

  it('still screens a known customer with a job: who and what, and a press of 1', async () => {
    now = OPEN;
    await direct('direct');
    try {
      const phone = mobile();
      await withJob(phone);
      const call = await ring(phone);
      expect(call.twiml).toContain(`/bridge/${call.bridge.id}/whisper`);
      expect(call.twiml).not.toContain('/direct');
      const screen = await onBridgeWhisper(t.db, business, call.bridge.id, deps());
      expect(screen).toContain('<Gather');
      expect(said(screen)).toContain('about a new enquiry');
      expect(said(screen)).toContain('Press 1 to connect.');
      expect(await status(call.bridge.id)).toBe('ringing_business');
      await onBridgeAccepted(t.db, business, call.bridge.id, '1', deps());
      expect(await status(call.bridge.id)).toBe('connected');
      await onInboundDialEnded(t.db, business, call.bridge.id, 'business', ended('completed'), deps());
    } finally {
      await direct('screen');
    }
  });

  it('still takes the miss path when the office does not answer: the text, the voicemail, the call task', async () => {
    now = OPEN;
    await direct('direct');
    await setTestSetting(
      t.db,
      business,
      'comms.approved_templates',
      { missed_call_utility_v2: { approved: true, id: `HX${'a'.repeat(32)}` } },
      now,
    );
    try {
      for (const dialStatus of ['no-answer', 'busy']) {
        const phone = mobile();
        const call = await ring(phone);
        expect(call.twiml).toContain(`/bridge/${call.bridge.id}/direct`);
        const missed = await onInboundDialEnded(
          t.db,
          business,
          call.bridge.id,
          'business',
          ended(dialStatus),
          deps(),
        );
        expect(await status(call.bridge.id), dialStatus).toBe('missed');
        expect(said(missed)).toContain("Sorry we missed you. We've just sent you a message.");
        expect(missed).toContain('<Record ');
        expect(sentTo(phone), dialStatus).toHaveLength(1);
        expect((await openCards(call.bridge.conversation_id)).map((c) => c.reason)).toEqual([
          'call_back_now',
        ]);
        // An answer that comes after the miss joins nobody.
        expect(await onOfficeAnswered(t.db, business, call.bridge.id, deps())).toContain('<Hangup/>');
        expect(await status(call.bridge.id)).toBe('missed');
      }
    } finally {
      await direct('screen');
    }
  });

  it('screens after all when the setting went back to screen while the office rang', async () => {
    now = OPEN;
    await direct('direct');
    const call = await ring(mobile());
    expect(call.twiml).toContain(`/bridge/${call.bridge.id}/direct`);
    await direct('screen');
    const screen = await onOfficeAnswered(t.db, business, call.bridge.id, deps());
    expect(screen).toContain('<Gather');
    expect(screen).toContain(`/bridge/${call.bridge.id}/accept`);
    expect(await status(call.bridge.id)).toBe('ringing_business');
    expect(await openCards(call.bridge.conversation_id)).toEqual([]);
    await onInboundDialEnded(t.db, business, call.bridge.id, 'business', ended('completed'), deps());
    expect(await status(call.bridge.id)).toBe('missed');
  });
});
