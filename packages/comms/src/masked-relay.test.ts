/**
 * The masked relay (TECHNICAL-DECISIONS 10; PRD requirement 18, non-negotiable 6): a text or a call
 * to a job's pool number from its customer or its handyman reaches the other side from the same
 * number, and is on the job. Fakes only: the embedded database, invented people, Ofcom drama numbers
 * and the in-memory providers. Nothing is bought, dialled or sent.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type Database, type Transaction } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { openEnquiryJob } from '@handy-os/desk';
import { priceTestJob } from '@handy-os/quoting/testing';
import { addIdentifier, createParty, loadPrincipal } from '@handy-os/identity';
import { beginInboundCall, placeAssignedCall, onAssigneeAnswered, onAssigneeStatus } from './call-bridge';
import { sendMessage, deliveryReported } from './gate';
import { closeMaskedSession } from './masked-sessions';
import { receiveMessage } from './inbound';
import { recordClassifiedOptOut } from './classified-opt-out';
import {
  beginMaskedCall,
  endJobMaskedSession,
  maskedCallNotice,
  openJobMaskedSession,
  relayMaskedTurn,
} from './masked-relay';
import { maskedSessionForJob, openMaskedSession } from './masked-sessions';
import { sendHandymanMessage } from './handyman-thread';
import { createFakeVoiceProvider } from './providers/voice-fakes';
import { and, eq, isNull } from 'drizzle-orm';
import { poolLineFor, poolLineOf } from './pool-lines';
import { createFakeProviders, type FakeProviders } from './providers/fakes';
import { setTestSetting } from './test-settings';

const TEST = systemActor('test');
/** Drama-range mobiles, more than the live jobs the seeded handyman holds here. */
const POOL = Array.from({ length: 20 }, (_, i) => `+4477009009${String(50 + i)}`);
const BASE = 'https://api.handy.invalid';
const assignedVoice = createFakeVoiceProvider();

let t: TestDatabase;
let seeded: SeededBusinesses;
let providers: FakeProviders;
const now = new Date();
let serial = 300;
const mobile = () => `+447700900${serial++}`;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  providers = createFakeProviders();
  await setTestSetting(t.db, seeded.first, 'call.pool_numbers', POOL, now);
});
afterAll(() => t.close());

const business = () => seeded.first;
const handyman = () => business().parties.contractor;
const inFirst = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, business(), work);

/** A customer with her own mobile, a job placed with the seeded handyman, and the job's masked session. */
async function placedJob() {
  const phone = mobile();
  return inFirst(async (scope) => {
    const partyId = await createParty(scope, {
      displayName: 'Robin Ashdown',
      createdFrom: 'staff',
      by: TEST,
    });
    await addIdentifier(scope, {
      partyId,
      address: { kind: 'phone_e164', value: phone },
      source: 'staff',
      by: TEST,
    });
    const { jobId } = await openEnquiryJob(scope, { customerPartyId: partyId, by: TEST });
    const assignmentId = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id: assignmentId,
      businessId: scope.businessId,
      jobId,
      contractorPartyId: handyman(),
      role: 'lead',
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: TEST,
      subjectId: assignmentId,
      payload: { jobId, contractorPartyId: handyman(), role: 'lead' },
      idempotencyKey: `test:assignment:${assignmentId}`,
      jobId,
    });
    const session = await openJobMaskedSession(
      scope,
      { jobId, contractorPartyId: handyman(), by: TEST },
      now,
    );
    return { partyId, phone, jobId, session: session! };
  });
}

const text = (from: string, to: string, body: string) =>
  receiveMessage(
    t.db,
    business(),
    { channel: 'sms', from, to, body, providerMessageId: `SM${randomUUID().replace(/-/g, '')}` },
    { now: () => now },
  );

const relayJobs = (turnId: string) =>
  t.admin<{ type: string }>(`select type from queue.jobs where payload->>'turnId' = $1`, [turnId]);

const turnOf = async (turnId: string) =>
  (await t.admin<{ job_id: string | null }>(`select job_id from turns where id = $1`, [turnId]))[0]!;

