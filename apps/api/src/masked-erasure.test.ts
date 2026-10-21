import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusiness,
} from '@handy-os/db/testing';
import { createParty, addIdentifier } from '@handy-os/identity';
import { openEnquiryJob } from '@handy-os/desk';
import { eraseParty } from '@handy-os/compliance';
import {
  beginMaskedCall,
  openJobMaskedSession,
  receiveMessage,
  relayMaskedTurn,
  recordCallRecording,
} from '@handy-os/comms';
import { createFakeProviders, setTestSetting } from '@handy-os/comms/testing';

let t: TestDatabase;
let business: SeededBusiness;
const by = systemActor('test');
const now = new Date('2026-10-18T12:00:00Z');
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  await setTestSetting(t.db, business, 'call.pool_numbers', ['+447700900950', '+447700900951'], now);
});
afterAll(() => t.close());

it('erases relayed customer words and handyman-placed recordings while preserving unrelated work', async () => {
  const providers = createFakeProviders();
  const placed = async (phone: string) =>
    withBusiness(t.db, business, async (scope) => {
      const partyId = await createParty(scope, { displayName: 'Robin Example', createdFrom: 'staff', by });
      await addIdentifier(scope, {
        partyId,
        address: { kind: 'phone_e164', value: phone },
        source: 'staff',
        by,
      });
      const { jobId } = await openEnquiryJob(scope, { customerPartyId: partyId, by });
      const assignmentId = randomUUID();
      await scope.tx
        .insert(schema.assignments)
        .values({
          id: assignmentId,
          businessId: scope.businessId,
          jobId,
          contractorPartyId: business.parties.contractor,
          role: 'lead',
        });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: by,
        subjectId: assignmentId,
        payload: { jobId, contractorPartyId: business.parties.contractor, role: 'lead' },
        idempotencyKey: `test:assignment:${assignmentId}`,
        jobId,
      });
      const session = await openJobMaskedSession(
        scope,
        { jobId, contractorPartyId: business.parties.contractor, by },
        now,
      );
      if (!session) throw new Error('no masked session');
      return { partyId, jobId, phone, session };
    });
  const customer = await placed('+447700900801');
  const other = await placed('+447700900802');
  const copies: string[] = [];
  const recordings: string[] = [];
  const reports: Array<{ providerCallId: string; recordingId: string }> = [];
  for (const job of [customer, other]) {
    const received = await receiveMessage(
      t.db,
      business,
      {
        channel: 'sms',
        from: job.phone,
        to: job.session.poolNumber,
        body: 'Please repair my gate.',
        providerMessageId: randomUUID(),
      },
      { now: () => now },
    );
    if (received.outcome !== 'recorded') throw new Error('not recorded');
    expect(
      await relayMaskedTurn(t.db, business, received.turnId, { providers, now: () => now }),
    ).toMatchObject({ outcome: 'relayed', send: { outcome: 'sent' } });
    const report = { providerCallId: randomUUID(), recordingId: randomUUID() };
    reports.push(report);
    await withBusiness(t.db, business, (scope) =>
      beginMaskedCall(
        scope,
        {
          callSid: report.providerCallId,
          from: business.contractorPhone,
          to: job.session.poolNumber,
        },
        { publicBaseUrl: 'https://api.handy.invalid', now },
      ),
    );
    const recorded = await recordCallRecording(t.db, business, report);
    if (recorded.outcome !== 'recording_attached') throw new Error('recording not attached');
    recordings.push(recorded.documentId);
    const [copy] = await withBusiness(t.db, business, (scope) =>
      scope.tx
        .select({ id: schema.turns.id })
        .from(schema.turns)
        .where(and(eq(schema.turns.jobId, job.jobId), eq(schema.turns.direction, 'outbound'))),
    );
    copies.push(copy!.id);
  }
  const deleted: string[] = [];
  expect(
    await eraseParty(
      t.db,
      business,
      { partyId: customer.partyId, verifiedBy: 'call_back', by, now },
      {
        files: {
          delete: async (key) => {
            deleted.push(key);
          },
        },
      },
    ),
  ).toMatchObject({ outcome: 'erased' });
  await withBusiness(t.db, business, async (scope) => {
    for (const [index, id] of copies.entries()) {
      const [turn] = await scope.tx.select().from(schema.turns).where(eq(schema.turns.id, id));
      expect(turn!.redactedAt !== null).toBe(index === 0);
      if (index === 0) expect(turn!.body).not.toContain('repair my gate');
    }
    for (const [index, id] of recordings.entries()) {
      const [document] = await scope.tx.select().from(schema.documents).where(eq(schema.documents.id, id));
      expect(document!.erasedAt !== null).toBe(index === 0);
      expect(deleted.includes(document!.storageKey)).toBe(index === 0);
    }
  });
  expect(await recordCallRecording(t.db, business, { ...reports[0]!, recordingId: randomUUID() })).toEqual({
    outcome: 'refused',
    reason: 'erased',
  });
  expect(
    await recordCallRecording(t.db, business, { ...reports[1]!, recordingId: randomUUID() }),
  ).toMatchObject({ outcome: 'recording_attached' });
});
