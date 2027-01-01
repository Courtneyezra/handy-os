/**
 * From booked to done: the taps, the photos, the completion gate, extra work and where it goes, and
 * a handyman running late. An embedded Postgres, a fake model and the fake gate.
 *
 * The seeded handyman works Mondays, except 2026-10-19, and already holds the morning of
 * 2026-10-07. Each test books a different Monday so the two do not take the same half day.
 */
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createFakeProviders,
  setTestSetting,
  triedThroughSuspension,
  type FakeProviders,
} from '@handy-os/comms/testing';
import {
  CANCELLATION_PERIOD_WORDS,
  earlyStartWaitWords,
  EARLY_START_DOOR_WAIT_MINUTES,
  queueMaxAttempts,
  systemActor,
  type ArrivalTold,
  type QueueJobPayload,
  type RunningLateMinutes,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { formatPence } from '@handy-os/domain';
import { addHome, addLandlord, assignRole, PermissionDeniedError } from '@handy-os/identity';
import {
  approveOrEditQuote,
  draftQuoteFromIntake,
  loadQuoteForJob,
  loadQuoteVersion,
  type IntakeLine,
} from '@handy-os/quoting';
import { createFakeModel, createFakeRunner, draftUnsent, holdAsBefore } from '@handy-os/quoting/testing';
import {
  bookHomeVisit,
  confirmBooking,
  holdSlot,
  planHomeVisits,
  sendBookingReminder,
  SlotUnavailableError,
  type SlotType,
  setStandingDay,
  setTypedDay,
} from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { doorYesWait, earlyStartYesNeeded, recordEarlyStartRequest, runDoorWait } from './index';
import { jobCancelState } from './job-cancel';
import {
  acceptExtraWork,
  answeredExtraWork,
  completeJob,
  decideHeldExtraWork,
  declineExtraWork,
  pendingExtraWork,
  proposeExtraWork,
  reportProgress,
} from './job-progress';
import {
  answerFoundQuestions,
  chaseFoundWork,
  correctFoundWork,
  declineFoundWork,
  extraWorkForHandyman,
  foundWorkToPrice,
  priceFoundWork,
  recordFoundPrice,
  reportFoundWork,
  sendFoundWork,
} from './found-work';
import { reportRunningLate, sendHomeVisitLateNotice, sendLateNotice } from './running-late';
import { joinedPlan } from '@handy-os/money/testing';
import { vetHandyman } from './picks';
import { setContractorProfile } from './profiles';
import { TEST_CENTRE } from './testing';
import { confirmJobFile, prepareJobFile, type JobFileKind } from './job-files';
import { documentStorageKey, memoryObjectStore, type MemoryObjectStore } from './storage';

const NOW = new Date('2026-10-06T10:00:00Z');
const TEST = systemActor('test');
const PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  ),
);
const PNG_SHA256 = createHash('sha256').update(PNG).digest('hex');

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
let photos: MemoryObjectStore;

beforeAll(async () => {
  // Booking re-walks use the system clock; keep them on the fixture's calendar too.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  providers = createFakeProviders();
  photos = memoryObjectStore();
});
afterAll(async () => {
  try {
    await t.close();
  } finally {
    vi.useRealTimers();
  }
});

/** His usual Monday, confirmed on `day`: a week sells only while its confirmation is recent. */
const confirmMonday = (day: string, endTime = '18:00') =>
  withBusiness(t.db, seeded.first, (scope) =>
    setStandingDay(
      scope,
      { partyId: handyman(), dayOfWeek: 1, startTime: '09:00', endTime, isActive: true, by: TEST },
      new Date(`${day}T07:00:00Z`),
    ),
  );

const LINKS = 'https://api.handy.example.invalid/q/';
const notices = () => ({ providers, now: () => NOW, quoteLinkUrl: (token: string) => `${LINKS}${token}` });
const handyman = () => seeded.first.parties.contractor;
const customer = () => seeded.first.parties.customer;
const handymanName = () => 'Test Handyman';
const texts = (body: string) =>
  providers.messaging.sent.filter((message) => message.channel === 'sms' && message.body === body);
/** The ask about extra work, on WhatsApp: the seeded customer's window is open. */
const asks = (body: string) =>
  providers.messaging.sent.filter((message) => message.channel === 'whatsapp' && message.body === body);

