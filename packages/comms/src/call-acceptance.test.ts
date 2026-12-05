/**
 * Inbound routing through the real assignment state, with no live providers. Under customer picks the
 * job's live lead takes its customer's calls, however he came to hold it: a payment that booked him,
 * a claim, the customer's pick of his offer, or Ben placing him.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  BEN_MISSED_YOU_TEMPLATE,
  systemActor,
  type Actor,
  type EventType,
  type EventPayload,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import { partyArrivedFrom } from '@handy-os/identity';
import { priceTestJob } from '@handy-os/quoting/testing';
import { and, eq } from 'drizzle-orm';
import { beginInboundCall, onBridgeAccepted, onBridgeWhisper, onInboundDialEnded } from './call-bridge';
import { setTestSetting } from './test-settings';
import { createFakeProviders } from './providers/fakes';
import type * as CallTwiml from './call-twiml';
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
const BEN = '+441632960080';
const OFFICE = '+441632960081';
// A Monday morning, inside call hours: outside them an inbound call rings nobody.
const NOW = new Date('2026-10-12T09:00:00Z');
const deps = {
  publicBaseUrl: 'https://voice.example.invalid',
  now: () => NOW,
  providers: createFakeProviders(),
};
let t: TestDatabase;
let seeded: SeededBusinesses;
let serial = 500;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await setTestSetting(t.db, seeded.first, 'comms.approved_templates', {
    missed_call_utility_v2: { approved: true, id: `HX${'a'.repeat(32)}` },
    [BEN_MISSED_YOU_TEMPLATE]: { approved: true, id: `HX${'b'.repeat(32)}` },
    handyman_missed_call_v1: { approved: true, id: `HX${'c'.repeat(32)}` },
  });
  await withBusiness(t.db, seeded.first, async (scope) => {
    for (const [key, value] of [
      ['call.ben_e164', BEN],
      ['call.business_fallback_e164', OFFICE],
    ]) {
      await writeSetting(scope, { key: key!, value, by: TEST, at: NOW });
    }
  });
});
afterAll(() => t.close());

async function event<T extends EventType>(
  scope: BusinessScope,
  type: T,
  subjectId: string,
  payload: EventPayload<T>,
  actor: Actor = TEST,
) {
  await appendEvent(scope, {
    type,
    subjectId,
    payload,
    actor,
    idempotencyKey: `test:${randomUUID()}`,
    occurredAt: NOW,
  });
}

type Fixture = {
  jobId: string;
  customerPartyId: string;
  phone: string;
  assignmentId: string;
};

async function fixture(existing?: Pick<Fixture, 'customerPartyId' | 'phone'>): Promise<Fixture> {
  const phone = existing?.phone ?? `+447700900${serial++}`;
  return withBusiness(t.db, seeded.first, async (scope) => {
    const customerPartyId =
      existing?.customerPartyId ??
      (
        await partyArrivedFrom(scope, {
          address: { kind: 'phone_e164', value: phone },
          channel: 'call',
          createdFrom: 'call',
          at: NOW,
          by: TEST,
        })
      ).partyId;
    const objectiveId = randomUUID();
    const jobId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Fix a dripping tap',
      requestedByPartyId: customerPartyId,
    });
    await event(scope, 'objective.created', objectiveId, {});
    await scope.tx.insert(schema.jobs).values({
      id: jobId,
      businessId: scope.businessId,
      objectiveId,
      customerPartyId,
      stage: 'scoping',
      scope: { summary: 'Replace the tap washer' },
      createdAt: new Date(NOW.getTime() + serial++),
    });
    await event(scope, 'job.created', jobId, { objectiveId, stage: 'scoping' });
    await priceTestJob(scope, jobId);
    return { jobId, customerPartyId, phone, assignmentId: randomUUID() };
  });
}

async function assign(f: Fixture, contractorPartyId = seeded.first.parties.contractor) {
  await withBusiness(t.db, seeded.first, async (scope) => {
    await scope.tx.insert(schema.assignments).values({
      id: f.assignmentId,
      businessId: scope.businessId,
      jobId: f.jobId,
      contractorPartyId,
      offerId: null,
      role: 'lead',
    });
    await event(scope, 'assignment.made', f.assignmentId, {
      jobId: f.jobId,
      contractorPartyId,
      role: 'lead',
    });
  });
}

async function ring(f: Pick<Fixture, 'phone'>, expected: 'assignee' | 'business') {
  const callSid = `CA${randomUUID().replaceAll('-', '')}`;
  const twiml = await beginInboundCall(
    t.db,
    seeded.first,
    { callSid, from: f.phone, to: seeded.first.businessPhone },
    deps,
  );
  const [bridge] = await t.admin<{
    id: string;
    job_id: string | null;
    contractor_party_id: string | null;
    status: string;
  }>('select id, job_id, contractor_party_id, status from bridge_calls where parent_call_sid = $1', [
    callSid,
  ]);
  expect(bridge!.status).toBe(`ringing_${expected}`);
  expect(twiml).toContain(`callerId="${seeded.first.businessPhone}"`);
  expect(twiml).toContain(expected === 'assignee' ? seeded.first.contractorPhone : BEN);
  expect(twiml).not.toContain(OFFICE);
  if (expected === 'business') {
    expect(twiml).not.toContain(seeded.first.contractorPhone);
    expect(bridge!.contractor_party_id).toBeNull();
  }
  return { ...bridge!, twiml };
}

async function finish(id: string, leg: 'assignee' | 'business') {
  await onInboundDialEnded(
    t.db,
    seeded.first,
    id,
    leg,
    { dialStatus: 'completed', durationSeconds: 15, dialCallSid: null },
    deps,
  );
}

describe("the job's live lead takes its customer's calls", () => {
  it('goes to Ben while nobody holds the job, then the live handyman before quote-send or booking', async () => {
    const f = await fixture();
    const early = await ring(f, 'business');
    await finish(early.id, 'business');
    await assign(f);
    const accepted = await ring(f, 'assignee');
    expect(accepted.job_id).toBe(f.jobId);
    expect(accepted.contractor_party_id).toBe(seeded.first.parties.contractor);
    const screen = await onBridgeWhisper(t.db, seeded.first, accepted.id, deps);
    expect(screen).toContain('press 1 to accept');
    expect(screen).not.toContain(f.phone);
    expect(screen).not.toContain(seeded.first.contractorPhone);
    expect(await onBridgeAccepted(t.db, seeded.first, accepted.id, '', deps)).toContain('<Hangup/>');
    await onBridgeAccepted(t.db, seeded.first, accepted.id, '1', deps);
    await finish(accepted.id, 'assignee');
  });

  it('routes a job whose handyman was released to Ben', async () => {
    const f = await fixture();
    await assign(f);
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx
        .update(schema.assignments)
        .set({ releasedAt: NOW, releasedReason: 'reassigned' })
        .where(
          and(eq(schema.assignments.businessId, scope.businessId), eq(schema.assignments.id, f.assignmentId)),
        );
      await event(scope, 'assignment.released', f.assignmentId, {});
    });
    const call = await ring(f, 'business');
    await finish(call.id, 'business');
  });

  it('prefers held work and bridges several jobs held by the same live handyman', async () => {
    const accepted = await fixture();
    await assign(accepted);
    const newer = await fixture(accepted);
    const call = await ring(accepted, 'assignee');
    expect(call.job_id).toBe(accepted.jobId);
    await onBridgeAccepted(t.db, seeded.first, call.id, '1', deps);
    await finish(call.id, 'assignee');
    await assign(newer);
    const shared = await ring(accepted, 'assignee');
    expect(shared.job_id).toBe(newer.jobId);
    expect(shared.contractor_party_id).toBe(seeded.first.parties.contractor);
    await onBridgeAccepted(t.db, seeded.first, shared.id, '1', deps);
    await finish(shared.id, 'assignee');
  });

  it('goes to Ben when her jobs have different live handymen', async () => {
    const accepted = await fixture();
    await assign(accepted);
    const other = await fixture(accepted);
    await assign(other, seeded.first.parties.operator);
    const ambiguous = await ring(accepted, 'business');
    await finish(ambiguous.id, 'business');
  });

  it('keeps a different customer party on Ben despite a held job for another party', async () => {
    const f = await fixture();
    await assign(f);
    const stranger = await ring({ phone: '+447700900899' }, 'business');
    await finish(stranger.id, 'business');
  });

  it("ends at the handyman's timeout without ringing Ben, alerts the office, and sends one missed-call text", async () => {
    const f = await fixture();
    await assign(f);
    const call = await ring(f, 'assignee');
    const ended = { dialStatus: 'no-answer', durationSeconds: null, dialCallSid: null };
    const miss = await onInboundDialEnded(t.db, seeded.first, call.id, 'assignee', ended, deps);
    // No bounce to the office (the founder, 23 Nov 2026): the call is hers and his.
    expect(miss).not.toContain(BEN);
    expect(miss).not.toContain('<Dial');
    // She is told he has been told: nothing is promised that nobody owns (the founder, 24 Nov 2026).
    expect(miss).toContain('been told you rang and will ring you back');
    expect(miss).not.toContain('sent you a message');
    // A repeated result, for either leg, rings nobody and sends nothing more.
    for (const leg of ['assignee', 'business'])
      expect(await onInboundDialEnded(t.db, seeded.first, call.id, leg, ended, deps)).not.toContain('<Dial');
    expect(deps.providers.messaging.sent.filter((message) => message.to === f.phone)).toHaveLength(1);
    const alerts = await t.admin<{ payload: { kind: string } }>(
      `select payload from queue.jobs where type = 'call.alert' and payload->>'bridgeId' = $1`,
      [call.id],
    );
    expect(alerts.map((job) => job.payload.kind)).toEqual(['handyman_missed']);
    // The one text says her handyman has been told she rang, and he is: once, on his notice path.
    const [text] = deps.providers.messaging.sent.filter((message) => message.to === f.phone);
    expect(text?.body).toMatch(
      /^Sorry, .+ couldn't take your call just now\. They've been told you rang and will ring you back\.$/,
    );
    expect(text?.body).not.toMatch(/we will call|we'll ring|I'll ring/i);
    const notices = await t.admin<{ payload: { kind: string } }>(
      `select payload from queue.jobs where dedupe_key = $1`,
      [`handyman.customer_rang:${call.id}`],
    );
    expect(notices.map((job) => job.payload.kind)).toEqual(['customer_rang']);
    // Alert only: no card on Ben's desk for a call that was his customer's.
    expect(
      await t.admin(`select reason from exceptions where business_id = $1 and public_key like $2`, [
        seeded.first.businessId,
        `%${call.id}%`,
      ]),
    ).toEqual([]);
  });
});