describe('a job placed with a handyman gets its masked number', () => {
  it('opens on the number the customer was already shown for the job, and his texts leave from it', async () => {
    const job = await placedJob();
    expect(job.session.poolNumber).toBe(poolLineOf(POOL, job.jobId));
    expect(await inFirst((scope) => poolLineFor(scope, job.jobId))).toBe(job.session.poolNumber);
  });

  it('with an empty pool opens nothing, and the job is not masked', async () => {
    const other = seeded.second;
    const session = await withBusiness(t.db, other, (scope) =>
      openJobMaskedSession(
        scope,
        { jobId: other.jobId, contractorPartyId: other.parties.contractor, by: TEST },
        now,
      ),
    );
    expect(session).toBeNull();
  });
});

describe('masked SMS needs a live session', () => {
  it.each(['full', 'empty', 'closed'] as const)(
    'refuses both senders and WhatsApp fallbacks when the session is %s',
    async (state) => {
      const pool = ['+447700900990'];
      await setTestSetting(t.db, business(), 'call.pool_numbers', state === 'empty' ? [] : pool, now);
      let holder: Awaited<ReturnType<typeof placedJob>> | undefined;
      let job: Awaited<ReturnType<typeof placedJob>> | undefined;
      try {
        if (state === 'full') holder = await placedJob();
        job = await placedJob();
        if (state === 'closed')
          await inFirst((scope) =>
            closeMaskedSession(scope, { jobId: job!.jobId, reason: 'released', by: TEST }, now),
          );
        expect(await inFirst((scope) => maskedSessionForJob(scope, job!.jobId, now))).toBeNull();
        if (state === 'full')
          expect(
            await t.admin('select reason from exceptions where job_id = $1', [job.jobId]),
          ).toContainEqual({ reason: 'masked_pool_full' });
        const before = providers.messaging.sent.length;
        for (const sender of ['contractor.message', 'system.masked_relay'] as const) {
          const result = await sendMessage(
            t.db,
            business(),
            {
              sender,
              approver:
                sender === 'contractor.message' ? partyActor(handyman()) : systemActor('masked_relay'),
              toPartyId: sender === 'contractor.message' ? job.partyId : handyman(),
              channel: 'sms',
              body: 'Running ten minutes late.',
              jobId: job.jobId,
              idempotencyKey: randomUUID(),
            },
            { providers, now: () => now },
          );
          expect(result).toMatchObject({ outcome: 'refused', reason: 'not_permitted' });
        }
        expect(providers.messaging.sent.length).toBe(before);
        await receiveMessage(
          t.db,
          business(),
          {
            channel: 'whatsapp',
            from: `whatsapp:${job.phone}`,
            to: `whatsapp:${business().businessPhone}`,
            body: 'Hello',
            providerMessageId: randomUUID(),
          },
          { now: () => now },
        );
        const message = {
          sender: 'contractor.message' as const,
          approver: partyActor(handyman()),
          toPartyId: job.partyId,
          channel: 'whatsapp' as const,
          body: 'Running ten minutes late.',
          jobId: job.jobId,
        };
        const sent = await sendMessage(
          t.db,
          business(),
          { ...message, idempotencyKey: randomUUID() },
          { providers, now: () => now },
        );
        expect(sent.outcome).toBe('sent');
        if (sent.outcome !== 'sent') throw new Error('expected WhatsApp');
        expect(
          await deliveryReported(
            t.db,
            business(),
            { deliveryId: sent.deliveryId!, status: 'failed', code: 63003 },
            { providers, now: () => now },
          ),
        ).toMatchObject({ outcome: 'failed' });
        providers.messaging.failNext('whatsapp', job.phone, 63003);
        expect(
          await sendMessage(
            t.db,
            business(),
            { ...message, idempotencyKey: randomUUID() },
            { providers, now: () => now },
          ),
        ).toMatchObject({ outcome: 'failed' });
        expect(providers.messaging.sent.slice(before).every((wire) => wire.channel === 'whatsapp')).toBe(
          true,
        );
      } finally {
        for (const placed of [holder, job])
          if (placed)
            await inFirst((scope) =>
              closeMaskedSession(scope, { jobId: placed.jobId, reason: 'released', by: TEST }, now),
            );
        await setTestSetting(t.db, business(), 'call.pool_numbers', POOL, now);
      }
    },
  );
});

