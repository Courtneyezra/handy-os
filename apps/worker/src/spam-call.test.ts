/**
 * Intent: spam tagging at 70% with Ben's untick (the plan's piece 2, picked 10 Dec 2026): a caller
 * the router reads as selling is tagged and Ben's cards for the call go with the tag, and the untick
 * "queues the desk to answer the latest message", a missed call's card with it.
 *
 * Played through the real call bridge, desk queue and post-call pass on the embedded test Postgres,
 * with fake providers and scripted models. Everyone is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { CASE_ROUTER_SYSTEM, COMMUNICATION_SYSTEM } from '@handy-os/agents';
import { FakeModelClient, routerReading } from '@handy-os/agents/testing';
import {
  beginInboundCall,
  noteBridgeRecording,
  onInboundDialEnded,
  onOfficeAnswered,
  recordCallRecording,
} from '@handy-os/comms';
import { createFakeProviders, createFakeTranscriber, setTestSetting } from '@handy-os/comms/testing';
import { APPROVED_TEMPLATE_SETTING, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { listOpenExceptions, stopIgnoringSender } from '@handy-os/desk';
import { PRODUCTION_DESK_FLAGS, workDeskQueue } from './desk-worker';

let t: TestDatabase;
let business: SeededBusiness;
const providers = createFakeProviders();
// Tuesday 13 October 2026, 11:00 UK time: inside call hours.
let clock = new Date('2026-10-13T10:00:00Z').getTime();
const now = () => new Date(clock);

const model = new FakeModelClient({
  router: (call) =>
    call.system === COMMUNICATION_SYSTEM
      ? { communication: { kind: 'none', confidence: 1 } }
      : call.system === CASE_ROUTER_SYSTEM
        ? {
            intent: 'supplier_or_spam',
            case_id: null,
            urgency: 'none',
            confidence: 0.97,
            entities: { job: null, location: null, when: null },
          }
        : routerReading(),
  specialist: (call) =>
    call.system.includes('completed call with Ben')
      ? {
          facts: { name: 'Unknown', postcode: '', job: 'gate latch', fit: 'fits' },
          evidence: { name: '', postcode: '', job: '' },
          fitEvidence: '',
        }
      : {},
  lead: ({ messages }) =>
    messages?.at(-1)?.role === 'tool_results'
      ? { final: { rationale: 'test', outcome: 'replied', declined: false } }
      : {
          tools: [{ name: 'send_message', input: { text: 'Thanks, we have your message.', template: null } }],
        },
});

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  await setTestSetting(t.db, business, 'call.ben_e164', '+441632960821', now());
  // The missed-call text, as it goes once its template is approved.
  await setTestSetting(
    t.db,
    business,
    APPROVED_TEMPLATE_SETTING,
    { missed_call_utility_v2: { approved: true, id: `HX${'7'.repeat(32)}` } },
    now(),
  );
}, 120_000);
afterAll(() => t.close());

const deps = () => ({ publicBaseUrl: 'https://api.handy.example.invalid', providers, now });
const work = () =>
  workDeskQueue(t.db, business, { providers, now, desk: { client: model }, ...PRODUCTION_DESK_FLAGS });
const sentTo = (phone: string) =>
  providers.messaging.sent.filter((m) => m.to === phone || m.to === `whatsapp:${phone}`);

/** A stranger rings, nobody answers, and they leave these words. */
async function leavesVoicemail(phone: string, words: string) {
  const callSid = `CA${randomUUID().replaceAll('-', '')}`;
  await beginInboundCall(t.db, business, { callSid, from: phone, to: business.businessPhone }, deps());
  const [bridge] = await t.admin<{ id: string; conversation_id: string; customer_party_id: string }>(
    'select id, conversation_id, customer_party_id from bridge_calls where business_id = $1 and parent_call_sid = $2',
    [business.businessId, callSid],
  );
  // The line rings out, so the automatic text goes after the moment the call is recorded at.
  clock += 30_000;
  await onInboundDialEnded(
    t.db,
    business,
    bridge!.id,
    'business',
    { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: 0 },
    deps(),
  );
  const cardsBefore = await cardsOn(bridge!.conversation_id);
  await recordCallRecording(t.db, business, {
    providerCallId: callSid,
    recordingId: `RE${randomUUID().replaceAll('-', '')}`,
  });
  await noteBridgeRecording(t.db, business, callSid, {
    ...deps(),
    transcriber: createFakeTranscriber(words),
  });
  clock += 60_000;
  await work();
  return { conversationId: bridge!.conversation_id, partyId: bridge!.customer_party_id, cardsBefore };
}

