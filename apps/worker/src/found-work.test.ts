/**
 * Handy's price for extra work found on site (./found-work). The accepted plan: "The worker describes
 * the photos, then runs the existing quote agent on the find, with the job's existing lines as
 * context", takes no time estimate from the handyman, and asks Ben when there is no price after 2
 * minutes. The captain, on it: "Video with spoken description for price generation maybe after
 * clarifying questions like scoping is needed", and "We need to ascertain not only if addional work is
 * found but agreed work is to change or remove." An embedded Postgres, a fake model and the fake
 * gate; everyone is invented, on Ofcom's drama numbers.
 */
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FakeModelClient, type DescribeCall, type QuoteAgentOutput } from '@handy-os/agents';
import { createFakeProviders, setTestSetting, type FakeProviders } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  answerFoundQuestions,
  confirmJobFile,
  extraWorkForHandyman,
  memoryObjectStore,
  prepareJobFile,
  reportFoundWork,
  reportProgress,
} from '@handy-os/orchestration';
import { draftQuoteFromIntake, loadQuoteVersion } from '@handy-os/quoting';
import { createFakeModel, createFakeRunner } from '@handy-os/quoting/testing';
import { confirmBooking, holdSlot, setStandingDay } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { priceFoundWorkJob } from './found-work';

const NOW = new Date('2026-10-06T10:00:00Z');
const TEST = systemActor('test');
const BEN = '+447700900871';
const FIND = 'Two more curtain rails are loose, in the back bedroom and the landing';
const PHOTO_READ = 'A curtain rail hanging from one bracket above a window.';
const VIDEO_READ = 'Said: both these rails need refixing. Shown: two rails hanging loose.';
const PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  ),
);

const ANSWER: QuoteAgentOutput = {
  lines: [
    {
      line_key: null,
      description: 'Refix two curtain rails',
      hours: 2,
      materials: [],
      confidence: 0.85,
      category: 'general_fixing',
      not_included: [],
      assumptions: ['The existing brackets can be reused'],
    },
  ],
  open_questions: [],
  no_catalogue_match: [],
  explanation: 'We will refix both curtain rails.',
};

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
const store = memoryObjectStore();
const notices = () => ({ providers, now: () => NOW });
const handyman = () => business.parties.contractor;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
  await setTestSetting(t.db, business, 'call.ben_e164', BEN, NOW);
});
afterAll(async () => {
  try {
    await t.close();
  } finally {
    vi.useRealTimers();
  }
});

/** A quoted job booked on a Monday, with the handyman arrived and a photo of the new work filed. */
async function find(day: string) {
  const jobId = randomUUID();
  await withBusiness(t.db, business, async (scope) => {
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Kitchen tap',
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
      contractorPartyId: handyman(),
      role: 'lead',
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: TEST,
      subjectId: assignmentId,
      payload: { jobId, contractorPartyId: handyman(), role: 'lead' },
      idempotencyKey: `test:assignment:${assignmentId}`,
      jobId,
    });
  });
  await draftQuoteFromIntake(
    t.db,
    business,
    {
      jobId,
      intakeLines: [{ lineId: 'line_1', title: 'Fix the dripping kitchen tap', category: 'plumbing_minor' }],
    },
    {
      llm: createFakeModel({ priceFor: () => 9_000 }),
      runner: createFakeRunner(async (call) => {
        await call('submit_build', { lines: [{ lineIndex: 0, time: { minutes: 60, confidence: 'high' } }] });
      }),
      retryDelayMs: 0,
    },
  );
  await withBusiness(t.db, business, async (scope) => {
    const monday = new Date(`${day}T07:00:00Z`);
    await setStandingDay(
      scope,
      { partyId: handyman(), dayOfWeek: 1, startTime: '09:00', endTime: '18:00', isActive: true, by: TEST },
      monday,
    );
    const held = await holdSlot(
      scope,
      { jobId, contractorPartyId: handyman(), day, slot: 'am', minutes: 60, by: TEST },
      NOW,
    );
    await confirmBooking(scope, { bookingId: held.bookingId, by: TEST }, NOW);
    await scope.tx
      .update(schema.jobs)
      .set({ stage: 'scheduled' })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: TEST,
      subjectId: jobId,
      payload: { from: 'scoping', to: 'scheduled' },
      idempotencyKey: `test:stage:${jobId}`,
      jobId,
    });
  });
  for (const step of ['on_my_way', 'arrived'] as const)
    await reportProgress(t.db, business, { jobId, byPartyId: handyman(), step }, notices());
  const file = async (kind: 'extra_work_photo' | 'extra_work_video', contentType: string) => {
    // The store holds any bytes under the declared type: nothing here decodes them.
    const bytes = Uint8Array.from([...PNG, ...Buffer.from(`${jobId}:${kind}`)]);
    const prepared = await prepareJobFile(
      t.db,
      business,
      {
        jobId,
        byPartyId: handyman(),
        kind,
        taskId: null,
        contentType,
        byteLength: bytes.byteLength,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      },
      store,
    );
    if ('durability' in prepared) throw new Error('the file was already stored');
    await store.receive(prepared.url.slice('/object-uploads/'.length), bytes, contentType);
    await confirmJobFile(
      t.db,
      business,
      { jobId, byPartyId: handyman(), documentId: prepared.documentId },
      store,
    );
    return prepared.documentId;
  };
  const videoId = await file('extra_work_video', 'video/mp4');
  const photoId = await file('extra_work_photo', 'image/png');
  const reported = await reportFoundWork(
    t.db,
    business,
    { jobId, byPartyId: handyman(), videoId, description: FIND, photoIds: [photoId] },
    NOW,
  );
  return { jobId, extraWorkId: reported.extraWorkId, videoId, photoId };
}

