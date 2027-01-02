import { randomUUID } from 'node:crypto';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { partyActor } from '@handy-os/contracts';
import { setPayerName } from '@handy-os/identity';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { eraseParty, type FileEraser } from './erasure';
import { keepInboundForRetry, keepStaffEmail, retryInboundReceipt } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { memoryObjectStore } from '@handy-os/money';
import { recordAgentDecision } from '@handy-os/desk';
import { draftAgentQuote } from '@handy-os/quoting';
import { holdPriceForBen } from '@handy-os/quoting/testing';
import { ERASED_NAME, ERASED_WORDS } from './redact';
import { seedCustomerHistory, type CustomerHistory } from './testing';

/** Every table a person's words or contact details can sit in. */
const PERSONAL_TABLES = [
  'parties',
  'party_identifiers',
  'properties',
  'turns',
  'case_files',
  'bridge_calls',
  'exceptions',
  'documents',
  'decision_rationales',
  'inbound_receipts',
  'email_log',
  'spam_tags',
];

class Files implements FileEraser {
  readonly kept = new Map<string, Uint8Array>();
  failNext = false;
  async put(key: string, bytes: Uint8Array) {
    this.kept.set(key, bytes);
  }
  async delete(key: string) {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('the file store could not be reached (DELETE)');
    }
    this.kept.delete(key);
  }
}

let t: TestDatabase;
let seeded: SeededBusinesses;
const at = new Date('2026-03-02T10:00:00Z');
const now = new Date('2026-10-18T09:00:00Z');

const person = (n: number) => ({
  name: `Odalys Brankworth${n}`,
  phone: `+4477009008${String(n).padStart(2, '0')}`,
  email: `odalys${n}@example.invalid`,
  street: `${n} Wharfdale Close`,
  postcode: 'DE72 3ZZ',
  at,
});

async function rowsMentioning(businessId: string, words: string[]): Promise<string[]> {
  const found: string[] = [];
  for (const table of PERSONAL_TABLES) {
    const rows = await t.admin<{ row: unknown }>(
      `select row_to_json(x) as row from ${table} x where business_id = $1`,
      [businessId],
    );
    for (const { row } of rows) {
      const text = JSON.stringify(row);
      for (const word of words) if (text.includes(word)) found.push(`${table}: ${word}`);
    }
  }
  return found;
}

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());

