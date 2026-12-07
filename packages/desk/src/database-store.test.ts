/**
 * The durable store, over the embedded test Postgres and its two seeded businesses: a conversation
 * is kept whole and read back as it was, a person has one open at a time, a save that read an older
 * revision is refused, and one business never sees another's.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  exceptionKey,
  partyActor,
  standardQuotePresentation,
  systemActor,
  type JobStage,
} from '@handy-os/contracts';
import { ensureConversation, receiveMessage } from '@handy-os/comms';
import { appendEvent, withBusiness, type BusinessScope } from '@handy-os/db';
import { addHome, addLandlord, handRepairToLandlord, partyForTypedPhone } from '@handy-os/identity';
import { sql } from 'drizzle-orm';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { holdItem, setStage, recordFact } from './case-file';
import {
  EXTRAS_AFTER_PAYMENT_FOR,
  EXTRAS_FOR,
  GUARANTEE_FOR,
  recordCustomerPicture,
  recordPresentation,
  setStaffPicture,
} from './customer-picture';
import { listOpenExceptions, resolveException } from './exceptions';
import {
  CaseFileConflictError,
  caseFileOfJob,
  createCaseFile,
  hasQuotedOrInvoicedJob,
  loadCaseFile,
  noteScopingBegun,
  openCaseFileOf,
  openEnquiryJob,
  recordJobCustomerTimeframe,
  markJobUrgent,
  quotePagePresentation,
  saveCaseFile,
  saveQuotePresentation,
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

/** A new enquiry job for the party, at `enquiry`. */
const enquiryOf = async (partyId: string) =>
  (await inBusiness((scope) => openEnquiryJob(scope, { customerPartyId: partyId, by: TEST }))).jobId;

