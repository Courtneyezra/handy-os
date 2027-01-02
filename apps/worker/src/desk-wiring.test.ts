import { boundedScope } from '@handy-os/agents/testing';
/**
 * The desk wired to the channel layer, end to end: a synthetic lead arrives through the channel
 * layer's own handlers, the worker hands it to the desk, and the reply leaves through the one
 * outbound gate into in-memory providers.
 *
 * The database is the embedded test Postgres with its two seeded businesses, the providers are the
 * fakes, and the models are scripted (the stub door's clients): no key is read, no provider is
 * reached and nothing is spent. Everyone here is invented, on Ofcom's drama numbers and `.invalid`
 * addresses.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { DESK_APPROVER, type DeskDeps, type DraftInput, COMMUNICATION_SYSTEM } from '@handy-os/agents';
import { FakeModelClient, composerWrites, routerReading, scopingReading } from '@handy-os/agents/testing';
import {
  conversationOf,
  beginInboundCall,
  onBridgeAccepted,
  onInboundDialEnded,
  receiveEmail,
  receiveForm,
  receiveMessage,
  recordCallStatus,
  setConversationControl,
} from '@handy-os/comms';
import { createFakeProviders, setTestSetting, type FakeProviders } from '@handy-os/comms/testing';
import { bookAgainMessage, partyActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { eq } from 'drizzle-orm';
import { loadPrincipal } from '@handy-os/identity';
import { assignByOperator } from '@handy-os/orchestration';
import { addTestJob } from '@handy-os/orchestration/testing';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  postcodeLocations,
  invariantViolations,
  listOpenExceptions,
  openCaseFileOf,
  saveCaseFile,
  scopedReady,
  setStage,
  type CallOfferDeps,
  type DeskLike,
  type StoredCaseFile,
  type TurnWait,
} from '@handy-os/desk';
import { approveInsurance, GOLDEN_INSURANCE_POLICY } from '@handy-os/desk/testing';
import { DESK_INTAKE, DESK_PASS_LEASE_MS } from './desk-intake';
import { MAX_ATTEMPTS, RETRY_BASE_MS, runDeskQueue } from './desk-queue';
import { deskFor, workDeskQueue, type DeskWorkerDeps } from './desk-worker';
import { TRANSCRIPT_WAIT_MS } from './post-call';

const TAP = 'leaking kitchen tap';
const QUIET_MS = 8_000;

let t: TestDatabase;
let seeded: SeededBusinesses;
let business: SeededBusiness;
let providers: FakeProviders;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  business = seeded.first;
  providers = createFakeProviders();
});
afterAll(() => t.close());

// One clock for the channel layer, the queue, the desk and the gate. Every test moves it on.
let clock = new Date('2026-10-06T12:00:00Z').getTime();
const now = () => new Date(clock);
const later = (ms: number) => void (clock += ms);

let serial = 600;
/** A fresh drama mobile: 07700 900600 upwards. */
const mobile = () => `+447700900${serial++}`;

type Handlers = ConstructorParameters<typeof FakeModelClient>[0];

/** Scripted models that read a tap job and write the given replies, in order. */
const tapModels = (replies: string[], over: Handlers = {}) =>
  new FakeModelClient({
    router: () => routerReading(),
    specialist: () => scopingReading({ facts: [{ key: 'job_type', value: TAP }], answeredSubjects: ['job'] }),
    composer: ({ n }) => composerWrites(replies[n - 1] ?? replies[replies.length - 1] ?? ''),
    ...over,
  });

const worker = (
  client: FakeModelClient,
  desk: Omit<DeskDeps, 'gate' | 'client' | 'detectOptOut' | 'now'> = {},
): DeskWorkerDeps => ({ providers, now, desk: { client, ...desk } });

/** A message arrives as the channel layer's own handler records it. */
async function writesIn(from: string, body: string, channel: 'whatsapp' | 'sms' = 'whatsapp') {
  const prefix = channel === 'whatsapp' ? 'whatsapp:' : '';
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel,
      from: `${prefix}${from}`,
      to: `${prefix}${business.businessPhone}`,
      body,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  return arrived;
}

const wiresTo = (to: string) => providers.messaging.sent.filter((m) => m.to === to);

const turnsOf = (conversationId: string) =>
  t.admin<{
    id: string;
    direction: string;
    channel: string;
    status: string;
    body: string;
    approver: string | null;
    run_id: string | null;
    lines: Array<{ kind: string; offer?: { nowOffered: boolean } }>;
  }>(
    `select id, direction, channel, status, body, approver, run_id, lines from turns
     where conversation_id = $1 order by occurred_at, created_at`,
    [conversationId],
  );

const queueRow = async (turnId: string) =>
  (
    await t.admin<{ status: string; attempts: number; last_error: string | null }>(
      `select o.status, o.attempts, o.last_error from event_outbox o join events e on e.id = o.event_id
       where e.subject_id = $1 and o.topic = 'desk.inbound'`,
      [turnId],
    )
  )[0]!;

const storedFor = async (partyId: string): Promise<StoredCaseFile> => {
  const stored = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, partyId));
  if (!stored) throw new Error(`no open conversation for ${partyId}`);
  return stored;
};

/** The one outcome of a pass that took one turn. */
const only = <T>(items: T[]): T => {
  expect(items).toHaveLength(1);
  return items[0]!;
};

