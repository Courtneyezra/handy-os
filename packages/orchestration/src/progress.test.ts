/**
 * From booked to done: the taps, the photos, the completion gate, extra work and the date it
 * re-walks. An embedded Postgres, a fake model and the fake gate.
 *
 * The seeded handyman works Mondays, except 2026-10-19, and already holds the morning of
 * 2026-10-07. Each test books a different Monday so the two do not take the same half day.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { formatPence } from '@handy-os/domain';
import { assignRole, PermissionDeniedError } from '@handy-os/identity';
import {
  approveOrEditQuote,
  draftQuoteFromIntake,
  loadQuoteForJob,
  type IntakeLine,
} from '@handy-os/quoting';
import { createFakeModel, createFakeRunner } from '@handy-os/quoting/testing';
import { confirmBooking, holdSlot, type SlotType } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import {
  acceptExtraWork,
  completeJob,
  declineExtraWork,
  proposeExtraWork,
  recordTaskPhoto,
  reportProgress,
} from './job-progress';
import { memoryObjectStore, type ObjectStore } from './storage';

const NOW = new Date('2026-10-06T10:00:00Z');
const TEST = systemActor('test');
const PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  ),
);

const intake: IntakeLine[] = [
  {
    lineId: 'line_1',
    title: 'Fix the dripping kitchen tap',
    category: 'plumbing_minor',
    assumptions: ['isolation valve works'],
  },
  { lineId: 'line_2', title: 'Put up three shelves', category: 'shelving' },
];

let t: TestDatabase;
let seeded: SeededBusinesses;
let providers: FakeProviders;
let photos: ObjectStore;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  providers = createFakeProviders();
  photos = memoryObjectStore();
});
afterAll(() => t.close());

const notices = () => ({ providers, now: () => NOW });
const handyman = () => seeded.first.parties.contractor;
const customer = () => seeded.first.parties.customer;
const handymanName = () => 'Test Handyman';
const texts = (body: string) =>
  providers.messaging.sent.filter((message) => message.channel === 'sms' && message.body === body);

async function newJob(business: SeededBusiness = seeded.first): Promise<string> {
  return withBusiness(t.db, business, async (scope) => {
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Tap and shelves',
      requestedByPartyId: business.parties.customer,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: TEST,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `test:objective:${objectiveId}`,
    });
    const jobId = randomUUID();
    await scope.tx.insert(schema.jobs).values({
      id: jobId,
      businessId: scope.businessId,
      objectiveId,
      customerPartyId: business.parties.customer,
      stage: 'scoping',
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: TEST,
      subjectId: jobId,
      payload: { objectiveId, stage: 'scoping' },
      idempotencyKey: `test:job:${jobId}`,
      jobId,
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
      actor: TEST,
      subjectId: assignmentId,
      payload: { jobId, contractorPartyId: business.parties.contractor, role: 'lead' },
      idempotencyKey: `test:assignment:${assignmentId}`,
      jobId,
    });
    return jobId;
  });
}

async function quotedJob(business: SeededBusiness = seeded.first) {
  const jobId = await newJob(business);
  const drafted = await draftQuoteFromIntake(
    t.db,
    business,
    { jobId, intakeLines: intake },
    {
      llm: createFakeModel({ priceFor: (id) => (id === 'line_1' ? 9_000 : 12_000) }),
      runner: createFakeRunner(async (call) => {
        await call('submit_build', {
          lines: [
            {
              lineIndex: 0,
              time: { minutes: 60, confidence: 'high', rangeMinutes: [45, 80] },
              materials: [{ skuCode: 'MAT-TAP-CART-35', quantity: 1 }],
            },
            { lineIndex: 1, time: { minutes: 90, confidence: 'medium' } },
          ],
        });
      }),
      retryDelayMs: 0,
    },
  );
  return { jobId, versionId: drafted.versionId };
}

/** Book a confirmed place and move the job to scheduled. The minutes are the diary's, not the quote's. */
async function book(jobId: string, day: string, slot: SlotType, minutes: number): Promise<string> {
  return withBusiness(t.db, seeded.first, async (scope) => {
    const held = await holdSlot(
      scope,
      { jobId, contractorPartyId: handyman(), day, slot, minutes, by: TEST },
      NOW,
    );
    await confirmBooking(scope, { bookingId: held.bookingId, by: TEST }, NOW);
    const [job] = await scope.tx
      .select({ stage: schema.jobs.stage })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    if (!job) throw new Error('missing job');
    await scope.tx
      .update(schema.jobs)
      .set({ stage: 'scheduled' })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: TEST,
      subjectId: jobId,
      payload: { from: job.stage, to: 'scheduled' },
      idempotencyKey: `test:stage:${jobId}:scheduled`,
      jobId,
    });
    return held.bookingId;
  });
}