/** Move a job to a stage, with its event. */
const moveJob = async (jobId: string, stage: JobStage) => {
  const [job] = await t.admin<{ stage: JobStage }>(`select stage from jobs where id = $1`, [jobId]);
  await inBusiness(async (scope) => {
    await scope.tx.execute(sql`update jobs set stage = ${stage} where id = ${jobId}`);
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: TEST,
      subjectId: jobId,
      payload: { from: job!.stage, to: stage },
      idempotencyKey: `test:${jobId}:${stage}`,
      jobId,
    });
  });
};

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

    const second = await kept(partyId);
    expect(second.jobId).not.toBe(stored.jobId);
    expect(setStage(second.file, 'done', 'the second job is done').ok).toBe(true);
    await inBusiness((scope) => saveCaseFile(scope, second, { by: TEST }));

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
  });

  it('still knows a person whose job was quoted and then cancelled or closed', async () => {
    const partyId = seeded.first.parties.landlordAgent;
    const known = () => inBusiness((scope) => hasQuotedOrInvoicedJob(scope, partyId));
    const neverQuoted = await enquiryOf(partyId);
    await moveJob(neverQuoted, 'scoping');
    await moveJob(neverQuoted, 'cancelled');
    expect(await known()).toBe(false);

    const quoted = await enquiryOf(partyId);
    await moveJob(quoted, 'quoted');
    await moveJob(quoted, 'closed');
    expect(await known()).toBe(true);
  });

  it('knows a person as a customer only once a job of theirs has been quoted or invoiced', async () => {
    const partyId = seeded.first.parties.owner;
    const known = () => inBusiness((scope) => hasQuotedOrInvoicedJob(scope, partyId));
    const jobId = await enquiryOf(partyId);
    const moveTo = (stage: JobStage) => moveJob(jobId, stage);

    for (const stage of ['enquiry', 'scoping', 'cancelled', 'closed'] as const) {
      if (stage !== 'enquiry') await moveTo(stage);
      expect(await known()).toBe(false);
    }
    for (const stage of ['quoted', 'accepted', 'scheduled', 'in_progress', 'verifying', 'done'] as const) {
      await moveTo(stage);
      expect(await known()).toBe(true);
    }

    // The seeded customer's job is still at scoping, and is invoiced and paid.
    const customer = seeded.first.parties.customer;
    const [job] = await t.admin<{ stage: string }>(`select stage from jobs where customer_party_id = $1`, [
      customer,
    ]);
    expect(job!.stage).toBe('scoping');
    expect(await inBusiness((scope) => hasQuotedOrInvoicedJob(scope, customer))).toBe(true);
    // Not in another business.
    expect(await inBusiness((scope) => hasQuotedOrInvoicedJob(scope, customer), seeded.second)).toBe(false);
    expect(await inBusiness((scope) => hasQuotedOrInvoicedJob(scope, seeded.first.parties.operator))).toBe(
      false,
    );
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

  it('resolving an escalation releases only its named held item', async () => {
    const stored = await kept(seeded.first.parties.admin);
    const held = holdItem(stored.file, {
      approver: { kind: 'human', id: 'ben' },
      asked: 'Please call me about the work',
      reason: 'router_escalation: urgent',
      missing: { kind: 'rule', name: 'urgent' },
      exception: null,
    });
    if (!held.ok) throw new Error(held.reason);
    const other = holdItem(stored.file, {
      approver: { kind: 'human', id: 'ben' },
      asked: 'Check the date separately',
      reason: 'The date is unconfirmed',
      missing: { kind: 'rule', name: 'date_unconfirmed' },
      exception: 'date_unconfirmed',
    });
    if (!other.ok) throw new Error(other.reason);
    await inBusiness((scope) => saveCaseFile(scope, stored, { by: TEST }));
    await inBusiness((scope) =>
      resolveException(scope, {
        key: exceptionKey.escalation(held.value.id),
        resolution: 'cleared',
        by: partyActor(seeded.first.parties.operator),
      }),
    );
    const read = await inBusiness((scope) => loadCaseFile(scope, stored.file.id));
    expect(read!.file.held.map((item) => item.id)).toEqual([other.value.id]);
    expect(read!.file.releases).toContainEqual(expect.objectContaining({ itemId: held.value.id }));
    expect((await inBusiness(listOpenExceptions)).map((row) => row.key)).not.toContain(
      exceptionKey.escalation(held.value.id),
    );
  });

  it('raises a complaint and a priced refund, and does not open a card Ben has already closed', async () => {
    const stored = await kept(seeded.first.parties.operator);
    const hold = (exception: 'complaint' | 'refund' | 'date_unconfirmed', asked: string, reason: string) => {
      const held = holdItem(stored.file, {
        approver: { kind: 'human', id: 'ben' },
        asked,
        reason,
        missing: { kind: 'rule', name: exception },
        exception,
      });
      if (!held.ok) throw new Error(held.reason);
      return held.value.id;
    };
    const complaintId = hold('complaint', 'The tap is still dripping', 'The customer complained');
    const refundId = hold('refund', 'Please refund £40.50 of the deposit', 'A refund was asked for');
    const vagueId = hold('refund', 'Can I have my money back', 'No figure was named');
    const founderId = hold('refund', 'Refund £300 please', 'Above what Ben may refund');
    hold('date_unconfirmed', 'Tuesday might work', 'The date is not confirmed');

    const saved = await inBusiness((scope) => saveCaseFile(scope, stored, { by: TEST }));
    const open = await inBusiness(listOpenExceptions);
    const keys = open.map((row) => row.key);
    expect(keys).toContain(exceptionKey.complaint(complaintId));
    expect(keys).toContain(exceptionKey.refund(refundId));
    expect(keys).toContain(exceptionKey.complaint(vagueId));
    expect(keys).not.toContain(exceptionKey.refund(vagueId));
    expect(open.find((row) => row.key === exceptionKey.refund(refundId))).toMatchObject({
      kind: 'refund',
      assignee: 'desk',
      context: { amountPence: 4050 },
    });
    expect(open.find((row) => row.key === exceptionKey.complaint(vagueId))).toMatchObject({
      kind: 'complaint',
      reason: 'refund',
    });
    expect(open.find((row) => row.key === exceptionKey.refund(founderId))).toMatchObject({
      assignee: 'founder',
      context: { amountPence: 30_000 },
    });

    await inBusiness((scope) =>
      resolveException(scope, {
        key: exceptionKey.complaint(complaintId),
        resolution: 'cleared',
        by: TEST,
      }),
    );
    await inBusiness((scope) => saveCaseFile(scope, saved, { by: TEST }));
    expect((await inBusiness(listOpenExceptions)).map((row) => row.key)).not.toContain(
      exceptionKey.complaint(complaintId),
    );
  });

  it('reads thousands in a refund, leaves two different figures for Ben to name, and raises one with no job yet', async () => {
    const second = seeded.second;
    const stored = await kept(second.parties.admin, second);
    const hold = (file: typeof stored.file, asked: string) => {
      const held = holdItem(file, {
        approver: { kind: 'human', id: 'ben' },
        asked,
        reason: `A refund was asked for: ${asked}`,
        missing: { kind: 'rule', name: 'refund' },
        exception: 'refund',
      });
      if (!held.ok) throw new Error(held.reason);
      return held.value.id;
    };
    const thousandId = hold(stored.file, 'Refund £1,000 please');
    const twoId = hold(stored.file, 'I paid £300 deposit, please refund £50');
    const sameId = hold(stored.file, 'Refund £50, that is £50.00 in all');
    await inBusiness((scope) => saveCaseFile(scope, stored, { by: TEST }), second);
    const open = await inBusiness(listOpenExceptions, second);
    expect(open.find((row) => row.key === exceptionKey.refund(thousandId))).toMatchObject({
      assignee: 'founder',
      context: { amountPence: 100_000 },
    });
    expect(open.find((row) => row.key === exceptionKey.refund(twoId))).toBeUndefined();
    expect(open.find((row) => row.key === exceptionKey.complaint(twoId))).toMatchObject({
      kind: 'complaint',
      reason: 'refund',
    });
    expect(open.find((row) => row.key === exceptionKey.refund(sameId))).toMatchObject({
      context: { amountPence: 5_000 },
    });

    const { file } = openConversation(
      { personId: second.parties.vatContractor, text: 'You never came' },
      { newId: (prefix) => (prefix === 'case' ? randomUUID() : `${prefix}_${randomUUID()}`) },
    );
    const enquiry = await inBusiness(
      (scope) =>
        createCaseFile(scope, {
          file,
          conversationId: second.conversationId,
          partyId: second.parties.vatContractor,
          jobId: null,
          by: TEST,
        }),
      second,
    );
    const joblessId = hold(enquiry.file, 'Refund £40 please');
    await inBusiness((scope) => saveCaseFile(scope, enquiry, { by: TEST }), second);
    const jobless = (await inBusiness(listOpenExceptions, second)).find(
      (row) => row.key === exceptionKey.complaint(joblessId),
    );
    expect(jobless).toMatchObject({
      kind: 'complaint',
      jobId: null,
      conversationId: second.conversationId,
    });
  });
});