describe('assigned calls require their live session', () => {
  it('refuses an app call and thread SMS when the pool is full, and routes an unmatched callback to Ben', async () => {
    const pool = '+447700900991';
    await setTestSetting(t.db, business(), 'call.pool_numbers', [pool], now);
    const first = await placedJob();
    const second = await placedJob();
    const voice = createFakeVoiceProvider();
    const principal = (await inFirst((scope) => loadPrincipal(scope, handyman())))!;
    const deps = { voice, publicBaseUrl: BASE, now: () => now };
    try {
      await setTestSetting(t.db, business(), 'call.ben_e164', '+447700900992', now);
      await inFirst(async (scope) => {
        await priceTestJob(scope, second.jobId);
        const id = randomUUID();
        await scope.tx.insert(schema.offers).values({
          id,
          businessId: scope.businessId,
          jobId: second.jobId,
          contractorPartyId: handyman(),
          rank: 1,
          response: 'accepted',
          respondedAt: now,
          expiresAt: new Date(now.getTime() + 1800000),
        });
        await appendEvent(scope, {
          type: 'offer.made',
          actor: TEST,
          subjectId: id,
          payload: { jobId: second.jobId, contractorPartyId: handyman(), rank: 1 },
          idempotencyKey: randomUUID(),
          jobId: second.jobId,
        });
        const [assignment] = await scope.tx
          .update(schema.assignments)
          .set({ offerId: id })
          .where(
            and(
              eq(schema.assignments.businessId, scope.businessId),
              eq(schema.assignments.jobId, second.jobId),
            ),
          )
          .returning({ id: schema.assignments.id });
        await appendEvent(scope, {
          type: 'assignment.made',
          actor: TEST,
          subjectId: assignment!.id,
          payload: { jobId: second.jobId, contractorPartyId: handyman(), role: 'lead' },
          idempotencyKey: randomUUID(),
          jobId: second.jobId,
        });
      });
      expect(await placeAssignedCall(t.db, principal, { jobId: second.jobId }, deps)).toMatchObject({
        ok: false,
        reason: 'no_pool_number',
      });
      expect(voice.placed).toEqual([]);
      expect(
        await sendHandymanMessage(
          t.db,
          business(),
          {
            jobId: second.jobId,
            contractorPartyId: handyman(),
            text: 'On my way.',
            idempotencyKey: randomUUID(),
          },
          { providers, now: () => now },
        ),
      ).toMatchObject({ outcome: 'blocked' });
      const callback = await beginInboundCall(
        t.db,
        business(),
        { callSid: randomUUID(), from: second.phone, to: pool },
        deps,
      );
      expect(callback).not.toContain(business().contractorPhone);
      expect(callback).toContain('+447700900992');
      const matched = await beginInboundCall(
        t.db,
        business(),
        { callSid: randomUUID(), from: first.phone, to: pool },
        deps,
      );
      expect(matched).toContain(business().contractorPhone);
      expect(matched).toContain(`callerId="${pool}"`);
    } finally {
      for (const job of [first, second])
        await inFirst((scope) =>
          closeMaskedSession(scope, { jobId: job.jobId, reason: 'released', by: TEST }, now),
        );
      await setTestSetting(t.db, business(), 'call.pool_numbers', POOL, now);
      await setTestSetting(t.db, business(), 'call.ben_e164', '', now);
    }
  });

  it.each([false, true])(
    'refuses the customer dial after the session ends, repeated callback: %s',
    async (retry) => {
      const job = await placedJob();
      const principal = (await inFirst((scope) => loadPrincipal(scope, handyman())))!;
      const deps = { voice: assignedVoice, publicBaseUrl: BASE, now: () => now };
      const call = await placeAssignedCall(t.db, principal, { jobId: job.jobId }, deps);
      if (!call.ok) throw new Error(`call refused: ${call.reason}`);
      const answer = { answeredBy: 'human', callSid: null };
      if (retry)
        expect(await onAssigneeAnswered(t.db, business(), call.bridgeId, answer, deps)).toContain('<Dial');
      await inFirst((scope) =>
        closeMaskedSession(scope, { jobId: job.jobId, reason: 'released', by: TEST }, now),
      );
      expect(await onAssigneeAnswered(t.db, business(), call.bridgeId, answer, deps)).toContain('<Hangup/>');
      await onAssigneeStatus(
        t.db,
        business(),
        call.bridgeId,
        { callStatus: 'completed', callSid: null, durationSeconds: null },
        deps,
      );
    },
  );
});

