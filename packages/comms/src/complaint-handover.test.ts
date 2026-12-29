/**
 * A complaint about work done goes to the handyman who did the job (the founder, 26 Nov 2026).
 *
 * Fakes only: the embedded database, invented people and Ofcom drama numbers. Nothing here reaches a
 * network or a model.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor, type JobStage } from '@handy-os/contracts';
import { appendEvent, queueSchema, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { listOpenExceptions, openEnquiryJob } from '@handy-os/desk';
import { and, eq } from 'drizzle-orm';
import { passComplaintToHandyman } from './complaint-handover';
import { readHandymanThread } from './handyman-thread';
import { receiveMessage } from './inbound';

const TEST = systemActor('test');
const BY = systemActor('desk-complaint');

let t: TestDatabase;
let seeded: SeededBusinesses;
const at = new Date();

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const business = () => seeded.first;
let serial = 600;

/** A job of hers in the stage given, held by the seeded handyman or nobody. */
async function jobOf(customerPartyId: string, stage: JobStage, held: boolean) {
  return withBusiness(t.db, business(), async (scope) => {
    const { jobId: opened } = await openEnquiryJob(scope, { customerPartyId, by: TEST });
    if (held) {
      const assignmentId = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id: assignmentId,
        businessId: scope.businessId,
        jobId: opened,
        contractorPartyId: business().parties.contractor,
        role: 'lead',
      });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: TEST,
        subjectId: assignmentId,
        payload: { jobId: opened, contractorPartyId: business().parties.contractor, role: 'lead' },
        idempotencyKey: `test:assignment:${assignmentId}`,
        jobId: opened,
      });
    }
    await scope.tx
      .update(schema.jobs)
      .set({ stage })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, opened)));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: TEST,
      subjectId: opened,
      payload: { from: 'enquiry', to: stage },
      idempotencyKey: `test:stage:${opened}`,
      jobId: opened,
    });
    return opened;
  });
}