async function addTask(jobId: string, title: string): Promise<string> {
  return withBusiness(t.db, seeded.first, async (scope) => {
    const taskId = randomUUID();
    await scope.tx.insert(schema.tasks).values({
      id: taskId,
      businessId: scope.businessId,
      jobId,
      title,
      assigneePartyId: handyman(),
      capability: 'human',
      estimatedMinutes: 60,
      status: 'pending',
    });
    await appendEvent(scope, {
      type: 'task.created',
      actor: TEST,
      subjectId: taskId,
      payload: { jobId },
      idempotencyKey: `test:task:${taskId}`,
      jobId,
    });
    return taskId;
  });
}

const progress = (jobId: string, step: 'on_my_way' | 'arrived') =>
  reportProgress(t.db, seeded.first, { jobId, byPartyId: handyman(), step }, notices());

async function arrive(jobId: string) {
  await progress(jobId, 'on_my_way');
  await progress(jobId, 'arrived');
}

const photo = (jobId: string, taskId: string, phase: 'before' | 'after') =>
  recordTaskPhoto(
    t.db,
    seeded.first,
    { jobId, byPartyId: handyman(), taskId, phase, contentType: 'image/png', bytes: PNG },
    photos,
  );

describe('from booked to done', () => {
  it('tells the customer on the way, on arrival and when the work is finished', async () => {
    const { jobId, versionId } = await quotedJob();
    await approveOrEditQuote(t.db, seeded.first, { versionId, byPartyId: handyman() });
    await book(jobId, '2026-10-12', 'am', 90);
    const taskId = await addTask(jobId, 'Fix the tap');

    const way = await progress(jobId, 'on_my_way');
    expect(way).toEqual({ step: 'on_my_way', words: 'Test Handyman is on the way.' });
    await progress(jobId, 'on_my_way');
    expect(texts('Test Handyman is on the way.')).toHaveLength(1);

    const there = await progress(jobId, 'arrived');
    expect(there.words).toBe('Test Handyman has arrived.');
    expect(texts('Test Handyman has arrived.')).toEqual([
      expect.objectContaining({ to: seeded.first.customerPhone, channel: 'sms' }),
    ]);

    const early = completeJob(
      t.db,
      seeded.first,
      {
        jobId,
        byPartyId: handyman(),
        verdict: null,
        reason: null,
        signature: { contentType: 'image/png', bytes: PNG },
        nothingToReport: true,
        snags: null,
        extras: null,
        accessNotes: null,
      },
      photos,
      notices(),
    );
    await expect(early).rejects.toMatchObject({
      code: 'not_ready',
      failures: [`photo_before:${taskId}`, `photo_after:${taskId}`],
    });

    const before = await photo(jobId, taskId, 'before');
    expect(before.url).toMatch(/^memory:\/\//);
    expect((await photo(jobId, taskId, 'before')).documentId).toBe(before.documentId);
    await photo(jobId, taskId, 'after');

    const done = await completeJob(
      t.db,
      seeded.first,
      {
        jobId,
        byPartyId: handyman(),
        verdict: null,
        reason: null,
        signature: { contentType: 'image/png', bytes: PNG },
        nothingToReport: true,
        snags: null,
        extras: null,
        accessNotes: null,
      },
      photos,
      notices(),
    );
    expect(done).toEqual({ step: 'complete', words: 'Test Handyman has finished the work.' });
    await completeJob(
      t.db,
      seeded.first,
      {
        jobId,
        byPartyId: handyman(),
        verdict: null,
        reason: null,
        signature: null,
        nothingToReport: true,
        snags: null,
        extras: null,
        accessNotes: null,
      },
      photos,
      notices(),
    );
    expect(texts('Test Handyman has finished the work.')).toHaveLength(1);
    expect(await t.admin(`select id from job_completions where job_id = $1`, [jobId])).toHaveLength(1);
    expect(
      await t.admin(
        `select payload->>'step' as step from events where subject_id = $1 and type = 'job.progress_reported' order by seq`,
        [jobId],
      ),
    ).toEqual([{ step: 'on_my_way' }, { step: 'arrived' }, { step: 'complete' }]);
    await expect(progress(jobId, 'on_my_way')).rejects.toMatchObject({ code: 'out_of_order' });
  });

  it('refuses the wrong handyman, a job with no date, a step out of order, and extra work on a draft', async () => {
    const bare = await newJob();
    await expect(progress(bare, 'on_my_way')).rejects.toMatchObject({ code: 'not_booked' });

    const { jobId, versionId } = await quotedJob();
    await book(jobId, '2026-12-07', 'am', 90);
    const other = await withBusiness(t.db, seeded.first, async (scope) => {
      const partyId = randomUUID();
      await scope.tx.insert(schema.parties).values({
        id: partyId,
        businessId: scope.businessId,
        kind: 'person',
        displayName: 'Second Test Handyman',
        createdFrom: 'seed',
      });
      await appendEvent(scope, {
        type: 'party.created',
        actor: TEST,
        subjectId: partyId,
        payload: { kind: 'person', createdFrom: 'seed' },
        idempotencyKey: `test:party:${partyId}`,
      });
      await assignRole(scope, { partyId, role: 'contractor', by: TEST });
      return partyId;
    });
    await expect(
      reportProgress(t.db, seeded.first, { jobId, byPartyId: other, step: 'on_my_way' }, notices()),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      reportProgress(
        t.db,
        seeded.first,
        { jobId, byPartyId: seeded.second.parties.contractor, step: 'on_my_way' },
        notices(),
      ),
    ).rejects.toBeInstanceOf(PermissionDeniedError);

    await expect(progress(jobId, 'arrived')).rejects.toMatchObject({ code: 'out_of_order' });
    await arrive(jobId);
    await expect(
      proposeExtraWork(
        t.db,
        seeded.first,
        {
          jobId,
          byPartyId: handyman(),
          line: { title: 'Board over the hole', category: 'general_fixing', minutes: 30 },
        },
        notices(),
      ),
    ).rejects.toMatchObject({ code: 'quote_not_approved' });
    expect(await t.admin(`select 1 from extra_work where job_id = $1`, [jobId])).toEqual([]);
    expect(versionId).toBeTruthy();
  });

  it('offers extra work inside his steps and moves the day when the afternoon is already taken', async () => {
    const { jobId, versionId } = await quotedJob();
    await approveOrEditQuote(t.db, seeded.first, { versionId, byPartyId: handyman() });
    // 200 minutes still fits a morning. The extra pushes it past a half day, and the afternoon of
    // that Monday is filled so it cannot stay.
    const bookingId = await book(jobId, '2026-10-26', 'am', 200);
    const filler = await newJob();
    await book(filler, '2026-10-26', 'pm', 240);
    await arrive(jobId);

    const title = 'Board over the hole';
    const proposed = await proposeExtraWork(
      t.db,
      seeded.first,
      { jobId, byPartyId: handyman(), line: { title, category: 'general_fixing', minutes: 90 } },
      notices(),
    );
    expect(proposed.status).toBe('proposed');
    const [priced] = await t.admin<{ total_pence: number }>(
      `select v.total_pence from extra_work e join quote_versions v on v.id = e.quote_version_id where e.id = $1`,
      [proposed.extraWorkId],
    );
    const offer =
      `${handymanName()} has found extra work (${title}) at ${formatPence(priced?.total_pence ?? 0)}. ` +
      'It waits for you to accept it before he starts.';
    expect(texts(offer)).toEqual([
      expect.objectContaining({ to: seeded.first.customerPhone, channel: 'sms' }),
    ]);

    const accepted = await acceptExtraWork(t.db, seeded.first, { jobId, byPartyId: customer() }, notices());
    expect(accepted).toMatchObject({
      status: 'accepted',
      extraWorkId: proposed.extraWorkId,
      day: '2026-11-02',
      dateChanged: true,
    });
    expect(await t.admin(`select title from tasks where job_id = $1`, [jobId])).toEqual([{ title }]);
    expect(
      await t.admin(`select first_day::text, slot, minutes from bookings where id = $1`, [bookingId]),
    ).toEqual([{ first_day: '2026-11-02', slot: 'full_day', minutes: 290 }]);
    expect(texts(`${handymanName()} will do the extra work (${title}).`)).toHaveLength(1);
    expect(texts(`Your booking with ${handymanName()} is now Monday 2 November 2026.`)).toHaveLength(1);
    const standing = await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, jobId));
    expect(standing?.current).toMatchObject({ status: 'approved' });
    expect(standing?.current?.id).not.toBe(versionId);

    await acceptExtraWork(t.db, seeded.first, { jobId, byPartyId: customer() }, notices());
    expect(texts(`${handymanName()} will do the extra work (${title}).`)).toHaveLength(1);
    expect(await t.admin(`select id from tasks where job_id = $1`, [jobId])).toHaveLength(1);
  });

  it('holds extra work outside his time band and does not text the customer', async () => {
    const { jobId, versionId } = await quotedJob();
    await approveOrEditQuote(t.db, seeded.first, { versionId, byPartyId: handyman() });
    await book(jobId, '2026-11-09', 'am', 90);
    await arrive(jobId);
    const before = providers.messaging.sent.length;
    const proposed = await proposeExtraWork(
      t.db,
      seeded.first,
      {
        jobId,
        byPartyId: handyman(),
        line: {
          title: 'A line outside his band',
          category: 'general_fixing',
          minutes: 15,
          changes: [{ lineKey: 'line_1', minutes: 1 }],
        },
      },
      notices(),
    );
    expect(proposed.status).toBe('held');
    expect(providers.messaging.sent).toHaveLength(before);
    const standing = await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, jobId));
    expect(standing?.current).toMatchObject({ id: versionId, status: 'approved' });
    await expect(
      acceptExtraWork(t.db, seeded.first, { jobId, byPartyId: customer() }, notices()),
    ).rejects.toMatchObject({ code: 'waiting_for_operator' });
  });

  it('lets the customer decline extra work and leaves the booking where it is', async () => {
    const { jobId, versionId } = await quotedJob();
    await approveOrEditQuote(t.db, seeded.first, { versionId, byPartyId: handyman() });
    const bookingId = await book(jobId, '2026-11-16', 'am', 90);
    await arrive(jobId);
    const title = 'Ease the cupboard door';
    const proposed = await proposeExtraWork(
      t.db,
      seeded.first,
      { jobId, byPartyId: handyman(), line: { title, category: 'general_fixing', minutes: 20 } },
      notices(),
    );
    expect(proposed.status).toBe('proposed');
    const declined = await declineExtraWork(t.db, seeded.first, { jobId, byPartyId: customer() }, notices());
    expect(declined).toMatchObject({ status: 'declined', extraWorkId: proposed.extraWorkId });
    expect(
      texts(`The extra work was not added. Your booking with ${handymanName()} still stands.`),
    ).toHaveLength(1);
    expect(
      await t.admin(`select first_day::text, slot, minutes from bookings where id = $1`, [bookingId]),
    ).toEqual([{ first_day: '2026-11-16', slot: 'am', minutes: 90 }]);
    expect(await t.admin(`select id from tasks where job_id = $1 and title = $2`, [jobId, title])).toEqual(
      [],
    );
  });
});
