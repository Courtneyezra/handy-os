/**
 * Intent: the approved manual quote plan's second change. "For the same conversation, the draft Ben
 * gets matches the one Handy would send by itself", and "asking for a draft sends nothing and saves
 * no quote". Ben's draft is priced by the desk's own preview, Handy's by the worker's quoting lane,
 * from one invented conversation and the same scripted model answers. No network.
 */
import { randomUUID } from 'node:crypto';
import {
  FakeModelClient,
  QUOTE_AGENT_SYSTEM,
  readIntakeLines,
  type QuoteAgentOutput,
} from '@handy-os/agents';
import { ensureConversation } from '@handy-os/comms';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { caseFileOfJob, createCaseFile, recordFact } from '@handy-os/desk';
import {
  approveInsurance,
  GOLDEN_INSURANCE_POLICY,
  GOLDEN_INSURANCE_WORDS,
  openConversation,
} from '@handy-os/desk/testing';
import { draftQuoteForOperator, fillQuoteJobsForOperator, manualQuoteVisit } from '@handy-os/orchestration';
import { addTestHandyman, addTestJob, milesNorth } from '@handy-os/orchestration/testing';
import { loadQuoteForJob, loadQuoteVersion, previewManualQuote } from '@handy-os/quoting';
import { createFakeModel, createFakeRunner } from '@handy-os/quoting/testing';
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import { draftScopedQuote } from './quote-draft';

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  await addTestHandyman(t.db, business, { skills: ['desk-draft'], radiusMiles: 15, now: NOW });
}, 120_000);
afterAll(() => t.close());

const NOW = new Date('2026-11-04T10:00:00Z');
const MESSAGE =
  'Hi, the back door has dropped and catches at the bottom. Could you also put up two shelves in the alcove? The wall is brick.';

const INTAKE = {
  lines: [
    {
      title: 'Rehang the back door',
      category: 'door_fitting',
      qty: 1,
      detail: 'It has dropped and catches at the bottom',
      assumptions: ['The frame is sound'],
      notIncluded: [],
    },
    {
      title: 'Put up two shelves in the alcove',
      category: 'shelving',
      qty: 2,
      detail: 'Brick wall',
      assumptions: [],
      notIncluded: ['Painting'],
    },
  ],
  missing: [],
};

const line = (over: Partial<QuoteAgentOutput['lines'][number]>): QuoteAgentOutput['lines'][number] => ({
  line_key: null,
  description: '',
  hours: 1,
  category: null,
  materials: [],
  confidence: 0.9,
  assumptions: [],
  not_included: [],
  ...over,
});

const DRAFT: QuoteAgentOutput = {
  lines: [
    line({
      line_key: 'line_1',
      description: 'Rehang the back door so it closes freely',
      hours: 1.5,
      category: 'door_fitting',
      assumptions: ['The frame is sound'],
      scope_steps: ['Take the door off', 'Reset the hinges', 'Check it closes'],
    }),
    line({
      line_key: 'line_2',
      description: 'Put up two shelves in the alcove',
      hours: 2,
      category: 'shelving',
      materials: [{ ref: 'sku:MAT-PLUGS-BROWN', quantity: 1 }],
      not_included: ['Painting'],
    }),
  ],
  open_questions: [],
  no_catalogue_match: [
    {
      line: 'Put up two shelves in the alcove',
      material: 'Shelf boards',
      quantity: 2,
      estimated_unit_cost_pence: 900,
    },
  ],
  explanation: 'The back door is rehung and two shelves go up in the alcove.',
  headline: 'Back door fixed, shelves up',
  job_top_line: 'Back door rehung and two alcove shelves put up',
};

/** The intake and the quote agent share a model role; the intake is asked about the thread. */
const model = (draft: () => unknown = () => DRAFT) =>
  new FakeModelClient({
    specialist: ({ user }) => (user.includes('Thread, oldest first') ? INTAKE : draft()),
  });

async function askedJob(text = MESSAGE, jobType = 'back door and shelves') {
  const customerPartyId = business.parties.customer;
  const jobId = await addTestJob(t.db, business, {
    customerPartyId,
    postcode: 'NG9 1AA',
    skills: ['desk-draft'],
    location: milesNorth(2),
    priced: false,
  });
  await withBusiness(t.db, business, async (scope) => {
    const by = systemActor('test');
    const { conversationId } = await ensureConversation(scope, customerPartyId, by);
    const { file, turn } = openConversation(
      { personId: customerPartyId, text, at: NOW.toISOString() },
      { now: () => NOW, newId: (prefix) => (prefix === 'case' ? randomUUID() : `${prefix}_${randomUUID()}`) },
    );
    // A conversation ready for Handy to quote by itself: the job and the postcode are on it.
    for (const [key, value] of [
      ['job_type', jobType],
      ['location', 'NG9 1AA'],
    ])
      recordFact(file, {
        key: key!,
        value: value!,
        source: { kind: 'thread', turnId: turn.id },
        by: 'scoping',
      });
    await createCaseFile(scope, { file, conversationId, partyId: customerPartyId, jobId, by });
  });
  return jobId;
}

