/**
 * Handy's price for extra work found on site (./found-work). The accepted plan: "The worker describes
 * the photos, then runs the existing quote agent on the find, with the job's existing lines as
 * context. It may add lines only for the new work", takes no time estimate from the handyman, and
 * asks Ben when there is no price after 2 minutes. An embedded Postgres, a fake model and the fake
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
  const prepared = await prepareJobFile(
    t.db,
    business,
    {
      jobId,
      byPartyId: handyman(),
      kind: 'extra_work_photo',
      taskId: null,
      contentType: 'image/png',
      byteLength: PNG.byteLength,
      sha256: createHash('sha256').update(PNG).digest('hex'),
    },
    store,
  );
  if ('durability' in prepared) throw new Error('the photo was already stored');
  await store.receive(prepared.url.slice('/object-uploads/'.length), PNG, 'image/png');
  await confirmJobFile(
    t.db,
    business,
    { jobId, byPartyId: handyman(), documentId: prepared.documentId },
    store,
  );
  const reported = await reportFoundWork(
    t.db,
    business,
    { jobId, byPartyId: handyman(), description: FIND, photoIds: [prepared.documentId] },
    NOW,
  );
  return { jobId, extraWorkId: reported.extraWorkId, photoId: prepared.documentId };
}

const describePhoto = (seen: DescribeCall[]) => async (input: DescribeCall) => {
  seen.push(input);
  return {
    ok: true as const,
    description: PHOTO_READ,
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
  it('prices the new work alone, from his words and what the photo shows', async () => {
    const found = await find('2026-10-12');
    const client = new FakeModelClient({ specialist: () => ANSWER });
    const seen: DescribeCall[] = [];
    const outcome = await priceFoundWorkJob(
      t.db,
      business,
      { extraWorkId: found.extraWorkId, round: 0 },
      NOW,
      { quoteAgent: { client, vroom: null, now: () => NOW }, describe: describePhoto(seen) },
    );
    expect(outcome).toBe('priced');
    expect(seen.map((call) => call.mediaId)).toEqual([found.photoId]);
    const asked = client.calls[0]!.user;
    expect(asked).toContain(FIND);
    expect(asked).toContain(PHOTO_READ);
    expect(asked).toContain('Fix the dripping kitchen tap');
    expect(asked).toContain('Never list, change or repeat work already quoted.');
    expect(await reading(found.jobId)).toMatchObject({
      status: 'checking',
      priced: { title: 'Refix two curtain rails', minutes: 120 },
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
      gate: { providers, now: () => NOW },
      waitMs: 10,
    });
    expect(toBen()).toHaveLength(before + 1);
    expect(toBen().at(-1)).toMatchObject({ channel: 'whatsapp' });
    expect(await reading(found.jobId)).toMatchObject({ status: 'checking', withBen: true });
  });
});