const afterTransaction = (number: number, change: () => Promise<void>): Database => {
  let count = 0;
  return new Proxy(t.db, {
    get(db, key) {
      if (key !== 'transaction') {
        const value: unknown = Reflect.get(db, key);
        return typeof value === 'function' ? value.bind(db) : value;
      }
      return async (work: (tx: Transaction) => Promise<unknown>) => {
        const current = ++count;
        const result = await db.transaction(work);
        if (current === number) await change();
        return result;
      };
    },
  });
};

describe('relay authority follows the live session', () => {
  it.each([1, 2])(
    'does not send to the former handyman when reassigned after transaction %s',
    async (boundary) => {
      const job = await placedJob();
      const incoming = await text(job.phone, job.session.poolNumber, 'Please use the side entrance.');
      if (incoming.outcome !== 'recorded') throw new Error('expected inbound');
      const before = providers.messaging.sent.length;
      const db = afterTransaction(boundary, async () => {
        await inFirst(async (scope) => {
          await scope.tx
            .select({ id: schema.jobs.id })
            .from(schema.jobs)
            .where(eq(schema.jobs.id, job.jobId))
            .for('no key update');
          const [old] = await scope.tx
            .update(schema.assignments)
            .set({ releasedAt: now, releasedReason: 'reassigned' })
            .where(
              and(
                eq(schema.assignments.businessId, scope.businessId),
                eq(schema.assignments.jobId, job.jobId),
                isNull(schema.assignments.releasedAt),
              ),
            )
            .returning({ id: schema.assignments.id });
          await appendEvent(scope, {
            type: 'assignment.released',
            actor: TEST,
            subjectId: old!.id,
            payload: {},
            idempotencyKey: randomUUID(),
            jobId: job.jobId,
          });
          await closeMaskedSession(scope, { jobId: job.jobId, reason: 'released', by: TEST }, now);
          const next = await createParty(scope, {
            displayName: 'Invented Replacement',
            createdFrom: 'staff',
            by: TEST,
          });
          await addIdentifier(scope, {
            partyId: next,
            address: { kind: 'phone_e164', value: mobile() },
            source: 'staff',
            by: TEST,
          });
          const id = randomUUID();
          await scope.tx.insert(schema.assignments).values({
            id,
            businessId: scope.businessId,
            jobId: job.jobId,
            contractorPartyId: next,
            role: 'lead',
          });
          await appendEvent(scope, {
            type: 'assignment.made',
            actor: TEST,
            subjectId: id,
            payload: { jobId: job.jobId, contractorPartyId: next, role: 'lead' },
            idempotencyKey: randomUUID(),
            jobId: job.jobId,
          });
          await openMaskedSession(
            scope,
            {
              jobId: job.jobId,
              customerPartyId: job.partyId,
              contractorPartyId: next,
              pool: POOL,
              preferred: job.session.poolNumber,
              by: TEST,
            },
            now,
          );
        });
      });
      const result = await relayMaskedTurn(db, business(), incoming.turnId, { providers, now: () => now });
      expect(result).toMatchObject({
        outcome: 'relayed',
        send: { outcome: boundary === 1 ? 'refused' : 'failed' },
      });
      expect(providers.messaging.sent.length).toBe(before);
    },
  );
});