describe('a WhatsApp lead', () => {
  it.each([
    [undefined, true],
    [JSON.stringify({ 'NG1 1AA': { latitude: 52.95, longitude: -1.15 } }), true],
    [JSON.stringify({ 'NG3 3EG': { latitude: 52.96, longitude: -1.14 } }), true],
    [JSON.stringify({ 'NG3 3EG': { latitude: 52.96, longitude: -1.14 } }), false],
    [JSON.stringify({ 'NG3 3EG': { latitude: 52.96, longitude: -1.14 } }), false, true],
  ])(
    'prices a simple NG3 job without a scoping hold, even with a postcode directory gap (%s)',
    async (directory, priceOnly, draftFails = false) => {
      const phone = mobile();
      const task = 'Remove one TV bracket';
      const drafts: DraftInput[] = [];
      const client = tapModels(['Thanks, that is all I need for now.'], {
        specialist: ({ system }) =>
          system.includes('lines of a quote')
            ? {
                lines: [
                  {
                    title: task,
                    category: 'tv_mounting',
                    qty: 1,
                    detail: null,
                    assumptions: [],
                    notIncluded: [],
                  },
                ],
                missing: [],
              }
            : scopingReading({
                facts: [
                  { key: 'job_type', value: task },
                  { key: 'location', value: 'NG3 3EG' },
                ],
                assessment: {
                  ...boundedScope,
                  lines: [
                    {
                      ...boundedScope.lines[0]!,
                      task,
                      category: 'tv_mounting',
                      assumptions: ['Bracket is accessible from floor level'],
                    },
                  ],
                },
                answeredSubjects: ['job', 'postcode'],
              }),
      });
      const lead = await writesIn(
        phone,
        `Remove one TV bracket, NG3 3EG.${priceOnly ? ' Just need a price please.' : ''}`,
      );
      later(QUIET_MS);
      const { outcome } = only(
        (
          await workDeskQueue(t.db, business, {
            ...worker(client, {
              callOffer: {
                enabled: async () => null,
                times: { nowCanRing: async () => true },
              },
              quoting: {
                jobIdOf: () => 'job',
                draft: {
                  draft: async (input) => {
                    drafts.push(input);
                    if (draftFails) throw new Error('scripted draft failure');
                    return {
                      quoteId: 'quote',
                      versionId: 'version',
                      created: true,
                      estimatorFailed: null,
                      lines: [],
                    };
                  },
                },
              },
            }),
            locatePostcode: postcodeLocations(directory),
          })
        ).turns,
      );
      expect(outcome.outcome).toBe('handled');
      const { file } = await storedFor(lead.partyId);
      expect(scopedReady(file)).toBe(true);
      expect(drafts).toHaveLength(1);
      expect(drafts[0]?.lines[0]?.assumptions).toContain('Bracket is accessible from floor level');
      if (draftFails) {
        expect(file.held.some((item) => item.reason.startsWith('draft_failed:'))).toBe(true);
        expect(file.callOffer ?? null).toBeNull();
        return;
      }
      expect(file.stage).toBe('ready');
      expect(
        file.held.filter((item) => item.exception === 'no_source' || item.exception === 'money'),
      ).toEqual([]);
      const said = wiresTo(phone)
        .map((wire) => wire.body)
        .join(' ');
      if (priceOnly) {
        expect(file.callOffer ?? null).toBeNull();
        expect(said).not.toMatch(/give you a call|ring you/i);
      } else {
        expect(file.callOffer?.state).toBe('offered');
        expect(said).toContain('Fancy a quick call?');
        expect(said).not.toMatch(/\d(?:am|pm)|Wednesday|photos instead/i);
      }
    },
  );

  it('is scoped and answered through the gate, as recorded turns on its job', async () => {
    const phone = mobile();
    const client = tapModels(["Thanks for getting in touch. What's the postcode for the job?"]);
    const lead = await writesIn(phone, 'Hi, my kitchen tap is leaking, can you fix it?');

    // The queue is the business's own: the other business's worker is handed nothing.
    expect((await workDeskQueue(t.db, seeded.second, worker(client))).turns).toEqual([]);

    const early = only((await workDeskQueue(t.db, business, worker(client))).turns);
    expect(early).toEqual({
      turnId: lead.turnId,
      outcome: { outcome: 'waiting', until: new Date(clock + QUIET_MS) },
    });
    expect(client.calls.map((call) => call.role)).toEqual(['router']);

    later(QUIET_MS);
    const { outcome } = only((await workDeskQueue(t.db, business, worker(client))).turns);
    if (outcome.outcome !== 'handled') throw new Error(`the turn was ${outcome.outcome}`);
    const { result } = outcome;
    expect(result).toMatchObject({ decision: 'send', delivered: true, channel: 'whatsapp' });

    // One message on the wire, from the business's own number, with the desk's words.
    const wire = only(wiresTo(phone));
    expect(wire).toMatchObject({ channel: 'whatsapp', from: business.businessPhone });
    expect(wire.body).toMatch(/postcode/i);

    // The record: the lead and the reply are turns of one conversation, the reply the desk's own
    // send under the run that wrote it.
    const [inbound, outbound] = await turnsOf(lead.conversationId);
    expect(inbound).toMatchObject({ id: lead.turnId, direction: 'inbound', status: 'received' });
    expect(outbound).toMatchObject({
      id: result.landedTurnId,
      direction: 'outbound',
      channel: 'whatsapp',
      status: 'sent',
      approver: DESK_APPROVER,
      run_id: result.runId,
      body: wire.body,
    });

    // The job the conversation is about was opened with it, and the reply's events name it.
    const [job] = await t.admin<{ id: string; stage: string }>(
      `select id, stage from jobs where customer_party_id = $1`,
      [lead.partyId],
    );
    expect(job!.stage).toBe('scoping');
    const conversation = await withBusiness(t.db, business, (scope) => conversationOf(scope, lead.partyId));
    expect(conversation!.jobId).toBe(job!.id);
    const sendEvents = await t.admin<{ type: string; run_id: string; job_id: string; actor: string }>(
      `select type, run_id, job_id, actor from events where subject_id = $1 order by seq`,
      [outbound!.id],
    );
    expect(sendEvents).toEqual([
      { type: 'turn.recorded', run_id: result.runId, job_id: job!.id, actor: DESK_APPROVER },
      { type: 'turn.sent', run_id: result.runId, job_id: job!.id, actor: DESK_APPROVER },
    ]);

    // The desk's own record is kept: both turns under the recorded turns' ids, the job scoped.
    const stored = await storedFor(lead.partyId);
    expect(stored).toMatchObject({ conversationId: lead.conversationId, jobId: job!.id, revision: 2 });
    const { file } = stored;
    expect(file.turns.map((turn) => turn.id)).toEqual([lead.turnId, outbound!.id]);
    expect(file.turns[0]).toMatchObject({ handledBy: result.runId, channel: 'whatsapp' });
    expect(file.turns[1]).toMatchObject({ runId: result.runId, answers: [lead.turnId] });
    expect(file).toMatchObject({ stage: 'scoping', intent: 'quote_request', job: { type: TAP } });
    expect(file.waits).toEqual([]);
    expect(invariantViolations(file)).toEqual([]);

    // The turn is off the queue, and a later pass finds nothing to do.
    expect(await queueRow(lead.turnId)).toMatchObject({ status: 'delivered', attempts: 0 });
    expect((await workDeskQueue(t.db, business, worker(client))).turns).toEqual([]);
    expect(client.calls.map((c) => c.role)).toEqual(['router', 'router', 'specialist', 'composer']);
  });

  it('gets one reply to a quick run of messages', async () => {
    const phone = mobile();
    const client = tapModels(["Thanks. What's the postcode for the job?"]);
    const hello = await writesIn(phone, 'Hi');
    later(3_000);
    const job = await writesIn(phone, 'My kitchen tap is leaking');

    later(QUIET_MS - 1);
    const waiting = await workDeskQueue(t.db, business, worker(client));
    expect(waiting.turns.map((turn) => turn.outcome.outcome)).toEqual(['waiting', 'waiting']);

    later(1);
    const pass = await workDeskQueue(t.db, business, worker(client));
    expect(pass.turns).toMatchObject([
      { turnId: hello.turnId, outcome: { outcome: 'handled', turnIds: [hello.turnId, job.turnId] } },
      { turnId: job.turnId, outcome: { outcome: 'skipped', reason: 'already_handled' } },
    ]);
    expect(wiresTo(phone)).toHaveLength(1);
    expect(client.calls.filter((c) => c.role === 'router')).toHaveLength(3);
    const { file } = await storedFor(hello.partyId);
    expect(file.turns.at(-1)).toMatchObject({ direction: 'outbound', answers: [hello.turnId, job.turnId] });
  }, 120_000);
});

