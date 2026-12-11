/**
 * Calls through the business number, over two seeded businesses and in-memory providers.
 * Each open bridge is finished before the next one starts: a handyman has one.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { BEN_MISSED_YOU_TEMPLATE, agentActor, systemActor, type BridgeStatus } from '@handy-os/contracts';
import {
  appendEvent,
  schema,
  withBusiness,
  writeSetting,
  type Database,
  type Transaction,
} from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { liftOptOut, recordOptOut, type Principal } from '@handy-os/identity';
import {
  beginInboundCall,
  HANDYMAN_BUSY,
  onAssigneeAnswered,
  onAssigneeStatus,
  onBridgeAccepted,
  noteBridgeRecording,
  onBridgeNotice,
  onBridgeWhisper,
  onCustomerAnswered,
  onCustomerDialEnded,
  onInboundDialEnded,
  onOfficeAnswered,
  placeAssignedCall,
  type BridgeDeps,
  type PlaceCallResult,
} from './call-bridge';
import { DEFAULT_CUSTOMER_MISSED_TEXT, DEFAULT_RECORDING_NOTICE } from './call-settings';
import { setConversationControl } from './conversations';
import { receiveMessage, recordCallRecording, readCallRecording } from './inbound';
import { tagSpam } from './spam-tags';
import { escalateCallRecording, storeCallRecording, type RecordingCopyStore } from './recording-copy';
import { createFakeProviders, type FakeProviders } from './providers/fakes';
import {
  createFakeTranscriber,
  createFakeVoiceProvider,
  type FakeTranscriber,
  type FakeVoiceProvider,
} from './providers/voice-fakes';
import { stagingPhoneAllowed } from './providers/staging';
import type * as CallTwiml from './call-twiml';
import { openMaskedSession } from './masked-sessions';
import { readHandymanThread } from './handyman-thread';
import { caseFileOfJob, turnAsRead } from '@handy-os/desk';
import { saidBeforeRinging } from './notice-check';

// Nothing is said before a phone rings in any call this file makes, but a notice a test set (./notice-check.ts).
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
/** The recording notice a test sets when it wants one said. */
const TEST_NOTICE = 'This call is recorded so it can be kept on the job.';
let checkedDials = 0;
afterEach(() => {
  for (const twiml of dials.splice(0)) {
    expect([null, TEST_NOTICE], twiml).toContain(saidBeforeRinging(twiml));
    checkedDials++;
  }
});
afterAll(() => expect(checkedDials).toBeGreaterThan(0));

const TEST = systemActor('test');
const BASE = 'https://api.handy.example.invalid';
const HOUR = 60 * 60 * 1000;

let t: TestDatabase;
let seeded: SeededBusinesses;
let providers: FakeProviders;
let voice: FakeVoiceProvider;
let transcriber: FakeTranscriber;
let now = new Date('2026-10-06T02:30:00Z');

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  for (const business of [seeded.first, seeded.second])
    await setSetting(business, 'comms.approved_templates', {
      missed_call_utility_v2: { approved: true, id: `HX${'a'.repeat(32)}` },
      [BEN_MISSED_YOU_TEMPLATE]: { approved: true, id: `HX${'b'.repeat(32)}` },
      handyman_missed_call_v1: { approved: true, id: `HX${'c'.repeat(32)}` },
    });
  for (const business of [seeded.first, seeded.second]) {
    await withBusiness(t.db, business, (scope) =>
      openMaskedSession(
        scope,
        {
          jobId: business.jobId,
          customerPartyId: business.parties.customer,
          contractorPartyId: business.parties.contractor,
          number: '+447700900941',
          by: TEST,
        },
        now,
      ),
    );
  }
  providers = createFakeProviders();
  voice = createFakeVoiceProvider();
  transcriber = createFakeTranscriber('[Handyman]: On my way.');
});
afterAll(() => t.close());

const principal = (business: SeededBusiness, partyId: string, roles: Principal['roles']): Principal => ({
  businessId: business.businessId,
  partyId,
  roles,
});

const deps = (over: Partial<BridgeDeps> = {}): BridgeDeps => ({
  publicBaseUrl: BASE,
  now: () => now,
  providers,
  voice,
  transcriber,
  ...over,
});

const handyman = () => principal(seeded.first, seeded.first.parties.contractor, ['contractor']);
const texts = (phone: string) => providers.messaging.sent.filter((message) => message.to === phone);
const said = (twiml: string) =>
  [...twiml.matchAll(/<Say[^>]*>([^<]*)<\/Say>/g)].map((match) => match[1] ?? '').join(' ');

async function parentSid(id: string): Promise<string> {
  const [bridge] = await t.admin<{ parent_call_sid: string }>(
    `select parent_call_sid from bridge_calls where id = $1`,
    [id],
  );
  return bridge!.parent_call_sid;
}

async function row(id: string) {
  const [bridge] = await t.admin<{
    status: BridgeStatus;
    error: string | null;
    recording: string | null;
    call_id: string | null;
    customer_party_id: string | null;
  }>(`select status, error, recording, call_id, customer_party_id from bridge_calls where id = $1`, [id]);
  return bridge!;
}

/** The provider leg's call row: its status, and whether it has ended. */
async function callOf(bridgeId: string) {
  const [call] = await t.admin<{ status: string; ended: boolean }>(
    `select c.status, c.ended_at is not null as ended from calls c
       join bridge_calls b on b.business_id = c.business_id and b.call_id = c.id where b.id = $1`,
    [bridgeId],
  );
  return call;
}

function placed(result: PlaceCallResult): Extract<PlaceCallResult, { ok: true }> {
  if (!result.ok) throw new Error(`the call was refused: ${result.reason}`);
  return result;
}

async function miss(bridgeId: string, business: SeededBusiness = seeded.first) {
  await onAssigneeStatus(
    t.db,
    business,
    bridgeId,
    { callStatus: 'no-answer', callSid: null, durationSeconds: null },
    deps(),
  );
}

/** What a customer whose call did not reach her handyman is sent (the seeded handyman is "Test"). */
const HANDYMAN_MISSED_TEXT =
  "Sorry, Test couldn't take your call just now. They've been told you rang and will ring you back.";

/** The notices queued to tell a handyman his customer rang (`handyman.notify`, `customer_rang`). */
async function rangNotices(bridgeId: string): Promise<Record<string, string>[]> {
  const jobs = await t.admin<{ payload: Record<string, string> }>(
    `select payload from queue.jobs where dedupe_key = $1`,
    [`handyman.customer_rang:${bridgeId}`],
  );
  return jobs.map((job) => job.payload);
}

/** The kinds of push alert queued for a bridge (`call.alert`), in order. */
async function alertsFor(bridgeId: string): Promise<string[]> {
  const jobs = await t.admin<{ payload: { kind: string } }>(
    `select payload from queue.jobs where type = 'call.alert' and payload->>'bridgeId' = $1 order by created_at`,
    [bridgeId],
  );
  return jobs.map((job) => job.payload.kind);
}

async function setSetting(business: SeededBusiness, key: string, value: unknown) {
  await withBusiness(t.db, business, (scope) => writeSetting(scope, { key, value, by: TEST }));
}

function contactOrderedDatabase(): Database {
  return new Proxy(t.db, {
    get(db, key) {
      if (key !== 'transaction') {
        const value: unknown = Reflect.get(db, key);
        return typeof value === 'function' ? value.bind(db) : value;
      }
      return (work: (tx: Transaction) => Promise<unknown>) =>
        db.transaction(async (tx) => {
          const locked = new Set<unknown>();
          const wrap = (query: object, table?: unknown, locking = false): object =>
            new Proxy(query, {
              get(target, method) {
                const value: unknown = Reflect.get(target, method);
                if (typeof value !== 'function') return value;
                if (method === 'then') {
                  if (locking) {
                    if (
                      table === schema.bridgeCalls &&
                      ![schema.jobs, schema.parties, schema.conversations].every((contact) =>
                        locked.has(contact),
                      )
                    )
                      throw new Error('bridge lock would wait behind competing contact foreign-key locks');
                    locked.add(table);
                  }
                  return value.bind(target);
                }
                return (...args: unknown[]) => {
                  const next: unknown = Reflect.apply(value, target, args);
                  return next && typeof next === 'object'
                    ? wrap(next, method === 'from' ? args[0] : table, locking || method === 'for')
                    : next;
                };
              },
            });
          return work(
            new Proxy(tx, {
              get(target, method) {
                const value: unknown = Reflect.get(target, method);
                if (typeof value !== 'function') return value;
                return method === 'select'
                  ? (...args: unknown[]) => wrap(Reflect.apply(value, target, args))
                  : value.bind(target);
              },
            }),
          );
        });
    },
  });
}