async function newJob(business: SeededBusiness = seeded.first): Promise<string> {
  return withBusiness(t.db, business, async (scope) => {
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Tap and shelves',
      propertyId: business.propertyId,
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
      propertyId: business.propertyId,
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

/** Handy's price, approved as the draft lands unless it is asked to stand held for Ben's check. */
async function quotedJob(business: SeededBusiness = seeded.first, options: { heldForBen?: boolean } = {}) {
  const jobId = await newJob(business);
  const drafted = await (options.heldForBen ? draftUnsent : draftQuoteFromIntake)(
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
  if (options.heldForBen) await holdAsBefore(t.db, business, drafted.versionId);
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

/** The job's tasks, by title. Booking makes one for each line of the quote the customer paid. */
const jobTasks = (jobId: string) =>
  t.admin<{ id: string; title: string }>(`select id, title from tasks where job_id = $1 order by title`, [
    jobId,
  ]);

/**
 * The offered version's total, the price of its new lines, and the on-site minutes between it and
 * the standing version.
 */
async function offerOf(extraWorkId: string) {
  const [row] = await t.admin<{ offered: number; added: number; minutes: number; token: string }>(
    `select o.total_pence as offered,
            (select token from quote_links l where l.quote_id = o.quote_id) as token,
            (select sum(labour_pence + materials_pence + adjustment_pence) from quote_lines n
              where n.quote_version_id = o.id
                and n.line_key not in (select line_key from quote_lines where quote_version_id = s.id))::int as added,
            (select sum(minutes + allowance_minutes) from quote_lines where quote_version_id = o.id)::int
          - (select sum(minutes + allowance_minutes) from quote_lines where quote_version_id = s.id)::int as minutes
       from extra_work e
       join quote_versions o on o.id = e.quote_version_id
       join quote_versions s on s.quote_id = o.quote_id and s.status = 'approved'
      where e.id = $1`,
    [extraWorkId],
  );
  if (!row) throw new Error('missing offer');
  return row;
}

const offerText = (
  title: string,
  offer: { offered: number; added: number; token: string },
  otherWorkChanged = false,
  where = '',
) =>
  `${handymanName()} has found extra work: ${title}, ${formatPence(offer.added)}` +
  (otherWorkChanged ? ', and the other work has been updated' : '') +
  `; new job total ${formatPence(offer.offered)}. It waits for you to accept it before he starts. ${where}` +
  `Accept or decline it here: ${LINKS}${offer.token}`;

const signedOff = (jobId: string) => ({
  jobId,
  byPartyId: handyman(),
  verdict: 'happy' as const,
  reason: null,
  signature: null,
  nothingToReport: true,
  snags: null,
  extras: null,
  accessNotes: null,
});

async function photographAll(jobId: string) {
  for (const task of await jobTasks(jobId)) {
    await photo(jobId, task.id, 'before');
    await photo(jobId, task.id, 'after');
  }
}

const extra = (jobId: string, line: Parameters<typeof proposeExtraWork>[2]['line']) => {
  // Successive offers have a chronological order even with the fixture clock frozen.
  vi.setSystemTime(Date.now() + 1);
  return proposeExtraWork(t.db, seeded.first, { jobId, byPartyId: handyman(), line }, notices());
};

const extraStatus = async (extraWorkId: string) =>
  (await t.admin<{ status: string }>(`select status from extra_work where id = $1`, [extraWorkId]))[0]
    ?.status;

const progress = (jobId: string, step: 'on_my_way' | 'arrived') =>
  reportProgress(t.db, seeded.first, { jobId, byPartyId: handyman(), step }, notices());

async function arrive(jobId: string) {
  await progress(jobId, 'on_my_way');
  await progress(jobId, 'arrived');
}

/** The store holds any bytes under the declared type: nothing here reads them. */
const contentTypeOf = (kind: JobFileKind) =>
  kind === 'extra_work_video' ? 'video/mp4' : kind === 'extra_work_voice' ? 'audio/mp4' : 'image/png';

async function upload(
  jobId: string,
  kind: JobFileKind,
  taskId: string | null,
  store: MemoryObjectStore = photos,
) {
  const prepared = await prepareJobFile(
    t.db,
    seeded.first,
    {
      jobId,
      byPartyId: handyman(),
      kind,
      taskId,
      contentType: contentTypeOf(kind),
      byteLength: PNG.byteLength,
      sha256: PNG_SHA256,
    },
    store,
  );
  if ('durability' in prepared) return prepared;
  expect(await store.receive(prepared.url.slice('/object-uploads/'.length), PNG, contentTypeOf(kind))).toBe(
    true,
  );
  return confirmJobFile(
    t.db,
    seeded.first,
    { jobId, byPartyId: handyman(), documentId: prepared.documentId },
    store,
  );
}

const photo = (jobId: string, taskId: string, phase: 'before' | 'after') => upload(jobId, phase, taskId);

const signature = async (jobId: string) => ({
  documentId: (await upload(jobId, 'signature', null)).documentId,
});

describe('from booked to done', () => {
  it('tells the customer on the way, on arrival and when the work is finished', async () => {
    const { jobId } = await quotedJob();
    await book(jobId, '2026-10-12', 'am', 90);
    const tasks = await jobTasks(jobId);
    expect(tasks.map((task) => task.title)).toEqual(['Fix the dripping kitchen tap', 'Put up three shelves']);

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
        signature: await signature(jobId),
        nothingToReport: true,
        snags: null,
        extras: null,
        accessNotes: null,
      },
      photos,
      notices(),
    );
    const failures = tasks.flatMap((task) => [`photo_before:${task.id}`, `photo_after:${task.id}`]);
    await expect(early).rejects.toMatchObject({ code: 'not_ready' });
    expect(
      ((await early.catch((error: unknown) => error)) as { failures: string[] }).failures.sort(),
    ).toEqual(failures.sort());

    const [first, second] = tasks;
    if (!first || !second) throw new Error('missing tasks');
    const before = await photo(jobId, first.id, 'before');
    expect(before.url).toMatch(/^\/object-reads\//);
    expect((await photo(jobId, first.id, 'before')).documentId).toBe(before.documentId);
    await photo(jobId, first.id, 'after');
    await expect(completeJob(t.db, seeded.first, signedOff(jobId), photos, notices())).rejects.toMatchObject({
      code: 'not_ready',
      failures: [`photo_before:${second.id}`, `photo_after:${second.id}`],
    });
    await photo(jobId, second.id, 'before');
    await photo(jobId, second.id, 'after');

    const done = await completeJob(
      t.db,
      seeded.first,
      {
        jobId,
        byPartyId: handyman(),
        verdict: null,
        reason: null,
        signature: await signature(jobId),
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

  it('answers a retry of a confirmed file with the stored document, so completion can be pressed again', async () => {
    const durable = memoryObjectStore({ durability: 'stored' });
    const { jobId } = await quotedJob();
    await book(jobId, '2027-01-25', 'am', 90);
    await arrive(jobId);
    const signed = await upload(jobId, 'signature', null, durable);
    expect(signed).toMatchObject({ durability: 'stored' });
    const finish = (signatureDocumentId: string) =>
      completeJob(
        t.db,
        seeded.first,
        { ...signedOff(jobId), verdict: null, signature: { documentId: signatureDocumentId } },
        durable,
        notices(),
      );
    await expect(finish(signed.documentId)).rejects.toMatchObject({ code: 'not_ready' });

    const [task] = await jobTasks(jobId);
    if (!task) throw new Error('missing task');
    const before = await upload(jobId, 'before', task.id, durable);
    const lostResponseRetry = await upload(jobId, 'before', task.id, durable);
    expect(lostResponseRetry).toEqual({
      documentId: before.documentId,
      durability: 'stored',
      url: expect.stringMatching(/^\/object-reads\//),
    });
    for (const each of await jobTasks(jobId)) {
      await upload(jobId, 'before', each.id, durable);
      await upload(jobId, 'after', each.id, durable);
    }

    const again = await upload(jobId, 'signature', null, durable);
    expect(again).toMatchObject({ documentId: signed.documentId, durability: 'stored' });
    expect(await finish(again.documentId)).toMatchObject({ step: 'complete' });
    expect(
      await t.admin(`select count(*)::int as n from documents where job_id = $1 and kind = 'signature'`, [
        jobId,
      ]),
    ).toEqual([{ n: 1 }]);
  });

  it('refuses an upload larger than its kind allows before reading it back', async () => {
    const { jobId } = await quotedJob();
    await book(jobId, '2026-12-07', 'am', 90);
    const [task] = await jobTasks(jobId);
    if (!task) throw new Error('missing task');
    const prepared = await prepareJobFile(
      t.db,
      seeded.first,
      {
        jobId,
        byPartyId: handyman(),
        kind: 'before',
        taskId: task.id,
        contentType: 'image/png',
        byteLength: PNG.byteLength,
        sha256: PNG_SHA256,
      },
      photos,
    );
    const key = documentStorageKey({
      businessId: seeded.first.businessId,
      jobId,
      kind: 'before',
      taskId: task.id,
      sha256: PNG_SHA256,
    });
    await photos.put(key, new Uint8Array(8 * 1024 * 1024 + 1), 'image/png');
    let reads = 0;
    const counted = {
      ...photos,
      get: async (storageKey: string) => {
        reads += 1;
        return photos.get(storageKey);
      },
    };
    await expect(
      confirmJobFile(
        t.db,
        seeded.first,
        { jobId, byPartyId: handyman(), documentId: prepared.documentId },
        counted,
      ),
    ).rejects.toMatchObject({ code: 'too_large' });
    expect(reads).toBe(0);
  });

  it('refuses the wrong handyman, a job with no date, a step out of order, and extra work on a draft', async () => {
    const bare = await newJob();
    await expect(progress(bare, 'on_my_way')).rejects.toMatchObject({ code: 'not_booked' });

    const { jobId, versionId } = await quotedJob(seeded.first, { heldForBen: true });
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

  // The accepted plan for extra work: it never moves the visit already agreed, and the customer is
  // shown any later day before accepting.
  it('keeps the booked visit and gives only the extra work a later day when the visit cannot hold it', async () => {
    const { jobId, versionId } = await quotedJob();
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
    const offer = await offerOf(proposed.extraWorkId);
    expect(offer.added).toBeGreaterThan(0);
    const asked = offerText(
      title,
      offer,
      false,
      'It does not fit the visit already booked, so only the extra work would be done on Monday 2 November 2026, between 9am and 1pm. ',
    );
    expect(asks(asked)).toEqual([
      expect.objectContaining({ to: seeded.first.customerPhone, channel: 'whatsapp' }),
    ]);

    const accept = (shownLater: { day: string; slot: 'am' } | null) =>
      acceptExtraWork(t.db, seeded.first, { jobId, byPartyId: customer(), shownLater }, notices());
    // Someone who was shown no later day has not agreed to one.
    await expect(accept(null)).rejects.toMatchObject({ code: 'visit_changed' });
    expect(await extraStatus(proposed.extraWorkId)).toBe('proposed');

    const accepted = await accept({ day: '2026-11-02', slot: 'am' });
    expect(accepted).toMatchObject({
      status: 'accepted',
      extraWorkId: proposed.extraWorkId,
      day: '2026-10-26',
      laterDay: '2026-11-02',
    });
    expect(await t.admin(`select id from tasks where job_id = $1 and title = $2`, [jobId, title])).toEqual([
      { id: accepted.taskId },
    ]);
    expect(
      await t.admin(`select first_day::text, slot, minutes from bookings where id = $1`, [bookingId]),
    ).toEqual([{ first_day: '2026-10-26', slot: 'am', minutes: 200 }]);
    expect(
      await t.admin(
        `select visit_days::text[] as days, visit_slot, visit_minutes from extra_work where id = $1`,
        [proposed.extraWorkId],
      ),
    ).toEqual([{ days: ['2026-11-02'], visit_slot: 'am', visit_minutes: offer.minutes }]);
    const told = `${handymanName()} will do the extra work (${title}) on a later visit, Monday 2 November 2026, between 9am and 1pm. The visit already booked stays as it is.`;
    expect(texts(told)).toHaveLength(1);
    const standing = await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, jobId));
    expect(standing?.current).toMatchObject({ status: 'approved' });
    expect(standing?.current?.id).not.toBe(versionId);

    await accept({ day: '2026-11-02', slot: 'am' });
    expect(texts(told)).toHaveLength(1);
    expect(await jobTasks(jobId)).toHaveLength(3);
    // The approved plan: one agreed change is one message to him, here the later visit's.
    expect(
      await t.admin(
        `select payload->>'kind' as kind from queue.jobs where type = 'handyman.notify'
         and payload->>'jobId' = $1 and payload->>'kind' in ('work_changed', 'extra_visit_booked')`,
        [jobId],
      ),
    ).toEqual([{ kind: 'extra_visit_booked' }]);
    // The later visit is in his diary: nobody else can be given that morning.
    await expect(book(await newJob(), '2026-11-02', 'am', 240)).rejects.toBeInstanceOf(SlotUnavailableError);

    // The evening before it, she is reminded of it.
    expect(
      await sendBookingReminder(
        t.db,
        seeded.first,
        { bookingId, day: '2026-11-02' },
        { providers, now: () => new Date('2026-11-01T18:00:00Z') },
      ),
    ).toBe('sent');
    expect(
      texts(
        // A dated message names him by his first name.
        'Test will be back tomorrow, Monday 2 November 2026, between 9am and 1pm, to do the extra work you accepted.',
      ),
    ).toHaveLength(1);
  });

  // The accepted plan keeps only extra work that fits with today's visit. The materials trip rule
  // stops a job at its half day, which must not make more work count as no time at all.
  it('holds extra work to the day even where the trip rule adds no time to the job', async () => {
    const { jobId } = await quotedJob();
    // 150 minutes on site, the trip and an hour given beyond the quote. A short job has the afternoon.
    const bookingId = await book(jobId, '2027-10-04', 'am', 240);
    await book(await newJob(), '2027-10-04', 'pm', 15);
    await arrive(jobId);
    const proposed = await extra(jobId, {
      title: 'Board over the hole',
      category: 'general_fixing',
      minutes: 20,
    });
    await acceptExtraWork(t.db, seeded.first, { jobId, byPartyId: customer() }, notices());
    expect(
      await t.admin(`select visit_minutes from extra_work where id = $1`, [proposed.extraWorkId]),
    ).toEqual([{ visit_minutes: 20 }]);
    expect(await t.admin(`select minutes from bookings where id = $1`, [bookingId])).toEqual([
      { minutes: 240 },
    ]);
  });

  it('refuses a later visit that was taken before the customer answered, and shows the next one', async () => {
    const { jobId } = await quotedJob();
    await book(jobId, '2027-02-01', 'am', 200);
    await book(await newJob(), '2027-02-01', 'pm', 240);
    await arrive(jobId);
    const proposed = await extra(jobId, {
      title: 'Hang the back door',
      category: 'general_fixing',
      minutes: 90,
    });
    const shown = () =>
      withBusiness(t.db, seeded.first, (scope) => pendingExtraWork(scope, jobId, new Date()));
    expect((await shown())?.later).toEqual({ day: '2027-02-08', slot: 'am' });
    const acceptShown = () =>
      acceptExtraWork(
        t.db,
        seeded.first,
        { jobId, byPartyId: customer(), shownLater: { day: '2027-02-08', slot: 'am' } },
        notices(),
      );

    // The morning goes: the same day's afternoon is not what they were shown.
    await book(await newJob(), '2027-02-08', 'am', 240);
    await expect(acceptShown()).rejects.toMatchObject({ code: 'visit_changed' });
    expect(await extraStatus(proposed.extraWorkId)).toBe('proposed');
    expect((await shown())?.later).toEqual({ day: '2027-02-08', slot: 'pm' });

    await book(await newJob(), '2027-02-08', 'pm', 240);
    await expect(acceptShown()).rejects.toMatchObject({ code: 'visit_changed' });
    expect(await extraStatus(proposed.extraWorkId)).toBe('proposed');
    expect((await shown())?.later).toEqual({ day: '2027-02-15', slot: 'am' });
  });

  // The accepted plan: extra work that fits stays with today's visit, after midday too.
  it('keeps extra work found after midday with today’s visit while the afternoon is free', async () => {
    await confirmMonday('2027-07-05');
    const { jobId } = await quotedJob();
    const bookingId = await book(jobId, '2027-07-05', 'am', 60);
    await arrive(jobId);
    await extra(jobId, { title: 'Hang the side gate', category: 'general_fixing', minutes: 90 });
    const laterAt = async (now: string) =>
      (await withBusiness(t.db, seeded.first, (scope) => pendingExtraWork(scope, jobId, new Date(now))))
        ?.later;
    // In the UK: 9.05am, 12.30pm, then 5pm, with an hour left of his day.
    expect(await laterAt('2027-07-05T08:05:00Z')).toBeNull();
    expect(await laterAt('2027-07-05T11:30:00Z')).toBeNull();
    expect(await laterAt('2027-07-05T16:00:00Z')).toEqual({ day: '2027-07-12', slot: 'am' });

    await acceptExtraWork(
      t.db,
      seeded.first,
      { jobId, byPartyId: customer(), shownLater: null },
      { ...notices(), now: () => new Date('2027-07-05T11:30:00Z') },
    );
    expect(await t.admin(`select first_day::text, slot from bookings where id = $1`, [bookingId])).toEqual([
      { first_day: '2027-07-05', slot: 'full_day' },
    ]);
  });

  it('offers a later day after midday when somebody else has the afternoon', async () => {
    await confirmMonday('2027-07-19');
    const { jobId } = await quotedJob();
    await book(jobId, '2027-07-19', 'am', 60);
    await book(await newJob(), '2027-07-19', 'pm', 60);
    await arrive(jobId);
    await extra(jobId, { title: 'Hang the side gate', category: 'general_fixing', minutes: 90 });
    const laterAt = async (now: string) =>
      (await withBusiness(t.db, seeded.first, (scope) => pendingExtraWork(scope, jobId, new Date(now))))
        ?.later;
    expect(await laterAt('2027-07-19T08:05:00Z')).toBeNull();
    expect(await laterAt('2027-07-19T11:30:00Z')).toEqual({ day: '2027-07-26', slot: 'am' });
  });

  // The page's answer and the accept must be one answer, where his hours have changed since booking.
  it('accepts what it showed when the afternoon’s opening moved after the visit was booked', async () => {
    await confirmMonday('2027-08-02');
    const { jobId } = await quotedJob();
    const bookingId = await book(jobId, '2027-08-02', 'pm', 120);
    // Booked to start at 2pm; the day's new hours would open his afternoon at 1pm.
    await withBusiness(t.db, seeded.first, (scope) =>
      setTypedDay(
        scope,
        {
          partyId: handyman(),
          day: '2027-08-02',
          isAvailable: true,
          startTime: '09:00',
          endTime: '17:00',
          by: TEST,
        },
        NOW,
      ),
    );
    await arrive(jobId);
    await extra(jobId, { title: 'Hang the side gate', category: 'general_fixing', minutes: 90 });
    const now = new Date('2027-08-02T12:05:00Z');
    const shown = (await withBusiness(t.db, seeded.first, (scope) => pendingExtraWork(scope, jobId, now)))!
      .later;
    expect(shown).toEqual({ day: '2027-08-09', slot: 'pm' });
    await acceptExtraWork(
      t.db,
      seeded.first,
      { jobId, byPartyId: customer(), shownLater: shown },
      { ...notices(), now: () => now },
    );
    expect(await t.admin(`select minutes from bookings where id = $1`, [bookingId])).toEqual([
      { minutes: 120 },
    ]);
  });

  it('grows the booking by the time of lines he re-timed as well as the new one', async () => {
    const { jobId } = await quotedJob();
    const bookingId = await book(jobId, '2026-11-23', 'am', 90);
    await arrive(jobId);
    const proposed = await extra(jobId, {
      title: 'Seal round the sink',
      category: 'general_fixing',
      minutes: 30,
      changes: [{ lineKey: 'line_1', minutes: 75 }],
    });
    expect(proposed.status).toBe('proposed');
    const offer = await offerOf(proposed.extraWorkId);
    expect(offer.minutes).toBeGreaterThan(30);
    await acceptExtraWork(t.db, seeded.first, { jobId, byPartyId: customer() }, notices());
    expect(await t.admin(`select minutes from bookings where id = $1`, [bookingId])).toEqual([
      { minutes: 90 + offer.minutes },
    ]);
  });

  it('offers extra work at any time he sets, with nothing for Ben', async () => {
    const { jobId } = await quotedJob();
    await book(jobId, '2027-01-11', 'am', 90);
    await arrive(jobId);
    // An hour's line cut to a minute is far from its estimate, and still his to offer.
    const proposed = await extra(jobId, {
      title: 'Far from the estimate',
      category: 'general_fixing',
      minutes: 15,
      changes: [{ lineKey: 'line_1', minutes: 1 }],
    });
    expect(proposed.status).toBe('proposed');
    const offer = await offerOf(proposed.extraWorkId);
    expect(asks(offerText('Far from the estimate', offer, true))).toHaveLength(1);
    expect(await t.admin(`select reason from exceptions where job_id = $1`, [jobId])).toEqual([]);
  });

  it('holds extra work he sends to Ben and does not text the customer', async () => {
    const { jobId, versionId } = await quotedJob();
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
          title: 'A line he sends to Ben',
          category: 'general_fixing',
          minutes: 15,
          changes: [{ lineKey: 'line_1', minutes: 1 }],
          sendToBen: true,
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

    await expect(
      decideHeldExtraWork(
        t.db,
        seeded.first,
        { jobId, byPartyId: handyman(), decision: 'approve' },
        notices(),
      ),
    ).rejects.toBeInstanceOf(PermissionDeniedError);
    const approved = await decideHeldExtraWork(
      t.db,
      seeded.first,
      { jobId, byPartyId: seeded.first.parties.operator, decision: 'approve' },
      notices(),
    );
    expect(approved).toMatchObject({ extraWorkId: proposed.extraWorkId, status: 'proposed' });
    // Held, it was on Ben's queue; approved, it leaves it.
    expect(
      await t.admin(`select resolution from exceptions where job_id = $1 and reason = $2`, [
        jobId,
        'sent_to_operator',
      ]),
    ).toEqual([{ resolution: 'approved' }]);
    const stillStanding = await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, jobId));
    expect(stillStanding?.current).toMatchObject({ id: versionId, status: 'approved' });
    const offer = await offerOf(proposed.extraWorkId);
    expect(asks(offerText('A line he sends to Ben', offer, true))).toHaveLength(1);

    const accepted = await acceptExtraWork(t.db, seeded.first, { jobId, byPartyId: customer() }, notices());
    expect(accepted).toMatchObject({ status: 'accepted', extraWorkId: proposed.extraWorkId });
    const after = await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, jobId));
    expect(after?.current?.totalPence).toBe(offer.offered);
    expect(
      await t.admin(`select id from tasks where job_id = $1 and title = $2`, [
        jobId,
        'A line he sends to Ben',
      ]),
    ).toEqual([{ id: accepted.taskId }]);
  });

  it('closes held extra work the operator declines, and he can propose again', async () => {
    const { jobId } = await quotedJob();
    await book(jobId, '2026-11-30', 'am', 90);
    await arrive(jobId);
    const held = await extra(jobId, {
      title: 'Sent to Ben',
      category: 'general_fixing',
      minutes: 15,
      changes: [{ lineKey: 'line_1', minutes: 1 }],
      sendToBen: true,
    });
    expect(held.status).toBe('held');
    const declined = await decideHeldExtraWork(
      t.db,
      seeded.first,
      { jobId, byPartyId: seeded.first.parties.operator, decision: 'decline' },
      notices(),
    );
    expect(declined).toMatchObject({ extraWorkId: held.extraWorkId, status: 'declined' });
    expect(await extraStatus(held.extraWorkId)).toBe('declined');
    const again = await extra(jobId, { title: 'Ease the door', category: 'general_fixing', minutes: 20 });
    expect(again).toMatchObject({ status: 'proposed' });
    expect(again.extraWorkId).not.toBe(held.extraWorkId);
  });

  it('withdraws an offer that a later version replaced, so it is not left to accept', async () => {
    const { jobId, versionId } = await quotedJob();
    await book(jobId, '2026-12-14', 'am', 90);
    await arrive(jobId);
    const proposed = await extra(jobId, { title: 'Fill the crack', category: 'general_fixing', minutes: 20 });
    expect(proposed.status).toBe('proposed');
    await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: seeded.first.parties.operator,
      edit: { lines: [{ lineKey: 'line_2', minutes: 105 }] },
    });
    expect(await extraStatus(proposed.extraWorkId)).toBe('withdrawn');
    await expect(
      acceptExtraWork(t.db, seeded.first, { jobId, byPartyId: customer() }, notices()),
    ).rejects.toMatchObject({ code: 'not_found' });
    const again = await extra(jobId, { title: 'Fill the crack', category: 'general_fixing', minutes: 20 });
    expect(again).toMatchObject({ status: 'proposed' });
    expect(again.extraWorkId).not.toBe(proposed.extraWorkId);
  });

  it('requires the photo bytes as well as document rows before completion', async () => {
    const { jobId } = await quotedJob();
    await book(jobId, '2026-12-21', 'am', 90);
    await arrive(jobId);
    await photographAll(jobId);
    await expect(
      completeJob(t.db, seeded.first, signedOff(jobId), memoryObjectStore(), notices()),
    ).rejects.toMatchObject({ code: 'not_ready' });
    await completeJob(t.db, seeded.first, signedOff(jobId), photos, notices());
  });

  it('withdraws unanswered extra work on completion even when proposal timestamps tie, and the booking does not move', async () => {
    const { jobId, versionId } = await quotedJob();
    const bookingId = await book(jobId, '2026-12-21', 'am', 90);
    await arrive(jobId);
    const first = await proposeExtraWork(
      t.db,
      seeded.first,
      {
        jobId,
        byPartyId: handyman(),
        line: { title: 'Oil the hinges', category: 'general_fixing', minutes: 10 },
      },
      notices(),
    );
    const accepted = await acceptExtraWork(t.db, seeded.first, { jobId, byPartyId: customer() }, notices());
    expect(accepted).toMatchObject({ extraWorkId: first.extraWorkId, status: 'accepted' });
    const booked = await t.admin(`select first_day::text, slot, minutes from bookings where id = $1`, [
      bookingId,
    ]);
    const standingBefore = await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, jobId));
    const proposed = await proposeExtraWork(
      t.db,
      seeded.first,
      {
        jobId,
        byPartyId: handyman(),
        line: { title: 'Rehang the gate', category: 'general_fixing', minutes: 60 },
      },
      notices(),
    );
    expect(proposed.status).toBe('proposed');
    await photographAll(jobId);
    await completeJob(t.db, seeded.first, signedOff(jobId), photos, notices());
    expect(await extraStatus(proposed.extraWorkId)).toBe('withdrawn');
    // The fixed clock makes both proposals share a timestamp: quote version order must win.
    expect(
      await t.admin(`select count(distinct created_at)::int as times from extra_work where job_id = $1`, [
        jobId,
      ]),
    ).toEqual([{ times: 1 }]);
    await expect(
      acceptExtraWork(
        t.db,
        seeded.first,
        { jobId, byPartyId: customer(), extraWorkId: first.extraWorkId },
        notices(),
      ),
    ).rejects.toMatchObject({ code: 'out_of_order' });
    await expect(
      acceptExtraWork(t.db, seeded.first, { jobId, byPartyId: customer() }, notices()),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      declineExtraWork(t.db, seeded.first, { jobId, byPartyId: customer() }, notices()),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect(
      await t.admin(`select first_day::text, slot, minutes from bookings where id = $1`, [bookingId]),
    ).toEqual(booked);
    const standing = await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, jobId));
    expect(standing?.current?.id).toBe(standingBefore?.current?.id);
    expect(standing?.current?.id).not.toBe(versionId);
  });

  it('clears Ben’s card for held extra work the job was finished without', async () => {
    const { jobId } = await quotedJob();
    await book(jobId, '2027-01-04', 'am', 90);
    await arrive(jobId);
    const held = await extra(jobId, {
      title: 'Sent to Ben',
      category: 'general_fixing',
      minutes: 15,
      changes: [{ lineKey: 'line_1', minutes: 1 }],
      sendToBen: true,
    });
    expect(held.status).toBe('held');
    const [row] = await t.admin<{ quote_version_id: string }>(
      `select quote_version_id from extra_work where id = $1`,
      [held.extraWorkId],
    );
    const card = () =>
      t.admin<{ resolution: string | null }>(`select resolution from exceptions where public_key = $1`, [
        `outside_guardrails:${row!.quote_version_id}`,
      ]);
    expect(await card()).toEqual([{ resolution: null }]);
    await photographAll(jobId);
    await completeJob(t.db, seeded.first, signedOff(jobId), photos, notices());
    expect(await extraStatus(held.extraWorkId)).toBe('withdrawn');
    expect(await card()).toEqual([{ resolution: 'cleared' }]);
  });

  it('counts extra work accepted before completion: its task needs its own photos', async () => {
    const { jobId } = await quotedJob();
    await book(jobId, '2027-01-11', 'am', 90);
    await arrive(jobId);
    await photographAll(jobId);
    await extra(jobId, { title: 'Seal the window', category: 'general_fixing', minutes: 20 });
    const accepted = await acceptExtraWork(t.db, seeded.first, { jobId, byPartyId: customer() }, notices());
    await expect(completeJob(t.db, seeded.first, signedOff(jobId), photos, notices())).rejects.toMatchObject({
      code: 'not_ready',
      failures: [`photo_before:${accepted.taskId}`, `photo_after:${accepted.taskId}`],
    });
    await photographAll(jobId);
    await completeJob(t.db, seeded.first, signedOff(jobId), photos, notices());
    expect(await t.admin(`select stage from jobs where id = $1`, [jobId])).toEqual([{ stage: 'verifying' }]);
  });

  it('lets the customer decline extra work and leaves the booking where it is', async () => {
    const { jobId } = await quotedJob();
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

it('requires a full service address before the handyman sets off', async () => {
  const { jobId } = await quotedJob();
  await book(jobId, '2027-01-18', 'am', 90);
  await withBusiness(t.db, seeded.first, async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({ propertyId: null })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.enquiry_projected',
      actor: TEST,
      subjectId: jobId,
      payload: { scopeVersion: 1 },
      idempotencyKey: `test:remove-address:${jobId}`,
      jobId,
    });
  });
  await expect(progress(jobId, 'on_my_way')).rejects.toMatchObject({
    code: 'not_ready',
    failures: ['A full service address is needed before the visit.'],
  });
  const [job] = await t.admin<{ progress_step: string | null }>(
    `select progress_step from jobs where business_id=$1 and id=$2`,
    [seeded.first.businessId, jobId],
  );
  expect(job!.progress_step).toBeNull();
});

// The accepted plan for a late job: one tap tells each of today's later customers once.
// The captain, on the Feed: "handy ai or Ben will be the only entity pricing". The accepted plan for
// extra work: Handy prices it, the handyman sees the time and pay and sends it, and Ben prices it when
// Handy cannot settle it. The captain, on that work: "Extra work should have be video input and text
// and images as optional. Video with spoken description for price generation maybe after clarifying
// questions", "also for records sake and customer to be transparent", and "We need to ascertain not
// only if addional work is found but agreed work is to change or remove."
describe('extra work found on site', () => {
  const FIND = 'Two more curtain rails are loose, in the back bedroom and the landing';
  const RAILS = {
    lineKey: 'drafted',
    description: 'Refix two curtain rails',
    category: 'general_fixing' as const,
    minutes: 120,
    materials: [],
    assumptions: [],
    confidence: 0.9,
  };

  /** A booked job the handyman is on, on a Monday of its own. */
  async function onSiteJob(day: string) {
    await confirmMonday(day);
    const { jobId, versionId } = await quotedJob();
    const bookingId = await book(jobId, day, 'am', 90);
    await arrive(jobId);
    return { jobId, versionId, bookingId };
  }

  const video = async (jobId: string) => (await upload(jobId, 'extra_work_video', null)).documentId;
  const find = async (jobId: string, photoIds: string[] = []) => {
    const videoId = await video(jobId);
    vi.setSystemTime(Date.now() + 1);
    return reportFoundWork(
      t.db,
      seeded.first,
      { jobId, byPartyId: handyman(), videoId, description: FIND, photoIds },
      NOW,
    );
  };
  const handyPrices = (extraWorkId: string, round = 0, over: Partial<typeof RAILS> = {}) =>
    recordFoundPrice(t.db, seeded.first, { extraWorkId, round, lines: [{ ...RAILS, ...over }] }, NOW);
  const chase = (extraWorkId: string, round = 0) =>
    chaseFoundWork(t.db, seeded.first, { extraWorkId, round }, NOW);
  const send = (jobId: string, extraWorkId: string) =>
    sendFoundWork(t.db, seeded.first, { jobId, byPartyId: handyman(), extraWorkId }, notices());
  const notRight = (jobId: string, extraWorkId: string, description?: string) =>
    correctFoundWork(
      t.db,
      seeded.first,
      { jobId, byPartyId: handyman(), extraWorkId, ...(description ? { description } : {}) },
      NOW,
    );
  const bensPrice = (extraWorkId: string, minutes: number, byPartyId = seeded.first.parties.operator) =>
    priceFoundWork(
      t.db,
      seeded.first,
      {
        extraWorkId,
        byPartyId,
        lines: [{ title: 'Refix two curtain rails', category: 'general_fixing', minutes, parts: [] }],
      },
      notices(),
    );
  const reading = (jobId: string) =>
    withBusiness(t.db, seeded.first, (scope) => extraWorkForHandyman(scope, jobId, handyman()));
  const card = async (extraWorkId: string) =>
    (
      await t.admin<{ reason: string; resolution: string | null }>(
        `select reason, resolution from exceptions where public_key = $1`,
        [`found_work:${extraWorkId}`],
      )
    )[0] ?? null;
  const queued = (type: string, extraWorkId: string) =>
    t.admin<{ wait: number }>(
      `select extract(epoch from run_at - $3::timestamptz)::int as wait from queue.jobs
        where type = $1 and payload->>'extraWorkId' = $2 order by run_at`,
      [type, extraWorkId, NOW.toISOString()],
    );
  const toCustomer = () =>
    providers.messaging.sent.filter((message) => message.to === seeded.first.customerPhone).length;
  const bookedMinutes = async (bookingId: string) =>
    (await t.admin<{ minutes: number }>(`select minutes from bookings where id = $1`, [bookingId]))[0]!
      .minutes;

  it('saves his video, words and photos, asks Handy once, and gives Ben two minutes', async () => {
    const { jobId } = await onSiteJob('2028-03-06');
    const photoId = (await upload(jobId, 'extra_work_photo', null)).documentId;
    const first = await find(jobId, [photoId]);
    expect(first.status).toBe('pricing');
    expect(await find(jobId)).toEqual(first);
    expect(await t.admin(`select count(*)::int as n from extra_work where job_id = $1`, [jobId])).toEqual([
      { n: 1 },
    ]);
    expect(await queued('extra.price', first.extraWorkId)).toEqual([{ wait: 0 }]);
    expect(await queued('extra.chase', first.extraWorkId)).toEqual([{ wait: 120 }]);
    const toPrice = await withBusiness(t.db, seeded.first, (scope) =>
      foundWorkToPrice(scope, { extraWorkId: first.extraWorkId, round: 0 }),
    );
    expect(toPrice).toMatchObject({
      description: FIND,
      video: { storageKey: expect.any(String) as string },
      photos: [{ documentId: photoId }],
      mayAsk: true,
    });
    expect(await reading(jobId)).toMatchObject({
      status: 'pricing',
      withBen: false,
      hasVideo: true,
      photoCount: 1,
    });
  });

  it('refuses a find with no video of its own', async () => {
    const { jobId } = await onSiteJob('2028-03-13');
    const photoId = (await upload(jobId, 'extra_work_photo', null)).documentId;
    await expect(
      reportFoundWork(t.db, seeded.first, { jobId, byPartyId: handyman(), videoId: photoId }, NOW),
    ).rejects.toMatchObject({ code: 'invalid' });
    expect(await t.admin(`select id from extra_work where job_id = $1`, [jobId])).toEqual([]);
  });

  // HAO-2059 part voice-only: a voice note of up to 3 minutes stands in for the video.
  it('takes a voice note in place of a video, with its seconds, and reads it to the pricer as audio', async () => {
    const { jobId } = await onSiteJob('2028-09-04');
    const voiceId = (await upload(jobId, 'extra_work_voice', null)).documentId;
    const first = await reportFoundWork(
      t.db,
      seeded.first,
      { jobId, byPartyId: handyman(), voiceId, voiceSeconds: 95, description: FIND },
      NOW,
    );
    expect(first.status).toBe('pricing');
    const toPrice = await withBusiness(t.db, seeded.first, (scope) =>
      foundWorkToPrice(scope, { extraWorkId: first.extraWorkId, round: 0 }),
    );
    expect(toPrice).toMatchObject({ video: null, voice: { documentId: voiceId, seconds: 95 } });
    expect(await reading(jobId)).toMatchObject({ hasVideo: false, hasVoice: true });
  });

  it('refuses a find with a voice note but no length, with both a video and a voice note, or with a video filed as its voice note', async () => {
    const { jobId } = await onSiteJob('2028-09-11');
    const voiceId = (await upload(jobId, 'extra_work_voice', null)).documentId;
    const videoId = await video(jobId);
    const report = (found: { videoId?: string; voiceId?: string; voiceSeconds?: number }) =>
      reportFoundWork(t.db, seeded.first, { jobId, byPartyId: handyman(), ...found }, NOW);
    await expect(report({ voiceId })).rejects.toMatchObject({ code: 'invalid' });
    await expect(report({ voiceId, voiceSeconds: 30, videoId })).rejects.toMatchObject({ code: 'invalid' });
    await expect(report({ voiceId: videoId, voiceSeconds: 30 })).rejects.toMatchObject({ code: 'invalid' });
    expect(await t.admin(`select id from extra_work where job_id = $1`, [jobId])).toEqual([]);
  });

  it('refuses a voice note that is not audio, and one too large for three minutes of speech', async () => {
    const { jobId } = await onSiteJob('2028-09-18');
    const asked = (contentType: string, byteLength: number) =>
      prepareJobFile(
        t.db,
        seeded.first,
        {
          jobId,
          byPartyId: handyman(),
          kind: 'extra_work_voice',
          taskId: null,
          contentType,
          byteLength,
          sha256: PNG_SHA256,
        },
        photos,
      );
    await expect(asked('image/png', PNG.byteLength)).rejects.toMatchObject({ code: 'invalid' });
    await expect(asked('audio/mp4', 31 * 1024 * 1024)).rejects.toMatchObject({ code: 'too_large' });
  });

  it('refuses a photo that is not one of this find’s', async () => {
    const { jobId } = await onSiteJob('2028-01-10');
    const task = (await jobTasks(jobId))[0]!;
    const before = (await photo(jobId, task.id, 'before')).documentId;
    await expect(find(jobId, [before])).rejects.toMatchObject({ code: 'invalid' });
    expect(await t.admin(`select id from extra_work where job_id = $1`, [jobId])).toEqual([]);
  });

  // HAO-2059 part offline-drafts, acceptances 1 and 2: a draft kept on his phone carries its one effect key
  // and the approved scope version it was made against.
  const standingVersion = async (jobId: string) =>
    (
      await t.admin(
        `select v.version_no from quote_versions v join quotes q on q.id = v.quote_id
          where q.job_id = $1 and v.status = 'approved' order by v.version_no desc limit 1`,
        [jobId],
      )
    )[0]!.version_no as number;

  it('makes one find of a draft sent twice, even after the customer has answered it, and refuses one made against an older scope', async () => {
    const { jobId } = await onSiteJob('2028-11-06');
    const stamped = await standingVersion(jobId);
    const effectKey = randomUUID();
    const draft = async (over: { effectKey?: string; scopeVersion?: number }) =>
      reportFoundWork(
        t.db,
        seeded.first,
        { jobId, byPartyId: handyman(), videoId: await video(jobId), description: FIND, ...over },
        NOW,
      );
    const first = await draft({ effectKey, scopeVersion: stamped });
    expect(first).toEqual({ extraWorkId: effectKey, status: 'pricing' });
    expect(await draft({ effectKey, scopeVersion: stamped })).toEqual(first);
    // Another draft cannot be swallowed by the find ahead of it: its recording is nowhere else.
    await expect(draft({ effectKey: randomUUID(), scopeVersion: stamped })).rejects.toMatchObject({
      code: 'extra_open',
    });

    await handyPrices(effectKey);
    await send(jobId, effectKey);
    await acceptExtraWork(t.db, seeded.first, { jobId, byPartyId: customer() }, notices());
    expect(await standingVersion(jobId)).toBe(stamped + 1);
    // The reply to the first send was lost in a tunnel: the same draft goes again, and nothing is added.
    expect(await draft({ effectKey, scopeVersion: stamped })).toMatchObject({ extraWorkId: effectKey });
    expect(await t.admin(`select count(*)::int as n from extra_work where job_id = $1`, [jobId])).toEqual([
      { n: 1 },
    ]);

    // A draft made against the scope before the extra is refused and adds nothing.
    const older = randomUUID();
    await expect(draft({ effectKey: older, scopeVersion: stamped })).rejects.toMatchObject({
      code: 'scope_changed',
    });
    expect(await t.admin(`select id from extra_work where id = $1`, [older])).toEqual([]);
    // Shown again against the latest scope, the same draft goes.
    expect(await draft({ effectKey: older, scopeVersion: stamped + 1 })).toEqual({
      extraWorkId: older,
      status: 'pricing',
    });
  });

  it('refuses a key that is already another job’s find', async () => {
    const { jobId } = await onSiteJob('2028-11-13');
    const effectKey = randomUUID();
    const { jobId: other } = await onSiteJob('2028-11-20');
    await reportFoundWork(
      t.db,
      seeded.first,
      { jobId, byPartyId: handyman(), videoId: await video(jobId), description: FIND, effectKey },
      NOW,
    );
    await expect(
      reportFoundWork(
        t.db,
        seeded.first,
        { jobId: other, byPartyId: handyman(), videoId: await video(other), description: FIND, effectKey },
        NOW,
      ),
    ).rejects.toMatchObject({ code: 'invalid' });
  });

  it('shows him Handy’s time and pay, and asks the customer only when he sends it', async () => {
    const { jobId, bookingId } = await onSiteJob('2028-01-17');
    const { extraWorkId } = await find(jobId);
    const before = toCustomer();
    expect(await handyPrices(extraWorkId)).toBe('checking');
    expect(toCustomer()).toBe(before);
    expect(await card(extraWorkId)).toBeNull();
    // Two hours of general fixing is £120 on the price card, less £9 on this three-line job: £111.
    // His 45% labour share of that is £49.95, paid in whole pounds.
    const shown = await reading(jobId);
    expect(shown).toMatchObject({
      status: 'checking',
      canCorrect: true,
      priced: {
        title: 'Refix two curtain rails',
        changes: [{ change: 'added', title: 'Refix two curtain rails', minutes: 120 }],
        minutesChange: 120,
        parts: [],
        payChangePence: 5000,
      },
    });
    expect(JSON.stringify(shown)).not.toContain('11100');
    // He is not asked to accept it before it is sent.
    await expect(
      acceptExtraWork(t.db, seeded.first, { jobId, byPartyId: customer() }, notices()),
    ).rejects.toMatchObject({ code: 'waiting_for_operator' });

    expect(await send(jobId, extraWorkId)).toEqual({ extraWorkId, status: 'proposed' });
    const offer = await offerOf(extraWorkId);
    expect(offer.added).toBe(11100);
    expect(asks(offerText('Refix two curtain rails', offer))).toHaveLength(1);
    expect(
      await t.admin(
        `select v.approved_by from extra_work e join quote_versions v on v.id = e.quote_version_id
          where e.id = $1`,
        [extraWorkId],
      ),
    ).toEqual([{ approved_by: 'agent:extra-work' }]);
    // A second tap asks nothing new.
    await send(jobId, extraWorkId);
    expect(asks(offerText('Refix two curtain rails', offer))).toHaveLength(1);
    // The first price sent stands.
    await expect(bensPrice(extraWorkId, 60)).rejects.toMatchObject({ code: 'out_of_order' });

    await acceptExtraWork(t.db, seeded.first, { jobId, byPartyId: customer() }, notices());
    expect(await bookedMinutes(bookingId)).toBe(90 + offer.minutes);
    expect(offer.minutes).toBe(120);
  });

  it('asks Ben when a check every quote gets holds the extra, measured on its own lines', async () => {
    const { jobId } = await onSiteJob('2028-01-24');
    const { extraWorkId } = await find(jobId);
    const before = toCustomer();
    // Nine hours of general fixing is past the £500 line on its own.
    expect(await handyPrices(extraWorkId, 0, { minutes: 540 })).toBe('held');
    expect(await card(extraWorkId)).toEqual({ reason: 'checks', resolution: null });
    expect(toCustomer()).toBe(before);
    const shown = await reading(jobId);
    expect(shown).toMatchObject({ status: 'held', withBen: true });
    expect(shown?.priced).toBeUndefined();
    await expect(send(jobId, extraWorkId)).rejects.toMatchObject({ code: 'waiting_for_operator' });
  });

  it('asks Ben after the wait, and still takes Handy’s price if it is sent first', async () => {
    const { jobId } = await onSiteJob('2028-01-31');
    const { extraWorkId } = await find(jobId);
    const cardId = await chase(extraWorkId);
    expect(cardId).toBeTruthy();
    expect(await card(extraWorkId)).toEqual({ reason: 'no_price', resolution: null });
    expect(
      await t.admin(
        `select count(*)::int as n from queue.jobs where type = 'extra.alert' and payload->>'exceptionId' = $1`,
        [cardId],
      ),
    ).toEqual([{ n: 1 }]);
    expect(await chase(extraWorkId)).toBeNull();
    expect(await reading(jobId)).toMatchObject({ status: 'pricing', withBen: true });

    expect(await handyPrices(extraWorkId)).toBe('checking');
    await send(jobId, extraWorkId);
    expect(await card(extraWorkId)).toEqual({ reason: 'no_price', resolution: 'cleared' });
    await expect(bensPrice(extraWorkId, 60)).rejects.toMatchObject({ code: 'out_of_order' });
  });

  it('prices it again after one correction, and hands the second to Ben', async () => {
    const { jobId } = await onSiteJob('2028-02-07');
    const { extraWorkId } = await find(jobId);
    await handyPrices(extraWorkId);
    expect(await notRight(jobId, extraWorkId, 'One curtain rail, on the landing')).toEqual({
      extraWorkId,
      status: 'pricing',
    });
    expect(await queued('extra.price', extraWorkId)).toHaveLength(2);
    // A price for the words he has since changed is dropped.
    expect(await handyPrices(extraWorkId, 0)).toBeNull();
    expect(await handyPrices(extraWorkId, 1, { minutes: 60 })).toBe('checking');
    expect(await reading(jobId)).toMatchObject({
      canCorrect: false,
      description: 'One curtain rail, on the landing',
      priced: { minutesChange: 60 },
    });
    expect(await notRight(jobId, extraWorkId)).toEqual({ extraWorkId, status: 'held' });
    expect(await card(extraWorkId)).toEqual({ reason: 'corrected', resolution: null });
  });

  it('sends Ben’s price straight to the customer, and only Ben may give one', async () => {
    const { jobId, bookingId } = await onSiteJob('2028-02-14');
    const { extraWorkId } = await find(jobId);
    await chase(extraWorkId);
    await expect(bensPrice(extraWorkId, 90, handyman())).rejects.toBeInstanceOf(PermissionDeniedError);
    const priced = await bensPrice(extraWorkId, 90);
    expect(await extraStatus(extraWorkId)).toBe('proposed');
    const offer = await offerOf(extraWorkId);
    expect(priced.pricePence).toBe(offer.added);
    expect(asks(offerText('Refix two curtain rails', offer))).toHaveLength(1);
    expect(await card(extraWorkId)).toEqual({ reason: 'no_price', resolution: 'approved' });
    // Handy's price arrives late and changes nothing.
    expect(await handyPrices(extraWorkId)).toBeNull();
    await acceptExtraWork(t.db, seeded.first, { jobId, byPartyId: customer() }, notices());
    expect(await bookedMinutes(bookingId)).toBe(180);
  });

  it('leaves the booking as it was when Ben turns it down', async () => {
    const { jobId, versionId, bookingId } = await onSiteJob('2028-02-21');
    const { extraWorkId } = await find(jobId);
    await handyPrices(extraWorkId, 0, { minutes: 540 });
    await declineFoundWork(t.db, seeded.first, { extraWorkId, byPartyId: seeded.first.parties.operator });
    expect(await extraStatus(extraWorkId)).toBe('declined');
    expect(await card(extraWorkId)).toEqual({ reason: 'checks', resolution: 'declined' });
    expect(await bookedMinutes(bookingId)).toBe(90);
    const standing = await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, jobId));
    expect(standing?.current?.id).toBe(versionId);
  });

  it('asks him what it cannot tell, once, and prices after his answers', async () => {
    const { jobId } = await onSiteJob('2028-03-20');
    const { extraWorkId } = await find(jobId);
    const asked = ['Are the rails metal or wood?', 'Is the plaster sound behind them?'];
    expect(
      await recordFoundPrice(
        t.db,
        seeded.first,
        { extraWorkId, round: 0, lines: [RAILS], questions: asked },
        NOW,
      ),
    ).toBe('asking');
    expect(await reading(jobId)).toMatchObject({ status: 'asking', questions: asked });
    await expect(send(jobId, extraWorkId)).rejects.toMatchObject({ code: 'out_of_order' });
    const reply = (answers: string[]) =>
      answerFoundQuestions(t.db, seeded.first, { jobId, byPartyId: handyman(), extraWorkId, answers }, NOW);
    await expect(reply(['Metal'])).rejects.toMatchObject({ code: 'invalid' });
    expect(await reply(['Metal', 'Yes'])).toEqual({ extraWorkId, status: 'pricing' });
    // The same answers sent twice ask for one price.
    await reply(['Metal', 'Yes']);
    expect(await queued('extra.price', extraWorkId)).toHaveLength(2);
    const toPrice = await withBusiness(t.db, seeded.first, (scope) =>
      foundWorkToPrice(scope, { extraWorkId, round: 2 }),
    );
    expect(toPrice).toMatchObject({
      mayAsk: false,
      replies: [
        { question: asked[0], answer: 'Metal' },
        { question: asked[1], answer: 'Yes' },
      ],
    });
    expect(
      await recordFoundPrice(
        t.db,
        seeded.first,
        { extraWorkId, round: 2, lines: [RAILS], questions: asked },
        NOW,
      ),
    ).toBe('checking');
  });

  it('changes and takes off agreed work, and keeps the customer’s record of it', async () => {
    const { jobId, versionId, bookingId } = await onSiteJob('2028-03-27');
    const standing = (await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, versionId)))!;
    const [first, second] = standing.lines;
    const { extraWorkId } = await find(jobId);
    // The first agreed line becomes a bigger job, and the second is not to be done.
    expect(
      await recordFoundPrice(
        t.db,
        seeded.first,
        {
          extraWorkId,
          round: 0,
          lines: [{ ...RAILS, minutes: 240, replaces: first!.lineKey }],
          removeLineKeys: [second!.lineKey],
        },
        NOW,
      ),
    ).toBe('checking');
    expect(await reading(jobId)).toMatchObject({
      priced: {
        changes: [
          { change: 'changed', title: 'Refix two curtain rails', was: first!.description, minutes: 240 },
          { change: 'removed', title: second!.description },
        ],
      },
    });
    await send(jobId, extraWorkId);
    const offer = await offerOf(extraWorkId);
    const pending = (await withBusiness(t.db, seeded.first, (scope) => pendingExtraWork(scope, jobId, NOW)))!;
    expect(pending.version.lines.map((line) => line.description)).toEqual(['Refix two curtain rails']);
    expect(pending.pricePence).toBe(offer.offered - standing.totalPence);
    expect(pending.changes.map((change) => change.pricePence)).toEqual([
      offer.offered - first!.linePence,
      -second!.linePence,
    ]);
    const said = (words: string) => providers.messaging.sent.filter((m) => m.body.startsWith(words)).length;
    expect(said(`${handymanName()} suggests a change to the agreed work: `)).toBe(1);

    await acceptExtraWork(t.db, seeded.first, { jobId, byPartyId: customer() }, notices());
    expect(said('Your change to the agreed work is made: ')).toBe(1);
    expect(
      await t.admin(`select title, status from tasks where job_id = $1 order by title`, [jobId]),
    ).toEqual(
      [
        { title: 'Refix two curtain rails', status: 'pending' },
        { title: first!.description, status: 'cancelled' },
        { title: second!.description, status: 'cancelled' },
      ].sort((a, b) => a.title.localeCompare(b.title)),
    );
    const record = await withBusiness(t.db, seeded.first, (scope) => answeredExtraWork(scope, jobId));
    expect(record).toMatchObject([
      {
        extraWorkId,
        outcome: 'accepted',
        videoId: expect.any(String) as string,
        pricePence: pending.pricePence,
        changes: [{ change: 'changed' }, { change: 'removed', title: second!.description }],
      },
    ]);
    expect(await bookedMinutes(bookingId)).toBeGreaterThanOrEqual(90);
  });

  it('takes agreed work off without moving the diary, and records a no', async () => {
    const { jobId, versionId, bookingId } = await onSiteJob('2028-04-03');
    const standing = (await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, versionId)))!;
    const second = standing.lines[1]!;
    const { extraWorkId } = await find(jobId);
    expect(
      await recordFoundPrice(
        t.db,
        seeded.first,
        { extraWorkId, round: 0, lines: [], removeLineKeys: [second.lineKey] },
        NOW,
      ),
    ).toBe('checking');
    await send(jobId, extraWorkId);
    await declineExtraWork(t.db, seeded.first, { jobId, byPartyId: customer() }, notices());
    expect(
      texts(`The change to the agreed work was not made. Your booking with ${handymanName()} still stands.`),
    ).toHaveLength(1);
    const record = await withBusiness(t.db, seeded.first, (scope) => answeredExtraWork(scope, jobId));
    expect(record).toMatchObject([
      { outcome: 'declined', pricePence: -second.linePence, changes: [{ change: 'removed' }] },
    ]);
    expect(await bookedMinutes(bookingId)).toBe(90);
  });

  it('leaves it to Ben when nothing agreed would be left', async () => {
    const { jobId, versionId } = await onSiteJob('2028-04-10');
    const standing = (await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, versionId)))!;
    const { extraWorkId } = await find(jobId);
    const removeLineKeys = standing.lines.map((line) => line.lineKey);
    expect(
      await recordFoundPrice(t.db, seeded.first, { extraWorkId, round: 0, lines: [], removeLineKeys }, NOW),
    ).toBe('held');
    expect(await card(extraWorkId)).toEqual({ reason: 'checks', resolution: null });
  });

  it('withdraws a find nobody priced when the job is finished, and clears Ben’s card', async () => {
    const { jobId } = await onSiteJob('2028-02-28');
    const { extraWorkId } = await find(jobId);
    await chase(extraWorkId);
    await photographAll(jobId);
    await completeJob(t.db, seeded.first, signedOff(jobId), photos, notices());
    expect(await extraStatus(extraWorkId)).toBe('withdrawn');
    expect(await card(extraWorkId)).toEqual({ reason: 'no_price', resolution: 'cleared' });
    expect(await handyPrices(extraWorkId)).toBeNull();
  });

  /**
   * Extra work proposed on a job he has arrived at, with the gate's clock long after the customer's
   * last WhatsApp message: what was offered, and what was sent for it.
   */
  async function askedWithWindowShut(day: string) {
    const { jobId } = await onSiteJob(day);
    const before = providers.messaging.sent.length;
    const { extraWorkId } = await proposeExtraWork(
      t.db,
      seeded.first,
      {
        jobId,
        byPartyId: handyman(),
        line: { title: 'Board over the hole', category: 'general_fixing', minutes: 20 },
      },
      { ...notices(), now: () => new Date(`${day}T10:00:00Z`) },
    );
    return { offer: await offerOf(extraWorkId), sent: providers.messaging.sent.slice(before) };
  }

  // The captain, asked how the amendment reaches the customer: "Whatsapp".
  it('asks on WhatsApp with the approved template once their window has shut', async () => {
    const id = 'HX00000000000000000000000000000007';
    const configure = (value: unknown) =>
      setTestSetting(t.db, seeded.first, 'comms.approved_templates', value, NOW);
    await configure({ extra_work_ask_v1: { id, approved: true } });
    try {
      const { offer, sent } = await askedWithWindowShut('2028-06-05');
      expect(sent).toEqual([
        expect.objectContaining({
          channel: 'whatsapp',
          to: seeded.first.customerPhone,
          template: { id, variables: { '1': 'Test', '2': 'Test', '3': offer.token } },
        }),
      ]);
    } finally {
      await configure({});
    }
  });

  it('asks by text in the same words while the window is shut and no template is approved', async () => {
    const { offer, sent } = await askedWithWindowShut('2028-06-12');
    expect(sent).toEqual([
      expect.objectContaining({
        channel: 'sms',
        to: seeded.first.customerPhone,
        body: offerText('Board over the hole', offer),
      }),
    ]);
  });
});