describe('a worker that is stopping', () => {
  it('finishes the turn it is on, takes no further one, and leaves the rest due for the next worker', async () => {
    const first = mobile();
    const second = mobile();
    const client = tapModels(["Thanks for getting in touch. What's the postcode for the job?"]);
    const one = await writesIn(first, 'Hi, my kitchen tap is leaking');
    const two = await writesIn(second, 'Hello, my kitchen tap drips');
    later(QUIET_MS);

    let asked = 0;
    const draining = () => asked++ > 0;
    const pass = await workDeskQueue(t.db, business, { ...worker(client), draining });
    expect(pass.turns.map((turn) => [turn.turnId, turn.outcome.outcome])).toEqual([[one.turnId, 'handled']]);
    expect(wiresTo(first)).toHaveLength(1);
    expect(wiresTo(second)).toHaveLength(0);
    expect(await queueRow(two.turnId)).toMatchObject({ status: 'pending', attempts: 0 });

    const next = await workDeskQueue(t.db, business, worker(client));
    expect(next.turns.map((turn) => [turn.turnId, turn.outcome.outcome])).toEqual([[two.turnId, 'handled']]);
    expect(wiresTo(second)).toHaveLength(1);
  });
});

describe('a worker that stops between the send and the record', () => {
  it('is handed the turn again, sends nothing twice, and records the reply and the call offer that went', async () => {
    const phone = mobile();
    let free = true;
    // No call can ring by the second attempt; replay must retain the original offer record.
    const callOffer: CallOfferDeps = {
      enabled: async () => null,
      times: { nowCanRing: async () => free },
    };
    let deskReads = 0;
    const client = new FakeModelClient({
      router: ({ system }) => {
        if (system === COMMUNICATION_SYSTEM) return { communication: { kind: 'none', confidence: 1 } };
        const n = ++deskReads;
        return routerReading(
          n === 1
            ? {}
            : n === 2
              ? { turnKind: 'answer' }
              : { continuity: 'further_job', turnKind: 'enquiry' },
        );
      },
      specialist: ({ n }) =>
        scopingReading({
          facts: [{ key: 'job_type', value: TAP }, ...(n > 1 ? [{ key: 'location', value: 'NG9 2AB' }] : [])],
          assessment: {
            ...boundedScope,
            decision: 'ask_one_question',
            unknowns: [
              {
                key: n === 1 ? 'tap-type' : 'tap-parts',
                detail: n === 1 ? 'mixer or two separate taps' : 'whether the replacement is supplied',
                affects: ['duration'],
              },
            ],
          },
          answeredSubjects: ['job'],
        }),
      composer: ({ n }) =>
        composerWrites(
          n === 1
            ? 'Thanks. Is it a mixer tap or two separate taps?'
            : n === 2
              ? 'Thanks for that.'
              : 'Got it. Which other job is it?',
        ),
    });
    const deps = worker(client, { callOffer });

    const lead = await writesIn(phone, 'My kitchen tap is leaking.');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, deps);
    expect(wiresTo(phone)).toHaveLength(1);

    later(60_000);
    const answer = await writesIn(phone, "It's a mixer, dripping from the spout. The job is at NG9 2AB.");
    later(QUIET_MS);

    // The first worker sends the reply, with the call offer, and is never heard from again.
    const real = deskFor(t.db, business, deps);
    let sent!: () => void;
    const went = new Promise<void>((resolve) => (sent = resolve));
    const dying: DeskLike = {
      clockPass: (file) => real.clockPass(file),
      handleTurn: async (file, turn, opts) => {
        await real.handleTurn(file, turn, opts);
        sent();
        return new Promise<never>(() => undefined);
      },
    };
    void runDeskQueue(t.db, business, { desk: dying, now });
    await went;
    // Each bubble went as its own WhatsApp.
    expect(
      wiresTo(phone)
        .slice(1)
        .map((m) => m.body),
    ).toEqual(['Thanks for that.', 'Fancy a quick call? We can ring you now if that suits.']);

    // Nothing of that run reached the desk's record, and the turn is still on the queue.
    const before = await storedFor(lead.partyId);
    expect(before.file.turns.map((turn) => turn.direction)).toEqual(['inbound', 'outbound', 'inbound']);
    expect(before.file.callOffer ?? null).toBeNull();
    expect(await queueRow(answer.turnId)).toMatchObject({ status: 'pending', attempts: 0 });

    // While the first worker's lease runs, no other worker touches the conversation.
    later(DESK_PASS_LEASE_MS - 1);
    expect((await workDeskQueue(t.db, business, deps)).turns).toEqual([]);

    // The lease runs out and the turn is handed over again.
    free = false;
    later(1);
    const { outcome } = only((await workDeskQueue(t.db, business, deps)).turns);
    if (outcome.outcome !== 'handled') throw new Error(`the turn was ${outcome.outcome}`);

    // Nothing went twice: the gate answered the second attempt from its record.
    expect(wiresTo(phone)).toHaveLength(3);
    const recorded = await turnsOf(lead.conversationId);
    expect(recorded.map((turn) => turn.direction)).toEqual(['inbound', 'outbound', 'inbound', 'outbound']);
    const reply = recorded[3]!;
    expect(reply.status).toBe('sent');
    expect(reply.body).toBe('Thanks for that.\n\nFancy a quick call? We can ring you now if that suits.');
    expect(reply.lines).toMatchObject([{ kind: 'call_offer', offer: { nowOffered: true } }]);

    // And the desk recorded what went, never what the second attempt would have written.
    expect(outcome.result).toMatchObject({ delivered: true, landedTurnId: reply.id });
    const { file } = await storedFor(lead.partyId);
    const last = file.turns.at(-1)!;
    expect(last).toMatchObject({ id: reply.id, direction: 'outbound', answers: [answer.turnId] });
    expect(last.body).toBe(reply.body);
    expect(last.body).not.toMatch(/Which other job/);
    expect(file.callOffer).toMatchObject({
      state: 'offered',
      offeredTurnId: reply.id,
      nowOffered: true,
    });
    expect(file.sends).toHaveLength(2);
    expect(file.waits).toEqual([]);
    expect(invariantViolations(file)).toEqual([]);
    expect(await queueRow(answer.turnId)).toMatchObject({ status: 'delivered' });
  });

  it('tries a turn that failed again after a pause, and the retry records the reply that went', async () => {
    const phone = mobile();
    const client = tapModels([
      "Thanks. What's the postcode for the job?",
      'Please share your full postcode for the repair.',
    ]);
    const deps = worker(client);
    const lead = await writesIn(phone, 'My kitchen tap is leaking.');
    later(QUIET_MS);

    const real = deskFor(t.db, business, deps);
    const failing: DeskLike = {
      clockPass: (file) => real.clockPass(file),
      handleTurn: async (file, turn, opts) => {
        await real.handleTurn(file, turn, opts);
        throw new Error('the record could not be written');
      },
    };
    const errors: unknown[] = [];
    const failed = await runDeskQueue(t.db, business, {
      desk: failing,
      now,
      onError: (error, about) => errors.push([(error as Error).message, about]),
    });
    expect(only(failed.turns).outcome).toEqual({ outcome: 'failed', gaveUp: false });
    expect(errors).toEqual([
      ['the record could not be written', { turnId: lead.turnId, attempts: 1, gaveUp: false }],
    ]);
    // The queue keeps the kind of failure, never its message.
    expect(await queueRow(lead.turnId)).toEqual({ status: 'pending', attempts: 1, last_error: 'Error' });
    expect((await workDeskQueue(t.db, business, deps)).turns).toEqual([]);

    later(RETRY_BASE_MS);
    const { outcome } = only((await workDeskQueue(t.db, business, deps)).turns);
    expect(outcome.outcome).toBe('handled');
    expect(wiresTo(phone)).toHaveLength(1);
    const { file } = await storedFor(lead.partyId);
    expect(file.turns.at(-1)!.body).toMatch(/postcode/);
    expect(file.turns.at(-1)!.body).not.toMatch(/for the repair/);
  });
});