const ask = (jobId: string, client: FakeModelClient) =>
  draftQuoteForOperator(
    t.db,
    business,
    { jobId, byPartyId: business.parties.operator },
    { client, vroom: null, now: () => NOW },
  );

/** Everything a quote, a send or a projection would leave behind. */
const written = async () => ({
  events: (await t.admin<{ n: string }>('select count(*) as n from events'))[0]!.n,
  queued: (await t.admin<{ n: string }>('select count(*) as n from queue.jobs'))[0]!.n,
});

it('drafts for Ben what Handy would draft by itself, and saves and sends nothing in asking', async () => {
  const jobId = await askedJob();
  const client = model();
  const before = await written();

  const draft = await ask(jobId, client);
  const preview = await previewManualQuote(t.db, business, {
    jobId,
    byPartyId: business.parties.operator,
    request: { jobs: draft.jobs, words: draft.words! },
    visit: await manualQuoteVisit(
      t.db,
      business,
      { jobId, minutes: draft.jobs.reduce((sum, job) => sum + job.minutes, 0) },
      { vroom: null },
      NOW,
    ),
  });

  expect(await written()).toEqual(before);
  expect(await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, jobId))).toBeNull();
  expect(draft.jobs.map(({ title, category, minutes }) => ({ title, category, minutes }))).toEqual([
    { title: 'Rehang the back door so it closes freely', category: 'door_fitting', minutes: 90 },
    { title: 'Put up two shelves in the alcove', category: 'shelving', minutes: 120 },
  ]);
  expect(draft.jobs[1]!.materials).toEqual([
    expect.objectContaining({ skuCode: 'MAT-PLUGS-BROWN', quantity: 1 }),
    expect.objectContaining({ name: 'Shelf boards', quantity: 2, unitCostPence: 900 }),
  ]);

  // Handy by itself: the desk's intake reads the conversation, then its quoting lane drafts.
  const file = (await withBusiness(t.db, business, (scope) => caseFileOfJob(scope, jobId)))!.file;
  const read = await readIntakeLines(structuredClone(file), file.turns[0]!, file.parties[0]!, client);
  if ('error' in read) throw new Error(read.error);
  const own = await draftScopedQuote(
    t.db,
    business,
    { jobId, caseFile: file, lines: read.lines },
    {
      llm: createFakeModel(),
      runner: createFakeRunner(async () => {}),
      quoteAgent: { client, vroom: null, now: () => NOW },
    },
  );
  const stored = (await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, own.versionId)))!;

  // The quote agent was told the same both times: the intake's call first, then one draft each.
  const [intake, forBen, , byItself] = client.calls;
  expect(intake!.user).toContain(MESSAGE);
  expect(forBen!.user).toBe(byItself!.user);
  expect(forBen!.system).toBe(byItself!.system);
  expect(preview.jobs.map(({ title, minutes, amountPence }) => ({ title, minutes, amountPence }))).toEqual(
    stored.lines.map((one) => ({ title: one.description, minutes: one.minutes, amountPence: one.linePence })),
  );
  expect(preview.totalPence).toBe(stored.totalPence);
  expect(preview.depositPence).toBe(stored.depositPence);
  expect(stored.messaging).toMatchObject({
    contextualHeadline: preview.headline,
    jobTopLine: draft.words!.jobTopLine,
    proposalSummary: draft.words!.summary,
  });
});

// Intent: Handy does not price gas work, so nothing Ben or the customer reads speaks of a gas line that was left out.
it('words the draft for the work kept when the model also drafted a gas line', async () => {
  const jobId = await askedJob();
  const gasDraft = (lines: QuoteAgentOutput['lines']) => () => ({
    ...DRAFT,
    lines,
    explanation: 'The back door is rehung, the shelves go up and we will service the boiler.',
    headline: 'Door fixed and boiler serviced',
    job_top_line: 'Door rehung, shelves up and boiler serviced',
  });
  const boiler = line({ line_key: 'line_3', description: 'Service the gas boiler', hours: 1 });
  const draft = await ask(jobId, model(gasDraft([...DRAFT.lines, boiler])));
  // The shelves stay on the quote with their own parts, and the boiler is the only work left out.
  expect(draft.jobs.map((job) => job.title)).toEqual([
    'Rehang the back door so it closes freely',
    'Put up two shelves in the alcove',
  ]);
  expect(draft.jobs[0]!.materials).toEqual([]);
  expect(draft.jobs[1]!.materials).toContainEqual(expect.objectContaining({ name: 'Shelf boards' }));
  expect(draft.notes.map((note) => note.text)).toContain('Handy does not price gas work. Check these jobs.');
  expect(draft.words).toEqual({
    headline: 'Rehang the back door so it closes freely',
    jobTopLine: 'Rehang the back door so it closes freely; Put up two shelves in the alcove',
    summary: 'The work: Rehang the back door so it closes freely; Put up two shelves in the alcove.',
  });
  // A draft that leaves the shelves out for a boiler is refused, never priced with the boiler as a spare line.
  await expect(ask(jobId, model(gasDraft([DRAFT.lines[0]!, boiler])))).rejects.toThrow(
    'Handy could not answer. Try again.',
  );
});

