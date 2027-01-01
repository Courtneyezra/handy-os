/**
 * The worker's draft of a scoped job, through the one price writer. A fake model and a scripted
 * estimator; an embedded Postgres. The other business cannot read the version.
 */
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { DEFAULT_SKU_AUTO_SEND_POLICY, setSkuAutoSendPolicy } from '@handy-os/desk';
import { approveInsurance, GOLDEN_INSURANCE_POLICY, GOLDEN_INSURANCE_WORDS } from '@handy-os/desk/testing';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { FakeModelClient, QUOTE_AGENT_SYSTEM } from '@handy-os/agents';
import type { IntakeLine } from '@handy-os/quoting';
import {
  loadManualStanding,
  loadQuoteVersion,
  manualQuoteJobsOf,
  previewManualQuote,
  priorAttempt,
  setQuotingSetting,
  startManualQuote,
} from '@handy-os/quoting';
import { createFakeModel, createFakeRunner, draftUnsent } from '@handy-os/quoting/testing';
import { draftWithQuoteAgent } from './quote-agent-lane';
import { draftScopedQuote, storedScopedQuote } from './quote-draft';

const TEST = systemActor('test');
let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

async function newJob(
  business: SeededBusiness,
  customerPartyId = business.parties.customer,
): Promise<string> {
  return withBusiness(t.db, business, async (scope) => {
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Tap and shelves',
      requestedByPartyId: customerPartyId,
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
      customerPartyId,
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

const intake: IntakeLine[] = [
  {
    lineId: 'line_1',
    title: 'Fix the dripping kitchen tap',
    category: 'plumbing_minor',
    assumptions: ['isolation valve works'],
  },
  { lineId: 'line_2', title: 'Put up three shelves', category: 'shelving' },
];

describe('the worker drafts a scoped job', () => {
  it.each([false, true])(
    'keeps the configured quote agent for an assigned catalogue job with auto enabled=%s',
    async (enabled) => {
      await withBusiness(t.db, seeded.first, async (scope) => {
        await setQuotingSetting(scope, 'quoting.drafter', 'quote_agent', TEST);
        await setSkuAutoSendPolicy(scope, { ...DEFAULT_SKU_AUTO_SEND_POLICY, enabled }, TEST);
      });
      const jobId = await newJob(seeded.first);
      const client = new FakeModelClient({
        specialist: () => ({
          lines: [
            {
              line_key: 'line_1',
              description: 'Replace a tap cartridge',
              hours: 1,
              materials: [],
              confidence: 0.9,
              category: 'plumbing_minor',
              not_included: [],
              assumptions: [],
            },
          ],
          open_questions: [],
          no_catalogue_match: [],
          explanation: 'Replace the cartridge.',
        }),
      });
      const drafted = await draftScopedQuote(
        t.db,
        seeded.first,
        {
          jobId,
          lines: [{ lineId: 'line_1', title: 'Replace a tap cartridge', category: 'plumbing_minor' }],
        },
        {
          llm: createFakeModel(),
          runner: createFakeRunner(async () => {}),
          quoteAgent: { client },
        },
      );
      expect(client.calls.length).toBeGreaterThan(0);
      const view = await withBusiness(t.db, seeded.first, (scope) =>
        loadQuoteVersion(scope, drafted.versionId),
      );
      expect(view?.createdBy).toBe('agent:quote-agent');
    },
  );

  it('stores a draft the pricing engine priced, and the other business cannot read it', async () => {
    const jobId = await newJob(seeded.first);
    const drafted = await draftScopedQuote(
      t.db,
      seeded.first,
      { jobId, lines: intake },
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
    expect(drafted.created).toBe(true);
    expect(drafted.estimatorFailed).toBeNull();
    const view = await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, drafted.versionId),
    );
    expect(view).toMatchObject({
      status: 'approved',
      createdBy: 'agent:pricing-engine',
      jobId,
    });
    expect(view?.lines[0]).toMatchObject({
      aiMinutes: 60,
      materials: [expect.objectContaining({ skuCode: 'MAT-TAP-CART-35' })],
    });
    expect(view?.pricing).toMatchObject({
      estimate: {
        lines: [
          expect.objectContaining({ lineKey: 'line_1', modelMinutes: 60, timeSource: 'model' }),
          expect.objectContaining({ lineKey: 'line_2', modelMinutes: 90, timeSource: 'model' }),
        ],
      },
    });
    const hidden = await withBusiness(t.db, seeded.second, (scope) =>
      loadQuoteVersion(scope, drafted.versionId),
    );
    expect(hidden).toBeNull();
  });
  // The founder's pricing decisions of November 2026, from the intake's lines to the stored version:
  // a visit with a TV mount is at least £120, its cable work still on top on its own line, and six chairs are six chairs' time.
  it('stores one TV line with its cables on top and counted chairs at their time each, and tells a redraft the count', async () => {
    await withBusiness(t.db, seeded.first, (scope) =>
      setQuotingSetting(scope, 'quoting.drafter', 'quote_agent', TEST),
    );
    const jobId = await newJob(seeded.first);
    const answered = (line_key: string, description: string, category: string, hours: number) => ({
      line_key,
      description,
      category,
      hours,
      materials: [],
      confidence: 0.9,
      not_included: [],
      assumptions: [],
    });
    const drafted = await draftScopedQuote(
      t.db,
      seeded.first,
      {
        jobId,
        lines: [
          { lineId: 'line_1', title: 'Wall mount a 55in TV', category: 'tv_mounting' },
          {
            lineId: 'line_2',
            title: 'Hide the TV cables',
            category: 'general_fixing',
            reviewNote: 'added from the thread, check first',
          },
          { lineId: 'line_3', title: 'Assemble dining chairs', category: 'flat_pack', quantity: 6 },
        ],
      },
      {
        llm: createFakeModel(),
        runner: createFakeRunner(async () => {}),
        quoteAgent: {
          client: new FakeModelClient({
            specialist: () => ({
              lines: [
                answered('line_1', 'Wall mount a 55in TV', 'tv_mounting', 1),
                answered('line_2', 'Hide the TV cables', 'general_fixing', 0.5),
                { ...answered('line_3', 'Assemble dining chairs', 'flat_pack', 1), minutes_each: 22 },
              ],
              open_questions: [],
              no_catalogue_match: [],
              explanation: 'We will mount your TV and build your chairs.',
            }),
          }),
        },
      },
    );
    const view = await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, drafted.versionId),
    );
    // The visit's labour is above its highest minimum (TV's £120), so nothing is raised: the mount's
    // hour at £67 is £67 and the cables' half hour is £33.50 on top; 132 minutes at £60 is £132. The
    // job's rounding to whole pounds, 50p up, lands on the chairs.
    expect(view?.lines.map((l) => [l.description, l.minutes, l.unitCount, l.linePence])).toEqual([
      ['Wall mount a 55in TV; hide the TV cables', 90, null, 10_050],
      ['Assemble dining chairs', 132, 6, 13_250],
    ]);
    expect(view?.totalPence).toBe(23_300);
    // What the intake asked the handyman to check on the folded line stays with the TV line.
    expect(view?.lines[0]).toMatchObject({
      checkThis: true,
      checkReason: 'added from the thread, check first',
    });
    const prior = await withBusiness(t.db, seeded.first, (scope) => priorAttempt(scope, jobId));
    expect(prior?.lines.map((l) => [l.quantity, l.extraMinutes])).toEqual([
      [null, 30],
      [6, undefined],
    ]);
  });

  // Intent: the skills the intake filed each line to stay with that work when the draft is stored,
  // whether the quote agent wrote it, the pricing engine did, or the agent failed and the engine took over.
  describe('the skills a line was filed to', () => {
    const filed: IntakeLine[] = [
      {
        lineId: 'line_1',
        title: 'Fix the dripping kitchen tap',
        category: 'plumbing_minor',
        subcategories: ['taps'],
      },
      { lineId: 'line_2', title: 'Put up three shelves', category: 'shelving', subcategories: ['shelves'] },
    ];
    const storedVersion = (versionId: string) =>
      withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, versionId));
    const storedFiling = async (versionId: string) =>
      (await storedVersion(versionId))!.lines.map(
        (l) => [l.lineKey, l.description, l.category, l.subcategories] as const,
      );
    const answer = (...lines: [key: string, words: string, category: string, subcategory?: string][]) => ({
      lines: lines.map(([line_key, description, category, subcategory]) => ({
        line_key,
        description,
        hours: 1,
        materials: [],
        confidence: 0.9,
        category,
        ...(subcategory ? { subcategory } : {}),
        not_included: [],
        assumptions: [],
      })),
      open_questions: [],
      no_catalogue_match: [],
      explanation: 'The work.',
    });
    const engine = () => ({
      llm: createFakeModel({ priceFor: () => 9_000 }),
      runner: createFakeRunner(async (call) => {
        await call('submit_build', {
          lines: [
            { lineIndex: 0, time: { minutes: 60, confidence: 'high' } },
            { lineIndex: 1, time: { minutes: 90, confidence: 'medium' } },
          ],
        });
      }),
      retryDelayMs: 0,
    });

    it('stay with the work through the pricing engine', async () => {
      const jobId = await newJob(seeded.first);
      const drafted = await draftScopedQuote(t.db, seeded.first, { jobId, lines: filed }, engine());
      expect((await storedVersion(drafted.versionId))!.createdBy).toBe('agent:pricing-engine');
      expect(await storedFiling(drafted.versionId)).toEqual([
        ['line_1', 'Fix the dripping kitchen tap', 'plumbing_minor', ['taps']],
        ['line_2', 'Put up three shelves', 'shelving', ['shelves']],
      ]);
    });

    it('stay with the work when the agent returns no draft and the engine takes over', async () => {
      await withBusiness(t.db, seeded.first, (scope) =>
        setQuotingSetting(scope, 'quoting.drafter', 'quote_agent', TEST),
      );
      const jobId = await newJob(seeded.first);
      const client = new FakeModelClient({ specialist: () => answer() });
      const drafted = await draftScopedQuote(
        t.db,
        seeded.first,
        { jobId, lines: filed },
        { ...engine(), quoteAgent: { client } },
      );
      expect(client.calls.length).toBeGreaterThan(0);
      expect((await storedVersion(drafted.versionId))!.createdBy).toBe('agent:pricing-engine');
      expect(await storedFiling(drafted.versionId)).toEqual([
        ['line_1', 'Fix the dripping kitchen tap', 'plumbing_minor', ['taps']],
        ['line_2', 'Put up three shelves', 'shelving', ['shelves']],
      ]);
    });

    const agentOnly = (reply: ReturnType<typeof answer>) => ({
      llm: createFakeModel(),
      runner: createFakeRunner(async () => {}),
      quoteAgent: { client: new FakeModelClient({ specialist: () => reply }) },
    });
    const viaAgent = async (
      reply: ReturnType<typeof answer>,
      jobId?: string,
      reprice?: string,
      lines: IntakeLine[] = filed,
    ) => {
      await withBusiness(t.db, seeded.first, (scope) =>
        setQuotingSetting(scope, 'quoting.drafter', 'quote_agent', TEST),
      );
      const job = jobId ?? (await newJob(seeded.first));
      const drafted = await draftScopedQuote(
        t.db,
        seeded.first,
        { jobId: job, lines, ...(reprice ? { reprice: { sourceVersionId: reprice } } : {}) },
        agentOnly(reply),
      );
      expect((await storedVersion(drafted.versionId))!.createdBy).toBe('agent:quote-agent');
      return { jobId: job, versionId: drafted.versionId, stored: await storedFiling(drafted.versionId) };
    };

    it('stay with each line by its key when the agent answers in another order, and refuse a skill of another trade', async () => {
      // A light fitting is not a plumbing skill, so it cannot be the tap's: the intake's own filing stands.
      const { stored } = await viaAgent(
        answer(
          ['line_2', 'Put up three shelves', 'shelving', 'shelves'],
          ['line_1', 'Fix the dripping kitchen tap', 'plumbing_minor', 'light_fittings'],
        ),
      );
      expect(stored).toContainEqual(['line_1', 'Fix the dripping kitchen tap', 'plumbing_minor', ['taps']]);
      expect(stored).toContainEqual(['line_2', 'Put up three shelves', 'shelving', ['shelves']]);
    });

    it('stay with each line through a reversed replacement and a desk edit of it', async () => {
      const first = await viaAgent(
        answer(
          ['line_1', 'Fix the dripping kitchen tap', 'plumbing_minor', 'taps'],
          ['line_2', 'Put up three shelves', 'shelving', 'shelves'],
        ),
      );
      expect(first.stored).toEqual([
        ['line_1', 'Fix the dripping kitchen tap', 'plumbing_minor', ['taps']],
        ['line_2', 'Put up three shelves', 'shelving', ['shelves']],
      ]);
      // The replacement lists the shelves first, offers the tap a light fitting's skill, and takes more
      // time on each line so it is a new version. A re-price must keep the standing keys, so they stand.
      const reply = answer(
        ['line_2', 'Put up three shelves', 'shelving', 'shelves'],
        ['line_1', 'Fix the dripping kitchen tap', 'plumbing_minor', 'light_fittings'],
      );
      const second = await viaAgent(
        { ...reply, lines: reply.lines.map((line) => ({ ...line, hours: 2 })) },
        first.jobId,
        first.versionId,
        [filed[1]!, filed[0]!],
      );
      expect(second.versionId).not.toBe(first.versionId);
      expect(second.stored).toEqual([
        ['line_2', 'Put up three shelves', 'shelving', ['shelves']],
        ['line_1', 'Fix the dripping kitchen tap', 'plumbing_minor', ['taps']],
      ]);

      // Ben lengthens the shelves on the desk and sends: the version is new, the keys, work and skills stand.
      const sent = await withBusiness(t.db, seeded.first, async (scope) => {
        const standing = (await loadManualStanding(scope, first.jobId))!;
        return manualQuoteJobsOf(standing.version!);
      }).then(async (form) => {
        const request = {
          jobs: form.map((job, i) => (i === 0 ? { ...job, minutes: job.minutes + 30 } : job)),
        };
        const args = { jobId: first.jobId, byPartyId: seeded.first.parties.operator, request };
        const preview = await previewManualQuote(t.db, seeded.first, args);
        return startManualQuote(t.db, seeded.first, { ...args, previewKey: preview.previewKey });
      });
      expect(sent.versionId).not.toBe(second.versionId);
      expect(await storedFiling(sent.versionId)).toEqual(second.stored);
    });

    it('give the whole category, never another trade’s skill, to a line the agent renumbers', async () => {
      const { stored } = await viaAgent(
        answer(
          ['x_1', 'Put up three shelves', 'shelving', 'shelves'],
          ['x_2', 'Fix the dripping kitchen tap', 'plumbing_minor', 'light_fittings'],
        ),
      );
      expect(stored.map(([, words, category, skills]) => [words, category, skills])).toEqual(
        expect.arrayContaining([
          ['Fix the dripping kitchen tap', 'plumbing_minor', []],
          ['Put up three shelves', 'shelving', ['shelves']],
        ]),
      );
    });
  });

  it.each([true, false])('keeps quote receipts and review notes with in-memory case %s', async (inMemory) => {
    const { openConversation } = await import('@handy-os/desk/testing');
    const { createCaseFile, caseFileOfJob, saveCaseFile, setStaffPicture } = await import('@handy-os/desk');
    const { file } = openConversation(
      { personId: seeded.first.parties.customer, text: 'Please repair my tap.' },
      { newId: () => randomUUID() },
    );
    const jobId = await newJob(seeded.first);
    const heldBeforeDraft = await withBusiness(t.db, seeded.first, (scope) =>
      createCaseFile(scope, {
        file,
        conversationId: seeded.first.conversationId,
        partyId: seeded.first.parties.customer,
        jobId,
        by: TEST,
      }),
    );
    const stale = structuredClone(heldBeforeDraft);
    setStaffPicture(file, { dimension: 'detail', value: 'concise', basis: 'staff_set' });
    if (!inMemory)
      await withBusiness(t.db, seeded.first, (scope) =>
        saveCaseFile(scope, { ...heldBeforeDraft, file }, { by: TEST }),
      );
    const reviewNote = 'The desk read possibly excluded work; the assigned handyman must decide';
    const client = new FakeModelClient({
      specialist: () => ({
        lines: [
          {
            line_key: 'line_1',
            description: 'Fix the dripping kitchen tap',
            hours: 1,
            materials: [],
            confidence: 0.9,
            category: 'plumbing_minor',
            not_included: [],
            assumptions: [],
          },
        ],
        open_questions: [],
        no_catalogue_match: [],
        explanation: 'Repair the kitchen tap.',
      }),
    });
    const drafted = await draftWithQuoteAgent(
      t.db,
      seeded.first,
      {
        jobId,
        ...(inMemory ? { caseFile: file } : {}),
        intakeLines: [{ lineKey: 'line_1', title: 'Fix the dripping kitchen tap', reviewNote }],
      },
      { client },
    );
    expect(drafted.drafted).not.toBeNull();
    const recorded = (await withBusiness(t.db, seeded.first, (scope) => caseFileOfJob(scope, jobId)))!.file;
    expect(recorded.context?.presentations).toEqual([
      expect.objectContaining({
        purpose: 'quote',
        sourceTurnId: file.turns.at(-1)!.id,
        quoteVersionId: drafted.drafted!.versionId,
        directives: expect.objectContaining({ detail: 'concise' }),
      }),
    ]);
    const view = await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, drafted.drafted!.versionId),
    );
    expect(view!.lines[0]).toMatchObject({ checkThis: true, checkReason: reviewNote });
    expect(
      [
        view!.lines[0]!.description,
        ...(view!.lines[0]!.assumptions as string[]),
        ...(view!.lines[0]!.notIncluded as string[]),
      ].join(' '),
    ).not.toContain(reviewNote);
    expect(client.calls.every((call) => !call.user.includes(reviewNote))).toBe(true);
    {
      const original = structuredClone(recorded.context!.presentations);
      expect(recorded.context!.picture!.evidence).toEqual(
        expect.arrayContaining(file.context!.picture!.evidence),
      );
      if (inMemory) {
        await withBusiness(t.db, seeded.first, (scope) => saveCaseFile(scope, stale, { by: TEST }));
        expect(stale.file.context!.presentations).toEqual(original);
      }

      await withBusiness(t.db, seeded.first, async (scope) => {
        const held = (await caseFileOfJob(scope, jobId))!;
        setStaffPicture(held.file, { dimension: 'detail', value: 'detailed', basis: 'staff_set' });
        await saveCaseFile(scope, held, { by: TEST });
      });
      const retryFile = structuredClone(file);
      retryFile.context!.presentations = [];
      setStaffPicture(retryFile, { dimension: 'detail', value: 'detailed', basis: 'staff_set' });
      const recovered = await storedScopedQuote(t.db, seeded.first, { jobId, caseFile: retryFile });
      expect(recovered!.versionId).toBe(drafted.drafted!.versionId);
      expect(retryFile.context!.presentations).toEqual(original);
      retryFile.context!.presentations = [];
      const retried = await draftWithQuoteAgent(
        t.db,
        seeded.first,
        {
          jobId,
          ...(inMemory ? { caseFile: retryFile } : {}),
          intakeLines: [{ lineKey: 'line_1', title: 'Fix the dripping kitchen tap' }],
        },
        { client },
      );
      expect(retried.drafted).toMatchObject({ versionId: drafted.drafted!.versionId, created: false });
      const current = await withBusiness(t.db, seeded.first, (scope) => caseFileOfJob(scope, jobId));
      expect(current!.file.context!.presentations).toEqual(original);
      if (inMemory) expect(retryFile.context!.presentations).toEqual(original);
    }
  });

  it('refuses an engine fallback when a gate redraft fails', async () => {
    const jobId = await newJob(seeded.first);
    const deps = {
      llm: createFakeModel({ priceFor: () => 9_000 }),
      runner: createFakeRunner(async () => {}),
      retryDelayMs: 0,
    };
    const first = await draftScopedQuote(t.db, seeded.first, { jobId, lines: intake }, deps);
    await withBusiness(t.db, seeded.first, (scope) =>
      setQuotingSetting(scope, 'quoting.drafter', 'quote_agent', TEST),
    );
    const client = new FakeModelClient({
      specialist: () => {
        throw new Error('quote agent unavailable');
      },
    });
    await expect(
      draftScopedQuote(
        t.db,
        seeded.first,
        { jobId, lines: intake, gate: { redraftOf: first.versionId, answers: [] } },
        { ...deps, quoteAgent: { client } },
      ),
    ).rejects.toThrow('the quote agent did not produce a replacement draft');
    const stored = await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, first.versionId),
    );
    expect(stored?.status).toBe('approved');
  });

  // The goal: "A drafted quote never silently loses a piece of work the intake read from the
  // conversation". A quote agent that answers with the tap alone, asked twice, drafts nothing, and the
  // engine prices every job the customer described.
  it('prices every job the customer described when the quote agent leaves one out twice', async () => {
    await withBusiness(t.db, seeded.first, (scope) =>
      setQuotingSetting(scope, 'quoting.drafter', 'quote_agent', TEST),
    );
    const jobId = await newJob(seeded.first);
    const client = new FakeModelClient({
      specialist: () => ({
        lines: [
          {
            line_key: 'line_1',
            description: 'Replace kitchen tap cartridge',
            hours: 1,
            materials: [],
            confidence: 0.9,
            category: 'plumbing_minor',
            not_included: [],
            assumptions: [],
          },
        ],
        open_questions: [],
        no_catalogue_match: [],
        explanation: 'We will fix your dripping kitchen tap and put up your three shelves.',
      }),
    });
    const drafted = await draftScopedQuote(
      t.db,
      seeded.first,
      { jobId, lines: intake },
      {
        llm: createFakeModel(),
        runner: createFakeRunner(async () => {}),
        retryDelayMs: 0,
        quoteAgent: { client },
      },
    );
    expect(client.calls).toHaveLength(2);
    const view = await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, drafted.versionId),
    );
    expect(view?.createdBy).toBe('agent:pricing-engine');
    expect(view?.lines.map((line) => line.lineKey)).toEqual(['line_1', 'line_2']);
  });
});