describe('a handyman calling the customer', () => {
  it('rings him from the job masked number at any hour, and a person answering reaches the customer', async () => {
    now = new Date('2026-10-06T02:30:00Z');
    transcriber.text = '[Handyman]: On my way.';
    const before = voice.placed.length;
    const call = placed(await placeAssignedCall(t.db, handyman(), { jobId: seeded.first.jobId }, deps()));
    expect(call.status).toBe('ringing_assignee');
    expect(voice.placed[before]).toMatchObject({
      to: seeded.first.contractorPhone,
      from: '+447700900941',
      machineDetection: true,
    });
    expect(voice.placed[before]?.answerUrl).toContain(`/bridge/${call.bridgeId}/answer`);

    const twiml = await onAssigneeAnswered(
      t.db,
      seeded.first,
      call.bridgeId,
      { answeredBy: 'human', callSid: await parentSid(call.bridgeId) },
      deps(),
    );
    expect(twiml).toContain(`callerId="+447700900941"`);
    expect(
      await onAssigneeAnswered(
        t.db,
        seeded.first,
        call.bridgeId,
        { answeredBy: 'human', callSid: await parentSid(call.bridgeId) },
        deps(),
      ),
    ).toContain('callerId="+447700900941"');
    expect(twiml).toContain(seeded.first.customerPhone);
    expect(twiml).toContain('record="record-from-answer-dual"');
    // Recorded, and nothing is said to him or to her: no notice, no whisper, no page to fetch on answer.
    expect(said(twiml)).toBe('');
    expect(twiml).toMatch(/<Number statusCallback=/);

    await onCustomerAnswered(
      t.db,
      seeded.first,
      call.bridgeId,
      { callStatus: 'in-progress', callSid: 'CAcustomer0001', durationSeconds: null },
      deps(),
    );
    expect(
      await onCustomerDialEnded(
        t.db,
        seeded.first,
        call.bridgeId,
        { dialStatus: 'completed', dialCallSid: 'CAcustomer0001', durationSeconds: 40 },
        deps(),
      ),
    ).toContain('<Hangup/>');

    const done = await row(call.bridgeId);
    expect(done).toMatchObject({ status: 'completed', recording: 'untranscribed' });
    const [turn] = await t.admin<{ body: string; channel: string; direction: string }>(
      `select body, channel, direction from turns where delivery_id = $1`,
      [`bridge:${call.bridgeId}`],
    );
    expect(turn).toEqual({ body: '', channel: 'call', direction: 'inbound' });
    const [attached] = await t.admin<{ payload: { turnId: string; documentId?: string } }>(
      `select payload from events where type = 'call.transcript_attached' and subject_id = $1`,
      [done.call_id],
    );
    expect(attached?.payload.documentId).toBeUndefined();
    expect(transcriber.calls).toHaveLength(0);
  });

  it('refuses to dial a customer the allowlist does not hold', async () => {
    const dialAllowed = stagingPhoneAllowed({ phones: [seeded.first.contractorPhone], emails: [] });
    const call = placed(
      await placeAssignedCall(t.db, handyman(), { jobId: seeded.first.jobId }, deps({ dialAllowed })),
    );
    const twiml = await onAssigneeAnswered(
      t.db,
      seeded.first,
      call.bridgeId,
      { answeredBy: 'human', callSid: await parentSid(call.bridgeId) },
      deps({ dialAllowed }),
    );
    expect(twiml).not.toContain('<Dial');
    expect(twiml).not.toContain(seeded.first.customerPhone);
    expect(await row(call.bridgeId)).toMatchObject({ status: 'refused', error: 'not_allowed' });
  });

  it('rebuilds the dial when the answer is delivered again, and does not apply a later do-not-contact', async () => {
    const call = placed(await placeAssignedCall(t.db, handyman(), { jobId: seeded.first.jobId }, deps()));
    await onAssigneeAnswered(
      t.db,
      seeded.first,
      call.bridgeId,
      { answeredBy: 'human', callSid: null },
      deps(),
    );
    const consentId = (
      await withBusiness(t.db, seeded.first, (scope) =>
        recordOptOut(scope, {
          identifierId: seeded.first.customerPhoneIdentifierId,
          partyId: seeded.first.parties.customer,
          scope: 'all',
          by: TEST,
        }),
      )
    ).consentId;
    try {
      const twiml = await onAssigneeAnswered(
        t.db,
        seeded.first,
        call.bridgeId,
        { answeredBy: 'human', callSid: null },
        deps(),
      );
      expect(twiml).toContain(seeded.first.customerPhone);
      expect((await row(call.bridgeId)).status).toBe('connecting');
    } finally {
      await withBusiness(t.db, seeded.first, (scope) => liftOptOut(scope, { consentId, by: TEST }));
    }
    await onCustomerDialEnded(
      t.db,
      seeded.first,
      call.bridgeId,
      { dialStatus: 'completed', dialCallSid: null, durationSeconds: 5 },
      deps(),
    );
  });

  it('texts the customer once when they do not answer, and a machine never rings them', async () => {
    const quiet = placed(await placeAssignedCall(t.db, handyman(), { jobId: seeded.first.jobId }, deps()));
    const before = texts(seeded.first.customerPhone).length;
    const noAnswer = await onCustomerDialEnded(
      t.db,
      seeded.first,
      quiet.bridgeId,
      { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null },
      deps(),
    );
    // The customer is not being dialled until a person answers, so this end is a hangup.
    expect(noAnswer).toContain('<Hangup/>');
    await miss(quiet.bridgeId);
    expect((await row(quiet.bridgeId)).status).toBe('assignee_missed');
    expect(texts(seeded.first.customerPhone)).toHaveLength(before);

    const missed = placed(await placeAssignedCall(t.db, handyman(), { jobId: seeded.first.jobId }, deps()));
    await onAssigneeAnswered(
      t.db,
      seeded.first,
      missed.bridgeId,
      { answeredBy: 'human', callSid: null },
      deps(),
    );
    const spoken = await onCustomerDialEnded(
      t.db,
      seeded.first,
      missed.bridgeId,
      { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: 0 },
      deps(),
    );
    expect(spoken).toContain('No answer.');
    expect(texts(seeded.first.customerPhone)).toHaveLength(before + 1);
    expect(texts(seeded.first.customerPhone).at(-1)?.body).toBe(DEFAULT_CUSTOMER_MISSED_TEXT);
    expect(await callOf(missed.bridgeId)).toEqual({ status: 'no_answer', ended: true });
    const again = await onCustomerDialEnded(
      t.db,
      seeded.first,
      missed.bridgeId,
      { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: 0 },
      deps(),
    );
    expect(again).toContain('No answer.');
    expect(texts(seeded.first.customerPhone)).toHaveLength(before + 1);
    expect((await row(missed.bridgeId)).status).toBe('customer_missed');

    const machine = placed(await placeAssignedCall(t.db, handyman(), { jobId: seeded.first.jobId }, deps()));
    const answered = await onAssigneeAnswered(
      t.db,
      seeded.first,
      machine.bridgeId,
      { answeredBy: 'machine_start', callSid: null },
      deps(),
    );
    expect(answered).toContain('<Hangup/>');
    expect(answered).not.toContain(seeded.first.customerPhone);
    expect(await row(machine.bridgeId)).toMatchObject({ status: 'assignee_missed', error: 'machine' });
    expect(texts(seeded.first.customerPhone)).toHaveLength(before + 1);
    const unread = await onAssigneeAnswered(
      t.db,
      seeded.first,
      placed(await placeAssignedCall(t.db, handyman(), { jobId: seeded.first.jobId }, deps())).bridgeId,
      { answeredBy: null, callSid: null },
      deps(),
    );
    expect(unread).toContain('<Hangup/>');

    const gone = placed(await placeAssignedCall(t.db, handyman(), { jobId: seeded.first.jobId }, deps()));
    await onAssigneeAnswered(
      t.db,
      seeded.first,
      gone.bridgeId,
      { answeredBy: 'human', callSid: null },
      deps(),
    );
    const hungUp = await onCustomerDialEnded(
      t.db,
      seeded.first,
      gone.bridgeId,
      { dialStatus: 'no-answer', callStatus: 'completed', dialCallSid: null, durationSeconds: 0 },
      deps(),
    );
    expect(hungUp).toContain('<Hangup/>');
    await onAssigneeStatus(
      t.db,
      seeded.first,
      gone.bridgeId,
      { callStatus: 'completed', callSid: null, durationSeconds: 4 },
      deps(),
    );
    expect(await row(gone.bridgeId)).toMatchObject({ status: 'customer_missed', error: 'assignee_hung_up' });

    const first = placed(await placeAssignedCall(t.db, handyman(), { jobId: seeded.first.jobId }, deps()));
    await onAssigneeAnswered(
      t.db,
      seeded.first,
      first.bridgeId,
      { answeredBy: 'human', callSid: null },
      deps(),
    );
    await onAssigneeStatus(
      t.db,
      seeded.first,
      first.bridgeId,
      { callStatus: 'completed', callSid: null, durationSeconds: 4 },
      deps(),
    );
    await onCustomerDialEnded(
      t.db,
      seeded.first,
      first.bridgeId,
      { dialStatus: 'no-answer', callStatus: 'completed', dialCallSid: null, durationSeconds: 0 },
      deps(),
    );
    expect(await row(first.bridgeId)).toMatchObject({ status: 'customer_missed', error: 'assignee_hung_up' });
    expect(texts(seeded.first.customerPhone)).toHaveLength(before + 1);
  });

  it('keeps a refused text as a code on the bridge, and sends nothing', async () => {
    const call = placed(await placeAssignedCall(t.db, handyman(), { jobId: seeded.first.jobId }, deps()));
    await onAssigneeAnswered(
      t.db,
      seeded.first,
      call.bridgeId,
      { answeredBy: 'human', callSid: null },
      deps(),
    );
    await withBusiness(t.db, seeded.first, (scope) =>
      setConversationControl(scope, {
        conversationId: seeded.first.conversationId,
        control: 'human',
        by: TEST,
      }),
    );
    const before = texts(seeded.first.customerPhone).length;
    try {
      await onCustomerDialEnded(
        t.db,
        seeded.first,
        call.bridgeId,
        { dialStatus: 'busy', dialCallSid: null, durationSeconds: null },
        deps(),
      );
      expect(await row(call.bridgeId)).toMatchObject({
        status: 'customer_missed',
        error: 'person_in_control',
      });
      expect(texts(seeded.first.customerPhone)).toHaveLength(before);
    } finally {
      await withBusiness(t.db, seeded.first, (scope) =>
        setConversationControl(scope, {
          conversationId: seeded.first.conversationId,
          control: 'desk',
          by: TEST,
        }),
      );
    }
  });

  it('fails the bridge when the provider will not dial, and the same run dials once', async () => {
    const before = voice.placed.length;
    voice.failNext();
    const failed = await placeAssignedCall(t.db, handyman(), { jobId: seeded.first.jobId }, deps());
    expect(failed.ok).toBe(false);
    if (failed.ok) return;
    expect(failed.reason).toBe('dial_failed');
    expect(voice.placed).toHaveLength(before);
    const [broken] = await t.admin<{ status: string; error: string }>(
      `select status, error from bridge_calls where business_id = $1 and error = 'dial_failed' order by created_at desc limit 1`,
      [seeded.first.businessId],
    );
    expect(broken).toEqual({ status: 'failed', error: 'dial_failed' });
    const [card] = await t.admin<{ n: number }>(
      `select count(*)::int as n from exceptions e
       join bridge_calls b on b.business_id = e.business_id and b.call_id = (e.context->>'callId')::uuid
       where b.business_id = $1 and b.error = 'dial_failed' and e.kind = 'call_to_reconcile' and e.resolved_at is null`,
      [seeded.first.businessId],
    );
    expect(card?.n).toBe(1);

    const runId = `run-${randomUUID()}`;
    const first = placed(
      await placeAssignedCall(t.db, handyman(), { jobId: seeded.first.jobId, runId }, deps()),
    );
    const second = placed(
      await placeAssignedCall(t.db, handyman(), { jobId: seeded.first.jobId, runId }, deps()),
    );
    expect(second).toMatchObject({ duplicate: true, bridgeId: first.bridgeId });
    expect(voice.placed).toHaveLength(before + 1);

    // The call then connects and lasts: the customer has been spoken to, so the failed dial's card is
    // closed. Not at the pick-up: only once the call has ended having lasted (`call.min_talk_seconds`).
    await onAssigneeAnswered(
      t.db,
      seeded.first,
      first.bridgeId,
      { answeredBy: 'human', callSid: null },
      deps(),
    );
    await onCustomerAnswered(
      t.db,
      seeded.first,
      first.bridgeId,
      { callStatus: 'answered', callSid: 'CAafterfailed', durationSeconds: null },
      deps(),
    );
    const cardNow = () =>
      t.admin<{ resolution: string | null; resolved_by: string | null }>(
        `select e.resolution, e.resolved_by from exceptions e
       join bridge_calls b on b.business_id = e.business_id and b.call_id = (e.context->>'callId')::uuid
       where b.business_id = $1 and b.error = 'dial_failed' and e.kind = 'call_to_reconcile'`,
        [seeded.first.businessId],
      );
    expect(await cardNow()).toEqual([{ resolution: null, resolved_by: null }]);
    now = new Date(now.getTime() + 25_000);
    await onCustomerDialEnded(
      t.db,
      seeded.first,
      first.bridgeId,
      { dialStatus: 'completed', dialCallSid: 'CAafterfailed', durationSeconds: 25 },
      deps(),
    );
    expect(await cardNow()).toEqual([{ resolution: 'cleared', resolved_by: 'system:call_bridge' }]);
  });

  it('holds one open bridge, and a lost one is closed so the next call can start', async () => {
    const open = placed(await placeAssignedCall(t.db, handyman(), { jobId: seeded.first.jobId }, deps()));
    const busy = await placeAssignedCall(t.db, handyman(), { jobId: seeded.first.jobId }, deps());
    expect(busy).toEqual({ ok: false, reason: 'assignee_busy' });
    await miss(open.bridgeId);

    const connected = placed(
      await placeAssignedCall(t.db, handyman(), { jobId: seeded.first.jobId }, deps()),
    );
    await onAssigneeAnswered(
      t.db,
      seeded.first,
      connected.bridgeId,
      { answeredBy: 'human', callSid: null },
      deps(),
    );
    await onCustomerAnswered(
      t.db,
      seeded.first,
      connected.bridgeId,
      { callStatus: 'answered', callSid: 'CAheld', durationSeconds: null },
      deps(),
    );
    now = new Date(now.getTime() + 5 * HOUR);
    const next = placed(await placeAssignedCall(t.db, handyman(), { jobId: seeded.first.jobId }, deps()));
    expect(await row(connected.bridgeId)).toMatchObject({ status: 'failed', error: 'stale' });
    await miss(next.bridgeId);
  });

  it('refuses a customer, a do-not-contact, and a job with nobody assigned, and the desk still rings the assignee', async () => {
    const before = voice.placed.length;
    const customer = await placeAssignedCall(
      t.db,
      principal(seeded.first, seeded.first.parties.customer, ['customer']),
      { jobId: seeded.first.jobId },
      deps(),
    );
    expect(customer).toEqual({ ok: false, reason: 'forbidden' });

    const consentId = (
      await withBusiness(t.db, seeded.first, (scope) =>
        recordOptOut(scope, {
          identifierId: seeded.first.customerPhoneIdentifierId,
          partyId: seeded.first.parties.customer,
          scope: 'all',
          by: TEST,
        }),
      )
    ).consentId;
    try {
      const barred = await placeAssignedCall(t.db, handyman(), { jobId: seeded.first.jobId }, deps());
      expect(barred).toEqual({ ok: false, reason: 'do_not_contact' });
    } finally {
      await withBusiness(t.db, seeded.first, (scope) => liftOptOut(scope, { consentId, by: TEST }));
    }

    const jobId = await withBusiness(t.db, seeded.first, async (scope) => {
      const objectiveId = randomUUID();
      await scope.tx.insert(schema.objectives).values({
        id: objectiveId,
        businessId: scope.businessId,
        title: 'Unassigned shelves',
        requestedByPartyId: seeded.first.parties.customer,
      });
      await appendEvent(scope, {
        type: 'objective.created',
        actor: TEST,
        subjectId: objectiveId,
        payload: {},
        idempotencyKey: `test:objective:${objectiveId}`,
      });
      const id = randomUUID();
      await scope.tx.insert(schema.jobs).values({
        id,
        businessId: scope.businessId,
        objectiveId,
        customerPartyId: seeded.first.parties.customer,
        stage: 'scoping',
      });
      await appendEvent(scope, {
        type: 'job.created',
        actor: TEST,
        subjectId: id,
        payload: { objectiveId, stage: 'scoping' },
        idempotencyKey: `test:job:${id}`,
        jobId: id,
      });
      return id;
    });
    const unassigned = await placeAssignedCall(t.db, handyman(), { jobId }, deps());
    expect(unassigned).toEqual({ ok: false, reason: 'unassigned' });
    expect(voice.placed).toHaveLength(before);

    const desk = placed(
      await placeAssignedCall(
        t.db,
        principal(seeded.first, seeded.first.parties.operator, ['operator']),
        { jobId: seeded.first.jobId },
        deps(),
      ),
    );
    expect(voice.placed.at(-1)?.to).toBe(seeded.first.contractorPhone);
    await miss(desk.bridgeId);
  });

  it('reads the notice when it is spoken, and keeps a call unrecorded when the switch is off', async () => {
    await setSetting(seeded.first, 'call.recording_notice', TEST_NOTICE);
    try {
      const call = placed(await placeAssignedCall(t.db, handyman(), { jobId: seeded.first.jobId }, deps()));
      const twiml = await onAssigneeAnswered(
        t.db,
        seeded.first,
        call.bridgeId,
        { answeredBy: 'human', callSid: null },
        deps(),
      );
      // A notice the business set is said to him before the dial and fetched for her as she answers.
      expect(said(twiml)).toBe(TEST_NOTICE);
      expect(twiml).toContain(`/bridge/${call.bridgeId}/notice"`);
      await setSetting(seeded.first, 'call.recording_notice', 'A different notice.');
      await setSetting(seeded.first, 'call.recording', false);
      const notice = await onBridgeNotice(t.db, seeded.first, call.bridgeId);
      expect(notice).toContain('A different notice.');
      await onCustomerDialEnded(
        t.db,
        seeded.first,
        call.bridgeId,
        { dialStatus: 'completed', dialCallSid: null, durationSeconds: 3 },
        deps(),
      );
    } finally {
      await setSetting(seeded.first, 'call.recording', true);
      await setSetting(seeded.first, 'call.recording_notice', DEFAULT_RECORDING_NOTICE);
    }

    await setSetting(seeded.first, 'call.recording', false);
    try {
      const call = placed(await placeAssignedCall(t.db, handyman(), { jobId: seeded.first.jobId }, deps()));
      const twiml = await onAssigneeAnswered(
        t.db,
        seeded.first,
        call.bridgeId,
        { answeredBy: 'human', callSid: null },
        deps(),
      );
      expect(twiml).not.toContain('record=');
      expect(await onBridgeNotice(t.db, seeded.first, call.bridgeId)).toBe(
        '<?xml version="1.0" encoding="UTF-8"?><Response/>',
      );
      await onCustomerDialEnded(
        t.db,
        seeded.first,
        call.bridgeId,
        { dialStatus: 'completed', dialCallSid: null, durationSeconds: 2 },
        deps(),
      );
      expect((await row(call.bridgeId)).recording).toBeNull();
    } finally {
      await setSetting(seeded.first, 'call.recording', true);
    }
  });

  it('fills an empty turn once the recording can be read', async () => {
    transcriber.text = null;
    const call = placed(await placeAssignedCall(t.db, handyman(), { jobId: seeded.first.jobId }, deps()));
    const sid = await parentSid(call.bridgeId);
    await onAssigneeAnswered(
      t.db,
      seeded.first,
      call.bridgeId,
      { answeredBy: 'human', callSid: sid },
      deps(),
    );
    const attached = await recordCallRecording(t.db, seeded.first, {
      providerCallId: sid,
      recordingId: 'RElate0001',
    });
    if (attached.outcome !== 'recording_attached') throw new Error('recording not attached');
    const objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
    const store: RecordingCopyStore = {
      durability: 'stored',
      put: async (key, bytes, contentType) => {
        objects.set(key, { bytes, contentType });
      },
      get: async (key) => objects.get(key) ?? null,
    };
    const copyDeps = {
      store,
      provider: { read: async () => ({ bytes: new Uint8Array([1, 2]), contentType: 'audio/wav' }) },
      bridge: deps({
        transcriber: {
          transcribe: async ({ recordingDocumentId }) => {
            const audio = await readCallRecording(t.db, seeded.first, recordingDocumentId!, store);
            expect(audio?.bytes).toEqual(new Uint8Array([1, 2]));
            return '[Handyman]: The tap is done.';
          },
        },
      }),
    };
    await expect(storeCallRecording(t.db, seeded.first, attached.documentId, copyDeps)).rejects.toThrow(
      'has not completed',
    );
    await onCustomerDialEnded(
      t.db,
      seeded.first,
      call.bridgeId,
      { dialStatus: 'completed', dialCallSid: 'CAlatecust', durationSeconds: 8 },
      deps(),
    );
    expect(await row(call.bridgeId)).toMatchObject({ status: 'completed', recording: 'untranscribed' });
    // Intent: a recording with no words raises no card; one goes up when its retries run out (the
    // approved call-card plan, 5 Dec 2026).
    const reviews = async () =>
      (
        await t.admin<{ n: number }>(
          `select count(*)::int as n from exceptions e
           join bridge_calls b on b.business_id = e.business_id and b.call_id = (e.context->>'callId')::uuid
           where b.id = $1 and e.kind = 'call_to_reconcile' and e.resolved_at is null`,
          [call.bridgeId],
        )
      )[0]!.n;
    expect(await reviews()).toBe(0);
    const [empty] = await t.admin<{ body: string }>(`select body from turns where delivery_id = $1`, [
      `bridge:${call.bridgeId}`,
    ]);
    expect(empty?.body).toBe('');
    const transcribe = vi.spyOn(copyDeps.bridge.transcriber!, 'transcribe');
    transcribe.mockRejectedValueOnce(new Error('Deepgram unavailable'));
    await expect(storeCallRecording(t.db, seeded.first, attached.documentId, copyDeps)).rejects.toThrow(
      'Deepgram unavailable',
    );
    expect(await reviews()).toBe(0);
    await escalateCallRecording(t.db, seeded.first, attached.documentId);
    expect(await reviews()).toBe(1);
    await storeCallRecording(t.db, seeded.first, attached.documentId, copyDeps);
    await storeCallRecording(t.db, seeded.first, attached.documentId, copyDeps);
    const [filled] = await t.admin<{ body: string }>(`select body from turns where delivery_id = $1`, [
      `bridge:${call.bridgeId}`,
    ]);
    expect(filled?.body).toBe('[Handyman]: The tap is done.');
    expect((await row(call.bridgeId)).recording).toBe('transcribed');
    // What was said is on his job thread in the app, marked as a call, beside the texts.
    const [turn] = await t.admin<{ id: string }>(`select id from turns where delivery_id = $1`, [
      `bridge:${call.bridgeId}`,
    ]);
    const thread = await withBusiness(t.db, seeded.first, (scope) =>
      readHandymanThread(scope, {
        jobId: seeded.first.jobId,
        partyId: seeded.first.parties.contractor,
        desk: false,
        now: new Date(),
      }),
    );
    expect(thread!.messages.find((message) => message.id === turn!.id)).toMatchObject({
      call: true,
      body: '[Handyman]: The tap is done.',
    });
    // And on the job's conversation file, so the desk reads what was said the next time she writes.
    const file = await withBusiness(t.db, seeded.first, (scope) => caseFileOfJob(scope, seeded.first.jobId));
    const onFile = file!.file.turns.find((entry) => entry.id === turn!.id);
    expect(onFile && turnAsRead(file!.file, onFile)).toMatchObject({
      channel: 'call',
      kind: 'call_transcript',
      body: '[Handyman]: The tap is done.',
    });
    // The words are kept on the call's turn, where retention and erasure reach them. No document
    // row stands for a transcript file that nothing ever wrote.
    const unwritten = (
      await t.admin<{ storage_key: string }>(
        `select storage_key from documents where kind = 'voice_note_transcript'`,
      )
    ).filter((document) => !objects.has(document.storage_key));
    expect(unwritten).toEqual([]);
    // Intent (HAO-269 change 6): storing the words asks for their summary, once for each call.
    expect(
      await t.admin(`select type from queue.jobs where payload->>'turnId' = $1 and type = 'call.summarise'`, [
        turn!.id,
      ]),
    ).toHaveLength(1);
    const [closed] = await t.admin<{ open: number; reconciled: number }>(
      `select count(*) filter (where e.resolved_at is null)::int as open,
              count(*) filter (where e.resolution = 'reconciled')::int as reconciled
       from exceptions e
       join bridge_calls b on b.business_id = e.business_id and b.call_id = (e.context->>'callId')::uuid
       where b.id = $1 and e.kind = 'call_to_reconcile'`,
      [call.bridgeId],
    );
    expect(closed).toEqual({ open: 0, reconciled: 1 });
    transcriber.text = '[Handyman]: On my way.';
  });

  it('leaves a stored recording with no words untranscribed, with no card', async () => {
    transcriber.text = null;
    const call = placed(await placeAssignedCall(t.db, handyman(), { jobId: seeded.first.jobId }, deps()));
    const sid = await parentSid(call.bridgeId);
    await onAssigneeAnswered(
      t.db,
      seeded.first,
      call.bridgeId,
      { answeredBy: 'human', callSid: sid },
      deps(),
    );
    await onCustomerDialEnded(
      t.db,
      seeded.first,
      call.bridgeId,
      { dialStatus: 'completed', dialCallSid: 'CAsilentcust', durationSeconds: 8 },
      deps(),
    );
    const attached = await recordCallRecording(t.db, seeded.first, {
      providerCallId: sid,
      recordingId: 'REsilent0001',
    });
    if (attached.outcome !== 'recording_attached') throw new Error('recording not attached');
    const objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
    const store: RecordingCopyStore = {
      durability: 'stored',
      put: async (key, bytes, contentType) => {
        objects.set(key, { bytes, contentType });
      },
      get: async (key) => objects.get(key) ?? null,
    };
    const transcribe = vi.fn(async () => '  ');
    const copyDeps = {
      store,
      provider: { read: async () => ({ bytes: new Uint8Array([3]), contentType: 'audio/wav' }) },
      bridge: deps({ transcriber: { transcribe } }),
    };
    await storeCallRecording(t.db, seeded.first, attached.documentId, copyDeps);
    await storeCallRecording(t.db, seeded.first, attached.documentId, copyDeps);
    expect(transcribe).toHaveBeenCalledTimes(2);
    expect((await row(call.bridgeId)).recording).toBe('untranscribed');
    expect(await t.admin('select durability from documents where id = $1', [attached.documentId])).toEqual([
      { durability: 'stored' },
    ]);
    const [review] = await t.admin<{ n: number }>(
      `select count(*)::int as n from exceptions e
       join bridge_calls b on b.business_id = e.business_id and b.call_id = (e.context->>'callId')::uuid
       where b.id = $1 and e.kind = 'call_to_reconcile' and e.resolved_at is null`,
      [call.bridgeId],
    );
    expect(review?.n).toBe(0);
    transcriber.text = '[Handyman]: On my way.';
  });
  it('handles answer and status callbacks before the provider returns the parent leg', async () => {
    const db = contactOrderedDatabase();
    const runId = `early-callback:${randomUUID()}`;
    const place = voice.placeCall.bind(voice);
    let parent: string | null = null;
    const early = vi.spyOn(voice, 'placeCall').mockImplementationOnce(async (request) => {
      const result = await place(request);
      parent = result.sid;
      const [bridge] = await t.admin<{ id: string }>('select id from bridge_calls where run_id = $1', [
        runId,
      ]);
      if (!bridge) throw new Error('expected pending bridge');
      expect(
        await onAssigneeAnswered(
          db,
          seeded.first,
          bridge.id,
          {
            answeredBy: 'human',
            callSid: result.sid,
          },
          deps(),
        ),
      ).toContain(seeded.first.customerPhone);
      await onAssigneeStatus(
        db,
        seeded.first,
        bridge.id,
        {
          callStatus: 'completed',
          callSid: result.sid,
          durationSeconds: null,
        },
        deps(),
      );
      return result;
    });
    try {
      const call = placed(
        await placeAssignedCall(db, handyman(), { jobId: seeded.first.jobId, runId }, deps()),
      );
      expect((await row(call.bridgeId)).status).toBe('customer_missed');
      expect(await parentSid(call.bridgeId)).toBe(parent);
      expect(await callOf(call.bridgeId)).toEqual(expect.objectContaining({ ended: true }));
    } finally {
      early.mockRestore();
    }
  });

  it.each(['connected', 'missed', 'dial failure'] as const)(
    'completes the %s lifecycle with contact locks before bridge writes',
    async (ending) => {
      const db = contactOrderedDatabase();
      if (ending === 'dial failure') voice.failNext();
      const result = await placeAssignedCall(db, handyman(), { jobId: seeded.first.jobId }, deps());
      if (ending === 'dial failure') {
        expect(result).toEqual({ ok: false, reason: 'dial_failed' });
        return;
      }
      const call = placed(result);
      await onAssigneeAnswered(
        db,
        seeded.first,
        call.bridgeId,
        { answeredBy: 'human', callSid: null },
        deps(),
      );
      if (ending === 'connected')
        await onCustomerAnswered(
          db,
          seeded.first,
          call.bridgeId,
          {
            callStatus: 'answered',
            callSid: null,
            durationSeconds: null,
          },
          deps(),
        );
      await onCustomerDialEnded(
        db,
        seeded.first,
        call.bridgeId,
        {
          dialStatus: ending === 'connected' ? 'completed' : 'no-answer',
          dialCallSid: null,
          durationSeconds: ending === 'connected' ? 20 : null,
        },
        deps(),
      );
      expect((await row(call.bridgeId)).status).toBe(
        ending === 'connected' ? 'completed' : 'customer_missed',
      );
      expect(await callOf(call.bridgeId)).toEqual(expect.objectContaining({ ended: true }));
    },
  );
});

