/** Inbound routing through the real offer/assignment state, with no live providers. */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { systemActor, type Actor, type EventType, type EventPayload } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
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
const BEN = '+441632960080';
const OFFICE = '+441632960081';
const NOW = new Date('2026-10-11T09:00:00Z');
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
    missed_call_utility_v1: { approved: true, id: `HX${'a'.repeat(32)}` },
    ben_missed_you_v1: { approved: true, id: `HX${'b'.repeat(32)}` },
  });
  await withBusiness(t.db, seeded.first, async (scope) => {
    for (const [key, value] of [
      ['call.ben_e164', BEN],
      ['call.business_fallback_e164', OFFICE],
    ]) {
      const id = randomUUID();
      await scope.tx
        .insert(schema.settings)
        .values({ id, businessId: scope.businessId, key: key!, value, kind: 'value', changedBy: TEST });
      await event(scope, 'setting.changed', id, { key: key! });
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
  offerId: string;
  customerPartyId: string;
  phone: string;
  assignmentId: string;
};

async function fixture(
  existing?: Pick<Fixture, 'customerPartyId' | 'phone'>,
  contractorPartyId = seeded.first.parties.contractor,
): Promise<Fixture> {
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
    const offerId = randomUUID();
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
    await scope.tx.insert(schema.offers).values({
      id: offerId,
      businessId: scope.businessId,
      jobId,
      contractorPartyId,
      rank: 1,
      offeredAt: NOW,
      expiresAt: new Date(NOW.getTime() + 30 * 60_000),
    });
    await event(scope, 'offer.made', offerId, {
      jobId,
      contractorPartyId,
      rank: 1,
    });
    return { jobId, offerId, customerPartyId, phone, assignmentId: randomUUID() };
  });
}

async function respond(f: Fixture, response: 'accepted' | 'declined' | 'timed_out') {
  await withBusiness(t.db, seeded.first, async (scope) => {
    await scope.tx
      .update(schema.offers)
      .set({ response, respondedAt: NOW })
      .where(and(eq(schema.offers.businessId, scope.businessId), eq(schema.offers.id, f.offerId)));
    await event(scope, 'offer.responded', f.offerId, { response });
  });
}

async function assign(
  f: Fixture,
  offerId: string | null = f.offerId,
  contractorPartyId = seeded.first.parties.contractor,
) {
  await withBusiness(t.db, seeded.first, async (scope) => {
    await scope.tx.insert(schema.assignments).values({
      id: f.assignmentId,
      businessId: scope.businessId,
      jobId: f.jobId,
      contractorPartyId,
      offerId,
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

describe('offer acceptance controls inbound customer calls', () => {
  it('goes to Ben before acceptance, then the live handyman before quote-send or booking', async () => {
    const f = await fixture();
    const early = await ring(f, 'business');
    await finish(early.id, 'business');
    await respond(f, 'accepted');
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

  it.each(['offered', 'declined', 'timed_out', 'manual', 'accepted_without_lead', 'released'] as const)(
    'routes %s work to Ben',
    async (state) => {
      const f = await fixture();
      if (state !== 'offered' && state !== 'manual')
        await respond(f, state === 'declined' || state === 'timed_out' ? state : 'accepted');
      // Even a stale lead must not turn an unanswered/declined offer into permission to bridge.
      if (state !== 'accepted_without_lead') await assign(f, state === 'manual' ? null : f.offerId);
      if (state === 'released')
        await withBusiness(t.db, seeded.first, async (scope) => {
          await scope.tx
            .update(schema.assignments)
            .set({ releasedAt: NOW, releasedReason: 'reassigned' })
            .where(
              and(
                eq(schema.assignments.businessId, scope.businessId),
                eq(schema.assignments.id, f.assignmentId),
              ),
            );
          await event(scope, 'assignment.released', f.assignmentId, {});
        });
      const call = await ring(f, 'business');
      await finish(call.id, 'business');
    },
  );

  it('requires the accepted offer to match both the job and live contractor', async () => {
    const f = await fixture();
    const other = await fixture();
    await respond(other, 'accepted');
    await assign(f, other.offerId);
    const wrongJob = await ring(f, 'business');
    await finish(wrongJob.id, 'business');
    const mismatched = await fixture();
    await respond(mismatched, 'accepted');
    await assign(mismatched, mismatched.offerId, seeded.first.parties.operator);
    const wrongContractor = await ring(mismatched, 'business');
    await finish(wrongContractor.id, 'business');
  });

  it('prefers accepted work and bridges multiple accepted jobs with the same live handyman', async () => {
    const accepted = await fixture();
    await respond(accepted, 'accepted');
    await assign(accepted);
    const newer = await fixture(accepted);
    const call = await ring(accepted, 'assignee');
    expect(call.job_id).toBe(accepted.jobId);
    await onBridgeAccepted(t.db, seeded.first, call.id, '1', deps);
    await finish(call.id, 'assignee');
    await respond(newer, 'accepted');
    await assign(newer);
    const shared = await ring(accepted, 'assignee');
    expect(shared.job_id).toBe(newer.jobId);
    expect(shared.contractor_party_id).toBe(seeded.first.parties.contractor);
    await onBridgeAccepted(t.db, seeded.first, shared.id, '1', deps);
    await finish(shared.id, 'assignee');
  });

  it('goes to Ben when accepted jobs have different live handymen', async () => {
    const accepted = await fixture();
    await respond(accepted, 'accepted');
    await assign(accepted);
    const other = await fixture(accepted, seeded.first.parties.operator);
    await respond(other, 'accepted');
    await assign(other, other.offerId, seeded.first.parties.operator);
    const ambiguous = await ring(accepted, 'business');
    await finish(ambiguous.id, 'business');
  });

  it('keeps a different customer party on Ben despite an accepted job for another party', async () => {
    const f = await fixture();
    await respond(f, 'accepted');
    await assign(f);
    const stranger = await ring({ phone: '+447700900899' }, 'business');
    await finish(stranger.id, 'business');
  });

  it('falls back from an accepted handyman timeout to Ben, then sends one missed-call text', async () => {
    const f = await fixture();
    await respond(f, 'accepted');
    await assign(f);
    const call = await ring(f, 'assignee');
    const fallback = await onInboundDialEnded(
      t.db,
      seeded.first,
      call.id,
      'assignee',
      { dialStatus: 'no-answer', durationSeconds: null, dialCallSid: null },
      deps,
    );
    expect(fallback).toContain(BEN);
    expect(fallback).toContain(`callerId="${seeded.first.businessPhone}"`);
    const miss = await onInboundDialEnded(
      t.db,
      seeded.first,
      call.id,
      'business',
      { dialStatus: 'no-answer', durationSeconds: null, dialCallSid: null },
      deps,
    );
    expect(miss).toContain('sent you a text');
    await onInboundDialEnded(
      t.db,
      seeded.first,
      call.id,
      'business',
      { dialStatus: 'no-answer', durationSeconds: null, dialCallSid: null },
      deps,
    );
    expect(deps.providers.messaging.sent.filter((message) => message.to === f.phone)).toHaveLength(1);
  });
});
