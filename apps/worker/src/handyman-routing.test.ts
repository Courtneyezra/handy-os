import { customerInputSequence } from '@handy-os/comms';
/**
 * A customer's reply on a job a handyman holds goes to his thread. The desk does not answer it,
 * and it does not open a new enquiry. A customer nobody holds is still answered by the desk. A
 * message from a customer with more than one live job is held for Ben, who puts it on a job.
 *
 * Fakes only: the embedded database and invented people on Ofcom drama numbers. Where the case router
 * reads a message, its model is scripted and nothing is spent.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  closeHeldTurn,
  readHandymanThread,
  readHeldTurn,
  receiveMessage,
  routeHeldTurn,
  attributeTurnToJob,
  sendMessage,
  whichJobHolds,
} from '@handy-os/comms';
import { CASE_ROUTER_SYSTEM, COMMUNICATION_SYSTEM } from '@handy-os/agents';
import { FakeModelClient, routerReading } from '@handy-os/agents/testing';
import { createFakeProviders } from '@handy-os/comms/testing';
import { agentActor, partyActor, systemActor, type JobStage } from '@handy-os/contracts';
import { and, eq } from 'drizzle-orm';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  GUARD_NAMES,
  listOpenExceptions,
  openCaseFileOf,
  type DeskLike,
  type DeskResult,
  type TurnOptions,
} from '@handy-os/desk';
import { runDayMove } from '@handy-os/orchestration';
import { handleInboundTurn } from './desk-intake';

const TEST = systemActor('test');
/** One set of providers for the file, so two sends never share a delivery id. */
const providers = createFakeProviders();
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