it.each([
  [
    'Actually, two blinds. One is into tiles. Please update the quote.',
    'Fit two blinds',
    'One blind is into tiles',
  ],
  [
    'Please remove the blind fitting from the quote and replace it with tap repair.',
    'Repair kitchen tap',
    'Replace all blind fitting with tap repair',
  ],
  ['Please withdraw all the work from the quote.', null, null],
])(
  'invalidates the authoritative scope while preserving quote history: %s',
  async (correction, title, detail) => {
    const { openConversation } = await import('@handy-os/desk/testing');
    const { recordFact, appendTurn, projectEnquiry } = await import('@handy-os/desk');
    const { approveOrEditQuote, loadQuoteForJob, reviewQuoteScope } = await import('@handy-os/quoting');
    const { file, turn } = openConversation(
      { personId: seeded.first.parties.customer, text: 'Please quote for one blind fitted. NG1 1AA.' },
      { newId: () => randomUUID() },
    );
    for (const [key, value] of [
      ['job_type', 'Fit one blind'],
      ['location', 'NG1 1AA'],
    ])
      recordFact(file, {
        key: key!,
        value: value!,
        source: { kind: 'thread', turnId: turn.id },
        by: 'scoping',
      });
    const jobId = await newJob(seeded.first);
    const deps = {
      llm: createFakeModel(),
      runner: createFakeRunner(async (call) => {
        await call('submit_build', {
          lines: [{ lineIndex: 0, time: { minutes: 40, confidence: 'high' }, materials: [] }],
        });
      }),
      retryDelayMs: 0,
    };
    const first = await draftScopedQuote(
      t.db,
      seeded.first,
      {
        jobId,
        caseFile: file,
        lines: [{ lineId: 'line_1', title: 'Fit one blind', category: 'curtain_blinds' }],
      },
      deps,
    );
    file.job.quoteRef = first.quoteId;
    const before = await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, first.versionId),
    );
    const amended = appendTurn(file, {
      at: new Date(Date.parse(turn.at) + 60_000).toISOString(),
      channel: 'whatsapp',
      direction: 'inbound',
      partyId: file.parties[0]!.personId,
      kind: 'text',
      body: correction,
      media: [],
      runId: null,
      approver: null,
    });
    if (!amended.ok) throw Error(amended.reason);
    file.scopeReviewTurnId = amended.value.id;
    for (let replay = 0; replay < 2; replay++)
      await withBusiness(t.db, seeded.first, (scope) =>
        reviewQuoteScope(scope, { jobId, turnId: amended.value.id, by: TEST }),
      );
    const [job] = await t.admin<{ scope_version: number; scope: Record<string, unknown> }>(
      'select scope_version,scope from jobs where business_id=$1 and id=$2',
      [seeded.first.businessId, jobId],
    );
    expect(job).toMatchObject({ scope_version: 2, scope: { scopeReviewTurnIds: [amended.value.id] } });
    expect(
      await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, first.versionId)),
    ).toEqual(before);
    expect(
      (await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, jobId)))?.current,
    ).toBeNull();
    await expect(
      approveOrEditQuote(t.db, seeded.first, {
        versionId: first.versionId,
        byPartyId: seeded.first.parties.operator,
        edit: { lines: [] },
      }),
    ).rejects.toThrow(/current scope/);
    expect(file.turns.at(-1)!.body).toBe(correction);
    expect(file.job.quoteRef).toBe(first.quoteId);

    if (title) {
      const revisedLines = [
        {
          lineId: 'line_1',
          title,
          detail,
          category: title.includes('tap') ? ('plumbing_minor' as const) : ('curtain_blinds' as const),
        },
      ];
      // A reviewed replacement uses the real projection and the one price writer, not a counter stub.
      await withBusiness(t.db, seeded.first, (scope) =>
        projectEnquiry(scope, { jobId, file, by: TEST, lines: revisedLines }),
      );
      const revised = await draftScopedQuote(
        t.db,
        seeded.first,
        { jobId, caseFile: file, lines: revisedLines },
        deps,
      );
      expect(revised.versionId).not.toBe(first.versionId);
      const old = await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, first.versionId));
      const current = await withBusiness(t.db, seeded.first, (scope) =>
        loadQuoteVersion(scope, revised.versionId),
      );
      expect(old).toMatchObject({ status: 'superseded', scopeVersion: 1, totalPence: before!.totalPence });
      expect(current).toMatchObject({ scopeVersion: 2, status: 'approved' });
      expect(current!.lines[0]!.description).toContain(title);
      const [projected] = await t.admin<{ scope: { summary: string } }>(
        'select scope from jobs where business_id=$1 and id=$2',
        [seeded.first.businessId, jobId],
      );
      expect(projected!.scope.summary).toContain(title);
      expect(projected!.scope.summary).toContain(detail);
    }
  },
);

