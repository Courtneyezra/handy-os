/**
 * A customer's reply on a job a handyman holds goes to his thread. The desk does not answer it,
 * and it does not open a new enquiry. A customer nobody holds is still answered by the desk.
 *
 * Fakes only: the embedded database and invented people on Ofcom drama numbers. No model is called.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { receiveMessage } from '@handy-os/comms';
import { systemActor, type JobStage } from '@handy-os/contracts';
import { and, eq } from 'drizzle-orm';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { GUARD_NAMES, openCaseFileOf, type DeskLike, type DeskResult } from '@handy-os/desk';
import { handleInboundTurn } from './desk-intake';

const TEST = systemActor('test');
const NOW = new Date('2026-10-06T12:00:00Z');

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());

let serial = 800;
const mobile = () => `+447700900${serial++}`;

async function writesIn(from: string, body: string) {
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${from}`,
      to: `whatsapp:${business.businessPhone}`,
      body,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now: () => NOW },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  return arrived;
}

const jobsOf = (partyId: string) =>
  t.admin<{ id: string }>(`select id from jobs where business_id = $1 and customer_party_id = $2`, [
    business.businessId,
    partyId,
  ]);

const jobOfConversation = async (conversationId: string) =>
  (
    await t.admin<{ job_id: string | null }>(`select job_id from conversations where id = $1`, [
      conversationId,
    ])
  )[0]!.job_id;

function answered(partyId: string): DeskResult {
  return {
    runId: 'run-test-1',
    decision: 'none',
    partyId,
    channel: 'whatsapp',
    windowState: 'open',
    templateId: null,
    bubbles: [],
    factIds: [],
    kbIds: [],
    guards: Object.fromEntries(
      GUARD_NAMES.map((name) => [name, { result: 'pass', note: null }]),
    ) as DeskResult['guards'],
    approver: null,
    held: [],
    delivered: false,
    stageAfter: 'first_contact',
    calls: [],
    note: null,
    summary: null,
    error: null,
    landedTurnId: null,
    composerCalls: 0,
  };
}

async function setStage(jobId: string, from: JobStage, to: JobStage) {
  await withBusiness(t.db, business, async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({ stage: to })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: TEST,
      subjectId: jobId,
      payload: { from, to },
      idempotencyKey: `test:stage:${jobId}:${to}:${randomUUID()}`,
      jobId,
    });
  });
}

async function assignLead(jobId: string, contractorPartyId: string) {
  await withBusiness(t.db, business, async (scope) => {
    const id = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id,
      businessId: scope.businessId,
      jobId,
      contractorPartyId,
      role: 'lead',
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: TEST,
      subjectId: id,
      payload: { jobId, contractorPartyId, role: 'lead' },
      idempotencyKey: `test:assignment.made:${id}`,
      jobId,
    });
  });
}

describe('a reply on a job a handyman holds', () => {
  it('is routed to him and does not open a new enquiry when her desk file is closed', async () => {
    await setStage(business.jobId, 'scoping', 'accepted');
    const before = await jobsOf(business.parties.customer);
    const lead = await writesIn(business.customerPhone, 'The tap is still dripping.');
    let called = false;
    const desk: DeskLike = {
      handleTurn: async () => {
        called = true;
        throw new Error('the desk must not answer a job a handyman holds');
      },
      clockPass: async () => {
        throw new Error('no clock pass');
      },
    };
    const outcome = await handleInboundTurn(t.db, business, lead.turnId, {
      desk,
      now: () => NOW,
      quietMs: 0,
    });
    expect(called).toBe(false);
    expect(outcome).toEqual({
      outcome: 'routed',
      caseFileId: null,
      turnIds: [lead.turnId],
      contractorPartyId: business.parties.contractor,
    });
    expect(await jobOfConversation(lead.conversationId)).toBe(business.jobId);
    expect(await jobsOf(business.parties.customer)).toEqual(before);
    const [turn] = await t.admin<{ job_id: string | null }>(`select job_id from turns where id = $1`, [
      lead.turnId,
    ]);
    expect(turn!.job_id).toBe(business.jobId);
  });

  it('is still answered by the desk until a handyman holds the job, and then routed', async () => {
    const phone = mobile();
    const calls: string[] = [];
    const desk: DeskLike = {
      handleTurn: async (file) => {
        calls.push(file.parties[0]!.personId);
        return answered(file.parties[0]!.personId);
      },
      clockPass: async () => {
        throw new Error('no clock pass');
      },
    };
    const lead = await writesIn(phone, 'Hi, my kitchen tap is leaking.');
    const first = await handleInboundTurn(t.db, business, lead.turnId, { desk, now: () => NOW, quietMs: 0 });
    expect(first.outcome).toBe('handled');
    expect(calls).toEqual([lead.partyId]);
    const stored = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, lead.partyId));
    const jobId = stored?.jobId;
    if (!jobId) throw new Error('the enquiry opened no job');
    expect(await jobsOf(lead.partyId)).toHaveLength(1);

    await assignLead(jobId, business.parties.contractor);
    await setStage(jobId, 'enquiry', 'accepted');
    const reply = await writesIn(phone, 'It is the hot tap.');
    const second = await handleInboundTurn(t.db, business, reply.turnId, {
      desk,
      now: () => NOW,
      quietMs: 0,
    });
    expect(calls).toEqual([lead.partyId]);
    expect(second).toMatchObject({
      outcome: 'routed',
      caseFileId: stored?.file.id,
      contractorPartyId: business.parties.contractor,
    });
    const after = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, lead.partyId));
    expect(after?.file.turns.find((turn) => turn.id === reply.turnId)?.handledBy).toBe(
      `routed:${business.parties.contractor}`,
    );
    expect(await jobOfConversation(reply.conversationId)).toBe(jobId);
    expect(await jobsOf(lead.partyId)).toHaveLength(1);
  });

  it('goes back to the desk once the job is done, and is not held for the quiet window while it is live', async () => {
    const phone = mobile();
    const calls: string[] = [];
    const desk: DeskLike = {
      handleTurn: async (file) => {
        calls.push(file.parties[0]!.personId);
        return answered(file.parties[0]!.personId);
      },
      clockPass: async () => {
        throw new Error('no clock pass');
      },
    };
    const lead = await writesIn(phone, 'Can you look at a door?');
    const first = await handleInboundTurn(t.db, business, lead.turnId, { desk, now: () => NOW, quietMs: 0 });
    expect(first.outcome).toBe('handled');
    const stored = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, lead.partyId));
    const jobId = stored?.jobId;
    if (!jobId) throw new Error('the enquiry opened no job');
    await assignLead(jobId, business.parties.contractor);
    await setStage(jobId, 'enquiry', 'accepted');

    const live = await writesIn(phone, 'I am in.');
    const routed = await handleInboundTurn(t.db, business, live.turnId, {
      desk,
      now: () => NOW,
      quietMs: 60 * 60 * 1000,
    });
    expect(routed).toMatchObject({ outcome: 'routed', contractorPartyId: business.parties.contractor });
    expect(calls).toEqual([lead.partyId]);

    await setStage(jobId, 'accepted', 'done');
    const after = await writesIn(phone, 'Something else has come up.');
    const deskAgain = await handleInboundTurn(t.db, business, after.turnId, {
      desk,
      now: () => NOW,
      quietMs: 0,
    });
    expect(deskAgain.outcome).toBe('handled');
    expect(calls).toEqual([lead.partyId, lead.partyId]);
  });

  it('asks the desk which job when two handymen each hold a live one', async () => {
    const phone = mobile();
    const calls: string[] = [];
    const desk: DeskLike = {
      handleTurn: async (file) => {
        calls.push(file.parties[0]!.personId);
        return answered(file.parties[0]!.personId);
      },
      clockPass: async () => {
        throw new Error('no clock pass');
      },
    };
    const lead = await writesIn(phone, 'Hello.');
    const first = await handleInboundTurn(t.db, business, lead.turnId, { desk, now: () => NOW, quietMs: 0 });
    expect(first.outcome).toBe('handled');
    const stored = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, lead.partyId));
    if (!stored?.jobId) throw new Error('the enquiry opened no job');
    const conversationJob = await jobOfConversation(lead.conversationId);

    await withBusiness(t.db, business, async (scope) => {
      for (const contractorPartyId of [business.parties.contractor, business.parties.vatContractor]) {
        const jobId = randomUUID();
        await scope.tx.insert(schema.jobs).values({
          id: jobId,
          businessId: scope.businessId,
          objectiveId: business.objectiveId,
          customerPartyId: lead.partyId,
          stage: 'accepted',
        });
        await appendEvent(scope, {
          type: 'job.created',
          actor: TEST,
          subjectId: jobId,
          payload: { objectiveId: business.objectiveId, stage: 'accepted' },
          idempotencyKey: `test:job.created:${jobId}`,
          jobId,
          partyId: lead.partyId,
        });
        await assignInside(scope, jobId, contractorPartyId);
      }
    });

    const reply = await writesIn(phone, 'Which visit is this?');
    const outcome = await handleInboundTurn(t.db, business, reply.turnId, {
      desk,
      now: () => NOW,
      quietMs: 0,
    });
    expect(outcome.outcome).toBe('handled');
    expect(calls).toHaveLength(2);
    const [turn] = await t.admin<{ job_id: string | null }>(`select job_id from turns where id = $1`, [
      reply.turnId,
    ]);
    expect(turn!.job_id).toBeNull();
    expect(await jobOfConversation(lead.conversationId)).toBe(conversationJob);
  });
});

async function assignInside(scope: BusinessScope, jobId: string, contractorPartyId: string) {
  const id = randomUUID();
  await scope.tx.insert(schema.assignments).values({
    id,
    businessId: scope.businessId,
    jobId,
    contractorPartyId,
    role: 'lead',
  });
  await appendEvent(scope, {
    type: 'assignment.made',
    actor: TEST,
    subjectId: id,
    payload: { jobId, contractorPartyId, role: 'lead' },
    idempotencyKey: `test:assignment.made:${id}`,
    jobId,
  });
}
