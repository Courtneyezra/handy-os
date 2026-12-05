/**
 * What follows a customer's call into the business (the captain, 26 Oct 2026), over the production
 * desk flags with scripted models, fake providers and a fake transcriber:
 *
 *   - a call Ben takes about a job a handyman holds leaves Ben a card with what was said;
 *   - a call Ben took is never followed by "Which job is this about?";
 *   - a missed call's line and the voicemail's follow-up are not both sent;
 *   - a voicemail is not a person spoken to, so the call may still be offered in chat;
 *   - a caller who said stop is sent nothing after the call;
 *   - a call the office handset's voicemail answered is followed up as a miss;
 *   - a call with no words, from a caller with two open cases, sends nothing and opens no third.
 *   - a reply while Ben's fit card is open reaches the lead with what the call evidenced.
 *
 * Everyone is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CASE_ROUTER_SYSTEM, COMMUNICATION_SYSTEM } from '@handy-os/agents';
import { FakeModelClient, routerReading } from '@handy-os/agents/testing';
import {
  beginInboundCall,
  callFile,
  checkMissedCall,
  noteBridgeRecording,
  onOfficeAnswered,
  onOfficeMachine,
  onInboundDialEnded,
  receiveMessage,
  recordCallRecording,
  setConversationControl,
} from '@handy-os/comms';
import {
  createFakeProviders,
  createFakeTranscriber,
  createFakeVoiceProvider,
  officeRangUnanswered,
  setTestSetting,
} from '@handy-os/comms/testing';
import { APPROVED_TEMPLATES, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  createCaseFile,
  factFor,
  isReady,
  listOpenExceptions,
  openEnquiryJob,
  openCaseFileOf,
  hasRung,
  INBOUND_MISSED_LINE,
} from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { priceTestJob } from '@handy-os/quoting/testing';
import { PRODUCTION_DESK_FLAGS, workDeskQueue } from './desk-worker';

const actor = systemActor('test');
const BEN = '+441632960811';
let t: TestDatabase;
let business: SeededBusiness;
const providers = createFakeProviders();
// Tuesday 13 October 2026, 11:00 UK time: inside call hours.
let clock = new Date('2026-10-13T10:00:00Z').getTime();
const now = () => new Date(clock);
const tick = (ms: number) => void (clock += ms);
let serial = 640;
const mobile = () => `+447700900${serial++}`;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  await setTestSetting(t.db, business, 'call.ben_e164', BEN, now());
}, 120_000);
afterAll(() => t.close());

const reading = { name: 'Unknown', postcode: '', job: 'Unknown', fit: 'uncertain' as const };
const offers: string[] = [];

/** The case router names the one open case, or a job the words name, else nothing. */
function caseReading(user: string) {
  const [listed, said = ''] = user.split('\nMessage:\n');
  const refs = [...listed!.matchAll(/^- (case:[^:\s]+): ([^,]+),/gm)].map((m) => ({
    ref: m[1]!,
    label: m[2]!,
  }));
  if (!refs.length)
    return {
      intent: 'new_enquiry',
      case_id: null,
      urgency: 'none',
      confidence: 0.9,
      entities: { job: null, location: null, when: null },
    };
  const named = refs.find((c) => said.toLowerCase().includes(c.label.split(' ')[0]!.toLowerCase()));
  const pick = named ?? (refs.length === 1 ? refs[0] : undefined);
  return {
    intent: pick ? 'quote_followup' : 'unclear',
    case_id: pick?.ref ?? null,
    urgency: 'none',
    confidence: 0.9,
    entities: { job: null, location: null, when: null },
  };
}

const model = () =>
  new FakeModelClient({
    router: (call) =>
      call.system === COMMUNICATION_SYSTEM
        ? { communication: { kind: 'none', confidence: 1 } }
        : call.system === CASE_ROUTER_SYSTEM
          ? caseReading(call.user)
          : routerReading(),
    specialist: (call) =>
      call.system.includes('completed call with Ben')
        ? { facts: reading, evidence: { name: '', postcode: '', job: '' }, fitEvidence: '' }
        : {},
    lead: ({ messages }) => {
      const last = messages?.at(-1);
      if (last?.role === 'tool_results') {
        offers.push(JSON.stringify(last));
        return { final: { rationale: 'test', outcome: 'replied', declined: false } };
      }
      return {
        tools: [
          { name: 'offer_call', input: { when: 'now' } },
          { name: 'send_message', input: { text: 'Lovely, thanks.\n\nFancy a quick call?', template: null } },
        ],
      };
    },
  });