it('rejects a pricing result when the authoritative scope changes while the model is running', async () => {
  const { reviewQuoteScope } = await import('@handy-os/quoting');
  const jobId = await newJob(seeded.first);
  const ordinary = createFakeModel();
  let changed = false;
  const llm: typeof ordinary = {
    ...ordinary,
    structured: async (request) => {
      if (!changed && request.task === 'price_lines') {
        changed = true;
        await withBusiness(t.db, seeded.first, (scope) =>
          reviewQuoteScope(scope, { jobId, turnId: randomUUID(), by: TEST }),
        );
      }
      return ordinary.structured(request);
    },
  };
  await expect(
    draftScopedQuote(
      t.db,
      seeded.first,
      { jobId, lines: intake },
      {
        llm,
        runner: createFakeRunner(async (call) => {
          await call('submit_build', {
            lines: [
              { lineIndex: 0, time: { minutes: 60, confidence: 'high' }, materials: [] },
              { lineIndex: 1, time: { minutes: 60, confidence: 'high' }, materials: [] },
            ],
          });
        }),
        retryDelayMs: 0,
      },
    ),
  ).rejects.toThrow(/current scope/);
  expect(
    await t.admin(
      'select id from quote_versions where business_id=$1 and quote_id in (select id from quotes where job_id=$2)',
      [seeded.first.businessId, jobId],
    ),
  ).toHaveLength(0);
  expect(
    await t.admin("select id from queue.jobs where business_id=$1 and payload->>'jobId'=$2", [
      seeded.first.businessId,
      jobId,
    ]),
  ).toHaveLength(0);
});

