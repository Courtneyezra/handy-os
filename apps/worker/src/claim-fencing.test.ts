/** Q/W investigation schedules, promoted to permanent tests with real queues and captured transport. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  boundedScope,
  composerWrites,
  FakeModelClient,
  routerReading,
  scopingReading,
} from '@handy-os/agents/testing';
import {
  conversationControl,
  receiveMessage,
  setConversationControl,
  sendMessage,
  reconcilePendingSends,
  PENDING_SEND_MAX_AGE_MS,
} from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { partyActor } from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { listOpenExceptions, openCaseFileOf, type DeskLike } from '@handy-os/desk';
import { createFakePaymentProvider } from '@handy-os/money';
import { DESK_PASS_LEASE_MS } from './desk-intake';
import { INBOUND_RECOVERY_DUE_MS, MAX_ATTEMPTS, runDeskQueue } from './desk-queue';
import { deskFor, workDeskQueue } from './desk-worker';
import { HOLDING_LINE } from './failure-holding';
import { queueHandlers } from './handlers';
import { createWorker } from './queue';

let t: TestDatabase;
let business: SeededBusiness;
const providers = createFakeProviders();
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());
const T0 = new Date('2026-10-15T10:00:00Z');
const latch = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
let serial = 950;
async function fixture() {
  await t.admin("update event_outbox set status='delivered' where topic='desk.inbound' and status='pending'");
  let at = T0;
  const now = () => at;
  providers.messaging.sent.length = 0;
  const phone = `+447700900${serial++}`;
  const lead = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: phone,
      to: business.businessPhone,
      body: 'Can you repair my kitchen tap?',
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now },
  );
  if (lead.outcome !== 'recorded') throw new Error(lead.outcome);
  return {
    lead,
    phone,
    providers,
    now,
    set: (ms: number) => {
      at = new Date(T0.getTime() + ms);
    },
  };
}
const client = (
  compose: () => Promise<ReturnType<typeof composerWrites>> | ReturnType<typeof composerWrites>,
) =>
  new FakeModelClient({
    router: () => routerReading(),
    specialist: () =>
      scopingReading({
        facts: [{ key: 'job_type', value: 'leaking kitchen tap' }],
        answeredSubjects: ['job'],
        assessment: {
          ...boundedScope,
          decision: 'ask_one_question',
          unknowns: [{ key: 'postcode', detail: 'full postcode', affects: ['price'] }],
        },
      }),
    composer: compose,
  });
const rowOf = async (turnId: string) =>
  (
    await t.admin<{
      status: string;
      attempts: number;
      claim_token: string | null;
      available_at: Date;
      delivered_at: Date | null;
      last_error: string | null;
    }>(
      `select o.status,o.attempts,o.claim_token,o.available_at,o.delivered_at,o.last_error
 from event_outbox o join events e on e.business_id=o.business_id and e.id=o.event_id
 where e.subject_id=$1 and o.topic='desk.inbound'`,
      [turnId],
    )
  )[0]!;
const stored = (partyId: string) => withBusiness(t.db, business, (scope) => openCaseFileOf(scope, partyId));

it.each(['success', 'failure'] as const)(
  'W1 late %s leaves the current delivered record and captured reply unchanged',
  async (late) => {
    const f = await fixture();
    const entered = latch(),
      release = latch();
    const errors = vi.fn();
    const slow = client(async () => {
      entered.resolve();
      await release.promise;
      if (late === 'failure') throw new Error('synthetic late composer failure');
      return composerWrites("What's the postcode?");
    });
    const fast = client(() => composerWrites("What's the postcode?"));
    const deps = { providers: f.providers, now: f.now, quietMs: 0 };
    const first = workDeskQueue(t.db, business, { ...deps, desk: { client: slow }, onError: errors });
    await entered.promise;
    expect((await workDeskQueue(t.db, business, { ...deps, desk: { client: fast } })).turns).toEqual([]);
    f.set(DESK_PASS_LEASE_MS + 1);
    expect(
      (await workDeskQueue(t.db, business, { ...deps, desk: { client: fast } })).turns[0]?.outcome,
    ).toMatchObject({ outcome: 'handled' });
    const currentRow = await rowOf(f.lead.turnId);
    const currentCase = await stored(f.lead.partyId);
    expect(currentRow).toMatchObject({
      status: 'delivered',
      // The run whose lease ran out.
      attempts: 1,
      claim_token: null,
      last_error: null,
    });
    expect(f.providers.messaging.sent).toHaveLength(1);
    const accepted = [...f.providers.messaging.sent];
    expect(accepted[0]?.body).toContain('postcode');
    expect(currentCase?.file.turns.at(-1)).toMatchObject({
      direction: 'outbound',
      body: accepted[0]?.body,
      answers: [f.lead.turnId],
    });
    release.resolve();
    expect((await first).turns).toEqual([]);
    expect(await rowOf(f.lead.turnId)).toEqual(currentRow);
    expect(await stored(f.lead.partyId)).toEqual(currentCase);
    expect(f.providers.messaging.sent).toEqual(accepted);
    expect(errors).not.toHaveBeenCalled();
  },
);

it('an expired failure cannot release the successor burst, retry or fire exhaustion callbacks', async () => {
  const f = await fixture();
  // The lapsed run counts one more, which leaves the successor the last attempt.
  await t.admin(
    "update event_outbox set attempts=$1 where event_id in (select id from events where subject_id=$2) and topic='desk.inbound'",
    [MAX_ATTEMPTS - 2, f.lead.turnId],
  );
  const enteredA = latch(),
    releaseA = latch(),
    enteredB = latch(),
    releaseB = latch();
  const recovery = vi.fn(),
    errors = vi.fn();
  const fast = client(() => composerWrites("What's the postcode?"));
  const real = deskFor(t.db, business, { providers: f.providers, now: f.now, desk: { client: fast } });
  const slow: DeskLike = {
    clockPass: (file) => real.clockPass(file),
    handleTurn: async () => {
      enteredA.resolve();
      await releaseA.promise;
      throw new Error('old attempt failed');
    },
  };
  const current: DeskLike = {
    clockPass: (file) => real.clockPass(file),
    handleTurn: async (...args) => {
      enteredB.resolve();
      await releaseB.promise;
      return real.handleTurn(...args);
    },
  };
  const first = runDeskQueue(t.db, business, {
    desk: slow,
    now: f.now,
    quietMs: 0,
    onExhausted: recovery,
    onError: errors,
  });
  await enteredA.promise;
  const old = await rowOf(f.lead.turnId);
  f.set(DESK_PASS_LEASE_MS + 1);
  const successor = runDeskQueue(t.db, business, {
    desk: current,
    now: f.now,
    quietMs: 0,
    onExhausted: recovery,
    onError: errors,
  });
  await enteredB.promise;
  const owned = await rowOf(f.lead.turnId),
    held = await stored(f.lead.partyId);
  expect(owned.claim_token).not.toBe(old.claim_token);
  releaseA.resolve();
  expect((await first).turns).toEqual([]);
  expect(await rowOf(f.lead.turnId)).toEqual(owned);
  expect(await stored(f.lead.partyId)).toEqual(held);
  expect(recovery).not.toHaveBeenCalled();
  expect(errors).not.toHaveBeenCalled();
  expect(f.providers.messaging.sent).toEqual([]);
  releaseB.resolve();
  expect((await successor).turns[0]?.outcome).toMatchObject({ outcome: 'handled' });
  expect(await rowOf(f.lead.turnId)).toMatchObject({
    status: 'delivered',
    attempts: MAX_ATTEMPTS - 1,
    claim_token: null,
  });
  expect(f.providers.messaging.sent).toHaveLength(1);
  expect(f.providers.messaging.sent[0]?.body).toContain('postcode');
});

it('rolls back exhaustion when durable recovery fails, then current recovery and terminal settlement succeed together', async () => {
  const f = await fixture();
  await t.admin(
    "update event_outbox set attempts=$1 where event_id in (select id from events where subject_id=$2) and topic='desk.inbound'",
    [MAX_ATTEMPTS - 1, f.lead.turnId],
  );
  const errors = vi.fn(),
    exhausted = vi.fn();
  const broken: DeskLike = {
    clockPass: async () => {
      throw new Error('unused');
    },
    handleTurn: async () => {
      throw new Error('desk unavailable');
    },
  };
  await runDeskQueue(t.db, business, {
    desk: broken,
    now: f.now,
    quietMs: 0,
    onError: errors,
    onExhausted: async (scope, about) => {
      exhausted(scope.businessId, about);
      throw new Error('recovery unavailable');
    },
  });
  expect(await rowOf(f.lead.turnId)).toMatchObject({ status: 'pending', attempts: MAX_ATTEMPTS - 1 });
  expect(exhausted).toHaveBeenCalledTimes(1);
  f.set(DESK_PASS_LEASE_MS + 1);
  const done = await runDeskQueue(t.db, business, {
    desk: broken,
    now: f.now,
    quietMs: 0,
    onExhausted: async (scope, about) => {
      exhausted(scope.businessId, about);
    },
  });
  expect(done.turns[0]?.outcome).toEqual({ outcome: 'failed', gaveUp: true });
  expect(await rowOf(f.lead.turnId)).toMatchObject({
    status: 'failed',
    attempts: MAX_ATTEMPTS,
    claim_token: null,
  });
  // The last attempt ran and failed unrecorded, so the next claim gives the turn up without running it.
  expect(exhausted).toHaveBeenLastCalledWith(business.businessId, {
    turnId: f.lead.turnId,
    attempts: MAX_ATTEMPTS,
    failureCode: 'LeaseExpiredError',
  });
  expect(f.providers.messaging.sent).toEqual([]);
});

it('W3 human takeover during composition still blocks actual transport and preserves human control', async () => {
  const f = await fixture();
  const human = partyActor(business.parties.operator);
  const models = client(async () => {
    await withBusiness(t.db, business, (scope) =>
      setConversationControl(scope, {
        conversationId: f.lead.conversationId,
        control: 'human',
        by: human,
        at: f.now(),
      }),
    );
    return composerWrites("What's the postcode?");
  });
  await workDeskQueue(t.db, business, {
    providers: f.providers,
    now: f.now,
    quietMs: 0,
    desk: { client: models },
  });
  expect(f.providers.messaging.sent).toEqual([]);
  const owner = await withBusiness(t.db, business, (scope) =>
    conversationControl(scope, f.lead.conversationId),
  );
  expect(owner).toMatchObject({ control: 'human' });
  expect(await rowOf(f.lead.turnId)).toMatchObject({
    status: 'pending',
    claim_token: null,
    attempts: 0,
  });
  const deferred = await stored(f.lead.partyId);
  expect(deferred!.file.turns.find((turn) => turn.id === f.lead.turnId)?.handledBy).toBeUndefined();
  const silentModels = client(() => {
    throw new Error('human-owned retry must not compose');
  });
  await workDeskQueue(t.db, business, {
    providers: f.providers,
    now: f.now,
    quietMs: 0,
    desk: { client: silentModels },
  });
  expect(f.providers.messaging.sent).toEqual([]);
  expect(
    await withBusiness(t.db, business, (scope) => conversationControl(scope, f.lead.conversationId)),
  ).toEqual(owner);
  const handled = await stored(f.lead.partyId);
  expect(handled!.file.turns.find((turn) => turn.id === f.lead.turnId)).toMatchObject({
    body: deferred!.file.turns.find((turn) => turn.id === f.lead.turnId)!.body,
    handledBy: expect.any(String),
  });
  expect(handled!.file.parties.find((party) => party.personId === f.lead.partyId)?.control).toMatchObject({
    approver: human,
  });
  expect(await rowOf(f.lead.turnId)).toMatchObject({ status: 'delivered', claim_token: null, attempts: 0 });
});

it('an old waiting result cannot replace a successor retry time or reclaim its released row', async () => {
  const f = await fixture();
  const entered = latch(),
    release = latch();
  const errors = vi.fn();
  const unused: DeskLike = {
    clockPass: async () => {
      throw new Error('unused');
    },
    handleTurn: async () => {
      throw new Error('unused');
    },
  };
  const first = runDeskQueue(t.db, business, {
    desk: unused,
    now: f.now,
    onError: errors,
    callTurn: async () => {
      entered.resolve();
      await release.promise;
      return { outcome: 'waiting', until: T0 };
    },
  });
  await entered.promise;
  f.set(DESK_PASS_LEASE_MS + 1);
  const until = new Date(f.now().getTime() + 60_000);
  const current = await runDeskQueue(t.db, business, {
    desk: unused,
    now: f.now,
    callTurn: async () => ({ outcome: 'waiting', until }),
  });
  expect(current.turns[0]?.outcome).toEqual({ outcome: 'waiting', until });
  const retry = await rowOf(f.lead.turnId);
  expect(retry).toMatchObject({ status: 'pending', available_at: until, claim_token: null, attempts: 1 });
  release.resolve();
  expect((await first).turns).toEqual([]);
  expect(await rowOf(f.lead.turnId)).toEqual(retry);
  expect(errors).not.toHaveBeenCalled();
  expect(f.providers.messaging.sent).toEqual([]);
});

it('draining an expired batch does not release a newer claim on an unstarted row', async () => {
  const f = await fixture();
  const phone = `+447700900${serial++}`;
  const second = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: phone,
      to: business.businessPhone,
      body: 'Can you repair my tap too?',
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now: f.now },
  );
  if (second.outcome !== 'recorded') throw new Error(second.outcome);
  const enteredA = latch(),
    releaseA = latch(),
    enteredB = latch(),
    releaseB = latch();
  let draining = false;
  const real = deskFor(t.db, business, {
    providers: f.providers,
    now: f.now,
    desk: { client: client(() => composerWrites("What's the postcode?")) },
  });
  const old: DeskLike = {
    clockPass: (file) => real.clockPass(file),
    handleTurn: async () => {
      enteredA.resolve();
      await releaseA.promise;
      throw new Error('expired first row');
    },
  };
  const current: DeskLike = {
    clockPass: (file) => real.clockPass(file),
    handleTurn: async (...args) => {
      if (args[1].id === second.turnId) {
        enteredB.resolve();
        await releaseB.promise;
      }
      return real.handleTurn(...args);
    },
  };
  const first = runDeskQueue(t.db, business, { desk: old, now: f.now, quietMs: 0, draining: () => draining });
  await enteredA.promise;
  f.set(DESK_PASS_LEASE_MS + 1);
  const successor = runDeskQueue(t.db, business, { desk: current, now: f.now, quietMs: 0 });
  await enteredB.promise;
  const owned = await rowOf(second.turnId),
    burst = await stored(second.partyId);
  draining = true;
  releaseA.resolve();
  expect((await first).turns).toEqual([]);
  expect(await rowOf(second.turnId)).toEqual(owned);
  expect(await stored(second.partyId)).toEqual(burst);
  releaseB.resolve();
  expect((await successor).turns).toHaveLength(2);
  expect(await rowOf(f.lead.turnId)).toMatchObject({ status: 'delivered', attempts: 1 });
  // Claimed by the lapsed pass and never started: no attempt of its own was spent.
  expect(await rowOf(second.turnId)).toMatchObject({ status: 'delivered', claim_token: null, attempts: 0 });
  expect(f.providers.messaging.sent).toHaveLength(2);
  expect(f.providers.messaging.sent.map((send) => send.body)).toEqual([
    "What's the postcode?",
    "What's the postcode?",
  ]);
});

it('a stale input rejection releases only the current burst and regroups unread turns without a failed attempt', async () => {
  const f = await fixture();
  const old: DeskLike = {
    clockPass: async () => {
      throw new Error('unused');
    },
    handleTurn: async () => {
      throw Object.assign(new Error('input changed'), { code: 'stale_desk_input' });
    },
  };
  expect(
    (await runDeskQueue(t.db, business, { desk: old, now: f.now, quietMs: 0 })).turns[0]?.outcome,
  ).toEqual({ outcome: 'waiting', until: f.now() });
  expect(await rowOf(f.lead.turnId)).toMatchObject({ status: 'pending', attempts: 0, claim_token: null });
  const file = await stored(f.lead.partyId);
  expect(file?.file.waits).toEqual([]);
  expect(file?.file.turns).toMatchObject([{ id: f.lead.turnId }]);
  expect(file?.file.turns[0]?.handledBy).toBeUndefined();
  expect(f.providers.messaging.sent).toEqual([]);
  await workDeskQueue(t.db, business, {
    providers: f.providers,
    now: f.now,
    quietMs: 0,
    desk: { client: client(() => composerWrites("What's the postcode?")) },
  });
  expect(await rowOf(f.lead.turnId)).toMatchObject({ status: 'delivered', attempts: 0 });
  expect(f.providers.messaging.sent).toHaveLength(1);
  expect(f.providers.messaging.sent[0]?.body).toBe("What's the postcode?");
});

it('expiry alone removes settlement and exhaustion authority before any replacement claim', async () => {
  const f = await fixture();
  await t.admin(
    "update event_outbox set attempts=$1 where event_id in (select id from events where subject_id=$2) and topic='desk.inbound'",
    [MAX_ATTEMPTS - 1, f.lead.turnId],
  );
  const entered = latch(),
    release = latch();
  const exhausted = vi.fn(),
    errors = vi.fn();
  const old: DeskLike = {
    clockPass: async () => {
      throw new Error('unused');
    },
    handleTurn: async () => {
      entered.resolve();
      await release.promise;
      throw new Error('expired without replacement');
    },
  };
  const pass = runDeskQueue(t.db, business, {
    desk: old,
    now: f.now,
    quietMs: 0,
    onExhausted: exhausted,
    onError: errors,
  });
  await entered.promise;
  const claimed = await rowOf(f.lead.turnId),
    burst = await stored(f.lead.partyId);
  f.set(DESK_PASS_LEASE_MS);
  release.resolve();
  expect((await pass).turns).toEqual([]);
  expect(await rowOf(f.lead.turnId)).toEqual(claimed);
  expect(await stored(f.lead.partyId)).toEqual(burst);
  expect(exhausted).not.toHaveBeenCalled();
  expect(errors).not.toHaveBeenCalled();
  expect(f.providers.messaging.sent).toEqual([]);
});

// A bug fix: a run that outlived its lease was handed over again without limit, with no holding line
// and no card. It counts an attempt, so a turn that always hangs ends at a person.
it('gives up a turn whose every run outlives its lease: the customer has the holding line, Ben the card', async () => {
  const f = await fixture();
  let started = 0;
  let entered = latch();
  const never = latch();
  const hangs: DeskLike = {
    clockPass: async () => {
      throw new Error('unused');
    },
    handleTurn: async () => {
      started += 1;
      entered.resolve();
      await never.promise;
      throw new Error('unreachable');
    },
  };
  const pass = () => runDeskQueue(t.db, business, { desk: hangs, now: f.now, quietMs: 0 });
  for (let run = 0; run < MAX_ATTEMPTS; run++) {
    f.set(run * (DESK_PASS_LEASE_MS + 1));
    entered = latch();
    void pass();
    await entered.promise;
    expect(await rowOf(f.lead.turnId)).toMatchObject({ status: 'pending', attempts: run });
  }
  f.set(MAX_ATTEMPTS * (DESK_PASS_LEASE_MS + 1));
  expect((await pass()).turns).toEqual([
    { turnId: f.lead.turnId, outcome: { outcome: 'failed', gaveUp: true } },
  ]);
  expect(started).toBe(MAX_ATTEMPTS);
  expect(await rowOf(f.lead.turnId)).toMatchObject({
    status: 'failed',
    attempts: MAX_ATTEMPTS,
    claim_token: null,
    last_error: 'LeaseExpiredError',
  });

  const worker = createWorker({
    db: t.db,
    clock: f.now,
    handlers: queueHandlers({ db: t.db, payments: createFakePaymentProvider(), providers: f.providers }),
  });
  await worker.runDue();
  expect(f.providers.messaging.sent.map((send) => send.body)).toEqual([HOLDING_LINE]);
  f.set(MAX_ATTEMPTS * (DESK_PASS_LEASE_MS + 1) + INBOUND_RECOVERY_DUE_MS);
  await worker.runDue();
  const cards = (await withBusiness(t.db, business, listOpenExceptions)).filter(
    (row) => row.kind === 'held' && row.conversationId === f.lead.conversationId && !!row.context.recovery,
  );
  expect(cards.map((card) => card.kind === 'held' && card.context.recovery)).toMatchObject([
    { failureKind: 'inbound_exhausted', turnId: f.lead.turnId, attempts: MAX_ATTEMPTS },
  ]);
});

it.each(['correction', 'claim loss'] as const)(
  'settles pre-transport %s as failed without uncertain delivery',
  async (race) => {
    const f = await fixture();
    let prepared: { turnId: string; body: string } | null = null;
    const db = new Proxy(t.db, {
      get(target, key) {
        if (key === 'transaction')
          return async (...args: Parameters<Database['transaction']>) => {
            const result = await target.transaction(...args);
            if (
              !prepared &&
              result &&
              typeof result === 'object' &&
              'go' in result &&
              result.go === true &&
              'plan' in result
            ) {
              prepared = (result as { plan: { turnId: string; body: string } }).plan;
              if (race === 'correction') {
                const inbound = await receiveMessage(
                  t.db,
                  business,
                  {
                    channel: 'whatsapp',
                    from: f.phone,
                    to: business.businessPhone,
                    body: 'Actually there are two taps, not one.',
                    providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
                  },
                  { now: f.now },
                );
                expect(inbound.outcome).toBe('recorded');
              } else {
                await t.admin(
                  "update event_outbox set claim_token=$1 where topic='desk.inbound' and event_id in (select id from events where subject_id=$2)",
                  [randomUUID(), f.lead.turnId],
                );
              }
            }
            return result;
          };
        const value: unknown = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const pass = await workDeskQueue(db, business, {
      providers: f.providers,
      now: f.now,
      quietMs: 0,
      desk: { client: client(() => composerWrites("What's the postcode?")) },
    });
    expect(prepared).not.toBeNull();
    if (race === 'correction') expect(pass.turns[0]?.outcome).toMatchObject({ outcome: 'waiting' });
    else expect(pass.turns).toEqual([]);
    const intent = prepared! as { turnId: string; body: string };
    expect(f.providers.messaging.sent).toHaveLength(0);
    const [outbound] = await t.admin<{ status: string; body: string; send_pending_at: string | null }>(
      'select status,body,send_pending_at from turns where id=$1',
      [intent.turnId],
    );
    expect(outbound).toEqual({ status: 'failed', body: intent.body, send_pending_at: null });
    const events = await t.admin<{ type: string; idempotency_key: string }>(
      'select type,idempotency_key from events where subject_id=$1 order by seq',
      [intent.turnId],
    );
    expect(events.map((event) => event.type)).toEqual(['turn.recorded', 'turn.send_failed']);
    const key = events[0]!.idempotency_key.slice('turn.recorded:send:'.length);
    const retry = () =>
      sendMessage(
        t.db,
        business,
        {
          preparedThrough: 0,
          sender: 'agent.desk',
          approver: 'agent:desk',
          toPartyId: f.lead.partyId,
          body: 'This must not replace the captured words.',
          idempotencyKey: key,
        },
        {
          providers: f.providers,
          now: f.now,
          assertCurrent: async () => {
            throw new Error('prior receipts must bypass currentness');
          },
        },
      );
    const expected =
      race === 'correction'
        ? { outcome: 'refused', reason: 'superseded', duplicate: true }
        : { outcome: 'failed', duplicate: true, turnId: intent.turnId };
    expect(await retry()).toMatchObject(expected);
    await reconcilePendingSends(t.db, business, new Date(T0.getTime() + PENDING_SEND_MAX_AGE_MS + 1));
    expect(await retry()).toMatchObject(expected);
    const unknown = await t.admin('select id from events where subject_id=$1 and type=$2', [
      intent.turnId,
      'turn.send_unknown',
    ]);
    expect(unknown).toEqual([]);
    const recovery = await t.admin<{ context: { recovery?: { failureKind?: string } } }>(
      'select context from exceptions where conversation_id=$1',
      [f.lead.conversationId],
    );
    expect(recovery.some((card) => card.context.recovery?.failureKind === 'delivery_unknown')).toBe(false);
    expect(f.providers.messaging.sent).toHaveLength(0);
    expect((await t.admin('select body,status from turns where id=$1', [intent.turnId]))[0]).toEqual({
      body: intent.body,
      status: 'failed',
    });
  },
);
