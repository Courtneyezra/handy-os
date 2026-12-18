/**
 * A system-placed Ben call is the desk's work. A takeover that lands while Ben's leg rings, or before
 * his retry or callback, stops the customer dial, and so does customer input on a callback. On the
 * desk's call-now a message stops the dial only once the desk reads it and withdraws the call
 * (withdrawCallNow). Fake voice only.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  withdrawCallNow,
  onAssigneeAnswered,
  onAssigneeStatus,
  placeBenCall,
  receiveMessage,
  ringWaitingCall,
} from '@handy-os/comms';
import { createFakeProviders, createFakeVoiceProvider, setTestSetting } from '@handy-os/comms/testing';
import { partyActor, RULE_SKILL } from '@handy-os/contracts';
import { enqueueJob, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { listOpenExceptions, takeThread } from '@handy-os/desk';
import { bookCallback, nextCallbackSlots } from '@handy-os/scheduling';
import { createFakePaymentProvider } from '@handy-os/money';
import { benMissed, ringCallback } from './call-first';
import { queueHandlers } from './handlers';
import { createWorker } from './queue';

const BEN = '+441632960811';
let t: TestDatabase;
let business: SeededBusiness;
let voice: ReturnType<typeof createFakeVoiceProvider>;
const at = new Date('2026-10-06T10:00:00Z');
const now = () => at;
const deps = () => ({
  providers: createFakeProviders(),
  voice,
  now,
  publicBaseUrl: 'https://api.handy.example.invalid',
});

beforeEach(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  voice = createFakeVoiceProvider();
  await setTestSetting(t.db, business, 'call.pool_numbers', ['+447700900996'], at);
  await setTestSetting(t.db, business, 'call.ben_e164', BEN, at);
});
afterEach(() => t.close());

const interruptions = {
  'a do-not-call message': async () => {
    const received = await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: business.customerPhone,
        to: business.businessPhone,
        body: 'Please do not call me.',
        providerMessageId: randomUUID(),
      },
      { now },
    );
    expect(received.outcome).toBe('recorded');
  },
  'a takeover': () =>
    withBusiness(t.db, business, (scope) =>
      takeThread(scope, {
        conversationId: business.conversationId,
        by: partyActor(business.parties.operator),
        idempotencyKey: randomUUID(),
        at,
      }),
    ),
};
type Interruption = keyof typeof interruptions;
const each = Object.keys(interruptions) as Interruption[];

async function ringBen(runId: string) {
  if (runId.startsWith('callback:')) {
    const [slot] = await withBusiness(t.db, business, (scope) => nextCallbackSlots(scope, at));
    const booked = await withBusiness(t.db, business, (scope) =>
      bookCallback(scope, business.conversationId, slot!, at, null),
    );
    if (!booked.ok) throw new Error(booked.reason);
    runId = `callback:${booked.exceptionId}`;
  }
  const placed = await placeBenCall(
    t.db,
    business,
    { conversationId: business.conversationId, runId, immediate: true },
    deps(),
  );
  if (!placed.ok || placed.duplicate) throw new Error(JSON.stringify(placed));
  const [row] = await t.admin<{ parent_call_sid: string }>(
    'select parent_call_sid from bridge_calls where id = $1',
    [placed.bridgeId],
  );
  return { bridgeId: placed.bridgeId, callSid: row!.parent_call_sid };
}
const status = async (bridgeId: string) =>
  (
    await t.admin<{ status: string; error: string | null }>(
      'select status, error from bridge_calls where id = $1',
      [bridgeId],
    )
  )[0];

describe('while Ben’s leg rings', () => {
  it.each(
    each.flatMap((what) => [
      // A message during a call-now stops it only through the desk's reading (below), not at the answer.
      ...(what === 'a do-not-call message'
        ? []
        : [[what, 'the desk’s call-now', `desk:${randomUUID()}:call_now`] as const]),
      [what, 'a booked callback', `callback:${randomUUID()}`] as const,
    ]),
  )('%s stops the customer dial on %s', async (what, _kind, runId) => {
    const ben = await ringBen(runId);
    await interruptions[what]();
    // The office answering is the acceptance: the boundary is checked there, before the customer is dialled.
    const answer = await onAssigneeAnswered(
      t.db,
      business,
      ben.bridgeId,
      { answeredBy: 'human', callSid: ben.callSid },
      deps(),
    );
    expect(answer).toContain('<Hangup/>');
    expect(answer).not.toContain(business.customerPhone);
    expect(await status(ben.bridgeId)).toEqual({ status: 'refused', error: 'superseded' });
  });

  it('a do-not-call message stops the desk’s call-now only once the desk withdraws it (the captain, HAO-717)', async () => {
    const ben = await ringBen(`desk:${randomUUID()}:call_now`);
    await interruptions['a do-not-call message']();
    await withdrawCallNow(t.db, business, ben.bridgeId, at, voice);
    const answer = await onAssigneeAnswered(
      t.db,
      business,
      ben.bridgeId,
      { answeredBy: 'human', callSid: ben.callSid },
      deps(),
    );
    expect(answer).toContain('<Hangup/>');
    expect(answer).not.toContain(business.customerPhone);
    expect(await status(ben.bridgeId)).toEqual({ status: 'refused', error: 'withdrawn' });
  });

  it('a message does not stop the customer dial on the desk’s call-now before the desk reads it', async () => {
    const ben = await ringBen(`desk:${randomUUID()}:call_now`);
    await interruptions['a do-not-call message']();
    expect(
      await onAssigneeAnswered(
        t.db,
        business,
        ben.bridgeId,
        { answeredBy: 'human', callSid: ben.callSid },
        deps(),
      ),
    ).toContain(business.customerPhone);
  });

  it('a message does not stop the customer dial on Ben’s own call', async () => {
    const ben = await ringBen(randomUUID());
    await interruptions['a do-not-call message']();
    expect(
      await onAssigneeAnswered(
        t.db,
        business,
        ben.bridgeId,
        { answeredBy: 'human', callSid: ben.callSid },
        deps(),
      ),
    ).toContain(business.customerPhone);
  });
});

describe('before Ben is rung again', () => {
  it.each(each.flatMap((what) => ['desk', 'callback'].map((kind) => [what, kind] as const)))(
    '%s after a missed %s call stops the retry',
    async (what, kind) => {
      const ben = await ringBen(
        kind === 'desk' ? `desk:${randomUUID()}:call_now` : `callback:${randomUUID()}`,
      );
      const miss = { callStatus: 'no-answer', callSid: null, durationSeconds: null };
      await onAssigneeStatus(t.db, business, ben.bridgeId, miss, deps());
      await interruptions[what]();
      await benMissed(t.db, business, ben.bridgeId, deps(), now);
      expect(voice.placed).toHaveLength(1);
      expect(
        await t.admin('select id from bridge_calls where business_id = $1 and run_id like $2', [
          business.businessId,
          '%:retry',
        ]),
      ).toEqual([]);
    },
  );

  it('a missed call-now is never retried: the booked callback replaces it (the founder, 19 Nov 2026)', async () => {
    const ben = await ringBen(`desk:${randomUUID()}:call_now`);
    const miss = { callStatus: 'no-answer', callSid: null, durationSeconds: null };
    await onAssigneeStatus(t.db, business, ben.bridgeId, miss, deps());
    await benMissed(t.db, business, ben.bridgeId, deps(), now);
    expect(voice.placed).toHaveLength(1);
  });

  it.each([null, ...each])(
    '%s on a booked callback retry decides whether the customer connects',
    async (what) => {
      const ben = await ringBen(`callback:${randomUUID()}`);
      await onAssigneeStatus(
        t.db,
        business,
        ben.bridgeId,
        { callStatus: 'no-answer', callSid: null, durationSeconds: null },
        deps(),
      );
      await benMissed(t.db, business, ben.bridgeId, deps(), now);
      // The retry is a call we place: it waits for Ready, so nothing rings until the claim runs.
      expect(voice.placed).toHaveLength(1);
      const [waiting] = await t.admin<{ id: string }>(
        'select id from bridge_calls where business_id = $1 and run_id like $2',
        [business.businessId, '%:retry'],
      );
      expect(await ringWaitingCall(t.db, business, { bridgeId: waiting!.id, via: 'ready' }, deps())).toBe(
        'rang',
      );
      expect(voice.placed).toHaveLength(2);
      const [retry] = await t.admin<{ id: string; parent_call_sid: string }>(
        'select id, parent_call_sid from bridge_calls where business_id = $1 and run_id like $2',
        [business.businessId, '%:retry'],
      );
      if (what) await interruptions[what]();
      const answer = await onAssigneeAnswered(
        t.db,
        business,
        retry!.id,
        { answeredBy: 'human', callSid: retry!.parent_call_sid },
        deps(),
      );
      if (what) {
        expect(answer).toContain('<Hangup/>');
        expect(answer).not.toContain(business.customerPhone);
        expect(await status(retry!.id)).toEqual({ status: 'refused', error: 'superseded' });
      } else {
        expect(answer).toContain(business.customerPhone);
      }
    },
  );

  it.each([null, ...each])('%s before a booked callback is due decides whether Ben is rung', async (what) => {
    const [slot] = await withBusiness(t.db, business, (scope) => nextCallbackSlots(scope, at));
    const booked = await withBusiness(t.db, business, (scope) =>
      bookCallback(scope, business.conversationId, slot!, at, null),
    );
    if (!booked.ok) throw new Error(booked.reason);
    if (what) await interruptions[what]();
    const due = () => new Date(slot!.startsAt);
    await ringCallback(t.db, business, booked.exceptionId, deps(), due);
    // A due callback is a call we place: it waits for Ready, and rings only then.
    expect(voice.placed).toHaveLength(0);
    const [waiting] = await t.admin<{ id: string }>(
      'select id from bridge_calls where business_id = $1 and run_id = $2',
      [business.businessId, `ben:callback:${booked.exceptionId}`],
    );
    expect(!!waiting).toBe(!what);
    if (waiting) {
      await ringWaitingCall(t.db, business, { bridgeId: waiting.id, via: 'ready' }, deps());
      expect(voice.placed).toHaveLength(1);
    }
    const reminders = (await withBusiness(t.db, business, listOpenExceptions)).filter(
      (row) => row.key === `call.remind:${booked.exceptionId}`,
    );
    expect(reminders).toHaveLength(what ? 1 : 0);
  });
});

describe('what the call.ring clock records as a rule action', () => {
  // Intent: HAO-1117 review, "the decision record counts what a rule did, not that its callback returned":
  // a call a takeover superseded is ended, which is an action; one already gone is nothing.
  const ringRecords = async () =>
    t.admin<{ payload: unknown }>(
      `select payload from events where business_id = $1 and type = 'rule.acted' and payload->>'rule' = 'call.ring'`,
      [business.businessId],
    );
  const ring = async (bridgeId: string) => {
    await withBusiness(t.db, business, (scope) =>
      enqueueJob(
        scope,
        {
          type: 'call.ring',
          payload: { bridgeId, via: 'button' },
          dedupeKey: `call.ring:${bridgeId}`,
          runAt: at,
        },
        at,
      ),
    );
    await createWorker({
      db: t.db,
      handlers: queueHandlers({ db: t.db, payments: createFakePaymentProvider(), bridge: deps() }),
      clock: () => at,
    }).runDue();
    // The row this ring was queued as, so a job that never ran or died cannot pass for one that did nothing.
    const [row] = await t.admin<{ status: string }>('select status from queue.jobs where dedupe_key = $1', [
      `call.ring:${bridgeId}`,
    ]);
    return row?.status;
  };

  it('records the ending of a call a takeover superseded, and nothing for a call that is gone', async () => {
    const placed = await placeBenCall(
      t.db,
      business,
      { conversationId: business.conversationId, runId: `desk:${randomUUID()}:call_now` },
      deps(),
    );
    if (!placed.ok) throw new Error(placed.reason);
    await interruptions['a takeover']();
    expect(await ring(placed.bridgeId)).toBe('done');
    expect(await status(placed.bridgeId)).toEqual({ status: 'refused', error: 'superseded' });
    expect(await ringRecords()).toEqual([{ payload: { rule: 'call.ring', skill: RULE_SKILL['call.ring'] } }]);

    // A call that is gone: its ring row finished, and nothing was done, so nothing is recorded.
    expect(await ring(randomUUID())).toBe('done');
    expect(await ringRecords()).toHaveLength(1);
  });
});