// V1 C04: a repeat is a new enquiry, with identity-bound context and no old price.
describe('V1 completed job to repeat enquiry', () => {
  it('prefills only for the original customer and never carries quote or tasks forward', async () => {
    const { jobId, propertyId } = seeded.first;
    const partyId = seeded.first.parties.customer;
    await moveJob(jobId, 'closed');
    const repeat = await inBusiness((scope) =>
      openEnquiryJob(scope, {
        customerPartyId: partyId,
        by: TEST,
        repeatJobId: jobId,
      }),
    );
    const [row] = await t.admin<{ stage: string; property_id: string; scope: unknown }>(
      'select stage, property_id, scope from jobs where id = $1',
      [repeat.jobId],
    );
    expect(row).toMatchObject({ stage: 'enquiry', property_id: propertyId, scope: { repeatJobId: jobId } });
    expect(repeat.jobId).not.toBe(jobId);
    const quote = await t.admin('select id from quotes where job_id = $1', [repeat.jobId]);
    expect(quote).toHaveLength(0);
    const foreign = await inBusiness(
      (scope) =>
        openEnquiryJob(scope, {
          customerPartyId: seeded.second.parties.customer,
          by: TEST,
          repeatJobId: jobId,
        }),
      seeded.second,
    );
    const [hidden] = await t.admin<{ property_id: string | null; scope: unknown }>(
      'select property_id, scope from jobs where id = $1',
      [foreign.jobId],
    );
    expect(hidden).toMatchObject({ property_id: null, scope: {} });
    const stranger = await inBusiness((scope) =>
      openEnquiryJob(scope, {
        customerPartyId: seeded.first.parties.tenant,
        by: TEST,
        repeatJobId: jobId,
      }),
    );
    const [unbound] = await t.admin('select property_id, scope from jobs where id = $1', [stranger.jobId]);
    expect(unbound).toMatchObject({ property_id: null, scope: {} });
  });
});