async function writesIn(from: string, body: string, media: { contentType: string; ref: string }[] = []) {
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${from}`,
      to: `whatsapp:${business.businessPhone}`,
      body,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      ...(media.length ? { media } : {}),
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

const jobOfTurn = async (turnId: string) =>
  (await t.admin<{ job_id: string | null }>(`select job_id from turns where id = $1`, [turnId]))[0]!.job_id;

/** The desk's queue rows of these turns, settled as the queue settles a turn it has handled or held. */
const settled = (...turnIds: string[]) =>
  t.admin(
    `update event_outbox o set status = 'delivered' from events e
      where e.business_id = o.business_id and e.id = o.event_id and e.type = 'turn.recorded'
        and e.subject_id = any($1)`,
    [turnIds],
  );

/** Live jobs for her, one per handyman named, each accepted and held. */
async function liveJobs(customerPartyId: string, contractors: string[]): Promise<string[]> {
  return withBusiness(t.db, business, async (scope) => {
    const ids: string[] = [];
    for (const contractorPartyId of contractors) {
      const jobId = randomUUID();
      await scope.tx.insert(schema.jobs).values({
        id: jobId,
        businessId: scope.businessId,
        objectiveId: business.objectiveId,
        customerPartyId,
        stage: 'accepted',
      });
      await appendEvent(scope, {
        type: 'job.created',
        actor: TEST,
        subjectId: jobId,
        payload: { objectiveId: business.objectiveId, stage: 'accepted' },
        idempotencyKey: `test:job.created:${jobId}`,
        jobId,
        partyId: customerPartyId,
      });
      await assignInside(scope, jobId, contractorPartyId);
      ids.push(jobId);
    }
    return ids;
  });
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
      jobId: business.jobId,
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
    const notice = await sendMessage(
      t.db,
      business,
      {
        preparedThrough: await withBusiness(t.db, business, (scope) =>
          customerInputSequence(scope, lead.partyId),
        ),
        sender: 'agent.desk',
        approver: agentActor('desk'),
        runId: 'run_after_done',
        toPartyId: lead.partyId,
        body: 'Thanks for choosing us.',
        idempotencyKey: `test:${randomUUID()}`,
      },
      { providers, now: () => NOW },
    );
    if (notice.outcome !== 'sent') throw new Error(`the desk reply was ${notice.outcome}`);
    expect(await jobOfTurn(notice.turnId)).toBeNull();

    const after = await writesIn(phone, 'Something else has come up.');
    const deskAgain = await handleInboundTurn(t.db, business, after.turnId, {
      desk,
      now: () => NOW,
      quietMs: 0,
    });
    expect(deskAgain.outcome).toBe('handled');
    expect(calls).toEqual([lead.partyId, lead.partyId]);
    const [finished] = await t.admin<{ is_open: boolean; stage: string }>(
      `select is_open, stage from case_files where id = $1`,
      [stored!.file.id],
    );
    expect(finished).toEqual({ is_open: false, stage: 'done' });
    const fresh = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, lead.partyId));
    expect(fresh?.file.id).not.toBe(stored!.file.id);
    expect(fresh?.jobId).not.toBe(jobId);
    expect(await jobsOf(lead.partyId)).toHaveLength(2);
    expect(await jobOfTurn(after.turnId)).toBe(fresh?.jobId);
    const thread = await withBusiness(t.db, business, (scope) =>
      readHandymanThread(scope, { jobId, partyId: business.parties.contractor, desk: false, now: NOW }),
    );
    expect(thread?.messages.map((m) => m.id)).not.toContain(after.turnId);
    expect(thread?.messages.map((m) => m.id)).not.toContain(notice.turnId);
    const [leadRow] = await t.admin<{ released_at: string | null }>(
      `select released_at from assignments where job_id = $1 and role = 'lead'`,
      [jobId],
    );
    expect(leadRow?.released_at).toBeNull();
  });

  it.each(['closed', 'cancelled'] as const)(
    'closes her desk file when the job is %s, and a later message opens a new enquiry',
    async (ended) => {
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
      await handleInboundTurn(t.db, business, lead.turnId, { desk, now: () => NOW, quietMs: 0 });
      const stored = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, lead.partyId));
      const jobId = stored?.jobId;
      if (!jobId) throw new Error('the enquiry opened no job');
      await assignLead(jobId, business.parties.contractor);
      await setStage(jobId, 'enquiry', 'accepted');
      await setStage(jobId, 'accepted', ended);

      const notice = await sendMessage(
        t.db,
        business,
        {
          preparedThrough: await withBusiness(t.db, business, (scope) =>
            customerInputSequence(scope, lead.partyId),
          ),
          sender: 'agent.desk',
          approver: agentActor('desk'),
          runId: `run_after_${ended}`,
          toPartyId: lead.partyId,
          body: 'Thanks for choosing us.',
          idempotencyKey: `test:${randomUUID()}`,
        },
        { providers, now: () => NOW },
      );
      if (notice.outcome !== 'sent') throw new Error(`the desk reply was ${notice.outcome}`);
      expect(await jobOfTurn(notice.turnId)).toBeNull();

      const after = await writesIn(phone, 'Something else has come up.');
      const deskAgain = await handleInboundTurn(t.db, business, after.turnId, {
        desk,
        now: () => NOW,
        quietMs: 0,
      });
      expect(deskAgain.outcome).toBe('handled');
      expect(calls).toEqual([lead.partyId, lead.partyId]);
      const [finished] = await t.admin<{ is_open: boolean; stage: string }>(
        `select is_open, stage from case_files where id = $1`,
        [stored!.file.id],
      );
      expect(finished).toEqual({ is_open: false, stage: 'done' });
      const fresh = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, lead.partyId));
      expect(fresh?.file.id).not.toBe(stored!.file.id);
      expect(fresh?.jobId).not.toBe(jobId);
      expect(await jobOfTurn(after.turnId)).toBe(fresh?.jobId);
      expect(await jobOfTurn(after.turnId)).not.toBe(jobId);
      const [leadRow] = await t.admin<{ released_at: string | null }>(
        `select released_at from assignments where job_id = $1 and role = 'lead'`,
        [jobId],
      );
      expect(leadRow?.released_at).toBeNull();
      const thread = await withBusiness(t.db, business, (scope) =>
        readHandymanThread(scope, { jobId, partyId: business.parties.contractor, desk: false, now: NOW }),
      );
      expect(thread?.messages.map((m) => m.id)).not.toContain(after.turnId);
      expect(thread?.messages.map((m) => m.id)).not.toContain(notice.turnId);
    },
  );

  it('keeps her answers to the desk on the job the conversation is about', async () => {
    const phone = mobile();
    const desk: DeskLike = {
      handleTurn: async (file) => answered(file.parties[0]!.personId),
      clockPass: async () => {
        throw new Error('no clock pass');
      },
    };
    const lead = await writesIn(phone, 'My gutter is blocked.');
    await handleInboundTurn(t.db, business, lead.turnId, { desk, now: () => NOW, quietMs: 0 });
    const stored = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, lead.partyId));
    if (!stored?.jobId) throw new Error('the enquiry opened no job');
    const answer = await writesIn(phone, 'It is at the back of the house.');
    const outcome = await handleInboundTurn(t.db, business, answer.turnId, {
      desk,
      now: () => NOW,
      quietMs: 0,
    });
    expect(outcome.outcome).toBe('handled');
    expect(await jobOfTurn(answer.turnId)).toBe(stored.jobId);
  });
});

describe('a message from a customer with more than one live job', () => {
  const noDesk: DeskLike = {
    handleTurn: async () => {
      throw new Error('the desk must not read a message that names none of her live jobs');
    },
    clockPass: async () => {
      throw new Error('no clock pass');
    },
  };

  it('is held for Ben, listed once per job, and put on the job he picks', async () => {
    const phone = mobile();
    const desk: DeskLike = {
      handleTurn: async (file) => answered(file.parties[0]!.personId),
      clockPass: noDesk.clockPass,
    };
    const lead = await writesIn(phone, 'Hello.');
    await handleInboundTurn(t.db, business, lead.turnId, { desk, now: () => NOW, quietMs: 0 });
    const conversationJob = await jobOfConversation(lead.conversationId);
    const [jobA, jobB] = await liveJobs(lead.partyId, [
      business.parties.contractor,
      business.parties.vatContractor,
    ]);
    const before = await jobsOf(lead.partyId);

    const reply = await writesIn(phone, 'What time tomorrow?');
    const waiting = await handleInboundTurn(t.db, business, reply.turnId, {
      desk: noDesk,
      now: () => NOW,
      quietMs: 60_000,
    });
    expect(waiting.outcome).toBe('waiting');

    const outcome = await handleInboundTurn(t.db, business, reply.turnId, {
      desk: noDesk,
      now: () => NOW,
      quietMs: 0,
    });
    expect(outcome).toMatchObject({ outcome: 'held_for_job', turnIds: [reply.turnId] });
    expect(new Set((outcome as { jobIds: string[] }).jobIds)).toEqual(new Set([jobA, jobB]));
    expect(await jobOfTurn(reply.turnId)).toBeNull();
    expect(await jobOfConversation(lead.conversationId)).toBe(conversationJob);
    expect(await jobsOf(lead.partyId)).toEqual(before);

    const again = await handleInboundTurn(t.db, business, reply.turnId, {
      desk: noDesk,
      now: () => NOW,
      quietMs: 0,
    });
    expect(again).toEqual({ outcome: 'skipped', reason: 'already_handled' });
    const holds = await withBusiness(t.db, business, (scope) => whichJobHolds(scope));
    const mine = holds.filter((hold) => hold.turnId === reply.turnId);
    expect(new Set(mine.map((hold) => hold.jobId))).toEqual(new Set([jobA, jobB]));
    expect(mine).toHaveLength(2);

    // A desk reply to her names neither job, so it is on neither handyman's thread.
    const sent = await sendMessage(
      t.db,
      business,
      {
        preparedThrough: await withBusiness(t.db, business, (scope) =>
          customerInputSequence(scope, lead.partyId),
        ),
        sender: 'agent.desk',
        approver: agentActor('desk'),
        runId: 'run_which_job',
        toPartyId: lead.partyId,
        body: 'Thanks, someone will be in touch shortly.',
        idempotencyKey: `test:${randomUUID()}`,
      },
      { providers, now: () => NOW },
    );
    if (sent.outcome !== 'sent') throw new Error(`the desk reply was ${sent.outcome}`);
    expect(await jobOfTurn(sent.turnId)).toBeNull();
    const sentBefore = providers.messaging.sent.length;

    const BEN = partyActor(business.parties.operator);
    const elsewhere = await withBusiness(t.db, business, (scope) =>
      routeHeldTurn(scope, { turnId: reply.turnId, jobId: business.jobId, by: BEN }),
    );
    expect(elsewhere).toBe('not_listed');
    const routed = await withBusiness(t.db, business, (scope) =>
      routeHeldTurn(scope, { turnId: reply.turnId, jobId: jobA!, by: BEN }),
    );
    expect(routed).toBe('routed');
    expect(await jobOfTurn(reply.turnId)).toBe(jobA);
    expect(providers.messaging.sent).toHaveLength(sentBefore);

    const thread = (jobId: string, partyId: string) =>
      withBusiness(t.db, business, (scope) =>
        readHandymanThread(scope, { jobId, partyId, desk: false, now: NOW }),
      );
    expect((await thread(jobA!, business.parties.contractor))?.messages.map((m) => m.id)).toEqual([
      reply.turnId,
    ]);
    expect((await thread(jobB!, business.parties.vatContractor))?.messages).toEqual([]);
    await withBusiness(t.db, business, (scope) =>
      closeHeldTurn(scope, { turnId: reply.turnId, by: BEN, note: 'Reviewed unchanged work.' }),
    );
    const left = await withBusiness(t.db, business, (scope) => whichJobHolds(scope));
    expect(left.filter((hold) => hold.turnId === reply.turnId)).toEqual([]);
  });

  it('is held the same way when one handyman holds both, and opens no enquiry when no desk file is open', async () => {
    const phone = mobile();
    const first = await writesIn(phone, 'Hi there.');
    const [jobA, jobB] = await liveJobs(first.partyId, [
      business.parties.contractor,
      business.parties.contractor,
    ]);
    const before = await jobsOf(first.partyId);
    const reply = await writesIn(phone, 'Are you coming today?');
    const outcome = await handleInboundTurn(t.db, business, reply.turnId, {
      desk: noDesk,
      now: () => NOW,
      quietMs: 0,
    });
    expect(outcome).toMatchObject({ outcome: 'held_for_job', turnIds: [first.turnId, reply.turnId] });
    expect(new Set((outcome as { jobIds: string[] }).jobIds)).toEqual(new Set([jobA, jobB]));
    expect(await jobsOf(first.partyId)).toEqual(before);
    expect(await jobOfConversation(first.conversationId)).toBeNull();
    expect(await jobOfTurn(reply.turnId)).toBeNull();
    expect(await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, first.partyId))).toBeNull();

    const routed = await withBusiness(t.db, business, (scope) =>
      routeHeldTurn(scope, {
        turnId: first.turnId,
        jobId: jobB!,
        by: partyActor(business.parties.operator),
      }),
    );
    expect(routed).toBe('routed');
    expect(await jobOfTurn(first.turnId)).toBe(jobB);
    expect(await jobOfTurn(reply.turnId)).toBe(jobB);
  });

  it('keeps her photo off every job until Ben routes it, and shows the desk her words', async () => {
    const phone = mobile();
    const desk: DeskLike = {
      handleTurn: async (file) => answered(file.parties[0]!.personId),
      clockPass: noDesk.clockPass,
    };
    const lead = await writesIn(phone, 'Hello.');
    await handleInboundTurn(t.db, business, lead.turnId, { desk, now: () => NOW, quietMs: 0 });
    expect(await jobOfConversation(lead.conversationId)).not.toBeNull();
    const [jobA, jobB] = await liveJobs(lead.partyId, [
      business.parties.contractor,
      business.parties.vatContractor,
    ]);
    const photo = await writesIn(phone, 'This is the one upstairs.', [
      { contentType: 'image/jpeg', ref: `twilio/messages/MM${serial}/media/ME1` },
    ]);
    const documentJobs = () =>
      t.admin<{ job_id: string | null }>(
        `select d.job_id from documents d join turns t on t.business_id = d.business_id and t.media ? d.id::text where t.id = $1`,
        [photo.turnId],
      );
    expect(await documentJobs()).toEqual([{ job_id: null }]);

    await handleInboundTurn(t.db, business, photo.turnId, { desk: noDesk, now: () => NOW, quietMs: 0 });
    const read = await withBusiness(t.db, business, (scope) => readHeldTurn(scope, photo.turnId));
    expect(read?.messages).toEqual([
      expect.objectContaining({ id: photo.turnId, body: 'This is the one upstairs.', photos: 1 }),
    ]);
    expect(new Set(read?.jobIds)).toEqual(new Set([jobA, jobB]));
    expect(await withBusiness(t.db, business, (scope) => readHeldTurn(scope, lead.turnId))).toBeNull();

    await withBusiness(t.db, business, (scope) =>
      routeHeldTurn(scope, {
        turnId: photo.turnId,
        jobId: jobB!,
        by: partyActor(business.parties.operator),
      }),
    );
    expect(await documentJobs()).toEqual([{ job_id: jobB }]);
    expect(await withBusiness(t.db, business, (scope) => readHeldTurn(scope, photo.turnId))).toMatchObject({
      attributedJobId: jobB,
    });
    await withBusiness(t.db, business, (scope) =>
      closeHeldTurn(scope, {
        turnId: photo.turnId,
        by: partyActor(business.parties.operator),
        note: 'Reviewed unchanged work and photo.',
      }),
    );
    expect(await withBusiness(t.db, business, (scope) => readHeldTurn(scope, photo.turnId))).toBeNull();
  });

  it('reaches the desk with the question the case router read in it once Ben puts it on a job', async () => {
    const phone = mobile();
    const question = 'Can you bring the spare tiles as well?';
    const first = await writesIn(phone, 'Hello.');
    await settled(first.turnId);
    const [jobA] = await liveJobs(first.partyId, [
      business.parties.contractor,
      business.parties.vatContractor,
    ]);
    const morning = await writesIn(phone, 'Morning.');
    const asked = await writesIn(phone, question);
    // The router reads the two messages together and cannot tell which job they are about.
    const caseRouter = {
      client: new FakeModelClient({
        router: (call) =>
          call.system === COMMUNICATION_SYSTEM
            ? { communication: { kind: 'none', confidence: 1 } }
            : call.system === CASE_ROUTER_SYSTEM
              ? {
                  intent: 'unclear',
                  case_id: null,
                  urgency: 'none',
                  confidence: 0.9,
                  entities: { job: null, location: null, when: null },
                  questions: [question],
                }
              : routerReading(),
      }),
    };
    expect(
      await handleInboundTurn(t.db, business, asked.turnId, {
        desk: noDesk,
        now: () => NOW,
        quietMs: 0,
        caseRouter,
      }),
    ).toMatchObject({ outcome: 'held_for_job', turnIds: [morning.turnId, asked.turnId] });
    await settled(morning.turnId, asked.turnId);

    expect(
      await withBusiness(t.db, business, (scope) =>
        routeHeldTurn(scope, {
          turnId: morning.turnId,
          jobId: jobA!,
          by: partyActor(business.parties.operator),
        }),
      ),
    ).toBe('routed');
    const handed: { body: string; questions?: readonly string[] }[] = [];
    const desk: DeskLike = {
      handleTurn: async (file, turn, opts) => {
        handed.push({ body: turn.body, questions: opts?.questions });
        return answered(file.parties[0]!.personId);
      },
      clockPass: noDesk.clockPass,
    };
    await handleInboundTurn(t.db, business, morning.turnId, { desk, now: () => NOW, quietMs: 0, caseRouter });
    expect(handed).toEqual([expect.objectContaining({ questions: [question] })]);
  });

  it('offers routing only to a job still live, and lets Ben close the card once every job has ended', async () => {
    const phone = mobile();
    const first = await writesIn(phone, 'Is it still on?');
    const [jobA, jobB] = await liveJobs(first.partyId, [
      business.parties.contractor,
      business.parties.vatContractor,
    ]);
    const reply = await writesIn(phone, 'Just checking.');
    await handleInboundTurn(t.db, business, reply.turnId, { desk: noDesk, now: () => NOW, quietMs: 0 });
    await setStage(jobB!, 'accepted', 'done');
    const read = () => withBusiness(t.db, business, (scope) => readHeldTurn(scope, first.turnId));
    expect((await read())?.liveJobIds).toEqual([jobA]);
    const BEN = partyActor(business.parties.operator);
    const route = (jobId: string) =>
      withBusiness(t.db, business, (scope) => routeHeldTurn(scope, { turnId: first.turnId, jobId, by: BEN }));
    expect(await route(jobB!)).toBe('not_listed');

    await setStage(jobA!, 'accepted', 'done');
    expect((await read())?.liveJobIds).toEqual([]);
    expect(await route(jobA!)).toBe('not_listed');
    const closed = await withBusiness(t.db, business, (scope) =>
      closeHeldTurn(scope, { turnId: first.turnId, by: BEN }),
    );
    expect(closed).toBe('done');
    const holds = await withBusiness(t.db, business, (scope) => whichJobHolds(scope));
    expect(holds.filter((hold) => hold.turnId === first.turnId)).toEqual([]);
    expect(await read()).toBeNull();
    expect(await jobOfTurn(first.turnId)).toBeNull();
    expect(await jobOfTurn(reply.turnId)).toBeNull();
  });

  it('does not hold a message already put on her one live job when a second job goes live before it is read', async () => {
    const phone = mobile();
    const first = await writesIn(phone, 'Hello.');
    const [jobA] = await liveJobs(first.partyId, [business.parties.contractor]);
    const named = await writesIn(phone, 'See you at ten.');
    await withBusiness(t.db, business, (scope) =>
      attributeTurnToJob(scope, {
        turnId: named.turnId,
        jobId: jobA!,
        by: partyActor(business.parties.operator),
      }),
    );
    expect(await jobOfTurn(named.turnId)).toBe(jobA);
    await liveJobs(first.partyId, [business.parties.vatContractor]);
    const outcome = await handleInboundTurn(t.db, business, named.turnId, {
      desk: noDesk,
      now: () => NOW,
      quietMs: 0,
    });
    expect(outcome).toEqual({
      outcome: 'routed',
      caseFileId: null,
      turnIds: [named.turnId],
      contractorPartyId: business.parties.contractor,
      jobId: jobA,
    });
    const holds = await withBusiness(t.db, business, (scope) => whichJobHolds(scope));
    expect(holds.filter((hold) => hold.turnId === named.turnId)).toEqual([]);
  });

  it('puts a message on her one live job when the other ends before it is read', async () => {
    const phone = mobile();
    const first = await writesIn(phone, 'Hello.');
    const [jobA, jobB] = await liveJobs(first.partyId, [
      business.parties.contractor,
      business.parties.vatContractor,
    ]);
    const reply = await writesIn(phone, 'Can you bring the tiles?');
    expect(await jobOfTurn(reply.turnId)).toBeNull();
    const waiting = await handleInboundTurn(t.db, business, reply.turnId, {
      desk: noDesk,
      now: () => NOW,
      quietMs: 60_000,
    });
    expect(waiting.outcome).toBe('waiting');
    await setStage(jobB!, 'accepted', 'done');

    const outcome = await handleInboundTurn(t.db, business, reply.turnId, {
      desk: noDesk,
      now: () => NOW,
      quietMs: 0,
    });
    expect(outcome).toMatchObject({ outcome: 'held_for_job', turnIds: [reply.turnId] });
    await withBusiness(t.db, business, (scope) =>
      routeHeldTurn(scope, { turnId: reply.turnId, jobId: jobA!, by: partyActor(business.parties.operator) }),
    );
    expect(await jobOfTurn(reply.turnId)).toBe(jobA);
    const thread = await withBusiness(t.db, business, (scope) =>
      readHandymanThread(scope, {
        jobId: jobA!,
        partyId: business.parties.contractor,
        desk: false,
        now: NOW,
      }),
    );
    expect(thread?.messages.map((m) => m.id)).toContain(reply.turnId);
  });

  it('moves a message on a job that ended before it was read onto her one live job', async () => {
    const phone = mobile();
    const first = await writesIn(phone, 'Hello.');
    const [jobA] = await liveJobs(first.partyId, [business.parties.contractor]);
    const named = await writesIn(phone, 'The tap is leaking again.');
    await withBusiness(t.db, business, (scope) =>
      attributeTurnToJob(scope, {
        turnId: named.turnId,
        jobId: jobA!,
        by: partyActor(business.parties.operator),
      }),
    );
    expect(await jobOfTurn(named.turnId)).toBe(jobA);
    await setStage(jobA!, 'accepted', 'done');
    const [jobB] = await liveJobs(first.partyId, [business.parties.vatContractor]);
    const beforeJobs = await jobsOf(first.partyId);
    const outcome = await handleInboundTurn(t.db, business, named.turnId, {
      desk: noDesk,
      now: () => NOW,
      quietMs: 0,
    });
    expect(outcome).toEqual({
      outcome: 'routed',
      caseFileId: null,
      turnIds: [named.turnId],
      contractorPartyId: business.parties.vatContractor,
      jobId: jobB,
    });
    expect(await jobOfTurn(named.turnId)).toBe(jobB);
    expect(await jobsOf(first.partyId)).toEqual(beforeJobs);
    const thread = await withBusiness(t.db, business, (scope) =>
      readHandymanThread(scope, {
        jobId: jobB!,
        partyId: business.parties.vatContractor,
        desk: false,
        now: NOW,
      }),
    );
    expect(thread?.messages.map((m) => m.id)).toContain(named.turnId);
  });

  for (const others of [0, 2]) {
    it(`has the desk read a message on a job that ended before it was read, with ${others} live jobs left`, async () => {
      const phone = mobile();
      const first = await writesIn(phone, 'Hello.');
      const [jobA] = await liveJobs(first.partyId, [business.parties.contractor]);
      const named = await writesIn(phone, 'The tap is leaking again.');
      await withBusiness(t.db, business, (scope) =>
        attributeTurnToJob(scope, {
          turnId: named.turnId,
          jobId: jobA!,
          by: partyActor(business.parties.operator),
        }),
      );
      expect(await jobOfTurn(named.turnId)).toBe(jobA);
      await setStage(jobA!, 'accepted', 'done');
      const left = others
        ? await liveJobs(first.partyId, [business.parties.contractor, business.parties.vatContractor])
        : [];
      const beforeJobs = await jobsOf(first.partyId);
      let read = false;
      const desk: DeskLike = {
        handleTurn: async (file) => {
          read = true;
          return answered(file.parties[0]!.personId);
        },
        clockPass: noDesk.clockPass,
      };
      const outcome = await handleInboundTurn(t.db, business, named.turnId, {
        desk,
        now: () => NOW,
        quietMs: 0,
      });
      expect(outcome).toMatchObject({ outcome: 'handled' });
      expect((outcome as { turnIds: string[] }).turnIds).toContain(named.turnId);
      expect(read).toBe(true);
      const opened = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, first.partyId));
      const enquiryId = opened?.jobId;
      expect(enquiryId).toBeTruthy();
      expect([jobA, ...left]).not.toContain(enquiryId);
      expect(await jobsOf(first.partyId)).toHaveLength(beforeJobs.length + 1);
      expect(await jobOfTurn(named.turnId)).toBe(enquiryId);
      const endedThread = await withBusiness(t.db, business, (scope) =>
        readHandymanThread(scope, {
          jobId: jobA!,
          partyId: business.parties.contractor,
          desk: false,
          now: NOW,
        }),
      );
      expect(endedThread?.messages.map((m) => m.id)).not.toContain(named.turnId);
      const holds = await withBusiness(t.db, business, (scope) => whichJobHolds(scope));
      expect(holds.filter((hold) => hold.turnId === named.turnId)).toEqual([]);
    });
  }

  it('routes a message on the live job of her open file to its handyman when a second job goes live before it is read', async () => {
    const phone = mobile();
    const desk: DeskLike = {
      handleTurn: async (file) => answered(file.parties[0]!.personId),
      clockPass: noDesk.clockPass,
    };
    const lead = await writesIn(phone, 'Can you fit a shelf?');
    await handleInboundTurn(t.db, business, lead.turnId, { desk, now: () => NOW, quietMs: 0 });
    const stored = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, lead.partyId));
    const fileJob = stored?.jobId;
    if (!fileJob) throw new Error('the enquiry opened no job');
    await setStage(fileJob, 'enquiry', 'accepted');
    await assignLead(fileJob, business.parties.contractor);
    const named = await writesIn(phone, 'See you at ten.');
    await withBusiness(t.db, business, (scope) =>
      attributeTurnToJob(scope, {
        turnId: named.turnId,
        jobId: fileJob,
        by: partyActor(business.parties.operator),
      }),
    );
    expect(await jobOfTurn(named.turnId)).toBe(fileJob);
    await liveJobs(lead.partyId, [business.parties.vatContractor]);

    const outcome = await handleInboundTurn(t.db, business, named.turnId, {
      desk: noDesk,
      now: () => NOW,
      quietMs: 0,
    });
    expect(outcome).toMatchObject({
      outcome: 'routed',
      turnIds: [named.turnId],
      contractorPartyId: business.parties.contractor,
    });
    expect(await jobOfTurn(named.turnId)).toBe(fileJob);
    const holds = await withBusiness(t.db, business, (scope) => whichJobHolds(scope));
    expect(holds.filter((hold) => hold.turnId === named.turnId)).toEqual([]);
  });

  it('routes to the one live job and leaves an open file about a different job untouched', async () => {
    const phone = mobile();
    let calls = 0;
    const desk: DeskLike = {
      handleTurn: async (file) => {
        calls += 1;
        return answered(file.parties[0]!.personId);
      },
      clockPass: noDesk.clockPass,
    };
    const lead = await writesIn(phone, 'Can you quote a shelf?');
    await handleInboundTurn(t.db, business, lead.turnId, { desk, now: () => NOW, quietMs: 0 });
    const stored = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, lead.partyId));
    if (!stored?.jobId) throw new Error('the enquiry opened no job');
    const [liveId] = await liveJobs(lead.partyId, [business.parties.contractor]);
    const before = await jobsOf(lead.partyId);

    const reply = await writesIn(phone, 'The tap is dripping again.');
    const outcome = await handleInboundTurn(t.db, business, reply.turnId, {
      desk,
      now: () => NOW,
      quietMs: 0,
    });
    expect(calls).toBe(1);
    expect(outcome).toEqual({
      outcome: 'routed',
      caseFileId: null,
      turnIds: [reply.turnId],
      contractorPartyId: business.parties.contractor,
      jobId: liveId,
    });
    expect(await jobOfTurn(reply.turnId)).toBe(liveId);
    expect(await jobsOf(lead.partyId)).toEqual(before);
    const still = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, lead.partyId));
    expect(still?.file.id).toBe(stored.file.id);
    expect(still?.jobId).toBe(stored.jobId);
    expect(still?.file.turns.map((turn) => turn.id)).not.toContain(reply.turnId);
    const thread = await withBusiness(t.db, business, (scope) =>
      readHandymanThread(scope, {
        jobId: liveId!,
        partyId: business.parties.contractor,
        desk: false,
        now: NOW,
      }),
    );
    expect(thread?.messages.map((m) => m.id)).toContain(reply.turnId);
  });

  it('holds a message between live jobs with no file, and closes a file whose job has ended', async () => {
    const phone = mobile();
    const desk: DeskLike = {
      handleTurn: async (file) => answered(file.parties[0]!.personId),
      clockPass: noDesk.clockPass,
    };
    const lead = await writesIn(phone, 'Hello.');
    await handleInboundTurn(t.db, business, lead.turnId, { desk, now: () => NOW, quietMs: 0 });
    const stored = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, lead.partyId));
    const enquiryId = stored?.jobId;
    if (!enquiryId) throw new Error('the enquiry opened no job');
    const [jobA, jobB] = await liveJobs(lead.partyId, [
      business.parties.contractor,
      business.parties.vatContractor,
    ]);
    await setStage(enquiryId, 'enquiry', 'done');
    const before = await jobsOf(lead.partyId);

    const reply = await writesIn(phone, 'Which visit is this about?');
    const outcome = await handleInboundTurn(t.db, business, reply.turnId, {
      desk: noDesk,
      now: () => NOW,
      quietMs: 0,
    });
    expect(outcome).toMatchObject({ outcome: 'held_for_job', turnIds: [reply.turnId] });
    expect(new Set((outcome as { jobIds: string[] }).jobIds)).toEqual(new Set([jobA, jobB]));
    expect(await jobOfTurn(reply.turnId)).toBeNull();
    expect(await jobsOf(lead.partyId)).toEqual(before);
    expect(await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, lead.partyId))).toBeNull();
    const [finished] = await t.admin<{ is_open: boolean; stage: string }>(
      `select is_open, stage from case_files where id = $1`,
      [stored!.file.id],
    );
    expect(finished).toEqual({ is_open: false, stage: 'done' });
  });

  it('opens a new enquiry for a later message once Ben has closed a hold and every job has ended', async () => {
    const phone = mobile();
    const first = await writesIn(phone, 'Is it still on?');
    const [jobA, jobB] = await liveJobs(first.partyId, [
      business.parties.contractor,
      business.parties.vatContractor,
    ]);
    const reply = await writesIn(phone, 'Just checking.');
    await handleInboundTurn(t.db, business, reply.turnId, { desk: noDesk, now: () => NOW, quietMs: 0 });
    await setStage(jobA!, 'accepted', 'done');
    await setStage(jobB!, 'accepted', 'cancelled');
    const BEN = partyActor(business.parties.operator);
    expect(
      await withBusiness(t.db, business, (scope) => closeHeldTurn(scope, { turnId: first.turnId, by: BEN })),
    ).toBe('done');
    expect(await jobOfTurn(first.turnId)).toBeNull();
    expect(await jobOfTurn(reply.turnId)).toBeNull();

    let read = false;
    const desk: DeskLike = {
      handleTurn: async (file) => {
        read = true;
        return answered(file.parties[0]!.personId);
      },
      clockPass: noDesk.clockPass,
    };
    const later = await writesIn(phone, 'I have a new job.');
    const outcome = await handleInboundTurn(t.db, business, later.turnId, {
      desk,
      now: () => NOW,
      quietMs: 0,
    });
    expect(read).toBe(true);
    expect(outcome.outcome).toBe('handled');
    const fresh = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, first.partyId));
    expect(fresh?.jobId).toBe(await jobOfTurn(later.turnId));
    expect(fresh?.jobId).not.toBe(jobA);
    expect(fresh?.jobId).not.toBe(jobB);
    for (const jobId of [jobA!, jobB!]) {
      const partyId = jobId === jobA ? business.parties.contractor : business.parties.vatContractor;
      const thread = await withBusiness(t.db, business, (scope) =>
        readHandymanThread(scope, { jobId, partyId, desk: false, now: NOW }),
      );
      expect(thread?.messages.map((m) => m.id)).not.toContain(later.turnId);
    }
  });
});

describe('a date change on a booked job a handyman holds', () => {
  /** Her file is open on the job, which is booked with the handyman. */
  async function booked() {
    const phone = mobile();
    const opening: DeskLike = {
      handleTurn: async (file) => answered(file.parties[0]!.personId),
      clockPass: async () => {
        throw new Error('no clock pass');
      },
    };
    const lead = await writesIn(phone, 'Can you fix a dripping tap?');
    await handleInboundTurn(t.db, business, lead.turnId, { desk: opening, now: () => NOW, quietMs: 0 });
    const stored = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, lead.partyId));
    const jobId = stored?.jobId;
    if (!jobId) throw new Error('the enquiry opened no job');
    await setStage(jobId, 'enquiry', 'accepted');
    await assignLead(jobId, business.parties.contractor);
    await setStage(jobId, 'accepted', 'scheduled');
    return { phone, jobId, fileId: stored.file.id };
  }

  /** A desk that would send the picker, were it asked. */
  function pickerDesk() {
    const asked: TurnOptions[] = [];
    const desk: DeskLike = {
      handleTurn: async (file, _turn, opts = {}) => {
        asked.push(opts);
        return { ...answered(file.parties[0]!.personId), decision: 'send', delivered: true };
      },
      clockPass: async () => {
        throw new Error('no clock pass');
      },
    };
    return { desk, asked };
  }

  it.each([
    "the tap's dripping again, can he come another day this week and bring a washer",
    'Can we move the booking to another day?',
  ])('goes to the handyman and the desk is never asked (rulings 274, 275): %s', async (body) => {
    const { phone, jobId, fileId } = await booked();
    const { desk, asked } = pickerDesk();
    const move = await writesIn(phone, body);
    const outcome = await handleInboundTurn(t.db, business, move.turnId, {
      desk,
      now: () => NOW,
      quietMs: 0,
    });
    expect(asked).toEqual([]);
    expect(outcome).toMatchObject({
      outcome: 'routed',
      turnIds: [move.turnId],
      contractorPartyId: business.parties.contractor,
    });
    expect([fileId, null]).toContain((outcome as { caseFileId: string | null }).caseFileId);
    const thread = await withBusiness(t.db, business, (scope) =>
      readHandymanThread(scope, { jobId, partyId: business.parties.contractor, desk: false, now: NOW }),
    );
    expect(thread?.messages.map((m) => m.id)).toContain(move.turnId);
  });

  it.each([
    'Please cancel the booking, if there is no cancellation fee',
    'Please cancel the booking unless there is a fee',
    'Please cancel the booking as long as there is no fee',
    'Please cancel the booking provided there is no fee',
    'Cancel the booking and rebook for Thursday',
    'Cancel the booking and move it to Thursday',
    'Cancel the booking and choose another day',
    'Cancel the booking and do Thursday instead',
  ])(
    'routes a qualified cancellation and sends her the date picker, Ben carded only when it cannot go: %s',
    async (body) => {
      const { phone, jobId } = await booked();
      const { desk, asked } = pickerDesk();
      const message = await writesIn(phone, body);
      const outcome = await handleInboundTurn(t.db, business, message.turnId, {
        desk,
        now: () => NOW,
        quietMs: 0,
      });
      expect(asked).toEqual([]);
      expect(outcome).toMatchObject({ outcome: 'routed', contractorPartyId: business.parties.contractor });
      const cards = async () =>
        (await withBusiness(t.db, business, listOpenExceptions)).filter((e) => e.jobId === jobId);
      // Not a card at once (ruling 252, the founder’s decision of 18 Nov 2026): the date picker is queued for her.
      expect(await cards()).toEqual([]);
      const [work] = await t.admin<{
        payload: { jobId: string; reason: 'booking_change'; subjectId: string };
      }>(`select payload from queue.jobs where type = 'booking.day_move' and payload->>'subjectId' = $1`, [
        message.turnId,
      ]);
      expect(work?.payload).toEqual({ jobId, reason: 'booking_change', subjectId: message.turnId });
      // This booking was not paid online, so its quote page has no picker: Ben has the card, as before.
      expect(
        await runDayMove(t.db, business, work!.payload, { gate: { providers }, now: NOW }),
      ).toMatchObject({ outcome: 'carded', reason: 'not_paid_online' });
      expect((await cards()).map((e) => [e.reason, e.key])).toEqual([
        ['booking_change', `booking_change:${jobId}`],
      ]);
    },
  );

  it('puts a cancellation on Ben’s desk on a card that holds nothing, and still routes it (ruling 139)', async () => {
    const { phone, jobId } = await booked();
    const { desk, asked } = pickerDesk();
    const off = await writesIn(phone, "Sorry, I need to cancel the job altogether, I've sold the flat");
    const outcome = await handleInboundTurn(t.db, business, off.turnId, { desk, now: () => NOW, quietMs: 0 });
    expect(asked).toEqual([]);
    expect(outcome).toMatchObject({ outcome: 'routed', contractorPartyId: business.parties.contractor });
    const cards = (await withBusiness(t.db, business, listOpenExceptions)).filter((e) => e.jobId === jobId);
    expect(cards.map((e) => [e.kind, e.reason, e.key])).toContainEqual([
      'held',
      'booking_cancelled',
      `booking_cancelled:${jobId}`,
    ]);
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