const describeMedia = (seen: DescribeCall[]) => async (input: DescribeCall) => {
  seen.push(input);
  return {
    ok: true as const,
    description: input.kind === 'video' ? VIDEO_READ : PHOTO_READ,
    confidence: 'high' as const,
    model: 'vision-test',
    usage: null,
    durationMs: 1,
  };
};
const reading = (jobId: string) =>
  withBusiness(t.db, business, (scope) => extraWorkForHandyman(scope, jobId));
const toBen = () => providers.messaging.sent.filter((message) => message.to === BEN);

describe('pricing extra work found on site', () => {
  it('prices the new work alone, from what his video says, his words and the photo', async () => {
    const found = await find('2026-10-12');
    const client = new FakeModelClient({ specialist: () => ANSWER });
    const seen: DescribeCall[] = [];
    const outcome = await priceFoundWorkJob(
      t.db,
      business,
      { extraWorkId: found.extraWorkId, round: 0 },
      NOW,
      { quoteAgent: { client, vroom: null, now: () => NOW }, describe: describeMedia(seen) },
    );
    expect(outcome).toBe('priced');
    expect(seen.map((call) => [call.mediaId, call.kind, call.purpose])).toEqual([
      [found.videoId, 'video', 'found_work'],
      [found.photoId, 'image', undefined],
    ]);
    const asked = client.calls[0]!.user;
    expect(asked).toContain(FIND);
    expect(asked).toContain(PHOTO_READ);
    expect(asked).toContain(VIDEO_READ);
    expect(asked).toContain('Fix the dripping kitchen tap');
    expect(asked).toContain('Never repeat agreed work that stays as it is');
    // What was heard and seen is kept with the find.
    expect(await t.admin('select video_words from extra_work where id = $1', [found.extraWorkId])).toEqual([
      { video_words: VIDEO_READ },
    ]);
    expect(await reading(found.jobId)).toMatchObject({
      status: 'checking',
      priced: { title: 'Refix two curtain rails', minutesChange: 120 },
    });
    // The tap's line stands as it was quoted.
    const [row] = await t.admin<{ quote_version_id: string }>(
      'select quote_version_id from extra_work where id = $1',
      [found.extraWorkId],
    );
    const version = await withBusiness(t.db, business, (scope) =>
      loadQuoteVersion(scope, row!.quote_version_id),
    );
    expect(version!.lines.map((line) => [line.description, line.minutes])).toEqual([
      ['Fix the dripping kitchen tap', 60],
      ['Refix two curtain rails', 120],
    ]);
    // A repeat of the same round finds nothing left to price.
    expect(
      await priceFoundWorkJob(t.db, business, { extraWorkId: found.extraWorkId, round: 0 }, NOW, {
        quoteAgent: { client, vroom: null, now: () => NOW },
      }),
    ).toBe('skipped');
    expect(client.calls).toHaveLength(1);
  });

  it('asks him only what could change the work a lot, then prices from his answers', async () => {
    const found = await find('2026-11-02');
    const unsure: QuoteAgentOutput = {
      ...ANSWER,
      open_questions: [
        { question: 'Are the rails metal or wooden?', impact: 'high', field: null },
        { question: 'Which colour caps should we use?', impact: 'low', field: null },
      ],
    };
    const client = new FakeModelClient({ specialist: () => unsure });
    const deps = { quoteAgent: { client, vroom: null, now: () => NOW }, describe: describeMedia([]) };
    await priceFoundWorkJob(t.db, business, { extraWorkId: found.extraWorkId, round: 0 }, NOW, deps);
    expect(await reading(found.jobId)).toMatchObject({
      status: 'asking',
      questions: ['Are the rails metal or wooden?'],
    });
    await answerFoundQuestions(
      t.db,
      business,
      { jobId: found.jobId, byPartyId: handyman(), extraWorkId: found.extraWorkId, answers: ['Wooden'] },
      NOW,
    );
    await priceFoundWorkJob(t.db, business, { extraWorkId: found.extraWorkId, round: 2 }, NOW, deps);
    expect(client.calls.at(-1)!.user).toContain('Are the rails metal or wooden? Wooden');
    expect(await reading(found.jobId)).toMatchObject({ status: 'checking' });
  });

  it('asks him before it has drafted anything, where it cannot price without the answer', async () => {
    const found = await find('2026-11-23');
    const stuck: QuoteAgentOutput = {
      ...ANSWER,
      lines: [],
      open_questions: [{ question: 'How many rails have come down?', impact: 'high', field: null }],
    };
    await priceFoundWorkJob(t.db, business, { extraWorkId: found.extraWorkId, round: 0 }, NOW, {
      quoteAgent: { client: new FakeModelClient({ specialist: () => stuck }), vroom: null, now: () => NOW },
      describe: describeMedia([]),
    });
    expect(await reading(found.jobId)).toMatchObject({
      status: 'asking',
      questions: ['How many rails have come down?'],
    });
  });

  it('changes the agreed line Handy says is redone', async () => {
    const found = await find('2026-11-09');
    const redone: QuoteAgentOutput = {
      ...ANSWER,
      lines: [
        {
          ...ANSWER.lines[0]!,
          description: 'Replace the kitchen tap',
          category: 'plumbing_minor',
          replaces: 'A1',
        },
      ],
    };
    await priceFoundWorkJob(t.db, business, { extraWorkId: found.extraWorkId, round: 0 }, NOW, {
      quoteAgent: { client: new FakeModelClient({ specialist: () => redone }), vroom: null, now: () => NOW },
      describe: describeMedia([]),
    });
    expect(await reading(found.jobId)).toMatchObject({
      priced: {
        changes: [
          { change: 'changed', title: 'Replace the kitchen tap', was: 'Fix the dripping kitchen tap' },
        ],
      },
    });
  });

  it('takes off agreed work Handy says will not be done', async () => {
    const found = await find('2026-11-16');
    const dropped: QuoteAgentOutput = { ...ANSWER, removed_lines: ['A1'] };
    await priceFoundWorkJob(t.db, business, { extraWorkId: found.extraWorkId, round: 0 }, NOW, {
      quoteAgent: { client: new FakeModelClient({ specialist: () => dropped }), vroom: null, now: () => NOW },
      describe: describeMedia([]),
    });
    expect(await reading(found.jobId)).toMatchObject({
      priced: {
        changes: [
          { change: 'added', title: 'Refix two curtain rails' },
          { change: 'removed', title: 'Fix the dripping kitchen tap' },
        ],
      },
    });
  });

  it('tells Ben while Handy is still pricing, once its time is up', async () => {
    const found = await find('2026-10-26');
    const before = toBen().length;
    // The model answers only once Ben has been told: the queue behind this job could not have told him.
    const client = new FakeModelClient({
      specialist: async () => {
        await vi.waitFor(() => expect(toBen()).toHaveLength(before + 1), { timeout: 10_000 });
        return ANSWER;
      },
    });
    await priceFoundWorkJob(t.db, business, { extraWorkId: found.extraWorkId, round: 0 }, NOW, {
      quoteAgent: { client, vroom: null, now: () => NOW },
      describe: describeMedia([]),
      gate: { providers, now: () => NOW },
      waitMs: 10,
    });
    expect(toBen()).toHaveLength(before + 1);
    expect(toBen().at(-1)).toMatchObject({ channel: 'whatsapp' });
    expect(await reading(found.jobId)).toMatchObject({ status: 'checking', withBen: true });
  });
});
