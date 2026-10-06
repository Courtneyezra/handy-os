/**
 * The durable store, over the embedded test Postgres and its two seeded businesses: a conversation
 * is kept whole and read back as it was, a person has one open at a time, a save that read an older
 * revision is refused, and one business never sees another's.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  failure,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { setStage } from './case-file';
import {
  CaseFileConflictError,
  createCaseFile,
  hasJobOnRecord,
  loadCaseFile,
  noteScopingBegun,
  openCaseFileOf,
  openEnquiryJob,
  saveCaseFile,
} from './database-store';
import { openConversation } from './testing';

const TEST = systemActor('test');

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const inBusiness = <T>(work: (scope: BusinessScope) => Promise<T>, business: SeededBusiness = seeded.first) =>
  withBusiness(t.db, business, work);

/** A conversation opened for a seeded party and kept, with the job it is about. */
async function kept(partyId: string, business: SeededBusiness = seeded.first) {
  const { file } = openConversation(
    { personId: partyId, text: 'My kitchen tap is leaking' },
    { newId: (prefix) => (prefix === 'case' ? randomUUID() : `${prefix}_${randomUUID()}`) },
  );
  return inBusiness(async (scope) => {
    const { jobId } = await openEnquiryJob(scope, { customerPartyId: partyId, by: TEST });
    return createCaseFile(scope, {
      file,
      conversationId: business.conversationId,
      partyId,
      jobId,
      by: TEST,
    });
  }, business);
}

describe('the durable store', () => {
  it('keeps a conversation whole and reads it back, with an event that carries none of its words', async () => {
    const stored = await kept(seeded.first.parties.tenant);
    const read = await inBusiness((scope) => loadCaseFile(scope, stored.file.id));
    expect(read).toEqual({ ...stored, revision: 1 });
    expect(read!.file.turns[0]!.body).toBe('My kitchen tap is leaking');

    const events = await t.admin<{ type: string; payload: unknown; job_id: string }>(
      `select type, payload, job_id from events where subject_id = $1`,
      [stored.file.id],
    );
    expect(events).toEqual([
      {
        type: 'casefile.opened',
        payload: { conversationId: seeded.first.conversationId, partyId: seeded.first.parties.tenant },
        job_id: stored.jobId,
      },
    ]);
  });

  it('finds a person’s open conversation, and none once its job is done', async () => {
    const partyId = seeded.first.parties.landlordAgent;
    expect(await inBusiness((scope) => openCaseFileOf(scope, partyId))).toBeNull();
    const stored = await kept(partyId);
    const found = await inBusiness((scope) => openCaseFileOf(scope, partyId));
    expect(found!.file.id).toBe(stored.file.id);

    // A person has one open at a time: the table refuses a second.
    expect(await failure(kept(partyId))).toMatch(/case_files_open_party_key/);

    expect(setStage(found!.file, 'done', 'the job is done').ok).toBe(true);
    const closed = await inBusiness((scope) => saveCaseFile(scope, found!, { by: TEST }));
    expect(closed.revision).toBe(2);
    expect(await inBusiness((scope) => openCaseFileOf(scope, partyId))).toBeNull();
    // A closed one is still on record, and the person's next message can open another.
    expect((await inBusiness((scope) => loadCaseFile(scope, stored.file.id)))!.file.stage).toBe('done');
    await kept(partyId);
  });

  it('refuses a save that read an older revision, and writes nothing of it', async () => {
    const stored = await kept(seeded.first.parties.owner);
    const one = (await inBusiness((scope) => loadCaseFile(scope, stored.file.id)))!;
    const other = (await inBusiness((scope) => loadCaseFile(scope, stored.file.id)))!;

    one.file.job.type = 'leaking kitchen tap';
    await inBusiness((scope) => saveCaseFile(scope, one, { by: TEST, runId: 'run_one' }));
    other.file.job.type = 'something else';
    await expect(inBusiness((scope) => saveCaseFile(scope, other, { by: TEST }))).rejects.toBeInstanceOf(
      CaseFileConflictError,
    );

    const read = (await inBusiness((scope) => loadCaseFile(scope, stored.file.id)))!;
    expect(read).toMatchObject({ revision: 2, file: { job: { type: 'leaking kitchen tap' } } });
    const recorded = await t.admin<{ payload: unknown; run_id: string | null }>(
      `select payload, run_id from events where subject_id = $1 and type = 'casefile.recorded'`,
      [stored.file.id],
    );
    expect(recorded).toEqual([
      { payload: { revision: 2, stage: 'first_contact', open: true }, run_id: 'run_one' },
    ]);
  });

  it('moves the job from enquiry to scoping once, when its conversation is being scoped', async () => {
    const partyId = seeded.first.parties.admin;
    const stored = await kept(partyId);
    const stage = async () =>
      (await t.admin<{ stage: string }>(`select stage from jobs where id = $1`, [stored.jobId]))[0]!.stage;
    expect(await inBusiness((scope) => noteScopingBegun(scope, stored, TEST))).toEqual({ moved: false });
    expect(await stage()).toBe('enquiry');

    expect(setStage(stored.file, 'scoping', 'the job is being scoped').ok).toBe(true);
    expect(await inBusiness((scope) => noteScopingBegun(scope, stored, TEST))).toEqual({ moved: true });
    expect(await inBusiness((scope) => noteScopingBegun(scope, stored, TEST))).toEqual({ moved: false });
    expect(await stage()).toBe('scoping');
    expect(await inBusiness((scope) => hasJobOnRecord(scope, partyId))).toBe(true);
    expect(await inBusiness((scope) => hasJobOnRecord(scope, seeded.first.parties.operator))).toBe(false);
  });

  it('shows one business nothing of another’s conversations', async () => {
    const stored = await kept(seeded.first.parties.contractor);
    expect(await inBusiness((scope) => loadCaseFile(scope, stored.file.id), seeded.second)).toBeNull();
    expect(
      await inBusiness((scope) => openCaseFileOf(scope, seeded.first.parties.contractor), seeded.second),
    ).toBeNull();
    // The seeded conversation of each business is closed, and is its own.
    const own = await inBusiness((scope) => loadCaseFile(scope, seeded.second.caseFileId), seeded.second);
    expect(own!.file.stage).toBe('done');
    expect(await inBusiness((scope) => loadCaseFile(scope, seeded.second.caseFileId))).toBeNull();
  });
});