const work = () =>
  workDeskQueue(t.db, business, { providers, now, desk: { client: model() }, ...PRODUCTION_DESK_FLAGS });
const deps = () => ({ publicBaseUrl: 'https://api.handy.example.invalid', providers, now });
const sentTo = (phone: string) =>
  providers.messaging.sent.filter((m) => m.to === phone || m.to === `whatsapp:${phone}`);

async function writes(phone: string, body: string) {
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(arrived.outcome);
  return arrived;
}

async function ring(phone: string) {
  const callSid = `CA${randomUUID().replaceAll('-', '')}`;
  await beginInboundCall(t.db, business, { callSid, from: phone, to: business.businessPhone }, deps());
  const [bridge] = await t.admin<{ id: string; conversation_id: string }>(
    'select id, conversation_id from bridge_calls where business_id = $1 and parent_call_sid = $2',
    [business.businessId, callSid],
  );
  return { callSid, id: bridge!.id, conversationId: bridge!.conversation_id };
}

async function transcribe(callSid: string, words: string) {
  await recordCallRecording(t.db, business, {
    providerCallId: callSid,
    recordingId: `RE${randomUUID().replaceAll('-', '')}`,
  });
  await noteBridgeRecording(t.db, business, callSid, {
    ...deps(),
    transcriber: createFakeTranscriber(words),
  });
}

async function benTakes(call: Awaited<ReturnType<typeof ring>>, words: string, leg: 'business' = 'business') {
  await onOfficeAnswered(t.db, business, call.id, deps());
  await onInboundDialEnded(
    t.db,
    business,
    call.id,
    leg,
    { dialStatus: 'completed', dialCallSid: null, durationSeconds: 60 },
    deps(),
  );
  await transcribe(call.callSid, words);
}

const cards = async (conversationId: string) =>
  (await withBusiness(t.db, business, listOpenExceptions)).filter((c) => c.conversationId === conversationId);

/** A customer with open cases on one conversation; the first optionally held by an accepted handyman. */
async function withCases(labels: string[], handyman: boolean) {
  const phone = mobile();
  const inbound = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body: 'Hello',
      providerMessageId: randomUUID(),
    },
    { now: () => new Date(clock - 60 * 60 * 1000) },
  );
  if (inbound.outcome !== 'recorded') throw new Error(inbound.outcome);
  const jobIds = await withBusiness(t.db, business, async (scope) => {
    const ids: string[] = [];
    for (const [i, label] of labels.entries()) {
      const { jobId } = await openEnquiryJob(scope, { customerPartyId: inbound.partyId, by: actor });
      const opened = new Date(clock - (2 - i) * 60 * 60 * 1000);
      const { file } = openConversation(
        { personId: inbound.partyId, address: phone, text: label, at: opened.toISOString() },
        { now: () => opened, newId: () => randomUUID() },
      );
      if (i === 0) {
        file.turns[0]!.id = inbound.turnId;
        file.turns[0]!.handledBy = 'fixture';
      }
      file.job.type = label;
      await createCaseFile(scope, {
        file,
        conversationId: inbound.conversationId,
        partyId: inbound.partyId,
        jobId,
        by: actor,
      });
      ids.push(jobId);
    }
    if (handyman) {
      const offerId = randomUUID();
      await priceTestJob(scope, ids[0]!);
      await scope.tx.insert(schema.offers).values({
        id: offerId,
        businessId: scope.businessId,
        jobId: ids[0]!,
        contractorPartyId: business.parties.contractor,
        rank: 1,
        offeredAt: new Date(clock - 60_000),
        expiresAt: new Date(clock + 60_000),
        response: 'accepted',
        respondedAt: new Date(clock),
      });
      await appendEvent(scope, {
        type: 'offer.made',
        actor,
        subjectId: offerId,
        payload: { jobId: ids[0]!, contractorPartyId: business.parties.contractor, rank: 1 },
        idempotencyKey: `test:${offerId}`,
      });
      const assignmentId = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id: assignmentId,
        businessId: scope.businessId,
        jobId: ids[0]!,
        contractorPartyId: business.parties.contractor,
        role: 'lead',
        offerId,
        assignedAt: new Date(clock - 30 * 60 * 1000),
      });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor,
        subjectId: assignmentId,
        payload: { jobId: ids[0]!, contractorPartyId: business.parties.contractor, role: 'lead' },
        idempotencyKey: randomUUID(),
      });
      await setConversationControl(scope, {
        conversationId: inbound.conversationId,
        control: 'handyman',
        by: actor,
        at: new Date(clock - 20 * 60 * 1000),
        jobId: ids[0]!,
      });
    }
    return ids;
  });
  return { phone, conversationId: inbound.conversationId, jobIds };
}