it('keeps a reopened undelivered draft unavailable for approval', async () => {
  const { openConversation } = await import('@handy-os/desk/testing');
  const { createCaseFile, hasPendingQuoteInput, loadCaseFile } = await import('@handy-os/desk');
  const { approveOrEditQuote } = await import('@handy-os/quoting');
  const jobId = await newJob(seeded.first);
  const drafted = await draftUnsent(
    t.db,
    seeded.first,
    { jobId, intakeLines: [{ lineId: 'line_1', title: 'Fit one blind', category: 'curtain_blinds' }] },
    {
      llm: createFakeModel(),
      runner: createFakeRunner(async (call) => {
        await call('submit_build', {
          lines: [{ lineIndex: 0, time: { minutes: 240, confidence: 'high' }, materials: [] }],
        });
      }),
    },
  );
  expect(
    await withBusiness(t.db, seeded.first, (scope) => hasPendingQuoteInput(scope, jobId, drafted.versionId)),
  ).toBe(false);
  const { file } = openConversation(
    { personId: seeded.first.parties.customer, text: 'Two blinds actually, not one.' },
    { newId: () => randomUUID() },
  );
  file.stage = 'ready';
  file.job.type = 'Fit one blind';
  file.job.location = 'NG1 1AA';
  file.job.quoteRef = drafted.quoteId;
  file.gateReopen = {
    versionId: drafted.versionId,
    fields: [{ key: 'count', label: 'how many blinds', evidence: 'answer', minConfidence: 0.9 }],
    atFact: 0,
    atMessage: 1,
    at: new Date().toISOString(),
  };
  await withBusiness(t.db, seeded.first, (scope) =>
    createCaseFile(scope, {
      file,
      conversationId: seeded.first.conversationId,
      partyId: seeded.first.parties.customer,
      jobId,
      by: TEST,
    }),
  );
  expect(
    await withBusiness(t.db, seeded.first, (scope) => hasPendingQuoteInput(scope, jobId, drafted.versionId)),
  ).toBe(true);
  const { receiveMessage, attributeTurnToJob } = await import('@handy-os/comms');
  const { reviewCommunicationScope } = await import('./desk-intake');
  const correction = await receiveMessage(t.db, seeded.first, {
    channel: 'whatsapp',
    from: seeded.first.customerPhone,
    to: seeded.first.businessPhone,
    providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    body: 'Two blinds actually, not one.',
  });
  if (correction.outcome !== 'recorded') throw new Error(correction.outcome);
  await withBusiness(t.db, seeded.first, async (scope) => {
    await attributeTurnToJob(scope, { turnId: correction.turnId, jobId, by: TEST, selected: true });
    await reviewCommunicationScope(scope, correction.turnId, new Date());
  });
  const resumed = await withBusiness(t.db, seeded.first, (scope) => loadCaseFile(scope, file.id));
  expect(resumed!.file.stage).toBe('scoping');
  expect(resumed!.file.gateReopen?.versionId).toBe(drafted.versionId);
  expect(resumed!.file.job.quoteRef).toBe(drafted.quoteId);
  await expect(
    approveOrEditQuote(t.db, seeded.first, {
      versionId: drafted.versionId,
      byPartyId: seeded.first.parties.operator,
      edit: { lines: [] },
    }),
  ).rejects.toThrow(/current scope/);
});

