import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusiness,
} from '@handy-os/db/testing';
import { createCaseFile, loadCaseFile, openEnquiryJob, saveCaseFile } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { callFile, confirmedBenFacts, confirmBenCallFacts, readBenCalls, storedCallFile } from './call-facts';
import { receiveMessage } from './inbound';
import { sendHandymanMessage } from './handyman-thread';
import { createFakeProviders } from './providers/fakes';

let t: TestDatabase;
let business: SeededBusiness;
const providers = createFakeProviders();
const actor = systemActor('test');
const now = () => new Date('2026-10-18T10:00:00Z');
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());
let serial = 780;
async function cases(assigned = false) {
  const phone = `+447700900${serial++}`;
  const inbound = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body: 'My tap is leaking',
      providerMessageId: randomUUID(),
    },
    { now },
  );
  if (inbound.outcome !== 'recorded') throw new Error(inbound.outcome);
  return withBusiness(t.db, business, async (scope) => {
    const files = [];
    for (const [i, text] of ['tap repair', 'fence repair'].entries()) {
      const { jobId } = await openEnquiryJob(scope, { customerPartyId: inbound.partyId, by: actor });
      const { file } = openConversation(
        { personId: inbound.partyId, address: phone, text, at: new Date(now().getTime() + i).toISOString() },
        { now: () => new Date(now().getTime() + i), newId: () => randomUUID() },
      );
      file.job.type = text;
      files.push(
        await createCaseFile(scope, {
          file,
          conversationId: inbound.conversationId,
          partyId: inbound.partyId,
          jobId,
          by: actor,
        }),
      );
      if (assigned && i === 0) {
        const id = randomUUID();
        await scope.tx.insert(schema.assignments).values({
          id,
          businessId: scope.businessId,
          jobId,
          contractorPartyId: business.parties.contractor,
          role: 'lead',
        });
        await appendEvent(scope, {
          type: 'assignment.made',
          actor,
          subjectId: id,
          payload: { jobId, contractorPartyId: business.parties.contractor, role: 'lead' },
          idempotencyKey: randomUUID(),
        });
      }
    }
    return { older: files[0]!, newer: files[1]!, phone };
  });
}
it('lands a handyman’s message on its older job’s case', async () => {
  const { older, newer } = await cases(true);
  const result = await sendHandymanMessage(
    t.db,
    business,
    {
      jobId: older.jobId!,
      contractorPartyId: business.parties.contractor,
      text: 'The replacement washer is fitted.',
      idempotencyKey: randomUUID(),
    },
    { providers, now },
  );
  expect(result.outcome).toBe('sent');
  if (result.outcome !== 'sent') throw new Error(result.outcome);
  const [oldFile, newFile] = await withBusiness(t.db, business, async (scope) => [
    await loadCaseFile(scope, older.file.id),
    await loadCaseFile(scope, newer.file.id),
  ]);
  expect(oldFile!.file.turns.some((turn) => turn.id === result.turnId)).toBe(true);
  expect(newFile!.file.turns.some((turn) => turn.id === result.turnId)).toBe(false);
});
it('keeps call facts and the transcript on the bridge’s older job', async () => {
  const { older, newer } = await cases();
  const bridgeId = randomUUID();
  const facts = { name: 'Riley Example', postcode: 'NG9 2AB', job: 'tap repair', fit: 'clear' as const };
  await withBusiness(t.db, business, async (scope) => {
    const [bridge] = await scope.tx
      .insert(schema.bridgeCalls)
      .values({
        id: bridgeId,
        businessId: scope.businessId,
        jobId: older.jobId,
        customerPartyId: older.partyId,
        conversationId: older.conversationId,
        direction: 'inbound',
        status: 'completed',
        whisper: '',
        occurredAt: now(),
        updatedAt: now(),
      })
      .returning();
    await appendEvent(scope, {
      type: 'bridge.opened',
      actor,
      subjectId: bridgeId,
      payload: { direction: 'inbound', status: 'completed' },
      idempotencyKey: randomUUID(),
    });
    const held = await callFile(scope, bridge!);
    expect(held!.file.id).toBe(older.file.id);
    await saveCaseFile(scope, held!, { by: actor, now: now() });
    expect(await confirmBenCallFacts(scope, bridgeId, facts, actor, now())).toEqual({ saved: true });
  });
  await withBusiness(t.db, business, async (scope) => {
    const calls = await readBenCalls(scope);
    expect(calls.items.find((c) => c.bridgeId === bridgeId)!.facts).toEqual(facts);
    const oldFile = await loadCaseFile(scope, older.file.id);
    const newFile = await loadCaseFile(scope, newer.file.id);
    expect(confirmedBenFacts(oldFile!, bridgeId)).toEqual(facts);
    expect(confirmedBenFacts(newFile!, bridgeId)).toBeNull();
    expect(
      (await storedCallFile(scope, {
        id: bridgeId,
        jobId: older.jobId,
        customerPartyId: older.partyId,
        turnId: null,
      }))!.file.id,
    ).toBe(older.file.id);
  });
});

it('closes ended cases before attaching a call with no known job to the sole remaining case', async () => {
  const { older, newer } = await cases();
  await withBusiness(t.db, business, async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({ stage: 'closed' })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, older.jobId!)));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor,
      subjectId: older.jobId!,
      payload: { from: 'enquiry', to: 'closed' },
      idempotencyKey: randomUUID(),
    });
    const id = randomUUID();
    const [bridge] = await scope.tx
      .insert(schema.bridgeCalls)
      .values({
        id,
        businessId: scope.businessId,
        customerPartyId: older.partyId,
        conversationId: older.conversationId,
        direction: 'inbound',
        status: 'completed',
        whisper: '',
        occurredAt: now(),
        updatedAt: now(),
      })
      .returning();
    await appendEvent(scope, {
      type: 'bridge.opened',
      actor,
      subjectId: id,
      payload: { direction: 'inbound', status: 'completed' },
      idempotencyKey: randomUUID(),
    });
    const held = await callFile(scope, bridge!);
    expect(held!.file.id).toBe(newer.file.id);
    await saveCaseFile(scope, held!, { by: actor, now: now() });
    expect((await loadCaseFile(scope, older.file.id))!.file.stage).toBe('done');
  });
});

// Intent: part 1 of the approved landlord-chat plan keeps a landlord's questions about their record in
// one conversation that is no piece of work, so a call is never taken to be about it.
it('puts a call with no known job on the landlord’s one job, past their account conversation', async () => {
  const { older, newer } = await cases();
  await withBusiness(t.db, business, async (scope) => {
    older.file.landlordAccount = true;
    await saveCaseFile(scope, older, { by: actor, now: now() });
    const id = randomUUID();
    const [bridge] = await scope.tx
      .insert(schema.bridgeCalls)
      .values({
        id,
        businessId: scope.businessId,
        customerPartyId: older.partyId,
        conversationId: older.conversationId,
        direction: 'outbound',
        status: 'completed',
        whisper: '',
        occurredAt: now(),
        updatedAt: now(),
      })
      .returning();
    await appendEvent(scope, {
      type: 'bridge.opened',
      actor,
      subjectId: id,
      payload: { direction: 'outbound', status: 'completed' },
      idempotencyKey: randomUUID(),
    });
    expect((await callFile(scope, bridge!))!.file.id).toBe(newer.file.id);
  });
});
