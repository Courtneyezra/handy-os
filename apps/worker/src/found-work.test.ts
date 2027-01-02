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
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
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
import { caseFileOfJob, createCaseFile, SAFETY_LINES } from '@handy-os/desk';
import {
  approveInsurance,
  GOLDEN_INSURANCE_POLICY,
  GOLDEN_INSURANCE_WORDS,
  openConversation,
} from '@handy-os/desk/testing';
import { receiveMessage } from '@handy-os/comms';
import {
  answerFoundQuestions,
  chaseFoundWork,
  confirmJobFile,
  correctFoundWork,
  extraWorkForHandyman,
  memoryObjectStore,
  prepareJobFile,
  reportFoundWork,
  reportProgress,
} from '@handy-os/orchestration';
import { draftQuoteFromIntake, loadQuoteVersion } from '@handy-os/quoting';
import { agreePay, liveAgreedPayOf } from '@handy-os/money';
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
const VOICE_SECONDS = 47;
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
async function find(day: string, words = FIND, via: 'video' | 'voice' = 'video') {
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
  const file = async (
    kind: 'extra_work_photo' | 'extra_work_video' | 'extra_work_voice',
    contentType: string,
  ) => {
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
  const videoId = via === 'video' ? await file('extra_work_video', 'video/mp4') : undefined;
  const voiceId = via === 'voice' ? await file('extra_work_voice', 'audio/mp4') : undefined;
  const photoId = await file('extra_work_photo', 'image/png');
  const reported = await reportFoundWork(
    t.db,
    business,
    {
      jobId,
      byPartyId: handyman(),
      ...(videoId ? { videoId } : { voiceId, voiceSeconds: VOICE_SECONDS }),
      description: words,
      photoIds: [photoId],
    },
    NOW,
  );
  return { jobId, extraWorkId: reported.extraWorkId, status: reported.status, videoId, voiceId, photoId };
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
  withBusiness(t.db, business, (scope) => extraWorkForHandyman(scope, jobId, handyman()));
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

  // HAO-1908 part lets-pick-top-up: a handyman topped up to a floor is shown the pay the write will make.
  it('shows no change in his pay for extra work a floor he holds already covers', async () => {
    const found = await find('2027-07-12');
    const client = new FakeModelClient({ specialist: () => ANSWER });
    await priceFoundWorkJob(t.db, business, { extraWorkId: found.extraWorkId, round: 0 }, NOW, {
      quoteAgent: { client, vroom: null, now: () => NOW },
      describe: describeMedia([]),
    });
    const before = (await reading(found.jobId))!.priced!.payChangePence;
    expect(before).toBeGreaterThan(0);
    const FLOOR = 1_000_000;
    await withBusiness(t.db, business, async (scope) => {
      const row = (await liveAgreedPayOf(scope, found.jobId, handyman()))!;
      await agreePay(scope, {
        assignmentId: row.assignmentId,
        jobId: found.jobId,
        contractorPartyId: handyman(),
        basis: 'quote_revised',
        by: TEST,
        at: NOW,
        floorPence: FLOOR,
      });
    });
    expect((await reading(found.jobId))!.priced!.payChangePence).toBe(0);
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

const saying = (words: string, photo: string) => async (input: DescribeCall) => ({
  ...(await describeMedia([])(input)),
  description: input.kind === 'video' ? words : photo,
});
const price = (
  found: { extraWorkId: string },
  client: FakeModelClient,
  words: string,
  round = 0,
  photo = words,
) =>
  priceFoundWorkJob(t.db, business, { extraWorkId: found.extraWorkId, round }, NOW, {
    quoteAgent: { client, vroom: null, now: () => NOW },
    describe: saying(words, photo),
    gate: { providers, now: () => NOW },
  });
const answering = (output: QuoteAgentOutput) => new FakeModelClient({ specialist: () => output });
const card = (extraWorkId: string) =>
  t.admin<{ reason: string }>(
    "select reason from exceptions where kind = 'found_work' and context->>'extraWorkId' = $1",
    [extraWorkId],
  );
const quoted = (extraWorkId: string) =>
  t.admin('select quote_version_id from extra_work where id = $1', [extraWorkId]);

/**
 * The goal: "gas work is never priced, Ben is told at once and the handyman is told it needs a Gas
 * Safe registered engineer". The video readings and answers are the real model's, from the trial of
 * extra-work pricing on invented footage, where this find was questioned and priced at nothing.
 */
describe('gas work found on site', () => {
  const GAS_SAID =
    "Said: \"So while I'm in the kitchen, the boiler here keeps cutting out, and there's a bit of a smell of gas round the pipe underneath it. They've asked if I can replace the gas valve while I'm here.\"";
  const KITCHEN_SHOWN =
    'Shown: A kitchen wall with coffee-patterned tiles, showing an open cabinet containing a wall-mounted boiler with visible pipework, valves, and a yellow pipe underneath.';
  const TAP_SAID =
    "Said: So the kitchen tap was booked to repair. It's not going to work, the body's cracked right round the base. It needs a whole new mixer tap instead of the repair. I'd supply a new one.";
  const HOB = "The hob in the kitchen won't light, she wants it swapping.";

  it('is never priced when his video speaks of it: Ben is messaged and he is told who it needs', async () => {
    const found = await find('2027-02-01', '');
    const client = answering(ANSWER);
    const before = toBen().length;
    expect(await price(found, client, `${GAS_SAID}\n${KITCHEN_SHOWN}`)).toBe('held');
    expect(client.calls).toHaveLength(0);
    expect(toBen()).toHaveLength(before + 1);
    expect(await card(found.extraWorkId)).toEqual([{ reason: 'gas' }]);
    expect(await quoted(found.extraWorkId)).toEqual([{ quote_version_id: null }]);
    expect(await reading(found.jobId)).toMatchObject({
      status: 'held',
      withBen: true,
      gas: { safety: SAFETY_LINES.gas },
    });
  });

  it('goes to Ben as it is reported when his typed words name it', async () => {
    const found = await find('2026-11-30', "They've asked if I can replace the gas valve while I'm here.");
    expect(found.status).toBe('held');
    expect(await card(found.extraWorkId)).toEqual([{ reason: 'gas' }]);
    const client = answering(ANSWER);
    expect(await price(found, client, VIDEO_READ)).toBe('skipped');
    expect(client.calls).toHaveLength(0);
    const read = (await reading(found.jobId))!;
    expect(read).toMatchObject({ status: 'held', gas: {} });
    expect(read.gas!.safety).toBeUndefined();
  });

  it('is not read into a boiler the video only shows behind other work', async () => {
    const found = await find('2026-12-07', '');
    expect(await price(found, answering(ANSWER), `${TAP_SAID}\n${KITCHEN_SHOWN}`)).toBe('priced');
    expect(await reading(found.jobId)).toMatchObject({ status: 'checking' });
    expect((await reading(found.jobId))!.gas).toBeUndefined();
  });

  it('stops at his answers when they name it', async () => {
    const found = await find('2026-12-14', '');
    const unsure: QuoteAgentOutput = {
      ...ANSWER,
      lines: [],
      open_questions: [{ question: 'Which valve exactly needs replacing?', impact: 'high', field: null }],
    };
    await price(found, answering(unsure), 'Said: they want the valve replacing under here.');
    const answers = () =>
      answerFoundQuestions(
        t.db,
        business,
        {
          jobId: found.jobId,
          byPartyId: handyman(),
          extraWorkId: found.extraWorkId,
          answers: ['The gas valve inside the boiler.'],
        },
        NOW,
      );
    expect(await answers()).toMatchObject({ status: 'held' });
    expect(await answers()).toMatchObject({ status: 'held' });
    expect(await card(found.extraWorkId)).toEqual([{ reason: 'gas' }]);
  });

  it.each([
    ['the model reads it as gas work', '2026-12-21', { ...ANSWER, lines: [], gas_work: true }],
    [
      'a drafted line names it',
      '2027-01-11',
      { ...ANSWER, lines: [{ ...ANSWER.lines[0]!, description: 'Replace the gas hob' }] },
    ],
  ])('is held where his words do not name it but %s', async (_case, day, output) => {
    const found = await find(day, HOB);
    expect(found.status).toBe('pricing');
    await price(found, answering(output), `Said: ${HOB}`);
    expect(await card(found.extraWorkId)).toEqual([{ reason: 'gas' }]);
    expect(await quoted(found.extraWorkId)).toEqual([{ quote_version_id: null }]);
  });

  it('retells a card already up for a late price as gas work', async () => {
    const found = await find('2027-01-18', '');
    await chaseFoundWork(t.db, business, { extraWorkId: found.extraWorkId, round: 0 }, NOW);
    expect(await card(found.extraWorkId)).toEqual([{ reason: 'no_price' }]);
    await price(found, answering(ANSWER), GAS_SAID);
    expect(await card(found.extraWorkId)).toEqual([{ reason: 'gas' }]);
  });

  it('takes Handy’s price off when his second correction names it', async () => {
    const found = await find('2027-01-25');
    const client = answering(ANSWER);
    const correct = (description: string) =>
      correctFoundWork(
        t.db,
        business,
        { jobId: found.jobId, byPartyId: handyman(), extraWorkId: found.extraWorkId, description },
        NOW,
      );
    await price(found, client, VIDEO_READ);
    await correct('One curtain rail, on the landing');
    await price(found, client, VIDEO_READ, 1);
    expect(await reading(found.jobId)).toMatchObject({ status: 'checking' });
    expect(await correct('It is the gas valve under the boiler')).toMatchObject({ status: 'held' });
    expect(await card(found.extraWorkId)).toEqual([{ reason: 'gas' }]);
    const read = (await reading(found.jobId))!;
    expect(read).toMatchObject({ status: 'held', gas: {} });
    expect(read.priced).toBeUndefined();
  });
});

/**
 * The goal: "Extra work whose words name asbestos is never priced by Handy: Ben has it and the
 * handyman is told not to disturb it." The trial filmed no asbestos, so his words are written as its
 * readings are.
 */
describe('asbestos found on site', () => {
  const PANEL = "The panel over the cupboard's cracked. They want it taking down and a new one put up.";
  const ASBESTOS = 'It looks like old asbestos board to me.';
  /** What lies under a floor is a trade's to judge, so this one is never put to the handyman. */
  const LINO = { question: 'Is there asbestos under the old lino?', impact: 'high' as const, field: null };

  it('goes to Ben as it is reported when his typed words name it', async () => {
    const found = await find('2027-02-08', `${PANEL} ${ASBESTOS}`);
    expect(found.status).toBe('held');
    expect(await card(found.extraWorkId)).toEqual([{ reason: 'asbestos' }]);
    expect(await reading(found.jobId)).toMatchObject({ status: 'held', withBen: true, asbestos: true });
  });

  it.each([
    ['he says it on the video', '2027-02-15', `Said: ${PANEL} ${ASBESTOS}`, PHOTO_READ],
    [
      'the video only shows it',
      '2027-02-22',
      `Said: ${PANEL}\nShown: A cracked grey ceiling panel with a label reading "Danger: asbestos".`,
      PHOTO_READ,
    ],
    [
      'a photo shows it',
      '2027-03-01',
      `Said: ${PANEL}`,
      'A cracked grey ceiling panel with a label reading "Danger: asbestos".',
    ],
  ])('is never priced when %s', async (_case, day, video, photo) => {
    const found = await find(day, '');
    const client = answering(ANSWER);
    const before = toBen().length;
    await price(found, client, video, 0, photo);
    expect(client.calls).toHaveLength(0);
    expect(toBen()).toHaveLength(before + 1);
    expect(await card(found.extraWorkId)).toEqual([{ reason: 'asbestos' }]);
    expect(await quoted(found.extraWorkId)).toEqual([{ quote_version_id: null }]);
    expect(await reading(found.jobId)).toMatchObject({ status: 'held', asbestos: true });
  });

  it.each([
    [
      'drafts a line for it',
      '2027-03-08',
      { ...ANSWER, lines: [{ ...ANSWER.lines[0]!, description: 'Remove asbestos ceiling panel' }] },
    ],
    [
      'would ask him about it',
      '2027-03-15',
      {
        ...ANSWER,
        open_questions: [
          { question: 'Does the panel contain asbestos?', impact: 'high' as const, field: null },
        ],
      },
    ],
    ['drops its question about it', '2027-04-19', { ...ANSWER, open_questions: [LINO] }],
    [
      'can draft nothing for it',
      '2027-04-26',
      { ...ANSWER, lines: [], open_questions: [{ ...LINO, impact: 'medium' as const }] },
    ],
    [
      'assumes there is none',
      '2027-05-10',
      {
        ...ANSWER,
        lines: [{ ...ANSWER.lines[0]!, assumptions: ['Assumes the panel is not asbestos'] }],
      },
    ],
  ])('is never priced where his words do not name it but Handy %s', async (_case, day, output) => {
    const found = await find(day, PANEL);
    await price(found, answering(output), `Said: ${PANEL}`);
    expect(await card(found.extraWorkId)).toEqual([{ reason: 'asbestos' }]);
    expect(await quoted(found.extraWorkId)).toEqual([{ quote_version_id: null }]);
  });

  const unsure: QuoteAgentOutput = {
    ...ANSWER,
    open_questions: [{ question: 'What is the panel made of?', impact: 'high', field: null }],
  };
  const answerHim = (found: { jobId: string; extraWorkId: string }, words: string) =>
    answerFoundQuestions(
      t.db,
      business,
      { jobId: found.jobId, byPartyId: handyman(), extraWorkId: found.extraWorkId, answers: [words] },
      NOW,
    );

  it('stops at his answers when they name it, however often they are sent', async () => {
    const found = await find('2027-03-22', '');
    await price(found, answering(unsure), `Said: ${PANEL}`);
    expect(await answerHim(found, ASBESTOS)).toMatchObject({ status: 'held' });
    expect(await answerHim(found, ASBESTOS)).toMatchObject({ status: 'held' });
    expect(await card(found.extraWorkId)).toEqual([{ reason: 'asbestos' }]);
  });

  it('is never priced when Handy first raises it after his answers, when it asks him nothing more', async () => {
    const found = await find('2027-05-17', '');
    await price(found, answering(unsure), `Said: ${PANEL}`);
    await answerHim(found, 'Some sort of grey board');
    const raised: QuoteAgentOutput = {
      ...ANSWER,
      open_questions: [{ question: 'Is the grey board asbestos?', impact: 'high', field: null }],
    };
    await price(found, answering(raised), `Said: ${PANEL}`, 2);
    expect(await card(found.extraWorkId)).toEqual([{ reason: 'asbestos' }]);
    expect(await quoted(found.extraWorkId)).toEqual([{ quote_version_id: null }]);
  });

  it('retells a card already up for a late price as asbestos', async () => {
    const found = await find('2027-04-12', '');
    await chaseFoundWork(t.db, business, { extraWorkId: found.extraWorkId, round: 0 }, NOW);
    await price(found, answering(ANSWER), `Said: ${PANEL} ${ASBESTOS}`);
    expect(await card(found.extraWorkId)).toEqual([{ reason: 'asbestos' }]);
  });

  it('tells him of both when he names gas and asbestos', async () => {
    const found = await find('2027-04-05', "There's a smell of gas at the flue, and the flue is asbestos.");
    expect(await card(found.extraWorkId)).toEqual([{ reason: 'gas' }]);
    expect(await reading(found.jobId)).toMatchObject({ gas: { safety: SAFETY_LINES.gas }, asbestos: true });
  });
});

// A replay's quote agent reads the knowledge base its desk reads: golden scenarios 116 and 162 replay
// October 2026 under a policy that ended on 31 Dec 2026.
describe('the knowledge base Handy prices extra work with', () => {
  it("is the one current on the day Handy prices it, not on the computer's date", async () => {
    await approveInsurance(t.db, business, GOLDEN_INSURANCE_POLICY, NOW);
    const found = await find('2027-05-24');
    vi.setSystemTime(new Date('2027-01-04T09:00:00Z'));
    onTestFinished(() => void vi.setSystemTime(NOW));
    const client = answering(ANSWER);
    expect(await price(found, client, VIDEO_READ)).toBe('priced');
    expect(client.calls[0]?.system).toContain(`- Are you insured? ${GOLDEN_INSURANCE_WORDS}`);
  });
});

/**
 * HAO-2059 part voice-only: a voice note of up to three minutes stands where a video would. The
 * reader turns it into the words a video's speech gives, so pricing is one path; gas and asbestos go
 * to Ben with no price; the reading is kept on the job's case file with its audio seconds.
 */
describe('a voice note of found work', () => {
  const SAID = 'Said: the back bedroom curtain rail has come off the wall, it needs refixing.';
  const readAs =
    (words: string, seen: DescribeCall[] = []) =>
    async (input: DescribeCall) => {
      seen.push(input);
      return {
        ok: true as const,
        description: input.kind === 'image' ? PHOTO_READ : words,
        confidence: 'high' as const,
        model: 'gemini-3.6-flash',
        usage: { inputTokens: 900, outputTokens: 60 },
        durationMs: 1_800,
        route: 'gateway' as const,
        ...(input.kind === 'audio' ? { audioSeconds: input.audioSeconds } : {}),
      };
    };
  const priceVia = (
    found: { extraWorkId: string },
    client: FakeModelClient,
    read: ReturnType<typeof readAs>,
  ) =>
    priceFoundWorkJob(t.db, business, { extraWorkId: found.extraWorkId, round: 0 }, NOW, {
      quoteAgent: { client, vroom: null, now: () => NOW },
      describe: read,
      gate: { providers, now: () => NOW },
    });

  it('gives the pricing agent the same input as a video of the same words', async () => {
    const video = await find('2027-06-07', FIND, 'video');
    const voice = await find('2027-06-14', FIND, 'voice');
    const byVideo = answering(ANSWER);
    const byVoice = answering(ANSWER);
    const seen: DescribeCall[] = [];
    expect(await priceVia(video, byVideo, readAs(SAID))).toBe('priced');
    expect(await priceVia(voice, byVoice, readAs(SAID, seen))).toBe('priced');
    expect(byVoice.calls[0]!.user).toBe(byVideo.calls[0]!.user);
    expect(seen.map((call) => [call.kind, call.purpose, call.audioSeconds])).toEqual([
      ['audio', 'found_work', VOICE_SECONDS],
      ['image', undefined, undefined],
    ]);
    expect(await t.admin('select video_words from extra_work where id = $1', [voice.extraWorkId])).toEqual([
      { video_words: SAID },
    ]);
    expect(await reading(voice.jobId)).toMatchObject({ status: 'checking', hasVoice: true, hasVideo: false });
  });

  it.each([
    ['gas', '2027-06-21', 'Said: the boiler keeps cutting out and there is a smell of gas round the pipe.'],
    ['asbestos', '2027-06-28', 'Said: the ceiling panel looks like old asbestos board to me.'],
  ] as const)(
    'is never priced when it names %s: Ben is told and there is no price',
    async (reason, day, said) => {
      const found = await find(day, '', 'voice');
      const client = answering(ANSWER);
      const before = toBen().length;
      expect(await priceVia(found, client, readAs(said))).toBe('held');
      expect(client.calls).toHaveLength(0);
      expect(toBen()).toHaveLength(before + 1);
      expect(await card(found.extraWorkId)).toEqual([{ reason }]);
      expect(await quoted(found.extraWorkId)).toEqual([{ quote_version_id: null }]);
    },
  );

  it('keeps the reader’s model call on the job’s case file with its audio seconds', async () => {
    const found = await find('2027-07-05', FIND, 'voice');
    const inbound = await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: 'whatsapp:+447700900642',
        to: `whatsapp:${business.businessPhone}`,
        body: 'Curtain rails',
        providerMessageId: randomUUID(),
      },
      { now: () => NOW },
    );
    if (inbound.outcome !== 'recorded') throw new Error(inbound.outcome);
    await withBusiness(t.db, business, async (scope) => {
      const { file } = openConversation(
        { personId: inbound.partyId, address: '+447700900642', text: 'Curtain rails', at: NOW.toISOString() },
        { now: () => NOW, newId: () => randomUUID() },
      );
      await createCaseFile(scope, {
        file,
        conversationId: inbound.conversationId,
        partyId: inbound.partyId,
        jobId: found.jobId,
        by: TEST,
      });
    });
    await priceVia(found, answering(ANSWER), readAs(SAID));
    const held = await withBusiness(t.db, business, (scope) => caseFileOfJob(scope, found.jobId));
    const runs = held!.file.runs ?? [];
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ kind: 'found_work_read', turnId: null });
    expect(runs[0]!.calls).toEqual([
      expect.objectContaining({
        role: 'vision',
        model: 'gemini-3.6-flash',
        inputTokens: 900,
        outputTokens: 60,
        audioSeconds: VOICE_SECONDS,
        route: 'gateway',
      }),
    ]);
  });
});