describe('a turn the desk cannot handle', () => {
  it('is marked failed after the last attempt, and the customer’s next message is answered on its own', async () => {
    const phone = mobile();
    const client = tapModels(["Thanks. What's the postcode for the job?"]);
    const deps = worker(client);
    const lead = await writesIn(phone, 'My kitchen tap is leaking.');
    later(QUIET_MS);

    const real = deskFor(t.db, business, deps);
    const broken: DeskLike = {
      clockPass: (file) => real.clockPass(file),
      handleTurn: async () => {
        throw new Error('the desk cannot read this turn');
      },
    };
    const errors: Array<{ attempts: number; gaveUp: boolean }> = [];
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const pass = await runDeskQueue(t.db, business, {
        desk: broken,
        now,
        onError: (_error, about) => errors.push(about),
      });
      expect(only(pass.turns)).toEqual({
        turnId: lead.turnId,
        outcome: { outcome: 'failed', gaveUp: attempt === MAX_ATTEMPTS },
      });
      later(RETRY_BASE_MS * 2 ** (attempt - 1));
    }
    expect(errors.at(-1)).toMatchObject({ attempts: MAX_ATTEMPTS, gaveUp: true });
    expect(await queueRow(lead.turnId)).toMatchObject({ status: 'failed', attempts: MAX_ATTEMPTS });
    expect(wiresTo(phone)).toEqual([]);

    // The given-up turn stays on the conversation for a person, and holds nothing up.
    const given = await storedFor(lead.partyId);
    expect(given.file.turns.map((turn) => turn.id)).toEqual([lead.turnId]);
    expect(given.file.waits).toEqual([]);

    later(60_000);
    const next = await writesIn(phone, 'Are you there?');
    later(QUIET_MS);
    const { outcome } = only((await workDeskQueue(t.db, business, deps)).turns);
    expect(outcome).toMatchObject({ outcome: 'handled', turnIds: [next.turnId] });
    expect(only(wiresTo(phone)).body).toMatch(/postcode/);
    const { file } = await storedFor(lead.partyId);
    expect(file.turns.at(-1)).toMatchObject({ direction: 'outbound', answers: [next.turnId] });
    expect(await queueRow(lead.turnId)).toMatchObject({ status: 'failed' });
    expect(await queueRow(next.turnId)).toMatchObject({ status: 'delivered' });
  });

  it('is still marked failed, and the pass goes on, when its burst cannot be let go of', async () => {
    const phone = mobile();
    const other = mobile();
    const client = tapModels(["Thanks. What's the postcode for the job?"]);
    const deps = worker(client);
    const lead = await writesIn(phone, 'My kitchen tap is leaking.');
    later(QUIET_MS);

    const real = deskFor(t.db, business, deps);
    let attempt = 0;
    const broken: DeskLike = {
      clockPass: (file) => real.clockPass(file),
      handleTurn: async (file, turn, opts) => {
        if (file.parties[0]!.personId !== lead.partyId) return real.handleTurn(file, turn, opts);
        // On the last attempt the conversation is left holding a wait nobody can read.
        if (++attempt === MAX_ATTEMPTS)
          await withBusiness(t.db, business, async (scope) => {
            const held = (await openCaseFileOf(scope, lead.partyId))!;
            held.file.waits!.push(null as unknown as TurnWait);
            await saveCaseFile(scope, held, { by: DESK_INTAKE });
          });
        throw new Error('the desk cannot read this turn');
      },
    };
    const errors: Array<[string, { gaveUp: boolean }]> = [];
    const pass = () =>
      runDeskQueue(t.db, business, {
        desk: broken,
        now,
        onError: (error, about) => errors.push([(error as Error).name, about]),
      });
    for (let n = 1; n < MAX_ATTEMPTS; n++) {
      await pass();
      later(RETRY_BASE_MS * 2 ** (n - 1));
    }
    const second = await writesIn(other, 'My bathroom tap is dripping.');
    later(QUIET_MS);

    const last = await pass();
    expect(last.turns).toMatchObject([
      { turnId: lead.turnId, outcome: { outcome: 'failed', gaveUp: true } },
      { turnId: second.turnId, outcome: { outcome: 'handled' } },
    ]);
    expect(errors.slice(-2)).toMatchObject([
      ['Error', { gaveUp: true }],
      ['TypeError', { gaveUp: true }],
    ]);
    expect(await queueRow(lead.turnId)).toMatchObject({ status: 'failed', attempts: MAX_ATTEMPTS });
    expect(await queueRow(second.turnId)).toMatchObject({ status: 'delivered' });
    expect(only(wiresTo(other)).body).toMatch(/postcode/);
  });

  it('clears a burst a later turn took over and gave up on, so the next message is answered on its own', async () => {
    const phone = mobile();
    const client = tapModels(["Thanks. What's the postcode for the job?"]);
    const deps = worker(client);
    const lead = await writesIn(phone, 'My kitchen tap is leaking.');
    later(QUIET_MS);

    const real = deskFor(t.db, business, deps);
    const wait = (mend: (waits: TurnWait[]) => TurnWait[]) =>
      withBusiness(t.db, business, async (scope) => {
        const held = (await openCaseFileOf(scope, lead.partyId))!;
        held.file.waits = mend(held.file.waits ?? []);
        await saveCaseFile(scope, held, { by: DESK_INTAKE });
      });
    let attempt = 0;
    const handed: string[][] = [];
    const broken: DeskLike = {
      clockPass: (file) => real.clockPass(file),
      handleTurn: async (_file, turn) => {
        handed.push(turn.burst ?? [turn.id]);
        attempt++;
        // A's last attempt leaves a wait nobody can read, so A's give-up cannot drop its burst; D's last mends it.
        if (attempt === MAX_ATTEMPTS) await wait((waits) => [...waits, null as unknown as TurnWait]);
        if (attempt === 2 * MAX_ATTEMPTS) await wait((waits) => waits.filter(Boolean));
        throw new Error('the desk cannot read this turn');
      },
    };
    const errors: string[] = [];
    const passes = async () => {
      for (let n = 1; n <= MAX_ATTEMPTS; n++) {
        await runDeskQueue(t.db, business, {
          desk: broken,
          now,
          onError: (error) => errors.push((error as Error).name),
        });
        later(RETRY_BASE_MS * 2 ** (n - 1));
      }
    };

    await passes();
    expect(await queueRow(lead.turnId)).toMatchObject({ status: 'failed', attempts: MAX_ATTEMPTS });
    expect(errors.at(-1)).toBe('TypeError');
    expect((await storedFor(lead.partyId)).file.waits).toMatchObject([
      { turnIds: [lead.turnId], handedAt: null },
      null,
    ]);

    // D takes the stale burst over, is handed A's burst every time, and gives up too.
    const stuck = await writesIn(phone, 'Hello?');
    later(QUIET_MS);
    await passes();
    expect(await queueRow(stuck.turnId)).toMatchObject({ status: 'failed', attempts: MAX_ATTEMPTS });
    expect(handed.slice(MAX_ATTEMPTS)).toEqual(Array(MAX_ATTEMPTS).fill([lead.turnId]));
    expect((await storedFor(lead.partyId)).file.waits).toEqual([]);

    later(60_000);
    const next = await writesIn(phone, 'Are you there?');
    later(QUIET_MS);
    const { outcome } = only((await workDeskQueue(t.db, business, deps)).turns);
    expect(outcome).toMatchObject({ outcome: 'handled', turnIds: [next.turnId] });
    expect(only(wiresTo(phone)).body).toMatch(/postcode/);
  });
});