describe('erasing a customer', () => {
  let files: Files;
  let history: CustomerHistory;
  let other: CustomerHistory;
  const ben = () => partyActor(seeded.first.parties.operator);

  beforeAll(async () => {
    files = new Files();
    history = await seedCustomerHistory(t.db, seeded.first.businessId, { ...person(1), files });
    other = await seedCustomerHistory(t.db, seeded.second.businessId, { ...person(1), files });
  });

  it('removes their words, contact details and files, keeps the record of the work, and leaves the event record', async () => {
    const eventsBefore = await t.admin<{ id: string; payload: unknown }>(
      'select id, payload from events where business_id = $1 order by seq',
      [seeded.first.businessId],
    );
    expect(await rowsMentioning(seeded.first.businessId, history.words)).not.toEqual([]);

    const outcome = await eraseParty(
      t.db,
      { businessId: seeded.first.businessId },
      { partyId: history.partyId, verifiedBy: 'call_back', by: ben(), now },
      { files },
    );
    expect(outcome).toMatchObject({
      outcome: 'erased',
      redacted: {
        turns: 3,
        case_files: 1,
        documents: 3,
        bridge_calls: 1,
        properties: 1,
        exceptions: 1,
        decision_rationales: 1,
        party_identifiers: 2,
        parties: 1,
      },
      kept: { jobs: 1, documents: 1 },
    });

    // Nothing they said or that identifies them is left in any row.
    expect(await rowsMentioning(seeded.first.businessId, history.words)).toEqual([]);
    const [party] = await t.admin<{ display_name: string; erased_at: Date | null }>(
      'select display_name, erased_at from parties where id = $1',
      [history.partyId],
    );
    expect(party).toMatchObject({ display_name: ERASED_NAME });
    expect(party?.erased_at).not.toBeNull();

    // Intent (HAO-269 change 6): erasing a customer removes the summary of their call.
    const [call] = await t.admin<{ body: string; call_summary: string | null }>(
      'select body, call_summary from turns where id = $1',
      [history.callTurnId],
    );
    expect(call).toEqual({ body: '', call_summary: null });

    // Their photo, recording and transcript are gone from the store; the invoice PDF is kept.
    expect(files.kept.has(history.documents.photo.storageKey)).toBe(false);
    expect(files.kept.has(history.documents.recording.storageKey)).toBe(false);
    expect(files.kept.has(history.documents.transcript.storageKey)).toBe(false);
    expect(files.kept.has(history.documents.invoicePdf.storageKey)).toBe(true);

    // The job stays, with its stage, pointing at the property that lost its address.
    const [job] = await t.admin<{ stage: string; property_id: string }>(
      'select stage, property_id from jobs where id = $1',
      [history.jobId],
    );
    expect(job).toEqual({ stage: 'done', property_id: history.propertyId });

    // Every event recorded before is still there, unchanged; the new ones carry ids and reasons only.
    const eventsAfter = await t.admin<{ id: string; payload: unknown; type: string }>(
      'select id, payload, type from events where business_id = $1 order by seq',
      [seeded.first.businessId],
    );
    expect(eventsAfter.slice(0, eventsBefore.length).map(({ id, payload }) => ({ id, payload }))).toEqual(
      eventsBefore,
    );
    const added = eventsAfter.slice(eventsBefore.length);
    expect(added.map((e) => e.type)).toContain('erasure.completed');
    for (const word of history.words) expect(JSON.stringify(added)).not.toContain(word);

    // The agent's rationale about their case is emptied; the decision's event still names its row.
    const [rationale] = await t.admin<{ rationale: string; redacted_at: Date | null }>(
      'select rationale, redacted_at from decision_rationales where id = $1',
      [history.decisionId],
    );
    expect(rationale).toEqual({ rationale: '', redacted_at: now });
    const [decided] = await t.admin<{ payload: { decisionId: string } }>(
      "select payload from events where type = 'agent.decided' and subject_id = $1",
      [history.caseFileId],
    );
    expect(decided?.payload).toMatchObject({ decisionId: history.decisionId });
    expect(decided?.payload).not.toHaveProperty('rationale');

    const [request] = await t.admin<{ verified_by: string; completed_at: Date | null }>(
      'select verified_by, completed_at from erasure_requests where party_id = $1',
      [history.partyId],
    );
    expect(request?.verified_by).toBe('call_back');
    expect(request?.completed_at).not.toBeNull();
  });

  it('leaves the same person in another business alone', async () => {
    expect(await rowsMentioning(seeded.second.businessId, other.words)).not.toEqual([]);
    expect(files.kept.has(other.documents.photo.storageKey)).toBe(true);
  });

  it('changes nothing when run again', async () => {
    const outcome = await eraseParty(
      t.db,
      { businessId: seeded.first.businessId },
      { partyId: history.partyId, verifiedBy: 'call_back', by: ben(), now },
      { files },
    );
    expect(outcome.outcome).toBe('erased');
    if (outcome.outcome !== 'erased') return;
    expect(Object.values(outcome.redacted).every((n) => n === 0)).toBe(true);
  });

  // The approved payer-name plan: a name they put on a quote goes with them.
  it('erases the payer they named', async () => {
    // Both in one business: row-level security would hide another business's rows whatever erasure did.
    const name = async (n: 49 | 50) => {
      const businessId = seeded.first.businessId;
      const customer = await seedCustomerHistory(t.db, businessId, { ...person(n), files });
      const named = await withBusiness(t.db, { businessId }, (scope) =>
        setPayerName(scope, {
          jobId: customer.jobId,
          name: 'Orla Penhallow',
          createdFrom: 'staff',
          by: ben(),
        }),
      );
      expect(named).toEqual({ ok: true, changed: true });
      return customer;
    };
    const payerName = async (jobId: string) =>
      (
        await t.admin<{ display_name: string }>(
          'select p.display_name from jobs j join parties p on p.id = j.payer_party_id where j.id = $1',
          [jobId],
        )
      )[0]?.display_name;
    const mine = await name(49);
    const theirs = await name(50);

    const erase = (partyId: string) =>
      eraseParty(
        t.db,
        { businessId: seeded.first.businessId },
        { partyId, verifiedBy: 'call_back', by: ben(), now },
        { files },
      );
    expect(await erase(mine.partyId)).toMatchObject({ outcome: 'erased', redacted: { parties: 2 } });
    expect(await payerName(mine.jobId)).toBe(ERASED_NAME);
    expect(await payerName(theirs.jobId)).toBe('Orla Penhallow');
    // The tests after this one search the whole business for this household's words.
    await erase(theirs.partyId);
  });

  // A message intake failed on is now kept with its words, so erasure must reach it before it is ever
  // a turn.
  it('removes a kept message that never became a turn, and its queued try takes nothing in', async () => {
    const customer = await seedCustomerHistory(t.db, seeded.first.businessId, { ...person(47), files });
    const words = 'The side return drain is blocked again';
    const providerMessageId = `SM${randomUUID().replaceAll('-', '')}`;
    await keepInboundForRetry(
      t.db,
      seeded.first,
      {
        channel: 'whatsapp',
        from: `whatsapp:${person(47).phone}`,
        to: `whatsapp:${seeded.first.businessPhone}`,
        body: words,
        providerMessageId,
        profileName: person(47).name,
      },
      new Error('could not extend file'),
      { now: () => at },
    );

    const outcome = await eraseParty(
      t.db,
      { businessId: seeded.first.businessId },
      { partyId: customer.partyId, verifiedBy: 'call_back', by: ben(), now },
      { files },
    );
    expect(outcome).toMatchObject({ outcome: 'erased', redacted: { inbound_receipts: 1 } });
    expect(await rowsMentioning(seeded.first.businessId, [...customer.words, words])).toEqual([]);

    const [kept] = await t.admin<{ id: string }>(
      'select id from inbound_receipts where provider_message_id = $1',
      [providerMessageId],
    );
    expect(await retryInboundReceipt(t.db, seeded.first, kept!.id, { now: () => now })).toBe('skipped');
    expect(
      await t.admin('select status, sender, body from inbound_receipts where id = $1', [kept!.id]),
    ).toEqual([{ status: 'refused', sender: null, body: '' }]);
    expect(await t.admin('select id from turns where delivery_id = $1', [providerMessageId])).toEqual([]);
  });

  // The HAO-849 plan: the email log is in the erasure register, so mail a customer sent to a staff
  // address goes with them, attachment included.
  it('removes mail the customer sent to a staff address, with its attachment', async () => {
    const customer = await seedCustomerHistory(t.db, seeded.first.businessId, { ...person(48), files });
    const store = memoryObjectStore({ durability: 'stored' });
    const provider = createFakeProviders().email;
    const emailId = `erasure-email-${randomUUID()}`;
    const words = 'The skirting board behind the boiler has rotted';
    provider.attachments.set(`${emailId}/a`, { bytes: new Uint8Array([9, 9]), contentType: 'image/png' });
    await keepStaffEmail(
      t.db,
      seeded.first,
      {
        id: emailId,
        from: `${person(48).name} <${person(48).email}>`,
        to: ['maintenance@handyservices.app'],
        subject: 'Rotten skirting',
        text: words,
        html: null,
        headers: {},
        messageId: null,
        receivedAt: at.toISOString(),
        attachments: [{ id: 'a', filename: 'board.png', contentType: 'image/png', size: 2, inline: false }],
      },
      'webhook',
      { email: provider, store },
    );
    const other = await keepStaffEmail(
      t.db,
      seeded.first,
      {
        id: `${emailId}-bystander`,
        from: 'Sam <sam@supplier.example.invalid>',
        to: ['maintenance@handyservices.app'],
        subject: 'Supplier invoice',
        text: 'Invoice',
        html: null,
        headers: {},
        messageId: null,
        attachments: [],
      },
      'webhook',
      { email: provider, store },
    );
    expect(other).toBe('kept');

    const outcome = await eraseParty(
      t.db,
      { businessId: seeded.first.businessId },
      { partyId: customer.partyId, verifiedBy: 'call_back', by: ben(), now },
      { files: store },
    );
    expect(outcome).toMatchObject({ outcome: 'erased', redacted: { email_log: 1 } });
    expect(
      await t.admin(
        'select from_address, subject, body_text, attachments from email_log where provider_email_id = $1',
        [emailId],
      ),
    ).toEqual([{ from_address: null, subject: null, body_text: null, attachments: [] }]);
    expect(await store.get(`${seeded.first.businessId}/email-log/${emailId}/a`)).toBeNull();
    // Mail from somebody else is not theirs to erase.
    expect(
      await t.admin('select subject from email_log where provider_email_id = $1', [`${emailId}-bystander`]),
    ).toEqual([{ subject: 'Supplier invoice' }]);
  });

  it('removes mail kept before its sender was anyone, found by the sender address, with its attachment', async () => {
    const who = person(49);
    const store = memoryObjectStore({ durability: 'stored' });
    const provider = createFakeProviders().email;
    const emailId = `erasure-early-${randomUUID()}`;
    provider.attachments.set(`${emailId}/a`, { bytes: new Uint8Array([7]), contentType: 'image/png' });
    // Kept first: nobody holds this address yet, so the row is linked to no party.
    await keepStaffEmail(
      t.db,
      seeded.first,
      {
        id: emailId,
        from: who.email,
        to: ['maintenance@handyservices.app'],
        subject: 'Damp patch',
        text: 'There is a damp patch on the landing ceiling',
        html: null,
        headers: {},
        messageId: null,
        attachments: [{ id: 'a', filename: 'damp.png', contentType: 'image/png', size: 1, inline: false }],
      },
      'webhook',
      { email: provider, store },
    );
    const customer = await seedCustomerHistory(t.db, seeded.first.businessId, { ...who, files });
    expect(await t.admin('select party_id from email_log where provider_email_id = $1', [emailId])).toEqual([
      { party_id: null },
    ]);

    const outcome = await eraseParty(
      t.db,
      { businessId: seeded.first.businessId },
      { partyId: customer.partyId, verifiedBy: 'call_back', by: ben(), now },
      { files: store },
    );
    expect(outcome).toMatchObject({ outcome: 'erased', redacted: { email_log: 1 } });
    expect(
      await t.admin('select from_address, body_text from email_log where provider_email_id = $1', [emailId]),
    ).toEqual([{ from_address: null, body_text: null }]);
    expect(await store.get(`${seeded.first.businessId}/email-log/${emailId}/a`)).toBeNull();
  });

  it('finishes a request whose file delete failed, on the next attempt', async () => {
    const second = await seedCustomerHistory(t.db, seeded.first.businessId, { ...person(2), files });
    files.failNext = true;
    const ask = { partyId: second.partyId, verifiedBy: 'same_number' as const, by: ben(), now };
    await expect(eraseParty(t.db, { businessId: seeded.first.businessId }, ask, { files })).rejects.toThrow(
      /could not be reached/,
    );
    const open = await t.admin(
      'select id from erasure_requests where party_id = $1 and completed_at is null',
      [second.partyId],
    );
    expect(open).toHaveLength(1);
    expect(await eraseParty(t.db, { businessId: seeded.first.businessId }, ask, { files })).toMatchObject({
      outcome: 'erased',
      requestId: open[0]!.id,
    });
    expect(await rowsMentioning(seeded.first.businessId, second.words)).toEqual([]);
  });

  it.each(['exclusive', 'other_job', 'other_owner', 'other_manager', 'owned_shared_job'] as const)(
    'handles a service property with %s links without erasing another party’s address',
    async (link) => {
      const index =
        ['exclusive', 'other_job', 'other_owner', 'other_manager', 'owned_shared_job'].indexOf(link) + 10;
      const customer = await seedCustomerHistory(t.db, seeded.first.businessId, { ...person(index), files });
      const propertyId = randomUUID();
      const address = { line1: `${index} Imaginary Lane` };
      await withBusiness(t.db, seeded.first, async (scope) => {
        const [job] = await scope.tx
          .select({ objectiveId: schema.jobs.objectiveId })
          .from(schema.jobs)
          .where(eq(schema.jobs.id, customer.jobId));
        if (!job) throw new Error('missing job');
        await scope.tx.insert(schema.properties).values({
          id: propertyId,
          businessId: scope.businessId,
          address,
          postcode: 'DE72 3ZZ',
          dedupeKey: `service:${propertyId}`,
          latitude: 52,
          longitude: -1,
          ...(link === 'other_owner' ? { ownerPartyId: seeded.first.parties.customer } : {}),
          ...(link === 'owned_shared_job' ? { ownerPartyId: customer.partyId } : {}),
          ...(link === 'other_manager' ? { managingPartyId: seeded.first.parties.customer } : {}),
        });
        await appendEvent(scope, {
          type: 'property.created',
          actor: ben(),
          subjectId: propertyId,
          payload: {},
          idempotencyKey: `property:${propertyId}`,
        });
        await scope.tx.update(schema.jobs).set({ propertyId }).where(eq(schema.jobs.id, customer.jobId));
        await appendEvent(scope, {
          type: 'job.created',
          actor: ben(),
          subjectId: customer.jobId,
          payload: { objectiveId: job.objectiveId, stage: 'done' },
          idempotencyKey: `service:${customer.jobId}`,
        });
        if (link === 'other_job' || link === 'owned_shared_job') {
          const jobId = randomUUID();
          await scope.tx.insert(schema.jobs).values({
            id: jobId,
            businessId: scope.businessId,
            objectiveId: job.objectiveId,
            propertyId,
            customerPartyId: seeded.first.parties.customer,
            stage: 'done',
          });
          await appendEvent(scope, {
            type: 'job.created',
            actor: ben(),
            subjectId: jobId,
            payload: { objectiveId: job.objectiveId, stage: 'done' },
            idempotencyKey: `shared:${jobId}`,
          });
        }
      });
      const outcome = await eraseParty(
        t.db,
        seeded.first,
        { partyId: customer.partyId, verifiedBy: 'written', by: ben(), now },
        { files },
      );
      expect(outcome).toMatchObject({
        outcome: 'erased',
        kept: { properties: link === 'exclusive' ? 0 : 1 },
      });
      const [property] = await t.admin<{
        address: unknown;
        postcode: string | null;
        latitude: number | null;
        longitude: number | null;
        redacted_at: unknown;
      }>('select address, postcode, latitude, longitude, redacted_at from properties where id = $1', [
        propertyId,
      ]);
      if (link === 'exclusive') {
        expect(property).toMatchObject({ address: {}, postcode: null, latitude: null, longitude: null });
        expect(property?.redacted_at).not.toBeNull();
      } else {
        expect(property).toEqual({
          address,
          postcode: 'DE72 3ZZ',
          latitude: 52,
          longitude: -1,
          redacted_at: null,
        });
      }
    },
  );

  it.each(['scheduled', 'staff', 'contractor_profile'] as const)(
    'refuses erasure if eligibility changes to %s after opening the request',
    async (change) => {
      const index = ['scheduled', 'staff', 'contractor_profile'].indexOf(change) + 40;
      const customer = await seedCustomerHistory(t.db, seeded.first.businessId, {
        ...person(index),
        jobStage: 'quoted',
        files,
      });
      const beforeFiles = new Map(files.kept);
      const beforeTurns = await t.admin(
        'select body, redacted_at from turns where conversation_id = $1 order by id',
        [customer.conversationId],
      );
      const deleted = vi.spyOn(files, 'delete');
      let transactions = 0;
      const db = new Proxy(t.db, {
        get(target, property, receiver) {
          if (property !== 'transaction') return Reflect.get(target, property, receiver);
          return async (...args: Parameters<typeof target.transaction>) => {
            const result = await target.transaction(...args);
            transactions += 1;
            if (transactions === 1) {
              expect(
                await t.admin(
                  'select id from erasure_requests where party_id = $1 and completed_at is null',
                  [customer.partyId],
                ),
              ).toHaveLength(1);
              await withBusiness(t.db, seeded.first, async (scope) => {
                if (change === 'scheduled') {
                  await scope.tx
                    .update(schema.jobs)
                    .set({ stage: 'scheduled' })
                    .where(eq(schema.jobs.id, customer.jobId));
                  await appendEvent(scope, {
                    type: 'job.stage_changed',
                    actor: ben(),
                    subjectId: customer.jobId,
                    payload: { from: 'quoted', to: 'scheduled' },
                    idempotencyKey: `scheduled:${customer.jobId}`,
                  });
                } else if (change === 'staff') {
                  const [role] = await scope.tx
                    .insert(schema.roleAssignments)
                    .values({
                      businessId: scope.businessId,
                      partyId: customer.partyId,
                      role: 'operator',
                      grantedBy: ben(),
                    })
                    .returning({ id: schema.roleAssignments.id });
                  await appendEvent(scope, {
                    type: 'role.assigned',
                    actor: ben(),
                    subjectId: role!.id,
                    payload: { partyId: customer.partyId, role: 'operator' },
                    idempotencyKey: `staff:${customer.partyId}`,
                  });
                } else {
                  const [profile] = await scope.tx
                    .insert(schema.contractorProfiles)
                    .values({
                      businessId: scope.businessId,
                      partyId: customer.partyId,
                      radiusMiles: 20,
                      updatedBy: ben(),
                    })
                    .returning({ id: schema.contractorProfiles.id });
                  await appendEvent(scope, {
                    type: 'contractor.profile_set',
                    actor: ben(),
                    subjectId: profile!.id,
                    payload: { partyId: customer.partyId },
                    idempotencyKey: `profile:${customer.partyId}`,
                  });
                }
              });
            }
            return result;
          };
        },
      });
      const outcome = await eraseParty(
        db,
        seeded.first,
        { partyId: customer.partyId, verifiedBy: 'written', by: ben(), now },
        { files },
      );
      expect(outcome).toEqual({
        outcome: 'refused',
        reason: change === 'scheduled' ? 'work_in_hand' : 'not_a_customer',
      });
      expect(deleted).not.toHaveBeenCalled();
      deleted.mockRestore();
      expect(files.kept).toEqual(beforeFiles);
      expect(
        await t.admin('select body, redacted_at from turns where conversation_id = $1 order by id', [
          customer.conversationId,
        ]),
      ).toEqual(beforeTurns);
      expect(await t.admin('select erased_at from parties where id = $1', [customer.partyId])).toEqual([
        { erased_at: null },
      ]);
      expect(
        await t.admin('select redacted_at from properties where id = $1', [customer.propertyId]),
      ).toEqual([{ redacted_at: null }]);
    },
  );

  it('refuses a handyman, a member of staff, a customer with work in hand, and someone unknown', async () => {
    const ask = (partyId: string) => ({ partyId, verifiedBy: 'written' as const, by: ben(), now });
    const scope = { businessId: seeded.first.businessId };
    expect(await eraseParty(t.db, scope, ask(seeded.first.parties.contractor), { files })).toEqual({
      outcome: 'refused',
      reason: 'not_a_customer',
    });
    expect(await eraseParty(t.db, scope, ask(seeded.first.parties.operator), { files })).toEqual({
      outcome: 'refused',
      reason: 'not_a_customer',
    });
    const busy = await seedCustomerHistory(t.db, seeded.first.businessId, {
      ...person(3),
      jobStage: 'scheduled',
      files,
    });
    expect(await eraseParty(t.db, scope, ask(busy.partyId), { files })).toEqual({
      outcome: 'refused',
      reason: 'work_in_hand',
    });
    expect(await eraseParty(t.db, scope, ask(seeded.second.parties.customer), { files })).toEqual({
      outcome: 'refused',
      reason: 'not_found',
    });
    expect(files.kept.has(busy.documents.photo.storageKey)).toBe(true);
  });
});