// 'repriced' is the approved plan for quotes to send themselves (December 2026): their approved quote
// has not gone and a message changes the work, so the old price never goes and the new one does.
it.each(['redraft', 'held', 'repriced'] as const)(
  'routes an undelivered correction to a redraft, to Ben or to a re-price: %s',
  async (route) => {
    const approved = route !== 'redraft';
    const { receiveMessage } = await import('@handy-os/comms');
    const { createFakeProviders } = await import('@handy-os/comms/testing');
    const { openConversation } = await import('@handy-os/desk/testing');
    const { createCaseFile, loadCaseFile, recordFact } = await import('@handy-os/desk');
    const { approveOrEditQuote, loadQuoteForJob, retryApprovedQuoteLink } = await import('@handy-os/quoting');
    const { callRepliesRead, routerReading, scopingReading, composerWrites, boundedScope, classifiedSource } =
      await import('@handy-os/agents/testing');
    const { COMMUNICATION_SYSTEM, EXTRACTION_SYSTEM, QUOTE_AGENT_SYSTEM } = await import('@handy-os/agents');
    const { reviewCommunicationScope } = await import('./desk-intake');
    const { workDeskQueue } = await import('./desk-worker');
    let clock = Date.parse('2026-10-20T10:00:00Z');
    const now = () => new Date(clock);
    const phone = { redraft: '+447700900870', held: '+447700900871', repriced: '+447700900872' }[route];
    const writes = async (body: string) => {
      clock += 1000;
      const result = await receiveMessage(
        t.db,
        seeded.first,
        {
          channel: 'whatsapp',
          from: phone,
          to: seeded.first.businessPhone,
          providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
          body,
        },
        { now },
      );
      if (result.outcome !== 'recorded') throw new Error(result.outcome);
      return result;
    };
    const initial = await writes('Fit one blind please. I have the blind, the wall is brick. NG1 1AA.');
    const jobId = await newJob(seeded.first, initial.partyId);
    const agentDraft = (description: string) => ({
      lines: [
        {
          line_key: 'line_1',
          description,
          // The changed work takes longer, so it charges differently from the quoted work.
          hours: description === 'Fit one blind' ? 4 : 6,
          materials: [],
          confidence: 0.9,
          category: 'curtain_blinds',
          not_included: [],
          assumptions: [],
          scope_steps: ['Fit the blinds'],
        },
      ],
      // Waiting on an answer is what leaves Handy's draft unsent.
      open_questions: approved
        ? []
        : [{ question: 'How wide is the window?', impact: 'high', field: 'window_width' }],
      no_catalogue_match: [],
      explanation: 'Fit the blinds the customer described.',
    });
    const drafting = () =>
      draftWithQuoteAgent(
        t.db,
        seeded.first,
        {
          jobId,
          intakeLines: [{ lineKey: 'line_1', title: 'Fit one blind', category: 'curtain_blinds' }],
          holdForAnswers: !approved,
        },
        { client: new FakeModelClient({ specialist: () => agentDraft('Fit one blind') }) },
      );
    // Approved, Handy's price stands unsent; undelivered, it is still a draft.
    const initialDraft = await drafting();
    const first = initialDraft.drafted!;
    expect(first).toBeTruthy();
    const { file } = openConversation(
      { personId: initial.partyId, text: 'Fit one blind please. NG1 1AA.' },
      { newId: () => randomUUID(), now },
    );
    file.turns[0]!.id = initial.turnId;
    file.turns[0]!.handledBy = 'test';
    for (const [key, value] of [
      ['category', 'curtain_poles'],
      ['job_type', 'Fit one blind'],
      ['location', 'NG1 1AA'],
    ])
      recordFact(file, {
        key: key!,
        value: value!,
        source: { kind: 'thread', turnId: initial.turnId },
        by: 'scoping',
      });
    file.job.type = 'Fit one blind';
    file.job.location = 'NG1 1AA';
    file.job.quoteRef = first.quoteId;
    file.stage = 'ready';
    file.benMarkedScoped = { by: `party:${seeded.first.parties.operator}`, at: now().toISOString() };
    await withBusiness(t.db, seeded.first, (scope) =>
      createCaseFile(scope, {
        file,
        conversationId: initial.conversationId,
        partyId: initial.partyId,
        jobId,
        by: TEST,
      }),
    );
    // A change of quantity against a quoted line is Ben's to check, so the re-priced one changes the kind.
    const asked = route === 'repriced' ? 'Make it blackout fabric' : 'Two blinds actually, not one';
    const correction = await writes(
      route === 'repriced' ? `${asked}. NG1 1AA.` : `${asked}. I have both, the wall is brick. NG1 1AA.`,
    );
    // Otherwise the correction takes the desk's own intake, as a message in production does.
    if (route !== 'repriced') {
      await withBusiness(t.db, seeded.first, (scope) =>
        reviewCommunicationScope(scope, correction.turnId, now()),
      );
      const reset = await withBusiness(t.db, seeded.first, (scope) => loadCaseFile(scope, file.id));
      expect(reset!.file.job.quoteRef).toBe(first.quoteId);
      if (approved) {
        expect(reset!.file.held.some((item) => item.reason.startsWith('scope_changed:'))).toBe(true);
        expect(reset!.file.gateReopen).toBeFalsy();
      } else {
        expect(reset!.file.stage).toBe('scoping');
        expect(reset!.file.gateReopen?.versionId).toBe(first.versionId);
      }
      await expect(
        approveOrEditQuote(t.db, seeded.first, {
          versionId: first.versionId,
          byPartyId: seeded.first.parties.operator,
          edit: { lines: [] },
        }),
      ).rejects.toThrow(/current scope/);
    }
    const lines = [
      {
        title: 'Fit two blinds',
        category: 'curtain_blinds',
        qty: 1,
        detail: null,
        assumptions: [],
        notIncluded: [],
      },
    ];
    let replacements = 0;
    const client = new FakeModelClient({
      router: callRepliesRead({}, (call) =>
        call.system === COMMUNICATION_SYSTEM
          ? {
              communication: { kind: 'none', confidence: 1 },
              scopeAmendment: classifiedSource(call)!.includes(asked),
            }
          : routerReading(call.user.includes(asked) ? { scopeAmendment: { words: asked } } : {}),
      ),
      specialist: (call) => {
        if (call.system.startsWith(QUOTE_AGENT_SYSTEM)) {
          replacements++;
          return agentDraft('Fit two blinds');
        }
        return call.system === EXTRACTION_SYSTEM
          ? call.user.startsWith('Choose')
            ? { category: 'curtain_poles' }
            : { statements: [], fields: [], flags: [], counts: [], terms: [] }
          : call.user.startsWith('Customer:')
            ? { lines, missing: [] }
            : scopingReading({
                facts: [
                  { key: 'job_type', value: 'Fit two blinds' },
                  { key: 'location', value: 'NG1 1AA' },
                ],
                answeredSubjects: ['job', 'postcode'],
                assessment: {
                  ...boundedScope,
                  lines: [{ ...boundedScope.lines[0]!, task: 'Fit two blinds', category: 'curtain_blinds' }],
                },
              });
      },
      lead: ({ messages }) =>
        messages?.at(-1)?.role === 'tool_results'
          ? {
              final: {
                rationale: 'Recorded the correction and requested a replacement.',
                outcome: 'replied',
                declined: false,
              },
            }
          : {
              tools: [
                {
                  name: 'update_brief',
                  input: {
                    category: 'curtain_poles',
                    fields: [
                      { key: 'job_type', value: 'Fit two blinds', confidence: 0.95, evidence_message: 2 },
                      { key: 'pole_count', value: 2, confidence: 0.95, evidence_message: 2 },
                    ],
                  },
                },
                { name: 'transition', input: { to_stage: 'ready' } },
                {
                  name: 'send_message',
                  input: { text: "Thanks, we'll get your quote over.", template: null },
                },
              ],
            },
      composer: () => composerWrites("Thanks, we'll get your quote over."),
    });
    const providers = createFakeProviders();
    await workDeskQueue(t.db, seeded.first, {
      providers,
      now,
      quietMs: 0,
      leadAgent: true,
      locatePostcode: () => ({ latitude: 52.9548, longitude: -1.1581 }),
      desk: { client },
    });
    expect(replacements).toBe(route === 'held' ? 0 : 1);
    const quote = await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, jobId));
    if (route === 'repriced') {
      // The send of the old version that waited behind this message, then that of the new one.
      const send = (versionId: string) =>
        retryApprovedQuoteLink(t.db, seeded.first, {
          jobId,
          quoteId: first.quoteId,
          versionId,
          providers,
          publicSiteOrigin: 'https://quotes.example.invalid',
          now: now(),
        });
      expect(await send(first.versionId)).not.toBe('sent');
      expect(await send(quote!.current!.id)).toBe('sent');
      const bodies = providers.messaging.sent.map((m) => m.body);
      expect(bodies.filter((body) => body.includes('/q/'))).toHaveLength(1);
      expect(bodies.filter((body) => /shall we update/i.test(body))).toEqual([]);
    }
    if (route === 'held') {
      const held = await withBusiness(t.db, seeded.first, (scope) => loadCaseFile(scope, file.id));
      expect(held!.file.held.some((item) => item.reason.startsWith('scope_changed:'))).toBe(true);
      return;
    }
    expect(quote?.current).toMatchObject({ versionNo: 2, status: 'approved', scopeVersion: 1 });
    expect(quote!.current!.lines.map((line) => line.description).join(' ')).toMatch(/two blinds/i);
    expect(
      await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, first.versionId)),
    ).toMatchObject({ status: 'superseded' });
    await expect(
      approveOrEditQuote(t.db, seeded.first, {
        versionId: first.versionId,
        byPartyId: seeded.first.parties.operator,
        edit: { lines: [] },
      }),
    ).rejects.toThrow();
  },
);