describe('every channel a lead can arrive on', () => {
  // The founder's decision of 18 Nov 2026: a customer's SMS is answered by the desk on SMS, not held for Ben.
  it("answers an SMS by SMS, in the desk's own words, with no card for Ben", async () => {
    const phone = mobile();
    const client = tapModels(["Thanks for getting in touch. What's the postcode for the job?"]);
    const lead = await writesIn(phone, 'My kitchen tap is leaking', 'sms');
    later(QUIET_MS);
    const { outcome } = only((await workDeskQueue(t.db, business, worker(client))).turns);
    expect(outcome).toMatchObject({ outcome: 'handled', result: { decision: 'send', delivered: true } });
    expect(only(wiresTo(phone))).toMatchObject({ channel: 'sms', body: expect.stringMatching(/postcode/) });
    expect((await turnsOf(lead.conversationId)).map((turn) => turn.channel)).toEqual(['sms', 'sms']);
    // The call card a new lead gets is the founder's call decision of 18 Nov 2026 to remove, not this one's.
    expect(
      await t.admin("select reason from exceptions where conversation_id = $1 and reason <> 'call_task'", [
        lead.conversationId,
      ]),
    ).toEqual([]);
  });

  it('answers an email on its thread, at once', async () => {
    const address = `lead-${randomUUID().slice(0, 8)}@example.invalid`;
    const client = tapModels(["Thanks for getting in touch. What's the postcode for the job?"]);
    const emailId = `em_${randomUUID()}`;
    providers.email.inbox.set(emailId, {
      id: emailId,
      from: `Test Lead <${address}>`,
      to: [business.businessEmail],
      subject: 'Leaking tap',
      text: 'Hello, my kitchen tap is leaking. Can you help?',
      html: null,
      headers: {},
      messageId: `<${emailId}@mail.example.invalid>`,
      attachments: [],
    });
    const arrived = await receiveEmail(t.db, business, { emailId }, { email: providers.email, now });
    if (arrived.outcome !== 'recorded') throw new Error(`the email was ${arrived.outcome}`);

    // A letter is not typed in bursts: it does not wait out the quiet window.
    const { outcome } = only((await workDeskQueue(t.db, business, worker(client))).turns);
    expect(outcome).toMatchObject({ outcome: 'handled', result: { delivered: true, channel: 'email' } });
    const sent = only(providers.email.sent.filter((m) => m.to === address));
    expect(sent).toMatchObject({
      subject: 'Re: Leaking tap',
      inReplyTo: `<${emailId}@mail.example.invalid>`,
    });
    expect(sent.text).toMatch(/postcode/);
    // The subject is part of what they wrote.
    const { file } = await storedFor(arrived.partyId);
    expect(file.turns[0]!.body).toBe('Leaking tap\n\nHello, my kitchen tap is leaking. Can you help?');
  });

  it('holds a web form when no WhatsApp window permits the desk reply', async () => {
    const phone = mobile();
    const client = tapModels(["Thanks for getting in touch. What's the postcode for the job?"]);
    const arrived = await receiveForm(
      t.db,
      business,
      { submissionId: randomUUID(), name: 'Test Lead', phone, message: 'My kitchen tap is leaking' },
      { now },
    );
    if (arrived.outcome !== 'recorded') throw new Error(`the form was ${arrived.outcome}`);
    const { outcome } = only((await workDeskQueue(t.db, business, worker(client))).turns);
    expect(outcome).toMatchObject({ outcome: 'handled', result: { delivered: false, channel: null } });
    expect(wiresTo(phone)).toEqual([]);
    const { file } = await storedFor(arrived.partyId);
    expect(file.turns[0]).toMatchObject({ kind: 'form', channel: 'form' });
    expect(file.parties[0]!.channels.map((c) => c.kind)).toEqual(['form', 'sms']);
  });

  // HAO-1997: the reminder offer needs the enquiry routed to a job by the desk itself, never by a test.
  it('routes a web enquiry to the job the desk opened from it', async () => {
    const client = tapModels(["Thanks for getting in touch. What's the postcode for the job?"]);
    const arrived = await receiveForm(
      t.db,
      business,
      {
        submissionId: randomUUID(),
        name: 'Test Lead',
        phone: mobile(),
        message: 'My kitchen tap is leaking',
      },
      { now },
    );
    if (arrived.outcome !== 'recorded') throw new Error(`the form was ${arrived.outcome}`);
    await workDeskQueue(t.db, business, worker(client));
    const { jobId } = await storedFor(arrived.partyId);
    const [turn] = await t.admin<{ job_id: string | null }>(`select job_id from turns where id = $1`, [
      arrived.turnId,
    ]);
    expect(turn?.job_id).toBe(jobId);
  });
});