it('erases a router rationale recorded on a turn before case selection', async () => {
  const files = new Files();
  const customer = await seedCustomerHistory(t.db, seeded.first.businessId, { ...person(30), files });
  const [turn] = await t.admin<{ id: string }>('select id from turns where conversation_id = $1 limit 1', [
    customer.conversationId,
  ]);
  const decision = await withBusiness(t.db, seeded.first, (scope) =>
    recordAgentDecision(scope, {
      turnId: turn!.id,
      agent: 'router',
      action: 'route.unclear',
      arguments: { confidence: 0.9, attachment: 'ambiguous' },
      rationale: 'The customer asked which repair was booked.',
      autonomy: 'auto',
      idempotencyKey: randomUUID(),
    }),
  );
  const result = await eraseParty(
    t.db,
    seeded.first,
    {
      partyId: customer.partyId,
      verifiedBy: 'same_number',
      by: partyActor(seeded.first.parties.operator),
      now,
    },
    { files },
  );
  expect(result.outcome).toBe('erased');
  const [rationale] = await t.admin<{ rationale: string; redacted_at: string | null }>(
    'select rationale, redacted_at from decision_rationales where id = $1',
    [decision.decisionId],
  );
  expect(rationale!.rationale).toBe('');
  expect(rationale!.redacted_at).not.toBeNull();
  expect(await t.admin('select id from events where id = $1', [decision.id])).toHaveLength(1);
});

