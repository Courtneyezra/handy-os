/**
 * Who the lead agent is told wrote a message. The handyman's own in-app send lands on the job's case
 * file as an outbound turn to the customer, and the agent must read it as the handyman's, not Ben's:
 * "the handyman said he is on his way" and "Ben said" are different facts to a customer.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { leadThreadOf } from '@handy-os/agents';
import { receiveMessage, sendHandymanMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  createCaseFile,
  landPersonMessage,
  loadCaseFile,
  openEnquiryJob,
  saveCaseFile,
} from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';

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

it("reads the handyman's own message to the customer as the handyman's, and Ben's as Ben's", async () => {
  const phone = '+447700900641';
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
  const stored = await withBusiness(t.db, business, async (scope) => {
    const { jobId } = await openEnquiryJob(scope, { customerPartyId: inbound.partyId, by: actor });
    const { file } = openConversation(
      { personId: inbound.partyId, address: phone, text: 'My tap is leaking', at: now().toISOString() },
      { now, newId: () => randomUUID() },
    );
    const created = await createCaseFile(scope, {
      file,
      conversationId: inbound.conversationId,
      partyId: inbound.partyId,
      jobId,
      by: actor,
    });
    const assignmentId = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id: assignmentId,
      businessId: scope.businessId,
      jobId,
      contractorPartyId: business.parties.contractor,
      role: 'lead',
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor,
      subjectId: assignmentId,
      payload: { jobId, contractorPartyId: business.parties.contractor, role: 'lead' },
      idempotencyKey: randomUUID(),
    });
    return created;
  });

  const sent = await sendHandymanMessage(
    t.db,
    business,
    {
      jobId: stored.jobId!,
      contractorPartyId: business.parties.contractor,
      text: 'On my way over.',
      idempotencyKey: randomUUID(),
    },
    { providers, now },
  );
  if (sent.outcome !== 'sent') throw new Error(sent.outcome);

  // Ben's own reply on the same case, landed the way the desk lands it: a person's send, as the operator.
  const benTurnId = randomUUID();
  await withBusiness(t.db, business, async (scope) => {
    const held = (await loadCaseFile(scope, stored.file.id))!;
    const landed = landPersonMessage(
      {
        file: held.file,
        partyId: inbound.partyId,
        approver: partyActor(business.parties.operator),
        channel: 'whatsapp',
        window: { state: 'open', reason: 'test', opensUntil: null },
        bubbles: [{ text: 'We will ring you this afternoon.', gapMs: 0 }],
        turnId: benTurnId,
        sendId: randomUUID(),
      },
      { now },
    );
    if (!landed.ok) throw new Error(landed.reason);
    await saveCaseFile(scope, held, { by: actor, now: now() });
  });

  const read = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, stored.file.id));
  const { messages, byTurn } = leadThreadOf(read!.file);
  const author = (turnId: string) => messages[byTurn.get(turnId)! - 1]!.from;
  expect(messages[0]!.from).toBe('customer');
  expect(author(sent.turnId)).toBe('handyman');
  expect(author(benTurnId)).toBe('ben');
});