describe('after a customer rings in', () => {
  it.each([true, false])(
    'tells the handyman and leaves Ben no card for a call about his job (the founder’s decision of 18 Nov 2026), recording=%s',
    async (recording) => {
      await setTestSetting(t.db, business, 'call.recording', recording, now());
      const customer = await withCases(['tap repair'], true);
      // Their handyman takes their calls; this one is the call back after the office rang them.
      await officeRangUnanswered(t.db, business, customer.phone, now());
      const call = await ring(customer.phone);
      const words =
        '[Customer]: Hi, it is about the tap repair, what time is he coming tomorrow?\n[Ben]: I will check with him and come back to you.';
      await onOfficeAnswered(t.db, business, call.id, deps());
      await onInboundDialEnded(
        t.db,
        business,
        call.id,
        'business',
        { dialStatus: 'completed', dialCallSid: null, durationSeconds: 60 },
        deps(),
      );
      expect(
        (await cards(customer.conversationId)).filter((c) => c.reason === 'call_on_handyman_job'),
      ).toHaveLength(0);
      if (recording) await transcribe(call.callSid, words);
      tick(30_000);
      await work();
      expect(
        (await cards(customer.conversationId)).filter((c) => c.reason === 'call_on_handyman_job'),
      ).toHaveLength(0);
      const told = await t.admin<{ payload: { kind: string; jobId: string } }>(
        `select payload from queue.jobs where business_id = $1 and type = 'handyman.notify' and dedupe_key = $2`,
        [business.businessId, `handyman.office_took_call:${call.id}`],
      );
      expect(told).toMatchObject([{ payload: { kind: 'office_took_call', jobId: customer.jobIds[0] } }]);
      expect(sentTo(customer.phone)).toEqual([]);
      await setTestSetting(t.db, business, 'call.recording', true, now());
    },
  );

  it.each([false, true])(
    'keeps call offers available while Ben rings without accepting, live notes=%s',
    async (notes) => {
      const phone = mobile();
      const call = await ring(phone);
      if (notes)
        await withBusiness(t.db, business, async (scope) => {
          const [bridge] = await scope.tx
            .select()
            .from(schema.bridgeCalls)
            .where(eq(schema.bridgeCalls.id, call.id));
          const held = await callFile(scope, bridge!);
          expect(held!.file.parties[0]!.alreadyRung).toBe(false);
          expect(hasRung(held!.file, held!.file.parties[0]!)).toBe(false);
        });
      await writes(phone, 'Hi, can you fix a tap?');
      tick(10_000);
      await work();
      const [party] = await t.admin<{ customer_party_id: string }>(
        'select customer_party_id from bridge_calls where id=$1',
        [call.id],
      );
      const held = await withBusiness(t.db, business, (scope) =>
        openCaseFileOf(scope, party!.customer_party_id),
      );
      expect(held).not.toBeNull();
      expect(held!.file.parties[0]!.alreadyRung).toBe(false);
      expect(hasRung(held!.file, held!.file.parties[0]!)).toBe(false);
      await onInboundDialEnded(
        t.db,
        business,
        call.id,
        'business',
        { dialStatus: 'completed', dialCallSid: null, durationSeconds: 30 },
        deps(),
      );
      tick(10 * 60_000);
      await writes(phone, 'Can we talk?');
      tick(10_000);
      const before = offers.length;
      await work();
      expect(offers.slice(before).length).toBeGreaterThan(0);
      expect(offers.slice(before).join('\n')).not.toContain('they have already spoken to you');
    },
  );

  it('never asks "Which job is this about?" after a call Ben took that names neither case', async () => {
    const customer = await withCases(['tap repair', 'fence repair'], false);
    const call = await ring(customer.phone);
    await benTakes(call, '[Customer]: Hi, just ringing about the job.\n[Ben]: No problem.');
    tick(30_000);
    await work();
    expect(sentTo(customer.phone).map((m) => m.body)).not.toContain('Which job is this about?');
    // It is held for Ben between the two jobs instead.
    const held = await t.admin<{ type: string }>(
      `select e.type from events e join bridge_calls b on b.business_id = e.business_id and e.subject_id = b.turn_id
        where b.id = $1 and e.type = 'turn.held_for_job'`,
      [call.id],
    );
    expect(held).toHaveLength(1);
  });

  it('sends one message, not two, after a missed call the caller leaves a voicemail on', async () => {
    const phone = mobile();
    await writes(phone, 'Hi, can you fix a leaking kitchen tap?');
    tick(10_000);
    await work();
    const before = sentTo(phone).length;
    tick(5 * 60_000);
    const call = await ring(phone);
    await onInboundDialEnded(
      t.db,
      business,
      call.id,
      'business',
      { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null },
      deps(),
    );
    tick(20 * 60_000);
    await transcribe(call.callSid, '[Customer]: Hi, it is about the tap, please ring me back.');
    tick(30_000);
    await work();
    expect(
      sentTo(phone)
        .slice(before)
        .map((m) => m.body),
    ).toEqual([INBOUND_MISSED_LINE]);
  });

  it('still lets the call be offered in chat to a caller who only left a voicemail', async () => {
    const phone = mobile();
    const call = await ring(phone);
    await onInboundDialEnded(
      t.db,
      business,
      call.id,
      'business',
      { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null },
      deps(),
    );
    await transcribe(call.callSid, '[Customer]: Hi, I need a kitchen tap fixed, please call me back.');
    tick(30_000);
    await work();
    tick(10 * 60_000);
    await writes(phone, 'Hi, did you get my message?');
    tick(10_000);
    const n = offers.length;
    await work();
    const results = offers.slice(n).join('\n');
    expect(results).not.toContain('they have already spoken to you');
  });

  it('sends nothing after a call from a customer who said stop', async () => {
    const phone = mobile();
    await writes(phone, 'Hi, can you fix a tap?');
    tick(10_000);
    await work();
    await writes(phone, 'STOP');
    tick(10_000);
    await work();
    const before = sentTo(phone).length;
    tick(60 * 60_000);
    const call = await ring(phone);
    await benTakes(
      call,
      '[Customer]: Hi, I texted stop but I do still want the tap fixed.\n[Ben]: No problem.',
    );
    tick(30_000);
    await work();
    expect(sentTo(phone)).toHaveLength(before);
    expect((await cards(call.conversationId)).map((c) => c.reason)).not.toContain(
      'post_call_follow_up_waiting',
    );
  });

  // Intent: a call Ben's voicemail answers is treated as missed (30 Nov 2026). It read as a call he
  // took, so the caller was told it was good to speak.
  it('follows a call the office handset’s voicemail answered as a miss, never as a conversation', async () => {
    const phone = mobile();
    await writes(phone, 'Hi, can you fix a leaking kitchen tap?');
    tick(10_000);
    await work();
    const before = sentTo(phone).length;
    tick(5 * 60_000);
    const call = await ring(phone);
    await onOfficeAnswered(t.db, business, call.id, deps());
    await onOfficeMachine(
      t.db,
      business,
      call.id,
      { answeredBy: 'machine_start', callSid: `CA${randomUUID().replaceAll('-', '')}` },
      { ...deps(), voice: createFakeVoiceProvider() },
    );
    await onInboundDialEnded(
      t.db,
      business,
      call.id,
      'business',
      { dialStatus: 'completed', dialCallSid: null, durationSeconds: 4, callStatus: 'in-progress' },
      deps(),
    );
    // The dial's recording is the greeting; the provider reports it like any other.
    await recordCallRecording(t.db, business, {
      providerCallId: call.callSid,
      recordingId: `RE${randomUUID().replaceAll('-', '')}`,
      source: 'DialVerb',
    });
    await noteBridgeRecording(t.db, business, call.callSid, {
      ...deps(),
      transcriber: createFakeTranscriber('[Customer]: Hello, I cannot get to the phone right now.'),
    });
    tick(30 * 60_000);
    await work();
    expect(
      sentTo(phone)
        .slice(before)
        .map((m) => m.body),
    ).toEqual([INBOUND_MISSED_LINE]);
    // Texted first (the captain, 5 Dec 2026): Ben is asked to ring only after two working hours.
    expect((await cards(call.conversationId)).map((c) => c.reason)).not.toContain('call_back_now');
    tick(24 * 60 * 60_000);
    await checkMissedCall(t.db, business, call.id, { now });
    expect((await cards(call.conversationId)).map((c) => c.reason)).toContain('call_back_now');
  });

  it('sends nothing and opens no case after a wordless call from a caller with two open cases', async () => {
    const customer = await withCases(['tap repair', 'fence repair'], false);
    const call = await ring(customer.phone);
    await onOfficeAnswered(t.db, business, call.id, deps());
    await onInboundDialEnded(
      t.db,
      business,
      call.id,
      'business',
      { dialStatus: 'completed', dialCallSid: null, durationSeconds: 60 },
      deps(),
    );
    const open = () =>
      t.admin(`select id from case_files where business_id = $1 and conversation_id = $2`, [
        business.businessId,
        customer.conversationId,
      ]);
    const before = (await open()).length;
    tick(30 * 60_000);
    await work();
    expect(sentTo(customer.phone)).toEqual([]);
    expect(await open()).toHaveLength(before);
  });

  // G2 of the post-call read (29 Oct 2026): most calls read as unclear, and the customer replies to
  // the generic request; the lead then has the call's facts, unconfirmed.
  it("hands a reply after an unclear call to the lead with the call's facts, unconfirmed, with no card for Ben", async () => {
    const phone = mobile();
    const cases: string[] = [];
    const client = new FakeModelClient({
      router: (call) =>
        call.system === COMMUNICATION_SYSTEM
          ? { communication: { kind: 'none', confidence: 1 } }
          : call.system === CASE_ROUTER_SYSTEM
            ? caseReading(call.user)
            : routerReading(),
      specialist: (call) =>
        call.system.includes('completed call with Ben')
          ? {
              facts: { name: 'Alex', postcode: 'NG9 2AB', job: 'leaking kitchen tap', fit: 'uncertain' },
              evidence: {
                name: 'I am Alex.',
                postcode: 'The postcode is NG9 2AB.',
                job: 'leaking kitchen tap',
              },
              fitEvidence: '',
            }
          : {},
      lead: ({ messages }) => {
        const last = messages?.at(-1);
        if (last?.role === 'tool_results')
          return { final: { rationale: 'test', outcome: 'replied', declined: false } };
        cases.push(messages?.[0]?.role === 'user' ? messages[0].text : '');
        return {
          tools: [{ name: 'send_message', input: { text: 'Thanks Alex, that helps.', template: null } }],
        };
      },
    });
    const run = () =>
      workDeskQueue(t.db, business, { providers, now, desk: { client }, ...PRODUCTION_DESK_FLAGS });
    const call = await ring(phone);
    await benTakes(
      call,
      '[Customer]: I am Alex. The postcode is NG9 2AB. I need help with a leaking kitchen tap.\n[Ben]: Let me check with the lads and come back to you.',
    );
    tick(30_000);
    await run();
    expect(sentTo(phone)).toMatchObject([{ template: { id: APPROVED_TEMPLATES.video_request!.id } }]);
    // The generic request went, so the desk carries on in the chat: no fit card for Ben.
    expect((await cards(call.conversationId)).map((c) => c.reason)).not.toContain('call_fit_uncertain');
    const [party] = await t.admin<{ customer_party_id: string }>(
      'select customer_party_id from bridge_calls where business_id = $1 and id = $2',
      [business.businessId, call.id],
    );
    const held = await withBusiness(t.db, business, (scope) =>
      openCaseFileOf(scope, party!.customer_party_id),
    );
    expect(held?.file.stage).not.toBe('scoping');
    expect(factFor(held!.file, 'location')?.source).not.toHaveProperty('callConfirmed');
    tick(5 * 60_000);
    await writes(phone, 'It drips all the time, even with the tap off.');
    tick(10_000);
    await run();
    expect(cases.at(-1)).toMatch(/- postcode: "NG9 2AB"/);
    expect(cases.at(-1)).toMatch(/- customer_name: "Alex"/);
    expect(sentTo(phone).at(-1)?.body).toBe('Thanks Alex, that helps.');
    // Ruling 158 stands: the call alone readies nothing. The chat carries the case, not a card.
    expect((await cards(call.conversationId)).map((c) => c.reason)).not.toContain('call_fit_uncertain');
    const after = await withBusiness(t.db, business, (scope) =>
      openCaseFileOf(scope, party!.customer_party_id),
    );
    expect(isReady(after!.file)).toBe(false);
  });
});