// The price-first test's record through the lane (the captain, HAO-846 test_method shadow, and the
// HAO-855 review): an explicit "no answer moves the price" records no swing, an unmeasured question
// records none known, and a question counts as asked only on a draft held for the customer's answers.
describe('the price-first record from a drafted quote', () => {
  const draftWith = (holdForAnswers: boolean) => async () => {
    const jobId = await newJob(seeded.first);
    const client = new FakeModelClient({
      specialist: () => ({
        lines: [
          {
            line_key: 'line_1',
            description: 'Fit one blind',
            hours: 4,
            materials: [],
            confidence: 0.9,
            category: 'curtain_blinds',
            not_included: [],
            assumptions: [],
          },
        ],
        open_questions: [
          {
            question: 'How wide is the window?',
            impact: 'high',
            field: 'window_width',
            other_answer: {
              instead_of: 'Fit one blind',
              description: 'Fit one wide blind',
              hours: 6,
              materials: [],
              category: 'curtain_blinds',
            },
          },
          { question: 'Is the wall solid?', impact: 'medium', field: null, other_answer: null },
          { question: 'Is it a sash window?', impact: 'medium', field: null },
        ],
        no_catalogue_match: [],
        explanation: 'Fit the blind the customer described.',
      }),
    });
    const run = await draftWithQuoteAgent(
      t.db,
      seeded.first,
      {
        jobId,
        intakeLines: [{ lineKey: 'line_1', title: 'Fit one blind', category: 'curtain_blinds' }],
        holdForAnswers,
      },
      { client },
    );
    const rows = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select()
        .from(schema.events)
        .where(
          and(
            eq(schema.events.businessId, scope.businessId),
            eq(schema.events.subjectId, run.drafted!.versionId),
            eq(schema.events.type, 'quote.price_first_recorded'),
          ),
        ),
    );
    return (rows[0]!.payload as { questions: Array<{ swingBp: number | null; asked: boolean }> }).questions;
  };

  it('records no swing for an explicit "no answer changes the price", none known for an unmeasured one, and asked only when held', async () => {
    const held = await draftWith(true)();
    expect(held[0]!.swingBp).toBeGreaterThan(0);
    expect(held.map((q) => q.swingBp).slice(1)).toEqual([0, null]);
    expect(held.map((q) => q.asked)).toEqual([true, false, false]);
    const unheld = await draftWith(false)();
    expect(unheld.map((q) => q.asked)).toEqual([false, false, false]);
  });
});

