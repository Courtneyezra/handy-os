/** Call-first with the production worker dependencies, fake models and fake voice only. */
import { callbackList } from '@handy-os/quoting';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  boundedScope,
  StubDoor,
  FakeModelClient,
  callRepliesRead,
  callReplySource,
  composerWrites,
  routerReading,
  scopingReading,
} from '@handy-os/agents/testing';
import {
  beginInboundCall,
  callFile,
  readBenCalls,
  recordCallRecording,
  noteBridgeRecording,
  benBusy,
  linkConversationJob,
  onAssigneeAnswered,
  onAssigneeStatus,
  onCustomerAnswered,
  onCustomerDialEnded,
  onInboundDialEnded,
  receiveMessage,
  ringWaitingCall,
  receiveEmail,
  setConversationControl,
} from '@handy-os/comms';
import {
  setTestSetting,
  createFakeProviders,
  createFakeTranscriber,
  createFakeVoiceProvider,
} from '@handy-os/comms/testing';
import { BEN_MISSED_YOU_TEMPLATE, PROPOSED_TEMPLATES, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import {
  createCaseFile,
  factFor,
  loadCaseFile,
  listOpenExceptions,
  openCaseFileOf,
  openEnquiryJob,
  resolveException,
  ringUsLineText,
  CALL_ELSEWHERE_LINE,
  CALL_IN_CHAT_LINE,
  CALL_LINE_WAIT_LINE,
  CALL_UNCONNECTED_LINE,
  CUSTOMER_MISSED_LINE,
} from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { bookCallback, nextCallbackSlots } from '@handy-os/scheduling';
import { benMissed, callFirst, lineNotice, ringCallback, ringCallbackFollowUp } from './call-first';
import { and, eq } from 'drizzle-orm';
import { handleCallTurn } from './post-call';
import { PRODUCTION_DESK_FLAGS, workDeskQueue } from './desk-worker';

let t: TestDatabase;
let seeded: SeededBusinesses;
const actor = systemActor('test');
const providers = createFakeProviders();
const voice = createFakeVoiceProvider();
let at = new Date('2026-10-06T10:00:00Z');
const now = () => at;
const bridge = { providers, voice, now, publicBaseUrl: 'https://api.handy.example.invalid' };
/**
 * The office taps Ready on the heads-up of a call we placed (HAO-711): only then does its phone ring.
 * No Pushover is wired here, so the tap is the queue's ring claim itself.
 */
const tapReady = (bridgeId: string) =>
  ringWaitingCall(t.db, seeded.first, { bridgeId, via: 'ready', attempt: 0 }, bridge);
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await setTestSetting(
    t.db,
    seeded.first,
    'comms.approved_templates',
    { missed_call_utility_v2: { approved: true, id: `HX${'a'.repeat(32)}` } },
    at,
  );
  for (const business of [seeded.first, seeded.second])
    await setTestSetting(t.db, business, 'call.pool_numbers', ['+447700900996'], at);
  await withBusiness(t.db, seeded.first, async (scope) => {
    await writeSetting(scope, { key: 'call.ben_e164', value: '+441632960811', by: actor });
  });
});
afterAll(() => t.close());
let n = 900;
/** Ofcom drama numbers: the first range up to the pool number's last digits, then the second range, which no other line here uses below 700. */
function nextPhone(): string {
  const i = n++;
  return i < 996 ? `+447700900${i}` : `+441632960${String(i - 996 + 100).padStart(3, '0')}`;
}
async function write(phone: string, text: string, business = seeded.first) {
  const result = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body: text,
      providerMessageId: randomUUID(),
    },
    { now },
  );
  if (result.outcome !== 'recorded') throw new Error(result.outcome);
  return result;
}
const models = () =>
  new FakeModelClient({
    // How the model reads a reply about a call (`readCallReply`); the lane router's reading otherwise.
    router: callRepliesRead(
      {
        'The first one please': { answer: 'at_time', time: 'The first one' },
        'Actually not now, I am driving': 'later',
        'Can you ring me tomorrow at 9?': { answer: 'at_time', time: 'tomorrow at 9' },
        'No thanks, text me instead': 'declined',
        "Please don't call, I'll send photos on WhatsApp": 'declined',
        "Please don't call me on WhatsApp": 'declined',
        'Please don’t call me on WhatsApp': 'declined',
        "Please don't ever call me on WhatsApp": 'declined',
        "Not now, I'm driving. The tap is under the kitchen sink.": 'later',
        "I can't answer my mobile while driving, ring me in 10": { answer: 'at_time', time: 'in 10' },
        'Yes, ring me on this number': 'now',
        "The tap won't stop, please ring me when you can": 'now',
      },
      ({ n }) => routerReading(n === 1 ? {} : { turnKind: 'answer' }),
    ),
    specialist: ({ n }) =>
      scopingReading({
        facts: [
          { key: 'job_type', value: 'leaking kitchen tap' },
          ...(n > 1 ? [{ key: 'location', value: 'NG9 2AB' }] : []),
        ],
        answeredSubjects: ['job'],
        assessment: {
          ...boundedScope,
          decision: 'ask_one_question',
          unknowns: [{ key: 'tap-type', detail: 'mixer or separate taps', affects: ['duration'] }],
        },
      }),
    composer: ({ n }) =>
      composerWrites(n === 1 ? 'Thanks. Is it a mixer tap or two separate taps?' : 'Thanks for that.'),
    // The production desk's lead agent: one message, then done.
    lead: ({ messages }) =>
      messages?.at(-1)?.role === 'tool_results'
        ? { final: { rationale: 'test', outcome: 'replied', declined: false } }
        : { tools: [{ name: 'send_message', input: { text: LEAD_REPLY, template: null } }] },
  });
const LEAD_REPLY = 'Thanks, noted. Is it the mixer tap?';
async function work(client: FakeModelClient, business = seeded.first, production = false) {
  at = new Date(at.getTime() + 10_000);
  const result = await workDeskQueue(t.db, business, {
    providers,
    bridge,
    now,
    desk: { client },
    ...(production ? PRODUCTION_DESK_FLAGS : {}),
  });
  expect(result.turns.some((turn) => turn.outcome.outcome === 'failed')).toBe(false);
}

it('callback transport fencing settles the preparation without a successful retry receipt', async () => {
  const phone = nextPhone();
  const arrived = await write(phone, 'My tap is leaking.');
  await work(models());
  const stored = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, arrived.partyId));
  const count = voice.placed.length;
  let checks = 0;
  const obsolete = Object.assign(new Error('claim lost before transport'), { name: 'LostQueueClaimError' });
  const acts = callFirst(t.db, seeded.first, bridge, now, async () => {
    if (++checks === 2) throw obsolete;
  }).acts!;
  // An emergency's call is placed at once, so the transport is reached in this act.
  const urgent = { emergency: true };
  await expect(acts.ringNow(stored!.file, 'unattempted-callback', urgent)).rejects.toBe(obsolete);
  expect(voice.placed).toHaveLength(count);
  expect(await acts.ringNow(stored!.file, 'unattempted-callback', urgent)).toEqual({
    ok: false,
    detail: 'dial_failed',
  });
  const rows = await t.admin(
    'select status,parent_call_sid from bridge_calls where business_id=$1 and run_id=$2',
    [seeded.first.businessId, 'ben:unattempted-callback'],
  );
  expect(rows).toEqual([{ status: 'failed', parent_call_sid: null }]);
});

