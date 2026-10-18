import { randomUUID } from 'node:crypto';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor } from '@handy-os/contracts';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { eraseParty, type FileEraser } from './erasure';
import { ERASED_NAME } from './redact';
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
          await scope.tx
            .insert(schema.jobs)
            .values({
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