describe('running late', () => {
  /** A Monday in March 2027, 9.30am in the UK: before the clocks go forward. */
  const halfNine = (day: string) => new Date(`${day}T09:30:00Z`);
  afterAll(() => vi.setSystemTime(NOW));

  /** Three hours of one Monday morning and the whole afternoon, neither paid through a quote page. */
  async function twoVisits(day: string) {
    vi.setSystemTime(halfNine(day));
    const morning = await newJob();
    await book(morning, day, 'am', 180);
    const afternoon = await newJob();
    await book(afternoon, day, 'pm', 240);
    return { morning, afternoon };
  }

  const late = (jobId: string, minutes: RunningLateMinutes) =>
    reportRunningLate(t.db, seeded.first, { jobId, byPartyId: handyman(), minutes }, new Date());

  /** The worker's turn on every notice queued for the day. */
  async function sendQueued(day: string) {
    const queued = await t.admin<{ payload: QueueJobPayload<'booking.late_notice'> }>(
      `select payload from queue.jobs where type = 'booking.late_notice' and payload->>'day' = $1 order by id`,
      [day],
    );
    for (const { payload } of queued)
      await sendLateNotice(t.db, seeded.first, payload, { gate: { providers }, now: new Date() });
  }

  const arrival = (minutes: string, window: string) =>
    `Hi Test, Test is running about ${minutes} late today. Your new arrival time is ${window}. Sorry for the wait.`;
  const heard = (words: string) =>
    providers.messaging.sent.filter((message) => message.body === words).length;

  // The accepted plan: each later customer is told their new time. The lunch gap takes up this delay.
  it('tells the customer he is with and the later one their new arrival times, once for one tap', async () => {
    const { morning } = await twoVisits('2027-03-01');
    expect(await late(morning, 30)).toEqual({ told: 2, toMove: 0 });
    await sendQueued('2027-03-01');
    expect(await late(morning, 30)).toEqual({ told: 2, toMove: 0 });
    await sendQueued('2027-03-01');
    expect(heard(arrival('30 minutes', 'between 9.30am and 1.30pm'))).toBe(1);
    expect(heard(arrival('30 minutes', 'between 2pm and 6pm'))).toBe(1);
  });

  // Intent (a reported defect: a queued send had fewer keys than its job has tries, so a provider
  // refusing sends for longer than its first few tries left the later ones nothing to send with).
  it('tells the customer on the last try of the notice’s job while Twilio refuses every send before it', async () => {
    const day = '2027-05-24';
    vi.setSystemTime(halfNine(day));
    const morning = await newJob();
    await book(morning, day, 'am', 180);
    expect(await late(morning, 30)).toEqual({ told: 1, toMove: 0 });
    const [job] = await t.admin<{ payload: QueueJobPayload<'booking.late_notice'> }>(
      `select payload from queue.jobs where type = 'booking.late_notice' and payload->>'jobId' = $1`,
      [morning],
    );
    const tries = queueMaxAttempts('booking.late_notice');
    const told = await triedThroughSuspension(tries, (suspended) =>
      sendLateNotice(t.db, seeded.first, job!.payload, { gate: { providers: suspended }, now: new Date() }),
    );
    expect(told.outcomes).toEqual([...Array<string>(tries - 1).fill('retry'), 'sent']);
    expect(told.sent).toEqual([
      expect.objectContaining({ body: arrival('30 minutes', 'between 9.30am and 1.30pm') }),
    ]);
  });

  it('sends only what he said last when he says again before the first has gone', async () => {
    const { morning } = await twoVisits('2027-03-08');
    await late(morning, 15);
    await late(morning, 60);
    await sendQueued('2027-03-08');
    expect(heard(arrival('15 minutes', 'between 9.15am and 1.15pm'))).toBe(0);
    expect(heard(arrival('1 hour', 'between 10am and 2pm'))).toBe(1);
    expect(heard(arrival('1 hour', 'between 2pm and 6pm'))).toBe(1);
  });

  it('tells a visit that no longer fits, and gives Ben a card when it has no date picker', async () => {
    const { morning, afternoon } = await twoVisits('2027-03-15');
    expect(await late(morning, 120)).toEqual({ told: 1, toMove: 1 });
    await sendQueued('2027-03-15');
    expect(
      heard(
        'Test is running about 2 hours late today and may not be able to fit your visit in. Handy will be in touch about it.',
      ),
    ).toBe(1);
    expect(
      await t.admin(`select reason from exceptions where job_id = $1 and resolved_at is null`, [afternoon]),
    ).toEqual([{ reason: 'late_no_day' }]);
  });

  // The approved plan for evening booking: running late names a later arrival in 6pm to 9pm and does
  // not ask the customer for another day while the visit still ends by 9pm.
  it('measures an evening visit against the evening’s close, not the daytime one', async () => {
    const day = '2027-06-14';
    vi.setSystemTime(halfNine(day));
    await withBusiness(t.db, seeded.first, (scope) =>
      setTypedDay(
        scope,
        {
          partyId: handyman(),
          day,
          isAvailable: true,
          evening: true,
          startTime: '09:00',
          endTime: '18:00',
          by: TEST,
        },
        new Date(`${day}T07:00:00Z`),
      ),
    );
    const afternoon = await newJob();
    await book(afternoon, day, 'pm', 240);
    await book(await newJob(), day, 'evening', 60);
    expect(await late(afternoon, 30)).toEqual({ told: 2, toMove: 0 });
    await sendQueued(day);
    expect(providers.messaging.sent.map((message) => message.body)).toContainEqual(
      expect.stringContaining('between 6.30pm and 9.30pm'),
    );
  });

  // The accepted plan: each later customer is told their new time, moved only by the delay itself.
  it('moves a second short job in the same morning by the lateness, not by the first job too', async () => {
    const day = '2027-04-12';
    vi.setSystemTime(halfNine(day));
    const first = await newJob();
    await book(first, day, 'am', 90);
    await book(await newJob(), day, 'am', 90);
    const moved = arrival('15 minutes', 'between 9.15am and 1.15pm');
    const before = heard(moved);
    expect(await late(first, 15)).toEqual({ told: 2, toMove: 0 });
    await sendQueued(day);
    expect(heard(moved) - before).toBe(2);
  });

  // The approved plan: of the time kept between jobs 15 minutes are driving and the rest is spare for
  // overruns. A four-hour morning from 9am leaves 45 minutes to spare after the drive to the 2pm
  // afternoon, whose four hours end at 6pm, when his day closes.
  it.each([
    { day: '2027-04-19', minutes: 15 as const, told: { told: 2, toMove: 0 } },
    { day: '2027-05-10', minutes: 30 as const, told: { told: 2, toMove: 0 } },
    { day: '2027-04-26', minutes: 60 as const, told: { told: 1, toMove: 1 } },
  ])(
    'counts the drive before a later visit in the other half: $minutes minutes late',
    async ({ day, minutes, told }) => {
      vi.setSystemTime(halfNine(day));
      const morning = await newJob();
      await book(morning, day, 'am', 240);
      await book(await newJob(), day, 'pm', 240);
      expect(await late(morning, minutes)).toEqual(told);
    },
  );

  // The intent: home visits appear in running-late messages.
  it('tells the tenant of a home visit later in the day, which a late job reaches', async () => {
    const day = '2027-05-17';
    const lastWeek = new Date('2027-05-11T09:30:00Z');
    vi.setSystemTime(lastWeek);
    await confirmMonday('2027-05-11');
    const homeOwner = await withBusiness(t.db, seeded.first, async (scope) => {
      const by = TEST;
      await setContractorProfile(
        scope,
        { partyId: handyman(), skills: [], base: TEST_CENTRE, radiusMiles: 20, by },
        lastWeek,
      );
      await vetHandyman(
        scope,
        { partyId: handyman(), approved: true, insuredUntil: '2029-12-31', by },
        lastWeek,
      );
      const landlord = await addLandlord(scope, {
        by,
        createdFrom: 'staff',
        name: 'Robin Example',
        phone: '+441632960869',
        kind: 'landlord',
      });
      const home = await addHome(scope, {
        by,
        createdFrom: 'staff',
        landlordId: landlord.landlordId,
        address: '13 Test Road, Beeston, NG9 2AB',
        tenants: [{ name: 'Sam Example', phone: '+441632960870' }],
      });
      return { landlordId: landlord.landlordId, propertyId: home.propertyId };
    });
    // A home is visited only while it is on a landlord's paid plan.
    const landlordId = homeOwner.landlordId;
    await joinedPlan(t.db, seeded.first, {
      landlordId,
      propertyIds: [homeOwner.propertyId],
      at: lastWeek,
    });
    await withBusiness(t.db, seeded.first, (scope) => planHomeVisits(scope, TEST, lastWeek));
    // The seed's own landlords have visits planned too.
    const [visit] = await t.admin<{ id: string }>('select id from home_visits where landlord_id = $1', [
      landlordId,
    ]);
    await withBusiness(t.db, seeded.first, (scope) =>
      bookHomeVisit(scope, { visitId: visit!.id, day, slot: 'pm', by: TEST }, lastWeek),
    );
    vi.setSystemTime(halfNine(day));
    const morning = await newJob();
    await book(morning, day, 'am', 240);

    expect(await late(morning, 120)).toEqual({ told: 2, toMove: 0 });
    const [queued] = await t.admin<{ payload: QueueJobPayload<'home_visit.late_notice'> }>(
      `select payload from queue.jobs where type = 'home_visit.late_notice'`,
    );
    await sendHomeVisitLateNotice(t.db, seeded.first, queued!.payload, {
      gate: { providers },
      now: new Date(),
    });
    expect(
      heard(
        'Hi Sam, Test is running about 2 hours late today. Your new arrival time for the home check is between 3.15pm and 7.15pm. Sorry for the wait.',
      ),
    ).toBe(1);
  });

  it('tells nobody he has already reached, and refuses a job with no visit today', async () => {
    const { morning } = await twoVisits('2027-03-22');
    // Tapped on the day itself, not on the file's fixed notice clock.
    for (const step of ['on_my_way', 'arrived'] as const)
      await reportProgress(
        t.db,
        seeded.first,
        { jobId: morning, byPartyId: handyman(), step },
        { ...notices(), now: () => new Date() },
      );
    expect(await late(morning, 30)).toEqual({ told: 1, toMove: 0 });
    const another = await newJob();
    await book(another, '2027-04-05', 'am', 90);
    await expect(late(another, 30)).rejects.toMatchObject({ code: 'not_booked' });
  });

  // A visit already sold stays with him, on his own hours, when his usual week has since lapsed.
  it('keeps his own finishing time for today when his usual week has lapsed since booking', async () => {
    const day = '2027-09-06';
    await confirmMonday('2027-08-09', '19:00');
    const { morning } = await twoVisits(day);
    expect(await late(morning, 120)).toEqual({ told: 2, toMove: 0 });
  });
});