describe('production call-first', () => {
  it('uses arrival time and keeps every opening-burst turn when processing after closing, with call tasks switched on', async () => {
    const previous = at;
    await setTestSetting(t.db, seeded.first, 'call.task_on_new_lead', true);
    try {
      at = new Date('2026-10-06T16:58:00Z');
      const phone = nextPhone();
      const first = await write(phone, 'Please fix my leaking kitchen tap.');
      at = new Date('2026-10-06T16:59:00Z');
      const second = await write(phone, 'It is at NG9 2AB.');
      at = new Date('2026-10-06T17:03:00Z');
      await work(models());
      const tasks = await withBusiness(t.db, seeded.first, listOpenExceptions);
      expect(tasks).toContainEqual(
        expect.objectContaining({
          reason: 'call_task',
          context: {
            callTask: expect.objectContaining({
              firstTurnId: first.turnId,
              turnIds: [first.turnId, second.turnId],
              outOfHours: false,
              dueAt: '2026-10-07T07:13:00.000Z',
            }),
          },
        }),
      );
    } finally {
      at = previous;
      await setTestSetting(t.db, seeded.first, 'call.task_on_new_lead', false);
    }
  });

  // The founder’s decision of 18 Nov 2026 supersedes ruling 266's task on every routine lead: none by default, in hours or out.
  it('puts no call task on Ben’s desk for a routine lead by default, in hours or out', async () => {
    const previous = at;
    try {
      // A Tuesday evening, after Ben's call hours.
      at = new Date('2026-10-06T19:30:00Z');
      const quiet = await write(nextPhone(), 'Please fix my leaking kitchen tap. NG9 2AB');
      const asked = await write(nextPhone(), 'Please fix my leaking kitchen tap. Can you give me a ring?');
      at = new Date('2026-10-06T19:31:00Z');
      await work(models());
      const tasks = (await withBusiness(t.db, seeded.first, listOpenExceptions)).filter(
        (task) =>
          task.reason === 'call_task' &&
          [quiet, asked].some(
            (lead) =>
              (task.context as { callTask?: { firstTurnId?: string } }).callTask?.firstTurnId === lead.turnId,
          ),
      );
      expect(tasks).toEqual([]);
    } finally {
      at = previous;
    }
  });

  it.each(['ask_one_question', 'needs_ben'])(
    'offers in the first reply after basic what/where while scope is %s',
    async (decision) => {
      const phone = nextPhone();
      const client = new FakeModelClient({
        router: () => routerReading(),
        specialist: () =>
          scopingReading({
            facts: [
              { key: 'job_type', value: 'leaking kitchen tap' },
              { key: 'location', value: 'NG9 2AB' },
            ],
            answeredSubjects: ['job', 'postcode'],
            assessment: {
              decision,
              lines: [],
              reasons: ['The tap type still needs clarification before a price can be drafted'],
              unknowns: [{ key: 'tap-type', detail: 'mixer or separate taps', affects: ['duration'] }],
            },
          }),
        composer: () => composerWrites('Thanks for getting in touch.'),
      });
      const arrived = await write(phone, 'My kitchen tap is leaking, NG9 2AB.');
      await work(client);
      expect(
        providers.messaging.sent
          .filter((s) => s.to === phone)
          .map((s) => s.body)
          .join(' '),
      ).toContain('Fancy a quick call?');
      expect(
        (await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, arrived.partyId)))?.file
          .callOffer,
      ).toMatchObject({ state: 'offered' });
      expect(client.calls.filter((call) => call.role === 'specialist')).toHaveLength(1);
    },
  );

  it('persists the sent picker as an answer without claiming a booking change', async () => {
    const phone = nextPhone();
    const lead = await write(phone, 'Can we move the booked date?');
    at = new Date(at.getTime() + 10_000);
    const client = new FakeModelClient({
      router: () =>
        routerReading({
          intent: 'changing_booked_date',
          exception: 'date_change',
          asks: [{ intent: 'changing_booked_date', words: 'Can we move the booked date?' }],
        }),
    });
    await workDeskQueue(t.db, seeded.first, {
      providers,
      bridge,
      now,
      desk: {
        client,
        dateChange: async () => ({
          url: 'https://quotes.example.invalid/q/fixture#change-date',
          feePence: 0,
        }),
      },
    });
    const stored = (await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, lead.partyId)))!;
    const request = stored.file.requests!.find((request) => request.turnId === lead.turnId)!;
    expect(request).toMatchObject({ outcome: 'answered', intent: 'changing_booked_date' });
    expect(providers.messaging.sent.filter((message) => message.to === phone).at(-1)?.body).toContain(
      'Your booking stays until you confirm.',
    );
    expect(
      await t.admin('select direction,status from turns where business_id=$1 and id=$2', [
        seeded.first.businessId,
        request.evidenceId,
      ]),
    ).toEqual([{ direction: 'outbound', status: 'sent' }]);
    expect(
      await t.admin('select id from bookings where business_id=$1 and job_id=$2', [
        seeded.first.businessId,
        stored.jobId,
      ]),
    ).toEqual([]);
  });

  it('persists request action evidence for a call taken now and for emergency voice initiation', async () => {
    const phone = nextPhone();
    const client = new FakeModelClient({
      router: () =>
        routerReading({
          intent: 'quote_request',
          exception: 'callback',
          asks: [{ intent: 'asking_for_call', words: 'Can you call me about a new repair job?' }],
        }),
    });
    const lead = await write(phone, 'Can you call me about a new repair job?');
    await work(client);
    const offered = (await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, lead.partyId)))!;
    expect(offered.file.requests!.find((request) => request.turnId === lead.turnId)?.outcome).not.toBe(
      'action',
    );
    await write(phone, 'Yes please ring me now');
    await work(client);
    const stored = (await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, lead.partyId)))!;
    const rungId = stored.file.callOffer!.bridgeId!;
    expect(rungId).toBeTruthy();
    expect(
      stored.file.requests!.find(
        (request) => request.turnId === lead.turnId && request.intent === 'asking_for_call',
      ),
    ).toMatchObject({
      outcome: 'action',
      evidenceId: rungId,
    });
    expect(
      stored.file.requests!.find(
        (request) => request.turnId === lead.turnId && request.intent === 'quote_request',
      ),
    ).toMatchObject({
      outcome: 'unresolved',
      evidenceId: null,
    });
    // His leg ends, so the line is free for the emergency below.
    await onAssigneeStatus(
      t.db,
      seeded.first,
      rungId,
      { callStatus: 'no-answer', callSid: null, durationSeconds: null },
      bridge,
    );
    const emergencyPhone = nextPhone();
    const emergency = await write(emergencyPhone, 'Emergency: water is pouring out everywhere.');
    const emergencyModels = new FakeModelClient({
      router: () =>
        routerReading({
          intent: 'asking_for_call',
          asks: [{ intent: 'asking_for_call', words: 'Emergency' }],
        }),
    });
    const before = voice.placed.length;
    await work(emergencyModels);
    const offeredEmergency = (await withBusiness(t.db, seeded.first, (scope) =>
      openCaseFileOf(scope, emergency.partyId),
    ))!;
    expect(offeredEmergency.file.callOffer).toMatchObject({ state: 'offered', emergency: true });
    expect(offeredEmergency.file.callOffer!.bridgeId).toBeNull();
    expect(voice.placed).toHaveLength(before);
    const consent = await write(emergencyPhone, 'Yes please ring me');
    await work(emergencyModels);
    const emergencyFile = (await withBusiness(t.db, seeded.first, (scope) =>
      openCaseFileOf(scope, emergency.partyId),
    ))!;
    const bridgeId = emergencyFile.file.callOffer!.bridgeId!;
    expect(emergencyFile.file.requests!.find((request) => request.turnId === consent.turnId)).toMatchObject({
      outcome: 'action',
      evidenceId: bridgeId,
    });
    expect(voice.placed.length).toBe(before + 1);
    const rows = await t.admin<{ id: string; business_id: string }>(
      'select id,business_id from bridge_calls where business_id=$1 and id=$2',
      [seeded.first.businessId, bridgeId],
    );
    expect(rows).toEqual([{ id: bridgeId, business_id: seeded.first.businessId }]);
    await onAssigneeStatus(
      t.db,
      seeded.first,
      bridgeId,
      { callStatus: 'no-answer', callSid: null, durationSeconds: null },
      bridge,
    );
  });

  it('offers immediately when a new enquiry asks for a call, before text scope', async () => {
    const phone = nextPhone();
    const client = new FakeModelClient({ router: () => routerReading({ exception: 'callback' }) });
    await write(phone, 'Can you call me about a new repair job?');
    await work(client);
    expect(
      providers.messaging.sent
        .filter((s) => s.to === phone)
        .map((s) => s.body)
        .join(' '),
    ).toContain('Fancy a quick call?');
    expect(client.calls.filter((call) => call.role !== 'router')).toEqual([]);
  });

  it.each([
    ['Can you ring me tomorrow afternoon?', true],
    ['Can you ring me, but not now?', true],
    ['Call me in ten minutes', true],
    ['Can you ring me tomorrow afternoon?', false],
  ] as const)(
    'answers a deferred emergency call in the chat, booking nothing: %s (model fails: %s)',
    async (text, fails) => {
      const phone = nextPhone();
      const arrived = await write(phone, 'Emergency: water is pouring out and I cannot stop it.');
      await work(new FakeModelClient({ router: () => routerReading() }));
      const before = voice.placed.length;
      await write(phone, text);
      await work(
        new FakeModelClient({
          router: (call) =>
            callReplySource(call) !== null
              ? fails
                ? { error: 'provider down' }
                : { answer: 'not_an_answer', time: '' }
              : routerReading(),
        }),
      );
      expect(voice.placed.slice(before)).toEqual([]);
      expect(providers.messaging.sent.filter((message) => message.to === phone).at(-1)?.body).toContain(
        CALL_IN_CHAT_LINE,
      );
      const stored = await withBusiness(t.db, seeded.first, (scope) =>
        openCaseFileOf(scope, arrived.partyId),
      );
      // No time is booked and no card asks Ben to arrange one (the approved call-card rules, 5 Dec 2026).
      expect(stored?.file.held.some((item) => item.exception === 'callback')).toBe(false);
    },
  );

  it('pushes an emergency outside normal hours to ring us, and rings Ben only when they ask us to ring (rulings 256, 279)', async () => {
    const previous = at;
    at = new Date('2026-10-06T21:00:00Z');
    try {
      const phone = nextPhone();
      const client = new FakeModelClient({ router: () => routerReading() });
      const arrived = await write(phone, 'Emergency: water is pouring out and I cannot stop it.');
      const before = voice.placed.length;
      await work(client);
      expect(voice.placed.slice(before)).toEqual([]);
      expect(providers.messaging.sent.filter((message) => message.to === phone).at(-1)?.body).toContain(
        ringUsLineText(seeded.first.businessPhone),
      );
      expect(
        (await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, arrived.partyId)))?.file
          .callOffer,
      ).toMatchObject({ state: 'offered', emergency: true });
      await write(phone, 'Give me a buzz. Found the stopcock');
      await work(
        new FakeModelClient({
          router: (call) => (callReplySource(call) !== null ? { error: 'provider down' } : routerReading()),
        }),
      );
      expect(voice.placed.slice(before)).toMatchObject([{ to: '+441632960811', from: '+447700900996' }]);
      expect(
        (await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, arrived.partyId)))?.file
          .callOffer,
      ).toMatchObject({ state: 'taken', takenAs: 'now' });
      expect(client.calls.filter((call) => call.role !== 'router')).toEqual([]);
      // Finish this bridge so subsequent leads can claim Ben.
      const stored = await withBusiness(t.db, seeded.first, (scope) =>
        openCaseFileOf(scope, arrived.partyId),
      );
      await onAssigneeStatus(
        t.db,
        seeded.first,
        stored!.file.callOffer!.bridgeId!,
        { callStatus: 'no-answer', callSid: null, durationSeconds: null },
        bridge,
      );
    } finally {
      at = previous;
    }
  });

  it('tells a waiting call-now customer the office is finishing a call once, in free words inside the window and not at all outside it', async () => {
    const phone = nextPhone();
    const client = models();
    const arrived = await write(phone, 'My kitchen tap is leaking.');
    await work(client);
    await write(phone, 'NG9 2AB. It drips when closed, the mixer tap.');
    await work(client);
    await write(phone, 'Now please');
    await work(client);
    const stored = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, arrived.partyId));
    const bridgeId = stored!.file.callOffer!.bridgeId!;
    const told = () =>
      providers.messaging.sent.filter((m) => m.to === phone && m.body === CALL_LINE_WAIT_LINE);
    const sentBefore = providers.messaging.sent.length;
    // Their WhatsApp window is shut a day on, and the missed-you template would say we already rang.
    await lineNotice(t.db, seeded.first, bridgeId, bridge, () => new Date(at.getTime() + 25 * 3600_000));
    expect(providers.messaging.sent).toHaveLength(sentBefore);
    await lineNotice(t.db, seeded.first, bridgeId, bridge, now);
    await lineNotice(t.db, seeded.first, bridgeId, bridge, now);
    expect(told().map((m) => [m.channel, 'template' in m ? m.template : undefined])).toEqual([
      ['whatsapp', undefined],
    ]);
    await tapReady(bridgeId);
    await onAssigneeStatus(
      t.db,
      seeded.first,
      bridgeId,
      { callStatus: 'no-answer', callSid: null, durationSeconds: null },
      bridge,
    );
  });

  it('offers after the job description and rings Ben before connecting the customer; a miss is not retried: the customer is told once, nothing is booked, and a named time is answered in the chat', async () => {
    const phone = nextPhone();
    const client = models();
    const arrived = await write(phone, 'My kitchen tap is leaking.');
    await work(client);
    expect(
      providers.messaging.sent
        .filter((message) => message.to === phone)
        .map((message) => message.body)
        .join(' '),
    ).not.toContain('Fancy a quick call?');
    await write(phone, 'NG9 2AB. It drips when closed, the mixer tap.');
    await work(client);
    expect(
      providers.messaging.sent
        .filter((message) => message.to === phone)
        .map((message) => message.body)
        .join(' '),
    ).toContain('Fancy a quick call?');
    const placedBefore = voice.placed.length;
    await write(phone, 'Now please');
    await work(client);
    const stored = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, arrived.partyId));
    const bridgeId = stored?.file.callOffer?.bridgeId;
    expect(bridgeId).toBeTruthy();
    // Nothing rings until the office taps Ready on its heads-up.
    expect(voice.placed).toHaveLength(placedBefore);
    await tapReady(bridgeId!);
    expect(voice.placed.at(-1)).toMatchObject({
      to: '+441632960811',
      from: '+447700900996',
      timeoutSeconds: 25,
    });
    const miss = { callStatus: 'no-answer', callSid: null, durationSeconds: null };
    const sentTo = () => providers.messaging.sent.filter((message) => message.to === phone);
    // The reply promises no instant call (the founder, 19 Nov 2026).
    expect(sentTo().at(-1)?.body).toBe('Lovely, just grabbing someone for you, give us a couple of minutes.');
    const before = sentTo().length;
    await onAssigneeStatus(t.db, seeded.first, bridgeId!, miss, bridge);
    await onAssigneeStatus(t.db, seeded.first, bridgeId!, miss, bridge);
    expect(sentTo()).toHaveLength(before);
    const queued = await t.admin<{ run_at: Date }>(
      'select run_at from queue.jobs where business_id = $1 and type = $2 and dedupe_key = $3',
      [seeded.first.businessId, 'call.ben_missed', `call.ben_missed:${bridgeId}`],
    );
    // No five-minute retry: the fallback runs at once.
    expect(new Date(queued[0]!.run_at).getTime()).toBe(at.getTime());
    const open = () => withBusiness(t.db, seeded.first, (scope) => listOpenExceptions(scope));
    const placed = voice.placed.length;
    await benMissed(t.db, seeded.first, bridgeId!, bridge, now);
    await benMissed(t.db, seeded.first, bridgeId!, bridge, now);
    expect(voice.placed.length).toBe(placed);
    expect(
      sentTo()
        .slice(before)
        .map((message) => [message.channel, message.body]),
    ).toEqual([['whatsapp', CALL_UNCONNECTED_LINE]]);
    // Told in our own words, so nothing is booked and Ben has no card.
    expect(
      (await open()).filter(
        (row) =>
          row.conversationId === arrived.conversationId &&
          (row.reason === 'callback_booked' || row.reason === 'call_back_now'),
      ),
    ).toEqual([]);
    const after = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, arrived.partyId));
    expect(after?.file.callOffer).toMatchObject({ state: 'offered', nowOffered: false, slotStartsAt: null });
    // HAO-952 part 7: the call they asked for went untaken, so a ring back is owed and Ben's list holds it.
    expect(after?.file.callbackOwedAt).toBe(at.toISOString());
    const owed = await withBusiness(t.db, seeded.first, (scope) => callbackList(scope, at));
    expect(owed.filter((item) => item.conversationId === arrived.conversationId)).toHaveLength(1);
    expect(await withBusiness(t.db, seeded.second, (scope) => callbackList(scope, at))).toEqual([]);
    expect(
      after?.file.callOffer?.history.filter((h) => h.event === 'call_now_failed').map((h) => h.detail),
    ).toEqual([`bridge ${bridgeId}: Ben's phone rang out`]);
    expect(await withBusiness(t.db, seeded.second, (scope) => listOpenExceptions(scope))).toEqual([]);

    await write(phone, 'The first one please');
    await work(client);
    expect(sentTo().at(-1)?.body).toBe(CALL_IN_CHAT_LINE);
    const handed = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, arrived.partyId));
    expect(handed?.file.held.some((item) => item.exception === 'callback')).toBe(false);
  });

  it.each([false])('reopens the offer when the customer misses Ben’s call (retry: %s)', async (useRetry) => {
    const phone = nextPhone();
    const client = models();
    const arrived = await write(phone, 'My kitchen tap is leaking.');
    await work(client);
    await write(phone, 'NG9 2AB. It drips when closed, the mixer tap.');
    await work(client);
    await write(phone, 'Now please');
    await work(client);
    const read = async () =>
      (await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, arrived.partyId)))!.file;
    let bridgeId = (await read()).callOffer!.bridgeId!;
    if (useRetry) {
      await onAssigneeStatus(
        t.db,
        seeded.first,
        bridgeId,
        { callStatus: 'no-answer', callSid: null, durationSeconds: null },
        bridge,
      );
      at = new Date(at.getTime() + 5 * 60_000);
      await benMissed(t.db, seeded.first, bridgeId, bridge, now);
      const [original] = await t.admin<{ run_id: string }>(
        'select run_id from bridge_calls where business_id = $1 and id = $2',
        [seeded.first.businessId, bridgeId],
      );
      const [retry] = await t.admin<{ id: string }>(
        'select id from bridge_calls where business_id = $1 and run_id = $2',
        [seeded.first.businessId, `${original!.run_id}:retry`],
      );
      bridgeId = retry!.id;
    }
    await onAssigneeAnswered(t.db, seeded.first, bridgeId, { answeredBy: 'human', callSid: null }, bridge);
    await onCustomerDialEnded(
      t.db,
      seeded.first,
      bridgeId,
      { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: 0 },
      bridge,
    );
    // A replayed dial callback reopens it once.
    await onCustomerDialEnded(
      t.db,
      seeded.first,
      bridgeId,
      { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: 0 },
      bridge,
    );
    const reopened = (await read()).callOffer!;
    expect(reopened).toMatchObject({ state: 'offered', takenAs: null, nowOffered: false });
    expect(reopened.history.filter((h) => h.event === 'customer_missed')).toHaveLength(1);
    // They wrote on WhatsApp within the day, so the missed-call text is Ben's own words, sent once.
    expect(
      providers.messaging.sent
        .filter((message) => message.to === phone && message.body === CUSTOMER_MISSED_LINE)
        .map((message) => [
          message.channel,
          message.body,
          message.channel === 'whatsapp' ? (message.template ?? null) : null,
        ]),
    ).toEqual([['whatsapp', CUSTOMER_MISSED_LINE, null]]);

    await write(phone, 'Sorry, missed you, can you call me later?');
    await work(client);
    const sent = providers.messaging.sent.filter((message) => message.to === phone);
    expect(sent.at(-1)?.body).toBe(CALL_IN_CHAT_LINE);
    expect((await read()).held.some((item) => item.exception === 'callback')).toBe(false);
  });

  it.each([false])(
    'uses the current emergency bridge for missed-call advice (retry: %s)',
    async (useRetry) => {
      const phone = nextPhone();
      const client = models();
      const arrived = await write(phone, 'My kitchen tap is leaking.');
      await work(client);
      await write(phone, 'NG9 2AB. It drips when closed, the mixer tap.');
      await work(client);
      await write(phone, 'Now please');
      await work(client);
      const readFile = () =>
        withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, arrived.partyId));
      const ordinaryId = (await readFile())!.file.callOffer!.bridgeId!;
      const miss = { callStatus: 'no-answer', callSid: null, durationSeconds: null };
      const noVoice = { providers, now, publicBaseUrl: bridge.publicBaseUrl };
      await onAssigneeStatus(t.db, seeded.first, ordinaryId, miss, bridge);
      await benMissed(t.db, seeded.first, ordinaryId, noVoice, now);

      const beforeOffer = voice.placed.length;
      await write(phone, 'The flooding is not stopping');
      await work(client);
      expect(voice.placed).toHaveLength(beforeOffer);
      expect((await readFile())!.file.callOffer).toMatchObject({ state: 'offered', emergency: true });
      expect(providers.messaging.sent.filter((message) => message.to === phone).at(-1)?.body).toContain(
        ringUsLineText(seeded.first.businessPhone),
      );
      await write(phone, 'Yes please ring me');
      await work(client);
      const emergencyId = (await readFile())!.file.callOffer!.bridgeId!;
      expect(emergencyId).not.toBe(ordinaryId);
      await onAssigneeStatus(t.db, seeded.first, emergencyId, miss, bridge);
      const before = providers.messaging.sent.filter((message) => message.to === phone).length;
      let missedId = emergencyId;
      if (useRetry) {
        at = new Date(at.getTime() + 5 * 60_000);
        await benMissed(t.db, seeded.first, emergencyId, bridge, now);
        const [original] = await t.admin<{ run_id: string }>(
          'select run_id from bridge_calls where business_id = $1 and id = $2',
          [seeded.first.businessId, emergencyId],
        );
        const [retry] = await t.admin<{ id: string }>(
          'select id from bridge_calls where business_id = $1 and run_id = $2',
          [seeded.first.businessId, `${original!.run_id}:retry`],
        );
        missedId = retry!.id;
        await onAssigneeStatus(t.db, seeded.first, missedId, miss, bridge);
      }
      await benMissed(t.db, seeded.first, missedId, useRetry ? bridge : noVoice, now);
      await benMissed(t.db, seeded.first, missedId, useRetry ? bridge : noVoice, now);
      const followups = providers.messaging.sent.filter((message) => message.to === phone).slice(before);
      expect(followups).toHaveLength(1);
      expect(followups[0]!.channel).toBe('whatsapp');
      expect(followups[0]!.body).toContain('turn off the water at the stopcock');
      expect(
        (await readFile())!.file.callOffer!.history.filter((event) => event.event === 'rung_now'),
      ).toHaveLength(2);
    },
  );

  it('uses the existing recording and customer dial when Ben answers, and the same retry rings once', async () => {
    const phone = nextPhone();
    const arrived = await write(phone, 'My tap is leaking.');
    await work(models());
    const stored = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, arrived.partyId));
    const deps = callFirst(t.db, seeded.first, bridge, now);
    const count = voice.placed.length;
    const call = await deps.acts!.ringNow(stored!.file, 'test-human');
    expect(call.ok).toBe(true);
    if (!call.ok) throw new Error(call.detail);
    expect(await deps.acts!.ringNow(stored!.file, 'test-human')).toEqual(call);
    // The call waits for Ready: nothing has rung yet, and Ready rings it once.
    expect(voice.placed.length).toBe(count);
    await tapReady(call.bridgeId);
    expect(voice.placed.length).toBe(count + 1);
    // Operative-first, and the office answering is the acceptance (the founder, 23 Nov 2026): a
    // person's answer dials the customer at once, with no whisper, no key and no recording notice.
    const twiml = await onAssigneeAnswered(
      t.db,
      seeded.first,
      call.bridgeId,
      { answeredBy: 'human', callSid: null },
      bridge,
    );
    expect(twiml).not.toContain('<Gather');
    expect(twiml).not.toContain('<Say');
    expect(twiml).toContain(phone);
    expect(twiml).toContain('callerId="+447700900996"');
    expect(twiml).toContain('record="record-from-answer-dual"');
    await onCustomerAnswered(
      t.db,
      seeded.first,
      call.bridgeId,
      { callStatus: 'in-progress', callSid: 'CAcustomer-test', durationSeconds: null },
      bridge,
    );
    await onCustomerDialEnded(
      t.db,
      seeded.first,
      call.bridgeId,
      { dialStatus: 'completed', dialCallSid: 'CAcustomer-test', durationSeconds: 30 },
      bridge,
    );
  });

  it('reserves a chosen callback once, rejects a competing lead and rings Ben when it is due', async () => {
    const a = await write(nextPhone(), 'Need a tap fixed.');
    const b = await write(nextPhone(), 'Need a door fixed.');
    const slots = await withBusiness(t.db, seeded.first, (scope) => nextCallbackSlots(scope, now()));
    expect(slots).toHaveLength(3);
    for (const offered of slots) {
      expect(new Date(offered.startsAt).getUTCMinutes()).toBe(0);
      expect(offered.label).not.toMatch(/:30|between/);
    }
    const slot = slots[0]!;
    expect(
      await withBusiness(t.db, seeded.first, (scope) =>
        bookCallback(scope, a.conversationId, slot, now(), null),
      ),
    ).toMatchObject({ ok: true, exceptionId: expect.any(String), slot });
    expect(
      await withBusiness(t.db, seeded.first, (scope) =>
        bookCallback(scope, a.conversationId, slot, now(), null),
      ),
    ).toMatchObject({ ok: true, exceptionId: expect.any(String), slot });
    expect(
      await withBusiness(t.db, seeded.first, (scope) =>
        bookCallback(scope, b.conversationId, slot, now(), null),
      ),
    ).toMatchObject({ ok: false, reason: 'taken' });
    const booked = (await withBusiness(t.db, seeded.first, (scope) => listOpenExceptions(scope))).find(
      (row) => row.reason === 'callback_booked' && row.conversationId === a.conversationId,
    )!;
    expect(
      await withBusiness(t.db, seeded.first, (scope) =>
        bookCallback(scope, a.conversationId, slot, now(), null),
      ),
    ).toMatchObject({ ok: true, exceptionId: booked.id, slot });
    expect(booked.context).toEqual({ callback: { startsAt: slot.startsAt, endsAt: slot.endsAt } });
    const queued = await t.admin<{ count: number }>(
      'select count(*)::int as count from queue.jobs where business_id = $1 and dedupe_key = $2',
      [seeded.first.businessId, `call.remind:${booked.id}`],
    );
    expect(queued[0]?.count).toBe(1);
    await expect(ringCallback(t.db, seeded.first, booked.id, bridge, now)).rejects.toThrow(/not due/);
    const due = () => new Date(slot.startsAt);
    const placed = voice.placed.length;
    await ringCallback(t.db, seeded.first, booked.id, bridge, due);
    expect(voice.placed.length).toBe(placed);
    const [callbackBridge] = await t.admin<{ id: string }>(
      'select id from bridge_calls where business_id = $1 and run_id = $2',
      [seeded.first.businessId, `ben:callback:${booked.id}`],
    );
    await tapReady(callbackBridge!.id);
    expect(voice.placed.length).toBe(placed + 1);
    expect(voice.placed.at(-1)).toMatchObject({ to: '+441632960811', from: '+447700900996' });
    await ringCallback(t.db, seeded.first, booked.id, undefined, due);
    await ringCallback(t.db, seeded.first, booked.id, undefined, due);
    const reminders = (await withBusiness(t.db, seeded.first, (scope) => listOpenExceptions(scope))).filter(
      (row) => row.key === `call.remind:${booked.id}`,
    );
    expect(reminders).toHaveLength(1);
    // One card for the missed callback: the reminder replaces the booking's own, which frees its time.
    const open = await withBusiness(t.db, seeded.first, (scope) => listOpenExceptions(scope));
    // The chat shown as the callback rang (call_thread) is not a second card to ring them.
    expect(
      open
        .filter((row) => row.conversationId === a.conversationId && row.reason !== 'call_thread')
        .map((row) => row.reason),
    ).toEqual(['call_back_now']);
    expect(
      await withBusiness(t.db, seeded.first, (scope) =>
        bookCallback(scope, b.conversationId, slot, now(), null),
      ),
    ).toMatchObject({ ok: true, slot });
    for (const row of await withBusiness(t.db, seeded.first, (scope) => listOpenExceptions(scope)))
      if (row.conversationId === a.conversationId || row.conversationId === b.conversationId)
        await withBusiness(t.db, seeded.first, (scope) =>
          resolveException(scope, { key: row.key, resolution: 'cleared', by: actor }),
        );
  });

  it('leaves one card when Ben misses the ring for a booked callback', async () => {
    const lead = await write(nextPhone(), 'Need a gate latch fixed.');
    // A later day than the callbacks above, so Ben's line is free when this one is due.
    const [slot] = await withBusiness(t.db, seeded.first, (scope) =>
      nextCallbackSlots(scope, new Date(now().getTime() + 3 * 24 * 60 * 60_000)),
    );
    const booking = await withBusiness(t.db, seeded.first, (scope) =>
      bookCallback(scope, lead.conversationId, slot!, now(), null),
    );
    if (!booking.ok) throw new Error(booking.reason);
    const due = () => new Date(slot!.startsAt);
    await ringCallback(t.db, seeded.first, booking.exceptionId, bridge, due);
    const [rung] = await t.admin<{ id: string }>(
      'select id from bridge_calls where business_id = $1 and run_id = $2',
      [seeded.first.businessId, `ben:callback:${booking.exceptionId}`],
    );
    const cards = async () =>
      (await withBusiness(t.db, seeded.first, (scope) => listOpenExceptions(scope)))
        .filter(
          (row) =>
            row.conversationId === lead.conversationId &&
            (row.reason === 'callback_booked' || row.reason === 'call_back_now'),
        )
        .map((row) => ({ reason: row.reason, key: row.key }));
    // While he is being rung, and through the one retry, the booking is still his only card.
    expect((await cards()).map((card) => card.reason)).toEqual(['callback_booked']);
    await onAssigneeStatus(
      t.db,
      seeded.first,
      rung!.id,
      { callStatus: 'no-answer', callSid: null, durationSeconds: null },
      { ...bridge, now: due },
    );
    const noVoice = { providers, now: due, publicBaseUrl: bridge.publicBaseUrl };
    await benMissed(t.db, seeded.first, rung!.id, noVoice, due);
    await benMissed(t.db, seeded.first, rung!.id, noVoice, due);
    expect(await cards()).toEqual([
      { reason: 'call_back_now', key: `call_back_now:callback:${booking.exceptionId}:retry` },
    ]);
    await withBusiness(t.db, seeded.first, (scope) =>
      resolveException(scope, {
        key: `call_back_now:callback:${booking.exceptionId}:retry`,
        resolution: 'cleared',
        by: actor,
      }),
    );
  });

  // R15 Q05 (frozen fixture handy-os-r15-public-fixtures-v1, steps s04 and s05) and the captain's
  // choice of 30 Dec 2026 to build it; rule C17. The fixture's due 1800 is the booked time, its next
  // due 1860 a minute after Ben's call for it was placed.
  it('rings Ben once more a minute after the customer does not answer his call for their booked callback, and only once', async () => {
    const phone = nextPhone();
    const lead = await write(phone, 'Need a shelf put up.');
    // Hours after the callbacks above, so Ben's line is free when this one is due, and within the day
    // of the lead's message, so the text after a missed call is free words in their WhatsApp window.
    const [slot] = await withBusiness(t.db, seeded.first, (scope) =>
      nextCallbackSlots(scope, new Date(now().getTime() + 4 * 60 * 60_000)),
    );
    const booking = await withBusiness(t.db, seeded.first, (scope) =>
      bookCallback(scope, lead.conversationId, slot!, now(), null),
    );
    if (!booking.ok) throw new Error(booking.reason);
    const booked = booking.exceptionId;
    const due = new Date(slot!.startsAt);
    const clock = { at: due };
    const deps = { ...bridge, now: () => clock.at };
    const after = (seconds: number) => {
      clock.at = new Date(due.getTime() + seconds * 1000);
      return clock.at;
    };
    const runs = (runId: string) =>
      t.admin<{ id: string }>('select id from bridge_calls where business_id = $1 and run_id = $2', [
        seeded.first.businessId,
        runId,
      ]);
    const ringAndMiss = async (runId: string, missAt: number) => {
      const [rung] = await runs(runId);
      await ringWaitingCall(t.db, seeded.first, { bridgeId: rung!.id, via: 'ready', attempt: 0 }, deps);
      await onAssigneeAnswered(t.db, seeded.first, rung!.id, { answeredBy: 'human', callSid: null }, deps);
      after(missAt);
      await onCustomerDialEnded(
        t.db,
        seeded.first,
        rung!.id,
        { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: 0 },
        deps,
      );
      return rung!.id;
    };
    const booking$ = async () =>
      (await withBusiness(t.db, seeded.first, (scope) => listOpenExceptions(scope))).find(
        (row) => row.id === booked,
      );
    const followUps = () =>
      t.admin<{ run_at: Date }>(
        'select run_at from queue.jobs where business_id = $1 and type = $2 and dedupe_key = $3',
        [seeded.first.businessId, 'call.follow_up', `call.follow_up:${booked}`],
      );
    const toBen = () => voice.placed.filter((call) => call.to === '+441632960811').length;
    const missedTexts = () =>
      providers.messaging.sent.filter(
        (message) => message.to === phone && message.body === CUSTOMER_MISSED_LINE,
      );

    // s03: Ben's call for the booking is placed at its time, and the customer's phone rings out (s04).
    await ringCallback(t.db, seeded.first, booked, deps, deps.now);
    const missed = await ringAndMiss(`ben:callback:${booked}`, 1);
    const nextDue = new Date(due.getTime() + 60_000).toISOString();
    // s04: the booking stays open on Ben's desk, its time unchanged, and its next due a minute on.
    expect(await booking$()).toMatchObject({
      reason: 'callback_booked',
      assignee: 'desk',
      context: {
        callback: {
          startsAt: slot!.startsAt,
          endsAt: slot!.endsAt,
          followUp: { dueAt: nextDue, afterBridgeId: missed },
        },
      },
    });
    expect((await followUps()).map((job) => new Date(job.run_at).toISOString())).toEqual([nextDue]);
    const scheduled = await t.admin<{ payload: unknown }>(
      'select payload from events where business_id = $1 and subject_id = $2 and type = $3',
      [seeded.first.businessId, booked, 'exception.follow_up_scheduled'],
    );
    expect(scheduled.map((row) => row.payload)).toEqual([{ bridgeId: missed, dueAt: nextDue }]);
    expect(missedTexts()).toHaveLength(1);

    // s05: the same call asked for again places nothing: one attempt.
    const rang = toBen();
    after(2);
    await ringCallback(t.db, seeded.first, booked, deps, deps.now);
    expect(await runs(`ben:callback:${booked}`)).toHaveLength(1);
    expect(toBen()).toBe(rang);

    // Early, the follow-up waits for its minute; then Ben is rung for the booking once more.
    after(30);
    await expect(ringCallbackFollowUp(t.db, seeded.first, booked, deps, deps.now)).rejects.toThrow(/not due/);
    after(60);
    await ringCallbackFollowUp(t.db, seeded.first, booked, deps, deps.now);
    await ringAndMiss(`ben:callback:${booked}:follow-up`, 65);
    expect(toBen()).toBe(rang + 1);
    // A follow-up they miss is not followed up again, nor texted twice; the booking stays on his desk.
    expect(await followUps()).toHaveLength(1);
    expect((await booking$())?.context).toMatchObject({
      callback: { followUp: { dueAt: nextDue, afterBridgeId: missed } },
    });
    expect(missedTexts()).toHaveLength(1);
    const open = (await booking$())!;
    await withBusiness(t.db, seeded.first, (scope) =>
      resolveException(scope, { key: open.key, resolution: 'cleared', by: actor }),
    );
  });

  it('rings Ben first for a new inbound caller and sends the approved WhatsApp acknowledgement', async () => {
    // The office's legs left open by earlier tests end first: while it is on a call, or being rung
    // for one, a caller is told the line is busy and rings nobody.
    const open = await t.admin<{ id: string; status: string }>(
      "select id, status from bridge_calls where business_id = $1 and run_id like 'ben:%' and status in ('ringing_assignee', 'connecting', 'connected')",
      [seeded.first.businessId],
    );
    for (const row of open)
      await onAssigneeStatus(
        t.db,
        seeded.first,
        row.id,
        {
          callStatus: row.status === 'ringing_assignee' ? 'no-answer' : 'completed',
          callSid: null,
          durationSeconds: null,
        },
        bridge,
      );
    const phone = nextPhone();
    const sid = 'CAnew-lead';
    const twiml = await beginInboundCall(
      t.db,
      seeded.first,
      { callSid: sid, from: phone, to: seeded.first.businessPhone },
      bridge,
    );
    expect(twiml).toContain('+441632960811');
    expect(twiml).not.toContain(seeded.first.contractorPhone);
    const [row] = await t.admin<{ id: string }>(
      'select id from bridge_calls where business_id = $1 and parent_call_sid = $2',
      [seeded.first.businessId, sid],
    );
    await onInboundDialEnded(
      t.db,
      seeded.first,
      row!.id,
      'business',
      { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: 0 },
      bridge,
    );
    // A replay must reuse the approved send, even though the caller has no WhatsApp window.
    await onInboundDialEnded(
      t.db,
      seeded.first,
      row!.id,
      'business',
      { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: 0 },
      bridge,
    );
    expect(providers.messaging.sent.filter((message) => message.to === phone)).toEqual([
      expect.objectContaining({
        channel: 'whatsapp',
        body: PROPOSED_TEMPLATES.missed_call_utility_v2!.body.replace('{{1}}', 'there'),
        template: expect.objectContaining({ id: `HX${'a'.repeat(32)}` }),
      }),
    ]);
  });

  describe('a call-now nobody took (the founder, 19 Nov 2026)', () => {
    /** How many calls Ben's desk has placed: a second call-now would add one. */
    const bridgeCount = async () =>
      Number(
        (
          await t.admin<{ n: string }>(
            "select count(*) as n from bridge_calls where business_id = $1 and run_id like 'ben:%'",
            [seeded.first.businessId],
          )
        )[0]!.n,
      );
    /** A described enquiry whose customer said yes to a call now: Ben's leg is ringing. */
    async function callNowRinging(tap = true) {
      await benFree();
      const phone = nextPhone();
      const client = models();
      const arrived = await write(phone, 'My kitchen tap is leaking.');
      await work(client);
      await write(phone, 'NG9 2AB. It drips when closed, the mixer tap.');
      await work(client);
      await write(phone, 'Now please');
      await work(client);
      const read = async () =>
        (await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, arrived.partyId)))!.file;
      const bridgeId = (await read()).callOffer!.bridgeId!;
      if (tap) await tapReady(bridgeId);
      const sentTo = () => providers.messaging.sent.filter((message) => message.to === phone);
      return { phone, client, arrived, bridgeId, read, sentTo, before: sentTo().length };
    }
    /** Ben's legs left ringing by earlier tests ring out, so a call now can ring him. */
    async function benFree() {
      const open = await t.admin<{ id: string }>(
        "select id from bridge_calls where business_id = $1 and run_id like 'ben:%' and status in ('ringing_assignee', 'connecting', 'connected')",
        [seeded.first.businessId],
      );
      for (const row of open)
        await onAssigneeStatus(
          t.db,
          seeded.first,
          row.id,
          { callStatus: 'no-answer', callSid: null, durationSeconds: null },
          bridge,
        );
    }
    const bridgeRow = async (id: string) =>
      (
        await t.admin<{ status: string; error: string | null }>(
          'select status, error from bridge_calls where business_id = $1 and id = $2',
          [seeded.first.businessId, id],
        )
      )[0]!;

    it("answered by the office handset's voicemail: the customer is not rung, one message that the chat carries on, no retry", async () => {
      const call = await callNowRinging();
      const placed = voice.placed.length;
      // A handset's leg is placed with detection, since there is no key to press: a machine is a miss.
      const answered = await onAssigneeAnswered(
        t.db,
        seeded.first,
        call.bridgeId,
        { answeredBy: 'machine_start', callSid: null },
        bridge,
      );
      expect(answered).toContain('<Hangup/>');
      expect(answered).not.toContain(call.phone);
      await onAssigneeStatus(
        t.db,
        seeded.first,
        call.bridgeId,
        { callStatus: 'completed', callSid: null, durationSeconds: 14 },
        bridge,
      );
      expect(await bridgeRow(call.bridgeId)).toEqual({ status: 'assignee_missed', error: 'machine' });
      await benMissed(t.db, seeded.first, call.bridgeId, bridge, now);
      await benMissed(t.db, seeded.first, call.bridgeId, bridge, now);
      expect(voice.placed.length).toBe(placed);
      const sent = call.sentTo().slice(call.before);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.body).toBe(CALL_UNCONNECTED_LINE);
      const failed = (await call.read()).callOffer!.history.filter((h) => h.event === 'call_now_failed');
      expect(failed).toHaveLength(1);
      expect(failed[0]!.detail).toContain("a machine answered Ben's phone");
      expect(failed[0]!.turnId).toBe(sent[0] && (await call.read()).turns.at(-1)!.id);

      // Asking to be rung again rings Ben at once: a customer who asks for a call is always rung.
      await write(call.phone, 'Can you ring me now?');
      await work(call.client);
      expect((await call.read()).callOffer).toMatchObject({ state: 'taken', takenAs: 'now' });
      await tapReady((await call.read()).callOffer!.bridgeId!);
      expect(voice.placed.length).toBe(placed + 1);
    });

    const queuedMissed = (bridgeId: string) =>
      t.admin(`select id from queue.jobs where type = 'call.ben_missed' and payload->>'bridgeId' = $1`, [
        bridgeId,
      ]);

    // The lanes desk and the production desk (case router and lead agent) read the message the same way.
    const desks = [false, true] as const;
    it.each(
      desks.flatMap((production) =>
        [
          'No worries, I know you are busy',
          'Yes, ring me on this number',
          "Thanks, I'm on my mobile",
          'The house is on a busy road',
          "Don't worry, call when you're ready",
          "I'll send a photo on WhatsApp too",
          "The tap won't stop, please ring me when you can",
          'Don’t ring my landline, it’s broken',
        ].map((said) => [said, production] as const),
      ),
    )(
      'keeps a ringing call-now when the customer writes "%s" (production desk: %s), and rings them when the office answers',
      async (said, production) => {
        const call = await callNowRinging();
        const bridges = await bridgeCount();
        await write(call.phone, said);
        await work(call.client, seeded.first, production);
        // Their own call-now is the call they asked for: asking to be rung places no second one.
        expect(await bridgeCount()).toBe(bridges);
        expect(await bridgeRow(call.bridgeId)).toMatchObject({ status: 'ringing_assignee' });
        const dial = await onAssigneeAnswered(
          t.db,
          seeded.first,
          call.bridgeId,
          { answeredBy: 'human', callSid: null },
          bridge,
        );
        expect(dial).toContain(call.phone);
        await onAssigneeStatus(
          t.db,
          seeded.first,
          call.bridgeId,
          { callStatus: 'completed', callSid: null, durationSeconds: 30 },
          bridge,
        );
      },
    );

    // [said, the call line the customer is sent beside the turn's own reply, whether the offer records a no, waiting (no tap yet)]
    it.each(
      desks.flatMap((production) =>
        (
          [
            ['Actually not now, I am driving', CALL_IN_CHAT_LINE, false, false],
            ['Can you ring me tomorrow at 9?', CALL_IN_CHAT_LINE, false, true],
            ["I can't answer my mobile while driving, ring me in 10", CALL_IN_CHAT_LINE, false, false],
            ['No thanks, text me instead', null, true, false],
            ["Please don't call, I'll send photos on WhatsApp", null, true, true],
            ["Please don't call me on WhatsApp", null, true, false],
            ['Please don’t call me on WhatsApp', null, true, true],
            ["Please don't ever call me on WhatsApp", null, true, false],
            ["Not now, I'm driving. The tap is under the kitchen sink.", CALL_IN_CHAT_LINE, false, false],
            ['Ring me on WhatsApp please', CALL_ELSEWHERE_LINE, false, false],
            ["Please don't call this number, ring my other number", CALL_ELSEWHERE_LINE, false, true],
            ["Don't ring this one, call my landline", CALL_ELSEWHERE_LINE, false, false],
            ['Call my other number 07700900123', CALL_ELSEWHERE_LINE, false, true],
            ['dont worry ring my other number', CALL_ELSEWHERE_LINE, false, false],
            ["Don't worry call me on WhatsApp", CALL_ELSEWHERE_LINE, false, true],
            ['never mind call my landline', CALL_ELSEWHERE_LINE, false, false],
          ] as const
        ).map((row) => [...row, production] as const),
      ),
    )(
      'takes a call-now back when the customer writes "%s": the turn carries on, the offer records it, no unconnected line',
      async (said, line, refused, waiting, production) => {
        const call = await callNowRinging(!waiting);
        const ended = voice.ended.length;
        await write(call.phone, said);
        await work(call.client, seeded.first, production);
        expect(await bridgeRow(call.bridgeId)).toEqual({ status: 'refused', error: 'withdrawn' });
        const told = () =>
          call
            .sentTo()
            .slice(call.before)
            .map((m) => m.body);
        // The turn's own reply is sent as ever: job words are still read, not swallowed by a fixed line.
        // (The lead agent's own words are its model's; the lanes desk's are fixed.)
        if (!production) expect(told()).toContain('We need a quick check before we can price this.');
        // On the production desk the lead answers the message and the call line follows its reply.
        if (production) {
          expect(told()).toContain(LEAD_REPLY);
          if (line) expect(told().at(-1)).toBe(line);
        }
        for (const other of [CALL_IN_CHAT_LINE, CALL_ELSEWHERE_LINE, CALL_UNCONNECTED_LINE])
          expect(told().includes(other)).toBe(other === line);
        const offer = (await call.read()).callOffer!;
        expect(offer.history.some((h) => h.event === 'call_now_failed')).toBe(true);
        expect(!!offer.refused).toBe(refused);
        expect(await queuedMissed(call.bridgeId)).toEqual([]);
        // An office leg already ringing is hung up; one still waiting has none to end.
        expect(voice.ended.length - ended).toBe(waiting ? 0 : 1);
        // Nothing rings later: a Ready tap finds nothing, and an answer does not dial the customer.
        if (waiting) expect(await tapReady(call.bridgeId)).toBe('gone');
        else {
          const dial = await onAssigneeAnswered(
            t.db,
            seeded.first,
            call.bridgeId,
            { answeredBy: 'human', callSid: null },
            bridge,
          );
          expect(dial).not.toContain(call.phone);
        }
        const before = told();
        await benMissed(t.db, seeded.first, call.bridgeId, bridge, now);
        expect(told()).toEqual(before);
      },
    );

    it('sends nothing once Ben has taken the conversation, and records why', async () => {
      const call = await callNowRinging();
      await withBusiness(t.db, seeded.first, (scope) =>
        setConversationControl(scope, {
          conversationId: call.arrived.conversationId,
          control: 'human',
          by: actor,
          at,
        }),
      );
      await onAssigneeAnswered(
        t.db,
        seeded.first,
        call.bridgeId,
        { answeredBy: 'human', callSid: null },
        bridge,
      );
      await benMissed(t.db, seeded.first, call.bridgeId, bridge, now);
      expect(call.sentTo()).toHaveLength(call.before);
      expect(
        (await withBusiness(t.db, seeded.first, (scope) => listOpenExceptions(scope))).filter(
          (row) => row.reason === 'callback_booked' && row.conversationId === call.arrived.conversationId,
        ),
      ).toEqual([]);
      expect(
        (await call.read()).callOffer!.history.find((h) => h.event === 'call_now_failed')?.detail,
      ).toContain(call.bridgeId);
    });

    it('a customer who asks to be rung again after it is rung once', async () => {
      const call = await callNowRinging();
      await onAssigneeStatus(
        t.db,
        seeded.first,
        call.bridgeId,
        { callStatus: 'no-answer', callSid: null, durationSeconds: null },
        bridge,
      );
      await benMissed(t.db, seeded.first, call.bridgeId, bridge, now);
      const placed = voice.placed.length;
      await write(call.phone, 'Can you ring me now?');
      await work(call.client);
      await tapReady((await call.read()).callOffer!.bridgeId!);
      expect(voice.placed.length).toBe(placed + 1);
    });

    it("says the chat carries on when Ben's leg cannot even be placed", async () => {
      await benFree();
      const phone = nextPhone();
      const client = models();
      await write(phone, 'My kitchen tap is leaking.');
      await work(client);
      await write(phone, 'NG9 2AB. It drips when closed, the mixer tap.');
      await work(client);
      await write(phone, 'Now please');
      await work(client);
      // The office taps Ready but the leg cannot be placed: the customer is told, as before.
      const [waiting] = await t.admin<{ id: string }>(
        "select id from bridge_calls where business_id = $1 and status = 'ringing_assignee' and parent_call_sid is null and run_id like 'ben:desk:%' order by occurred_at desc limit 1",
        [seeded.first.businessId],
      );
      voice.failNext();
      expect(await tapReady(waiting!.id)).toBe('failed');
      await benMissed(t.db, seeded.first, waiting!.id, bridge, now);
      const last = providers.messaging.sent.filter((message) => message.to === phone).at(-1)!;
      expect(last.body).toBe(CALL_UNCONNECTED_LINE);
    });

    it('outside their WhatsApp window, tells them in the approved words that ask for no call time, and leaves Ben no card (the desk books no call times, 5 Dec 2026)', async () => {
      const call = await callNowRinging();
      await onAssigneeStatus(
        t.db,
        seeded.first,
        call.bridgeId,
        { callStatus: 'no-answer', callSid: null, durationSeconds: null },
        bridge,
      );
      const sid = `HX${'e'.repeat(32)}`;
      const was = at;
      // A day on, the window their last WhatsApp message opened has shut.
      at = new Date(at.getTime() + 25 * 60 * 60_000);
      await setTestSetting(
        t.db,
        seeded.first,
        'comms.approved_templates',
        {
          missed_call_utility_v2: { approved: true, id: `HX${'a'.repeat(32)}` },
          [BEN_MISSED_YOU_TEMPLATE]: { approved: true, id: sid },
        },
        at,
      );
      try {
        await benMissed(t.db, seeded.first, call.bridgeId, bridge, now);
        expect(call.sentTo().slice(call.before)).toEqual([
          expect.objectContaining({
            channel: 'whatsapp',
            template: expect.objectContaining({ id: sid }),
            // The job's title is the scoped job type the model read, "leaking kitchen tap".
            body: "Hi there, it's Ben from Handy Services. I tried to give you a ring just now about leaking kitchen tap. Reply here with what needs doing, or send me a few photos or a quick video of the job and I'll get it priced up.",
          }),
        ]);
        expect(
          (await withBusiness(t.db, seeded.first, (scope) => listOpenExceptions(scope))).filter(
            (row) => row.conversationId === call.arrived.conversationId && row.reason === 'call_back_now',
          ),
        ).toEqual([]);
      } finally {
        await setTestSetting(
          t.db,
          seeded.first,
          'comms.approved_templates',
          { missed_call_utility_v2: { approved: true, id: `HX${'a'.repeat(32)}` } },
          at,
        );
        at = was;
      }
    });
  });

  it('stops counting Ben as on a call once a bridge whose callback never came is stale', async () => {
    // The office being busy no longer stops a call being offered: it waits in line (HAO-711).
    const phone = nextPhone();
    const arrived = await write(phone, 'My garden gate is broken.');
    await work(models());
    const stored = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, arrived.partyId));
    // Clear of the booked callback rung earlier in this file, which holds Ben for its own hour.
    const ringAt = new Date(at.getTime() + 4 * 60 * 60_000);
    const deps = callFirst(t.db, seeded.first, bridge, () => ringAt);
    // An emergency's ring is placed at once, so the leg is on the line from the start.
    const call = await deps.acts!.ringNow(stored!.file, 'stale-test', { emergency: true });
    expect(call).toMatchObject({ ok: true });
    const busyAt = (when: Date) => withBusiness(t.db, seeded.first, (scope) => benBusy(scope, when));
    expect(await busyAt(ringAt)).toBe(true);
    expect(await deps.times.nowCanRing(ringAt)).toBe(true);
    expect(await busyAt(new Date(ringAt.getTime() + 61 * 60_000))).toBe(false);
  });

  it('queues no retry when the dial to Ben never reached the provider', async () => {
    const phone = nextPhone();
    const arrived = await write(phone, 'My shed roof leaks.');
    await work(models());
    const stored = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, arrived.partyId));
    const ringAt = new Date(at.getTime() + 5 * 60 * 60_000);
    voice.failNext();
    const call = await callFirst(t.db, seeded.first, bridge, () => ringAt).acts!.ringNow(
      stored!.file,
      'dial-fail-test',
      { emergency: true },
    );
    expect(call).toEqual({ ok: false, detail: 'dial_failed' });
    const queued = await t.admin<{ count: number }>(
      "select count(*)::int as count from queue.jobs j join bridge_calls b on b.id::text = j.payload->>'bridgeId' where j.business_id = $1 and j.type = $2 and b.run_id = $3",
      [seeded.first.businessId, 'call.ben_missed', 'ben:dial-fail-test'],
    );
    expect(queued[0]?.count).toBe(0);
  });

  it('offers no call when Ben has no handset, and a callback booked earlier goes on his desk', async () => {
    const phone = nextPhone();
    await write(phone, 'Are you a real person?', seeded.second);
    await work(models(), seeded.second);
    const offer = providers.messaging.sent.filter((message) => message.to === phone).map((m) => m.body);
    expect(offer).toEqual([]);

    const lead = await write(nextPhone(), 'Need a shelf put up.', seeded.second);
    const [slot] = await withBusiness(t.db, seeded.second, (scope) => nextCallbackSlots(scope, now()));
    await withBusiness(t.db, seeded.second, (scope) =>
      bookCallback(scope, lead.conversationId, slot!, now(), null),
    );
    const booked = (await withBusiness(t.db, seeded.second, (scope) => listOpenExceptions(scope))).find(
      (row) => row.reason === 'callback_booked' && row.conversationId === lead.conversationId,
    )!;
    const placed = voice.placed.length;
    await ringCallback(t.db, seeded.second, booked.id, bridge, () => new Date(slot!.startsAt));
    expect(voice.placed.length).toBe(placed);
    expect(
      (await withBusiness(t.db, seeded.second, (scope) => listOpenExceptions(scope))).some(
        (row) => row.key === `call.remind:${booked.id}`,
      ),
    ).toBe(true);
  });

  it('holds a real-person question for Ben with no call promised once call-first is switched off', async () => {
    await withBusiness(t.db, seeded.second, async (scope) => {
      await writeSetting(scope, { key: 'call.first_enabled', value: false, by: actor });
    });
    const phone = nextPhone();
    const arrived = await write(phone, 'Is this a bot?', seeded.second);
    await work(models(), seeded.second);
    expect(providers.messaging.sent.filter((message) => message.to === phone)).toEqual([]);
    const stored = await withBusiness(t.db, seeded.second, (scope) => openCaseFileOf(scope, arrived.partyId));
    expect(stored?.file.callOffer ?? null).toBeNull();
    expect(stored?.file.held.some((item) => item.exception === 'callback')).toBe(true);
  });
  it.each([false, true])(
    'keeps a scheduled callback on tap beside a fence enquiry (fence assigned=%s)',
    async (assigned) => {
      at = new Date('2026-10-14T10:00:00Z');
      const phone = nextPhone();
      const arrived = await write(phone, 'My tap is leaking.');
      const openCase = (type: string) =>
        withBusiness(t.db, seeded.first, async (scope) => {
          const { jobId } = await openEnquiryJob(scope, { customerPartyId: arrived.partyId, by: actor });
          const { file } = openConversation(
            { personId: arrived.partyId, address: phone, text: type, at: now().toISOString() },
            { now, newId: () => randomUUID() },
          );
          file.job.type = type;
          file.waits = [];
          const stored = await createCaseFile(scope, {
            file,
            conversationId: arrived.conversationId,
            partyId: arrived.partyId,
            jobId,
            by: actor,
          });
          await linkConversationJob(scope, { conversationId: arrived.conversationId, jobId, by: actor });
          return stored;
        });
      const tap = await openCase('tap repair');
      const [slot] = await withBusiness(t.db, seeded.first, (scope) => nextCallbackSlots(scope, now()));
      if (!slot) throw new Error('No callback slot');
      expect(
        await withBusiness(t.db, seeded.first, (scope) =>
          bookCallback(scope, arrived.conversationId, slot, now(), tap.jobId),
        ),
      ).toMatchObject({
        ok: true,
        exceptionId: expect.any(String),
      });
      const booked = (await withBusiness(t.db, seeded.first, listOpenExceptions)).find(
        (row) => row.reason === 'callback_booked' && row.conversationId === arrived.conversationId,
      )!;
      expect(booked.jobId).toBe(tap.jobId);
      const fence = await openCase('fence repair');
      const assign = (jobId: string) =>
        withBusiness(t.db, seeded.first, async (scope) => {
          await scope.tx
            .update(schema.jobs)
            .set({ stage: 'scheduled' })
            .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
          await appendEvent(scope, {
            type: 'job.stage_changed',
            actor,
            subjectId: jobId,
            payload: { from: 'enquiry', to: 'scheduled' },
            idempotencyKey: randomUUID(),
          });
          const id = randomUUID();
          await scope.tx.insert(schema.assignments).values({
            id,
            businessId: scope.businessId,
            jobId,
            contractorPartyId: seeded.first.parties.contractor,
            role: 'lead',
          });
          await appendEvent(scope, {
            type: 'assignment.made',
            actor,
            subjectId: id,
            payload: { jobId, contractorPartyId: seeded.first.parties.contractor, role: 'lead' },
            idempotencyKey: randomUUID(),
          });
        });
      if (assigned) await assign(fence.jobId!);

      const [conversation] = await t.admin<{ job_id: string }>(
        'select job_id from conversations where business_id = $1 and id = $2',
        [seeded.first.businessId, arrived.conversationId],
      );
      expect(conversation!.job_id).toBe(fence.jobId);
      const due = () => new Date(slot.startsAt);
      await ringCallback(t.db, seeded.first, booked.id, bridge, due);
      const [waiting] = await t.admin<{ id: string }>(
        'select id from bridge_calls where business_id = $1 and run_id = $2',
        [seeded.first.businessId, `ben:callback:${booked.id}`],
      );
      await ringWaitingCall(
        t.db,
        seeded.first,
        { bridgeId: waiting!.id, via: 'ready', attempt: 0 },
        { ...bridge, now: due },
      );
      const [call] = await t.admin<{ id: string; job_id: string; parent_call_sid: string }>(
        'select id, job_id, parent_call_sid from bridge_calls where business_id = $1 and run_id = $2',
        [seeded.first.businessId, `ben:callback:${booked.id}`],
      );
      expect(call!.job_id).toBe(tap.jobId);
      const parentSid = call!.parent_call_sid;
      await onAssigneeAnswered(
        t.db,
        seeded.first,
        call!.id,
        { answeredBy: 'human', callSid: parentSid },
        { ...bridge, now: due },
      );
      expect(
        (await withBusiness(t.db, seeded.first, readBenCalls)).items.some(
          (item) => item.bridgeId === call!.id,
        ),
      ).toBe(true);
      const facts = { name: 'Riley Example', postcode: 'NG9 2AB', job: 'tap repair', fit: 'clear' as const };
      const customerSid = `CAcallback${call!.id.replaceAll('-', '')}`;
      await onCustomerAnswered(
        t.db,
        seeded.first,
        call!.id,
        { callStatus: 'in-progress', callSid: customerSid, durationSeconds: null },
        { ...bridge, now: due },
      );
      // They talk for a minute: a call that lasted is what closes the booking.
      await onCustomerDialEnded(
        t.db,
        seeded.first,
        call!.id,
        { dialStatus: 'completed', dialCallSid: customerSid, durationSeconds: 60 },
        { ...bridge, now: () => new Date(due().getTime() + 60_000) },
      );
      const transcript =
        '[Customer]: I am Riley Example. The postcode is NG9 2AB. I need a tap repair.\n[Ben]: Yes, we can take that tap repair. Send over photos here.';
      await recordCallRecording(t.db, seeded.first, {
        providerCallId: parentSid,
        recordingId: `RE${call!.id}`,
      });
      await noteBridgeRecording(t.db, seeded.first, parentSid, {
        ...bridge,
        now: due,
        transcriber: createFakeTranscriber(transcript),
      });
      const [recorded] = await t.admin<{ turn_id: string; status: string; body: string }>(
        'select b.turn_id, b.status, t.body from bridge_calls b left join turns t on t.business_id = b.business_id and t.id = b.turn_id where b.business_id = $1 and b.id = $2',
        [seeded.first.businessId, call!.id],
      );
      expect(recorded).toMatchObject({ status: 'completed', body: transcript });
      const model = new FakeModelClient({
        specialist: () => ({
          facts,
          evidence: { name: 'I am Riley Example.', postcode: 'The postcode is NG9 2AB.', job: 'tap repair' },
          fitEvidence: 'Yes, we can take that tap repair.',
        }),
      });
      await handleCallTurn(t.db, seeded.first, recorded!.turn_id, { providers, now: due, client: model });
      expect(model.calls).toHaveLength(1);
      await withBusiness(t.db, seeded.first, async (scope) => {
        const tapCase = await loadCaseFile(scope, tap.file.id);
        const fenceCase = await loadCaseFile(scope, fence.file.id);
        expect(tapCase!.file.stage).toBe('scoping');
        expect(tapCase!.file.job.type).toBe('tap repair');
        expect(factFor(tapCase!.file, 'job_type')?.value).toBe('tap repair');
        expect(factFor(fenceCase!.file, 'job_type')).toBeNull();
        expect(
          tapCase!.file.turns.some(
            (turn) => turn.id === recorded!.turn_id && turn.handledBy?.startsWith('post-call:'),
          ),
        ).toBe(true);
        expect(fenceCase!.file.stage).toBe(fence.file.stage);
        expect(fenceCase!.file.turns.some((turn) => turn.id === recorded!.turn_id)).toBe(false);
      });
      await assign(tap.jobId!);
      expect(
        (await withBusiness(t.db, seeded.first, readBenCalls)).items.some(
          (item) => item.bridgeId === call!.id,
        ),
      ).toBe(false);
      await withBusiness(t.db, seeded.first, async (scope) => {
        const [row] = await scope.tx
          .select()
          .from(schema.bridgeCalls)
          .where(
            and(eq(schema.bridgeCalls.businessId, scope.businessId), eq(schema.bridgeCalls.id, call!.id)),
          );
        expect(await callFile(scope, row!)).toBeNull();
      });
      expect(
        await handleCallTurn(t.db, seeded.first, recorded!.turn_id, { providers, now: due, client: model }),
      ).toBeNull();
      // The callback was a conversation, so its booking is closed and a later ring raises no reminder.
      await ringCallback(t.db, seeded.first, booked.id, undefined, due);
      const open = await withBusiness(t.db, seeded.first, listOpenExceptions);
      expect(open.some((row) => row.id === booked.id || row.key === `call.remind:${booked.id}`)).toBe(false);
      const [closed] = await t.admin<{ resolution: string; resolved_by: string }>(
        'select resolution, resolved_by from exceptions where business_id = $1 and id = $2',
        [seeded.first.businessId, booked.id],
      );
      expect(closed).toEqual({ resolution: 'cleared', resolved_by: 'system:call_bridge' });
    },
  );
});