describe('who the desk does not answer', () => {
  it('opens nothing and sends nothing when a handyman writes in', async () => {
    const client = tapModels(['Thanks.']);
    const arrived = await writesIn(business.contractorPhone, 'Running ten minutes late');
    later(QUIET_MS);
    const { outcome } = only((await workDeskQueue(t.db, business, worker(client))).turns);
    expect(outcome).toEqual({ outcome: 'skipped', reason: 'not_a_customer' });
    expect(wiresTo(business.contractorPhone)).toEqual([]);
    expect(client.calls.map((call) => call.role)).toEqual(['router']);
    expect(await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, arrived.partyId))).toBeNull();
    expect(await queueRow(arrived.turnId)).toMatchObject({ status: 'delivered' });
  });

  it('stays silent when a customer says stop, and asks nothing of Ben', async () => {
    const phone = mobile();
    const client = tapModels(['Thanks.']);
    const stop = await writesIn(phone, 'STOP');
    expect(stop.optOut).toBe('all');
    later(QUIET_MS);
    const { outcome } = only((await workDeskQueue(t.db, business, worker(client))).turns);
    expect(outcome).toMatchObject({ outcome: 'skipped', reason: 'communication_held' });
    expect(wiresTo(phone)).toEqual([]);
    expect(client.calls).toEqual([]);
    expect(await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, stop.partyId))).toBeNull();
    // The owner's approved plan: a sure opt-out is honoured at once, with no card.
    const cards = await withBusiness(t.db, business, listOpenExceptions);
    expect(cards.filter((card) => card.conversationId === stop.conversationId)).toEqual([]);
  });

  it('composes nothing while a person holds the customer', async () => {
    const phone = mobile();
    const client = tapModels(["Thanks. What's the postcode for the job?", 'Thanks for that.']);
    const lead = await writesIn(phone, 'My kitchen tap is leaking');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, worker(client));
    expect(wiresTo(phone)).toHaveLength(1);

    const operator = partyActor(business.parties.operator);
    await withBusiness(t.db, business, (scope) =>
      setConversationControl(scope, { conversationId: lead.conversationId, control: 'human', by: operator }),
    );
    later(60_000);
    await writesIn(phone, 'NG9 2AB');
    later(QUIET_MS);
    const { outcome } = only((await workDeskQueue(t.db, business, worker(client))).turns);
    expect(outcome).toMatchObject({ outcome: 'handled', result: { decision: 'none', delivered: false } });
    expect(wiresTo(phone)).toHaveLength(1);
    expect(client.calls.filter((c) => c.role === 'composer')).toHaveLength(1);
    const { file } = await storedFor(lead.partyId);
    expect(file.parties[0]!.control).toMatchObject({ approver: operator });
    // The customer's turn is still on the record for the person reading the thread.
    expect(file.turns.at(-1)).toMatchObject({ direction: 'inbound', body: 'NG9 2AB' });
  });

  it('knows a lead has already rung, from the call on the record (ruling 259)', async () => {
    const phone = mobile();
    const client = tapModels(["Thanks. What's the postcode for the job?"]);
    const callSid = `CA${randomUUID().replaceAll('-', '')}`;
    const deps = { publicBaseUrl: 'https://api.handy.example.invalid', providers, now };
    await setTestSetting(t.db, business, 'call.ben_e164', '+441632960811');
    await beginInboundCall(t.db, business, { callSid, from: phone, to: business.businessPhone }, deps);
    const [bridge] = await t.admin<{ id: string }>(
      'select id from bridge_calls where business_id=$1 and parent_call_sid=$2',
      [business.businessId, callSid],
    );
    await onBridgeAccepted(t.db, business, bridge!.id, '1', deps);
    await onInboundDialEnded(
      t.db,
      business,
      bridge!.id,
      'business',
      {
        dialStatus: 'completed',
        dialCallSid: null,
        durationSeconds: 30,
      },
      deps,
    );
    // The bridge queues its initial turn and its completion; neither is a chat reply. Both wait for
    // the call's words, as an answered call with none still gets a follow-up (30 Nov 2026).
    const pass = await workDeskQueue(t.db, business, worker(client));
    expect(pass.turns).toHaveLength(2);
    for (const turn of pass.turns) expect(turn.outcome).toMatchObject({ outcome: 'waiting' });
    expect(wiresTo(phone)).toEqual([]);

    later(60_000);
    const lead = await writesIn(phone, 'I rang earlier about my kitchen tap, it is leaking');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, worker(client));
    const { file } = await storedFor(lead.partyId);
    expect(file.parties[0]!.alreadyRung).toBe(true);
    expect(wiresTo(phone)).toHaveLength(1);
    // Their message has been answered, so the wait running out sends nothing more.
    later(TRANSCRIPT_WAIT_MS);
    await workDeskQueue(t.db, business, worker(client));
    expect(wiresTo(phone)).toHaveLength(1);
  });
  it('lands a call made while a pass holds the caller’s burst once that pass is done', async () => {
    const phone = mobile();
    const client = tapModels(['Thanks. Is it a mixer tap or two separate taps?']);
    const lead = await writesIn(phone, 'My kitchen tap is leaking.');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, worker(client));

    later(60_000);
    await writesIn(phone, "It's a mixer");
    later(QUIET_MS);
    const real = deskFor(t.db, business, worker(client));
    let inside!: () => void;
    const reached = new Promise<void>((resolve) => (inside = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const holding: DeskLike = {
      clockPass: (file) => real.clockPass(file),
      handleTurn: async (file, turn, opts) => {
        inside();
        await released;
        return real.handleTurn(file, turn, opts);
      },
    };
    const first = runDeskQueue(t.db, business, { desk: holding, now });
    await reached;

    const call = await recordCallStatus(
      t.db,
      business,
      {
        providerCallId: `CA${randomUUID().replaceAll('-', '')}`,
        direction: 'inbound',
        from: phone,
        to: business.businessPhone,
        status: 'no_answer',
      },
      { now },
    );
    if (call.outcome !== 'recorded') throw new Error(`the call was ${call.outcome}`);
    expect(only((await workDeskQueue(t.db, business, worker(client))).turns).outcome).toMatchObject({
      outcome: 'waiting',
    });

    release();
    expect(only((await first).turns).outcome).toMatchObject({ outcome: 'handled' });
    later(QUIET_MS);
    expect(only((await workDeskQueue(t.db, business, worker(client))).turns).outcome).toEqual({
      outcome: 'skipped',
      reason: 'call',
    });
    const { file } = await storedFor(lead.partyId);
    expect(file.turns.at(-1)).toMatchObject({ channel: 'call' });
  });
});