describe('job timeframe persistence', () => {
  it('orders urgent readings and customer corrections by their source, preserving the earlier preference', async () => {
    const held = await kept(seeded.first.parties.contractor);
    const original = { urgency: 'by_date', byDate: '2026-11-30', label: 'Next month please' };
    const correction = { urgency: 'by_date', byDate: '2026-11-30', label: 'No rush, before 30 November' };
    held.file.turns[0]!.at = '2026-10-29T09:00:00.000Z';
    const urgentTurn = { ...held.file.turns[0]!, id: 'urgent-timing', at: '2026-10-29T10:00:00.000Z' };
    held.file.turns.push(urgentTurn);
    await inBusiness((scope) => saveCaseFile(scope, held, { by: TEST }));
    const fact = (id: string, at: string, value: unknown) => ({
      id,
      key: 'customer_timeframe',
      value: JSON.stringify(value),
      at,
      by: 'scoping',
      source: { kind: 'seed' as const, note: 'invented timing statement' },
    });
    const write = (input: Parameters<typeof recordJobCustomerTimeframe>[1]['fact']) =>
      inBusiness((scope) => recordJobCustomerTimeframe(scope, { jobId: held.jobId!, fact: input, by: TEST }));
    const read = async () =>
      (
        await t.admin<{ customer_timeframe: unknown; scope: Record<string, unknown> }>(
          'select customer_timeframe, scope from jobs where id = $1',
          [held.jobId],
        )
      )[0]!;
    const before = fact('timing-before', '2026-10-29T09:00:00.000Z', original);
    await write(before);
    await inBusiness((scope) =>
      markJobUrgent(scope, { jobId: held.jobId!, turnId: urgentTurn.id, by: TEST }),
    );
    expect((await read()).customer_timeframe).toEqual({
      urgency: 'urgent',
      byDate: null,
      label: original.label,
    });
    expect((await read()).scope).toMatchObject({ originalCustomerTimeframe: original });
    await write({ ...before, id: 'delayed-old-fact' });
    expect((await read()).customer_timeframe).toMatchObject({ urgency: 'urgent' });
    const after = fact('timing-after', '2026-10-29T11:00:00.000Z', correction);
    await write(after);
    expect((await read()).customer_timeframe).toEqual(correction);
    await write(before);
    await write({ ...before, id: 'another-delayed-old-fact' });
    await write({
      ...before,
      id: 'old-source-read-late',
      at: '2026-10-29T12:00:00.000Z',
      source: { kind: 'thread', turnId: held.file.turns[0]!.id },
    });
    await inBusiness((scope) =>
      markJobUrgent(scope, { jobId: held.jobId!, turnId: urgentTurn.id, by: TEST }),
    );
    expect((await read()).customer_timeframe).toEqual(correction);
  });

  it('saves a recovered stale conversation without replaying an equal-value intermediate fact', async () => {
    const held = await kept(seeded.second.parties.owner, seeded.second);
    const original = { urgency: 'flexible', byDate: null, label: 'No rush' };
    const latest = { urgency: 'by_date', byDate: '2026-10-20', label: 'Before 20 October' };
    recordFact(held.file, {
      key: 'customer_timeframe',
      value: JSON.stringify(original),
      source: { kind: 'thread', turnId: held.file.turns[0]!.id },
      by: 'scoping',
    });
    const firstSaved = await inBusiness((scope) => saveCaseFile(scope, held, { by: TEST }), seeded.second);
    const repeated = recordFact(firstSaved.file, {
      key: 'customer_timeframe',
      value: JSON.stringify(original),
      source: { kind: 'thread', turnId: firstSaved.file.turns[0]!.id },
      by: 'scoping',
    });
    if (!repeated.ok) throw new Error(repeated.reason);
    await inBusiness((scope) => saveCaseFile(scope, firstSaved, { by: TEST }), seeded.second);
    const newer = recordFact(held.file, {
      key: 'customer_timeframe',
      value: JSON.stringify(latest),
      source: { kind: 'thread', turnId: held.file.turns[0]!.id },
      by: 'scoping',
    });
    if (!newer.ok) throw new Error(newer.reason);
    await inBusiness(
      (scope) => recordJobCustomerTimeframe(scope, { jobId: held.jobId!, fact: newer.value, by: TEST }),
      seeded.second,
    );
    const recovered = await inBusiness((scope) => loadCaseFile(scope, held.file.id), seeded.second);
    expect(
      JSON.parse(recovered!.file.facts.findLast((fact) => fact.key === 'customer_timeframe')!.value),
    ).toEqual(original);
    expect(recovered!.file.facts.findLast((fact) => fact.key === 'customer_timeframe')!.id).toBe(
      repeated.value.id,
    );
    const saved = await inBusiness((scope) => saveCaseFile(scope, recovered!, { by: TEST }), seeded.second);
    await inBusiness((scope) => saveCaseFile(scope, saved, { by: TEST }), seeded.second);
    await inBusiness(
      (scope) => recordJobCustomerTimeframe(scope, { jobId: held.jobId!, fact: newer.value, by: TEST }),
      seeded.second,
    );
    const [job] = await t.admin<{ customer_timeframe: unknown }>(
      'select customer_timeframe from jobs where id = $1',
      [held.jobId],
    );
    expect(job!.customer_timeframe).toEqual(latest);
    const recorded = await t.admin<{ payload: unknown }>(
      "select payload from events where subject_id = $1 and type = 'job.customer_timeframe_recorded'",
      [held.jobId],
    );
    expect(recorded).toEqual([{ payload: {} }, { payload: {} }, { payload: {} }]);
    const reloaded = await inBusiness((scope) => loadCaseFile(scope, held.file.id), seeded.second);
    expect(reloaded!.revision).toBe(saved.revision + 1);
  });

  it('persists customer words on the job, emits an empty event, and does not repeat it on a retry', async () => {
    const held = await kept(seeded.first.parties.vatContractor);
    const timeframe = { urgency: 'by_date', byDate: '2026-10-20', label: 'before 20 October' };
    recordFact(held.file, {
      key: 'customer_timeframe',
      value: JSON.stringify(timeframe),
      source: { kind: 'thread', turnId: held.file.turns[0]!.id },
      by: 'scoping',
    });
    const saved = await inBusiness((scope) => saveCaseFile(scope, held, { by: TEST }));
    await inBusiness((scope) => saveCaseFile(scope, saved, { by: TEST }));
    const [job] = await t.admin<{ customer_timeframe: unknown }>(
      'select customer_timeframe from jobs where id = $1',
      [held.jobId],
    );
    expect(job!.customer_timeframe).toEqual(timeframe);
    const recorded = await t.admin<{ payload: unknown }>(
      "select payload from events where subject_id = $1 and type = 'job.customer_timeframe_recorded'",
      [held.jobId],
    );
    expect(recorded).toEqual([{ payload: {} }]);
    expect(await withBusiness(t.db, seeded.second, (scope) => loadCaseFile(scope, held.file.id))).toBeNull();
  });
});