describe('an inbound call to the business number', () => {
  const business = () => seeded.second;
  const sid = () => `CA${randomUUID().replaceAll('-', '')}`;

  it('refuses the missed-call reply after withdrawal during line lookup', async () => {
    const callSid = sid();
    await beginInboundCall(
      t.db,
      business(),
      { callSid, from: business().customerPhone, to: business().businessPhone },
      deps(),
    );
    const [bridge] = await t.admin<{ id: string }>('select id from bridge_calls where parent_call_sid=$1', [
      callSid,
    ]);
    const fake = createFakeProviders(randomUUID());
    fake.messaging.lineType = async () => {
      await receiveMessage(
        t.db,
        business(),
        {
          channel: 'sms',
          from: business().customerPhone,
          to: business().businessPhone,
          body: 'Please do not contact me again.',
          providerMessageId: randomUUID(),
        },
        { now: () => now },
      );
      return 'mobile';
    };
    await onInboundDialEnded(
      t.db,
      business(),
      bridge!.id,
      'assignee',
      { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null },
      deps({ providers: fake }),
    );
    expect(fake.messaging.sent).toHaveLength(0);
    const refusals = await t.admin<{ payload: { reason: string } }>(
      "select payload from events where type='send.refused' and idempotency_key=$1",
      [`send.refused:call.missed_text:${bridge!.id}`],
    );
    expect(refusals).toEqual([{ payload: expect.objectContaining({ reason: 'superseded' }) }]);
  });

  it('rings the assignee, then texts once, and a replay does not text again', async () => {
    const callSid = sid();
    const first = await beginInboundCall(
      t.db,
      business(),
      { callSid, from: business().customerPhone, to: business().businessPhone },
      deps(),
    );
    expect(first).toContain(business().contractorPhone);
    expect(first).toContain(`callerId="${business().businessPhone}"`);
    expect(said(first)).not.toContain('+');
    const [bridge] = await t.admin<{ id: string; status: string }>(
      `select id, status from bridge_calls where parent_call_sid = $1`,
      [callSid],
    );
    expect(bridge?.status).toBe('ringing_assignee');
    const replay = await beginInboundCall(
      t.db,
      business(),
      { callSid, from: business().customerPhone, to: business().businessPhone },
      deps(),
    );
    expect(replay).toBe(first);

    const before = texts(business().customerPhone).length;
    const missed = await onInboundDialEnded(
      t.db,
      business(),
      bridge!.id,
      'assignee',
      { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null },
      deps(),
    );
    expect(missed).toContain('been told you rang and will ring you back');
    expect(texts(business().customerPhone)).toHaveLength(before + 1);
    const again = await onInboundDialEnded(
      t.db,
      business(),
      bridge!.id,
      'assignee',
      { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null },
      deps(),
    );
    expect(again).toContain('been told you rang and will ring you back');
    expect(texts(business().customerPhone)).toHaveLength(before + 1);
    // They wrote on WhatsApp within the day, so it goes as free text, not the template. It was her
    // handyman's call: the words say he has been told, and promise no call from the office.
    expect(texts(business().customerPhone).at(-1)).toMatchObject({
      channel: 'whatsapp',
      body: HANDYMAN_MISSED_TEXT,
    });
    // He is told she rang, once, on his notice path.
    expect(await rangNotices(bridge!.id)).toEqual([
      {
        jobId: business().jobId,
        contractorPartyId: business().parties.contractor,
        kind: 'customer_rang',
        subjectId: bridge!.id,
      },
    ]);
    const last = texts(business().customerPhone).at(-1);
    expect(last?.channel === 'whatsapp' ? last.template : undefined).toBeUndefined();
    expect((await row(bridge!.id)).status).toBe('missed');
    expect(await callOf(bridge!.id)).toEqual({ status: 'no_answer', ended: true });
  });

  it('screens the assignee: his voicemail is a miss, the office is not rung after him, and it is told', async () => {
    const office = '+441632960011';
    await setSetting(business(), 'call.business_fallback_e164', office);
    try {
      const callSid = sid();
      await beginInboundCall(
        t.db,
        business(),
        { callSid, from: business().customerPhone, to: business().businessPhone },
        deps(),
      );
      const [open] = await t.admin<{ id: string }>(`select id from bridge_calls where parent_call_sid = $1`, [
        callSid,
      ]);
      const screen = await onBridgeWhisper(t.db, business(), open!.id, deps());
      expect(screen).toContain('<Gather');
      expect(said(screen)).toContain('press 1 to accept');
      expect(said(screen)).not.toContain('+');
      expect(await onBridgeAccepted(t.db, business(), open!.id, '', deps())).toContain('<Hangup/>');
      expect((await row(open!.id)).status).toBe('ringing_assignee');
      expect(await alertsFor(open!.id)).toEqual([]);

      // His voicemail answered and heard the screen out: the provider calls the dial completed.
      const before = texts(business().customerPhone).length;
      const next = await onInboundDialEnded(
        t.db,
        business(),
        open!.id,
        'assignee',
        { dialStatus: 'completed', dialCallSid: null, durationSeconds: 20 },
        deps(),
      );
      // The call does not go on to the office (the founder, 23 Nov 2026): she is told and texted.
      expect(next).not.toContain('<Dial');
      expect(next).not.toContain(office);
      expect(next).toContain('been told you rang and will ring you back');
      expect(texts(business().customerPhone)).toHaveLength(before + 1);
      const [moved] = await t.admin<{ status: string; contractor_party_id: string | null }>(
        `select status, contractor_party_id from bridge_calls where id = $1`,
        [open!.id],
      );
      expect(moved).toEqual({ status: 'missed', contractor_party_id: business().parties.contractor });
      // The office knows by a push alert, once, however often the provider repeats itself.
      await onInboundDialEnded(
        t.db,
        business(),
        open!.id,
        'assignee',
        { dialStatus: 'completed', dialCallSid: null, durationSeconds: 20 },
        deps(),
      );
      expect(await alertsFor(open!.id)).toEqual(['handyman_missed']);
      // It is his customer's call, not a card on Ben's desk.
      expect(
        await t.admin(`select 1 from exceptions where business_id = $1 and public_key = $2`, [
          business().businessId,
          `call_back_now:${open!.id}`,
        ]),
      ).toEqual([]);

      // He is not held busy by the call he missed.
      const callBack = placed(
        await placeAssignedCall(
          t.db,
          principal(business(), business().parties.contractor, ['contractor']),
          { jobId: business().jobId },
          deps(),
        ),
      );
      await miss(callBack.bridgeId, business());
    } finally {
      await setSetting(business(), 'call.business_fallback_e164', '');
    }
  });

  it("does not ring Ben's handset after the assignee misses, whichever handset is set", async () => {
    const ben = '+441632960012';
    await setSetting(business(), 'call.ben_e164', ben);
    try {
      const callSid = sid();
      await beginInboundCall(
        t.db,
        business(),
        { callSid, from: business().customerPhone, to: business().businessPhone },
        deps(),
      );
      const [open] = await t.admin<{ id: string }>(`select id from bridge_calls where parent_call_sid = $1`, [
        callSid,
      ]);
      const next = await onInboundDialEnded(
        t.db,
        business(),
        open!.id,
        'assignee',
        { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null },
        deps(),
      );
      expect(next).not.toContain(ben);
      expect(next).not.toContain('<Dial');
      expect(await row(open!.id)).toMatchObject({ status: 'missed' });
      expect(await alertsFor(open!.id)).toEqual(['handyman_missed']);
      // A late result for an office leg that was never rung changes nothing.
      const stale = await onInboundDialEnded(
        t.db,
        business(),
        open!.id,
        'business',
        { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null },
        deps(),
      );
      expect(stale).not.toContain('<Dial');
      expect(await row(open!.id)).toMatchObject({ status: 'missed' });
    } finally {
      await setSetting(business(), 'call.ben_e164', '');
    }
  });

  it('ends as a miss and texts once when the caller hangs up while the assignee rings', async () => {
    const office = '+441632960012';
    await setSetting(business(), 'call.business_fallback_e164', office);
    try {
      const callSid = sid();
      await beginInboundCall(
        t.db,
        business(),
        { callSid, from: business().customerPhone, to: business().businessPhone },
        deps(),
      );
      const [open] = await t.admin<{ id: string }>(`select id from bridge_calls where parent_call_sid = $1`, [
        callSid,
      ]);
      const before = texts(business().customerPhone).length;
      const gone = await onInboundDialEnded(
        t.db,
        business(),
        open!.id,
        'assignee',
        { dialStatus: 'canceled', callStatus: 'completed', dialCallSid: null, durationSeconds: null },
        deps(),
      );
      expect(gone).not.toContain(office);
      expect(gone).not.toContain('<Dial');
      expect((await row(open!.id)).status).toBe('missed');
      expect(texts(business().customerPhone)).toHaveLength(before + 1);
      expect(await callOf(open!.id)).toEqual({ status: 'no_answer', ended: true });
    } finally {
      await setSetting(business(), 'call.business_fallback_e164', '');
    }
  });

  it('connects the assignee on a press of 1 and awaits the recording after completion', async () => {
    const callSid = sid();
    await beginInboundCall(
      t.db,
      business(),
      { callSid, from: business().customerPhone, to: business().businessPhone },
      deps(),
    );
    const [open] = await t.admin<{ id: string }>(`select id from bridge_calls where parent_call_sid = $1`, [
      callSid,
    ]);
    const accepted = await onBridgeAccepted(t.db, business(), open!.id, '1', deps());
    expect(said(accepted)).toBe(DEFAULT_RECORDING_NOTICE);
    expect((await row(open!.id)).status).toBe('connected');

    now = new Date(now.getTime() + 2 * HOUR);
    const busy = await placeAssignedCall(
      t.db,
      principal(business(), business().parties.contractor, ['contractor']),
      { jobId: business().jobId },
      deps(),
    );
    expect(busy).toEqual({ ok: false, reason: 'assignee_busy' });

    const done = await onInboundDialEnded(
      t.db,
      business(),
      open!.id,
      'assignee',
      { dialStatus: 'completed', dialCallSid: null, durationSeconds: 7200 },
      deps(),
    );
    expect(done).toContain('<Hangup/>');
    expect((await row(open!.id)).status).toBe('completed');
    const [event] = await t.admin<{ payload: { documentId?: string } }>(
      `select payload from events where type = 'bridge.transcribed' and subject_id = $1`,
      [open!.id],
    );
    expect(event?.payload.documentId).toBeUndefined();
  });

  /** The call's turn as the handyman's chat and the desk's file for the job each read it. */
  const whatWasSaid = async (bridgeId: string) => {
    const [bridge] = await t.admin<{ turn_id: string }>('select turn_id from bridge_calls where id = $1', [
      bridgeId,
    ]);
    return withBusiness(t.db, business(), async (scope) => {
      const thread = await readHandymanThread(scope, {
        jobId: business().jobId,
        partyId: business().parties.contractor,
        desk: false,
        now,
      });
      const file = await caseFileOfJob(scope, business().jobId);
      const onFile = file?.file.turns.find((turn) => turn.id === bridge!.turn_id);
      return {
        chat: thread?.messages.find((message) => message.id === bridge!.turn_id) ?? null,
        notes: onFile ? turnAsRead(file!.file, onFile) : null,
      };
    });
  };

  it('a customer ringing the business number reaches her handyman, and what they agree is in his chat and the desk notes', async () => {
    const before = now;
    now = new Date('2026-10-07T09:00:00Z'); // a Wednesday, 10:00 in the UK: open
    onTestFinished(() => {
      now = before;
    });
    const callSid = sid();
    const twiml = await beginInboundCall(
      t.db,
      business(),
      { callSid, from: business().customerPhone, to: business().businessPhone },
      deps(),
    );
    // His phone rings first, from the business line: she never sees his number, nor he hers.
    expect(twiml).toContain(business().contractorPhone);
    expect(twiml).not.toContain(business().customerPhone);
    const [open] = await t.admin<{ id: string }>(`select id from bridge_calls where parent_call_sid = $1`, [
      callSid,
    ]);
    expect((await row(open!.id)).status).toBe('ringing_assignee');
    await onBridgeAccepted(t.db, business(), open!.id, '1', deps());
    await onInboundDialEnded(
      t.db,
      business(),
      open!.id,
      'assignee',
      { dialStatus: 'completed', dialCallSid: null, durationSeconds: 95 },
      deps(),
    );
    await recordCallRecording(t.db, business(), {
      providerCallId: callSid,
      recordingId: `RE${randomUUID().replaceAll('-', '')}`,
    });
    const heard = createFakeTranscriber(
      '[Customer]: Can you come Thursday?\n[Handyman]: Yes, Thursday morning, I will bring the sealant.',
    );
    await noteBridgeRecording(t.db, business(), callSid, deps({ transcriber: heard }));
    expect(heard.calls.at(-1)?.speakers).toEqual(['Customer', 'Handyman']);
    const { chat, notes } = await whatWasSaid(open!.id);
    expect(chat).toMatchObject({ call: true, body: expect.stringContaining('Thursday morning') });
    expect(notes).toMatchObject({ channel: 'call', body: expect.stringContaining('Thursday morning') });
    // His own call: no office marker and nothing to tell him.
    expect(chat).not.toHaveProperty('office');
    const pings = await t.admin('select 1 from queue.jobs where dedupe_key = $1', [
      `handyman.office_took_call:${open!.id}`,
    ]);
    expect(pings).toEqual([]);
  });

  it('when her handyman is on another call, hers rings nobody: she is told and texted, he is told she rang, the office is alerted, and Ben has no card', async () => {
    const before = now;
    now = new Date('2026-10-07T09:00:00Z'); // a Wednesday, 10:00 in the UK: open
    onTestFinished(() => {
      now = before;
    });
    const ben = '+441632960012';
    await setSetting(business(), 'call.ben_e164', ben);
    try {
      // He is already on a bridged call, so hers does not ring him. It does not go to the office
      // either (the founder, 24 Nov 2026): it is his miss, like a ring he did not take.
      const his = placed(
        await placeAssignedCall(
          t.db,
          principal(business(), business().parties.contractor, ['contractor']),
          { jobId: business().jobId },
          deps(),
        ),
      );
      const sentBefore = texts(business().customerPhone).length;
      const callSid = sid();
      const inbound = { callSid, from: business().customerPhone, to: business().businessPhone };
      const told = await beginInboundCall(t.db, business(), inbound, deps());
      expect(told).not.toContain('<Dial');
      expect(told).not.toContain(ben);
      expect(told).not.toContain(business().contractorPhone);
      expect(said(told).replaceAll('&apos;', "'")).toBe(
        "Sorry, Test is on another call just now. They've been told you rang and will ring you back. Please leave a short message about the job after the tone.",
      );
      const [open] = await t.admin<{ id: string; conversation_id: string }>(
        `select id, conversation_id from bridge_calls where parent_call_sid = $1`,
        [callSid],
      );
      const [missed] = await t.admin<Record<string, unknown>>(
        `select status, error, contractor_party_id, assignee_tried, business_tried from bridge_calls where id = $1`,
        [open!.id],
      );
      expect(missed).toEqual({
        status: 'missed',
        error: HANDYMAN_BUSY,
        contractor_party_id: business().parties.contractor,
        assignee_tried: true,
        business_tried: true,
      });
      expect(await callOf(open!.id)).toEqual({ status: 'no_answer', ended: true });
      // The missed-call text, once: he has been told, and nobody else is promised.
      expect(texts(business().customerPhone)).toHaveLength(sentBefore + 1);
      expect(texts(business().customerPhone).at(-1)?.body).toBe(HANDYMAN_MISSED_TEXT);
      // He is told she rang, and the office by the same alert as any call he misses.
      expect(await rangNotices(open!.id)).toEqual([
        {
          jobId: business().jobId,
          contractorPartyId: business().parties.contractor,
          kind: 'customer_rang',
          subjectId: open!.id,
        },
      ]);
      expect(await alertsFor(open!.id)).toEqual(['handyman_missed']);
      // No card for Ben: neither the call back nor a call task.
      expect(
        await t.admin(
          // (A lost call of an earlier test, closed as stale when this one began, is not this call's.)
          `select reason from exceptions where business_id = $1 and conversation_id = $2 and raised_at >= $3 and reason <> 'call_to_reconcile'`,
          [business().businessId, open!.conversation_id, now],
        ),
      ).toEqual([]);
      // The provider asking again is told the same, and nothing more is sent or queued.
      expect(await beginInboundCall(t.db, business(), inbound, deps())).toBe(told);
      expect(texts(business().customerPhone)).toHaveLength(sentBefore + 1);
      expect(await alertsFor(open!.id)).toEqual(['handyman_missed']);
      // The call he was on is untouched.
      expect((await row(his.bridgeId)).status).toBe('ringing_assignee');
      await miss(his.bridgeId, business());
    } finally {
      await setSetting(business(), 'call.ben_e164', '');
    }
  });

  it('when the office takes her call, it is named as Ben, and the handyman still sees what was said', async () => {
    const before = now;
    now = new Date('2026-10-07T09:00:00Z'); // a Wednesday, 10:00 in the UK: open
    onTestFinished(() => {
      now = before;
    });
    const ben = '+441632960012';
    await setSetting(business(), 'call.ben_e164', ben);
    try {
      // His own phone cannot be dialled here, so her call is the office's from the start.
      const officeOnly = deps({
        dialAllowed: stagingPhoneAllowed({ phones: [ben, business().customerPhone], emails: [] }),
      });
      const callSid = sid();
      const ringing = await beginInboundCall(
        t.db,
        business(),
        { callSid, from: business().customerPhone, to: business().businessPhone },
        officeOnly,
      );
      expect(ringing).toContain(ben);
      expect(ringing).toContain('leg=business');
      const [open] = await t.admin<{ id: string }>(`select id from bridge_calls where parent_call_sid = $1`, [
        callSid,
      ]);
      expect(await alertsFor(open!.id)).toEqual(['office_ringing']);
      await onOfficeAnswered(t.db, business(), open!.id, deps());
      await onInboundDialEnded(
        t.db,
        business(),
        open!.id,
        'business',
        { dialStatus: 'completed', dialCallSid: null, durationSeconds: 60 },
        deps(),
      );
      await recordCallRecording(t.db, business(), {
        providerCallId: callSid,
        recordingId: `RE${randomUUID().replaceAll('-', '')}`,
      });
      const heard = createFakeTranscriber(
        '[Customer]: Is he still coming Thursday?\n[Ben]: Yes, I will ask him to text you.',
      );
      await noteBridgeRecording(t.db, business(), callSid, deps({ transcriber: heard }));
      expect(heard.calls.at(-1)?.speakers).toEqual(['Customer', 'Ben']);
      const { chat, notes } = await whatWasSaid(open!.id);
      expect(chat).toMatchObject({ call: true, body: expect.stringContaining('ask him to text you') });
      expect(notes).toMatchObject({ channel: 'call', body: expect.stringContaining('ask him to text you') });
      // He is told the office took it, a few minutes on so the words are there when he opens it.
      expect(chat).toMatchObject({ office: true });
      const [queued] = await t.admin<{ payload: Record<string, string>; run_at: Date }>(
        'select payload, run_at from queue.jobs where business_id = $1 and dedupe_key = $2',
        [business().businessId, `handyman.office_took_call:${open!.id}`],
      );
      expect(queued?.payload).toEqual({
        jobId: business().jobId,
        contractorPartyId: business().parties.contractor,
        kind: 'office_took_call',
        subjectId: open!.id,
      });
      expect(new Date(queued!.run_at).getTime()).toBeGreaterThan(now.getTime());
      const thread = await withBusiness(t.db, business(), (scope) =>
        readHandymanThread(scope, {
          jobId: business().jobId,
          partyId: business().parties.contractor,
          desk: false,
          now,
        }),
      );
      expect(thread!.events.map((event) => event.label)).toContain('Office took a call');
    } finally {
      await setSetting(business(), 'call.ben_e164', '');
    }
  });

  it('a call before there is a job still reaches Ben, on its conversation, when its recording is given up on', async () => {
    const office = '+441632960011';
    await setSetting(business(), 'call.business_fallback_e164', office);
    transcriber.text = null;
    const before = now;
    now = new Date('2026-10-07T09:00:00Z'); // a Wednesday, 10:00 in the UK: open
    try {
      const callSid = sid();
      const ringing = await beginInboundCall(
        t.db,
        business(),
        { callSid, from: '+447700900871', to: business().businessPhone },
        deps(),
      );
      expect(ringing).toContain(office);
      const [open] = await t.admin<{ id: string; job_id: string | null; conversation_id: string }>(
        `select id, job_id, conversation_id from bridge_calls where parent_call_sid = $1`,
        [callSid],
      );
      expect(open?.job_id).toBeNull();
      await onOfficeAnswered(t.db, business(), open!.id, deps());
      await onInboundDialEnded(
        t.db,
        business(),
        open!.id,
        'business',
        { dialStatus: 'completed', dialCallSid: null, durationSeconds: 30 },
        deps(),
      );
      expect((await row(open!.id)).recording).toBe('untranscribed');
      const cards = () =>
        t.admin<{ job_id: string | null }>(
          `select job_id from exceptions
           where business_id = $1 and conversation_id = $2 and kind = 'call_to_reconcile' and resolved_at is null`,
          [business().businessId, open!.conversation_id],
        );
      expect(await cards()).toEqual([]);
      const attached = await recordCallRecording(t.db, business(), {
        providerCallId: callSid,
        recordingId: 'REnojob00001',
      });
      if (attached.outcome !== 'recording_attached') throw new Error(attached.outcome);
      await escalateCallRecording(t.db, business(), attached.documentId);
      expect(await cards()).toEqual([{ job_id: null }]);
    } finally {
      now = before;
      transcriber.text = '[Handyman]: On my way.';
      await setSetting(business(), 'call.business_fallback_e164', '');
    }
  });

  it('never rings the number the customer called, nor the office after the assignee', async () => {
    await setSetting(business(), 'call.business_fallback_e164', business().businessPhone);
    try {
      const skipped = await beginInboundCall(
        t.db,
        business(),
        { callSid: sid(), from: business().customerPhone, to: business().businessPhone },
        deps(),
      );
      expect(skipped).toContain(business().contractorPhone);
      const [open] = await t.admin<{ id: string }>(
        `select id from bridge_calls where business_id = $1 and status = 'ringing_assignee'`,
        [business().businessId],
      );
      const before = texts(business().customerPhone).length;
      const missed = await onInboundDialEnded(
        t.db,
        business(),
        open!.id,
        'assignee',
        { dialStatus: 'busy', dialCallSid: null, durationSeconds: null },
        deps(),
      );
      expect(missed).not.toContain(business().businessPhone);
      expect(missed).toContain('been told you rang and will ring you back');
      expect(texts(business().customerPhone)).toHaveLength(before + 1);
    } finally {
      await setSetting(business(), 'call.business_fallback_e164', '');
    }

    // With an office handset set, a miss by the assignee still ends the call: nobody else is rung.
    const office = '+441632960010';
    await setSetting(business(), 'call.business_fallback_e164', office);
    try {
      const callSid = sid();
      await beginInboundCall(
        t.db,
        business(),
        { callSid, from: business().customerPhone, to: business().businessPhone },
        deps(),
      );
      const [open] = await t.admin<{ id: string }>(`select id from bridge_calls where parent_call_sid = $1`, [
        callSid,
      ]);
      const before = texts(business().customerPhone).length;
      const missed = await onInboundDialEnded(
        t.db,
        business(),
        open!.id,
        'assignee',
        { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null },
        deps(),
      );
      expect(missed).not.toContain(office);
      expect(missed).not.toContain('<Dial');
      expect(missed).toContain('been told you rang and will ring you back');
      expect(texts(business().customerPhone)).toHaveLength(before + 1);
    } finally {
      await setSetting(business(), 'call.business_fallback_e164', '');
    }
  });

  it('refuses a removed assignee recipient on inbound retries and stale callbacks', async () => {
    const office = '+441632960012';
    await setSetting(business(), 'call.business_fallback_e164', office);
    try {
      const allowed = deps({
        dialAllowed: stagingPhoneAllowed({ phones: [business().contractorPhone, office], emails: [] }),
      });
      const inbound = { callSid: sid(), from: business().customerPhone, to: business().businessPhone };
      const first = await beginInboundCall(t.db, business(), inbound, allowed);
      expect(first).toContain(business().contractorPhone);
      const [open] = await t.admin<{ id: string }>(`select id from bridge_calls where parent_call_sid = $1`, [
        inbound.callSid,
      ]);
      const ended = { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null };
      const restricted = deps({ dialAllowed: stagingPhoneAllowed({ phones: [office], emails: [] }) });
      const retry = await beginInboundCall(t.db, business(), inbound, restricted);
      expect(retry).toContain('<Hangup/>');
      expect(retry).not.toContain('<Dial');
      const stale = await onInboundDialEnded(t.db, business(), open!.id, 'business', ended, restricted);
      expect(stale).toContain('<Hangup/>');
      expect(stale).not.toContain('<Dial');
      expect((await row(open!.id)).status).toBe('ringing_assignee');
      await onInboundDialEnded(t.db, business(), open!.id, 'assignee', ended, restricted);
    } finally {
      await setSetting(business(), 'call.business_fallback_e164', '');
    }
  });

  it('refuses a removed office recipient on inbound retries and stale callbacks', async () => {
    const office = '+441632960012';
    await setSetting(business(), 'call.business_fallback_e164', office);
    try {
      const inbound = { callSid: sid(), from: '+447700900873', to: business().businessPhone };
      const first = await beginInboundCall(t.db, business(), inbound, deps());
      expect(first).toContain(office);
      const [open] = await t.admin<{ id: string }>(`select id from bridge_calls where parent_call_sid = $1`, [
        inbound.callSid,
      ]);
      const ended = { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null };
      const restricted = deps({
        dialAllowed: stagingPhoneAllowed({ phones: [business().contractorPhone], emails: [] }),
      });
      const retry = await beginInboundCall(t.db, business(), inbound, restricted);
      expect(retry).toContain('<Hangup/>');
      expect(retry).not.toContain('<Dial');
      const stale = await onInboundDialEnded(t.db, business(), open!.id, 'assignee', ended, restricted);
      expect(stale).toContain('<Hangup/>');
      expect(stale).not.toContain('<Dial');
      expect((await row(open!.id)).status).toBe('ringing_business');
      await onInboundDialEnded(t.db, business(), open!.id, 'business', ended, restricted);
    } finally {
      await setSetting(business(), 'call.business_fallback_e164', '');
    }
  });

  it('dials only allowlisted legs: a refused assignee is skipped to the office, a refused office to the text', async () => {
    const office = '+441632960012';
    await setSetting(business(), 'call.business_fallback_e164', office);
    try {
      const officeOnly = deps({ dialAllowed: stagingPhoneAllowed({ phones: [office], emails: [] }) });
      const skipped = sid();
      const toOffice = await beginInboundCall(
        t.db,
        business(),
        { callSid: skipped, from: business().customerPhone, to: business().businessPhone },
        officeOnly,
      );
      expect(toOffice).toContain(`<Number`);
      expect(toOffice).toContain(office);
      expect(toOffice).toContain('leg=business');
      expect(toOffice).not.toContain(business().contractorPhone);
      const [first] = await t.admin<{ id: string }>(
        `select id from bridge_calls where parent_call_sid = $1`,
        [skipped],
      );
      await onInboundDialEnded(
        t.db,
        business(),
        first!.id,
        'business',
        { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null },
        officeOnly,
      );

      const assigneeOnly = deps({
        dialAllowed: stagingPhoneAllowed({ phones: [business().contractorPhone], emails: [] }),
      });
      const callSid = sid();
      const toAssignee = await beginInboundCall(
        t.db,
        business(),
        { callSid, from: business().customerPhone, to: business().businessPhone },
        assigneeOnly,
      );
      expect(toAssignee).toContain(business().contractorPhone);
      expect(toAssignee).toContain('leg=assignee');
      const [open] = await t.admin<{ id: string }>(`select id from bridge_calls where parent_call_sid = $1`, [
        callSid,
      ]);
      const before = texts(business().customerPhone).length;
      const next = await onInboundDialEnded(
        t.db,
        business(),
        open!.id,
        'assignee',
        { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null },
        assigneeOnly,
      );
      expect(next).not.toContain('<Dial');
      expect(next).not.toContain(office);
      expect(next).toContain('been told you rang and will ring you back');
      expect(texts(business().customerPhone)).toHaveLength(before + 1);
      expect((await row(open!.id)).status).toBe('missed');
    } finally {
      await setSetting(business(), 'call.business_fallback_e164', '');
    }
  });

  // The captain, 10 Dec 2026: a tagged caller goes to voicemail, with no text and no card.
  it('sends a number tagged as spam to voicemail, with nobody rung, no text and no card', async () => {
    // Open hours, so an untagged caller would ring the office.
    const before = now;
    now = new Date('2026-10-07T09:00:00Z');
    await setSetting(business(), 'call.business_fallback_e164', '+447700900952');
    onTestFinished(async () => {
      now = before;
      await setSetting(business(), 'call.business_fallback_e164', '');
    });
    const from = '+447700900951';
    const wrote = await receiveMessage(
      t.db,
      business(),
      {
        channel: 'sms',
        from,
        to: business().businessPhone,
        body: 'Cheap leads for trades, reply today',
        providerMessageId: randomUUID(),
      },
      { now: () => now },
    );
    if (wrote.outcome !== 'recorded') throw new Error(`the message was ${wrote.outcome}`);
    await withBusiness(t.db, business(), async (scope) => {
      const [sender] = await scope.tx
        .select({ partyId: schema.partyIdentifiers.partyId })
        .from(schema.turns)
        .innerJoin(schema.partyIdentifiers, eq(schema.partyIdentifiers.id, schema.turns.partyIdentifierId))
        .where(eq(schema.turns.id, wrote.turnId));
      await tagSpam(scope, {
        partyId: sender!.partyId,
        address: from,
        turnId: wrote.turnId,
        by: agentActor('spam_tag'),
        confidence: 0.97,
        status: 'tagged',
        at: now,
      });
    });

    const callSid = sid();
    const twiml = await beginInboundCall(
      t.db,
      business(),
      { callSid, from, to: business().businessPhone },
      deps(),
    );
    expect(twiml).toContain('<Record');
    expect(twiml).not.toContain('<Dial');
    expect(said(twiml)).not.toContain('will ring you back');
    expect(texts(from)).toEqual([]);
    const [cards] = await t.admin<{ n: number }>(
      `select count(*)::int as n from exceptions e
         join calls c on c.business_id = e.business_id and c.id = (e.context->>'callId')::uuid
        where c.provider_call_id = $1`,
      [callSid],
    );
    expect(cards?.n).toBe(0);
  });

  it('texts nobody for a withheld number, hangs up a loop, and records a switched-off call', async () => {
    const before = providers.messaging.sent.length;
    const withheld = await beginInboundCall(
      t.db,
      business(),
      { callSid: sid(), from: 'anonymous', to: business().businessPhone },
      deps(),
    );
    expect(withheld).toContain('Sorry we missed you.');
    expect(withheld).not.toContain('been told you rang and will ring you back');
    expect(providers.messaging.sent).toHaveLength(before);

    const bridges = async () =>
      (
        await t.admin<{ n: number }>(`select count(*)::int as n from bridge_calls where business_id = $1`, [
          business().businessId,
        ])
      )[0]!.n;
    const count = await bridges();
    const loop = await beginInboundCall(
      t.db,
      business(),
      { callSid: sid(), from: business().businessPhone, to: business().businessPhone },
      deps(),
    );
    expect(loop).toContain('<Hangup/>');
    expect(await bridges()).toBe(count);

    await setSetting(business(), 'call.bridge_enabled', false);
    try {
      const callSid = sid();
      const off = await beginInboundCall(
        t.db,
        business(),
        { callSid, from: business().customerPhone, to: business().businessPhone },
        deps(),
      );
      expect(off).toContain('<Hangup/>');
      const [failed] = await t.admin<{ status: string; error: string }>(
        `select status, error from bridge_calls where parent_call_sid = $1`,
        [callSid],
      );
      expect(failed).toEqual({ status: 'failed', error: 'switched_off' });
      const [cards] = await t.admin<{ n: number }>(
        `select count(*)::int as n from exceptions e
         join calls c on c.business_id = e.business_id and c.id = (e.context->>'callId')::uuid
         where c.provider_call_id = $1`,
        [callSid],
      );
      expect(cards?.n).toBe(0);
    } finally {
      await setSetting(business(), 'call.bridge_enabled', true);
    }
  });

  it('prefers the accepted live job over a newer enquiry, and another business’s bridge is invisible', async () => {
    const hangup = await onInboundDialEnded(
      t.db,
      seeded.first,
      seeded.second.bridgeCallId,
      'assignee',
      { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null },
      deps(),
    );
    expect(hangup).toContain('<Hangup/>');
    expect((await row(seeded.second.bridgeCallId)).status).toBe('completed');

    await withBusiness(t.db, business(), async (scope) => {
      const objectiveId = randomUUID();
      await scope.tx.insert(schema.objectives).values({
        id: objectiveId,
        businessId: scope.businessId,
        title: 'A newer unassigned job',
        requestedByPartyId: business().parties.customer,
      });
      await appendEvent(scope, {
        type: 'objective.created',
        actor: TEST,
        subjectId: objectiveId,
        payload: {},
        idempotencyKey: `test:objective:${objectiveId}`,
      });
      const jobId = randomUUID();
      await scope.tx.insert(schema.jobs).values({
        id: jobId,
        businessId: scope.businessId,
        objectiveId,
        customerPartyId: business().parties.customer,
        stage: 'scoping',
      });
      await appendEvent(scope, {
        type: 'job.created',
        actor: TEST,
        subjectId: jobId,
        payload: { objectiveId, stage: 'scoping' },
        idempotencyKey: `test:job:${jobId}`,
        jobId,
      });
    });
    const callSid = sid();
    const twiml = await beginInboundCall(
      t.db,
      business(),
      { callSid, from: business().customerPhone, to: business().businessPhone },
      deps(),
    );
    expect(twiml).toContain(business().contractorPhone);
    const [bridge] = await t.admin<{ id: string; status: string; contractor_party_id: string | null }>(
      `select id, status, contractor_party_id from bridge_calls where parent_call_sid = $1`,
      [callSid],
    );
    expect(bridge).toMatchObject({
      status: 'ringing_assignee',
      contractor_party_id: business().parties.contractor,
    });
    await onInboundDialEnded(
      t.db,
      business(),
      bridge!.id,
      'assignee',
      { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null },
      deps(),
    );
  });
});