describe('model communication boundary round 1', () => {
  it.each(['STOP', ' unsubscribe '])('records exact %s without a model call', async (text) => {
    const phone = nextPhone();
    await work(models());
    const source = await write(phone, text);
    const client = models();
    await work(client);
    expect(client.calls).toEqual([]);
    expect(
      await t.admin(
        'select scope,channel,recorded_from_turn_id from consents where party_identifier_id in (select id from party_identifiers where party_id=$1)',
        [source.partyId],
      ),
    ).toEqual([{ scope: 'all', channel: 'whatsapp', recorded_from_turn_id: source.turnId }]);
  });

  it.each(['STOP!', 'unsubscribe.'])('reads punctuated %s through the model', async (text) => {
    const phone = nextPhone();
    await work(models());
    const source = await write(phone, text);
    const client = new FakeModelClient({
      router: () =>
        routerReading({
          communication: { kind: 'all_contact', confidence: 0.98 },
          asks: [{ intent: 'change_of_details', words: text, preference: true }],
        }),
    });
    await work(client);
    expect(client.calls).toHaveLength(1);
    expect(client.calls[0]?.user).toContain(text);
    expect(
      await t.admin(
        'select scope,channel,recorded_from_turn_id from consents where party_identifier_id in (select id from party_identifiers where party_id=$1)',
        [source.partyId],
      ),
    ).toEqual([{ scope: 'all', channel: 'whatsapp', recorded_from_turn_id: source.turnId }]);
  });

  it.each([
    { kind: 'none', confidence: 1, expected: null },
    { kind: 'delivery_status', confidence: 0.95, expected: null },
    { kind: 'call_only', confidence: 0.9, expected: 'call' },
    { kind: 'all_contact', confidence: 0.98, expected: 'all' },
  ] as const)(
    'persists only a confident $kind verdict with source and stable receipts',
    async ({ kind, confidence, expected }) => {
      const phone = nextPhone();
      const source = await write(
        phone,
        'Can you stop the leak? Materials included, Friday please, text rather than call.',
      );
      expect(
        await t.admin(
          'select id from consents where party_identifier_id in (select id from party_identifiers where party_id=$1)',
          [source.partyId],
        ),
      ).toEqual([]);
      const client = new FakeModelClient({
        router: () =>
          routerReading({
            communication: { kind, confidence },
            asks: [
              { intent: 'after_quote', words: 'Materials included?' },
              { intent: 'booking', words: 'Friday please' },
              { intent: 'change_of_details', words: 'text rather than call', preference: true },
            ],
          }),
      });
      await work(client);
      const rows = await t.admin(
        'select id,scope,channel,recorded_from_turn_id from consents where party_identifier_id in (select id from party_identifiers where party_id=$1)',
        [source.partyId],
      );
      if (expected)
        expect(rows).toEqual([
          {
            id: expect.any(String),
            scope: expected,
            channel: 'whatsapp',
            recorded_from_turn_id: source.turnId,
          },
        ]);
      else expect(rows).toEqual([]);
      const stored = (await withBusiness(t.db, seeded.first, (scope) =>
        openCaseFileOf(scope, source.partyId),
      ))!;
      if (kind === 'call_only') {
        expect(stored.file.parties[0]?.prefersText).toBe(true);
        expect(
          stored.file
            .requests!.filter((request) => request.turnId === source.turnId)
            .map((request) => request.words),
        ).toEqual(expect.arrayContaining(['Materials included?', 'Friday please', 'text rather than call']));
        expect(stored.file.held.some((item) => item.reason.includes('customer may have asked to stop'))).toBe(
          false,
        );
      }
      // The owner's approved plan: a sure opt-out is honoured at once, with no card.
      if (kind === 'all_contact') {
        expect(stored).toBeNull();
        const cards = await withBusiness(t.db, seeded.first, listOpenExceptions);
        expect(cards.filter((row) => row.conversationId === source.conversationId)).toEqual([]);
      }
      await work(client);
      expect(
        await t.admin(
          'select id,scope,channel,recorded_from_turn_id from consents where party_identifier_id in (select id from party_identifiers where party_id=$1)',
          [source.partyId],
        ),
      ).toEqual(rows);
    },
  );

  it.each([
    ...(['low', 'configured', 'invalid', 'missing', 'failure', 'timeout'] as const).map((mode) => ({
      mode,
      channel: 'whatsapp' as const,
      kind: 'all_contact' as const,
    })),
    ...(['low', 'configured'] as const).flatMap((mode) => [
      { mode, channel: 'sms' as const, kind: 'all_contact' as const },
      { mode, channel: 'email' as const, kind: 'all_contact' as const },
      { mode, channel: 'whatsapp' as const, kind: 'call_only' as const },
      { mode, channel: 'whatsapp' as const, kind: 'calls_allowed' as const },
    ]),
  ])(
    'cards a $mode reading on $channel for $kind only when the reading failed',
    async ({ mode, channel, kind }) => {
      const phone = nextPhone();
      const body = 'Please check my contact preferences.';
      const emailId = randomUUID();
      providers.email.inbox.set(emailId, {
        id: emailId,
        from: `${emailId}@example.invalid`,
        to: [seeded.first.businessEmail],
        subject: 'Contact preferences',
        text: body,
        html: null,
        headers: {},
        messageId: `<${emailId}@example.invalid>`,
        attachments: [],
      });
      const source =
        channel === 'email'
          ? await receiveEmail(t.db, seeded.first, { emailId }, { email: providers.email, now })
          : channel === 'sms'
            ? await receiveMessage(
                t.db,
                seeded.first,
                {
                  channel,
                  from: phone,
                  to: seeded.first.businessPhone,
                  body,
                  providerMessageId: randomUUID(),
                },
                { now },
              )
            : await write(phone, body);
      if (source.outcome !== 'recorded') throw new Error(source.outcome);
      const uncertain = mode === 'low' || mode === 'configured';
      const client = new FakeModelClient({
        specialist: () =>
          scopingReading({
            facts: [{ key: 'job_type', value: 'leaking kitchen tap' }],
            answeredSubjects: ['job'],
            assessment: {
              ...boundedScope,
              decision: 'ask_one_question',
              unknowns: [{ key: 'tap-type', detail: 'mixer or separate taps', affects: ['duration'] }],
            },
          }),
        composer: () => composerWrites('Is it a mixer tap or two separate taps?'),
        router: () => {
          if (mode === 'timeout') throw new Error('model request timed out');
          if (mode === 'failure') return { error: 'provider unavailable' };
          return routerReading({
            communication:
              mode === 'missing'
                ? undefined
                : {
                    kind,
                    confidence: mode === 'low' ? 0.89 : mode === 'configured' ? 0.94 : Number.NaN,
                  },
          });
        },
      });
      if (mode === 'configured') {
        at = new Date(at.getTime() + 10_000);
        await workDeskQueue(t.db, seeded.first, {
          providers,
          bridge,
          now,
          desk: { client, communicationThreshold: 0.95 },
        });
      } else await work(client);
      // The owner's approved plan: an unsure wish not to be rung is honoured as read; nothing else
      // unsure changes consent.
      expect(
        await t.admin(
          'select scope from consents where party_identifier_id in (select id from party_identifiers where party_id=$1)',
          [source.partyId],
        ),
      ).toEqual(uncertain && kind === 'call_only' ? [{ scope: 'call' }] : []);
      const stored = (await withBusiness(t.db, seeded.first, (scope) =>
        openCaseFileOf(scope, source.partyId),
      ))!;
      if (uncertain) {
        expect(stored?.file.turns.find((turn) => turn.id === source.turnId)?.handledBy).toBeTruthy();
      } else expect(stored).toBeNull();
      const cards = (await withBusiness(t.db, seeded.first, listOpenExceptions)).filter(
        (row) => row.conversationId === source.conversationId,
      );
      const sent =
        channel === 'email'
          ? providers.email.sent.filter((message) => message.to.includes(`${emailId}@example.invalid`))
          : providers.messaging.sent.filter((message) => message.to === phone);
      if (!uncertain) {
        expect(cards).toEqual([
          expect.objectContaining({
            reason: 'communication_unresolved_hold',
            context: expect.objectContaining({
              recovery: expect.objectContaining({
                turnId: source.turnId,
                communicationReview: expect.objectContaining({
                  requiresConfirmation: true,
                  sourceTurnIds: [source.turnId],
                }),
              }),
            }),
          }),
        ]);
        expect(sent).toEqual([]);
        return;
      }
      expect(cards).toEqual([]);
      expect(sent).toHaveLength(1);
      expect(JSON.stringify(sent[0])).toContain(
        kind === 'all_contact'
          ? 'Just to check, did you mean to stop all messages'
          : 'Is it a mixer tap or two separate taps?',
      );
    },
  );

  it('fences an obsolete all-contact result when newer input lands during the model call', async () => {
    const phone = nextPhone();
    const source = await write(phone, 'Please review this message.');
    let arrived = false;
    const client = new FakeModelClient({
      router: async () => {
        if (!arrived) {
          arrived = true;
          await write(phone, 'Correction: keep messaging about the repair.');
          return routerReading({ communication: { kind: 'all_contact', confidence: 1 } });
        }
        return routerReading();
      },
    });
    at = new Date(at.getTime() + 10_000);
    await workDeskQueue(t.db, seeded.first, { providers, bridge, now, desk: { client } });
    expect(await t.admin('select id from consents where recorded_from_turn_id=$1', [source.turnId])).toEqual(
      [],
    );
    await work(client);
    const stored = (await withBusiness(t.db, seeded.first, (scope) =>
      openCaseFileOf(scope, source.partyId),
    ))!;
    expect(stored.file.held.some((item) => item.optOutReview?.sourceTurnIds.includes(source.turnId))).toBe(
      false,
    );
  });
});

