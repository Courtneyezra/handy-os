/**
 * Calls through the business number, over two seeded businesses and in-memory providers.
 * Each open bridge is finished before the next one starts: a handyman has one.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { systemActor, type BridgeStatus } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type Database, type Transaction } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { liftOptOut, recordOptOut, type Principal } from '@handy-os/identity';
import { and, eq } from 'drizzle-orm';
import {
  beginInboundCall,
  onAssigneeAnswered,
  onAssigneeStatus,
  onBridgeAccepted,
  onBridgeNotice,
  onBridgeWhisper,
  onCustomerAnswered,
  onCustomerDialEnded,
  onInboundDialEnded,
  placeAssignedCall,
  type BridgeDeps,
  type PlaceCallResult,
} from './call-bridge';
import { DEFAULT_CUSTOMER_MISSED_TEXT, DEFAULT_RECORDING_NOTICE } from './call-settings';
import { setConversationControl } from './conversations';
import { receiveMessage, recordCallRecording, readCallRecording } from './inbound';
import { storeCallRecording, type RecordingCopyStore } from './recording-copy';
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
import { missingNotice } from './notice-check';

// WP2: the recording notice is present in every bridged call this file makes (./notice-check.ts).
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
    await setSetting(
      business,
      'comms.approved_templates',
      {
        missed_call_utility_v2: { approved: true, id: `HX${'a'.repeat(32)}` },
        ben_missed_you_v2: { approved: true, id: `HX${'b'.repeat(32)}` },
      },
      'value',
    );
  for (const business of [seeded.first, seeded.second]) {
    await withBusiness(t.db, business, (scope) =>
      openMaskedSession(
        scope,
        {
          jobId: business.jobId,
          customerPartyId: business.parties.customer,
          contractorPartyId: business.parties.contractor,
          pool: ['+447700900941'],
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

async function setSetting(business: SeededBusiness, key: string, value: unknown, kind: 'switch' | 'value') {
  await withBusiness(t.db, business, async (scope) => {
    const [existing] = await scope.tx
      .select({ id: schema.settings.id })
      .from(schema.settings)
      .where(and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, key)))
      .limit(1);
    const id = existing?.id ?? randomUUID();
    if (existing) {
      await scope.tx
        .update(schema.settings)
        .set({ value, kind, changedBy: TEST })
        .where(and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.id, id)));
    } else {
      await scope.tx.insert(schema.settings).values({
        id,
        businessId: scope.businessId,
        key,
        kind,
        value,
        changedBy: TEST,
      });
    }
    await appendEvent(scope, {
      type: 'setting.changed',
      actor: TEST,
      subjectId: id,
      payload: { key },
      idempotencyKey: `setting.changed:${id}:${randomUUID()}`,
    });
  });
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
    expect(said(twiml)).toContain(DEFAULT_RECORDING_NOTICE);
    expect(said(twiml)).toContain('Test Customer');
    expect(said(twiml)).not.toContain('+');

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
    await miss(first.bridgeId);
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
    await setSetting(seeded.first, 'call.recording_notice', 'Calls are kept on the job.', 'value');
    try {
      const call = placed(await placeAssignedCall(t.db, handyman(), { jobId: seeded.first.jobId }, deps()));
      const twiml = await onAssigneeAnswered(
        t.db,
        seeded.first,
        call.bridgeId,
        { answeredBy: 'human', callSid: null },
        deps(),
      );
      expect(said(twiml)).toContain('Calls are kept on the job.');
      await setSetting(seeded.first, 'call.recording_notice', 'A different notice.', 'value');
      await setSetting(seeded.first, 'call.recording', false, 'switch');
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
      await setSetting(seeded.first, 'call.recording', true, 'switch');
      await setSetting(seeded.first, 'call.recording_notice', DEFAULT_RECORDING_NOTICE, 'value');
    }

    await setSetting(seeded.first, 'call.recording', false, 'switch');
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
      await setSetting(seeded.first, 'call.recording', true, 'switch');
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
    const [review] = await t.admin<{ n: number }>(
      `select count(*)::int as n from exceptions e
       join bridge_calls b on b.business_id = e.business_id and b.call_id = (e.context->>'callId')::uuid
       where b.id = $1 and e.kind = 'call_to_reconcile' and e.resolved_at is null`,
      [call.bridgeId],
    );
    expect(review?.n).toBe(1);
    const [empty] = await t.admin<{ body: string }>(`select body from turns where delivery_id = $1`, [
      `bridge:${call.bridgeId}`,
    ]);
    expect(empty?.body).toBe('');
    const transcribe = vi.spyOn(copyDeps.bridge.transcriber!, 'transcribe');
    transcribe.mockRejectedValueOnce(new Error('Deepgram unavailable'));
    await expect(storeCallRecording(t.db, seeded.first, attached.documentId, copyDeps)).rejects.toThrow(
      'Deepgram unavailable',
    );
    await storeCallRecording(t.db, seeded.first, attached.documentId, copyDeps);
    await storeCallRecording(t.db, seeded.first, attached.documentId, copyDeps);
    const [filled] = await t.admin<{ body: string }>(`select body from turns where delivery_id = $1`, [
      `bridge:${call.bridgeId}`,
    ]);
    expect(filled?.body).toBe('[Handyman]: The tap is done.');
    expect((await row(call.bridgeId)).recording).toBe('transcribed');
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

  it('leaves a stored recording with no words untranscribed, for the desk, once', async () => {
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
    expect(review?.n).toBe(1);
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
    expect(missed).toContain('sent you a text');
    expect(texts(business().customerPhone)).toHaveLength(before + 1);
    const again = await onInboundDialEnded(
      t.db,
      business(),
      bridge!.id,
      'assignee',
      { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null },
      deps(),
    );
    expect(again).toContain('sent you a text');
    expect(texts(business().customerPhone)).toHaveLength(before + 1);
    // They wrote on WhatsApp within the day: Ben's own words, not the template (the captain, 23 Oct 2026).
    expect(texts(business().customerPhone).at(-1)).toMatchObject({
      channel: 'whatsapp',
      body: 'Sorry we missed your call, when suits for a call back? Or send us some photos or a quick video here.',
    });
    const last = texts(business().customerPhone).at(-1);
    expect(last?.channel === 'whatsapp' ? last.template : undefined).toBeUndefined();
    expect((await row(bridge!.id)).status).toBe('missed');
    expect(await callOf(bridge!.id)).toEqual({ status: 'no_answer', ended: true });
  });

  it('screens the assignee: his voicemail is a miss, and he is free once the office is rung', async () => {
    const office = '+441632960011';
    await setSetting(business(), 'call.business_fallback_e164', office, 'value');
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

      // His voicemail answered and heard the screen out: the provider calls the dial completed.
      const next = await onInboundDialEnded(
        t.db,
        business(),
        open!.id,
        'assignee',
        { dialStatus: 'completed', dialCallSid: null, durationSeconds: 20 },
        deps(),
      );
      expect(next).toContain(office);
      const [moved] = await t.admin<{ status: string; contractor_party_id: string | null }>(
        `select status, contractor_party_id from bridge_calls where id = $1`,
        [open!.id],
      );
      expect(moved).toEqual({ status: 'ringing_business', contractor_party_id: null });

      const callBack = placed(
        await placeAssignedCall(
          t.db,
          principal(business(), business().parties.contractor, ['contractor']),
          { jobId: business().jobId },
          deps(),
        ),
      );
      await miss(callBack.bridgeId, business());

      await onCustomerAnswered(
        t.db,
        business(),
        open!.id,
        { callStatus: 'in-progress', callSid: null, durationSeconds: null },
        deps(),
      );
      expect((await row(open!.id)).status).toBe('connected');
      const before = texts(business().customerPhone).length;
      const done = await onInboundDialEnded(
        t.db,
        business(),
        open!.id,
        'business',
        { dialStatus: 'completed', dialCallSid: null, durationSeconds: 40 },
        deps(),
      );
      expect(done).toContain('<Hangup/>');
      expect((await row(open!.id)).status).toBe('completed');
      expect(texts(business().customerPhone)).toHaveLength(before);
    } finally {
      await setSetting(business(), 'call.business_fallback_e164', '', 'value');
    }
  });

  it("falls back to Ben's handset after the assignee misses, with no office handset set", async () => {
    const ben = '+441632960012';
    await setSetting(business(), 'call.ben_e164', ben, 'value');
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
      expect(next).toContain(ben);
      expect(await row(open!.id)).toMatchObject({ status: 'ringing_business' });
      await onInboundDialEnded(
        t.db,
        business(),
        open!.id,
        'business',
        { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null },
        deps(),
      );
      const [held] = await t.admin<{ count: number }>(
        `select count(*)::int as count from exceptions where business_id = $1 and reason = 'call_back_now' and public_key = $2`,
        [business().businessId, `call_back_now:${open!.id}`],
      );
      expect(held?.count).toBe(1);
    } finally {
      await setSetting(business(), 'call.ben_e164', '', 'value');
    }
  });

  it('ends as a miss and texts once when the caller hangs up while the assignee rings', async () => {
    const office = '+441632960012';
    await setSetting(business(), 'call.business_fallback_e164', office, 'value');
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
      await setSetting(business(), 'call.business_fallback_e164', '', 'value');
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

  it('a call before there is a job still reaches Ben, on its conversation, when it cannot be read', async () => {
    const office = '+441632960011';
    await setSetting(business(), 'call.business_fallback_e164', office, 'value');
    transcriber.text = null;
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
      await onBridgeAccepted(t.db, business(), open!.id, '1', deps());
      await onInboundDialEnded(
        t.db,
        business(),
        open!.id,
        'business',
        { dialStatus: 'completed', dialCallSid: null, durationSeconds: 30 },
        deps(),
      );
      expect((await row(open!.id)).recording).toBe('untranscribed');
      const cards = await t.admin<{ job_id: string | null }>(
        `select job_id from exceptions
         where business_id = $1 and conversation_id = $2 and kind = 'call_to_reconcile' and resolved_at is null`,
        [business().businessId, open!.conversation_id],
      );
      expect(cards).toEqual([{ job_id: null }]);
    } finally {
      transcriber.text = '[Handyman]: On my way.';
      await setSetting(business(), 'call.business_fallback_e164', '', 'value');
    }
  });

  it('rings the office handset after the assignee, and never the number the customer called', async () => {
    await setSetting(business(), 'call.business_fallback_e164', business().businessPhone, 'value');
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
      expect(missed).toContain('sent you a text');
      expect(texts(business().customerPhone)).toHaveLength(before + 1);
    } finally {
      await setSetting(business(), 'call.business_fallback_e164', '', 'value');
    }

    const office = '+441632960010';
    await setSetting(business(), 'call.business_fallback_e164', office, 'value');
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
      expect(next).toContain(office);
      expect(next).toContain('leg=business');
      const before = texts(business().customerPhone).length;
      const missed = await onInboundDialEnded(
        t.db,
        business(),
        open!.id,
        'business',
        { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null },
        deps(),
      );
      expect(missed).toContain('sent you a text');
      expect(texts(business().customerPhone)).toHaveLength(before + 1);
    } finally {
      await setSetting(business(), 'call.business_fallback_e164', '', 'value');
    }
  });

  it.each(['assignee', 'business'] as const)(
    'refuses a removed %s recipient on inbound retries and stale callbacks',
    async (leg) => {
      const office = '+441632960012';
      await setSetting(business(), 'call.business_fallback_e164', office, 'value');
      try {
        const allowed = deps({
          dialAllowed: stagingPhoneAllowed({
            phones: [business().contractorPhone, office],
            emails: [],
          }),
        });
        const inbound = {
          callSid: sid(),
          from: business().customerPhone,
          to: business().businessPhone,
        };
        const first = await beginInboundCall(t.db, business(), inbound, allowed);
        expect(first).toContain(business().contractorPhone);
        const [open] = await t.admin<{ id: string }>(
          `select id from bridge_calls where parent_call_sid = $1`,
          [inbound.callSid],
        );
        const ended = { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: null };
        if (leg === 'business') {
          const next = await onInboundDialEnded(t.db, business(), open!.id, 'assignee', ended, allowed);
          expect(next).toContain(office);
        }
        const restricted = deps({
          dialAllowed: stagingPhoneAllowed({
            phones: [leg === 'assignee' ? office : business().contractorPhone],
            emails: [],
          }),
        });
        const retry = await beginInboundCall(t.db, business(), inbound, restricted);
        expect(retry).toContain('<Hangup/>');
        expect(retry).not.toContain('<Dial');
        const stale = await onInboundDialEnded(
          t.db,
          business(),
          open!.id,
          leg === 'assignee' ? 'business' : 'assignee',
          ended,
          restricted,
        );
        expect(stale).toContain('<Hangup/>');
        expect(stale).not.toContain('<Dial');
        expect((await row(open!.id)).status).toBe(`ringing_${leg}`);
        await onInboundDialEnded(t.db, business(), open!.id, leg, ended, restricted);
      } finally {
        await setSetting(business(), 'call.business_fallback_e164', '', 'value');
      }
    },
  );

  it('dials only allowlisted legs: a refused assignee is skipped to the office, a refused office to the text', async () => {
    const office = '+441632960012';
    await setSetting(business(), 'call.business_fallback_e164', office, 'value');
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
      expect(next).toContain('sent you a text');
      expect(texts(business().customerPhone)).toHaveLength(before + 1);
      expect((await row(open!.id)).status).toBe('missed');
    } finally {
      await setSetting(business(), 'call.business_fallback_e164', '', 'value');
    }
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
    expect(withheld).not.toContain('sent you a text');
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

    await setSetting(business(), 'call.bridge_enabled', false, 'switch');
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
      await setSetting(business(), 'call.bridge_enabled', true, 'switch');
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