it('erases the current timing label and its archived copy while preserving the job record', async () => {
  const files = new Files();
  const history = await seedCustomerHistory(t.db, seeded.first.businessId, { ...person(20), files });
  const by = partyActor(seeded.first.parties.operator);
  const label = 'Timing contact: timing-tester@example.invalid';
  await withBusiness(t.db, seeded.first, async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({
        customerTimeframe: { urgency: 'urgent', byDate: null, label },
        scope: {
          originalCustomerTimeframe: { urgency: 'by_date', byDate: '2026-11-30', label },
          retained: true,
        },
      })
      .where(eq(schema.jobs.id, history.jobId));
    await appendEvent(scope, {
      type: 'job.customer_timeframe_recorded',
      actor: by,
      subjectId: history.jobId,
      payload: {},
      idempotencyKey: `timing-fixture:${history.jobId}`,
      jobId: history.jobId,
    });
  });
  const ask = { partyId: history.partyId, verifiedBy: 'call_back' as const, by, now };
  expect((await eraseParty(t.db, seeded.first, ask, { files })).outcome).toBe('erased');
  const [job] = await t.admin<{ stage: string; customer_timeframe: unknown; scope: unknown }>(
    'select stage, customer_timeframe, scope from jobs where id = $1',
    [history.jobId],
  );
  expect(job).toEqual({
    stage: 'done',
    customer_timeframe: { urgency: 'urgent', byDate: null, label: ERASED_WORDS },
    scope: { retained: true },
  });
  await eraseParty(t.db, seeded.first, ask, { files });
  const events = await t.admin<{ payload: unknown }>(
    "select payload from events where subject_id = $1 and type = 'job.redacted'",
    [history.jobId],
  );
  expect(events).toHaveLength(1);
});