describe('communication transport sources round 1', () => {
  it('reads the entire email subject and body without a deterministic withdrawal', async () => {
    const id = randomUUID();
    providers.email.inbox.set(id, {
      id,
      from: `review-${id}@example.invalid`,
      to: [seeded.first.businessEmail],
      subject: 'Re: Quote update',
      text: 'I have received no messages about my quote',
      html: null,
      headers: {},
      messageId: `<${id}@example.invalid>`,
      attachments: [],
    });
    const source = await receiveEmail(t.db, seeded.first, { emailId: id }, { email: providers.email, now });
    expect(source.outcome).toBe('recorded');
    if (source.outcome !== 'recorded') throw new Error(source.outcome);
    expect(source.optOut).toBeNull();
    const client = new FakeModelClient({
      router: () => routerReading({ communication: { kind: 'delivery_status', confidence: 0.99 } }),
    });
    await work(client);
    expect(
      client.calls.find((call) => call.role === 'router' && call.user.includes('Re: Quote update'))?.user,
    ).toContain('Re: Quote update');
    expect(
      client.calls.find((call) => call.role === 'router' && call.user.includes('Re: Quote update'))?.user,
    ).toContain('I have received no messages about my quote');
    expect(await t.admin('select id from consents where recorded_from_turn_id=$1', [source.turnId])).toEqual(
      [],
    );
  });
  it('records model-read SMS withdrawal on its actual ingress channel', async () => {
    const phone = nextPhone();
    const input = {
      channel: 'sms' as const,
      from: phone,
      to: seeded.first.businessPhone,
      body: 'Please stop contacting me',
      providerMessageId: randomUUID(),
    };
    const source = await receiveMessage(t.db, seeded.first, input, { now });
    if (source.outcome !== 'recorded') throw new Error(source.outcome);
    expect(source.optOut).toBeNull();
    const client = new FakeModelClient({
      router: () => routerReading({ communication: { kind: 'all_contact', confidence: 0.99 } }),
    });
    await work(client);
    expect(
      await t.admin('select scope,channel from consents where recorded_from_turn_id=$1', [source.turnId]),
    ).toEqual([{ scope: 'all', channel: 'sms' }]);
    expect((await receiveMessage(t.db, seeded.first, input, { now })).outcome).toBe('duplicate');
    expect(
      await t.admin('select scope,channel from consents where recorded_from_turn_id=$1', [source.turnId]),
    ).toEqual([{ scope: 'all', channel: 'sms' }]);
  });
});