// C04/C06: the completed-job button reaches the desk even with another live visit.
it('scopes a repeat at the Handy desk after proving the sender, without inheriting a price', async () => {
  await withBusiness(t.db, business, async (scope) => {
    const [source] = await scope.tx
      .select({ stage: schema.jobs.stage })
      .from(schema.jobs)
      .where(eq(schema.jobs.id, business.jobId));
    await scope.tx.update(schema.jobs).set({ stage: 'closed' }).where(eq(schema.jobs.id, business.jobId));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: DESK_INTAKE,
      subjectId: business.jobId,
      payload: { from: source!.stage, to: 'closed' },
      idempotencyKey: 'test:rebooking:closed',
      jobId: business.jobId,
    });
  });
  const liveJobId = await addTestJob(t.db, business, {
    customerPartyId: business.parties.customer,
    skills: ['tap'],
  });
  await withBusiness(t.db, business, async (scope) => {
    const operator = await loadPrincipal(scope, business.parties.operator);
    await assignByOperator(
      scope,
      { jobId: liveJobId, contractorPartyId: business.parties.contractor, by: operator! },
      now(),
    );
    await scope.tx.update(schema.jobs).set({ stage: 'scheduled' }).where(eq(schema.jobs.id, liveJobId));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: DESK_INTAKE,
      subjectId: liveJobId,
      payload: { from: 'scoping', to: 'scheduled' },
      idempotencyKey: 'test:repeat:other-live',
      jobId: liveJobId,
    });
  });
  const lead = await writesIn(
    business.customerPhone,
    `${bookAgainMessage(business.jobId, 'Sam')}a new shelf in the hall`,
  );
  const [inbound] = await t.admin('select job_id from turns where id = $1', [lead.turnId]);
  expect(inbound).toMatchObject({ job_id: null });
  later(QUIET_MS);
  const client = tapModels(["Thanks. What's the postcode for the new job?"]);
  const processed = (await workDeskQueue(t.db, business, worker(client))).turns.find(
    (turn) => turn.turnId === lead.turnId,
  )!;
  expect(processed.outcome.outcome).toBe('handled');
  const held = await storedFor(business.parties.customer);
  expect(held.jobId).not.toBe(business.jobId);
  expect(held.jobId).not.toBe(liveJobId);
  const [repeat] = await t.admin('select property_id, scope from jobs where id = $1', [held.jobId]);
  expect(repeat).toMatchObject({ property_id: business.propertyId, scope: { repeatJobId: business.jobId } });
  expect(await t.admin('select id from quotes where job_id = $1', [held.jobId])).toEqual([]);
  expect(wiresTo(business.customerPhone).at(-1)).toMatchObject({ from: business.businessPhone });
});

describe('a "Book again" from a customer whose other work is going', () => {
  /** A job of the customer's, closed: the completed work a "Book again" names. */
  async function closedJobOf(customerPartyId: string): Promise<string> {
    const jobId = await addTestJob(t.db, business, { customerPartyId, skills: ['tap'] });
    await withBusiness(t.db, business, async (scope) => {
      const [job] = await scope.tx
        .select({ stage: schema.jobs.stage })
        .from(schema.jobs)
        .where(eq(schema.jobs.id, jobId));
      await scope.tx.update(schema.jobs).set({ stage: 'closed' }).where(eq(schema.jobs.id, jobId));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: DESK_INTAKE,
        subjectId: jobId,
        payload: { from: job!.stage, to: 'closed' },
        idempotencyKey: `test:repeat:closed:${jobId}`,
        jobId,
      });
    });
    return jobId;
  }

  /** The job booked with the seeded handyman: a live visit of his. */
  async function bookWithHandyman(jobId: string): Promise<void> {
    await withBusiness(t.db, business, async (scope) => {
      const operator = await loadPrincipal(scope, business.parties.operator);
      await assignByOperator(
        scope,
        { jobId, contractorPartyId: business.parties.contractor, by: operator! },
        now(),
      );
      const [job] = await scope.tx
        .select({ stage: schema.jobs.stage })
        .from(schema.jobs)
        .where(eq(schema.jobs.id, jobId));
      await scope.tx.update(schema.jobs).set({ stage: 'scheduled' }).where(eq(schema.jobs.id, jobId));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: DESK_INTAKE,
        subjectId: jobId,
        payload: { from: job!.stage, to: 'scheduled' },
        idempotencyKey: `test:repeat:scheduled:${jobId}`,
        jobId,
      });
    });
  }

  const turnJob = async (turnId: string) =>
    (await t.admin<{ job_id: string | null }>('select job_id from turns where id = $1', [turnId]))[0]!.job_id;

  /** The customer's first enquiry, answered, then its desk file closed. Returns its job. */
  async function enquiredAndClosed(partyId: string): Promise<string> {
    const opened = await storedFor(partyId);
    expect(setStage(opened.file, 'done', 'the enquiry was booked').ok).toBe(true);
    await withBusiness(t.db, business, (scope) => saveCaseFile(scope, opened, { by: DESK_INTAKE }));
    return opened.jobId!;
  }

  it('is held for Ben, not routed to the handyman, while the live job’s desk file is open', async () => {
    const phone = mobile();
    const client = tapModels(["Thanks. What's the postcode for the job?"]);
    const first = await writesIn(phone, 'My kitchen tap is leaking');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, worker(client));
    const { jobId: liveJobId } = await storedFor(first.partyId);
    await bookWithHandyman(liveJobId!);
    const source = await closedJobOf(first.partyId);

    later(60_000);
    const repeat = await writesIn(phone, `${bookAgainMessage(source, 'Sam')}the bathroom tap is leaking`);
    later(QUIET_MS);
    const { outcome } = only(
      (await workDeskQueue(t.db, business, worker(client))).turns.filter(
        (turn) => turn.turnId === repeat.turnId,
      ),
    );
    expect(outcome).toMatchObject({ outcome: 'held_for_job', turnIds: [repeat.turnId] });
    expect(outcome.outcome === 'held_for_job' && outcome.jobIds).toContain(liveJobId);
    expect(await turnJob(repeat.turnId)).toBeNull();
    const { file, jobId } = await storedFor(first.partyId);
    expect(jobId).toBe(liveJobId);
    expect(file.turns.some((turn) => turn.id === repeat.turnId)).toBe(false);
  });

  it('reads an email whose subject is the request as a repeat, not as the live job’s', async () => {
    const address = `repeat-${randomUUID().slice(0, 8)}@example.invalid`;
    const client = tapModels(['Thanks. What would you like done this time?']);
    const email = async (subject: string, text: string) => {
      const emailId = `em_${randomUUID()}`;
      providers.email.inbox.set(emailId, {
        id: emailId,
        from: `Test Repeat <${address}>`,
        to: [business.businessEmail],
        subject,
        text,
        html: null,
        headers: {},
        messageId: `<${emailId}@mail.example.invalid>`,
        attachments: [],
      });
      const arrived = await receiveEmail(t.db, business, { emailId }, { email: providers.email, now });
      if (arrived.outcome !== 'recorded') throw new Error(`the email was ${arrived.outcome}`);
      return arrived;
    };
    const first = await email('Leaking tap', 'Hello, my kitchen tap is leaking.');
    await workDeskQueue(t.db, business, worker(client));
    const liveJobId = await enquiredAndClosed(first.partyId);
    await bookWithHandyman(liveJobId);
    const source = await closedJobOf(first.partyId);

    later(60_000);
    const repeat = await email(`Book again with Sam (job ${source})`, 'What I need doing: a new shelf.');
    expect(await t.admin('select job_id from turns where id = $1', [repeat.turnId])).toEqual([
      { job_id: null },
    ]);
    const { outcome } = only(
      (await workDeskQueue(t.db, business, worker(client))).turns.filter(
        (turn) => turn.turnId === repeat.turnId,
      ),
    );
    expect(outcome.outcome).toBe('handled');
    const { jobId } = await storedFor(first.partyId);
    expect(jobId).not.toBe(liveJobId);
    const [opened] = await t.admin('select property_id, scope from jobs where id = $1', [jobId]);
    const [previous] = await t.admin('select property_id from jobs where id = $1', [source]);
    expect(opened).toMatchObject({ property_id: previous!.property_id, scope: { repeatJobId: source } });
  });

  it('opens only an ordinary enquiry from the web form, which proves nothing of who sent it', async () => {
    const phone = mobile();
    const client = tapModels(['Thanks. What would you like done this time?']);
    const first = await writesIn(phone, 'My kitchen tap is leaking');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, worker(client));
    await enquiredAndClosed(first.partyId);
    const source = await closedJobOf(first.partyId);

    later(60_000);
    const form = await receiveForm(
      t.db,
      business,
      { submissionId: randomUUID(), phone, message: bookAgainMessage(source, null), postcode: 'NG1 1AA' },
      { now },
    );
    if (form.outcome !== 'recorded') throw new Error(`the form was ${form.outcome}`);
    const { outcome } = only(
      (await workDeskQueue(t.db, business, worker(client))).turns.filter(
        (turn) => turn.turnId === form.turnId,
      ),
    );
    expect(outcome.outcome).toBe('handled');
    const { jobId, file } = await storedFor(first.partyId);
    const [opened] = await t.admin('select property_id, scope from jobs where id = $1', [jobId]);
    expect(opened).toEqual({ property_id: null, scope: {} });
    // The reference stays on the conversation, for the desk to confirm on a channel that proves her.
    expect(file.turns.find((turn) => turn.id === form.turnId)?.body).toContain(source);
  });

  it('opens the repeat from the one Book again message, and routes what follows as before', async () => {
    const phone = mobile();
    const client = tapModels(['Thanks. When would suit you?']);
    const first = await writesIn(phone, 'My kitchen tap is leaking');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, worker(client));
    const liveJobId = await enquiredAndClosed(first.partyId);
    await bookWithHandyman(liveJobId);
    const source = await closedJobOf(first.partyId);

    later(60_000);
    const repeat = await writesIn(phone, `${bookAgainMessage(source, 'Sam')}the bathroom tap is leaking`);
    expect(await turnJob(repeat.turnId)).toBeNull();
    later(QUIET_MS);
    const { outcome } = only(
      (await workDeskQueue(t.db, business, worker(client))).turns.filter(
        (turn) => turn.turnId === repeat.turnId,
      ),
    );
    expect(outcome.outcome).toBe('handled');
    const { jobId: repeatJobId, file } = await storedFor(first.partyId);
    expect(repeatJobId).not.toBe(liveJobId);
    expect(await t.admin('select scope from jobs where id = $1', [repeatJobId])).toEqual([
      { scope: { repeatJobId: source } },
    ]);
    expect(await turnJob(repeat.turnId)).toBe(repeatJobId);
    expect(file.turns.find((turn) => turn.id === repeat.turnId)?.body).toContain(
      'the bathroom tap is leaking',
    );

    later(60_000);
    const late = await writesIn(phone, 'He is running late, can he come at 3?');
    expect(await turnJob(late.turnId)).toBeNull();
    later(QUIET_MS);
    const { outcome: routed } = only(
      (await workDeskQueue(t.db, business, worker(client))).turns.filter(
        (turn) => turn.turnId === late.turnId,
      ),
    );
    expect(routed).toMatchObject({ outcome: 'routed', contractorPartyId: business.parties.contractor });
  });

  it('never moves her real messages off a live visit for a web form that starts with the words', async () => {
    const phone = mobile();
    const client = tapModels(['Thanks. What would you like done this time?']);
    const first = await writesIn(phone, 'My kitchen tap is leaking');
    later(QUIET_MS);
    await workDeskQueue(t.db, business, worker(client));
    const liveJobId = await enquiredAndClosed(first.partyId);
    await bookWithHandyman(liveJobId);
    const source = await closedJobOf(first.partyId);

    later(60_000);
    const form = await receiveForm(
      t.db,
      business,
      { submissionId: randomUUID(), phone, message: bookAgainMessage(source, null), postcode: 'NG1 1AA' },
      { now },
    );
    if (form.outcome !== 'recorded') throw new Error(`the form was ${form.outcome}`);
    later(60_000);
    const late = await writesIn(phone, 'He is running late, can he come at 3?');
    expect(await turnJob(late.turnId)).toBeNull();
    later(QUIET_MS);
    const { outcome } = only(
      (await workDeskQueue(t.db, business, worker(client))).turns.filter(
        (turn) => turn.turnId === late.turnId,
      ),
    );
    expect(outcome).toMatchObject({ outcome: 'routed', contractorPartyId: business.parties.contractor });
  });
});