describe('a text to the masked number (PRD requirement 18)', () => {
  it('from the handyman is on the job and reaches the customer from the same number, never his own', async () => {
    const job = await placedJob();
    const received = await text(
      business().contractorPhone,
      job.session.poolNumber,
      'Running ten minutes late.',
    );
    expect(received).toMatchObject({ outcome: 'recorded', masked: { jobId: job.jobId, from: 'handyman' } });
    if (received.outcome !== 'recorded') return;
    expect(await turnOf(received.turnId)).toEqual({ job_id: job.jobId });
    expect(await relayJobs(received.turnId)).toEqual([{ type: 'masked.relay' }]);

    const relayed = await relayMaskedTurn(t.db, business(), received.turnId, { providers, now: () => now });
    expect(relayed).toMatchObject({
      outcome: 'relayed',
      to: 'customer',
      send: { outcome: 'sent', channel: 'sms' },
    });
    const wire = providers.messaging.sent.filter((m) => m.to === job.phone).at(-1);
    expect(wire).toMatchObject({
      channel: 'sms',
      from: job.session.poolNumber,
      body: 'Running ten minutes late.',
    });
    expect(JSON.stringify(wire)).not.toContain(business().contractorPhone);
    // The words she got are on her conversation, on the job.
    const kept = await t.admin<{ job_id: string; direction: string }>(
      `select job_id, direction from turns where id = $1`,
      [relayed.outcome === 'relayed' && relayed.send.outcome === 'sent' ? relayed.send.turnId : ''],
    );
    expect(kept).toEqual([{ job_id: job.jobId, direction: 'outbound' }]);

    // Handed over again, nothing is sent twice.
    const before = providers.messaging.sent.length;
    await relayMaskedTurn(t.db, business(), received.turnId, { providers, now: () => now });
    expect(providers.messaging.sent.length).toBe(before);
  });

  it('from the customer reaches the handyman’s phone from the same number', async () => {
    const job = await placedJob();
    const received = await text(job.phone, job.session.poolNumber, 'The side gate is open.');
    expect(received).toMatchObject({ outcome: 'recorded', masked: { jobId: job.jobId, from: 'customer' } });
    if (received.outcome !== 'recorded') return;
    const relayed = await relayMaskedTurn(t.db, business(), received.turnId, { providers, now: () => now });
    expect(relayed).toMatchObject({ outcome: 'relayed', to: 'handyman', send: { outcome: 'sent' } });
    const wire = providers.messaging.sent.filter((m) => m.to === business().contractorPhone).at(-1);
    expect(wire).toMatchObject({
      channel: 'sms',
      from: job.session.poolNumber,
      body: 'The side gate is open.',
    });
    expect(JSON.stringify(wire)).not.toContain(job.phone);
  });

  it('that carries the sender’s own number is refused by the gate, and nothing leaves', async () => {
    const job = await placedJob();
    const received = await text(
      business().contractorPhone,
      job.session.poolNumber,
      `Just ring me direct on ${business().contractorPhone}`,
    );
    if (received.outcome !== 'recorded') throw new Error('not recorded');
    const before = providers.messaging.sent.length;
    const relayed = await relayMaskedTurn(t.db, business(), received.turnId, { providers, now: () => now });
    expect(relayed).toMatchObject({
      outcome: 'relayed',
      send: { outcome: 'refused', reason: 'personal_contact' },
    });
    expect(providers.messaging.sent.length).toBe(before);
  });

  it('saying STOP is the customer’s own opt-out, logged on her contact, and is not passed on', async () => {
    const job = await placedJob();
    const received = await text(job.phone, job.session.poolNumber, 'STOP');
    expect(received).toMatchObject({ outcome: 'recorded', optOut: expect.any(String) });
    if (received.outcome !== 'recorded') return;
    expect(await relayJobs(received.turnId)).toEqual([]);
    const consent = await t.admin<{ kind: string; turn: string }>(
      `select kind, recorded_from_turn_id as turn from consents where recorded_from_turn_id = $1`,
      [received.turnId],
    );
    expect(consent).toEqual([{ kind: 'opt_out', turn: received.turnId }]);
  });

  it('from someone outside the session is the business’s, and is relayed to nobody', async () => {
    const job = await placedJob();
    const received = await text(mobile(), job.session.poolNumber, 'Is this the handyman?');
    expect(received).toMatchObject({ outcome: 'recorded' });
    if (received.outcome !== 'recorded') return;
    expect(received.masked).toBeUndefined();
    expect(await turnOf(received.turnId)).toEqual({ job_id: null });
    expect(await relayJobs(received.turnId)).toEqual([]);
  });
});