/**
 * The ask at the door (HAO-1290, part door-yes of HAO-1285): I'm here on a visit inside the 14 days
 * with no early-start yes holds the start and asks the customer once; with a yes nothing changes; a
 * landlord's visit is never held (the tenant opens the door).
 */
describe('the ask at the door', () => {
  const PAID_ON = new Date('2028-03-01T10:00:00Z');

  /** A paid checkout as settling one leaves it; the payment machinery is money's and has its own tests. */
  async function paidCheckout(jobId: string, versionId: string, arrival: ArrivalTold, paidAt = PAID_ON) {
    await t.admin(`set session_replication_role = replica`);
    try {
      await t.admin(
        `insert into checkouts (id, business_id, job_id, quote_version_id, payment_option, lines, terms,
           amount_pence, arrival, expires_at, status, invoice_id, payment_id, paid_at)
         values ($1, $2, $3, $4, 'deposit_then_balance', '[]'::jsonb, '{}'::jsonb, 1000, $5::jsonb, $6,
           'paid', $7, $8, $9)`,
        [
          randomUUID(),
          seeded.first.businessId,
          jobId,
          versionId,
          JSON.stringify(arrival),
          paidAt.toISOString(),
          randomUUID(),
          randomUUID(),
          paidAt.toISOString(),
        ],
      );
    } finally {
      await t.admin(`set session_replication_role = origin`);
    }
  }

  const doorAsks = () =>
    providers.messaging.sent.filter((message) => message.body.includes('has arrived for your booking'));
  const waits = (jobId: string) =>
    t.admin(
      `select run_at from queue.jobs where type = 'job.early_start_door_wait' and payload->>'jobId' = $1`,
      [jobId],
    );

  /** Booked inside the 14 days of PAID_ON, with no time picked: the customer is asked at the door. */
  async function askedVisit(day: string, paidAt = PAID_ON) {
    const { jobId, versionId } = await quotedJob();
    const bookingId = await book(jobId, day, 'am', 90);
    await paidCheckout(jobId, versionId, { kind: 'part' }, paidAt);
    return { jobId, bookingId };
  }

  it('holds his start, asks the customer once, and tells him to wait for her yes', async () => {
    const before = doorAsks().length;
    const { jobId, bookingId } = await askedVisit('2028-03-06');
    await progress(jobId, 'on_my_way');

    const held = await progress(jobId, 'arrived');
    expect(held).toEqual({
      step: 'on_my_way',
      waitingForYes: true,
      words: earlyStartWaitWords('Test'),
    });
    expect(doorAsks()).toHaveLength(before + 1);
    expect(doorAsks().at(-1)).toMatchObject({
      to: seeded.first.customerPhone,
      body: expect.stringContaining(CANCELLATION_PERIOD_WORDS),
    });
    const [job] = await t.admin<{ progress_step: string }>(`select progress_step from jobs where id = $1`, [
      jobId,
    ]);
    expect(job?.progress_step).toBe('on_my_way');
    await withBusiness(t.db, seeded.first, async (scope) => {
      expect(await doorYesWait(scope, jobId)).toEqual({ customerFirstName: expect.any(String) });
    });

    // The same tap again asks nobody twice and queues no second wait.
    await progress(jobId, 'arrived');
    expect(doorAsks()).toHaveLength(before + 1);
    const queued = await waits(jobId);
    expect(queued).toHaveLength(1);
    expect(new Date(String(queued[0]?.run_at)).getTime()).toBe(
      NOW.getTime() + EARLY_START_DOOR_WAIT_MINUTES * 60_000,
    );
    expect(bookingId).toBeTruthy();
  });

  it('lets him start once her yes is on record, and asks nothing', async () => {
    const before = doorAsks().length;
    const { jobId } = await askedVisit('2028-03-13');
    await withBusiness(t.db, seeded.first, (scope) =>
      recordEarlyStartRequest(
        scope,
        { jobId, how: 'message', wording: 'Yes, start as booked', by: TEST },
        NOW,
      ),
    );
    await progress(jobId, 'on_my_way');
    const there = await progress(jobId, 'arrived');
    expect(there).toEqual({ step: 'arrived', words: 'Test Handyman has arrived.' });
    expect(doorAsks()).toHaveLength(before);
    expect(await waits(jobId)).toHaveLength(0);
  });

  it('does not hold a visit after the 14th day, or one with no paid checkout to count from', async () => {
    // Paid 1 Mar: the 14th day is 15 Mar, so 20 Mar is outside it.
    const { jobId, versionId } = await quotedJob();
    await book(jobId, '2028-03-20', 'am', 90);
    // No paid checkout: nothing says when the 14 days began.
    await withBusiness(t.db, seeded.first, async (scope) => {
      expect(await earlyStartYesNeeded(scope, jobId)).toBeNull();
    });
    await paidCheckout(jobId, versionId, { kind: 'part' });
    await withBusiness(t.db, seeded.first, async (scope) => {
      expect(await earlyStartYesNeeded(scope, jobId)).toBeNull();
    });
  });

  it('never holds a landlord at a home they let: the tenant opens the door', async () => {
    const landlord = await withBusiness(t.db, seeded.first, async (scope) => {
      const by = TEST;
      const owner = await addLandlord(scope, {
        by,
        createdFrom: 'staff',
        name: 'Robin Example',
        phone: '+441632960871',
        kind: 'landlord',
      });
      const home = await addHome(scope, {
        by,
        createdFrom: 'staff',
        landlordId: owner.landlordId,
        address: '14 Test Road, Beeston, NG9 2AB',
        tenants: [{ name: 'Sam Example', phone: '+441632960872' }],
      });
      return { partyId: owner.partyId, propertyId: home.propertyId };
    });
    const business: SeededBusiness = {
      ...seeded.first,
      propertyId: landlord.propertyId,
      parties: { ...seeded.first.parties, customer: landlord.partyId },
    };
    const { jobId, versionId } = await quotedJob(business);
    await book(jobId, '2028-03-06', 'pm', 90);
    await paidCheckout(jobId, versionId, { kind: 'day' });
    await withBusiness(t.db, seeded.first, async (scope) => {
      expect(await earlyStartYesNeeded(scope, jobId)).toBeNull();
    });
  });

  it('gives Ben the card when the wait ends with no yes, and lets him cancel a job it holds', async () => {
    const { jobId, bookingId } = await askedVisit('2028-04-03', new Date('2028-03-25T10:00:00Z'));
    await progress(jobId, 'on_my_way');
    await progress(jobId, 'arrived');
    const work = { jobId, bookingId };
    const open = () =>
      t.admin(`select reason from exceptions where job_id = $1 and kind = 'held' and resolved_at is null`, [
        jobId,
      ]);

    expect(await withBusiness(t.db, seeded.first, (scope) => jobCancelState(scope, jobId))).toBeNull();
    const later = new Date(NOW.getTime() + EARLY_START_DOOR_WAIT_MINUTES * 60_000);
    expect(await runDoorWait(t.db, seeded.first, work, later)).toBe('raised');
    expect(await open()).toEqual([{ reason: 'early_start_unanswered' }]);
    expect(await withBusiness(t.db, seeded.first, (scope) => jobCancelState(scope, jobId))).not.toBeNull();

    // Her yes lands after the card went up: his next tap starts, and the card closes.
    await withBusiness(t.db, seeded.first, (scope) =>
      recordEarlyStartRequest(
        scope,
        { jobId, how: 'door', wording: 'Yes, start as booked', by: TEST },
        later,
      ),
    );
    await progress(jobId, 'arrived');
    expect(await open()).toEqual([]);
    expect(await runDoorWait(t.db, seeded.first, work, later)).toBe('nothing_to_raise');
  });
});