// Golden scenarios 116 and 162 replay October 2026 under a policy that ended on 31 Dec 2026. With the
// lead agent off, the scoping lane looks the question up and the composer's guards check the words it
// cites, both through the desk's own knowledge-base reader, which must read on the desk's clock.
describe("the desk's own knowledge base, with the lead agent off", () => {
  it("says the insurance cover current on the desk's day when the computer's date is past the policy", async () => {
    // The scoping lane keeps no fact with a £ figure from the knowledge base, so this policy names its
    // covers without amounts.
    const limits = ["public liability and employers' liability"];
    await approveInsurance(t.db, business, { ...GOLDEN_INSURANCE_POLICY, limits }, now());
    const insured =
      "Yes, we're fully insured: public liability and employers' liability, underwritten by AXA, and everyone we send is DBS checked.";
    vi.useFakeTimers({ toFake: ['Date'] });
    onTestFinished(() => void vi.useRealTimers());
    vi.setSystemTime(new Date('2027-01-04T09:00:00Z'));
    const phone = mobile();
    const reply = `Hi, thanks for getting in touch. ${insured} What's the postcode for the job?`;
    const client = tapModels([reply], {
      specialist: ({ system, user }) =>
        system.includes('Scoping specialist')
          ? scopingReading({
              facts: [{ key: 'job_type', value: TAP }],
              answeredSubjects: ['job'],
              knowledgeQuestion: 'are you insured?',
            })
          : { id: user.includes('id insurance') ? 'insurance' : null },
      composer: () => composerWrites(reply, { kbIds: ['insurance'] }),
    });
    await writesIn(phone, 'My kitchen tap is leaking. Are you insured?');
    later(QUIET_MS);
    only((await workDeskQueue(t.db, business, worker(client))).turns);
    const composed = only(client.calls.filter((call) => call.role === 'composer'));
    expect(composed.user).toContain('cite knowledge-base id insurance in kbIds');
    expect(composed.user).toContain(insured);
    // The guards passed the cited words against the same reader's row, so they reached the customer.
    expect(wiresTo(phone)[0]?.body).toBe(`Hi, thanks for getting in touch. ${insured}`);
  });
});