/** A customer's complaint as it arrives, and a job of hers in the stage given, held by the seeded handyman or nobody. */
async function complaintOn(stage: JobStage | null, held = true) {
  const phone = `+447700900${serial++}`;
  const arrived = await receiveMessage(
    t.db,
    business(),
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business().businessPhone}`,
      body: 'The sealant you did round my bath is already peeling, not happy.',
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now: () => at },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  const jobId = stage ? await jobOf(arrived.partyId, stage, held) : null;
  const pass = (identifiedJobId?: string) =>
    withBusiness(t.db, business(), (scope) =>
      passComplaintToHandyman(scope, {
        customerPartyId: arrived.partyId,
        turnIds: [arrived.turnId],
        conversationId: arrived.conversationId,
        jobId: identifiedJobId,
        by: BY,
        now: at,
      }),
    );
  return { arrived, jobId, pass };
}

describe('a complaint about work done goes to the handyman who did the job', () => {
  it('puts her words on his finished job, tells him, and tells Ben on a card that holds nothing', async () => {
    const { arrived, jobId, pass } = await complaintOn('done');
    const passed = await pass();
    expect(passed).toEqual({
      jobId,
      contractorPartyId: business().parties.contractor,
      firstName: 'Test',
    });

    // Her words are on the job's thread in his app, as she wrote them.
    const thread = await withBusiness(t.db, business(), (scope) =>
      readHandymanThread(scope, {
        jobId: jobId!,
        partyId: business().parties.contractor,
        desk: false,
        now: at,
      }),
    );
    expect(thread?.messages.map((m) => [m.from, m.body])).toContainEqual([
      'customer',
      'The sealant you did round my bath is already peeling, not happy.',
    ]);
    expect(thread?.events.map((e) => e.label)).toContain('Customer not happy with the work: over to you');

    await withBusiness(t.db, business(), async (scope) => {
      // The handover is on the record with ids only: her words stay in the turn's row.
      const [event] = await scope.tx
        .select()
        .from(schema.events)
        .where(
          and(
            eq(schema.events.businessId, scope.businessId),
            eq(schema.events.type, 'turn.complaint_passed'),
            eq(schema.events.subjectId, arrived.turnId),
          ),
        );
      expect(event?.payload).toEqual({
        jobId,
        contractorPartyId: business().parties.contractor,
        burstFirstTurnId: arrived.turnId,
      });
      expect(JSON.stringify(event?.payload)).not.toMatch(/sealant/i);

      // He is told, with a link to the job's messages and never her words.
      const notices = await scope.tx
        .select({ payload: queueSchema.queueJobs.payload })
        .from(queueSchema.queueJobs)
        .where(
          and(
            eq(queueSchema.queueJobs.businessId, scope.businessId),
            eq(queueSchema.queueJobs.type, 'handyman.notify'),
          ),
        );
      expect(notices.map((n) => n.payload)).toContainEqual({
        jobId,
        contractorPartyId: business().parties.contractor,
        kind: 'complaint',
        subjectId: arrived.turnId,
      });

      // Ben is told, and nothing of it is a judgement waiting on him.
      const cards = (await listOpenExceptions(scope)).filter((card) => card.jobId === jobId);
      expect(cards.map((card) => [card.kind, card.reason])).toEqual([['held', 'complaint_with_handyman']]);
    });

    // Passed again, nothing more is raised or queued.
    await pass();
    const cards = await withBusiness(t.db, business(), (scope) => listOpenExceptions(scope));
    expect(cards.filter((card) => card.jobId === jobId)).toHaveLength(1);
  });

  it('anchors every message of a complaint burst on the first one she sent, and offers the whole burst to him', async () => {
    const phone = `+447700900${serial++}`;
    const wrote = async (body: string, offset: number) => {
      const arrived = await receiveMessage(
        t.db,
        business(),
        {
          channel: 'whatsapp',
          from: `whatsapp:${phone}`,
          to: `whatsapp:${business().businessPhone}`,
          body,
          providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
        },
        { now: () => new Date(at.getTime() + offset) },
      );
      if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
      return arrived;
    };
    const hi = await wrote('Hi', 0);
    const peeling = await wrote('The sealant you did round my bath is already peeling', 1000);
    const jobId = await jobOf(hi.partyId, 'done', true);
    await withBusiness(t.db, business(), (scope) =>
      passComplaintToHandyman(scope, {
        customerPartyId: hi.partyId,
        turnIds: [hi.turnId, peeling.turnId],
        conversationId: hi.conversationId,
        jobId,
        by: BY,
        now: at,
      }),
    );
    const anchors = await t.admin<{ subject_id: string; anchor: string | null }>(
      `select subject_id, payload->>'burstFirstTurnId' as anchor from events
        where business_id = $1 and type = 'turn.complaint_passed' and subject_id = any($2)`,
      [business().businessId, [hi.turnId, peeling.turnId]],
    );
    expect(anchors.map((a) => [a.subject_id, a.anchor]).sort()).toEqual(
      [
        [hi.turnId, hi.turnId],
        [peeling.turnId, hi.turnId],
      ].sort(),
    );
    const thread = await withBusiness(t.db, business(), (scope) =>
      readHandymanThread(scope, { jobId, partyId: business().parties.contractor, desk: false, now: at }),
    );
    expect(thread?.openComplaintTurnId).toBe(hi.turnId);
    expect([...(thread?.openComplaintTurnIds ?? [])].sort()).toEqual([hi.turnId, peeling.turnId].sort());
  });

  it('passes nothing when no handyman did a job of hers, so the complaint stays Ben’s', async () => {
    for (const [stage, held] of [
      [null, false],
      ['done', false],
      ['scheduled', true],
    ] as const) {
      const { arrived, pass } = await complaintOn(stage, held);
      expect(await pass()).toBeNull();
      const [turn] = await withBusiness(t.db, business(), (scope) =>
        scope.tx
          .select({ jobId: schema.turns.jobId })
          .from(schema.turns)
          .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, arrived.turnId))),
      );
      expect(turn?.jobId ?? null).toBeNull();
    }
  });

  it('passes a complaint on work he has signed off, or been paid for', async () => {
    for (const stage of ['verifying', 'closed'] as const) {
      const { jobId, pass } = await complaintOn(stage);
      expect(await pass()).toMatchObject({ jobId, contractorPartyId: business().parties.contractor });
    }
  });

  // A later job a handyman holds is booked: her complaint may be about that one (a no-show, damage on
  // the day), so her words are not put on the earlier job's thread for its handyman.
  it('passes nothing while a later job of hers is booked with a handyman', async () => {
    const { arrived, pass } = await complaintOn('done');
    await jobOf(arrived.partyId, 'scheduled', true);
    expect(await pass()).toBeNull();
    const [turn] = await withBusiness(t.db, business(), (scope) =>
      scope.tx
        .select({ jobId: schema.turns.jobId })
        .from(schema.turns)
        .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, arrived.turnId))),
    );
    expect(turn?.jobId ?? null).toBeNull();
  });

  // A claim made in a finished job's own conversation is about that job, though she has booked another
  // since (the guarantee runs twelve months): the handyman who did it has it, not the newest job's.
  it('keeps the finished job the conversation is about when a later one is booked', async () => {
    const { arrived, jobId, pass } = await complaintOn('done');
    await jobOf(arrived.partyId, 'scheduled', true);
    expect(await pass()).toBeNull();
    expect(await pass(jobId!)).toMatchObject({ jobId, contractorPartyId: business().parties.contractor });
  });

  it('passes nothing for an identified job that no handyman held', async () => {
    const { arrived, pass } = await complaintOn('done');
    const unheld = await jobOf(arrived.partyId, 'done', false);
    expect(await pass(unheld)).toBeNull();
  });
});