/** An ordinary held question on Ben's desk, its card and the item it holds. */
async function heldQuestion() {
  const stored = await kept(seeded.first.parties.admin);
  const held = holdItem(stored.file, {
    approver: { kind: 'human', id: 'ben' },
    asked: 'Do you do wallpapering?',
    reason: 'lead_flag: question_for_ben',
    missing: { kind: 'rule', name: 'question_for_ben' },
  });
  if (!held.ok) throw new Error(held.reason);
  await inBusiness((scope) => saveCaseFile(scope, stored, { by: TEST }));
  const card = (await inBusiness(listOpenExceptions)).find(
    (row) => row.kind === 'held' && row.context.recovery?.itemId === held.value.id,
  );
  expect(card).toBeDefined();
  const released = () =>
    t.admin<{ payload: unknown }>(
      "select payload from queue.jobs where business_id=$1 and type='case.released' and dedupe_key=$2",
      [seeded.first.businessId, `case.released:${held.value.id}`],
    );
  return { stored, itemId: held.value.id, key: card!.key, released };
}

it('answering a held question queues exactly that item once, for the desk to reply with the answer', async () => {
  const { stored, itemId, key, released } = await heldQuestion();
  const answer = () =>
    inBusiness((scope) =>
      resolveException(scope, {
        key,
        resolution: 'cleared',
        by: partyActor(seeded.first.parties.operator),
        note: 'Yes, we hang wallpaper',
        reply: true,
      }),
    );
  await answer();
  await answer();
  expect(await released()).toEqual([{ payload: { caseFileId: stored.file.id, itemId } }]);
  const read = await inBusiness((scope) => loadCaseFile(scope, stored.file.id));
  expect(read!.file.held.some((item) => item.id === itemId)).toBe(false);
});