it('tells Ben when Handy cannot answer, and leaves the job as it was', async () => {
  const jobId = await askedJob();
  const before = await written();
  await expect(
    ask(
      jobId,
      model(() => ({ error: 'the provider is down' })),
    ),
  ).rejects.toThrow('Handy could not answer. Try again.');
  expect(await written()).toEqual(before);
});

// The captain, 6 Dec 2026: "price both" for any either-or the customer asks about, so no step may
// drop one side. The reading keeps the ask on the line, and the draft is asked again until it has the pair.
it('prices both ways when the customer asked for both, though the first draft priced one', async () => {
  const text = 'Could you price me a bath panel in plastic or in tiles? I will take one.';
  const jobId = await askedJob(text, 'bath panel');
  const plastic = line({
    line_key: 'line_1',
    description: 'Fit a plastic bath panel',
    hours: 1,
    category: 'carpentry',
  });
  const tiled = line({
    description: 'Fit a tiled bath panel',
    hours: 3,
    category: 'carpentry',
    instead_of: 'Fit a plastic bath panel',
  });
  const client = new FakeModelClient({
    specialist: ({ user }) =>
      user.includes('Thread, oldest first')
        ? {
            lines: [
              {
                title: 'Fit a plastic bath panel',
                category: 'carpentry',
                qty: 1,
                detail: null,
                assumptions: [],
                notIncluded: [],
                priceBoth: 'tiled bath panel',
              },
            ],
            missing: [],
          }
        : {
            ...DRAFT,
            lines: user.includes('asked for the price of both ways') ? [plastic, tiled] : [plastic],
          },
  });

  const file = (await withBusiness(t.db, business, (scope) => caseFileOfJob(scope, jobId)))!.file;
  const read = await readIntakeLines(structuredClone(file), file.turns[0]!, file.parties[0]!, client);
  if ('error' in read) throw new Error(read.error);
  const own = await draftScopedQuote(
    t.db,
    business,
    { jobId, caseFile: file, lines: read.lines },
    {
      llm: createFakeModel(),
      runner: createFakeRunner(async () => {}),
      quoteAgent: { client, vroom: null, now: () => NOW },
    },
  );
  const stored = (await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, own.versionId)))!;

  expect(client.calls.at(-1)!.user).toContain('asked for the price of both ways: tiled bath panel');
  expect(stored.lines.map((one) => one.description)).toEqual(['Fit a plastic bath panel']);
  expect(stored.alternatives.map((one) => [one.description, one.eitherOr])).toEqual([
    ['Fit a tiled bath panel', stored.lines[0]!.eitherOr],
  ]);
});

// Intent: Ben's draft is told what Handy's own draft is told. A replay of golden scenarios 116 and 162
// sits inside a policy that ended on 31 Dec 2026, so each reads the knowledge base on the desk's day.
it("reads the knowledge base current on the desk's day, not the computer's, for the draft and the jobs Handy fills in", async () => {
  await approveInsurance(t.db, business, GOLDEN_INSURANCE_POLICY, NOW);
  const jobId = await askedJob();
  vi.useFakeTimers({ toFake: ['Date'] });
  onTestFinished(() => void vi.useRealTimers());
  vi.setSystemTime(new Date('2027-01-04T09:00:00Z'));
  const client = model();
  await ask(jobId, client);
  await fillQuoteJobsForOperator(
    t.db,
    business,
    { jobId, byPartyId: business.parties.operator, words: 'Rehang the back door', listed: [] },
    { client, vroom: null, now: () => NOW },
  );
  const drafting = client.calls.filter((call) => call.system.startsWith(QUOTE_AGENT_SYSTEM));
  expect(drafting).toHaveLength(2);
  for (const call of drafting) expect(call.system).toContain(`- Are you insured? ${GOLDEN_INSURANCE_WORDS}`);
});