describe('a call to the masked number (PRD requirement 18)', () => {
  it('from the customer rings the handyman showing the job’s number, recorded, and is on the job', async () => {
    const job = await placedJob();
    const callSid = `CA${randomUUID().replace(/-/g, '')}`;
    const twiml = await beginInboundCall(
      t.db,
      business(),
      { callSid, from: job.phone, to: job.session.poolNumber },
      { publicBaseUrl: BASE, now: () => now },
    );
    expect(twiml).toContain(`callerId="${job.session.poolNumber}"`);
    expect(twiml).toContain(`>${business().contractorPhone}</Number>`);
    expect(twiml).toContain('record="record-from-answer-dual"');
    expect(twiml).toContain(`${BASE}/webhooks/twilio/${business().businessId}/masked-notice`);
    expect(twiml).not.toContain(job.phone);
    const call = await t.admin<{ status: string; job_id: string | null }>(
      `select c.status, tu.job_id from calls c join turns tu on tu.id = c.turn_id where c.provider_call_id = $1`,
      [callSid],
    );
    expect(call).toEqual([{ status: 'ringing', job_id: job.jobId }]);
    expect(await maskedCallNotice(t.db, business())).toContain('<Say');
  });

  it.each(['all_contact', 'call_only'] as const)(
    'from the handyman rings the customer showing the job’s number, unless she asked not to be contacted (%s)',
    async (kind) => {
      const job = await placedJob();
      const twiml = await inFirst((scope) =>
        beginMaskedCall(
          scope,
          {
            callSid: `CA${randomUUID().replace(/-/g, '')}`,
            from: business().contractorPhone,
            to: job.session.poolNumber,
          },
          { publicBaseUrl: BASE, now },
        ),
      );
      expect(twiml).toContain(`callerId="${job.session.poolNumber}"`);
      expect(twiml).toContain(`>${job.phone}</Number>`);
      expect(twiml).not.toContain(business().contractorPhone);

      const withdrawal = await receiveMessage(
        t.db,
        business(),
        {
          channel: 'sms',
          from: job.phone,
          to: job.session.poolNumber,
          body: kind === 'all_contact' ? 'STOP' : 'Text only please',
          providerMessageId: randomUUID(),
        },
        { now: () => now },
      );
      if (withdrawal.outcome !== 'recorded') throw new Error(withdrawal.outcome);
      if (kind === 'call_only')
        await inFirst((scope) =>
          recordClassifiedOptOut(scope, {
            partyId: withdrawal.partyId,
            turnIds: [withdrawal.turnId],
            kind,
            at: now,
          }),
        );
      const refused = await inFirst((scope) =>
        beginMaskedCall(
          scope,
          {
            callSid: `CA${randomUUID().replace(/-/g, '')}`,
            from: business().contractorPhone,
            to: job.session.poolNumber,
          },
          { publicBaseUrl: BASE, now },
        ),
      );
      expect(refused).toContain('<Hangup/>');
      expect(refused).not.toContain('<Dial');
    },
  );

  it('from someone outside the session is the business’s call, not bridged to either side', async () => {
    const job = await placedJob();
    const twiml = await inFirst((scope) =>
      beginMaskedCall(
        scope,
        { callSid: 'CA-stranger', from: mobile(), to: job.session.poolNumber },
        { publicBaseUrl: BASE, now },
      ),
    );
    expect(twiml).toBeNull();
  });
});

describe('when the job is over', () => {
  it('the number relays for the business’s grace, then stops', async () => {
    const job = await placedJob();
    await setTestSetting(t.db, business(), 'call.masked_grace_days', 2, now);
    const ended = await inFirst((scope) => endJobMaskedSession(scope, { jobId: job.jobId, by: TEST }, now));
    expect(ended?.expiresAt?.getTime()).toBe(now.getTime() + 2 * 86_400_000);
    const later = new Date(now.getTime() + 3 * 86_400_000);
    expect(await inFirst((scope) => maskedSessionForJob(scope, job.jobId, later))).toBeNull();
    await setTestSetting(t.db, business(), 'call.masked_grace_days', 14, now);
  });
});