describe("the customer's words on the job's own records", () => {
  // Each string is written to one place only, so a survivor names the column it was left in.
  const WORDS = {
    title: 'Tap by the back door Odalys keeps locked',
    summary: 'Odalys says the tap under the stairs has dripped since her husband left',
    detail: 'She is home after three; the dog must stay in the garden',
    assumption: 'Odalys will clear the cupboard first',
    reason: 'He left mud on my hall carpet and I am not happy',
    accessNotes: 'Key safe by the side gate, code from Odalys',
    explanation: 'Odalys, this covers the dripping tap under your stairs.',
    clarification: 'Spoke to Odalys, the stopcock is behind her washing machine.',
    question: 'Is the stopcock the one Odalys showed in her video?',
    headline: 'A quiet kitchen for Odalys again',
  };
  // The handyman's own record of the work, and what was sold: kept, on purpose.
  const KEPT = {
    snags: 'Isolation valve is seized; needs replacing on a return visit',
    extras: 'Fitted a new flexible hose at no charge',
    line: 'Replace the tap washer and reseat the valve',
  };

  async function withJobRecords(index: number) {
    const files = new Files();
    const history = await seedCustomerHistory(t.db, seeded.first.businessId, {
      ...person(index),
      jobStage: 'quoted',
      files,
    });
    const by = partyActor(seeded.first.parties.operator);
    const [job] = await t.admin<{ objective_id: string }>('select objective_id from jobs where id = $1', [
      history.jobId,
    ]);
    // A handyman holds the job.
    await withBusiness(t.db, seeded.first, async (scope) => {
      const assignmentId = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id: assignmentId,
        businessId: scope.businessId,
        jobId: history.jobId,
        contractorPartyId: seeded.first.parties.contractor,
        role: 'lead',
      });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: by,
        subjectId: assignmentId,
        payload: { jobId: history.jobId, contractorPartyId: seeded.first.parties.contractor, role: 'lead' },
        idempotencyKey: `test:assignment.made:${assignmentId}`,
        jobId: history.jobId,
      });
    });
    // Held for Ben's check, so the version is still a draft that takes a note.
    await withBusiness(t.db, seeded.first, (scope) => holdPriceForBen(scope, history.jobId));
    const draft = await draftAgentQuote(t.db, seeded.first, {
      jobId: history.jobId,
      pricedForPartyId: seeded.first.parties.contractor,
      lines: [
        {
          lineKey: 'tap',
          description: KEPT.line,
          category: 'plumbing_minor',
          minutes: 240,
          materials: [],
          confidence: 0.8,
          assumptions: [],
        },
      ],
      openQuestions: [{ question: WORDS.question, impact: 'low', field: null }],
      explanation: WORDS.explanation,
      headline: { contextualHeadline: WORDS.headline, jobTopLine: WORDS.headline },
      flexDays: {},
      attemptKey: `test:${history.jobId}`,
    });
    // What a handyman wrote on a draft while he could still answer one: kept rows hold it.
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx.execute(
        sql`update quote_versions set clarification = ${WORDS.clarification}, clarified_by = ${by}
            where id = ${draft.versionId}`,
      );
      await appendEvent(scope, {
        type: 'quote.clarified',
        actor: by,
        subjectId: draft.versionId,
        jobId: history.jobId,
        payload: { quoteId: draft.quoteId, versionNo: draft.versionNo },
        idempotencyKey: `words:clarified:${draft.versionId}`,
      });
    });
    const completionId = randomUUID();
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx
        .update(schema.objectives)
        .set({ title: WORDS.title })
        .where(eq(schema.objectives.id, job!.objective_id));
      await appendEvent(scope, {
        type: 'objective.enquiry_projected',
        actor: by,
        subjectId: job!.objective_id,
        payload: {},
        idempotencyKey: `words:objective:${history.jobId}`,
      });
      await scope.tx
        .update(schema.jobs)
        .set({
          scope: {
            summary: WORDS.summary,
            lines: [
              {
                lineId: 'tap',
                category: 'plumbing_minor',
                title: WORDS.title,
                detail: WORDS.detail,
                assumptions: [WORDS.assumption],
                notIncluded: [],
              },
            ],
            scopeReviewTurnIds: ['turn_1'],
          },
        })
        .where(eq(schema.jobs.id, history.jobId));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: by,
        subjectId: history.jobId,
        payload: { scopeVersion: 1 },
        idempotencyKey: `words:scope:${history.jobId}`,
        jobId: history.jobId,
      });
      await scope.tx.insert(schema.jobCompletions).values({
        id: completionId,
        businessId: scope.businessId,
        jobId: history.jobId,
        verdict: 'not_happy',
        reason: WORDS.reason,
        nothingToReport: false,
        snags: KEPT.snags,
        extras: KEPT.extras,
        accessNotes: WORDS.accessNotes,
        completedBy: partyActor(seeded.first.parties.contractor),
        completedAt: at,
      });
      await appendEvent(scope, {
        type: 'job.handyman_signed_off',
        actor: by,
        subjectId: completionId,
        payload: { jobId: history.jobId },
        idempotencyKey: `words:completion:${history.jobId}`,
        jobId: history.jobId,
      });
    });
    return { files, history, by, completionId, versionId: draft.versionId, objectiveId: job!.objective_id };
  }

  const JOB_TABLES = ['objectives', 'jobs', 'job_completions', 'quote_versions', 'quote_lines'];
  async function survivors(words: string[]): Promise<string[]> {
    const found: string[] = [];
    for (const table of JOB_TABLES) {
      const rows = await t.admin<{ row: unknown }>(
        `select row_to_json(x) as row from ${table} x where business_id = $1`,
        [seeded.first.businessId],
      );
      for (const { row } of rows)
        for (const word of words) if (JSON.stringify(row).includes(word)) found.push(`${table}: ${word}`);
    }
    return found;
  }
  const money = (versionId: string) =>
    t.admin(
      `select v.status, v.total_pence, v.deposit_pence, v.labour_pence, v.materials_pence,
              l.line_key, l.description, l.status as line_status, l.labour_pence as line_labour_pence, l.minutes
       from quote_versions v join quote_lines l on l.quote_version_id = v.id where v.id = $1`,
      [versionId],
    );

  it('go from the scope, the title, the completion and the quote text; amounts, lines and the work record stay', async () => {
    const { files, history, by, completionId, versionId, objectiveId } = await withJobRecords(60);
    expect((await survivors(Object.values(WORDS))).length).toBeGreaterThanOrEqual(Object.keys(WORDS).length);
    const before = await money(versionId);
    expect(before).toHaveLength(1);

    const ask = { partyId: history.partyId, verifiedBy: 'call_back' as const, by, now };
    const outcome = await eraseParty(t.db, seeded.first, ask, { files });
    expect(outcome).toMatchObject({
      outcome: 'erased',
      redacted: { jobs: 1, objectives: 1, job_completions: 1, quote_versions: 1 },
      kept: { jobs: 1, quotes: 1 },
    });

    // Not one of their words is left on the job's records.
    expect(await survivors(Object.values(WORDS))).toEqual([]);

    // The scope keeps its shape: which lines there were and of what kind, and nothing they said.
    const [job] = await t.admin<{ scope: unknown; stage: string }>(
      'select scope, stage from jobs where id = $1',
      [history.jobId],
    );
    expect(job).toEqual({
      stage: 'quoted',
      scope: {
        summary: ERASED_WORDS,
        lines: [
          {
            lineId: 'tap',
            category: 'plumbing_minor',
            title: ERASED_WORDS,
            detail: ERASED_WORDS,
            assumptions: [ERASED_WORDS],
            notIncluded: [],
          },
        ],
        scopeReviewTurnIds: ['turn_1'],
      },
    });
    expect(await t.admin('select title from objectives where id = $1', [objectiveId])).toEqual([
      { title: ERASED_WORDS },
    ]);

    // The completion keeps its verdict and the handyman's record of the work; her reason and the
    // way into her home go.
    expect(
      await t.admin(
        'select verdict, reason, snags, extras, access_notes, nothing_to_report from job_completions where id = $1',
        [completionId],
      ),
    ).toEqual([
      {
        verdict: 'not_happy',
        reason: ERASED_WORDS,
        snags: KEPT.snags,
        extras: KEPT.extras,
        access_notes: ERASED_WORDS,
        nothing_to_report: false,
      },
    ]);

    // The quote keeps every amount, its status and its lines as they were sold; its prose goes.
    expect(await money(versionId)).toEqual(before);
    expect(
      await t.admin(
        'select explanation, clarification, open_questions, messaging, clarified_by from quote_versions where id = $1',
        [versionId],
      ),
    ).toEqual([
      {
        explanation: ERASED_WORDS,
        clarification: ERASED_WORDS,
        open_questions: [],
        messaging: null,
        clarified_by: by,
      },
    ]);

    // Each changed row has its own event, carrying the reason and the request and none of the words.
    const events = await t.admin<{ type: string; payload: unknown }>(
      `select type, payload from events where subject_id = any($1::uuid[]) and type like '%redacted' order by type`,
      [[history.jobId, objectiveId, completionId, versionId]],
    );
    expect(events.map((event) => event.type)).toEqual([
      'job.completion_redacted',
      'job.redacted',
      'objective.redacted',
      'quote.version_redacted',
    ]);
    for (const word of Object.values(WORDS)) expect(JSON.stringify(events)).not.toContain(word);

    // Again changes nothing.
    const again = await eraseParty(t.db, seeded.first, ask, { files });
    expect(again.outcome).toBe('erased');
    if (again.outcome === 'erased') expect(Object.values(again.redacted).every((n) => n === 0)).toBe(true);
  });

  // Review finding 3 (HAO-2144): the raw words of a quote made on site are the customer's home and wishes.
  it('takes the raw words of a quote made on site, and leaves no row naming the customer in it', async () => {
    const { files, history, by } = await withJobRecords(61);
    const typed = 'Swap the cracked basin at the back bedroom, Odalys says ring first';
    const heard = 'Said: the basin is cracked. Shown: a cracked white basin by a radiator.';
    await withBusiness(t.db, seeded.first, async (scope) => {
      const siteQuoteId = randomUUID();
      await scope.tx.insert(schema.siteQuotes).values({
        id: siteQuoteId,
        businessId: scope.businessId,
        jobId: history.jobId,
        fromJobId: history.jobId,
        byPartyId: seeded.first.parties.contractor,
        status: 'priced',
        description: typed,
        videoWords: heard,
      });
      await appendEvent(scope, {
        type: 'site_quote.opened',
        actor: by,
        subjectId: siteQuoteId,
        payload: { jobId: history.jobId, fromJobId: history.jobId },
        idempotencyKey: `words:site_quote:${siteQuoteId}`,
        jobId: history.jobId,
      });
    });

    const ask = { partyId: history.partyId, verifiedBy: 'call_back' as const, by, now };
    const outcome = await eraseParty(t.db, seeded.first, ask, { files });
    expect(outcome).toMatchObject({ outcome: 'erased', redacted: { site_quotes: 1 } });

    const [row] = await t.admin<{ description: string; video_words: string; status: string }>(
      'select description, video_words, status from site_quotes where job_id = $1',
      [history.jobId],
    );
    expect(row).toEqual({ description: ERASED_WORDS, video_words: ERASED_WORDS, status: 'priced' });
  });

  // Review finding 3 (HAO-2144): a quote still being priced when the customer is erased must not be read on.
  it('takes a quote made on site that is still being priced out of pricing, with its words gone', async () => {
    const { files, history, by } = await withJobRecords(62);
    await withBusiness(t.db, seeded.first, async (scope) => {
      const siteQuoteId = randomUUID();
      await scope.tx.insert(schema.siteQuotes).values({
        id: siteQuoteId,
        businessId: scope.businessId,
        jobId: history.jobId,
        fromJobId: history.jobId,
        byPartyId: seeded.first.parties.contractor,
        status: 'pricing',
        description: 'Fit a new letterbox and re-hang the front door',
      });
      await appendEvent(scope, {
        type: 'site_quote.opened',
        actor: by,
        subjectId: siteQuoteId,
        payload: { jobId: history.jobId, fromJobId: history.jobId },
        idempotencyKey: `words:site_quote:${siteQuoteId}`,
        jobId: history.jobId,
      });
    });

    const ask = { partyId: history.partyId, verifiedBy: 'call_back' as const, by, now };
    expect(await eraseParty(t.db, seeded.first, ask, { files })).toMatchObject({ outcome: 'erased' });

    const [row] = await t.admin<{ description: string; status: string }>(
      'select description, status from site_quotes where job_id = $1',
      [history.jobId],
    );
    expect(row).toEqual({ description: ERASED_WORDS, status: 'with_ben' });
  });

  it('leaves a completion with nothing of theirs on it alone', async () => {
    const files = new Files();
    const history = await seedCustomerHistory(t.db, seeded.first.businessId, { ...person(61), files });
    const by = partyActor(seeded.first.parties.operator);
    const completionId = randomUUID();
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx.insert(schema.jobCompletions).values({
        id: completionId,
        businessId: scope.businessId,
        jobId: history.jobId,
        verdict: 'happy',
        nothingToReport: true,
        completedBy: partyActor(seeded.first.parties.contractor),
        completedAt: at,
      });
      await appendEvent(scope, {
        type: 'job.handyman_signed_off',
        actor: by,
        subjectId: completionId,
        payload: { jobId: history.jobId },
        idempotencyKey: `plain:completion:${history.jobId}`,
        jobId: history.jobId,
      });
    });
    const outcome = await eraseParty(
      t.db,
      seeded.first,
      { partyId: history.partyId, verifiedBy: 'call_back', by, now },
      { files },
    );
    expect(outcome).toMatchObject({ outcome: 'erased', redacted: { job_completions: 0 } });
    expect(
      await t.admin("select id from events where subject_id = $1 and type = 'job.completion_redacted'", [
        completionId,
      ]),
    ).toEqual([]);
  });
});