// 17 Nov 2026: Ben closed three held cards as handled and the lead agent messaged each customer at once.
it('closing a held question as done releases it with nothing queued to the customer', async () => {
  const { stored, itemId, key, released } = await heldQuestion();
  await inBusiness((scope) =>
    resolveException(scope, {
      key,
      resolution: 'cleared',
      by: partyActor(seeded.first.parties.operator),
      note: 'Handled on the phone',
    }),
  );
  expect(await released()).toEqual([]);
  const read = await inBusiness((scope) => loadCaseFile(scope, stored.file.id));
  expect(read!.file.held.some((item) => item.id === itemId)).toBe(false);
  expect((await inBusiness(listOpenExceptions)).some((row) => row.key === key)).toBe(false);
});

it('refuses a reply with no answer to send', async () => {
  const { key } = await heldQuestion();
  await expect(
    inBusiness((scope) =>
      resolveException(scope, {
        key,
        resolution: 'cleared',
        by: partyActor(seeded.first.parties.operator),
        note: '  ',
        reply: true,
      }),
    ),
  ).rejects.toThrow(TypeError);
});

describe("a quote version's presentation for the customer's page", () => {
  /** Keep the directives the picture gives now for a version, as the quote agent's lane does. */
  const keep = (jobId: string, versionId: string) =>
    inBusiness(async (scope) => {
      const held = (await caseFileOfJob(scope, jobId))!;
      const key = `quote:${jobId}:${versionId}`;
      recordPresentation(held.file, { purpose: 'quote', sourceTurnId: null, key });
      const receipt = held.file.context!.presentations!.find((r) => r.id === `presentation:${key}`)!;
      receipt.quoteVersionId = versionId;
      await saveQuotePresentation(scope, held, held.file, receipt, TEST);
    });
  const setDetail = (jobId: string, value: 'concise' | 'detailed') =>
    inBusiness(async (scope) => {
      const held = (await caseFileOfJob(scope, jobId))!;
      setStaffPicture(held.file, { dimension: 'detail', value, basis: 'staff_set' });
      await saveCaseFile(scope, held, { by: TEST });
    });
  const shown = (jobId: string, versionIds: string[], business: SeededBusiness = seeded.first) =>
    inBusiness((scope) => quotePagePresentation(scope, { jobId, versionIds }), business);

  it('is the directives kept for the nearest version it was made from, and standard where none were', async () => {
    const jobId = (await kept(seeded.first.parties.customer)).jobId!;
    const [draft, redraft, edit, unrelated] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    expect(await shown(jobId, [draft])).toEqual(standardQuotePresentation());

    await setDetail(jobId, 'concise');
    await keep(jobId, draft);
    await setDetail(jobId, 'detailed');
    await keep(jobId, redraft);
    await setDetail(jobId, 'concise');

    // Each version has what was kept for it, whatever the picture says now.
    expect(await shown(jobId, [draft])).toEqual({ ...standardQuotePresentation(), detail: 'concise' });
    expect(await shown(jobId, [redraft, draft])).toEqual({
      ...standardQuotePresentation(),
      detail: 'detailed',
    });
    // An edit kept none of its own: it has its source's, the nearest first.
    expect(await shown(jobId, [edit, redraft, draft])).toEqual({
      ...standardQuotePresentation(),
      detail: 'detailed',
    });
    expect(await shown(jobId, [unrelated])).toEqual(standardQuotePresentation());
    expect(await shown(jobId, [])).toEqual(standardQuotePresentation());
    // Another business is shown nothing of it.
    expect(await shown(jobId, [draft], seeded.second)).toEqual(standardQuotePresentation());
  });

  it('reads no receipt that was kept for a reply, names no version, or holds a value it does not know', async () => {
    const jobId = (await kept(seeded.first.parties.customer)).jobId!;
    const versionId = randomUUID();
    await setDetail(jobId, 'detailed');
    await inBusiness(async (scope) => {
      const held = (await caseFileOfJob(scope, jobId))!;
      const directives = recordPresentation(held.file, {
        purpose: 'reply',
        sourceTurnId: null,
        key: 'run-1',
      });
      recordPresentation(held.file, { purpose: 'quote', sourceTurnId: null, key: 'unbound' });
      const at = new Date().toISOString();
      held.file.context!.presentations!.push(
        {
          id: 'presentation:reply-2',
          purpose: 'reply',
          sourceTurnId: null,
          pictureVersion: 1,
          directives,
          at,
          quoteVersionId: versionId,
        },
        {
          id: 'presentation:old-shape',
          purpose: 'quote',
          sourceTurnId: null,
          pictureVersion: 1,
          directives: { ...directives, leadWith: 'price' } as unknown as typeof directives,
          at,
          quoteVersionId: versionId,
        },
      );
      await saveCaseFile(scope, held, { by: TEST });
    });
    expect(await shown(jobId, [versionId])).toEqual(standardQuotePresentation());
  });

  // 5 Dec 2026: after a rollback, a quote whose receipt a newer release kept with a field this one
  // does not know keeps the set-out kept for it, rather than falling back to the standard one.
  it('reads a receipt a newer release kept with fields this one does not know, without them', async () => {
    const jobId = (await kept(seeded.first.parties.customer)).jobId!;
    const versionId = randomUUID();
    await setDetail(jobId, 'detailed');
    await inBusiness(async (scope) => {
      const held = (await caseFileOfJob(scope, jobId))!;
      const key = `quote:${jobId}:${versionId}`;
      recordPresentation(held.file, { purpose: 'quote', sourceTurnId: null, key });
      const receipt = held.file.context!.presentations!.find((r) => r.id === `presentation:${key}`)!;
      receipt.quoteVersionId = versionId;
      // Two set-out choices no release makes yet, as a newer one might keep them.
      Object.assign(receipt.directives, { priceLayout: 'by_room', proofOrder: ['proof_of_work', 'vetting'] });
      await saveQuotePresentation(scope, held, held.file, receipt, TEST);
    });
    expect(await shown(jobId, [versionId])).toEqual({ ...standardQuotePresentation(), detail: 'detailed' });
  });

  // Intent: findings of the Handy Guarantee change's review: a tenant's repair is priced to the home's
  // landlord or property manager, so a tenant's "my flat" must not tell them "In your home", and each
  // reads the set-out the approved plan gives them.
  it.each([
    {
      kind: 'landlord',
      property: 'landlord',
      fears: 'letting',
      home: '14 Test Road',
      phones: ['+447700900964', '+447700900965'],
    },
    {
      kind: 'manager',
      property: 'managing_agent',
      fears: 'agent',
      home: '16 Test Road',
      phones: ['+447700900966', '+447700900967'],
    },
  ] as const)('sets the guarantee out for the $kind paying for a tenant’s repair', async (payer) => {
    const writing = { by: TEST, createdFrom: 'staff' as const };
    const [phone, payerPhone] = payer.phones;
    const { propertyId } = await inBusiness(async (scope) => {
      const { landlordId } = await addLandlord(scope, {
        ...writing,
        name: 'Robin Example',
        phone: payerPhone,
        kind: payer.kind,
      });
      return addHome(scope, {
        ...writing,
        landlordId,
        address: `${payer.home}, Beeston, NG9 2AB`,
        tenants: [{ name: 'Maya Example', phone }],
      });
    });
    const tenant = (
      await inBusiness((scope) => partyForTypedPhone(scope, { ...writing, name: 'Maya Example', phone }))
    ).partyId;
    const words = 'The kitchen tap in my flat is leaking';
    await receiveMessage(t.db, seeded.first, {
      channel: 'whatsapp',
      from: phone,
      to: seeded.first.businessPhone,
      body: words,
      providerMessageId: `SM${randomUUID()}`,
    });
    const { file, turn } = openConversation(
      { personId: tenant, text: words },
      { newId: (prefix) => (prefix === 'case' ? randomUUID() : `${prefix}_${randomUUID()}`) },
    );
    expect(
      recordCustomerPicture(file, [
        {
          turnId: turn.id,
          dimension: 'property',
          value: 'own_home',
          quote: 'my flat',
          basis: 'said',
          polarity: 'asserted',
          speaker: 'customer',
          message: 1,
        },
      ]),
    ).toEqual([]);
    const jobId = await enquiryOf(tenant);
    await inBusiness(async (scope) => {
      const { conversationId } = await ensureConversation(scope, tenant, TEST);
      await createCaseFile(scope, { file, conversationId, partyId: tenant, jobId, by: TEST });
      await scope.tx.execute(sql`update jobs set property_id = ${propertyId} where id = ${jobId}`);
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: TEST,
        subjectId: jobId,
        payload: { scopeVersion: 1 },
        idempotencyKey: `test:${jobId}:home`,
        jobId,
      });
    });
    const versionId = randomUUID();
    await keep(jobId, versionId);
    expect((await shown(jobId, [versionId])).fears).toBe('home');

    expect(await inBusiness((scope) => handRepairToLandlord(scope, { jobId, by: TEST }))).toBe(true);
    const theirs = {
      fears: payer.fears,
      guaranteeOrder: [...GUARANTEE_FOR[payer.property].guaranteeOrder],
      extrasOrder: [...EXTRAS_FOR[payer.property]],
      extrasAfterPayment: [...EXTRAS_AFTER_PAYMENT_FOR[payer.property]],
    };
    expect(await shown(jobId, [versionId])).toEqual({ ...standardQuotePresentation(), ...theirs });
    // A version with nothing kept for it reads the same.
    expect(await shown(jobId, [])).toEqual({ ...standardQuotePresentation(), ...theirs });
  });
});