// A replay's quote agent reads the knowledge base its desk reads: golden scenarios 116 and 162 replay
// 23 Oct 2026 under a policy that ended on 31 Dec 2026.
describe('the knowledge base the quote agent is shown', () => {
  it("is the one current on the lane's own day, not the computer's", async () => {
    const replayed = new Date('2026-10-23T09:15:00Z');
    await approveInsurance(t.db, seeded.first, GOLDEN_INSURANCE_POLICY, replayed);
    vi.useFakeTimers({ toFake: ['Date'] });
    onTestFinished(() => void vi.useRealTimers());
    vi.setSystemTime(new Date('2027-01-04T09:00:00Z'));
    const jobId = await newJob(seeded.first);
    const client = new FakeModelClient({
      specialist: () => ({
        lines: [
          {
            line_key: 'line_1',
            description: 'Fix the dripping kitchen tap',
            hours: 1,
            materials: [],
            confidence: 0.9,
            category: 'plumbing_minor',
            not_included: [],
            assumptions: [],
          },
        ],
        open_questions: [],
        no_catalogue_match: [],
        explanation: 'Fix the dripping tap.',
      }),
    });
    await draftWithQuoteAgent(
      t.db,
      seeded.first,
      { jobId, intakeLines: [{ lineKey: 'line_1', title: intake[0]!.title, category: 'plumbing_minor' }] },
      { client, now: () => replayed },
    );
    const drafting = client.calls.find((call) => call.system.startsWith(QUOTE_AGENT_SYSTEM));
    expect(drafting?.system).toContain(`- Are you insured? ${GOLDEN_INSURANCE_WORDS}`);
  });
});