it('answers a later call asked in an emergency without booking, and not again on replay', async () => {
  const phone = '+447700900299';
  const replayAt = new Date('2028-10-03T10:00:00Z');
  await withBusiness(t.db, seeded.first, (scope) =>
    writeSetting(scope, { key: 'call.first_enabled', value: true, by: actor }),
  );
  const production = callFirst(t.db, seeded.first, bridge, () => replayAt);
  const asked = 'Water is pouring through the ceiling. Can you ring me tomorrow afternoon?';
  const door = new StubDoor({
    now: () => replayAt,
    models: { router: callRepliesRead({ [asked]: { answer: 'at_time', time: 'tomorrow afternoon' } }) },
    ringUs: async () => seeded.first.businessPhone,
    leadFlagCard: async () => {},
    callOffer: {
      ...production,
      acts: {
        ringNow: async () => {
          throw new Error('asked for later, so never rung now');
        },
      },
    },
  });
  const { file, turn } = openConversation({
    personId: door.personOf(phone),
    text: asked,
    at: replayAt.toISOString(),
  });
  const before = structuredClone(file);
  const first = await door.desk.handleTurn(file, turn);
  expect(first.delivered, JSON.stringify(first)).toBe(true);
  const sentKeys = () =>
    door.gate.asked
      .filter((message) => message.body === CALL_IN_CHAT_LINE)
      .map((message) => message.idempotencyKey);
  expect(sentKeys()).toHaveLength(1);
  await door.desk.handleTurn(
    before,
    before.turns.find((item) => item.id === turn.id)!,
  );
  // The replay asks under the same key, so the gate sends it once.
  expect(new Set(sentKeys()).size).toBe(1);
  expect(file.held.some((item) => item.exception === 'callback')).toBe(false);
});