const cardsOn = (conversationId: string) =>
  withBusiness(t.db, business, async (scope) =>
    (await listOpenExceptions(scope))
      .filter((card) => card.conversationId === conversationId)
      .map((card) => card.reason),
  );
const tagStatus = async (address: string) =>
  (
    await t.admin<{ status: string }>(
      'select status from spam_tags where business_id = $1 and address = $2',
      [business.businessId, address],
    )
  )[0]?.status;
const untick = (partyId: string) =>
  withBusiness(t.db, business, (scope) =>
    stopIgnoringSender(scope, { partyId, by: systemActor('test'), at: now() }),
  );

it('tags a caller read as selling and clears the call-back card; the untick puts it back', async () => {
  // A landline takes no missed-call text, so Ben's card is up before the voicemail's words are in.
  const phone = '+441632960822';
  providers.messaging.lineTypes.set(phone, 'landline');
  const call = await leavesVoicemail(phone, 'We can get your business more leads every week.');
  expect(call.cardsBefore).toContain('call_back_now');
  expect(await tagStatus(phone)).toBe('tagged');
  expect(await cardsOn(call.conversationId)).toEqual([]);

  clock += 60_000;
  await untick(call.partyId);
  expect(await cardsOn(call.conversationId)).toContain('call_back_now');
  await work();
  expect((await cardsOn(call.conversationId)).filter((r) => r.startsWith('call_'))).toHaveLength(1);
}, 180_000);

// An untagged caller who leaves a voicemail is texted by itself, and Ben rings them if they say
// nothing back: the untick gives them the same, though the tag had cleared the card.
it('asks Ben to ring an unticked caller who had only the automatic missed-call text', async () => {
  const phone = '+447700900823';
  const call = await leavesVoicemail(phone, 'My garden gate needs a new latch, can you help?');
  expect(await tagStatus(phone)).toBe('tagged');
  expect(sentTo(phone)).toHaveLength(1);

  clock += 60_000;
  await untick(call.partyId);
  await work();
  expect(await cardsOn(call.conversationId)).toEqual(['call_back_now']);
  expect(sentTo(phone)).toHaveLength(1);
}, 180_000);

it('follows up a call Ben took, once its caller is unticked', async () => {
  const phone = '+447700900825';
  const callSid = `CA${randomUUID().replaceAll('-', '')}`;
  await beginInboundCall(t.db, business, { callSid, from: phone, to: business.businessPhone }, deps());
  const [bridge] = await t.admin<{ id: string; customer_party_id: string }>(
    'select id, customer_party_id from bridge_calls where business_id = $1 and parent_call_sid = $2',
    [business.businessId, callSid],
  );
  await onOfficeAnswered(t.db, business, bridge!.id, deps());
  await onInboundDialEnded(
    t.db,
    business,
    bridge!.id,
    'business',
    { dialStatus: 'completed', dialCallSid: null, durationSeconds: 90 },
    deps(),
  );
  await recordCallRecording(t.db, business, {
    providerCallId: callSid,
    recordingId: `RE${randomUUID().replaceAll('-', '')}`,
  });
  await noteBridgeRecording(t.db, business, callSid, {
    ...deps(),
    transcriber: createFakeTranscriber(
      '[Customer]: My garden gate needs a new latch.\n[Ben]: Send me a video of it and I will price it.',
    ),
  });
  clock += 30 * 60_000;
  await work();
  expect(await tagStatus(phone)).toBe('tagged');
  expect(sentTo(phone)).toEqual([]);

  clock += 60_000;
  await untick(bridge!.customer_party_id);
  await work();
  expect(sentTo(phone)).toHaveLength(1);
}, 180_000);