describe('the founder’s reason on a growth draft whose figures name an erased customer’s job', () => {
  it('is emptied with the customer’s other words, and a draft that names no job of theirs keeps its reason', async () => {
    const files = new Files();
    const mine = await seedCustomerHistory(t.db, seeded.first.businessId, { ...person(7), files });
    const unrelated = await seedCustomerHistory(t.db, seeded.first.businessId, { ...person(8), files });
    const by = partyActor(seeded.first.parties.owner);
    const written = await withBusiness(t.db, seeded.first, async (scope) => {
      const out: Record<string, string> = {};
      for (const [name, jobId] of [
        ['mine', mine.jobId],
        ['unrelated', unrelated.jobId],
      ] as const) {
        const draftId = randomUUID();
        const rationaleId = randomUUID();
        await scope.tx.insert(schema.growthDrafts).values({
          id: draftId,
          businessId: seeded.first.businessId,
          kind: 'offer',
          fields: {},
          reason: {
            figures: [{ source: 'paid_jobs_by_offer', label: 'Paid jobs', value: 1, jobIds: [jobId] }],
          },
          state: 'rejected',
          decidedBy: by,
          decidedAt: at,
          createdAt: at,
          lapsesAt: new Date(at.getTime() + 14 * 86_400_000),
        });
        await appendEvent(scope, {
          type: 'growth_draft.saved',
          subjectId: draftId,
          actor: by,
          payload: { kind: 'offer' },
          idempotencyKey: `erasure-growth-saved-${name}`,
        });
        await scope.tx.insert(schema.decisionRationales).values({
          id: rationaleId,
          businessId: seeded.first.businessId,
          growthDraftId: draftId,
          rationale: `Not for ${name}, Odalys Brankworth asked us not to.`,
        });
        await appendEvent(scope, {
          type: 'agent.rationale_recorded',
          subjectId: rationaleId,
          actor: by,
          payload: { growthDraftId: draftId },
          idempotencyKey: `erasure-growth-rationale-${name}`,
        });
        out[name] = rationaleId;
      }
      return out;
    });

    const outcome = await eraseParty(
      t.db,
      { businessId: seeded.first.businessId },
      { partyId: mine.partyId, verifiedBy: 'call_back', by, now },
      { files },
    );
    expect(outcome).toMatchObject({ outcome: 'erased' });
    const rows = await t.admin<{ id: string; rationale: string; redacted_at: Date | null }>(
      'select id, rationale, redacted_at from decision_rationales where id = any($1)',
      [[written.mine, written.unrelated]],
    );
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(byId[written.mine!]).toMatchObject({ rationale: '', redacted_at: now });
    expect(byId[written.unrelated!]?.redacted_at).toBeNull();
    expect(byId[written.unrelated!]?.rationale).toContain('Not for unrelated');
  });
});
